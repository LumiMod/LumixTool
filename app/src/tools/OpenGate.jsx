import { useEffect, useState } from 'react';
import { Modal } from 'antd';
import {
  CheckOutlined, ExclamationCircleOutlined, LoadingOutlined,
  SafetyCertificateOutlined, ThunderboltOutlined, UndoOutlined,
  UnlockOutlined, UsbOutlined, WarningOutlined,
} from '@ant-design/icons';
import { useI18n } from '../i18n';
import cameraPhoto from '../assets/camera/dc-s5-front.webp';
import './OpenGate.css';

function pb2Label(state, t) {
  if (state === 'installed_standard') return t('og.pb2Std');
  if (state === 'installed_cinema') return t('og.pb2Cinema');
  if (state === 'upgrade') return t('og.pb2Upgrade');
  if (state === 'unknown') return t('og.pb2Unknown');
  return t('og.pb2Stock');
}

export default function OpenGate({
  mobile = false,
  active = true,
  device = null,
  deviceState = null,
  busy = false,
  progress = null,
  pendingCommit: controlledPendingCommit = undefined,
  onPendingCommitChange = null,
  onOpenConnect = null,
  onSetUnlock = null,
  onStageFlash = null,
  onVerifyFlash = null,
  onCancelFlash = null,
}) {
  const { t } = useI18n();
  const camera = (mobile ? deviceState : device?.device) || {};
  const unlock = camera.unlock || null;
  const connected = !!camera.connected && !camera.error;
  const deviceSessionKey = camera.deviceSessionKey || (camera.mock ? 'mock' : null);
  const supported = !!unlock?.supported;
  const ramUnlocked = !!(unlock?.ramUnlocked ?? (unlock?.unlocked && !unlock?.permanentInstalled));
  const permanentInstalled = !!unlock?.permanentInstalled;
  const permanentCinema = !!unlock?.permanentCinema;
  const ramCinema = !!(unlock?.ramCinema ?? (unlock?.cinemaMode && !permanentInstalled));
  const pb2State = unlock?.pb2State || 'stock';
  const pb2Supported = unlock?.pb2Supported !== false && pb2State !== 'unknown';
  const unlocked = !!(unlock?.unlocked || ramUnlocked || permanentInstalled);

  const feed = mobile ? progress : device?.progress;
  const externalBusy = mobile
    ? (busy && ['unlock', 'lock', 'flash-stage', 'flash-verify', 'flash-cancel'].includes(feed?.phase))
    : (device?.busy?.tool === 'open-gate');
  const locked = mobile ? !!busy : !!device?.locked;

  const [installMode, setInstallMode] = useState('ram'); // 'ram' | 'flash'
  const [cinemaMode, setCinemaMode] = useState(false);
  const [flashModal, setFlashModal] = useState(null); // null | { action: 'install' | 'uninstall', cinema: boolean }
  const [restoreModal, setRestoreModal] = useState(false);
  const [ackFlashModal, setAckFlashModal] = useState(false);
  const [localPendingCommit, setLocalPendingCommit] = useState(null);
  const isControlledCommit = typeof onPendingCommitChange === 'function';
  const pendingCommit = isControlledCommit ? (controlledPendingCommit || null) : localPendingCommit;
  const setPendingCommit = next => {
    if (isControlledCommit) onPendingCommitChange(next);
    else setLocalPendingCommit(next);
  };
  const [freshFlashResult, setFreshFlashResult] = useState(null);
  const [editingMode, setEditingMode] = useState(false);
  const [localAction, setLocalAction] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (connected) return;
    setFlashModal(null);
    setRestoreModal(false);
    if (!isControlledCommit) setLocalPendingCommit(null);
    setEditingMode(false);
  }, [connected, isControlledCommit]);

  useEffect(() => {
    if (!pendingCommit?.sessionKey || !deviceSessionKey) return;
    if (pendingCommit.sessionKey !== deviceSessionKey) {
      if (isControlledCommit) onPendingCommitChange(null);
      else setLocalPendingCommit(null);
    }
  }, [deviceSessionKey, pendingCommit, isControlledCommit, onPendingCommitChange]);

  const working = !!localAction || externalBusy;
  const disabled = locked || working;
  const isStaged = !!pendingCommit || !!unlock?.flashStaged;
  const showChooser = connected && supported && !isStaged && (editingMode || (!ramUnlocked && !permanentInstalled));

  const pct = working && feed && Number.isFinite(feed.total) && feed.total > 0
    ? Math.max(0, Math.min(100, Math.round((feed.done / feed.total) * 100)))
    : null;

  function connect() {
    if (mobile) onOpenConnect?.();
    else device?.navigate?.('connection');
  }

  function switchInstallMode(nextMode) {
    setInstallMode(nextMode);
    setError('');
  }

  function openFlashWarningModal(action) {
    if (disabled) return;
    setError('');
    setAckFlashModal(false);
    setFlashModal({ action, cinema: action === 'install' && cinemaMode });
  }

  function closeFlashWarningModal() {
    setFlashModal(null);
    setAckFlashModal(false);
  }

  async function runRam(enable) {
    if (disabled) return;
    setRestoreModal(false);
    setError('');
    setFreshFlashResult(null);
    const wantCinema = enable && cinemaMode;
    setLocalAction(enable ? 'unlock' : 'restore');
    try {
      const result = mobile
        ? await onSetUnlock?.(enable, wantCinema)
        : await device?.runOperation({
            tool: 'open-gate',
            label: enable ? t('og.unlocking') : t('og.restoreBtn'),
            execute: () => device.api.setUnlock({ enable, cinema: wantCinema }),
          });
      if (!result?.ok) {
        setError(result?.error || '操作未成功，请检查连接后重试。');
      } else {
        setEditingMode(false);
      }
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setLocalAction('');
    }
  }

  async function confirmStageFlash() {
    if (disabled || !flashModal || !ackFlashModal) return;
    const { action, cinema } = flashModal;
    closeFlashWarningModal();
    setError('');
    setFreshFlashResult(null);
    setLocalAction('flash-stage');
    try {
      const result = mobile
        ? await onStageFlash?.({ action, cinema })
        : await device?.runOperation({
            tool: 'open-gate',
            label: action === 'install' ? t('og.flashInstallBtn') : t('og.flashUninstallBtn'),
            execute: () => device.api.stageFlashUnlock({ action, cinema }),
          });
      if (!result?.ok) {
        setError(result?.error || '暂存 Flash 镜像失败，请检查连接后重试。');
      } else {
        setPendingCommit({ action, cinema, sessionKey: deviceSessionKey });
      }
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setLocalAction('');
    }
  }

  async function runVerifyFlash() {
    if (disabled || !pendingCommit) return;
    setError('');
    const { action, cinema } = pendingCommit;
    setLocalAction('flash-verify');
    try {
      const result = mobile
        ? await onVerifyFlash?.({ action, cinema })
        : await device?.runOperation({
            tool: 'open-gate',
            label: t('og.flashVerifyBtn'),
            execute: () => device.api.verifyFlashUnlock({ action, cinema }),
          });
      if (!result?.ok) {
        setError(result?.error || '校验未通过，请确认已在相机打开录制质量菜单。');
      } else {
        setPendingCommit(null);
        setEditingMode(false);
        setFreshFlashResult({ action, cinema });
      }
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setLocalAction('');
    }
  }

  async function runCancelFlash() {
    if (disabled) return;
    setError('');
    setLocalAction('flash-cancel');
    try {
      const result = mobile
        ? await onCancelFlash?.()
        : await device?.runOperation({
            tool: 'open-gate',
            label: t('og.flashCancelBtn'),
            execute: () => device.api.cancelFlashUnlock(),
          });
      if (!result?.ok) {
        setError(result?.error || '取消失败，请重试。');
      } else {
        setPendingCommit(null);
      }
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setLocalAction('');
    }
  }

  const stateKind = !connected
    ? 'disconnected'
    : !supported
      ? 'unsupported'
      : isStaged
        ? 'staged'
        : permanentInstalled || ramUnlocked
          ? 'active'
          : 'ready';

  const stateText = working
    ? t('og.unlocking')
    : !connected
      ? t('status.disconnected')
      : !supported
        ? t('og.unsupported')
        : isStaged
          ? t('og.staged')
          : permanentInstalled
            ? t('og.unlockedPerm')
            : ramUnlocked
              ? t('og.unlocked')
              : t('og.locked');

  const isPermUpdate = permanentInstalled || pb2State === 'upgrade';
  const flashSubmitLabel = isPermUpdate
    ? (cinemaMode ? t('og.flashUpdateCinemaBtn') : t('og.flashUpdateBtn'))
    : (cinemaMode ? t('og.flashInstallCinemaBtn') : t('og.flashInstallBtn'));

  let heroTitle = t('og.openName');
  let heroSubtitle = t('og.note');
  if (!connected) {
    heroTitle = t('og.openName');
    heroSubtitle = camera.pythonMissing || (device?.env && !device.env.python)
      ? '先准备好 Python 运行环境，再进入服务模式连接相机。'
      : '按住回放（▶）与 AF-ON 开机进入服务模式，用 USB 连接即可解锁。';
  } else if (!supported) {
    heroTitle = '当前固件不支持片门全开解锁';
    heroSubtitle = unlock?.error || t('og.only29');
  } else if (isStaged) {
    heroTitle = t('og.flashCommitTitle');
    heroSubtitle = t('og.flashCommitDesc');
  } else if (permanentInstalled && !editingMode) {
    heroTitle = freshFlashResult?.action === 'install' ? t('og.flashDoneTitle') : t('og.flashPermActiveTitle');
    heroSubtitle = freshFlashResult?.action === 'install' ? t('og.flashDoneSteps') : t('og.flashPermActiveDesc');
  } else if (ramUnlocked && !editingMode) {
    heroTitle = t('og.armedTitle');
    heroSubtitle = t('og.armedDesc');
  } else if (pb2State === 'upgrade') {
    heroTitle = t('og.openName');
    heroSubtitle = t('og.flashUpgradeNote');
  }

  return (
    <section className="og-studio" aria-label={t('nav.openGate')}>
      {/* Main Hero + Integrated Controls (matches LutDirect design language) */}
      <section className="og-card-hero" aria-labelledby="og-hero-title">
        <div className="og-hero">
          <div className="og-camera-art" aria-hidden="true">
            <img src={cameraPhoto} alt="" />
          </div>
          <div className="og-hero__copy">
            <div id="unlockState" className={'og-state is-' + stateKind} role="status">
              <i aria-hidden="true" />
              <span>{stateText}</span>
            </div>
            <h2 id="og-hero-title">{heroTitle}</h2>
            <p>{heroSubtitle}</p>

            {/* Primary Hero Actions */}
            <div className="og-actions">
              {!connected && (
                <button
                  id={mobile ? 'unlockConnectBtn' : 'openGateConnectBtn'}
                  type="button"
                  className="og-btn is-primary"
                  disabled={disabled}
                  onClick={connect}
                >
                  <UsbOutlined />{t('og.goConnect')}
                </button>
              )}

              {showChooser && installMode === 'ram' && (
                <>
                  <button
                    id="btnUnlockCamera"
                    type="button"
                    className="og-btn is-primary"
                    disabled={disabled}
                    onClick={() => runRam(true)}
                  >
                    {working ? <LoadingOutlined spin /> : <UnlockOutlined />}
                    {cinemaMode ? t('og.unlockCinemaBtn') : t('og.unlockBtn')}
                  </button>
                  {editingMode && (
                    <button type="button" className="og-btn" disabled={disabled} onClick={() => setEditingMode(false)}>
                      {t('mobile.audio.cancel')}
                    </button>
                  )}
                </>
              )}

              {showChooser && installMode === 'flash' && pb2Supported && (
                <>
                  <button
                    id="btnInstallFlash"
                    type="button"
                    className="og-btn is-danger"
                    disabled={disabled}
                    onClick={() => openFlashWarningModal('install')}
                  >
                    {working ? <LoadingOutlined spin /> : <ThunderboltOutlined />}
                    {flashSubmitLabel}
                  </button>
                  {editingMode && (
                    <button type="button" className="og-btn" disabled={disabled} onClick={() => setEditingMode(false)}>
                      {t('mobile.audio.cancel')}
                    </button>
                  )}
                </>
              )}

              {connected && supported && !isStaged && !showChooser && ramUnlocked && !permanentInstalled && (
                <>
                  <button
                    id="btnPromptRestoreUnlock"
                    type="button"
                    className="og-btn"
                    disabled={disabled}
                    onClick={() => setRestoreModal(true)}
                  >
                    <UndoOutlined />{t('og.restoreBtn')}
                  </button>
                  <button
                    id="btnSwitchToFlash"
                    type="button"
                    className="og-link-btn"
                    disabled={disabled}
                    onClick={() => {
                      setInstallMode('flash');
                      setCinemaMode(ramCinema);
                      setEditingMode(true);
                    }}
                  >
                    {t('og.flashSwitchToPermBtn')}
                  </button>
                </>
              )}

              {connected && supported && !isStaged && !showChooser && permanentInstalled && (
                <>
                  <button
                    id="btnChangePermOptions"
                    type="button"
                    className="og-btn is-primary"
                    disabled={disabled}
                    onClick={() => {
                      setInstallMode('flash');
                      setCinemaMode(!permanentCinema);
                      setEditingMode(true);
                    }}
                  >
                    {t('og.flashChangeOptBtn')}
                  </button>
                  <button
                    id="btnUninstallFlash"
                    type="button"
                    className="og-btn is-danger-subtle"
                    disabled={disabled}
                    onClick={() => openFlashWarningModal('uninstall')}
                  >
                    <UndoOutlined />{t('og.flashUninstallBtn')}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Integrated Mode & Cinema Mode Tray (only when choosing/editing) */}
        {showChooser && (
          <div className="og-config">
            <div className="og-mode-row" role="radiogroup" aria-label={t('og.modeTitle')}>
              <button
                id="modeRamCard"
                type="button"
                role="radio"
                aria-checked={installMode === 'ram'}
                className={'og-mode-pill' + (installMode === 'ram' ? ' is-ram' : '')}
                disabled={disabled}
                onClick={() => switchInstallMode('ram')}
              >
                <span className="og-radio-dot" aria-hidden="true" />
                <span className="og-mode-pill__body">
                  <span className="og-mode-pill__head">
                    <strong>{t('og.modeRamTitle')}</strong>
                    <em className="og-badge is-safe">{t('og.modeRamTag')}</em>
                  </span>
                  <small>{t('og.modeRamDesc')}</small>
                </span>
              </button>

              <button
                id="modeFlashCard"
                type="button"
                role="radio"
                aria-checked={installMode === 'flash'}
                className={'og-mode-pill' + (installMode === 'flash' ? ' is-flash' : '')}
                disabled={disabled}
                onClick={() => switchInstallMode('flash')}
              >
                <span className="og-radio-dot" aria-hidden="true" />
                <span className="og-mode-pill__body">
                  <span className="og-mode-pill__head">
                    <strong>{t('og.modeFlashTitle')}</strong>
                    <em className="og-badge is-danger">{t('og.modeFlashTag')}</em>
                  </span>
                  <small>{t('og.modeFlashDesc')}</small>
                </span>
              </button>
            </div>

            <label className={'og-cinema-row' + (cinemaMode ? ' is-checked' : '')}>
              <input
                id="optCinemaMode"
                type="checkbox"
                checked={cinemaMode}
                disabled={disabled || unlock?.cinemaSupported === false}
                onChange={e => setCinemaMode(e.target.checked)}
              />
              <span className="og-cinema-row__copy">
                <strong>{t('og.cinemaTitle')}</strong>
                <small>{t('og.cinemaDesc')}</small>
              </span>
              <em className="og-badge">{t('og.cinemaTag')}</em>
            </label>

            {installMode === 'flash' && !pb2Supported && (
              <p className="og-result is-error" role="alert">
                <WarningOutlined />
                <span>{unlock?.pb2Error || t('og.pb2Unknown')}</span>
              </p>
            )}
          </div>
        )}

        {/* Staged Flash Commit Bar */}
        {connected && supported && isStaged && (
          <div id="flashCommitAlert" className="og-commit-bar" role="status">
            <div className="og-commit-bar__path">
              <ExclamationCircleOutlined />
              <strong>{t('og.flashCommitPath')}</strong>
            </div>
            <div className="og-commit-bar__actions">
              {pendingCommit && (
                <button
                  id="btnVerifyFlash"
                  type="button"
                  className="og-btn is-primary"
                  disabled={disabled}
                  onClick={runVerifyFlash}
                >
                  <SafetyCertificateOutlined />{t('og.flashVerifyBtn')}
                </button>
              )}
              <button
                id="btnCancelFlash"
                type="button"
                className="og-btn"
                disabled={disabled}
                onClick={runCancelFlash}
              >
                <UndoOutlined />{t('og.flashCancelBtn')}
              </button>
            </div>
          </div>
        )}

        {/* Active Cinema Mode status strip */}
        {connected && supported && !showChooser && !isStaged && (permanentCinema || ramCinema) && (
          <p className="og-result" role="status">
            <CheckOutlined />
            <span>{t('og.cinemaActiveNote')}</span>
          </p>
        )}

        {freshFlashResult?.action === 'uninstall' && (
          <p className="og-result" role="status">
            <CheckOutlined />
            <span>{t('og.flashUninstalledNote')}</span>
          </p>
        )}

        {/* Live progress bar */}
        {working && (
          <div className="og-live" role="status">
            <div>
              <LoadingOutlined spin />
              <strong>{stateText}</strong>
              {pct !== null && <b>{pct}%</b>}
            </div>
            <progress max="100" value={pct ?? undefined} aria-label={stateText} />
            <span>{t('og.keepConnected')}</span>
          </div>
        )}

        {error && (
          <p className="og-result is-error" role="alert">
            <WarningOutlined />
            <span>{error}</span>
          </p>
        )}
      </section>

      {/* Two Commercial Spec Feature Cards (matching LutDirect 2-column grid) */}
      <div className="og-spec-grid">
        <article className="og-spec-card">
          <div className="og-spec-art is-frames" aria-hidden="true">
            <div className={'og-frame-32' + (unlocked ? ' is-armed' : '')}>
              <span>6K · 3:2</span>
              <div className="og-frame-169">
                <span>5.9K · 16:9</span>
              </div>
            </div>
          </div>
          <div className="og-spec-body">
            <h3>{t('og.openName')} / {t('og.wideName')}</h3>
            <p>5952 × 3968 (23.98p) · 5888 × 3312 (23.98p / 29.97p / PAL 25p)</p>
            <span className="og-spec-meta">{t('og.specMeta1')}</span>
          </div>
        </article>

        <article className="og-spec-card">
          <div className="og-spec-art is-hud" aria-hidden="true">
            <div className="og-hud-screen">
              <span className="og-hud-chip is-live">HDMI LIVE</span>
              <span className="og-hud-chip">∞ REC</span>
              <span className={'og-hud-chip' + ((cinemaMode || ramCinema || permanentCinema) ? ' is-accent' : '')}>
                V-LOG 0%
              </span>
            </div>
          </div>
          <div className="og-spec-body">
            <h3>{t('og.hdmiLabel')}</h3>
            <p>{t('og.hdmiVal')}</p>
            <span className="og-spec-meta">{t('og.specMeta2')}</span>
          </div>
        </article>
      </div>

      {/* Quiet single-line hardware telemetry */}
      {connected && supported && (
        <div className="og-telemetry">
          <span>DC-S5 FW 2.9</span>
          <span>{t('og.anchorsLabel')} {unlock?.verifiedAnchors || 0}/{unlock?.totalAnchors || 47}</span>
          <span>RAM {unlock?.unlockedWords || 0}/{unlock?.totalPatches || 11}</span>
          <span>Cinema {unlock?.cinemaWords || 0}/{unlock?.totalCinemaPatches || 12}</span>
          <span>Flash {pb2Label(pb2State, t)}</span>
        </div>
      )}

      {/* Dedicated High-Risk Flash Warning Modal (styled like LutDirect dialog) */}
      <Modal
        open={active && !!flashModal}
        centered
        width={440}
        footer={null}
        closable={false}
        mask={{ closable: false }}
        onCancel={closeFlashWarningModal}
        className="og-dialog"
        destroyOnHidden
        title={(
          <>
            <span aria-hidden="true" className="og-dialog-icon is-danger"><WarningOutlined /></span>
            <span className="og-dialog-title">{t('og.flashWarnTitle')}</span>
          </>
        )}
      >
        <div id="flashRiskModal" className="og-dialog-content">
          <ul className="og-dialog-risks">
            <li>{t('og.flashRiskBullet1')}</li>
            <li>{t('og.flashRiskBullet2')}</li>
            <li><strong>{t('og.flashRiskBullet3')}</strong></li>
          </ul>
          <label className="og-dialog-ack">
            <input
              id="ackFlashModal"
              type="checkbox"
              checked={ackFlashModal}
              onChange={e => setAckFlashModal(e.target.checked)}
            />
            <span>
              {flashModal?.action === 'uninstall' ? t('og.flashAckUninstall') : t('og.flashAckInstall')}
            </span>
          </label>
          <div className="og-dialog-actions">
            <button id="btnCancelFlashModal" type="button" className="og-btn" onClick={closeFlashWarningModal}>
              {t('og.flashModalCancel')}
            </button>
            <button
              id="btnConfirmFlashModal"
              type="button"
              className="og-btn is-danger"
              disabled={!ackFlashModal}
              onClick={confirmStageFlash}
            >
              {flashModal?.action === 'uninstall' ? <UndoOutlined /> : <ThunderboltOutlined />}
              {flashModal?.action === 'uninstall'
                ? t('og.flashModalConfirmUninstall')
                : t('og.flashModalConfirmInstall')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Clean RAM Restore Confirm Modal (matches LutDirect restore dialog) */}
      <Modal
        open={active && restoreModal}
        centered
        width={400}
        footer={null}
        closable={false}
        onCancel={() => setRestoreModal(false)}
        className="og-dialog"
        destroyOnHidden
        title={(
          <>
            <span aria-hidden="true" className="og-dialog-icon"><UndoOutlined /></span>
            <span className="og-dialog-title">{t('og.restoreBtn')}</span>
          </>
        )}
      >
        <p className="og-dialog-desc">{t('og.confirmRestore')}</p>
        <div className="og-dialog-actions">
          <button type="button" className="og-btn" onClick={() => setRestoreModal(false)}>
            {t('mobile.audio.cancel')}
          </button>
          <button
            id="btnConfirmRestoreUnlock"
            type="button"
            className="og-btn is-primary"
            onClick={() => runRam(false)}
          >
            {t('mobile.audio.confirm')}
          </button>
        </div>
      </Modal>
    </section>
  );
}
