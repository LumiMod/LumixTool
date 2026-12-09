import { useEffect, useRef, useState } from 'react';
import {
  BgColorsOutlined, CheckCircleFilled, CloseOutlined, FolderOpenOutlined, LoadingOutlined,
  PlusOutlined, SafetyCertificateOutlined, UndoOutlined, UsbOutlined, WarningOutlined,
} from '@ant-design/icons';
import Wizard, { Modal, ResultBar } from '../../components/wizard/Wizard';
import MenuGuideArt from '../../components/wizard/MenuGuideArt';
import UsbMenuScreen, { usbPages } from '../../components/wizard/UsbMenuScreen';
import { ArtConnect } from '../../components/wizard/Illustrations';
import { useI18n } from '../../i18n';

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
  initialStep = 1,
  initialMode = 'install',
  initialCardMethod = 'auto',
  prepareOnly = false,
  initialLutOnly = false,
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

  async function checkCard(action) {
    if (sdBusy) return;
    setSdError('');
    setSdAction(action);
    try {
      const result = await runCardAction(
        action,
        cardMethod === 'pcstorage' ? 'pcstorage' : 'reader',
        { onCopySd, onVerifySd, t, extraLuts, lutOnly },
      );
      if (!result) return;
      setSdResult(result);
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
        {pc && <>
          <p className="wiz-step-desc">{t('wiz.card.pcStep1')}</p>
          <MenuGuideArt pages={usbPages} Screen={UsbMenuScreen} />
        </>}
        <div className="wiz-card">
          {pc ? <>
            <ol className="sd-instructions">
              <li>{t('wiz.card.pcStep2')}</li>
              <li>{t('wiz.card.pcStep3')}</li>
              <li>{t(persistent ? 'wiz.s3.ejectWait' : 'wiz.card.pcStep4')}</li>
            </ol>
            <div className="wiz-tip"><UsbOutlined />{t('wiz.card.pcHint')}</div>
          </> : <ol className="sd-instructions">
            <li>{t(ramOnly ? 'wiz.card.readerRam' : 'wiz.card.readerStep1')}</li>
            <li>{t('wiz.card.pcStep3')}</li>
            <li>{t(persistent ? 'wiz.s3.ejectWait' : ramOnly ? 'wiz.card.eject' : 'wiz.card.readerStep3')}</li>
          </ol>}
        </div>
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
        {ramOnly && <ResultBar tone="warn" title={t('wiz.card.ramWarnTitle')} icon={<WarningOutlined />}>
          {t('wiz.card.ramWarn')}
        </ResultBar>}
        <div className="wiz-foot">
          {sdError && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined />}>{sdError}</ResultBar>}
          <button type="button" className="wiz-primary" disabled={sdBusy} onClick={() => checkCard('copy')}>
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

export async function loadSdPackage({ extraLuts = [], lutOnly = false } = {}) {
  const files = [];
  let bytes = 0;
  if (!lutOnly) {
    for (const item of SD_FILES) {
      const response = await fetch(item.url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`${item.path}: HTTP ${response.status}`);
      const buffer = new Uint8Array(await response.arrayBuffer());
      if (!buffer.length) throw new Error(`${item.path} (0 B)`);
      bytes += buffer.length;
      files.push({ path: item.path, base64: toBase64(buffer) });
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
  return { files, bytes, lutCount: lutNames.length };
}

export async function runCardAction(action, method, { onCopySd, onVerifySd, t, extraLuts = [], lutOnly = false }) {
  const run = action === 'copy' ? onCopySd : action === 'verify' ? onVerifySd : undefined;
  if (!run) throw new Error(t('wiz.failed'));
  const { files, bytes } = await loadSdPackage({ extraLuts, lutOnly });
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
