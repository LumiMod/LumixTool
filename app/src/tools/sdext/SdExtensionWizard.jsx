import { useEffect, useState } from 'react';
import {
  CheckCircleFilled, FolderOpenOutlined, LoadingOutlined,
  SafetyCertificateOutlined, UndoOutlined, UsbOutlined, WarningOutlined,
} from '@ant-design/icons';
import Wizard, { Modal, ResultBar } from '../../components/wizard/Wizard';
import MenuGuideArt from '../../components/wizard/MenuGuideArt';
import { ArtConnect, ArtFlash, ArtSdCard, ArtUninstall } from '../../components/wizard/Illustrations';
import { useI18n } from '../../i18n';

export default function SdExtensionWizard({
  device,
  checking,
  busy,
  onClose,
  onOpenConnect,
  onRefresh,
  onSetRam,
  onStage,
  onVerify,
  onCancel,
  onCopySd,
  initialStep = 1,
  initialMode = 'install',
  backHandlerRef,
}) {
  const { t } = useI18n();
  const [step, setStep] = useState(initialStep);
  const [mode, setMode] = useState(initialMode);
  const [ack, setAck] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [stageResult, setStageResult] = useState(null);
  const [stageError, setStageError] = useState('');
  const [verifyResult, setVerifyResult] = useState(null);
  const [verifyError, setVerifyError] = useState('');
  const [sdState, setSdState] = useState('idle'); // idle | loading | copying | copied | error
  const [sdError, setSdError] = useState('');
  const [cardOnly, setCardOnly] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const copying = sdState === 'loading' || sdState === 'copying';

  const unlock = device?.unlock || {};
  const connected = !!device?.connected && device?.mode !== 'ptp';
  const supported = !!(unlock.luminolSupported ?? unlock.supported);
  const flashInstalled = !!unlock.permanentLuminol || unlock.pb2State === 'installed_luminol';
  const ramState = unlock.ramLuminolState || (unlock.ramLuminol ? 'staged' : 'stock');
  const ramLoaded = ramState === 'active';
  const ramStaged = ramState === 'staged';
  const total = cardOnly ? 3 : mode === 'uninstall' ? 4 : 5;
  const progress = cardOnly && step >= 4 ? step - 2 : step;
  const staged = !!stageResult?.staged;
  const verified = verifyResult?.ok === true && verifyResult?.verified === true;
  const confirmCancelOnBack = (step === 2 || step === 3) && staged && !verified;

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
    await onRefresh?.(true);
  }

  async function stage() {
    setStageError('');
    setStageResult(null);
    try {
      const res = await onStage?.({ action: mode });
      if (res?.ok && res?.staged) setStageResult(res);
      else setStageError(res?.error || t('wiz.failed'));
    } catch (error) {
      setStageError(error?.message || String(error));
    }
  }

  async function verify() {
    setVerifyError('');
    setVerifyResult(null);
    setStageError('');
    try {
      const res = await onVerify?.({ action: mode });
      setVerifyResult(res || { ok: false, error: t('wiz.failed') });
    } catch (error) {
      setVerifyError(error?.message || String(error));
    }
  }

  async function cancelStaged() {
    setConfirmCancel(false);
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
    }
  }

  async function copySd() {
    setSdError('');
    setSdState('loading');
    try {
      const files = await loadSdPackage();
      setSdState('copying');
      const res = await onCopySd?.(files);
      if (res?.canceled) { setSdState('idle'); return; }
      if (res?.ok) { setSdState('copied'); setDeferred(false); setStep(5); }
      else { setSdState('error'); setSdError(res?.error || t('wiz.s5.copyFailed')); }
    } catch (error) {
      setSdState('error');
      setSdError(error?.message || String(error));
    }
  }

  function getBackLabel() {
    if (confirmCancelOnBack) return t('wiz.s3.cancel');
    if (step === 3 && verified) return t('wiz.next');
    return t(step === 1 || step === 4 ? 'wiz.close' : 'wiz.prev');
  }

  function back() {
    if (enlarged) { setEnlarged(false); return; }
    if (helpOpen) { setHelpOpen(false); return; }
    if (confirmCancel) { setConfirmCancel(false); return; }
    if (busy || copying) return;
    if (step === 1 || step === 4) { onClose?.(); return; }
    if (confirmCancelOnBack) {
      setStep(3);
      setConfirmCancel(true);
      return;
    }
    if (step === 3 && verified) { setStep(4); return; }
    if (step === 5) { returnToCardOptions(); return; }
    if (step === 2) setMode('install');
    setStep(current => current - 1);
  }

  function returnToCardOptions() {
    setSdState('idle');
    setSdError('');
    setDeferred(false);
    setStep(4);
  }

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = back;
    return () => { backHandlerRef.current = null; };
  });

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
          </div>
        </StepFrame>;
      }
      if (!connected) {
        return <StepFrame
          art={<ArtConnect />}
          title={t('wiz.s1.title')}
          desc={t('wiz.s1.desc')}
        >
          <div className="wiz-card">
            <ul className="wiz-list">
              <li><i>1</i>{t('wiz.s1.hint1')}</li>
              <li><i>2</i>{t('wiz.s1.hint2')}</li>
              <li><i>3</i>{t('wiz.s1.hint3')}</li>
            </ul>
          </div>
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" disabled={checking} onClick={connect}>
              {checking ? <LoadingOutlined spin /> : <UsbOutlined />}{checking ? t('wiz.s1.checking') : t('wiz.s1.connect')}
            </button>
            <button type="button" className="wiz-secondary" onClick={onOpenConnect}>{t('wiz.s1.openConnect')}</button>
          </div>
        </StepFrame>;
      }
      if (!supported) {
        return <StepFrame art={<ArtConnect />} title={t('wiz.s1.unsupportedTitle')} desc={t('wiz.s1.unsupportedDesc')}>
          <ResultBar tone="error" title={t('wiz.s1.unsupportedShort')} icon={<WarningOutlined />}>{unlock.pb2Error || t('wiz.s1.unsupportedBody')}</ResultBar>
          <div className="wiz-foot">
            <button type="button" className="wiz-secondary" onClick={onClose}>{t('wiz.close')}</button>
          </div>
        </StepFrame>;
      }
      if (flashInstalled) {
        return <StepFrame art={<ArtUninstall />} title={t('wiz.s1.flashTitle')} desc={t('wiz.s1.flashDesc')}>
          <div className="wiz-card">
            <div className="wiz-card__head"><strong>{t('wiz.s1.stateTitle')}</strong><span className="wiz-chip is-ok">{t('wiz.s1.stateFlash')}</span></div>
            <div className="wiz-kv">
              <div><span>{t('wiz.s1.entryLabel')}</span><strong>{t('wiz.s1.entryValue')}</strong></div>
              <div><span>{t('wiz.s1.footprintLabel')}</span><strong>2 KiB</strong></div>
            </div>
          </div>
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" onClick={() => { setCardOnly(true); setStep(4); }}>
              <FolderOpenOutlined />{t('wiz.card.title')}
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
        return <StepFrame art={<ArtFlash />} title={t('wiz.s1.ramTitle')} desc={t('wiz.s1.ramDesc')}>
          <div className="wiz-card">
            <div className="wiz-card__head"><strong>{t('wiz.s1.stateTitle')}</strong><span className="wiz-chip is-warn">{ramLoaded ? t('wiz.s1.stateRamActive') : t('wiz.s1.stateRamStaged')}</span></div>
            <p className="wiz-step-desc" style={{ marginTop: 8 }}>{t('wiz.s1.ramHint')}</p>
          </div>
          <div className="wiz-foot">
            <button type="button" className="wiz-primary" onClick={() => startMode('install')}>{t('wiz.s1.upgradeToFlash')}</button>
            <button type="button" className="wiz-secondary" onClick={() => onSetRam?.(false)}>{t('wiz.s1.restoreRam')}</button>
          </div>
        </StepFrame>;
      }
      return <StepFrame art={<ArtConnect />} title={t('wiz.s1.readyTitle')} desc={t('wiz.s1.readyDesc')}>
        <div className="wiz-card">
          <div className="wiz-card__head"><strong>{t('wiz.s1.stateTitle')}</strong><span className="wiz-chip">{t('wiz.s1.stateStock')}</span></div>
          <div className="wiz-chip-row">
            <span className="wiz-chip is-ok"><CheckCircleFilled /> {device?.model || 'DC-S5'}</span>
            <span className="wiz-chip is-ok">{t('wiz.s1.fwOk', { v: device?.body_version || '2.9' })}</span>
          </div>
        </div>
        <div className="wiz-foot">
          <button type="button" className="wiz-primary" onClick={() => startMode('install')}>{t('wiz.next')}</button>
        </div>
      </StepFrame>;
    }

    if (step === 2) {
      const uninstall = mode === 'uninstall';
      return <StepFrame
        art={uninstall ? <ArtUninstall /> : <ArtFlash />}
        title={uninstall ? t('wiz.s2.uninstallTitle') : t('wiz.s2.title')}
        desc={uninstall ? t('wiz.s2.uninstallDesc') : t('wiz.s2.desc')}
      >
        <div className="wiz-card">
          <div className="wiz-card__head"><strong>{t('wiz.s2.summary')}</strong><span className={'wiz-chip ' + (uninstall ? 'is-warn' : 'is-ok')}>{uninstall ? t('wiz.s2.chipUninstall') : t('wiz.s2.chipInstall')}</span></div>
          <ul className="wiz-list">
            <li><i>{uninstall ? 'A' : '1'}</i>{uninstall ? t('wiz.s2.uninstallPoint1') : t('wiz.s2.point1')}</li>
            <li><i>{uninstall ? 'B' : '2'}</i>{uninstall ? t('wiz.s2.uninstallPoint2') : t('wiz.s2.point2')}</li>
            <li><i>{uninstall ? 'C' : '3'}</i>{uninstall ? t('wiz.s2.uninstallPoint3') : t('wiz.s2.point3')}</li>
          </ul>
        </div>
        {!staged && <label className="wiz-ack">
          <input type="checkbox" checked={ack} onChange={event => setAck(event.target.checked)} />
          <span>{uninstall ? t('wiz.s2.ackUninstall') : t('wiz.s2.ackInstall')}</span>
        </label>}
        {stageError && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined />}>{stageError}</ResultBar>}
        {staged && <ResultBar tone="ok" title={t('wiz.s2.stagedTitle')} icon={<CheckCircleFilled />}>{t('wiz.s2.stagedDesc')}</ResultBar>}
        <div className="wiz-foot">
          {!staged
            ? <button type="button" className="wiz-primary" disabled={!ack || busy} onClick={stage}>
                {busy ? <LoadingOutlined spin /> : <SafetyCertificateOutlined />}
                {busy ? t('wiz.working') : uninstall ? t('wiz.s2.confirmUninstall') : t('wiz.s2.confirm')}
              </button>
            : <button type="button" className="wiz-primary" onClick={() => setStep(3)}>{t('wiz.s2.goTrigger')}</button>}
          {!staged && <button type="button" className="wiz-secondary" onClick={back} disabled={busy}>{t('wiz.prev')}</button>}
        </div>
      </StepFrame>;
    }

    if (step === 3) {
      return <StepFrame
        title={t('wiz.guide.title')}
        desc={t('wiz.guide.intro')}
      >
        <MenuGuideArt enlarged={enlarged} setEnlarged={setEnlarged} />
        {!verified && <p className="wiz-tip">{t('wiz.guide.phone')}</p>}
        {verifyError && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined />}>{verifyError}</ResultBar>}
        {verifyResult && (verified
          ? <ResultBar tone="ok" title={t('wiz.s3.verifiedTitle')} icon={<CheckCircleFilled />}>{t('wiz.s3.verifiedDesc')}</ResultBar>
          : <ResultBar tone={verifyResult.notTriggered ? 'warn' : 'error'} title={verifyResult.notTriggered ? t('wiz.s3.notYetTitle') : t('wiz.failed')} icon={<WarningOutlined />}>
              {verifyResult.notTriggered ? t('wiz.s3.notYetDesc') : (verifyResult.error || t('wiz.s3.failedDesc'))}
            </ResultBar>)}
        <div className="wiz-foot">
          {!verified
            ? <button type="button" className="wiz-primary" disabled={busy} onClick={verify}>
                {busy ? <LoadingOutlined spin /> : <CheckCircleFilled />}{busy ? t('wiz.working') : t('wiz.s3.verify')}
              </button>
            : <button type="button" className="wiz-primary" onClick={() => setStep(4)}>{t('wiz.next')}</button>}
          {!verified && <button type="button" className="wiz-secondary" disabled={busy} onClick={() => setConfirmCancel(true)}>{t('wiz.s3.cancel')}</button>}
        </div>
      </StepFrame>;
    }

    if (step === 4 && mode === 'uninstall') {
      return <StepFrame title={t('wiz.s4.title')} desc={t('wiz.s4.uninstallDesc')}>
        <ol className="wiz-card sd-instructions">
          <li>{t('wiz.s4.step1')}</li><li>{t('wiz.s4.step2')}</li><li>{t('wiz.s4.uninstallStep3')}</li>
        </ol>
        <div className="wiz-foot"><button type="button" className="wiz-primary" onClick={onClose}>{t('wiz.finish')}</button></div>
      </StepFrame>;
    }

    if (step === 4) {
      return <StepFrame art={<ArtSdCard />} title={t('wiz.card.title')}
        desc={t(cardOnly ? 'wiz.card.installed' : 'wiz.card.verified')}>
        <div className="wiz-card">
          <ol className="sd-instructions">
            <li>{t(cardOnly ? 'wiz.card.disconnect' : 'wiz.card.restart')}</li>
            <li>{t('wiz.card.files')}</li>
          </ol>
        </div>
        {sdError && <ResultBar tone="error" title={t('wiz.s5.copyFailed')}>{sdError}</ResultBar>}
        <div className="wiz-foot">
          <button type="button" className="wiz-primary" disabled={copying} onClick={copySd}>
            {copying ? <LoadingOutlined spin /> : <FolderOpenOutlined />}{t(copying ? 'wiz.s5.copying' : 'wiz.card.copy')}
          </button>
          <button type="button" className="wiz-secondary" disabled={copying}
            onClick={() => { setDeferred(false); setStep(5); }}>{t('wiz.card.ready')}</button>
          <button type="button" className="wiz-link" disabled={copying}
            onClick={() => { setDeferred(true); setStep(5); }}>{t('wiz.card.later')}</button>
        </div>
      </StepFrame>;
    }

    return <StepFrame art={deferred && <ArtSdCard />}
      title={t(deferred ? 'wiz.card.pending' : 'wiz.card.firstUse')}
      desc={t(deferred ? 'wiz.card.resume' : 'wiz.card.insert')}>
      {!deferred && <div className="wiz-card">
        {sdState === 'copied' && <strong>{t('wiz.s5.copiedTitle')}</strong>}
        <ol className="sd-instructions"><li>{t('wiz.s4.step3')}</li><li>{t('wiz.s4.step4')}</li></ol>
      </div>}
      <div className="wiz-foot">
        <button type="button" className="wiz-primary" onClick={onClose}>{t(deferred ? 'wiz.close' : 'wiz.card.seen')}</button>
        <button type="button" className="wiz-secondary" onClick={returnToCardOptions}>{t('wiz.card.title')}</button>
      </div>
    </StepFrame>;
  }

  return <>
    <Wizard
      title={t('wiz.sdext.title')}
      subtitle={t('wiz.sdext.subtitle')}
      step={Math.min(progress, total)}
      total={total}
      onClose={back}
      backDisabled={busy || copying}
      backLabel={getBackLabel()}
      onHelp={() => setHelpOpen(true)}
      helpLabel={t('wiz.sdext.helpTitle')}
      footer={<>
        {busy && <div className="wiz-tip" role="status"><LoadingOutlined spin />{t('wiz.keepUsb')}</div>}
      </>}
    >
      {renderStep()}
    </Wizard>
    {confirmCancel && <Modal title={t('wiz.s3.cancel')} primary={t('wiz.s3.cancel')} secondary={t('wiz.stay')}
      onPrimary={cancelStaged} onSecondary={() => setConfirmCancel(false)}>
      <p>{t('wiz.cancelHint')}</p>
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
        <li><i>2</i>{t('wiz.sdext.help2')}</li>
        <li><i>3</i>{t('wiz.sdext.help3')}</li>
      </ul>
    </Modal>}
  </>;
}

function StepFrame({ art, title, desc, children }) {
  return <>
    {art && <div className="wiz-hero">{art}</div>}
    <h2 className="wiz-step-title">{title}</h2>
    <p className="wiz-step-desc">{desc}</p>
    {children}
  </>;
}

const SD_FILES = [
  { path: 'S5_DK.BIN', url: './luminol/S5_DK.BIN' },
  { path: 'MODS/LIST.TXT', url: './luminol/MODS/LIST.TXT' },
  { path: 'MODS/lut17.s5p', url: './luminol/MODS/lut17.s5p' },
  { path: 'MODS/v_patch.s5p', url: './luminol/MODS/v_patch.s5p' },
  { path: 'MODS/sfx.s5p', url: './luminol/MODS/sfx.s5p' },
  { path: 'MODS/menu_bg.s5p', url: './luminol/MODS/menu_bg.s5p' },
  { path: 'MODS/wfm.s5p', url: './luminol/MODS/wfm.s5p' },
  { path: 'MODS/cinhud.s5p', url: './luminol/MODS/cinhud.s5p' },
  { path: 'MODS/dualiso.s5p', url: './luminol/MODS/dualiso.s5p' },
  { path: 'MODS/flash.s5p', url: './luminol/MODS/flash.s5p' },
  { path: 'MODS/lidareye.s5p', url: './luminol/MODS/lidareye.s5p' },
  { path: 'MODS/neontst.s5p', url: './luminol/MODS/neontst.s5p' },
];

function toBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
  }
  return btoa(binary);
}

async function loadSdPackage() {
  const files = [];
  for (const item of SD_FILES) {
    const response = await fetch(item.url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${item.path}: HTTP ${response.status}`);
    const buffer = new Uint8Array(await response.arrayBuffer());
    files.push({ path: item.path, base64: toBase64(buffer) });
  }
  return files;
}
