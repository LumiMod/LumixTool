import { useLayoutEffect, useRef, useState } from 'react';
import {
  CheckCircleFilled, CloudDownloadOutlined, LoadingOutlined, WarningOutlined,
} from '@ant-design/icons';
import Wizard, { Modal, ResultBar } from '../../components/wizard/Wizard';
import { useI18n } from '../../i18n';
import firmware from '../../official-restore.json';
import { restoreFileNames, startRestoreRequest } from './restoreFlow.mjs';
import './restore.css';

const kinds = ['bin', 'upd'];
const labelKeys = { bin: 'wiz.r2.m1Tag', upd: 'wiz.r2.m2Tag' };

export default function FactoryRestoreWizard({ modelId = firmware.modelId, ...props }) {
  return <RestoreWizard key={modelId} modelId={modelId} {...props} />;
}

function RestoreWizard({ modelId, onClose, initialStep = 1, backHandlerRef, ...bridge }) {
  const { t } = useI18n();
  const supported = modelId === firmware.modelId;
  const [step, setStep] = useState(supported && initialStep === 2 ? 2 : 1);
  const [state, setState] = useState({ phase: 'idle' });
  const [helpOpen, setHelpOpen] = useState(false);
  const [method, setMethod] = useState('menu');
  const active = useRef(null);
  useLayoutEffect(() => () => { active.current = null; }, []);

  const { phase } = state;
  const license = phase === 'license';
  const saved = phase === 'saved';
  const saving = phase === 'saving';
  const ready = phase === 'ready';
  const waiting = phase === 'checking' || phase === 'fetching';
  const error = supported ? state.error : 'RESTORE_MODEL';
  const available = supported && error !== 'RESTORE_MODEL';
  const name = restoreFileNames[state.kind];
  const fileNote = t('wiz.r1.fileNote', restoreFileNames);
  const sourceNote = t('wiz.r1.sourceNote', { size: Math.round(firmware.archiveBytes / 1000000) });
  const errorKey = error && 'wiz.r1.error.' + error;
  const errorText = errorKey && t(errorKey);

  async function request(action) {
    if (!available || active.current) return;
    const operation = startRestoreRequest(state, action, modelId, bridge);
    if (!operation) return;
    active.current = operation;
    setState(operation.pending);
    const next = await operation.run();
    if (active.current !== operation) return;
    active.current = null;
    setState(next);
  }

  function back() {
    if (helpOpen) { setHelpOpen(false); return; }
    if (saving || active.current?.pending.phase === 'saving') return;
    if (step === 2) setStep(1);
    else if (license && !active.current) setState({ phase: 'idle' });
    else {
      active.current = null;
      onClose?.();
    }
  }
  useLayoutEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = back;
    return () => { backHandlerRef.current = null; };
  });
  function showGuide() {
    if (active.current || !available || !(saved || ready || phase === 'idle')) return;
    setMethod(saved && state.kind === 'upd' ? 'recovery' : 'menu');
    setStep(2);
  }

  const help = helpOpen && <Modal title={t(step === 1 ? 'wiz.r1.helpTitle' : 'wiz.r2.helpTitle')}
    primary={t('wiz.gotIt')} onPrimary={() => setHelpOpen(false)} onSecondary={() => setHelpOpen(false)}>
    {step === 1 ? <>
      <p>{sourceNote}</p>
      <p>{fileNote}</p>
      <p>{t('wiz.r1.sdHint')}</p>
    </> : <>
      <p>{t('wiz.r2.helpIntro')}</p>
      <ul className="wiz-list">
        <li><i>1</i>{t('wiz.r2.help1')}</li><li><i>2</i>{t('wiz.r2.help2')}</li><li><i>3</i>{t('wiz.r2.help3')}</li>
      </ul>
    </>}
  </Modal>;
  if (step === 2) {
    return <>
      <Wizard
        title={t('wiz.restore.title')}
        step={2}
        total={2}
        onClose={back} backLabel={t('wiz.prev')}
        onHelp={() => setHelpOpen(true)}
        helpLabel={t('wiz.r2.helpTitle')}
        footer={<button type="button" className="wiz-primary" onClick={onClose}><CheckCircleFilled />{t('wiz.finish')}</button>}
      >
        <h2 className="wiz-step-title">{t('wiz.r2.title')}</h2>
        <p className="wiz-step-desc">{t(saved ? labelKeys[state.kind] : 'wiz.r2.desc')}</p>
        {saved ? <div className="wiz-chip-row"><span className="wiz-chip">{name}</span></div> : <div className="card-method" role="group" aria-label={t('wiz.r2.title')}>
          <button type="button" aria-pressed={method === 'menu'} onClick={() => setMethod('menu')}>{t('wiz.r2.m1Tag')}</button>
          <button type="button" aria-pressed={method === 'recovery'} onClick={() => setMethod('recovery')}>{t('wiz.r2.m2Tag')}</button>
        </div>}
        {method === 'menu' ? <div className="wiz-card">
          <strong>{t('wiz.r2.m1Title')}</strong>
          <ul className="wiz-list">
            <li><i>1</i>{t('wiz.r2.m1s1')}</li>
            <li><i>2</i>{t('wiz.r2.m1s2')}</li>
            <li><i>3</i>{t('wiz.r2.m1s3')}</li>
          </ul>
        </div> : <div className="wiz-card">
          <strong>{t('wiz.r2.m2Title')}</strong>
          <ul className="wiz-list">
            <li><i>1</i>{t('wiz.r2.m2s1')}</li>
            <li><i>2</i>{t('wiz.r2.m2s2')}</li>
            <li><i>3</i>{t('wiz.r2.m2s3')}</li>
            <li><i>4</i>{t('wiz.r2.m2s4')}</li>
          </ul>
        </div>}
        <div className="wiz-card">
          <div className="wiz-card__head"><strong>{t('wiz.r2.notesTitle')}</strong><WarningOutlined /></div>
          <ul className="wiz-list">
            <li className="is-warn"><i>!</i>{t('wiz.r2.note1')}</li>
            <li className="is-warn"><i>!</i>{t('wiz.r2.note2')}</li>
            <li className="is-warn"><i>!</i>{t('wiz.r2.note3')}</li>
          </ul>
        </div>
      </Wizard>
      {help}
    </>;
  }

  if (license) {
    return <Wizard key="license" title={t('wiz.restore.title')} step={1} total={2}
      onClose={back} backLabel={t('wiz.prev')}
      footer={<>
        <button type="button" className="wiz-primary" onClick={() => request('accept')}>{t('wiz.r1.accept')}</button>
        <button type="button" className="wiz-secondary" autoFocus onClick={back}>{t('wiz.r1.decline')}</button>
      </>}>
      <h2 className="wiz-step-title" id="restoreLicenseTitle">{t('wiz.r1.license')}</h2>
      <p className="wiz-step-desc">{sourceNote}</p>
      <section className="wiz-card restore-license" aria-labelledby="restoreLicenseTitle" lang="en" tabIndex={0}>{state.licenseText}</section>
    </Wizard>;
  }

  return <><Wizard
    title={t('wiz.restore.title')}
    step={1}
    total={2}
    onClose={back} backLabel={t('wiz.close')} navigation="close" backDisabled={saving}
    onHelp={available && !waiting && !saving ? () => setHelpOpen(true) : undefined}
    helpLabel={t('wiz.r1.helpTitle')}
    footer={available && !waiting && !saving && <>
      {phase === 'idle' && <button type="button" className="wiz-primary" onClick={() => request('get')}>
        <CloudDownloadOutlined aria-hidden="true" />{t('wiz.r1.get')}
      </button>}
      {saved && <button type="button" className="wiz-primary" onClick={showGuide}>{t('wiz.next')}</button>}
      {!saved && <button type="button" className="wiz-link restore-manual" onClick={showGuide}>{t('wiz.r1.manualReady')}</button>}
    </>}
  >
    <h2 className="wiz-step-title">{t('wiz.r1.title')}</h2>
    {available && <div className="wiz-card">
      <div className="wiz-card__head">
        <strong>LUMIX DC-S5 · Ver. {firmware.version}</strong>
        <span className="wiz-chip">Panasonic</span>
      </div>
      <p className="wiz-step-desc">{ready || saving || saved ? t('wiz.r1.offlineReady') : sourceNote}</p>
    </div>}

    {errorText && <ResultBar tone="error" title={t('wiz.failed')} icon={<WarningOutlined aria-hidden="true" />}>{errorText}</ResultBar>}
    {waiting && <ResultBar title={phase === 'checking' ? t('wiz.r1.checking') : t('wiz.r1.fetching')} icon={<LoadingOutlined spin aria-hidden="true" />}>
      {t('wiz.r1.closeHint')}
    </ResultBar>}
    {saving && <ResultBar title={t('wiz.r1.saving', { name })} icon={<LoadingOutlined spin aria-hidden="true" />}>
      {t('wiz.r1.keepConnected')}
    </ResultBar>}
    {saved && <ResultBar title={t('wiz.r1.saved', { name })} icon={<CheckCircleFilled aria-hidden="true" />}>
      {t('wiz.r1.eject')}
    </ResultBar>}

    {available && (ready || phase === 'idle') && <div className="wiz-card">
      <strong>{t('wiz.r1.copyTitle')}</strong>
      <p className="wiz-step-desc">{fileNote}</p>
      {ready ? <>
        <p className="wiz-step-desc" id="restoreOutputHint">{t('wiz.r1.chooseOutput')}</p>
        <div className="card-method restore-options" role="group" aria-labelledby="restoreOutputHint">
          {kinds.map(kind => <button key={kind} type="button" onClick={() => request(kind)}>
            <strong>{t(labelKeys[kind])}</strong><small>{restoreFileNames[kind]}</small>
          </button>)}
        </div>
      </> : <div className="wiz-kv">
        {kinds.map(kind => <div key={kind}><span>{t(labelKeys[kind])}</span><strong>{restoreFileNames[kind]}</strong></div>)}
      </div>}
      <p className="wiz-tip">{t('wiz.r1.sdHint')}</p>
    </div>}
  </Wizard>{help}</>;
}
