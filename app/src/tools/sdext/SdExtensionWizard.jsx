import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppstoreOutlined, BgColorsOutlined, CheckCircleFilled, CloseOutlined, CloudDownloadOutlined,
  FolderOpenOutlined, LoadingOutlined, PlusOutlined, ReloadOutlined, SafetyCertificateOutlined,
  UndoOutlined, UsbOutlined, WarningOutlined,
} from '@ant-design/icons';
import Wizard, { Modal, ResultBar } from '../../components/wizard/Wizard';
import MenuGuideArt from '../../components/wizard/MenuGuideArt';
import UsbMenuScreen, { usbPages } from '../../components/wizard/UsbMenuScreen';
import { ArtConnect } from '../../components/wizard/Illustrations';
import { useI18n } from '../../i18n';
import {
  BUILTIN_CORE_FILE,
  BUILTIN_PLUGINS,
  LUMINOL_SOURCES,
  buildModListTxt,
  normalizeReleasePackage,
  resolvePluginToggle,
  sortPluginsForList,
} from './luminolPackage';

const GITEE_REPO_STORAGE_KEY = 'lumixtool.luminol.giteeRepo';

function readStoredGiteeRepo() {
  try {
    return (typeof localStorage !== 'undefined' && localStorage.getItem(GITEE_REPO_STORAGE_KEY)) || '';
  } catch {
    return '';
  }
}

function saveStoredGiteeRepo(value) {
  try {
    if (typeof localStorage === 'undefined') return;
    const trimmed = String(value || '').trim();
    if (trimmed) localStorage.setItem(GITEE_REPO_STORAGE_KEY, trimmed);
    else localStorage.removeItem(GITEE_REPO_STORAGE_KEY);
  } catch {}
}

function defaultListReleases(options) {
  if (typeof window !== 'undefined' && typeof window.api?.listLuminolReleases === 'function') {
    return window.api.listLuminolReleases(options);
  }
  return Promise.resolve({ ok: false, code: 'LUMINOL_UNSUPPORTED', error: '当前环境暂不支持在线拉取 Release。' });
}

function defaultFetchRelease(options) {
  if (typeof window !== 'undefined' && typeof window.api?.fetchLuminolRelease === 'function') {
    return window.api.fetchLuminolRelease(options);
  }
  return Promise.resolve({ ok: false, code: 'LUMINOL_UNSUPPORTED', error: '当前环境暂不支持在线下载 Release。' });
}

export default function SdExtensionWizard({
  device,
  checking,
  busy,
  onClose,
  onLeaveUnconfirmed = onClose,
  onOpenConnect,
  onRefresh,
  onSetRam,
  onStage,
  onVerify,
  onCancel,
  onCopySd,
  onVerifySd,
  onListReleases = defaultListReleases,
  onFetchRelease = defaultFetchRelease,
  initialStep = 1,
  initialMode = 'install',
  initialCardMethod = 'auto',
  prepareOnly = false,
  initialLutOnly = false,
  backHandlerRef,
}) {
  const { t, lang } = useI18n();
  const isZh = lang === 'zh';
  const [step, setStep] = useState(initialStep);
  const [mode, setMode] = useState(initialMode);
  const [ack, setAck] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [stageResult, setStageResult] = useState(null);
  const [stageError, setStageError] = useState('');
  const [verifyResult, setVerifyResult] = useState(null);
  const [verifyError, setVerifyError] = useState('');
  const [sdAction, setSdAction] = useState(null);
  const [sdResult, setSdResult] = useState(null);
  const [sdError, setSdError] = useState('');
  const [connectError, setConnectError] = useState('');
  const [prepareFirst, setPrepareFirst] = useState(prepareOnly);
  const [cardMethod, setCardMethod] = useState(initialCardMethod === 'reader' ? 'reader' : 'pcstorage');
  const [cardOnly, setCardOnly] = useState(false);
  const [lutOnly, setLutOnly] = useState(initialLutOnly);
  const [extraLuts, setExtraLuts] = useState([]);
  const [lutPickError, setLutPickError] = useState('');
  const lutInputRef = useRef(null);
  const [pkgSource, setPkgSource] = useState('auto');
  const [giteeRepo, setGiteeRepo] = useState(() => LUMINOL_SOURCES.gitee?.repo || readStoredGiteeRepo());
  const [resolvedMirror, setResolvedMirror] = useState(null);
  const [releases, setReleases] = useState([]);
  const [releasesLoading, setReleasesLoading] = useState(false);
  const [releasesError, setReleasesError] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [releasePkg, setReleasePkg] = useState(null);
  const [releaseLoading, setReleaseLoading] = useState(false);
  const [releaseError, setReleaseError] = useState('');
  const [selectedPlugins, setSelectedPlugins] = useState(
    () => BUILTIN_PLUGINS.filter(p => p.default_enabled).map(p => p.name),
  );
  const [showAdvancedPlugins, setShowAdvancedPlugins] = useState(false);
  const [conflictNote, setConflictNote] = useState('');
  const releaseReqRef = useRef(0);
  const pkgReqRef = useRef(0);
  const [lastRamOnly, setLastRamOnly] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [bodyPending, setBodyPending] = useState(false);
  const sdBusy = sdAction !== null;
  const previous = sdResult?.action === 'previous';

  const unlock = device?.unlock || {};
  const connected = !!device?.connected && device?.mode !== 'ptp';
  const supported = !!(unlock.luminolSupported ?? unlock.supported);
  const flashInstalled = !!unlock.permanentLuminol || unlock.pb2State === 'installed_luminol';
  const ramState = unlock.ramLuminolState || (unlock.ramLuminol ? 'staged' : 'stock');
  const ramLoaded = ramState === 'active';
  const ramStaged = ramState === 'staged';
  const hasRamStatus = connected && (flashInstalled || unlock.ramLuminolState != null || unlock.ramLuminol != null);
  const reportedRamOnly = !flashInstalled && (ramStaged || ramLoaded);
  // Moving the USB cable to a reader temporarily removes the camera status.
  const verified = bodyVerified(verifyResult);
  const ramOnly = !verified && (hasRamStatus ? reportedRamOnly : lastRamOnly);
  const pc = !ramOnly && cardMethod === 'pcstorage';
  const total = prepareFirst ? 2 : cardOnly ? 3 : mode === 'uninstall' ? 5 : 6;
  const progress = prepareFirst ? step - 3 : cardOnly && step >= 4 ? step - 2 : step;
  const staged = !!stageResult?.staged;
  const persistent = verified && !prepareFirst && !cardOnly;
  const page = verifiedPage({ step, mode, persistent, sdResult });
  const batteryHelp = !prepareFirst && !cardOnly && step >= 2 && step <= (mode === 'uninstall' ? 4 : 5);
  const bodyBusy = busy || bodyPending;
  const unconfirmed = !verified && (step === 3 || (step === 2 && (staged || bodyPending || !!stageError)));
  const backDisabled = sdBusy || (bodyBusy && !unconfirmed);
  const canCancel = unconfirmed && connected && !bodyBusy;
  const requestExit = () => setConfirmation('leave');
  const requestCancel = () => setConfirmation('cancel');
  const dismissConfirmation = () => setConfirmation(null);

  useEffect(() => {
    if (!unconfirmed || (confirmation === 'cancel' && !canCancel)) setConfirmation(null);
  }, [confirmation, unconfirmed, canCancel]);

  useEffect(() => {
    if (hasRamStatus) setLastRamOnly(reportedRamOnly);
  }, [hasRamStatus, reportedRamOnly]);

  function startMode(nextMode) {
    setMode(nextMode);
    setAck(false);
    setStageError('');
    setStageResult(null);
    setVerifyError('');
    setVerifyResult(null);
    setStep(2);
  }

  async function connect() {
    setConnectError('');
    try {
      const result = await onRefresh?.(true);
      if (!result?.connected) setConnectError(result?.error || t('wiz.s1.noCamera'));
    } catch (error) {
      setConnectError(error?.message || t('wiz.s1.noCamera'));
    }
  }

  async function stage() {
    if (bodyBusy) return;
    setBodyPending(true);
    setStageError('');
    setStageResult(null);
    try {
      const res = await onStage?.({ action: mode });
      if (res?.ok && res?.staged) setStageResult(res);
      else setStageError(res?.error || t('wiz.failed'));
    } catch (error) {
      setStageError(error?.message || String(error));
    } finally {
      setBodyPending(false);
    }
  }

  async function verify() {
    if (bodyBusy) return;
    setBodyPending(true);
    setVerifyError('');
    setVerifyResult(null);
    setStageError('');
    try {
      const res = await onVerify?.({ action: mode });
      setVerifyResult(res || { ok: false, error: t('wiz.failed') });
      if (bodyVerified(res)) setStep(4);
    } catch (error) {
      setVerifyError(error?.message || String(error));
    } finally {
      setBodyPending(false);
    }
  }

  async function cancelStaged() {
    dismissConfirmation();
    if (!canCancel) return;
    setBodyPending(true);
    setVerifyError('');
    setVerifyResult(null);
    try {
      const result = await onCancel?.();
      if (!result?.ok) {
        setVerifyError(result?.error || t('wiz.cancelFailed'));
        return;
      }
      setStageResult(null);
      setAck(false);
      setMode('install');
      setStep(1);
    } catch (error) {
      setVerifyError(error?.message || t('wiz.cancelFailed'));
    } finally {
      setBodyPending(false);
    }
  }

  async function handlePickLuts(fileList) {
    if (!fileList?.length || sdBusy) return;
    setLutPickError('');
    const used = new Set([
      ...BUNDLED_LUT_FILES.map(item => item.name.toLowerCase()),
      ...extraLuts.map(item => item.name.toLowerCase()),
    ]);
    const added = [];
    let skipped = 0;
    let tooLarge = 0;
    for (const file of Array.from(fileList)) {
      if (!file || typeof file.name !== 'string') { skipped++; continue; }
      const sanitized = sanitizeSdLutFilename(file.name, used);
      if (!sanitized) { skipped++; continue; }
      if (!file.size || file.size > MAX_SD_LUT_BYTES) { tooLarge++; continue; }
      const buf = new Uint8Array(await file.arrayBuffer());
      if (!buf.length || buf.length > MAX_SD_LUT_BYTES) { tooLarge++; continue; }
      used.add(sanitized.toLowerCase());
      added.push({
        id: `${sanitized}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        originalName: file.name,
        name: sanitized,
        size: buf.length,
        bytes: buf,
      });
    }
    if (added.length) {
      setExtraLuts(prev => [...prev, ...added]);
    }
    if (tooLarge > 0) {
      setLutPickError(t('wiz.card.lutTooLarge'));
    } else if (skipped > 0) {
      setLutPickError(t('wiz.card.lutInvalid'));
    }
  }

  function removeExtraLut(id) {
    setExtraLuts(prev => prev.filter(item => item.id !== id));
    setLutPickError('');
  }

  const onlineRepos = useMemo(() => ({
    github: LUMINOL_SOURCES.github?.repo || 'LumiMod/Luminol',
    gitee: giteeRepo.trim(),
  }), [giteeRepo]);
  const availablePlugins = useMemo(
    () => (pkgSource === 'builtin' ? BUILTIN_PLUGINS : (releasePkg?.plugins || [])),
    [pkgSource, releasePkg],
  );
  const isAdvancedPlugin = plg => plg?.tier === 'beta' || plg?.tier === 'experimental' || Boolean(plg?.requires_net_fw);
  const standardPlugins = useMemo(() => availablePlugins.filter(p => !isAdvancedPlugin(p)), [availablePlugins]);
  const advancedPlugins = useMemo(() => availablePlugins.filter(p => isAdvancedPlugin(p)), [availablePlugins]);
  const visiblePlugins = useMemo(
    () => (showAdvancedPlugins ? availablePlugins : standardPlugins),
    [showAdvancedPlugins, availablePlugins, standardPlugins],
  );
  const hasNetFwPluginSelected = useMemo(() => {
    const selectedSet = new Set(selectedPlugins.map(n => n.toLowerCase()));
    return availablePlugins.some(p => p.requires_net_fw && selectedSet.has(p.name.toLowerCase()));
  }, [availablePlugins, selectedPlugins]);
  const onlineReady = pkgSource === 'builtin' || (!!releasePkg?.ok && !releaseLoading && !releaseError);

  const formatReleaseError = useCallback((res, fallbackKey) => {
    const map = {
      LUMINOL_RATE_LIMIT: 'wiz.rel.errRateLimit',
      LUMINOL_NETWORK: 'wiz.rel.errNetwork',
      LUMINOL_NOT_FOUND: 'wiz.rel.errNotFound',
      LUMINOL_VERIFY: 'wiz.rel.errVerify',
      LUMINOL_NOT_CONFIGURED: 'wiz.rel.errNotConfigured',
    };
    const key = map[res?.code];
    return key ? t(key) : (res?.error || t(fallbackKey));
  }, [t]);

  const loadReleasePackage = useCallback(async (source, repos, relItem) => {
    if (!relItem?.tag) return;
    const reqId = ++pkgReqRef.current;
    setReleaseLoading(true);
    setReleaseError('');
    setConflictNote('');
    try {
      const raw = await onFetchRelease?.({ source, repos, tag: relItem.tag, release: relItem });
      if (pkgReqRef.current !== reqId) return;
      if (!raw?.ok) {
        setReleasePkg(null);
        setReleaseError(formatReleaseError(raw, 'wiz.rel.downloadFailed'));
        return;
      }
      const norm = normalizeReleasePackage(raw);
      setReleasePkg(norm);
      if (norm.source) {
        setResolvedMirror({ source: norm.source, latencyMs: norm.latencyMs });
      }
      setSelectedPlugins(norm.defaultEnabled);
    } catch (error) {
      if (pkgReqRef.current !== reqId) return;
      setReleasePkg(null);
      setReleaseError(formatReleaseError(error, 'wiz.rel.downloadFailed'));
    } finally {
      if (pkgReqRef.current === reqId) setReleaseLoading(false);
    }
  }, [formatReleaseError, onFetchRelease]);

  const refreshReleases = useCallback(async (source = pkgSource, giteeOverride = undefined) => {
    if (source === 'builtin') {
      setReleases([]);
      setReleasesError('');
      setReleaseError('');
      setReleasePkg(null);
      setResolvedMirror(null);
      setSelectedTag('');
      setSelectedPlugins(BUILTIN_PLUGINS.filter(p => p.default_enabled).map(p => p.name));
      setConflictNote('');
      return;
    }
    const repos = {
      github: LUMINOL_SOURCES.github?.repo || 'LumiMod/Luminol',
      gitee: (giteeOverride !== undefined ? giteeOverride : giteeRepo).trim(),
    };
    const reqId = ++releaseReqRef.current;
    setReleasesLoading(true);
    setReleasesError('');
    setReleaseError('');
    try {
      const res = await onListReleases?.({ source, repos });
      if (releaseReqRef.current !== reqId) return;
      if (!res?.ok) {
        setReleases([]);
        setSelectedTag('');
        setReleasePkg(null);
        setResolvedMirror(null);
        setReleasesError(formatReleaseError(res, 'wiz.rel.listFailed'));
        return;
      }
      const list = Array.isArray(res.releases) ? res.releases : [];
      setReleases(list);
      if (res.source) {
        setResolvedMirror({ source: res.source, latencyMs: res.latencyMs });
      }
      if (!list.length) {
        setSelectedTag('');
        setReleasePkg(null);
        setReleasesError(t('wiz.rel.empty'));
        return;
      }
      const first = list[0];
      setSelectedTag(first.tag);
      loadReleasePackage(source, repos, first);
    } catch (error) {
      if (releaseReqRef.current !== reqId) return;
      setReleases([]);
      setSelectedTag('');
      setReleasePkg(null);
      setResolvedMirror(null);
      setReleasesError(formatReleaseError(error, 'wiz.rel.listFailed'));
    } finally {
      if (releaseReqRef.current === reqId) setReleasesLoading(false);
    }
  }, [formatReleaseError, giteeRepo, loadReleasePackage, onListReleases, pkgSource, t]);

  useEffect(() => {
    if (step !== 4 || lutOnly) return;
    if (pkgSource === 'builtin') return;
    if (!releases.length && !releasesLoading && !releasesError) {
      refreshReleases(pkgSource);
    }
  }, [step, lutOnly, pkgSource, releases.length, releasesLoading, releasesError, refreshReleases]);

  function switchSource(nextSource) {
    if (nextSource === pkgSource) return;
    releaseReqRef.current++;
    pkgReqRef.current++;
    setPkgSource(nextSource);
    setReleases([]);
    setReleasesError('');
    setReleaseError('');
    setReleasePkg(null);
    setResolvedMirror(null);
    setSelectedTag('');
    setConflictNote('');
    if (nextSource === 'builtin') {
      setSelectedPlugins(BUILTIN_PLUGINS.filter(p => p.default_enabled).map(p => p.name));
    } else {
      setSelectedPlugins([]);
      refreshReleases(nextSource);
    }
  }

  function handleSelectTag(nextTag) {
    setSelectedTag(nextTag);
    const found = releases.find(item => item.tag === nextTag);
    if (found) loadReleasePackage(pkgSource, onlineRepos, found);
  }

  function handleTogglePlugin(name) {
    const { nextSelected, deactivated } = resolvePluginToggle(selectedPlugins, name, availablePlugins);
    setSelectedPlugins(nextSelected);
    if (deactivated.length) {
      setConflictNote(t('wiz.plg.conflictSwitched', { on: name, off: deactivated.join(', ') }));
    } else {
      setConflictNote('');
    }
  }

  function applyPluginPreset(preset) {
    setConflictNote('');
    if (preset === 'default') {
      setSelectedPlugins(
        sortPluginsForList(
          availablePlugins.filter(p => p.default_enabled).map(p => p.name),
          availablePlugins,
        ),
      );
    } else if (preset === 'stable') {
      const stable = availablePlugins.filter(
        p => p.tier !== 'beta' && p.tier !== 'experimental' && !p.requires_net_fw,
      );
      setSelectedPlugins(sortPluginsForList(stable.map(p => p.name), availablePlugins));
    } else if (preset === 'core') {
      setSelectedPlugins([]);
    }
  }

  async function checkCard(action) {
    if (sdBusy) return;
    if (!lutOnly && !onlineReady) {
      setSdError(releaseError || releasesError || t('wiz.rel.notReady'));
      return;
    }
    setSdError('');
    setSdAction(action);
    try {
      const result = await runCardAction(
        action,
        cardMethod === 'pcstorage' ? 'pcstorage' : 'reader',
        {
          onCopySd,
          onVerifySd,
          t,
          extraLuts,
          lutOnly,
          releasePackage: pkgSource === 'builtin' ? null : releasePkg,
          selectedPlugins,
        },
      );
      if (!result) return;
      setSdResult({
        ...result,
        versionLabel: lutOnly ? '' : (pkgSource === 'builtin' ? t('wiz.rel.builtin') : `Luminol ${releasePkg?.tag || selectedTag}`),
        pluginNames: lutOnly ? [] : [...selectedPlugins],
      });
      setDeferred(false);
      setStep(persistent ? 4 : 5);
    } catch (error) {
      setSdResult(null);
      setSdError(error?.message || String(error));
      setStep(4);
    } finally {
      setSdAction(null);
    }
  }

  function backLabelKey() {
    if (step === 4 && prepareFirst && !prepareOnly) return 'wiz.prev';
    if (unconfirmed) return 'wiz.close';
    if (page === 'eject') return 'wiz.prev';
    if (page === 'restore' || page === 'firstUse') return 'wiz.close';
    return step === 1 || step === 4 ? 'wiz.close' : 'wiz.prev';
  }

  function back() {
    if (helpOpen) { setHelpOpen(false); return; }
    if (confirmation) { dismissConfirmation(); return; }
    if (unconfirmed) { requestExit(); return; }
    if (backDisabled) return;
    if (step === 4 && prepareFirst && !prepareOnly) { finishPreparation(); return; }
    if (page === 'eject') { returnToCardOptions(); return; }
    if (step === 1 || step === 4 || page === 'restore' || page === 'firstUse') { onClose?.(); return; }
    if (page === 'battery') { setStep(4); return; }
    if (step === 5) { returnToCardOptions(); return; }
    if (step === 2) setMode('install');
    setStep(current => current - 1);
  }

  function returnToCardOptions() {
    if (page === 'firstUse') setCardOnly(true);
    setSdResult(null);
    setSdError('');
    setDeferred(false);
    setStep(4);
  }

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = back;
    return () => { backHandlerRef.current = null; };
  });

  function finishPreparation() {
    if (prepareOnly) { onClose?.(); return; }
    setPrepareFirst(false);
    setLutOnly(false);
    setSdResult(result => result && { ...result, action: 'previous' });
    setSdError('');
    setStep(1);
  }

  const prepareButton = <button type="button" className="wiz-secondary"
    onClick={() => { setPrepareFirst(true); setLutOnly(false); setStep(4); }}>{t('wiz.card.prepareFirst')}</button>;
  const checkButton = <button type="button" className="wiz-secondary" disabled={sdBusy || !onVerifySd}
    onClick={() => checkCard('verify')}>
    {sdAction === 'verify' && <LoadingOutlined spin />}
    {t(sdAction === 'verify' ? 'wiz.card.checking' : 'wiz.card.checkOnly')}
  </button>;
  const resultTitle = previous ? 'wiz.card.previous' : sdResult?.action === 'copy' ? 'wiz.card.written' : 'wiz.card.checked';
  const resultText = sdResult && t(resultTitle, { count: sdResult.count });

  function renderStep() {
    if (step === 1) {
      if (!connected && device?.mode === 'ptp') {
        return <StepFrame
          art={<ArtConnect />}
          title={t('wiz.s1.ptpTitle')}
          desc={t('wiz.s1.ptpDesc')}
        >
          <div className="wiz-card">
            <ul className="wiz-list">
              <li><i>1</i>{t('wiz.s1.ptpHint1')}</li>
              <li><i>2</i>{t('wiz.s1.ptpHint2')}</li>
            </ul>
          </div>
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" onClick={onOpenConnect}><UsbOutlined />{t('wiz.s1.openConnect')}</button>
            <button type="button" className="wiz-secondary" onClick={() => onRefresh?.(false)}> {t('wiz.s1.recheck')}</button>
            {prepareButton}
          </div>
        </StepFrame>;
      }
      if (!connected) {
        return <StepFrame
          art={<ArtConnect />}
          title={t('wiz.s1.title')}
        >
          <div className="wiz-card">
            <ul className="wiz-list">
              <li><i>1</i>{t('wiz.s1.hint1')}</li>
              <li><i>2</i>{t('wiz.s1.hint2')}</li>
              <li><i>3</i>{t('wiz.s1.hint3')}</li>
            </ul>
          </div>
          {connectError && <ResultBar tone="warn">{connectError}</ResultBar>}
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" disabled={checking} onClick={connect}>
              {checking ? <LoadingOutlined spin /> : <UsbOutlined />}{checking ? t('wiz.s1.checking') : t('wiz.s1.connect')}
            </button>
            <button type="button" className="wiz-secondary" onClick={onOpenConnect}>{t('wiz.s1.openConnect')}</button>
            {prepareButton}
          </div>
        </StepFrame>;
      }
      if (!supported) {
        return <StepFrame art={<ArtConnect />} title={t('wiz.s1.unsupportedTitle')} desc={t('wiz.s1.unsupportedDesc')}>
          {unlock.pb2Error && <ResultBar tone="error" icon={<WarningOutlined />}>{unlock.pb2Error}</ResultBar>}
          <div className="wiz-foot">
            <button type="button" className="wiz-secondary" onClick={onClose}>{t('wiz.close')}</button>
          </div>
        </StepFrame>;
      }
      if (flashInstalled) {
        return <StepFrame title={t('wiz.s1.flashTitle')} desc={t('wiz.s1.flashDesc')}>
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" onClick={() => { setCardOnly(true); setLutOnly(false); setStep(4); }}>
              <FolderOpenOutlined />{t('wiz.card.title')}
            </button>
            <button type="button" className="wiz-secondary" onClick={() => { setCardOnly(true); setLutOnly(true); setStep(4); }}>
              <BgColorsOutlined />{t('wiz.card.copyLutsOnly')}
            </button>
            <button type="button" className="wiz-secondary" onClick={() => startMode('uninstall')}>
              <UndoOutlined />{t('wiz.s1.uninstall')}
            </button>
            <button type="button" className="wiz-secondary" onClick={() => startMode('install')}>
              {t('wiz.s1.reinstall')}
            </button>
          </div>
        </StepFrame>;
      }
      if (ramLoaded || ramStaged) {
        return <StepFrame title={t(ramLoaded ? 'wiz.s1.stateRamActive' : 'wiz.s1.stateRamStaged')} desc={t('wiz.s1.ramDesc')}>
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" onClick={() => startMode('install')}>{t('wiz.s1.upgradeToFlash')}</button>
            <button type="button" className="wiz-secondary" onClick={() => { setPrepareFirst(true); setLutOnly(true); setStep(4); }}>
              <BgColorsOutlined />{t('wiz.card.copyLutsOnly')}
            </button>
            <button type="button" className="wiz-secondary" onClick={() => onSetRam?.(false)}>{t('wiz.s1.restoreRam')}</button>
            {prepareButton}
          </div>
        </StepFrame>;
      }
      return <StepFrame title={t('wiz.s1.readyTitle')}>
        <div className="wiz-card">
          <div className="wiz-chip-row">
            <span className="wiz-chip is-ok"><CheckCircleFilled /> {device?.model || 'DC-S5'}</span>
            {device?.body_version && <span>{t('wiz.s1.fwOk', { v: device.body_version })}</span>}
          </div>
        </div>
        <div className="wiz-foot">
          <button type="button" className="wiz-primary" onClick={() => startMode('install')}>{t('wiz.next')}</button>
          {prepareButton}
        </div>
      </StepFrame>;
    }

    if (step === 2) {
      const uninstall = mode === 'uninstall';
      return <StepFrame
        title={uninstall ? t('wiz.s2.uninstallTitle') : t('wiz.s2.title')}
        desc={!staged && t(uninstall ? 'wiz.s2.uninstallDesc' : 'wiz.s2.desc')}
      >
        {!staged && <label className="wiz-ack">
          <input type="checkbox" checked={ack} onChange={event => setAck(event.target.checked)} />
          <span>{uninstall ? t('wiz.s2.ackUninstall') : t('wiz.s2.ackInstall')}</span>
        </label>}
        {stageError && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined />}>{stageError}</ResultBar>}
        {staged && <ResultBar tone="ok" title={t('wiz.s2.stagedTitle')} icon={<CheckCircleFilled />}>{t('wiz.s2.stagedDesc')}</ResultBar>}
        <div className="wiz-foot">
          {!staged
            ? <button type="button" className="wiz-primary" disabled={!ack || bodyBusy} onClick={stage}>
                {bodyBusy ? <LoadingOutlined spin /> : <SafetyCertificateOutlined />}
                {bodyBusy ? t('wiz.working') : uninstall ? t('wiz.s2.confirmUninstall') : t('wiz.s2.confirm')}
              </button>
            : <button type="button" className="wiz-primary" onClick={() => setStep(3)}>{t('wiz.s2.goTrigger')}</button>}
          {staged && canCancel && <button type="button" className="wiz-secondary" onClick={() => { setStep(3); requestCancel(); }}>{t('wiz.s3.cancel')}</button>}
          {unconfirmed
            ? <button type="button" className="wiz-link" onClick={requestExit}>{t('wiz.s3.leaveUnconfirmed')}</button>
            : <button type="button" className="wiz-secondary" onClick={back} disabled={backDisabled}>{t('wiz.prev')}</button>}
        </div>
      </StepFrame>;
    }

    if (step === 3) {
      return <BodyVerificationStep t={t} mode={mode} result={verifyResult} error={verifyError}
        busy={bodyBusy} connected={connected} onVerify={verify}
        onCancel={requestCancel} onClose={requestExit} />;
    }

    if (page === 'battery') {
      return <BatteryStep t={t} mode={mode} previous={previous} deferred={deferred}
        reader={sdResult?.method === 'reader'} busy={busy} onRestarted={() => setStep(s => s + 1)} />;
    }
    if (page === 'restore') {
      return <StepFrame title={t('wiz.s4.checkRestore')} desc={t('wiz.s4.uninstallStep3')}>
        <div className="wiz-foot"><button type="button" className="wiz-primary" onClick={onClose}>{t('wiz.finish')}</button></div>
      </StepFrame>;
    }

    const ejectTitle = t(sdResult?.method === 'pcstorage' ? 'wiz.card.ejectCamera' : 'wiz.card.ejectCard');
    const cardStatus = <>
      {!previous && sdResult && typeof window !== 'undefined' && !!window.LumixAndroid && <p>{t('wiz.card.androidEject')}</p>}
      {resultText && <p>{resultText}</p>}
      {!previous && sdResult?.versionLabel && <p className="wiz-tip">
        {sdResult.versionLabel}
        {' · '}
        {sdResult.pluginNames?.length
          ? t('wiz.summary.writtenPlugins', { list: sdResult.pluginNames.join('、') })
          : t('wiz.summary.coreOnly')}
      </p>}
      <p className="wiz-tip">{t('wiz.card.recheck')}</p>
    </>;
    if (page === 'eject') {
      return <StepFrame title={ejectTitle} desc={t('wiz.s3.ejectWait')}>
        {cardStatus}
        <div className="wiz-foot">
          <button type="button" className="wiz-primary" disabled={sdBusy} onClick={() => setStep(5)}>{t('wiz.s3.ejected')}</button>
          {checkButton}
        </div>
      </StepFrame>;
    }
    const bodyStatus = persistent && <ResultBar title={t('wiz.s3.verifiedTitle')} icon={<CheckCircleFilled />}>{t('wiz.s3.verifiedDesc')}</ResultBar>;
    if (step === 4 && previous && !prepareFirst) {
      return <StepFrame title={resultText} desc={t('wiz.card.recheck')}>
        {bodyStatus}
        <div className="wiz-foot">
          <button type="button" className="wiz-primary" disabled={sdBusy} onClick={() => { setDeferred(false); setStep(5); }}>{t('wiz.card.reuse')}</button>
          {checkButton}
          <button type="button" className="wiz-link" disabled={sdBusy} onClick={returnToCardOptions}>{t('wiz.card.another')}</button>
        </div>
      </StepFrame>;
    }
    if (step === 4) {
      const canToggleScope = prepareFirst || cardOnly;
      return <StepFrame title={t(lutOnly ? 'wiz.card.lutOnlyTitle' : 'wiz.card.title')}>
        {bodyStatus}
        {canToggleScope && <div className="card-method" role="group" aria-label={t('wiz.card.scopeLabel')}>
          <button type="button" aria-pressed={!lutOnly} disabled={sdBusy} onClick={() => setLutOnly(false)}>
            <strong>{t('wiz.card.scopeAll')}</strong>
            <small>{t('wiz.card.scopeAllSub')}</small>
          </button>
          <button type="button" aria-pressed={lutOnly} disabled={sdBusy} onClick={() => setLutOnly(true)}>
            <strong>{t('wiz.card.scopeLut')}</strong>
            <small>{t('wiz.card.scopeLutSub')}</small>
          </button>
        </div>}
        {!lutOnly && <div className="wiz-card sd-rel-card">
          <div className="wiz-card__head">
            <strong><CloudDownloadOutlined /> {t('wiz.rel.title')}</strong>
            {pkgSource === 'builtin'
              ? <span className="wiz-chip">{t('wiz.rel.builtinChip')}</span>
              : releasePkg?.verified
                ? <span className="wiz-chip is-ok"><SafetyCertificateOutlined /> SHA-256</span>
                : null}
          </div>
          <div className="sd-source-tabs sd-source-tabs--two" role="group" aria-label={t('wiz.rel.sourceLabel')}>
            <button type="button" aria-pressed={pkgSource === 'auto'} disabled={sdBusy} onClick={() => switchSource('auto')}>
              <strong>{t('wiz.rel.auto')}</strong>
              <small>{t('wiz.rel.autoSub')}</small>
            </button>
            <button type="button" aria-pressed={pkgSource === 'builtin'} disabled={sdBusy} onClick={() => switchSource('builtin')}>
              <strong>{t('wiz.rel.builtin')}</strong>
              <small>{t('wiz.rel.builtinSub')}</small>
            </button>
          </div>
          {pkgSource !== 'builtin' && <div className="sd-ver-row">
            <select
              className="sd-ver-select"
              value={selectedTag}
              disabled={sdBusy || releasesLoading || releaseLoading || !releases.length}
              aria-label={t('wiz.rel.versionLabel')}
              onChange={event => handleSelectTag(event.target.value)}
            >
              {!releases.length && <option value="">
                {releasesLoading ? t('wiz.rel.loadingList') : t('wiz.rel.noVersions')}
              </option>}
              {releases.map((item, idx) => {
                const isLatestStable = !item.prerelease && releases.findIndex(r => !r.prerelease) === idx;
                const badge = item.prerelease
                  ? ` (${t('wiz.rel.prerelease')})`
                  : isLatestStable
                    ? ` (${t('wiz.rel.latestStable')})`
                    : '';
                return (
                  <option key={item.tag} value={item.tag}>
                    {item.tag}{badge}{item.publishedAt ? ` · ${item.publishedAt.slice(0, 10)}` : ''}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              className="wiz-secondary sd-ver-refresh"
              disabled={sdBusy || releasesLoading}
              aria-label={t('wiz.rel.refresh')}
              onClick={() => refreshReleases(pkgSource)}
            >
              <ReloadOutlined spin={releasesLoading} />
            </button>
          </div>}
          {releaseLoading && <div className="wiz-tip"><LoadingOutlined spin /> {t('wiz.rel.downloading', { tag: selectedTag })}</div>}
          {pkgSource !== 'builtin' && releasePkg?.ok && !releaseLoading && <div className="wiz-tip">
            {resolvedMirror?.source && (
              resolvedMirror.latencyMs
                ? t('wiz.rel.mirrorPickedMs', {
                    mirror: resolvedMirror.source === 'gitee' ? 'Gitee' : 'GitHub',
                    ms: resolvedMirror.latencyMs,
                  })
                : t('wiz.rel.mirrorPicked', {
                    mirror: resolvedMirror.source === 'gitee' ? 'Gitee' : 'GitHub',
                  })
            )}
            {resolvedMirror?.source ? ' · ' : ''}
            {releasePkg.cached ? t('wiz.rel.cachedReady', { tag: releasePkg.tag }) : t('wiz.rel.ready', { tag: releasePkg.tag })}
            {' · '}S5_DK.BIN ({Math.max(1, Math.round(releasePkg.core.size / 1024))} KB)
          </div>}
          {pkgSource !== 'builtin' && <details className="sd-mirror-cfg">
            <summary>{t('wiz.rel.giteeConfigToggle')}</summary>
            <p className="sd-lut-card__desc">{t('wiz.rel.giteeHint')}</p>
            <div className="sd-repo-row">
              <input
                type="text"
                className="sd-repo-input"
                value={giteeRepo}
                disabled={sdBusy || releasesLoading}
                placeholder={LUMINOL_SOURCES.gitee?.placeholderRepo || 'owner/Luminol'}
                aria-label={t('wiz.rel.giteeRepoLabel')}
                onChange={event => {
                  setGiteeRepo(event.target.value);
                  saveStoredGiteeRepo(event.target.value);
                }}
              />
              <button
                type="button"
                className="wiz-secondary sd-repo-btn"
                disabled={sdBusy || releasesLoading}
                onClick={() => refreshReleases('auto', giteeRepo)}
              >
                {releasesLoading ? <LoadingOutlined spin /> : <ReloadOutlined />}
                {t('wiz.rel.retest')}
              </button>
            </div>
          </details>}
          {(releasesError || releaseError) && pkgSource !== 'builtin' && <ResultBar tone="warn" icon={<WarningOutlined />}>
            <div>{releaseError || releasesError}</div>
            <div className="sd-error-actions">
              <button type="button" className="wiz-link sd-fallback-btn" onClick={() => refreshReleases(pkgSource)}>
                {t('wiz.rel.retry')}
              </button>
              <button type="button" className="wiz-link sd-fallback-btn" onClick={() => switchSource('builtin')}>
                {t('wiz.rel.useBuiltin')}
              </button>
            </div>
          </ResultBar>}
        </div>}
        {!lutOnly && <div className="wiz-card sd-plg-card">
          <div className="wiz-card__head">
            <strong><AppstoreOutlined /> {t('wiz.plg.title')}</strong>
            <span className="wiz-chip">{t('wiz.plg.count', {
              n: availablePlugins.length ? selectedPlugins.length : 0,
              total: availablePlugins.length,
            })}</span>
          </div>
          <p className="sd-lut-card__desc">{t('wiz.plg.hint')}</p>
          {availablePlugins.length > 0 && <div className="sd-plg-presets">
            <button type="button" className="sd-plg-preset" disabled={sdBusy} onClick={() => applyPluginPreset('default')}>{t('wiz.plg.presetDefault')}</button>
            <button type="button" className="sd-plg-preset" disabled={sdBusy} onClick={() => applyPluginPreset('stable')}>{t('wiz.plg.presetStable')}</button>
            <button type="button" className="sd-plg-preset" disabled={sdBusy} onClick={() => applyPluginPreset('core')}>{t('wiz.plg.presetCore')}</button>
          </div>}
          {conflictNote && <div className="wiz-tip"><WarningOutlined /> {conflictNote}</div>}
          {hasNetFwPluginSelected && <div className="wiz-tip"><WarningOutlined /> {t('wiz.plg.netFwWarn')}</div>}
          {availablePlugins.length > 0 ? <>
            <ul className="sd-plg-list">
              {visiblePlugins.map(plg => {
                const checked = selectedPlugins.some(n => n.toLowerCase() === plg.name.toLowerCase());
                const label = isZh ? (plg.title_zh || plg.title) : (plg.title || plg.title_zh);
                const desc = isZh ? (plg.description_zh || plg.description) : (plg.description || plg.description_zh);
                return (
                  <li key={plg.name} className={`sd-plg-row${checked ? ' is-selected' : ''}`}>
                    <label className="sd-plg-label">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={sdBusy}
                        onChange={() => handleTogglePlugin(plg.name)}
                      />
                      <span className="sd-plg-main">
                        <span className="sd-plg-top">
                          <strong>{label}</strong>
                          <code className="sd-plg-file">{plg.name}</code>
                          {plg.tier === 'default' && <span className="sd-plg-tag is-default">{t('wiz.plg.tierDefault')}</span>}
                          {plg.tier === 'beta' && <span className="sd-plg-tag is-beta">Beta</span>}
                          {plg.tier === 'experimental' && <span className="sd-plg-tag is-exp">{t('wiz.plg.tierExp')}</span>}
                          {plg.requires_net_fw && <span className="sd-plg-tag is-net">{t('wiz.plg.netFw')}</span>}
                          {plg.size > 0 && <span className="sd-plg-size">{Math.max(1, Math.round(plg.size / 1024))} KB</span>}
                        </span>
                        {desc && <small className="sd-plg-desc">{desc}</small>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {advancedPlugins.length > 0 && <button
              type="button"
              className="wiz-link sd-plg-more"
              onClick={() => setShowAdvancedPlugins(v => !v)}
            >
              {showAdvancedPlugins
                ? t('wiz.plg.hideAdvanced')
                : t('wiz.plg.showAdvanced', { count: advancedPlugins.length })}
            </button>}
          </> : <p className="sd-lut-card__desc">{releaseLoading || releasesLoading ? t('wiz.rel.loadingList') : t('wiz.plg.empty')}</p>}
        </div>}
        <div className="wiz-card">
          <div className="wiz-card__head">
            <strong><BgColorsOutlined /> {t('wiz.card.lutTitle')}</strong>
            <span className="wiz-chip">LUT/LIST.TXT</span>
          </div>
          <p className="sd-lut-card__desc">{t('wiz.card.lutHint')}</p>
          <ul className="sd-lut-list">
            {BUNDLED_LUT_FILES.map(item => (
              <li key={item.name} className="sd-lut-row">
                <span className="sd-lut-row__name">LUT/{item.name}</span>
                <span className="sd-lut-row__meta"><CheckCircleFilled /> {t('wiz.card.lutBuiltIn')}</span>
              </li>
            ))}
            {extraLuts.map(item => (
              <li key={item.id} className="sd-lut-row">
                <span className="sd-lut-row__name">LUT/{item.name}</span>
                <span className="sd-lut-row__meta">
                  <span>{Math.max(1, Math.round(item.size / 1024))} KB</span>
                  <button
                    type="button"
                    className="sd-lut-remove"
                    disabled={sdBusy}
                    aria-label={t('wiz.card.lutRemove')}
                    onClick={() => removeExtraLut(item.id)}
                  >
                    <CloseOutlined />
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <input
            ref={lutInputRef}
            type="file"
            accept=".cube,.cub,.vlt,.s5l,.CUBE,.CUB,.VLT,.S5L"
            multiple
            hidden
            onChange={event => { handlePickLuts(event.target.files); event.target.value = ''; }}
          />
          <button
            type="button"
            className="wiz-secondary sd-lut-pick"
            disabled={sdBusy}
            onClick={() => lutInputRef.current?.click()}
          >
            <PlusOutlined />{t('wiz.card.lutAdd')}
          </button>
          {lutPickError && <ResultBar tone="warn" icon={<WarningOutlined />}>{lutPickError}</ResultBar>}
        </div>
        <div className="wiz-card sd-connect-card">
          <div className="wiz-card__head">
            <strong><UsbOutlined /> {t('wiz.card.methodLabel')}</strong>
          </div>
          <div className="card-method" role="group" aria-label={t('wiz.card.methodLabel')}>
            <button type="button" aria-pressed={pc} disabled={sdBusy || ramOnly} onClick={() => setCardMethod('pcstorage')}>
              <strong>{t('wiz.card.methodPc')}</strong>
              <small>{t('wiz.card.methodPcSub')}</small>
            </button>
            <button type="button" aria-pressed={!pc} disabled={sdBusy} onClick={() => setCardMethod('reader')}>
              <strong>{t('wiz.card.methodReader')}</strong>
              <small>{t('wiz.card.methodReaderSub')}</small>
            </button>
          </div>
          {pc ? <>
            <ol className="sd-instructions">
              <li>{t('wiz.card.pcStep2')}</li>
              <li>{t('wiz.card.pcStep3')}</li>
              <li>{t(persistent ? 'wiz.s3.ejectWait' : 'wiz.card.pcStep4')}</li>
            </ol>
            <details className="sd-usb-guide">
              <summary>{t('wiz.card.usbGuideToggle')}</summary>
              <p className="wiz-step-desc">{t('wiz.card.pcStep1')}</p>
              <MenuGuideArt pages={usbPages} Screen={UsbMenuScreen} />
            </details>
            <div className="wiz-tip"><UsbOutlined />{t('wiz.card.pcHint')}</div>
          </> : <ol className="sd-instructions">
            <li>{t(ramOnly ? 'wiz.card.readerRam' : 'wiz.card.readerStep1')}</li>
            <li>{t('wiz.card.pcStep3')}</li>
            <li>{t(persistent ? 'wiz.s3.ejectWait' : ramOnly ? 'wiz.card.eject' : 'wiz.card.readerStep3')}</li>
          </ol>}
        </div>
        {!lutOnly && onlineReady && <div className="sd-write-summary">
          <div className="sd-write-summary__line">
            <strong>{t('wiz.summary.readyTitle')}</strong>
            <span>{pkgSource === 'builtin' ? t('wiz.rel.builtin') : `Luminol ${releasePkg?.tag}`}</span>
            <span>·</span>
            <span>{selectedPlugins.length ? t('wiz.summary.plugins', { n: selectedPlugins.length }) : t('wiz.summary.coreOnly')}</span>
            <span>·</span>
            <span>{t('wiz.summary.luts', { n: BUNDLED_LUT_FILES.length + extraLuts.length })}</span>
          </div>
          <small>{t('wiz.summary.safeNote')}</small>
        </div>}
        {ramOnly && <ResultBar tone="warn" title={t('wiz.card.ramWarnTitle')} icon={<WarningOutlined />}>
          {t('wiz.card.ramWarn')}
        </ResultBar>}
        <div className="wiz-foot">
          {sdError && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined />}>{sdError}</ResultBar>}
          <button type="button" className="wiz-primary" disabled={sdBusy || (!lutOnly && !onlineReady)} onClick={() => checkCard('copy')}>
            {sdAction === 'copy' ? <LoadingOutlined spin /> : <FolderOpenOutlined />}
            {t(sdAction === 'copy' ? 'wiz.s5.copying' : lutOnly ? 'wiz.card.writeLuts' : 'wiz.card.write')}
          </button>
          {prepareFirst ? checkButton : <div className="sd-card-alternatives">{checkButton}
          <button type="button" className="wiz-link" disabled={sdBusy}
            onClick={() => { setDeferred(true); setStep(5); }}>{t('wiz.card.later')}</button></div>}
        </div>
      </StepFrame>;
    }

    const afterCheck = ramOnly ? 'wiz.card.eject' : previous || !sdResult ? 'wiz.card.insert'
      : sdResult.method === 'pcstorage' ? 'wiz.card.pcStep4' : 'wiz.card.readerStep3';
    if (prepareFirst) return <StepFrame title={ejectTitle} desc={t(afterCheck)}>
      {cardStatus}
      <div className="wiz-foot">{checkButton}<button type="button" className="wiz-primary" disabled={sdBusy} onClick={finishPreparation}>
        {t(prepareOnly ? 'wiz.finish' : 'wiz.card.returnConnect')}
      </button></div>
    </StepFrame>;

    const firstUse = page === 'firstUse';
    return <StepFrame
      title={deferred ? t('wiz.card.pending') : firstUse || previous || !sdResult ? t('wiz.card.firstUse') : ejectTitle}
      desc={deferred ? t('wiz.card.resume') : firstUse ? null : t(afterCheck)}>
      {!deferred && !firstUse && cardStatus}
      {!deferred && <div className="wiz-card">
        {!firstUse && sdResult && !previous && <strong>{t('wiz.card.firstUse')}</strong>}
        <ol className="sd-instructions"><li>{t('wiz.s4.step3')}</li><li>{t('wiz.s4.step4')}</li></ol>
      </div>}
      <div className="wiz-foot">
        <button type="button" className="wiz-primary" disabled={sdBusy} onClick={onClose}>{t(deferred ? 'wiz.close' : 'wiz.card.seen')}</button>
        {!deferred && !firstUse && checkButton}
        <button type="button" className="wiz-link" disabled={sdBusy} onClick={returnToCardOptions}>{t('wiz.card.title')}</button>
      </div>
    </StepFrame>;
  }

  const backKey = backLabelKey();
  return <>
    <Wizard
      key={page === 'eject' ? 'eject' : 'guide'}
      title={t('wiz.sdext.title')}
      step={Math.min(progress, total)}
      total={total}
      onClose={back}
      backDisabled={backDisabled}
      backLabel={t(backKey)}
      navigation={backKey === 'wiz.close' ? 'close' : backKey === 'wiz.next' ? 'next' : 'back'}
      onHelp={() => setHelpOpen(true)}
      helpLabel={t('wiz.sdext.helpTitle')}
      footer={(busy || sdBusy) && <div className="wiz-tip" role="status"><LoadingOutlined spin />{t(sdBusy ? 'wiz.card.keepConnected' : 'wiz.keepUsb')}</div>}
    >
      {renderStep()}
    </Wizard>
    {confirmation === 'cancel' && canCancel && <Modal title={t('wiz.s3.cancel')} primary={t('wiz.s3.cancel')} secondary={t('wiz.stay')}
      onPrimary={cancelStaged} onSecondary={dismissConfirmation}>
      <p>{t('wiz.cancelHint')}</p>
    </Modal>}
    {confirmation === 'leave' && unconfirmed && <Modal title={t('wiz.s3.leaveTitle')}
      primary={t('wiz.s3.leaveOnly')} secondary={t('wiz.stay')}
      onPrimary={() => onLeaveUnconfirmed?.()} onSecondary={dismissConfirmation}>
      <p>{t(mode === 'uninstall' ? 'wiz.s3.restoreUnconfirmed' : 'wiz.s3.unconfirmed')}</p>
      <p>{t('wiz.s3.leaveHint')}</p>
    </Modal>}
    {helpOpen && <Modal
      title={t('wiz.sdext.helpTitle')}
      primary={t('wiz.gotIt')}
      onPrimary={() => setHelpOpen(false)}
      onSecondary={() => setHelpOpen(false)}
    >
      <p>{t('wiz.sdext.helpIntro')}</p>
      <ul className="wiz-list">
        <li><i>1</i>{t('wiz.sdext.help1')}</li>
        {batteryHelp && <li><i>2</i>{t(mode === 'uninstall' ? 'wiz.sdext.help2' : 'wiz.sdext.installHelp')}</li>}
        <li><i>{batteryHelp ? 3 : 2}</i>{t('wiz.sdext.help3')}</li>
      </ul>
    </Modal>}
  </>;
}

function bodyVerified(result) {
  return result?.ok === true && result?.verified === true;
}

export function verifiedPage({ step, mode, persistent, sdResult }) {
  if (!persistent) return null;
  if (mode === 'uninstall') return step === 4 ? 'battery' : step === 5 ? 'restore' : null;
  if (step === 4) return sdResult && sdResult.action !== 'previous' ? 'eject' : 'prepare';
  return step === 5 ? 'battery' : step === 6 ? 'firstUse' : null;
}

export function BatteryStep({ t, mode, previous, deferred, reader, busy, onRestarted }) {
  return <StepFrame title={t('wiz.s3.batteryTitle')}>
    {mode === 'uninstall' && <ResultBar title={t('wiz.s3.verifiedTitle')} icon={<CheckCircleFilled />}>{t('wiz.s3.verifiedDesc')}</ResultBar>}
    <ol className="wiz-card sd-instructions">
      {(previous || deferred) && <li>{t('wiz.s3.ejectIfMounted')}</li>}
      <li>{t('wiz.s3.disconnect')}</li>
      {mode === 'install' && !deferred && (reader || previous) && <li>{t('wiz.s3.insertCard')}</li>}
      <li>{t('wiz.s3.removeBattery')}</li>
      <li>{t('wiz.s3.reinsert')}</li>
    </ol>
    <div className="wiz-foot"><button type="button" className="wiz-primary" disabled={busy} onClick={onRestarted}>{t('wiz.s3.restarted')}</button></div>
  </StepFrame>;
}

export function BodyVerificationStep({ t, mode, result, error, busy, connected, onVerify, onCancel, onClose }) {
  const uncertain = !connected || !!error || (!!result && !result.notTriggered);
  return <StepFrame title={t(uncertain ? 'wiz.s3.unconfirmed' : 'wiz.guide.title')}>
    {mode === 'uninstall' && <ResultBar tone="warn" title={t('wiz.s3.restartWarning')} icon={<WarningOutlined />}>{t('wiz.s3.wait')}</ResultBar>}
    {uncertain ? <p className="wiz-step-desc">{t('wiz.s3.reconnect')}</p> : <>
      <p className="wiz-step-desc">{t('wiz.guide.intro')}</p>
      <MenuGuideArt />
      <p className="wiz-tip">{t('wiz.guide.phone')}</p>
    </>}
    {error && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined />}>{error}</ResultBar>}
    {result && <ResultBar tone={result.notTriggered ? 'warn' : 'error'} title={result.notTriggered ? t('wiz.s3.notYetTitle') : t('wiz.failed')} icon={<WarningOutlined />}>
      {result.notTriggered ? t('wiz.s3.notYetDesc') : (result.error || t('wiz.s3.failedDesc'))}
    </ResultBar>}
    <div className="wiz-foot">
      <button type="button" className="wiz-primary" disabled={busy} onClick={onVerify}>
        {busy ? <LoadingOutlined spin /> : <CheckCircleFilled />}{busy ? t('wiz.working') : t('wiz.s3.verify')}
      </button>
      {connected && <button type="button" className="wiz-secondary" disabled={busy} onClick={onCancel}>{t('wiz.s3.cancel')}</button>}
      <button type="button" className="wiz-link" onClick={onClose}>{t('wiz.s3.leaveUnconfirmed')}</button>
    </div>
  </StepFrame>;
}

function StepFrame({ art, title, desc, children }) {
  return <>
    <h2 className="wiz-step-title">{title}</h2>
    {desc && <p className="wiz-step-desc">{desc}</p>}
    {art && <div className="wiz-hero">{art}</div>}
    {children}
  </>;
}

export const BUNDLED_LUT_FILES = [
  { name: 'CINEWARM.VLT', path: 'LUT/CINEWARM.VLT', url: './luminol/LUT/CINEWARM.VLT' },
  { name: 'BW_HC.VLT', path: 'LUT/BW_HC.VLT', url: './luminol/LUT/BW_HC.VLT' },
];

const MAX_SD_LUT_BYTES = 3 * 1024 * 1024;
const RESERVED_DOS_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export function sanitizeSdLutFilename(rawName, existingLower = new Set()) {
  const match = String(rawName || '').trim().match(/^(.*?)(\.(?:cube|cub|vlt|s5l))$/i);
  if (!match) return null;
  const ext = match[2].toUpperCase();
  let stem = match[1]
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 48);
  if (!stem || RESERVED_DOS_NAME.test(stem)) stem = 'LUT';
  let candidate = `${stem}${ext}`;
  let idx = 2;
  while (existingLower.has(candidate.toLowerCase())) {
    const suffix = `_${idx++}`;
    candidate = `${stem.slice(0, Math.max(1, 48 - suffix.length))}${suffix}${ext}`;
  }
  return candidate;
}

export function buildLutListTxt(lutNames = []) {
  const lines = [
    '# Lumix DC-S5 SD LUT List (A:\\LUT\\LIST.TXT)',
    '# One LUT filename per line (.S5L / .VLT / .CUB / .CUBE)',
  ];
  const seen = new Set();
  for (const raw of lutNames) {
    const name = String(raw || '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    lines.push(name);
  }
  return `${lines.join('\n')}\n`;
}

function toBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
  }
  return btoa(binary);
}

export async function loadSdPackage({
  extraLuts = [],
  lutOnly = false,
  releasePackage = null,
  selectedPlugins = undefined,
} = {}) {
  const files = [];
  let bytes = 0;
  let pluginCount = 0;
  if (!lutOnly) {
    if (releasePackage?.ok && releasePackage.core?.base64) {
      const allPlugins = Array.isArray(releasePackage.plugins) ? releasePackage.plugins : [];
      const chosen = Array.isArray(selectedPlugins)
        ? sortPluginsForList(selectedPlugins, allPlugins)
        : sortPluginsForList(releasePackage.defaultEnabled || [], allPlugins);
      const chosenSet = new Set(chosen.map(n => n.toLowerCase()));

      bytes += releasePackage.core.size;
      files.push({ path: 'S5_DK.BIN', base64: releasePackage.core.base64 });

      const modListBuf = new TextEncoder().encode(
        buildModListTxt(chosen, allPlugins, { tag: releasePackage.tag, source: releasePackage.source }),
      );
      bytes += modListBuf.length;
      files.push({ path: 'MODS/LIST.TXT', base64: toBase64(modListBuf) });

      for (const plg of allPlugins) {
        if (!chosenSet.has(String(plg.name).toLowerCase())) continue;
        if (!plg.base64) throw new Error(`${plg.path} (empty)`);
        bytes += plg.size;
        pluginCount++;
        files.push({ path: plg.path, base64: plg.base64 });
      }
    } else {
      const chosen = Array.isArray(selectedPlugins)
        ? sortPluginsForList(selectedPlugins, BUILTIN_PLUGINS)
        : sortPluginsForList(BUILTIN_PLUGINS.filter(p => p.default_enabled).map(p => p.name), BUILTIN_PLUGINS);
      const chosenSet = new Set(chosen.map(n => n.toLowerCase()));

      const coreRes = await fetch(BUILTIN_CORE_FILE.url, { cache: 'no-store' });
      if (!coreRes.ok) throw new Error(`${BUILTIN_CORE_FILE.path}: HTTP ${coreRes.status}`);
      const coreBuf = new Uint8Array(await coreRes.arrayBuffer());
      if (!coreBuf.length) throw new Error(`${BUILTIN_CORE_FILE.path} (0 B)`);
      bytes += coreBuf.length;
      files.push({ path: BUILTIN_CORE_FILE.path, base64: toBase64(coreBuf) });

      const modListBuf = new TextEncoder().encode(
        buildModListTxt(chosen, BUILTIN_PLUGINS, { tag: 'builtin' }),
      );
      bytes += modListBuf.length;
      files.push({ path: 'MODS/LIST.TXT', base64: toBase64(modListBuf) });

      for (const item of BUILTIN_PLUGINS) {
        if (!chosenSet.has(item.name.toLowerCase())) continue;
        const response = await fetch(item.url, { cache: 'no-store' });
        if (!response.ok) throw new Error(`${item.path}: HTTP ${response.status}`);
        const buffer = new Uint8Array(await response.arrayBuffer());
        if (!buffer.length) throw new Error(`${item.path} (0 B)`);
        bytes += buffer.length;
        pluginCount++;
        files.push({ path: item.path, base64: toBase64(buffer) });
      }
    }
  }
  const lutNames = [];
  const usedLutNames = new Set();
  for (const item of BUNDLED_LUT_FILES) {
    const response = await fetch(item.url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${item.path}: HTTP ${response.status}`);
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (!buffer.length) throw new Error(`${item.path} (0 B)`);
    bytes += buffer.length;
    lutNames.push(item.name);
    usedLutNames.add(item.name.toLowerCase());
    files.push({ path: item.path, base64: toBase64(buffer) });
  }
  for (const extra of Array.isArray(extraLuts) ? extraLuts : []) {
    if (!extra?.bytes?.length) continue;
    const safeName = sanitizeSdLutFilename(extra.name || extra.originalName, usedLutNames);
    if (!safeName) continue;
    usedLutNames.add(safeName.toLowerCase());
    lutNames.push(safeName);
    bytes += extra.bytes.length;
    files.push({ path: `LUT/${safeName}`, base64: toBase64(extra.bytes) });
  }
  const listBuf = new TextEncoder().encode(buildLutListTxt(lutNames));
  bytes += listBuf.length;
  files.push({ path: 'LUT/LIST.TXT', base64: toBase64(listBuf) });
  return { files, bytes, lutCount: lutNames.length, pluginCount };
}

export async function runCardAction(action, method, {
  onCopySd,
  onVerifySd,
  t,
  extraLuts = [],
  lutOnly = false,
  releasePackage = null,
  selectedPlugins = undefined,
}) {
  const run = action === 'copy' ? onCopySd : action === 'verify' ? onVerifySd : undefined;
  if (!run) throw new Error(t('wiz.failed'));
  const { files, bytes } = await loadSdPackage({ extraLuts, lutOnly, releasePackage, selectedPlugins });
  const res = await run(files, method);
  if (res?.canceled) return null;
  if (res?.ok !== true) {
    const key = { SD_VERIFY: 'wiz.card.checkFailed', SD_SYNC: 'wiz.card.syncFailed', SD_WRITE: 'wiz.s5.copyFailed' }[res?.code];
    const message = key ? t(key) : res?.error || t('wiz.failed');
    throw new Error(res?.path ? `${res.path} · ${message}` : message);
  }
  const count = Array.isArray(res.files) ? res.files.length : res.files;
  if (count !== files.length || res.bytes !== bytes || res.verifiedOnly !== (action === 'verify')) {
    throw new Error(t('wiz.card.checkFailed'));
  }
  return { action, method, count };
}
