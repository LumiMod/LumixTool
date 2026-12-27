import { useAudioPreview } from './hooks/useAudioPreview';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ConfigProvider } from 'antd';
import {
  ArrowLeftOutlined, BgColorsOutlined, CameraOutlined, CheckCircleFilled, CloudDownloadOutlined, UploadOutlined,
  DatabaseOutlined, DownOutlined, DownloadOutlined, EditOutlined, ExpandOutlined, ExportOutlined, FolderOpenOutlined,
  GithubOutlined, GlobalOutlined, LockOutlined, PauseOutlined, PlayCircleOutlined,
  ReloadOutlined, RightOutlined, SafetyCertificateOutlined, ScanOutlined, SettingOutlined,
  SoundOutlined, UndoOutlined, UsbOutlined, WarningOutlined,
} from '@ant-design/icons';
import OpenGate from './tools/OpenGate';
import LutDirect from './tools/lut/LutDirect';
import FirmwareUpdate from './tools/firmware/FirmwareUpdate';
import SdExtensionWizard from './tools/sdext/SdExtensionWizard';
import FactoryRestoreWizard from './tools/restore/FactoryRestoreWizard';
import officialRestore from './official-restore.json';
import Memory from './tools/memory/Memory';
import { decodeAudio, MAX_SECONDS } from './tools/focus-sound/audio.mjs';
import Waveform from './tools/focus-sound/Waveform';
import { catalog, COMMON_PRESETS, localizePreset, orderedCatalog, soundName, soundNote } from './tools/sounds/catalog';
import { slotState } from './tools/sounds/state.mjs';
import { BLOCK, liveRegions, memoryStats, planAllocation } from '../memory.mjs';
import { applySoundBatch, GITHUB_REPO_URL, invokeNative, openExternal, restoreSoundBatch } from './mobileApi';
import MobileButtonGuide from './MobileButtonGuide';
import LanguagePicker from './components/LanguagePicker';
import CameraModelSheet from './components/CameraModelSheet';
import { observeCameraMotion } from './components/cameraMotion.mjs';
import { I18nProvider, LANGUAGES, useI18n } from './i18n';
import { CameraModelProvider, useCameraModel } from './cameraModels';
import './mobile.css';

export default function MobileApp({ initialLang = null, initialModel = null } = {}) {
  return <I18nProvider initialLang={initialLang}>
    <CameraModelProvider initialModelId={initialModel}>
      <MobileAppShell />
      <LanguagePicker />
    </CameraModelProvider>
  </I18nProvider>;
}

/* Screenshot / docs preview entry: ?preview=home | sdext-3 | restore-2 */
function readPreview() {
  try {
    const params = new URLSearchParams(globalThis.location?.search || '');
    const value = params.get('preview');
    if (!value) return null;
    const card = params.get('card') === 'reader' ? 'reader' : 'pcstorage';
    if (value === 'home') return { page: null, step: 1, card };
    const [tool, stepText] = value.split('-');
    if (tool === 'sdext' || tool === 'restore') {
      return { page: tool, step: Math.max(1, Number(stepText) || 1), card };
    }
  } catch { /* ignore */ }
  return null;
}

function MobileAppShell() {
  const { lang, setLang, t } = useI18n();
  const { model: cameraModel } = useCameraModel();
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const modelPickerOpenRef = useRef(false);
  modelPickerOpenRef.current = modelPickerOpen;
  const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.5.1';
  const writeLabel = t('status.busy');
  const keepAwakeHint = t('mobile.audio.keepAwake');
  const restartHint = t('mobile.audio.restartHint');
  const [lutView, setLutView] = useState(() => globalThis.history?.state?.lutView?.page || 'home');
  const [previewNav] = useState(readPreview);
  const pages = {
    camera: t('nav.connection'),
    lut: t(lutView === 'guide' ? 'lut.guideTitle' : lutView === 'transfer' ? 'lut.transferTitle' : 'mobile.home.lutTitle'),
    formats: t('mobile.home.formatsTitle'),
    audio: t('mobile.home.audioTitle'),
    luminol: t('mobile.home.luminolTitle'),
    sdext: t('mobile.home.sdextTitle'),
    firmware: t('mobile.home.firmwareTitle'),
    memory: t('mobile.home.memoryTitle'),
    restore: t('mobile.home.restoreTitle'),
    settings: t('settings.title'),
  };

  const [page, setPage] = useState(() => previewNav?.page ?? ((typeof history !== 'undefined' ? history.state?.tool : null) || null));
  const [lutSession, setLutSession] = useState(page === 'lut' ? 1 : 0);
  const [lutPending, setLutPending] = useState(false);
  const lutBack = useRef(null);
  const sdBack = useRef(null);
  const fwBack = useRef(null);
  const restoreBack = useRef(null);
  const returnFocus = useRef(null);
  useEffect(() => {
    const restorePage = () => {
      returnFocus.current = history.state?.returnFocus || null;
      setPage(history.state?.tool || null);
    };
    window.addEventListener('popstate', restorePage);
    return () => window.removeEventListener('popstate', restorePage);
  }, []);

  const heading = useRef(null);
  const pageRef = useRef(page);
  pageRef.current = page;

  const goBack = useCallback(() => {
    if (pageRef.current === 'lut' && lutBack.current?.()) return;
    if (history.state?.appEntry) { history.back(); return; }
    setPage(null);
    try { history.replaceState(null, '', window.location.pathname); } catch {}
  }, []);

  useEffect(() => {
    window.__lumixBack = () => {
      if (modelPickerOpenRef.current) {
        setModelPickerOpen(false);
        return true;
      }
      if (pageRef.current === 'restore' && restoreBack.current) { restoreBack.current(); return true; }
      if ((pageRef.current === 'sdext' || pageRef.current === 'luminol') && sdBack.current) { sdBack.current(); return true; }
      if (pageRef.current === 'firmware' && fwBack.current) { fwBack.current(); return true; }
      if (pageRef.current) {
        goBack();
        return true;
      }
      return false;
    };
    return () => { delete window.__lumixBack; };
  }, [goBack]);

  function openTool(tool) {
    if (page === tool) return;
    returnFocus.current = null;
    if (tool === 'lut') setLutSession(current => current + 1);
    try {
      history.replaceState({ ...history.state, returnFocus: document.activeElement?.id || (!page && 'tool-' + tool) }, '');
      history.pushState({ tool, from: page, appEntry: true }, '', '#' + tool);
    } catch {}
    setPage(tool);
  }

  const [device, setDevice] = useState({ connected: false, mode: 'none', mock: false });
  const [checking, setChecking] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [progress, setProgress] = useState(null);
  const [pendingFlashCommit, setPendingFlashCommit] = useState(null);
  const busyRef = useRef(false);
  const sdSession = useRef(null);
  const statusRequest = useRef(0);
  useLayoutEffect(() => {
    if (page !== 'sdext') return;
    const session = new AbortController();
    sdSession.current = session;
    return () => {
      session.abort();
      sdSession.current = null;
    };
  }, [page]);

  const leaveSdUnconfirmed = useCallback(() => {
    sdSession.current?.abort();
    statusRequest.current++;
    setChecking(false);
    setDevice({ connected: false, mode: 'none' });
    goBack();
  }, [goBack]);

  // Audio page state
  const [slotTab, setSlotTab] = useState('common'); // 'common' | 'all'
  const [presetId, setPresetId] = useState(COMMON_PRESETS[0].id);
  const [selected, setSelected] = useState([1]);
  const [audio, setAudio] = useState(null);
  const [audioError, setAudioError] = useState('');
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [burnResult, setBurnResult] = useState(null);
  const [editingSlot, setEditingSlot] = useState(null);
  const [editingText, setEditingText] = useState('');
  const [confirmRestoreTarget, setConfirmRestoreTarget] = useState(undefined);
  const [showAdvancedMem, setShowAdvancedMem] = useState(false);
  const [linkError, setLinkError] = useState('');

  const { playing, stopPreview, preview } = useAudioPreview();

  const refreshDevice = useCallback(async (requestPermission = false) => {
    if (busyRef.current) return null;
    const request = ++statusRequest.current;
    const signal = sdSession.current?.signal;
    setChecking(true);
    try {
      const res = await invokeNative('status', { requestPermission }, signal);
      if (request !== statusRequest.current || signal?.aborted) return null;
      if (res && !res.busy) setDevice(res);
      return res;
    } finally {
      if (request === statusRequest.current) setChecking(false);
    }
  }, []);

  const runExclusive = useCallback(async (label, task, refreshAfter = true) => {
    if (busyRef.current) return { ok: false, error: t('status.busy') };
    const session = sdSession.current;
    busyRef.current = true;
    stopPreview();
    setBusyLabel(label);
    setProgress(null);
    try {
      return await task();
    } finally {
      busyRef.current = false;
      setBusyLabel('');
      setProgress(null);
      if (refreshAfter && !session?.signal.aborted) {
        const refresh = refreshDevice(false);
        // The wizard must receive the actual result even if the camera
        // restarts and its follow-up status query never returns.
        if (!session) await refresh;
      }
    }
  }, [stopPreview, t, refreshDevice]);

  const sdSetRam = useCallback(enable => runExclusive(
    enable ? t('fw.lumRamEnablingLabel') : t('fw.lumRamRestoringLabel'),
    () => invokeNative('setLuminolRam', { enable }),
  ), [runExclusive, t]);

  const sdStage = useCallback(({ action }) => runExclusive(
    t('fw.lumStagingLabel'),
    () => invokeNative('stageFlashUnlock', { action, cinema: false, profile: 'luminol' }, sdSession.current?.signal),
  ), [runExclusive, t]);

  const sdVerify = useCallback(({ action }) => runExclusive(
    t('fw.lumVerifyingLabel'),
    () => invokeNative('verifyFlashUnlock', { action, cinema: false, profile: 'luminol' }, sdSession.current?.signal),
  ), [runExclusive, t]);

  const sdCancel = useCallback(() => runExclusive(
    t('fw.lumCancellingLabel'),
    () => invokeNative('cancelFlashUnlock', {}, sdSession.current?.signal),
  ), [runExclusive, t]);

  const copySdPackage = useCallback(async (files, cardMethod) => {
    if (typeof window !== 'undefined' && typeof window.api?.copySdPackage === 'function') {
      return window.api.copySdPackage({ files, cardMethod });
    }
    return invokeNative('copySdPackage', { files, cardMethod });
  }, []);

  const verifySdPackage = useCallback((files, cardMethod) => {
    if (typeof window !== 'undefined' && typeof window.api?.verifySdPackage === 'function') {
      return window.api.verifySdPackage({ files, cardMethod });
    }
    return invokeNative('verifySdPackage', { files });
  }, []);

  const listLuminolReleases = useCallback(options => {
    if (typeof window !== 'undefined' && typeof window.api?.listLuminolReleases === 'function') {
      return window.api.listLuminolReleases(options);
    }
    return invokeNative('listLuminolReleases', options || {});
  }, []);

  const fetchLuminolRelease = useCallback(options => {
    if (typeof window !== 'undefined' && typeof window.api?.fetchLuminolRelease === 'function') {
      return window.api.fetchLuminolRelease(options);
    }
    return invokeNative('fetchLuminolRelease', options || {});
  }, []);

  useEffect(() => {
    void refreshDevice(false);
    const onProgress = event => {
      if (event.detail && Number.isFinite(event.detail.total) && event.detail.total > 0) {
        setProgress(event.detail);
      }
    };
    const onUsb = event => {
      if (event.detail?.reason === 'detached' && sdSession.current) {
        statusRequest.current++;
        setDevice({ connected: false, mode: 'none' });
        setChecking(false);
      }
      if (event.detail?.reason === 'detached' || event.detail?.reason === 'attached') {
        setPendingFlashCommit(null);
      }
      if (!busyRef.current) void refreshDevice(event.detail?.reason === 'attached');
    };
    window.addEventListener('lumix-progress', onProgress);
    window.addEventListener('lumix-usb', onUsb);
    return () => {
      window.removeEventListener('lumix-progress', onProgress);
      window.removeEventListener('lumix-usb', onUsb);
    };
  }, [refreshDevice]);

  useEffect(() => {
    if (page !== 'audio') stopPreview();
    const target = returnFocus.current && document.getElementById(returnFocus.current);
    returnFocus.current = null;
    window.scrollTo(0, 0);
    // Restore the originating control after the destination has restored its own view.
    if (target) {
      const frame = requestAnimationFrame(() => target.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
    heading.current?.focus({ preventScroll: true });
  }, [page, stopPreview]);

  const isBusy = !!busyLabel || checking || (page === 'lut' && lutPending);
  const ready = !!device?.connected && !!device?.soundTable?.ok;
  const firmwareBlocked = !!device?.connected && device?.verified === false;
  const soundTable = device?.soundTable;
  const entries = soundTable?.entries || [];
  const originals = soundTable?.originals || {};
  const labels = soundTable?.labels || {};
  const memoryMap = device?.memoryMap || null;
  const live = liveRegions(entries);
  const stats = memoryStats(memoryMap, entries);
  const activePresetRaw = COMMON_PRESETS.find(p => p.id === presetId) || COMMON_PRESETS[0];
  const activePreset = localizePreset(activePresetRaw, lang);
  const activeIndices = slotTab === 'common' ? activePreset.indices : selected;
  const plan = audio && activeIndices.length ? planAllocation(memoryMap, entries, activeIndices, audio.samples) : null;

  useEffect(() => { setBurnResult(null); }, [slotTab, presetId, selected]);

  useEffect(() => {
    if (!device?.connected || device?.error) {
      setPendingFlashCommit(null);
      return;
    }
    const currentKey = device.deviceSessionKey || (device.mock ? 'mock' : null);
    setPendingFlashCommit(prev => {
      if (!prev) return null;
      if (!currentKey || prev.sessionKey !== currentKey) return null;
      return prev;
    });
  }, [device?.connected, device?.error, device?.deviceSessionKey, device?.mock]);

  async function exitMock() {
    if (isBusy) return;
    await runExclusive(t('status.busy'), async () => {
      await invokeNative('setMock', { enabled: false });
      setPendingFlashCommit(null);
      setBurnResult(null);
      return { ok: true };
    });
  }

  async function selectFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    stopPreview();
    setAudio(null);
    setAudioError('');
    setBurnResult(null);
    setLoadingAudio(true);
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error('File > 100 MB');
      setAudio(await decodeAudio(await file.arrayBuffer(), file.name));
    } catch (err) {
      setAudioError(err.message || 'Unable to decode audio');
    } finally {
      setLoadingAudio(false);
    }
  }

  async function handleApplySounds() {
    if (isBusy || !ready || firmwareBlocked || !audio || !activeIndices.length) return;
    setBurnResult(null);
    setConfirmRestoreTarget(undefined);
    const response = await runExclusive(writeLabel, () => applySoundBatch({
      indices: activeIndices,
      pcm: audio.pcm,
      samples: audio.samples,
      version: soundTable.version,
      currentMap: memoryMap,
      entries,
    }));

    const succeeded = response?.succeeded || [];
    setBurnResult({
      ok: !!response?.ok,
      changed: !!response?.ok || succeeded.length > 0,
      rescan: !!response?.rescan || response?.error === 'region not free',
      title: response?.ok ? (device.mock ? 'Mock OK' : 'OK') : succeeded.length ? 'Partial' : 'Failed',
      text: response?.ok
        ? (device.mock ? 'Mock updated.' : restartHint)
        : (response?.error || 'Write failed'),
    });
  }

  async function handleRestoreSounds(target) {
    if (isBusy || !ready || firmwareBlocked) return;
    setConfirmRestoreTarget(undefined);
    setBurnResult(null);
    const indices = target == null ? null : Array.isArray(target) ? target : [target];
    const response = await runExclusive(t('status.busy'), () => restoreSoundBatch({
      indices,
      version: soundTable.version,
    }));
    setBurnResult({
      ok: !!response?.ok,
      changed: !!response?.ok,
      title: response?.ok ? t('mobile.audio.restore') : 'Failed',
      text: response?.ok ? (device.mock ? 'Mock restored.' : restartHint) : (response?.error || 'Restore failed'),
    });
  }

  async function handleScanMemory() {
    if (isBusy || !device?.connected) return;
    const res = await runExclusive(t('status.busy'), () => invokeNative('scanMemory'));
    setBurnResult({
      ok: !!res?.ok,
      changed: false,
      text: res?.ok ? 'OK' : (res?.error || 'Scan failed'),
    });
  }

  async function saveSlotLabel(index) {
    if (!soundTable?.version) return;
    const res = await invokeNative('renameSound', {
      version: soundTable.version,
      index,
      label: editingText,
    });
    if (res?.ok) {
      setEditingSlot(null);
      await refreshDevice(false);
    }
  }

  function toggleSlotSelection(index) {
    setSelected(prev => (prev.includes(index) ? prev.filter(i => i !== index) : [...prev, index].sort((a, b) => a - b)));
  }

  async function handleSupportAuthor() {
    setLinkError('');
    const res = await openExternal(GITHUB_REPO_URL);
    if (res && res.ok === false) {
      setLinkError(res.error || t('support.error'));
    }
  }

  const entryByIndex = new Map(entries.map(e => [e.index, e]));
  const allRows = orderedCatalog.map(item => ({ ...item, ...entryByIndex.get(item.index) }));

  const cameraConnected = !!device?.connected && !device.error;
  let cameraHint = t('mobile.home.firmwareHint');
  if (checking) cameraHint = t('status.checking');
  else if (cameraConnected && device.verified) cameraHint = t('mobile.home.fwLabel') + (device.unlock?.unlocked ? t('mobile.home.unlocked6k') : '');
  else if (cameraConnected && device.body_version) cameraHint = t('mobile.camera.fwBad', { ver: device.body_version });
  else if (cameraConnected) cameraHint = t('nav.connection');
  else if (device?.mode === 'ptp') cameraHint = t('status.needService');
  else if (device?.error) cameraHint = t('status.error');

  const returnPageTitle = pages[globalThis.history?.state?.from] || t('nav.tools');

  const pct = progress && progress.total > 0
    ? Math.min(100, Math.max(0, Math.round((progress.done / progress.total) * 100)))
    : 0;

  const pillText = busyLabel
    ? t('status.busy')
    : checking
      ? t('status.checking')
      : device?.connected
        ? (device.mock ? t('status.connectedMock') : t('status.connectedModel', { model: cameraModel.shortName }))
        : device?.mode === 'ptp'
          ? t('status.needService')
          : t('status.disconnected');

  const cameraPreview = useRef(null);
  useEffect(() => {
    if (!page && !modelPickerOpen && cameraPreview.current) return observeCameraMotion(cameraPreview.current);
  }, [page, modelPickerOpen]);

  return <ConfigProvider theme={{ token: { borderRadius: 12 } }}>
    <main className="mobile-shell">
      <header className={'mobile-bar' + (page ? ' mobile-bar--tool' : '')}>
        {page && <button className="back-key" aria-label={t('nav.back')} disabled={page === 'lut' && lutPending} onClick={goBack}><ArrowLeftOutlined /></button>}
        {page
          ? <h1 id="mobile-page-heading" className="mobile-title" ref={heading} tabIndex={-1}>{pages[page]}</h1>
          : <div className="wordmark"><CameraOutlined aria-hidden="true" />Lumix<span>Tool</span></div>}
        <div className="mobile-bar__right">
          <button
            type="button"
            id="headerDevicePill"
            className={'status-pill' + (device?.connected ? ' is-connected' : device?.mode === 'ptp' ? ' is-warn' : '')}
            title={pillText}
            disabled={isBusy || page === 'camera'}
            onClick={() => openTool('camera')}
          >
            <i aria-hidden="true" />
            {page && <UsbOutlined className="status-pill__usb" aria-hidden="true" />}
            <span className="status-pill__text">{pillText}</span>
          </button>
          <button
            type="button"
            id="headerSettingsBtn"
            className={'icon-pill' + (page === 'settings' ? ' is-active' : '')}
            aria-label={t('nav.settings')}
            disabled={isBusy || page === 'settings'}
            onClick={() => openTool('settings')}
          >
            <SettingOutlined />
          </button>
        </div>
      </header>

      <div className="mobile-content">

        {device?.mock && <div className="mock-strip" role="status">
          <span>{t('mobile.mockStrip')}</span>
          <button type="button" disabled={isBusy} onClick={exitMock}>{t('mobile.mockExit')}</button>
        </div>}

        {/* 首页 */}
        {!page && <nav aria-label={t('nav.tools')} className="home-grid">
          <div ref={cameraPreview} className="hero-card" onPointerDown={tiltCameraPreview} onPointerMove={tiltCameraPreview} onPointerLeave={resetCameraPreview}
            onPointerCancel={resetCameraPreview} onPointerUp={event => { if (event.pointerType !== 'mouse') resetCameraPreview(event); }}>
            <div className="hero-card__copy">
              <button
                id="btnCameraModelSwitcher"
                type="button"
                className="hero-model"
                aria-label={t('model.switchAria')}
                aria-haspopup="dialog"
                aria-expanded={modelPickerOpen}
                disabled={isBusy}
                onClick={() => setModelPickerOpen(true)}
              >
                <span>{cameraModel.displayName}</span>
                <DownOutlined aria-hidden="true" />
              </button>
              <p>{cameraHint}</p>
              <button type="button" id="tool-camera" className="hero-action" onClick={() => openTool('camera')}>
                <UsbOutlined />{t(cameraConnected ? 'mobile.home.deviceDetails' : 'mobile.home.cameraConnect')}
              </button>
            </div>
            <div className="hero-card__visual" aria-hidden="true">
              <div className="camera-floor-shadow" />
              <div className="camera-preview">
                <img src={cameraModel.frontImage} alt="" draggable={false} />
                <i className="camera-lens-glint" />
              </div>
            </div>
          </div>

          <section className="home-section" aria-labelledby="homePrimaryTitle">
            <header className="home-section__head">
              <h2 id="homePrimaryTitle">{t('mobile.home.primary')}</h2>
            </header>
            <div className="menu-card">
              <MenuEntry
                id="luminol"
                icon={<CloudDownloadOutlined />}
                title={t('mobile.home.luminolTitle')}
                desc={t('mobile.home.luminolSub')}
                openTool={openTool}
              />
              <MenuEntry
                id="sdext"
                icon={<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                  <path d="M6 3h9l4 4v14H5V4zM8 4v5m3-5v5m3-5v5" />
                </svg>}
                title={t('mobile.home.sdextTitle')}
                desc={t('mobile.home.sdextSub')}
                badge={device?.unlock?.permanentLuminol
                  ? t('mobile.home.sdextOn')
                  : device?.unlock?.ramLuminolState === 'active'
                    ? t('mobile.home.sdextRunning')
                    : null}
                openTool={openTool}
              />
            </div>
          </section>

          <section className="home-section" aria-labelledby="homeExperienceTitle">
            <header className="home-section__head">
              <h2 id="homeExperienceTitle">{t('mobile.home.experience')}</h2>
            </header>
            <div className="menu-card">
              {cameraModel.mobileTools.includes('lut') && <MenuEntry
                id="lut"
                icon={<BgColorsOutlined />}
                title={t('mobile.home.lutTitle')}
                badge={device?.lut?.enabled ? t('mobile.home.lutBadge') : null}
                openTool={openTool}
              />}
              {cameraModel.mobileTools.includes('formats') && <MenuEntry
                id="formats"
                icon={<ExpandOutlined />}
                title={t('mobile.home.formatsTitle')}
                badge={device?.unlock?.unlocked ? t('mobile.home.formatsBadge') : null}
                openTool={openTool}
              />}
              {cameraModel.mobileTools.includes('audio') && <MenuEntry
                id="audio"
                icon={<SoundOutlined />}
                title={t('mobile.home.audioTitle')}
                badge={live.length ? t('mobile.home.audioBadge', { count: live.length }) : null}
                openTool={openTool}
              />}
              {cameraModel.mobileTools.includes('firmware') && <MenuEntry
                id="firmware"
                icon={<SafetyCertificateOutlined />}
                title={t('mobile.home.firmwareTitle')}
                badge={device?.updateBypass?.readyToFlash ? t('mobile.home.firmwareBadge') : null}
                openTool={openTool}
              />}
              {cameraModel.mobileTools.includes('memory') && <MenuEntry
                id="memory"
                icon={<DatabaseOutlined />}
                title={t('mobile.home.calTitle')}
                openTool={openTool}
              />}
              {cameraModel.id === officialRestore.modelId && <MenuEntry
                id="restore"
                icon={<UndoOutlined />}
                title={t('mobile.home.restoreTitle')}
                openTool={openTool}
              />}
            </div>
          </section>

          <button id="btnSupportAuthor" type="button" className="home-repo" onClick={handleSupportAuthor}>
            <GithubOutlined />{t('support.btn')}<ExportOutlined />
          </button>
          {linkError && <div role="alert" className="notice-bar is-error">
            <WarningOutlined />
            <span>{linkError}</span>
          </div>}
        </nav>}

        {/* 连接相机页 */}
        {page === 'camera' && <section className="stack">
          {!device?.connected && <MobileButtonGuide />}

          {device?.mode === 'ptp' && <div className="notice-bar is-warn">
            <WarningOutlined />
            <span>{t('mobile.camera.ptpWarn')}</span>
          </div>}

          {device?.connected && <div className="white-card">
            <div className="kv-list">
              <div><span>{t('mobile.camera.device')}</span><strong>{cameraModel.displayName} {device.mock ? '(Mock)' : ''}</strong></div>
              <div><span>{t('mobile.camera.fw')}</span><strong>{device.verified ? t('mobile.camera.fwOk') : t('mobile.camera.fwBad', { ver: device.body_version })}</strong></div>
              <div><span>{t('mobile.camera.unlock6k')}</span><strong>{device.unlock?.unlocked ? t('mobile.camera.unlocked') : t('mobile.camera.locked')}</strong></div>
              <div><span>{t('mobile.camera.customSound')}</span><strong>{live.length ? t('mobile.camera.customCount', { count: live.length }) : t('mobile.camera.stockSound')}</strong></div>
            </div>
          </div>}

          {device?.error && !device?.connected && device?.mode !== 'ptp' && <div className="notice-bar is-error">
            <WarningOutlined />
            <span>{device.error}</span>
          </div>}

          {device?.connected && <button type="button" className="primary-btn" disabled={isBusy} onClick={goBack}>
            {t('mobile.camera.backTo', { tool: returnPageTitle })}
          </button>}
          <button id="btnConnectCamera" className={device?.connected ? 'ghost-btn' : 'primary-btn'} disabled={isBusy} onClick={() => refreshDevice(true)}>
            {checking ? <ReloadOutlined spin /> : <UsbOutlined />}
            {checking ? t('mobile.camera.connecting') : device?.connected ? t('mobile.camera.refresh') : t('mobile.camera.connect')}
          </button>
        </section>}

        {/* 实时 LUT 直出页 */}
        {(lutSession > 0 || page === 'lut') && <div hidden={page !== 'lut'}><LutDirect
          key={lutSession}
          active={page === 'lut'}
          backHandlerRef={lutBack}
          onBusyChange={setLutPending}
          onViewChange={setLutView}
          mobile
          deviceState={device}
          busy={isBusy}
          progress={progress}
          onOpenConnect={() => openTool('camera')}
          onSetLut={({ enable, mode, playbackFix }) => runExclusive(
            enable ? t('lut.enabling') : t('lut.restoring'),
            () => invokeNative('setLut', { enable, mode, playbackFix }),
          )}
          onUploadLutSlot={({ slot, beefBase64 }) => runExclusive(
            t('lut.uploadingSlot'),
            () => invokeNative('uploadLutSlot', { slot, beefBase64 }),
            false,
          )}
          onSaveVlt={(filename, content) => invokeNative('saveVlt', { filename, content })}
        /></div>}

        {/* 片门全开解锁页 */}
        {page === 'formats' && <OpenGate
          mobile
          deviceState={device}
          busy={isBusy}
          progress={progress}
          pendingCommit={pendingFlashCommit}
          onPendingCommitChange={setPendingFlashCommit}
          onOpenConnect={() => openTool('camera')}
          onSetUnlock={(enable, cinema = false) => runExclusive(
            t('status.busy'),
            () => invokeNative('setUnlock', { unlock: enable, cinema }),
          )}
          onStageFlash={({ action, cinema }) => runExclusive(
            t('status.busy'),
            () => invokeNative('stageFlashUnlock', { action, cinema }),
          )}
          onVerifyFlash={({ action, cinema }) => runExclusive(
            t('status.busy'),
            () => invokeNative('verifyFlashUnlock', { action, cinema }),
          )}
          onCancelFlash={() => runExclusive(
            t('status.busy'),
            () => invokeNative('cancelFlashUnlock'),
          )}
        />}

        {/* 固件安全更新页 */}
        {page === 'firmware' && <FirmwareUpdate
          mobile
          deviceState={device}
          busy={isBusy}
          checking={checking}
          progress={progress}
          pendingCommit={pendingFlashCommit}
          onPendingCommitChange={setPendingFlashCommit}
          onOpenConnect={() => openTool('camera')}
          onRefreshDevice={() => refreshDevice(false)}
          onPickFirmware={() => invokeNative('pickFirmware')}
          onVerifyFirmware={opts => invokeNative('verifyFirmware', opts)}
          onCopyFirmwareToSd={opts => invokeNative('copyFirmwareToSd', opts)}
          onCopySd={copySdPackage}
          backHandlerRef={fwBack}
          onSetUpdateBypass={enable => runExclusive(
            enable ? t('fw.unlockingLabel') : t('fw.restoringLabel'),
            () => invokeNative('setUpdateBypass', { enable }),
          )}
          onSetLuminolRam={enable => runExclusive(
            enable ? t('fw.lumRamEnablingLabel') : t('fw.lumRamRestoringLabel'),
            () => invokeNative('setLuminolRam', { enable }),
          )}
          onStageFlash={({ action, cinema = false, profile = 'luminol' }) => runExclusive(
            t('fw.lumStagingLabel'),
            () => invokeNative('stageFlashUnlock', { action, cinema, profile }),
          )}
          onVerifyFlash={({ action, cinema = false, profile = 'luminol' }) => runExclusive(
            t('fw.lumVerifyingLabel'),
            () => invokeNative('verifyFlashUnlock', { action, cinema, profile }),
          )}
          onCancelFlash={() => runExclusive(
            t('fw.lumCancellingLabel'),
            () => invokeNative('cancelFlashUnlock'),
          )}
          hideLuminol
        />}

        {/* 内存诊断与校准备份页 */}
        {page === 'memory' && <Memory
          mobile
          deviceState={device}
          busy={isBusy}
          progress={progress}
          onOpenConnect={() => openTool('camera')}
          onDumpCalibration={() => runExclusive(
            t('mem.calBusyLabel'),
            () => invokeNative('dumpCalibration'),
            false,
          )}
          onDumpMemory={({ start, length, suggestedName }) => runExclusive(
            t('mem.dumpBusyLabel', { kib: Math.round(length / 1024).toLocaleString() }),
            () => invokeNative('dumpMemory', { start, length, suggestedName }),
            false,
          )}
          onScanMemory={() => runExclusive(
            t('status.busy'),
            () => invokeNative('scanMemory'),
          )}
          onExportMemory={version => invokeNative('exportMemory', { version })}
        />}

        {/* 一键刷入 Luminol / 一键SD扩展解锁 · 全屏引导 */}
        {(page === 'sdext' || page === 'luminol') && <SdExtensionWizard
          key={page}
          device={device}
          checking={checking}
          busy={!!busyLabel}
          onClose={goBack}
          onLeaveUnconfirmed={leaveSdUnconfirmed}
          onOpenConnect={() => openTool('camera')}
          onRefresh={refreshDevice}
          onSetRam={sdSetRam}
          onStage={sdStage}
          onVerify={sdVerify}
          onCancel={sdCancel}
          onCopySd={copySdPackage}
          onVerifySd={verifySdPackage}
          onListReleases={listLuminolReleases}
          onFetchRelease={fetchLuminolRelease}
          prepareOnly={page === 'luminol'}
          initialStep={page === 'luminol' ? 4 : (previewNav?.page === 'sdext' ? previewNav.step : 1)}
          initialCardMethod={previewNav?.page === 'sdext' ? previewNav.card : 'auto'}
          backHandlerRef={sdBack}
        />}

        {/* 恢复原厂 · 全屏引导 */}
        {page === 'restore' && <FactoryRestoreWizard
          backHandlerRef={restoreBack}
          onClose={goBack}
          modelId={cameraModel.id}
          onGetOfficialRestore={opts => invokeNative('getOfficialRestore', opts)}
          onFetchOfficialRestore={opts => invokeNative('fetchOfficialRestore', opts)}
          onSaveOfficialRestore={opts => invokeNative('saveOfficialRestore', opts)}
          initialStep={previewNav?.page === 'restore' ? previewNav.step : 1}
        />}

        {/* 设置页 */}
        {page === 'settings' && <section className="stack">
          <div className="white-card">
            <div className="card-head">
              <strong><GlobalOutlined style={{ marginRight: 6 }} />{t('settings.langTitle')}</strong>
            </div>
            <div className="lang-seg" role="radiogroup" aria-label={t('settings.langTitle')}>
              {LANGUAGES.map(item => (
                <button
                  key={item.code}
                  type="button"
                  role="radio"
                  aria-checked={lang === item.code}
                  className={lang === item.code ? 'is-active' : ''}
                  onClick={() => setLang(item.code)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div className="white-card">
            <div className="card-head"><strong>{t('settings.aboutTitle')}</strong></div>
            <div className="kv-list">
              <div><span>{t('settings.versionLabel')}</span><strong>v{appVersion}</strong></div>
              <div><span>{t('settings.supportCamera')}</span><strong>DC-S5 (v2.9)</strong></div>
              <div><span>{t('settings.runMode')}</span><strong>{t('settings.runModeAndroid')}</strong></div>
              <div><span>{t('settings.otaTitle')}</span><strong>{t('settings.otaTag')}</strong></div>
            </div>
            <button id="btnMobileSettingsStar" type="button" className="settings-repo" onClick={handleSupportAuthor}>
              <GithubOutlined />{t('support.btn')}<ExportOutlined />
            </button>
            {linkError && <p className="inline-err" role="alert"><WarningOutlined aria-hidden="true" /> {linkError}</p>}
          </div>
        </section>}

        {/* 相机音效替换页 */}
        {page === 'audio' && <section className="stack">
          {firmwareBlocked && <div role="alert" className="notice-bar is-warn">
            <WarningOutlined />
            <span>{t('mobile.audio.fwOnly29')}</span>
          </div>}

          {/* 1. 选择声音 */}
          <div className="white-card">
            <div className="card-head">
              <strong>{t('mobile.audio.step1')}</strong>
              {audio && <span className="muted-tag">
                {t('mobile.audio.sec', { sec: audio.duration.toFixed(2) })}{audio.originalDuration > MAX_SECONDS ? t('mobile.audio.trimmed') : ''}
              </span>}
            </div>

            {audio ? (
              <div className="wave-wrap">
                <Waveform active buffer={audio.buffer} />
              </div>
            ) : (
              <div className="wave-placeholder">{t('mobile.audio.placeholder')}</div>
            )}

            <div className="btn-row" style={{ marginTop: 12 }}>
              <label className={'file-btn ' + (audio ? 'ghost-btn' : 'primary-btn')}>
                <FolderOpenOutlined />{loadingAudio ? t('mobile.audio.parsing') : audio ? t('mobile.audio.reselect') : t('mobile.audio.select')}
                <input aria-label={t('mobile.audio.select')} type="file" accept="audio/*" disabled={loadingAudio || isBusy} onChange={selectFile} />
              </label>
              {audio && <button id="btnPreviewAudio" type="button" className="ghost-btn" disabled={isBusy} onClick={() => preview(audio.buffer, setAudioError)}>
                {playing ? <PauseOutlined /> : <PlayCircleOutlined />}{playing ? t('mobile.audio.stop') : t('mobile.audio.preview')}
              </button>}
            </div>
            {audioError && <p className="inline-err" role="alert"><WarningOutlined aria-hidden="true" /> {audioError}</p>}
          </div>

          {/* 2. 选择替换位置 */}
          <div className="white-card">
            <div className="card-head">
              <strong>{t('mobile.audio.step2')}</strong>
              <div className="seg-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  disabled={isBusy}
                  aria-selected={slotTab === 'common'}
                  className={slotTab === 'common' ? 'is-active' : ''}
                  onClick={() => setSlotTab('common')}
                >
                  {t('mobile.audio.tabCommon')}
                </button>
                <button
                  type="button"
                  role="tab"
                  disabled={isBusy}
                  aria-selected={slotTab === 'all'}
                  className={slotTab === 'all' ? 'is-active' : ''}
                  onClick={() => setSlotTab('all')}
                >
                  {t('mobile.audio.tabAll')}
                </button>
              </div>
            </div>

            {slotTab === 'common' ? (
              <div className="preset-list" role="radiogroup" aria-label={t('mobile.audio.tabCommon')}>
                {COMMON_PRESETS.map(rawPreset => {
                  const preset = localizePreset(rawPreset, lang);
                  const isActive = preset.id === activePreset.id;
                  const states = preset.indices.map(i => slotState({ ...catalog[i], ...entryByIndex.get(i) }, originals[i]));
                  const replacedIndices = preset.indices.filter((i, idx) => states[idx] === '已替换' && originals[i]);
                  const stateTag = states.every(s => s === '已替换')
                    ? t('mobile.audio.replaced')
                    : states.some(s => s === '已替换')
                      ? t('mobile.audio.partReplaced')
                      : null;
                  return <div
                    key={preset.id}
                    className={'preset-card' + (isActive ? ' is-active' : '')}
                    role="radio"
                    aria-checked={isActive}
                    tabIndex={isBusy ? -1 : 0}
                    onClick={() => { if (!isBusy) setPresetId(preset.id); }}
                    onKeyDown={e => { if (!isBusy && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setPresetId(preset.id); } }}
                  >
                    <span className="preset-radio" aria-hidden="true" />
                    <div className="preset-copy">
                      <div className="preset-copy__top">
                        <strong>{preset.label}</strong>
                        <span className="preset-nums">
                          {preset.indices.length === 1 ? `#${preset.indices[0]}` : `#${preset.indices[0]}–${preset.indices[preset.indices.length - 1]}`}
                        </span>
                        {stateTag && <em className="mini-tag">{stateTag}</em>}
                      </div>
                      <small>{preset.note}</small>
                    </div>
                    {ready && replacedIndices.length > 0 && (
                      <button
                        type="button"
                        className="ghost-btn is-compact"
                        disabled={isBusy || firmwareBlocked}
                        onClick={e => { e.stopPropagation(); setConfirmRestoreTarget(replacedIndices); }}
                      >
                        <UndoOutlined />{t('mobile.audio.restore')}
                      </button>
                    )}
                  </div>;
                })}
              </div>
            ) : (
              <>
                <div className="quick-pills">
                  <button type="button" disabled={isBusy} onClick={() => setSelected([1, 2, 3])}>{t('mobile.audio.focusGroup')}</button>
                  <button type="button" disabled={isBusy} onClick={() => setSelected([20, 21, 22])}>{t('mobile.audio.shutterGroup')}</button>
                  <button type="button" disabled={isBusy} onClick={() => setSelected([11, 12, 13])}>{t('mobile.audio.burstGroup')}</button>
                  <button type="button" disabled={isBusy} onClick={() => setSelected(Array.from({ length: 28 }, (_, i) => i))}>{t('mobile.audio.selectAll')}</button>
                  <button type="button" disabled={isBusy} onClick={() => setSelected([])}>{t('mobile.audio.clear')}</button>
                  {ready && Object.keys(originals).length > 0 && (
                    <button type="button" className="is-restore" onClick={() => setConfirmRestoreTarget(null)}>{t('mobile.audio.restoreAll')}</button>
                  )}
                </div>

                <div className="compact-slots">
                  {allRows.map(row => {
                    const checked = selected.includes(row.index);
                    const st = slotState(row, originals[row.index]);
                    const isEdit = editingSlot === row.index;
                    const note = soundNote(row.index, lang);
                    return <div key={row.index} data-slot={row.index} className={'compact-slot' + (checked ? ' is-checked' : '')}>
                      <label className="compact-slot__row">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={isBusy}
                          onChange={() => toggleSlotSelection(row.index)}
                        />
                        <span className="slot-num">#{row.index}</span>
                        <span className="slot-copy">
                          <span className="slot-copy__top">
                            <span className="slot-label">{soundName(row.index, labels, lang)}</span>
                            {st === '已替换' && <em className="mini-tag">{t('mobile.audio.modified')}</em>}
                          </span>
                          {note && <small className="slot-note">{note}</small>}
                        </span>
                      </label>
                      <div className="compact-slot__btns">
                        {ready && <button
                          type="button"
                          aria-label={`#${row.index}`}
                          onClick={() => { setEditingSlot(isEdit ? null : row.index); setEditingText(labels[row.index] || ''); }}
                        >
                          <EditOutlined />
                        </button>}
                        {ready && originals[row.index] && st === '已替换' && (
                          <button type="button" onClick={() => setConfirmRestoreTarget(row.index)}>{t('mobile.audio.restore')}</button>
                        )}
                      </div>
                      {isEdit && <div className="rename-inline">
                        <input
                          type="text"
                          maxLength={80}
                          value={editingText}
                          placeholder={t('mobile.audio.renamePlaceholder')}
                          onChange={e => setEditingText(e.target.value)}
                        />
                        <button type="button" onClick={() => saveSlotLabel(row.index)}>{t('mobile.audio.save')}</button>
                      </div>}
                    </div>;
                  })}
                </div>
              </>
            )}

            {confirmRestoreTarget !== undefined && <div className="confirm-bar">
              <span>{confirmRestoreTarget === null
                ? t('mobile.audio.confirmRestoreAll')
                : t('mobile.audio.confirmRestore', {
                    target: Array.isArray(confirmRestoreTarget)
                      ? confirmRestoreTarget.map(i => `#${i}`).join(', ')
                      : `#${confirmRestoreTarget}`,
                  })}</span>
              <div>
                <button type="button" className="primary-btn is-compact" disabled={isBusy} onClick={() => handleRestoreSounds(confirmRestoreTarget)}>{t('mobile.audio.confirm')}</button>
                <button type="button" className="ghost-btn is-compact" disabled={isBusy} onClick={() => setConfirmRestoreTarget(undefined)}>{t('mobile.audio.cancel')}</button>
              </div>
            </div>}
          </div>

          {/* 进度提示 */}
          {busyLabel && <div className="progress-card" role="status">
            <div className="progress-card__head">
              <span>{busyLabel}</span>
              <span>{pct}%</span>
            </div>
            <div className="progress-track"><div style={{ width: `${pct}%` }} /></div>
            {busyLabel === writeLabel && <p className="progress-awake-tip">{keepAwakeHint}</p>}
          </div>}

          {/* 写入前防休眠提示 */}
          {!busyLabel && ready && !firmwareBlocked && audio && activeIndices.length > 0
            && !(burnResult?.ok && burnResult.changed) && (!plan || plan.ok || plan.needsScan) &&
            <div className="notice-bar is-warn">
              <WarningOutlined /><span>{keepAwakeHint}</span>
            </div>}

          {/* 结果反馈 */}
          {burnResult && <div role="status" className={'notice-bar ' + (burnResult.ok ? 'is-ok' : 'is-error')}>
            {burnResult.ok ? <CheckCircleFilled /> : <WarningOutlined />}
            <div className="notice-copy">
              {burnResult.title && <strong>{burnResult.title}</strong>}
              <span>{burnResult.text}</span>
            </div>
            {burnResult.rescan && <button type="button" className="ghost-btn is-compact" disabled={isBusy} onClick={handleScanMemory}>{t('mobile.audio.rescan')}</button>}
          </div>}

          {plan && !plan.ok && !plan.needsScan && <div role="alert" className="notice-bar is-error">
            <WarningOutlined />
            <span>{t('mobile.audio.noSpace')}</span>
          </div>}

          {/* 主操作按钮 */}
          {!ready ? (
            <button type="button" className="primary-btn" disabled={isBusy} onClick={() => openTool('camera')}>
              <UsbOutlined />{t('mobile.audio.connectFirst')}
            </button>
          ) : (
            <button
              id="btnApplyAudio"
              type="button"
              className="primary-btn"
              disabled={isBusy || firmwareBlocked || !audio || !activeIndices.length || (plan && !plan.ok && !plan.needsScan)}
              onClick={handleApplySounds}
            >
              <UploadOutlined />
              {!audio
                ? t('mobile.audio.pickFirst')
                : slotTab === 'common'
                  ? t('mobile.audio.writePreset', { label: activePreset.label })
                  : t('mobile.audio.writeSelected', { count: activeIndices.length })}
            </button>
          )}

          {/* 低频高级诊断折叠入口 */}
          {ready && <div className="quiet-footer">
            <button type="button" className="text-link" onClick={() => setShowAdvancedMem(v => !v)}>
              {showAdvancedMem ? t('mobile.audio.advToggleOpen') : t('mobile.audio.advToggleClosed')}
            </button>
            {showAdvancedMem && <div className="white-card adv-box">
              <div className="kv-list">
                <div><span>{t('mobile.audio.freeSpace')}</span><strong>{memoryMap ? `${Math.floor(stats.totalFree / BLOCK).toLocaleString()} KiB` : t('mobile.audio.unscanned')}</strong></div>
                <div><span>{t('mobile.audio.usedSpace')}</span><strong>{`${Math.floor(stats.used / BLOCK).toLocaleString()} KiB`}</strong></div>
              </div>
              <div className="btn-row" style={{ marginTop: 10 }}>
                <button id="btnScanMemory" type="button" className="ghost-btn is-compact" disabled={isBusy} onClick={handleScanMemory}>
                  <ScanOutlined />{t('mobile.audio.rescan')}
                </button>
                <button
                  id="btnExportMemory"
                  type="button"
                  className="ghost-btn is-compact"
                  disabled={isBusy || !memoryMap}
                  onClick={() => invokeNative('exportMemory', { version: memoryMap.bodyVersion })}
                >
                  <DownloadOutlined />{t('mobile.audio.exportMem')}
                </button>
              </div>
            </div>}
          </div>}
        </section>}
      </div>
      <CameraModelSheet open={modelPickerOpen} onClose={() => setModelPickerOpen(false)} />
    </main>
  </ConfigProvider>;
}

function tiltCameraPreview(event) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const card = event.currentTarget;
  const rect = card.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width - 0.5;
  const y = (event.clientY - rect.top) / rect.height - 0.5;
  card.style.setProperty('--camera-yaw', `${x * 12}deg`);
  card.style.setProperty('--camera-pitch', `${y * -9}deg`);
  card.style.setProperty('--lens-offset', `${x * 9}px`);
}

function resetCameraPreview(event) {
  const style = event.currentTarget.style;
  for (const prop of ['--camera-yaw', '--camera-pitch', '--lens-offset']) style.removeProperty(prop);
}

function MenuEntry({ id, icon, title, desc, badge, openTool }) {
  return <button id={'tool-' + id} className="menu-item" onClick={() => openTool(id)}>
    <span className="menu-icon" aria-hidden="true">{icon}</span>
    <span className="menu-copy">
      <span className="menu-copy__top">
        <strong>{title}</strong>
        {badge && <em className="menu-badge">{badge}</em>}
      </span>
      {desc && <small className="menu-copy__desc">{desc}</small>}
    </span>
    <RightOutlined className="menu-arrow" aria-hidden="true" />
  </button>;
}
