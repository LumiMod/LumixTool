import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOutlined,
  CheckCircleFilled,
  CloudOutlined,
  FolderOpenOutlined,
  LoadingOutlined,
  SafetyCertificateOutlined,
  UndoOutlined,
  UnlockOutlined,
  UsbOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import Wizard, { Modal, ResultBar } from '../../components/wizard/Wizard';
import MenuGuideArt from '../../components/wizard/MenuGuideArt';
import UsbMenuScreen, { usbPages } from '../../components/wizard/UsbMenuScreen';
import {
  ArtFirmwareCompare,
  ArtSdCardLayout,
  ArtServiceMode,
} from './LuminolGuideArt';
import {
  FlashMenuScreen,
  LuminolMenuScreen,
  flashMenuPages,
  luminolMenuPages,
} from '../../components/wizard/LuminolMenuScreens';
import { useI18n } from '../../i18n';
import {
  BUNDLED_LUMINOL_RELEASE,
  detectCameraLuminolStatus,
  getDefaultEnabledPlugins,
  getSelectablePlugins,
  loadLuminolSdFiles,
} from './luminolRelease.mjs';
import './LuminolInstallWizard.css';

const TOTAL_STEPS = 7;

const COPY_STAGES = [
  { id: 'luminol-sd-safety', labelKey: 'lumWiz.s4.stageSafety' },
  { id: 'luminol-sd-copy-fw', labelKey: 'lumWiz.s4.stageCopyFw' },
  { id: 'luminol-sd-verify-fw', labelKey: 'lumWiz.s4.stageVerifyFw' },
  { id: 'luminol-sd-copy-mods', labelKey: 'lumWiz.s4.stageCopyMods' },
];

export function overallCopyPercent(phase, done, total, finished, pluginsOnly = false) {
  if (finished) return 100;
  if (pluginsOnly) {
    const frac = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
    return Math.min(99, Math.round(frac * 100));
  }
  const weights = [
    { start: 0, span: 10 },
    { start: 10, span: 45 },
    { start: 55, span: 30 },
    { start: 85, span: 15 },
  ];
  const idx = Math.max(0, COPY_STAGES.findIndex(s => s.id === phase));
  const w = weights[idx] || weights[0];
  const frac = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
  return Math.min(99, Math.round(w.start + w.span * frac));
}

function formatKb(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatProgressDetail(phase, done, total, t) {
  if (!total || total <= 0) return '';
  if (phase === 'luminol-sd-copy-fw' || phase === 'luminol-sd-verify-fw') {
    if (total > 1024) {
      const doneMb = (done / 1024).toFixed(1);
      const totalMb = (total / 1024).toFixed(1);
      return `${doneMb} / ${totalMb} MiB`;
    }
  }
  if (phase === 'luminol-sd-copy-mods') {
    return t('lumWiz.s4.fileCounter', { done, total });
  }
  return '';
}

export default function LuminolInstallWizard({
  device = null,
  checking = false,
  busy = false,
  onClose = null,
  onOpenConnect = null,
  onRefresh = null,
  onGetRelease = null,
  onPickFirmware = null,
  onInstallToSd = null,
  onCopyFirmwareToSd = null,
  onCopySd = null,
  onVerifyFirmware = null,
  onSetUpdateBypass = null,
  onSubscribeProgress = null,
  initialStep = 1,
  backHandlerRef = null,
}) {
  const { lang, t } = useI18n();
  const [step, setStep] = useState(Math.max(1, Math.min(TOTAL_STEPS, initialStep)));
  const [pluginsOnly, setPluginsOnly] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [unlockExitPrompt, setUnlockExitPrompt] = useState(false);

  // Release info (bundled today; remote server distribution ready)
  const [releaseInfo, setReleaseInfo] = useState(null);
  const manifest = BUNDLED_LUMINOL_RELEASE;

  // Step 1 / Step 5: connection error
  const [connectError, setConnectError] = useState('');

  // Step 2: firmware variant ('base' | 'net') + optional local file override
  const [variant, setVariant] = useState('base');
  const [customFirmwares, setCustomFirmwares] = useState({ base: null, net: null });
  const [pickError, setPickError] = useState('');

  // Step 3: USB storage method + selected plugins
  const [cardMethod, setCardMethod] = useState('pcstorage');
  const [enabledPlugins, setEnabledPlugins] = useState(() => getDefaultEnabledPlugins(manifest, 'base'));

  // Step 4: copy + verify state
  const [copying, setCopying] = useState(false);
  const [copyProgress, setCopyProgress] = useState({ phase: 'luminol-sd-safety', done: 0, total: 1 });
  const [copyResult, setCopyResult] = useState(null);
  const [copyError, setCopyError] = useState('');

  // Step 6: RAM unlock state
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [localUnlocked, setLocalUnlocked] = useState(false);

  const copyingRef = useRef(false);

  useEffect(() => {
    let active = true;
    if (typeof onGetRelease === 'function') {
      Promise.resolve(onGetRelease())
        .then(res => { if (active && res?.ok) setReleaseInfo(res); })
        .catch(() => {});
    }
    return () => { active = false; };
  }, [onGetRelease]);

  useEffect(() => {
    if (typeof onSubscribeProgress !== 'function') return undefined;
    return onSubscribeProgress(p => {
      if (!copyingRef.current || !p) return;
      if (typeof p.phase === 'string' && p.phase.startsWith('luminol-sd-')) {
        setCopyProgress({
          phase: p.phase,
          done: Number(p.done) || 0,
          total: Number(p.total) || 1,
        });
      }
    });
  }, [onSubscribeProgress]);

  const camStatus = useMemo(() => detectCameraLuminolStatus(device), [device]);
  const plugins = useMemo(() => getSelectablePlugins(manifest, variant), [manifest, variant]);
  const selectedPluginBytes = useMemo(
    () => plugins.filter(p => enabledPlugins.includes(p.id)).reduce((sum, p) => sum + (p.bytes || 0), 0),
    [plugins, enabledPlugins],
  );

  const bundledFw = releaseInfo?.firmwares?.[variant] || null;
  const customFw = customFirmwares[variant];
  const activeFirmwareReady = !!(bundledFw?.available || customFw?.path || customFw?.uri);

  const bypass = device?.updateBypass || {};
  const serviceConnected = !!device?.connected && !device?.error && device?.mode !== 'ptp';
  const isUnlocked = localUnlocked || !!bypass.readyToFlash;
  const effectiveConnectError = connectError || (device?.error ? String(device.error) : '');

  const backDisabled = copying || unlocking || busy;
  const visibleStages = pluginsOnly ? [COPY_STAGES[3]] : COPY_STAGES;

  function handleVariantChange(nextVariant) {
    setVariant(nextVariant);
    setPickError('');
    if (nextVariant !== 'net') {
      setEnabledPlugins(prev => prev.filter(id => {
        const meta = (manifest.plugins || []).find(p => p.id === id);
        return meta && !meta.requiresNet;
      }));
    }
  }

  function togglePlugin(id) {
    setEnabledPlugins(prev => (
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    ));
  }

  function resetRecommendedPlugins() {
    setEnabledPlugins(getDefaultEnabledPlugins(manifest, variant));
  }

  function selectAllStablePlugins() {
    setEnabledPlugins(
      plugins.filter(p => p.selectable && !p.experimental).map(p => p.id),
    );
  }

  async function handleRefresh() {
    setConnectError('');
    try {
      const res = await onRefresh?.(true);
      if (res && !res.connected) {
        setConnectError(res.error || t('wiz.s1.noCamera'));
      }
    } catch (error) {
      setConnectError(error?.message || t('wiz.s1.noCamera'));
    }
  }

  async function handlePickLocalFirmware() {
    if (!onPickFirmware) return;
    setPickError('');
    try {
      const picked = await onPickFirmware();
      if (!picked || picked.canceled) return;
      if (picked.ok === false) {
        setPickError(picked.error || t('wiz.failed'));
        return;
      }
      if (picked.path || picked.uri) {
        setCustomFirmwares(prev => ({ ...prev, [variant]: picked }));
      }
    } catch (error) {
      setPickError(error?.message || String(error));
    }
  }

  async function startCopyAndVerify() {
    if (copyingRef.current) return;
    setStep(4);
    setCopyError('');
    setCopyResult(null);
    setCopyProgress({
      phase: pluginsOnly ? 'luminol-sd-copy-mods' : 'luminol-sd-safety',
      done: 0,
      total: 1,
    });
    setCopying(true);
    copyingRef.current = true;
    try {
      const sdPkg = await loadLuminolSdFiles(manifest, enabledPlugins);
      if (typeof onInstallToSd === 'function') {
        const res = await onInstallToSd({
          variant,
          firmwarePath: pluginsOnly ? null : (customFw?.path || null),
          files: sdPkg.files,
          cardMethod,
          skipFirmware: pluginsOnly,
          lang,
        });
        if (res?.canceled) {
          setCopyError(t('lumWiz.s4.canceled'));
          return;
        }
        if (!res?.ok) {
          setCopyError(res?.error || t('wiz.failed'));
          return;
        }
        setCopyResult(res);
      } else if (typeof onCopySd === 'function') {
        // Mobile / fallback two-stage copy: optional custom firmware + SD plugins package
        let fwSha = null;
        if (!pluginsOnly && customFw?.uri && typeof onVerifyFirmware === 'function' && typeof onCopyFirmwareToSd === 'function') {
          setCopyProgress({ phase: 'luminol-sd-safety', done: 0, total: 1 });
          const vRes = await onVerifyFirmware({
            uri: customFw.uri,
            strict: true,
            allowPartitions: variant === 'net' ? ['rootfs1'] : [],
            lang,
          });
          if (!vRes?.ok || !vRes?.safe) {
            setCopyError(vRes?.error || t('fw.verifyFailed'));
            return;
          }
          setCopyProgress({ phase: 'luminol-sd-copy-fw', done: 0, total: 1 });
          const fwRes = await onCopyFirmwareToSd({
            sourceUri: customFw.uri,
            expectedSha256: vRes.sha256,
            suggestedName: manifest.firmwares[variant]?.targetName || 'S5___V30.BIN',
          });
          if (fwRes?.canceled) {
            setCopyError(t('lumWiz.s4.canceled'));
            return;
          }
          if (!fwRes?.ok) {
            setCopyError(fwRes?.error || t('wiz.failed'));
            return;
          }
          fwSha = vRes.sha256;
          setCopyProgress({ phase: 'luminol-sd-verify-fw', done: 1, total: 1 });
        }
        setCopyProgress({ phase: 'luminol-sd-copy-mods', done: 0, total: sdPkg.files.length });
        const sdRes = await onCopySd(sdPkg.files, cardMethod);
        if (sdRes?.canceled) {
          setCopyError(t('lumWiz.s4.canceled'));
          return;
        }
        if (sdRes?.ok !== true) {
          const key = { SD_VERIFY: 'wiz.card.checkFailed', SD_SYNC: 'wiz.card.syncFailed', SD_WRITE: 'wiz.s5.copyFailed' }[sdRes?.code];
          const msg = key ? t(key) : (sdRes?.error || t('wiz.failed'));
          setCopyError(sdRes?.path ? `${sdRes.path} · ${msg}` : msg);
          return;
        }
        setCopyResult({
          ok: true,
          skipFirmware: pluginsOnly,
          variant,
          firmwareName: pluginsOnly ? null : (manifest.firmwares[variant]?.targetName || 'S5___V30.BIN'),
          firmwareSha256: fwSha,
          pluginFiles: sdPkg.files.map(f => f.path),
          totalPluginBytes: sdPkg.bytes,
        });
      } else {
        setCopyError(t('wiz.failed'));
      }
    } catch (error) {
      setCopyError(error?.message || String(error));
    } finally {
      copyingRef.current = false;
      setCopying(false);
    }
  }

  async function handleUnlock(enable) {
    if (unlocking || busy || !onSetUpdateBypass) return;
    setUnlocking(true);
    setUnlockError('');
    try {
      const res = await onSetUpdateBypass(enable);
      if (!res?.ok) {
        setUnlockError(res?.error || t('wiz.failed'));
      } else {
        setLocalUnlocked(enable);
      }
    } catch (error) {
      setUnlockError(error?.message || String(error));
    } finally {
      setUnlocking(false);
    }
  }

  function back() {
    if (helpOpen) { setHelpOpen(false); return; }
    if (unlockExitPrompt) { setUnlockExitPrompt(false); return; }
    if (backDisabled) return;
    if (step === 6 && isUnlocked) {
      setUnlockExitPrompt(true);
      return;
    }
    if (step === 3 && pluginsOnly) {
      setPluginsOnly(false);
      setStep(1);
      return;
    }
    if (step === 7 && pluginsOnly) {
      setStep(4);
      return;
    }
    if (step === 1) {
      onClose?.();
      return;
    }
    setStep(current => Math.max(1, current - 1));
  }

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = back;
    return () => { backHandlerRef.current = null; };
  });

  const displayTotal = pluginsOnly ? 3 : TOTAL_STEPS;
  const displayStep = pluginsOnly
    ? (step === 3 ? 1 : step === 4 ? 2 : 3)
    : step;

  function renderStep() {
    // ── Step 1: Detect whether camera is already running Luminol ──
    if (step === 1) {
      if (camStatus.status === 'ptp') {
        return <StepFrame art={<ArtServiceMode />} title={t('wiz.s1.ptpTitle')} desc={t('wiz.s1.ptpDesc')}>
          <div className="wiz-card">
            <ul className="wiz-list">
              <li><i>1</i>{t('wiz.s1.ptpHint1')}</li>
              <li><i>2</i>{t('wiz.s1.ptpHint2')}</li>
            </ul>
          </div>
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" onClick={onOpenConnect}><UsbOutlined />{t('wiz.s1.openConnect')}</button>
            <button type="button" className="wiz-secondary" disabled={checking} onClick={handleRefresh}>
              {checking ? <LoadingOutlined spin /> : null}{t('wiz.s1.recheck')}
            </button>
          </div>
        </StepFrame>;
      }

      if (camStatus.status === 'disconnected') {
        return <StepFrame art={<ArtServiceMode />} title={t('lumWiz.s1.title')} desc={t('lumWiz.s1.desc')}>
          <div className="wiz-card">
            <ul className="wiz-list">
              <li><i>1</i>{t('wiz.s1.hint1')}</li>
              <li><i>2</i>{t('wiz.s1.hint2')}</li>
              <li><i>3</i>{t('wiz.s1.hint3')}</li>
            </ul>
          </div>
          {effectiveConnectError && <ResultBar tone="warn" icon={<WarningOutlined />}>{effectiveConnectError}</ResultBar>}
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" disabled={checking} onClick={handleRefresh}>
              {checking ? <LoadingOutlined spin /> : <UsbOutlined />}
              {checking ? t('wiz.s1.checking') : t('wiz.s1.connect')}
            </button>
            {onOpenConnect && <button type="button" className="wiz-secondary" onClick={onOpenConnect}>{t('wiz.s1.openConnect')}</button>}
          </div>
        </StepFrame>;
      }

      if (camStatus.status === 'already_luminol') {
        const kindKey = camStatus.kind === 'base_firmware'
          ? 'lumWiz.s1.alreadyBase'
          : camStatus.kind === 'postboot2'
            ? 'lumWiz.s1.alreadyPb2'
            : 'lumWiz.s1.alreadyRam';
        return <StepFrame art={<ArtServiceMode connected />} title={t('lumWiz.s1.alreadyTitle')} desc={t('lumWiz.s1.alreadyDesc')}>
          <ResultBar tone="ok" title={t(kindKey)} icon={<CheckCircleFilled />}>
            {t('lumWiz.s1.alreadyHint')}
          </ResultBar>
          <div className="wiz-card">
            <div className="wiz-chip-row">
              <span className="wiz-chip is-ok"><CheckCircleFilled /> {device?.model || 'DC-S5'}</span>
              {camStatus.bodyVersion && <span className="wiz-chip">{t('wiz.s1.fwOk', { v: camStatus.bodyVersion })}</span>}
            </div>
          </div>
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" onClick={() => { setPluginsOnly(true); setStep(3); }}>
              <FolderOpenOutlined />{t('lumWiz.s1.updatePluginsOnly')}
            </button>
            <button type="button" className="wiz-secondary" onClick={() => { setPluginsOnly(false); setStep(7); }}>
              <BookOutlined />{t('lumWiz.s1.openManual')}
            </button>
            <button type="button" className="wiz-link" disabled={checking} onClick={handleRefresh}>
              {t('wiz.s1.recheck')}
            </button>
          </div>
        </StepFrame>;
      }

      if (camStatus.status === 'unsupported') {
        return <StepFrame art={<ArtServiceMode />} title={t('wiz.s1.unsupportedTitle')} desc={t('wiz.s1.unsupportedDesc')}>
          <div className="wiz-foot">
            <button type="button" className="wiz-secondary" disabled={checking} onClick={handleRefresh}>{t('wiz.s1.recheck')}</button>
            <button type="button" className="wiz-link" onClick={onClose}>{t('wiz.close')}</button>
          </div>
        </StepFrame>;
      }

      // Ready: Stock DC-S5 V2.9, NOT Luminol -> can proceed to Step 2
      return <StepFrame art={<ArtServiceMode connected />} title={t('lumWiz.s1.readyTitle')} desc={t('lumWiz.s1.readyDesc')}>
        <ResultBar tone="ok" title={t('lumWiz.s1.notLuminolTitle')} icon={<CheckCircleFilled />}>
          {t('lumWiz.s1.notLuminolDesc')}
        </ResultBar>
        <div className="wiz-card">
          <div className="wiz-chip-row">
            <span className="wiz-chip is-ok"><CheckCircleFilled /> {device?.model || 'DC-S5'}</span>
            {camStatus.bodyVersion && <span className="wiz-chip">{t('wiz.s1.fwOk', { v: camStatus.bodyVersion })}</span>}
            <span className="wiz-chip">Luminol v{manifest.version}</span>
          </div>
        </div>
        <div className="wiz-foot">
          <button type="button" className="wiz-primary" onClick={() => { setPluginsOnly(false); setStep(2); }}>
            {t('lumWiz.s1.next')}
          </button>
          <button type="button" className="wiz-link" onClick={() => setStep(7)}>
            <BookOutlined />{t('lumWiz.s1.openManual')}
          </button>
        </div>
      </StepFrame>;
    }

    // ── Step 2: Select firmware variant (Non-network Base vs Network) ──
    if (step === 2) {
      const baseBundled = !!releaseInfo?.firmwares?.base?.available;
      const netBundled = !!releaseInfo?.firmwares?.net?.available;
      return <StepFrame art={<ArtFirmwareCompare selected={variant} />} title={t('lumWiz.s2.title')} desc={t('lumWiz.s2.desc')}>
        <div className="lum-fw-options" role="radiogroup" aria-label={t('lumWiz.s2.title')}>
          <button
            type="button"
            role="radio"
            aria-checked={variant === 'base'}
            className="lum-fw-card"
            onClick={() => handleVariantChange('base')}
          >
            <div className="lum-fw-card__head">
              <strong>{variant === 'base' && <CheckCircleFilled className="lum-fw-card__check" />}{t('lumWiz.s2.baseTitle')}</strong>
              <span className="wiz-chip is-ok">{t('lumWiz.s2.recommended')}</span>
            </div>
            <p className="lum-fw-card__desc">{t('lumWiz.s2.baseDesc')}</p>
            <div className="wiz-chip-row">
              <span className="wiz-chip">S5___V30.BIN</span>
              <span className="wiz-chip">{baseBundled ? t('lumWiz.s2.bundledReady') : t('lumWiz.s2.needLocalOrServer')}</span>
            </div>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={variant === 'net'}
            className="lum-fw-card"
            onClick={() => handleVariantChange('net')}
          >
            <div className="lum-fw-card__head">
              <strong>{variant === 'net' && <CheckCircleFilled className="lum-fw-card__check" />}{t('lumWiz.s2.netTitle')}</strong>
              <span className="wiz-chip"><CloudOutlined /> Wi-Fi / LUMIX Lab</span>
            </div>
            <p className="lum-fw-card__desc">{t('lumWiz.s2.netDesc')}</p>
            <div className="wiz-chip-row">
              <span className="wiz-chip">S5___V30.BIN (+rootfs1)</span>
              <span className="wiz-chip">{netBundled ? t('lumWiz.s2.bundledReady') : t('lumWiz.s2.needLocalOrServer')}</span>
            </div>
          </button>
        </div>

        <div className="wiz-card">
          <div className="wiz-card__head">
            <strong>{t('lumWiz.s2.sourceTitle')}</strong>
            <span className="wiz-chip">v{manifest.version}</span>
          </div>
          <p className="wiz-step-desc">
            {activeFirmwareReady
              ? (customFw
                ? t('lumWiz.s2.usingCustom', { name: customFw.name || 'firmware.bin' })
                : t('lumWiz.s2.usingBundled'))
              : t('lumWiz.s2.missingHint')}
          </p>
          {onPickFirmware && (
            <div style={{ marginTop: 10 }}>
              <button type="button" className="wiz-secondary" onClick={handlePickLocalFirmware}>
                <FolderOpenOutlined />{customFw ? t('lumWiz.s2.changeLocal') : t('lumWiz.s2.pickLocal')}
              </button>
            </div>
          )}
          {pickError && <ResultBar tone="error" icon={<WarningOutlined />}>{pickError}</ResultBar>}
        </div>

        <div className="wiz-foot">
          <button type="button" className="wiz-primary" disabled={!activeFirmwareReady} onClick={() => setStep(3)}>
            {t('lumWiz.s2.next')}
          </button>
          <button type="button" className="wiz-secondary" onClick={back}>{t('wiz.prev')}</button>
        </div>
      </StepFrame>;
    }

    // ── Step 3: Guide to USB Storage mode + select plugins to install & enable ──
    if (step === 3) {
      const pc = cardMethod === 'pcstorage';
      return <StepFrame title={t('lumWiz.s3.title')} desc={t('lumWiz.s3.desc')}>
        <div className="card-method" role="group" aria-label={t('wiz.card.methodLabel')}>
          <button type="button" aria-pressed={pc} onClick={() => setCardMethod('pcstorage')}>
            <strong>{t('wiz.card.methodPc')}</strong>
            <small>{t('wiz.card.methodPcSub')}</small>
          </button>
          <button type="button" aria-pressed={!pc} onClick={() => setCardMethod('reader')}>
            <strong>{t('wiz.card.methodReader')}</strong>
            <small>{t('wiz.card.methodReaderSub')}</small>
          </button>
        </div>

        {pc ? <>
          <p className="wiz-step-desc">{t('wiz.card.pcStep1')}</p>
          <MenuGuideArt pages={usbPages} Screen={UsbMenuScreen} />
          <div className="wiz-card">
            <ol className="sd-instructions">
              <li>{t('wiz.card.pcStep2')}</li>
              <li>{t('lumWiz.s3.usbReadyHint')}</li>
            </ol>
            <div className="wiz-tip"><UsbOutlined />{t('wiz.card.pcHint')}</div>
          </div>
        </> : <>
          <div className="wiz-hero">
            <ArtSdCardLayout skipFirmware={pluginsOnly} pluginCount={enabledPlugins.length} />
          </div>
          <div className="wiz-card">
            <ol className="sd-instructions">
              <li>{t('wiz.card.readerStep1')}</li>
              <li>{t('lumWiz.s3.usbReadyHint')}</li>
            </ol>
          </div>
        </>}

        <div className="wiz-card">
          <div className="lum-plugin-toolbar">
            <div>
              <strong>{t('lumWiz.s3.pluginsTitle', { count: enabledPlugins.length })}</strong>
              {selectedPluginBytes > 0 && <span className="lum-plugin-size"> · {formatKb(selectedPluginBytes)}</span>}
            </div>
            <div className="lum-plugin-actions">
              <button type="button" className="lum-plugin-btn" onClick={resetRecommendedPlugins}>
                {t('lumWiz.s3.presetRecommended')}
              </button>
              <button type="button" className="lum-plugin-btn" onClick={selectAllStablePlugins}>
                {t('lumWiz.s3.presetAllStable')}
              </button>
            </div>
          </div>
          <p className="wiz-step-desc">{t('lumWiz.s3.pluginsDesc')}</p>

          <div className="lum-plugin-list">
            {plugins.map(plugin => {
              const checked = enabledPlugins.includes(plugin.id);
              const disabled = !plugin.selectable;
              return <label
                key={plugin.id}
                className={'lum-plugin-item' + (checked ? ' is-selected' : '') + (disabled ? ' is-disabled' : '')}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => togglePlugin(plugin.id)}
                />
                <div className="lum-plugin-item__body">
                  <div className="lum-plugin-item__top">
                    <strong>{t(`lumWiz.plugin.${plugin.id}.name`)}</strong>
                    <span className="lum-plugin-item__meta">
                      {plugin.defaultEnabled && <span className="wiz-chip is-ok">{t('lumWiz.s2.recommended')}</span>}
                      {plugin.requiresNet && <span className="wiz-chip">{t('lumWiz.s3.tagNetOnly')}</span>}
                      {plugin.experimental && <span className="wiz-chip is-warn">{t('lumWiz.s3.tagBeta')}</span>}
                      {plugin.disabledReason === 'not_bundled' && <span className="wiz-chip">{t('lumWiz.s3.tagServerSoon')}</span>}
                      {plugin.bytes > 0 && <span className="wiz-chip">{formatKb(plugin.bytes)}</span>}
                    </span>
                  </div>
                  <p className="lum-plugin-item__desc">{t(`lumWiz.plugin.${plugin.id}.desc`)}</p>
                </div>
              </label>;
            })}
          </div>
        </div>

        <div className="wiz-foot">
          <button type="button" className="wiz-primary" onClick={startCopyAndVerify}>
            <FolderOpenOutlined />{t('lumWiz.s3.startCopy')}
          </button>
          <button type="button" className="wiz-secondary" onClick={back}>{t('wiz.prev')}</button>
        </div>
      </StepFrame>;
    }

    // ── Step 4: Copy progress + full readback SHA-256 verification ──
    if (step === 4) {
      const finished = !!copyResult?.ok;
      const pct = overallCopyPercent(copyProgress.phase, copyProgress.done, copyProgress.total, finished, pluginsOnly);
      const currentIdx = finished
        ? visibleStages.length
        : Math.max(0, visibleStages.findIndex(s => s.id === copyProgress.phase));
      const detailText = copying ? formatProgressDetail(copyProgress.phase, copyProgress.done, copyProgress.total, t) : '';

      return <StepFrame
        art={<ArtSdCardLayout skipFirmware={pluginsOnly} pluginCount={enabledPlugins.length} />}
        title={finished ? t('lumWiz.s4.doneTitle') : copyError ? t('lumWiz.s4.errorTitle') : t('lumWiz.s4.title')}
        desc={finished ? t('lumWiz.s4.doneDesc') : t('lumWiz.s4.desc')}
      >
        <div className="wiz-card">
          <div className="lum-progress-bar">
            <div className="lum-progress-bar__head">
              <strong>{finished ? t('lumWiz.s4.verifiedBadge') : copying ? t('lumWiz.s4.working') : t('lumWiz.s4.paused')}</strong>
              <span className="lum-mono">{detailText ? `${detailText} · ${pct}%` : `${pct}%`}</span>
            </div>
            <div className="lum-progress-bar__track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="lum-progress-bar__fill" style={{ width: `${pct}%` }} />
            </div>
          </div>

          <ul className="lum-stage-list">
            {visibleStages.map((stage, idx) => {
              const isDone = finished || (!copyError && idx < currentIdx);
              const isActive = !finished && !copyError && copying && idx === currentIdx;
              return <li
                key={stage.id}
                className={'lum-stage-item' + (isDone ? ' is-done' : isActive ? ' is-active' : '')}
              >
                <span className="lum-stage-item__icon">
                  {isDone
                    ? <CheckCircleFilled />
                    : isActive
                      ? <LoadingOutlined spin />
                      : <span>·</span>}
                </span>
                <span>{t(stage.labelKey)}</span>
              </li>;
            })}
          </ul>
        </div>

        {copyError && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined />}>{copyError}</ResultBar>}

        {finished && <ResultBar tone="ok" title={t('lumWiz.s4.verifyPassTitle')} icon={<SafetyCertificateOutlined />}>
          <div>{pluginsOnly
            ? t('lumWiz.s4.verifySummaryPluginsOnly', { count: enabledPlugins.length })
            : t('lumWiz.s4.verifySummary', {
              fw: copyResult.firmwareName || 'S5___V30.BIN',
              count: enabledPlugins.length,
            })}</div>
          {copyResult.firmwareSha256 && (
            <div className="lum-mono" style={{ marginTop: 4 }}>
              SHA-256: {copyResult.firmwareSha256.slice(0, 16)}…
            </div>
          )}
        </ResultBar>}

        <div className="wiz-foot">
          {finished ? (
            <button type="button" className="wiz-primary" onClick={() => setStep(pluginsOnly ? 7 : 5)}>
              {t(pluginsOnly ? 'lumWiz.s4.nextManual' : 'lumWiz.s4.next')}
            </button>
          ) : (
            <button type="button" className="wiz-primary" disabled={copying} onClick={startCopyAndVerify}>
              {copying ? <LoadingOutlined spin /> : <FolderOpenOutlined />}
              {copying ? t('lumWiz.s4.working') : t('lumWiz.s4.retry')}
            </button>
          )}
          <button type="button" className="wiz-secondary" disabled={copying} onClick={back}>{t('wiz.prev')}</button>
        </div>
      </StepFrame>;
    }

    // ── Step 5: Re-enter USB Service Mode ──
    if (step === 5) {
      return <StepFrame art={<ArtServiceMode connected={serviceConnected} />} title={t('lumWiz.s5.title')} desc={t('lumWiz.s5.desc')}>
        <div className="wiz-card">
          <ul className="wiz-list">
            <li><i>1</i>{t(cardMethod === 'pcstorage' ? 'lumWiz.s5.step1Pc' : 'lumWiz.s5.step1Reader')}</li>
            <li><i>2</i>{t('lumWiz.s5.step2')}</li>
            <li><i>3</i>{t('lumWiz.s5.step3')}</li>
            <li><i>4</i>{t('lumWiz.s5.step4')}</li>
          </ul>
        </div>

        {serviceConnected ? (
          <ResultBar tone="ok" title={t('lumWiz.s5.connectedTitle')} icon={<CheckCircleFilled />}>
            {t('lumWiz.s5.connectedDesc', { v: device?.body_version || '0x0290' })}
          </ResultBar>
        ) : (
          effectiveConnectError && <ResultBar tone="warn" icon={<WarningOutlined />}>{effectiveConnectError}</ResultBar>
        )}

        <div className="wiz-foot">
          {serviceConnected ? (
            <button type="button" className="wiz-primary" onClick={() => setStep(6)}>
              {t('lumWiz.s5.next')}
            </button>
          ) : (
            <button type="button" className="wiz-primary" disabled={checking} onClick={handleRefresh}>
              {checking ? <LoadingOutlined spin /> : <UsbOutlined />}
              {checking ? t('wiz.s1.checking') : t('lumWiz.s5.checkService')}
            </button>
          )}
          {serviceConnected && (
            <button type="button" className="wiz-secondary" disabled={checking} onClick={handleRefresh}>
              {t('wiz.s1.recheck')}
            </button>
          )}
          <button type="button" className="wiz-secondary" onClick={back}>{t('wiz.prev')}</button>
        </div>
      </StepFrame>;
    }

    // ── Step 6: Unlock RAM & guide user to flash on camera (with 2-page LCD menu guide) ──
    if (step === 6) {
      return <StepFrame title={t('lumWiz.s6.title')} desc={t('lumWiz.s6.desc')}>
        <ResultBar tone="warn" title={t('lumWiz.s6.batteryWarnTitle')} icon={<WarningOutlined />}>
          {t('lumWiz.s6.batteryWarnDesc')}
        </ResultBar>

        <div className="wiz-card">
          <div className="wiz-card__head">
            <strong>{t('lumWiz.s6.unlockCardTitle')}</strong>
            <span className={'wiz-chip' + (isUnlocked ? ' is-ok' : '')}>
              {isUnlocked ? t('lumWiz.s6.statusUnlocked') : t('lumWiz.s6.statusLocked')}
            </span>
          </div>
          <p className="wiz-step-desc">
            {isUnlocked ? t('lumWiz.s6.unlockedHint') : t('lumWiz.s6.lockedHint')}
          </p>
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            {!isUnlocked ? (
              serviceConnected ? (
                <button
                  type="button"
                  className="wiz-primary"
                  disabled={unlocking || busy}
                  onClick={() => handleUnlock(true)}
                >
                  {unlocking ? <LoadingOutlined spin /> : <UnlockOutlined />}
                  {unlocking ? t('wiz.working') : t('lumWiz.s6.unlockBtn')}
                </button>
              ) : (
                <button
                  type="button"
                  className="wiz-secondary"
                  disabled={checking}
                  onClick={handleRefresh}
                >
                  {checking ? <LoadingOutlined spin /> : <UsbOutlined />}
                  {t('lumWiz.s5.checkService')}
                </button>
              )
            ) : (
              <button
                type="button"
                className="wiz-secondary"
                disabled={unlocking || busy || !serviceConnected}
                onClick={() => handleUnlock(false)}
              >
                <UndoOutlined />{t('lumWiz.s6.restoreRamBtn')}
              </button>
            )}
          </div>
          {unlockError && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined />}>{unlockError}</ResultBar>}
        </div>

        <MenuGuideArt pages={flashMenuPages} Screen={FlashMenuScreen} />

        <div className="wiz-card">
          <strong>{t('lumWiz.s6.flashGuideTitle')}</strong>
          <ul className="wiz-list">
            <li className="is-warn"><i>1</i><strong>{t('lumWiz.s6.flashStep1')}</strong></li>
            <li><i>2</i>{t('lumWiz.s6.flashStep2')}</li>
            <li><i>3</i>{t('lumWiz.s6.flashStep3')}</li>
            <li><i>4</i>{t('lumWiz.s6.flashStep4')}</li>
          </ul>
        </div>

        <div className="wiz-foot">
          {isUnlocked ? (
            <button type="button" className="wiz-primary" onClick={() => setStep(7)}>
              <CheckCircleFilled />{t('lumWiz.s6.next')}
            </button>
          ) : (
            <button type="button" className="wiz-link" onClick={() => setStep(7)}>
              <BookOutlined />{t('lumWiz.s6.skipToManual')}
            </button>
          )}
          <button type="button" className="wiz-secondary" onClick={back}>{t('wiz.prev')}</button>
        </div>
      </StepFrame>;
    }

    // ── Step 7: Luminol User Manual (with 2-page LCD menu guide) ──
    const activePluginsList = plugins.filter(p => enabledPlugins.includes(p.id));
    return <StepFrame title={t('lumWiz.s7.title')} desc={t('lumWiz.s7.desc')}>
      <MenuGuideArt pages={luminolMenuPages} Screen={LuminolMenuScreen} />

      <div className="wiz-card">
        <strong>{t('lumWiz.s7.entryTitle')}</strong>
        <ul className="wiz-list">
          <li><i>1</i>{t('lumWiz.s7.entryStep1')}</li>
          <li><i>2</i>{t('lumWiz.s7.entryStep2')}</li>
        </ul>
      </div>

      <div className="wiz-card">
        <strong>{t('lumWiz.s7.dirsTitle')}</strong>
        <div className="lum-dir-grid">
          <div className="lum-dir-chip"><strong className="lum-mono">LUT\</strong><span>.S5L / .VLT / .CUBE</span></div>
          <div className="lum-dir-chip"><strong className="lum-mono">SFX\</strong><span>00.WAV – 27.WAV</span></div>
          <div className="lum-dir-chip"><strong className="lum-mono">BG\</strong><span>960×640 .S5B</span></div>
          <div className="lum-dir-chip"><strong className="lum-mono">MODS\</strong><span>LIST.TXT + *.s5p</span></div>
        </div>
      </div>

      <div className="wiz-card">
        <strong>{t('lumWiz.s7.pluginsTitle')}</strong>
        {activePluginsList.length > 0 ? (
          <ul className="lum-manual-plugins">
            {activePluginsList.map(p => (
              <li key={p.id}>
                <strong>{t(`lumWiz.plugin.${p.id}.name`)}</strong> — {t(`lumWiz.plugin.${p.id}.desc`)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="wiz-step-desc">{t('lumWiz.s7.noPluginsHint')}</p>
        )}
      </div>

      <div className="wiz-card">
        <strong>{t('lumWiz.s7.dailyTitle')}</strong>
        <ul className="wiz-list">
          <li><i>1</i>{t('lumWiz.s7.daily1')}</li>
          <li><i>2</i>{t('lumWiz.s7.daily2')}</li>
          <li><i>3</i>{t('lumWiz.s7.daily3')}</li>
        </ul>
      </div>

      <div className="wiz-card">
        <div className="wiz-card__head">
          <strong>{t('lumWiz.s7.restoreTitle')}</strong>
          <SafetyCertificateOutlined />
        </div>
        <ul className="wiz-list">
          <li><i>1</i>{t('lumWiz.s7.restore1')}</li>
          <li><i>2</i>{t('lumWiz.s7.restore2')}</li>
          <li className="is-warn"><i>!</i>{t('lumWiz.s7.restoreWarn')}</li>
        </ul>
      </div>

      <div className="wiz-foot">
        <button type="button" className="wiz-primary" onClick={onClose}>
          <CheckCircleFilled />{t('wiz.finish')}
        </button>
      </div>
    </StepFrame>;
  }

  return <>
    <Wizard
      title={t('lumWiz.title')}
      subtitle={`Luminol v${manifest.version}`}
      step={displayStep}
      total={displayTotal}
      onClose={back}
      backDisabled={backDisabled}
      backLabel={t(step === 1 ? 'wiz.close' : 'wiz.prev')}
      navigation={step === 1 ? 'close' : 'back'}
      onHelp={() => setHelpOpen(true)}
      helpLabel={t('lumWiz.helpTitle')}
      footer={(copying || unlocking || busy) && (
        <div className="wiz-tip" role="status">
          <LoadingOutlined spin />{t(copying ? 'wiz.card.keepConnected' : 'wiz.keepUsb')}
        </div>
      )}
    >
      {renderStep()}
    </Wizard>

    {unlockExitPrompt && <Modal
      title={t('lumWiz.s6.leaveTitle')}
      primary={t('wiz.stay')}
      secondary={t('lumWiz.s6.leaveAnyway')}
      onPrimary={() => setUnlockExitPrompt(false)}
      onSecondary={() => { setUnlockExitPrompt(false); setStep(5); }}
    >
      <p>{t('lumWiz.s6.leaveDesc')}</p>
    </Modal>}

    {helpOpen && <Modal
      title={t('lumWiz.helpTitle')}
      primary={t('wiz.gotIt')}
      onPrimary={() => setHelpOpen(false)}
      onSecondary={() => setHelpOpen(false)}
    >
      <p>{t('lumWiz.helpIntro')}</p>
      <ul className="wiz-list">
        <li><i>1</i>{t('lumWiz.help1')}</li>
        <li><i>2</i>{t('lumWiz.help2')}</li>
        <li><i>3</i>{t('lumWiz.help3')}</li>
      </ul>
    </Modal>}
  </>;
}

function StepFrame({ art, title, desc, children }) {
  return <>
    <h2 className="wiz-step-title">{title}</h2>
    {desc && <p className="wiz-step-desc">{desc}</p>}
    {art && <div className="wiz-hero">{art}</div>}
    {children}
  </>;
}
