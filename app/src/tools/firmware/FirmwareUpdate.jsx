import {
  Alert, Button, Card, Checkbox, Collapse, Descriptions, Divider, Flex, Modal, Popconfirm,
  Progress, Space, Spin, Steps, Tag, Typography,
} from 'antd';
import {
  BgColorsOutlined, BookOutlined, CheckCircleFilled, CheckCircleOutlined, CloseCircleOutlined, CloseOutlined, DownOutlined, FileProtectOutlined,
  FolderOpenOutlined, InfoCircleOutlined, QuestionCircleOutlined, ReloadOutlined,
  SafetyCertificateOutlined, SaveOutlined, ThunderboltOutlined, UndoOutlined, UnlockOutlined, UpOutlined, UsbOutlined, WarningOutlined,
} from '@ant-design/icons';
import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import SdExtensionWizard from '../sdext/SdExtensionWizard';
import LuminolInstallWizard from './LuminolInstallWizard';
import { BUNDLED_LUMINOL_RELEASE } from './luminolRelease.mjs';
import './FirmwareUpdate.css';

const { Text, Paragraph } = Typography;

// Keep the verified steps on screen after the user follows the USB instruction.
// A new connection or operation invalidates those steps.
function useLuminolCompletion(connected, sessionKey, operating) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (connected) setResult(null);
  }, [connected, sessionKey]);
  useEffect(() => {
    if (operating) setResult(null);
  }, [operating]);
  return [operating ? null : result, setResult];
}

export function LuminolCompletion({ action, mobile }) {
  const { t } = useI18n();
  const title = action === 'install' ? t('fw.lumDoneInstallTitle') : t('fw.lumDoneUninstallTitle');
  const steps = <ol style={{ margin: '6px 0 0', paddingInlineStart: '1.4em' }}>
    {action === 'install' && <li>{t('fw.lumDoneInstallDesc')}</li>}
    <li>{action === 'install' ? t('fw.lumSeatCard') : t('wiz.s3.disconnect')}</li>
    <li><strong>{t('wiz.s3.batteryTitle')}</strong></li>
    {action === 'install'
      ? <li>{t('fw.lumFirstStart')} {t('wiz.s4.step3')} {t('wiz.s4.step4')}</li>
      : <li>{t('wiz.s4.uninstallStep3')}</li>}
  </ol>;
  if (!mobile) return <Alert id="fwLuminolDoneAlert" type="warning" showIcon
    style={{ marginBottom: 14 }} title={title} description={steps} />;
  return <div id="fwLuminolDoneAlert" className="notice-bar is-warn" role="alert" style={{ marginTop: 10 }}>
    <WarningOutlined />
    <div className="notice-copy"><strong>{title}</strong>{steps}</div>
  </div>;
}

function LuminolUninstallNotice() {
  const { t } = useI18n();
  return <div role="alert" style={{ marginBlock: 8 }}>
    <strong>{t('wiz.s3.restartWarning')}</strong>
    <div>{t('wiz.s3.wait')}</div>
  </div>;
}

const CHECK_STATUS_META = {
  pass: { color: 'success', label: 'PASS', icon: <CheckCircleOutlined /> },
  info: { color: 'processing', label: 'INFO', icon: <InfoCircleOutlined /> },
  warn: { color: 'warning', label: 'WARN', icon: <WarningOutlined /> },
  fail: { color: 'error', label: 'FAIL', icon: <CloseCircleOutlined /> },
};

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  const mb = (bytes / (1024 * 1024)).toFixed(2);
  return `${bytes.toLocaleString()} B (${mb} MiB)`;
}

function formatGates(bypass, t, kind = 'all') {
  const details = Array.isArray(bypass?.blockingGateDetails) ? bypass.blockingGateDetails : [];
  if (details.length > 0) {
    const filtered = kind === 'all' ? details : details.filter(item => item.kind === kind);
    return filtered.map(item => t(`fw.gate.${item.id}`, { addr: item.addr, value: item.value }));
  }
  if (kind === 'safety') return Array.isArray(bypass?.safetyBlockingGates) ? bypass.safetyBlockingGates : [];
  return Array.isArray(bypass?.blockingGates) ? bypass.blockingGates : [];
}

function switchTagColor(sw, isStockV29) {
  if (!sw) return 'default';
  if (sw.state === 'unlocked') return 'success';
  if (sw.state === 'stock') return isStockV29 ? 'default' : (sw.ok ? 'warning' : 'error');
  return sw.ok ? 'success' : 'error';
}

export default function FirmwareUpdate({
  mobile = false,
  device = null,
  navigate = null,
  deviceState = null,
  busy = false,
  checking = false,
  progress = null,
  initialVerifyResult = null,
  pendingCommit = undefined,
  onPendingCommitChange = null,
  onOpenConnect = null,
  onRefreshDevice = null,
  onPickFirmware = null,
  onVerifyFirmware = null,
  onCopyFirmwareToSd = null,
  onCopySd = null,
  onSetUpdateBypass = null,
  onSetLuminolRam = null,
  onStageFlash = null,
  onVerifyFlash = null,
  onCancelFlash = null,
  backHandlerRef = null,
  hideLuminol = false,
} = {}) {
  if (!mobile) return <DesktopFirmwareUpdate device={device} navigate={navigate} />;
  return <MobileFirmwareUpdate
    deviceState={deviceState}
    busy={busy}
    checking={checking}
    progress={progress}
    initialVerifyResult={initialVerifyResult}
    pendingCommit={pendingCommit}
    onPendingCommitChange={onPendingCommitChange}
    onOpenConnect={onOpenConnect}
    onRefreshDevice={onRefreshDevice}
    onPickFirmware={onPickFirmware}
    onVerifyFirmware={onVerifyFirmware}
    onCopyFirmwareToSd={onCopyFirmwareToSd}
    onCopySd={onCopySd}
    onSetUpdateBypass={onSetUpdateBypass}
    onSetLuminolRam={onSetLuminolRam}
    onStageFlash={onStageFlash}
    onVerifyFlash={onVerifyFlash}
    onCancelFlash={onCancelFlash}
    backHandlerRef={backHandlerRef}
    hideLuminol={hideLuminol}
  />;
}

function DesktopFirmwareUpdate({ device, navigate }) {
  const [prepareSd, setPrepareSd] = useState(null); // null | 'all' | 'lut'
  const [luminolWizardStep, setLuminolWizardStep] = useState(null);
  const { lang, t } = useI18n();
  const { api, device: cameraInfo = {}, busy, progress, locked, checking, env } = device || {};

  // --- Safe Update .bin verifier state (offline, generic anti-brick by default) ---
  const [strictMode, setStrictMode] = useState(false);
  const [requireGate, setRequireGate] = useState(false);
  const [allowRestricted, setAllowRestricted] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [verifyResult, setVerifyResult] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [copyingSd, setCopyingSd] = useState(false);
  const [copySdResult, setCopySdResult] = useState(null);
  const [copySdError, setCopySdError] = useState('');

  // --- Camera RAM firmware-update unlock state ---
  const [bypassError, setBypassError] = useState('');
  const bypass = cameraInfo?.updateBypass;
  const unlock = cameraInfo?.unlock;
  const connected = !!cameraInfo?.connected && !cameraInfo?.error;
  const supported = !!bypass?.supported;
  const safetyGates = formatGates(bypass, t, 'safety');
  const allBlockingGates = formatGates(bypass, t, 'all');
  const hasSafetyBlocking = safetyGates.length > 0;
  const gateJoiner = lang === 'en' ? '; ' : '；';
  const readyToFlash = !!bypass?.readyToFlash && !hasSafetyBlocking;
  const canRestore = !!bypass?.canRestore;
  const working = busy?.tool === 'firmware-update';
  const lumWorking = busy?.tool === 'luminol-flash' || busy?.tool === 'luminol-ram';
  const actionDisabled = !!locked || working || lumWorking;

  // --- Flash-Free Luminol Dual-Mode (Pure RAM + postboot2 v3 Flash) state ---
  const [lumModal, setLumModal] = useState(null); // null | 'install' | 'uninstall'
  const [lumAck, setLumAck] = useState(false);
  const [lumPendingCommit, setLumPendingCommit] = useState(null); // null | { action: 'install' | 'uninstall' }
  const [lumFreshResult, setLumFreshResult] = useLuminolCompletion(connected, cameraInfo?.deviceSessionKey, !!busy);
  const [lumRamFreshResult, setLumRamFreshResult] = useState(null); // null | { enable: boolean }
  const [lumError, setLumError] = useState('');

  const pb2State = unlock?.pb2State || 'stock';
  const pb2Supported = unlock?.pb2Supported !== false && pb2State !== 'unknown';
  const luminolSupported = !!(unlock?.luminolSupported ?? unlock?.supported);
  const permanentLuminol = !!unlock?.permanentLuminol || pb2State === 'installed_luminol';
  const ramLuminolState = unlock?.ramLuminolState || (unlock?.ramLuminol ? 'staged' : 'stock');
  const hasOpenGatePerm = pb2State === 'installed_standard' || pb2State === 'installed_cinema' || pb2State === 'upgrade';
  const lumIsStaged = !!lumPendingCommit || !!unlock?.flashStaged;
  const lumStagedAction = lumPendingCommit?.action || (permanentLuminol ? 'uninstall' : 'install');
  const showLumCompletion = lumFreshResult && !lumIsStaged && !lumModal;
  const showLumRamGuide = !lumFreshResult && !lumIsStaged && !busy && !lumModal;

  useEffect(() => {
    if (connected) return;
    setLumModal(null);
    setLumAck(false);
    setLumPendingCommit(null);
    setLumRamFreshResult(null);
  }, [connected]);

  async function runVerify(
    filePath,
    strict = strictMode,
    meta = null,
    needGate = requireGate,
    allowRestr = allowRestricted,
  ) {
    if (!api?.verifyFirmware || !filePath || verifying) return;
    setVerifying(true);
    setVerifyError('');
    setCopySdResult(null);
    setCopySdError('');
    if (meta) setSelectedFile(meta);
    try {
      const res = await api.verifyFirmware(filePath, {
        strict,
        requireGate: needGate,
        allowRestricted: allowRestr,
        lang,
      });
      if (!res?.ok) {
        setVerifyResult(null);
        setVerifyError(res?.error || t('fw.verifyFailed'));
      } else {
        setVerifyResult(res);
      }
    } catch (err) {
      setVerifyResult(null);
      setVerifyError(err.message || String(err));
    } finally {
      setVerifying(false);
    }
  }

  async function handlePickFirmware() {
    if (!api?.pickFirmware || verifying) return;
    setVerifyError('');
    try {
      const picked = await api.pickFirmware();
      if (!picked?.path) return;
      await runVerify(picked.path, strictMode, picked, requireGate, allowRestricted);
    } catch (err) {
      setVerifyError(err.message || String(err));
    }
  }

  async function handleDrop(event) {
    event.preventDefault();
    setDragOver(false);
    if (verifying) return;
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const filePath = api?.pathForFile?.(file);
    if (!filePath) {
      setVerifyError(t('fw.dropPathError'));
      return;
    }
    await runVerify(
      filePath,
      strictMode,
      { path: filePath, name: file.name, size: file.size },
      requireGate,
      allowRestricted,
    );
  }

  async function handleToggleStrict(event) {
    const next = event.target.checked;
    setStrictMode(next);
    if (selectedFile?.path && !verifying) {
      await runVerify(selectedFile.path, next, selectedFile, requireGate, allowRestricted);
    }
  }

  async function handleToggleRequireGate(event) {
    const next = event.target.checked;
    setRequireGate(next);
    if (selectedFile?.path && !verifying) {
      await runVerify(selectedFile.path, strictMode, selectedFile, next, allowRestricted);
    }
  }

  async function handleToggleAllowRestricted(event) {
    const next = event.target.checked;
    setAllowRestricted(next);
    if (selectedFile?.path && !verifying) {
      await runVerify(selectedFile.path, strictMode, selectedFile, requireGate, next);
    }
  }

  async function handleCopyFirmwareToSd() {
    if (!api?.copyFirmwareToSd || !verifyResult?.safe || copyingSd || verifying) return;
    const sourcePath = verifyResult.file?.path || selectedFile?.path;
    const expectedSha256 = verifyResult.file?.sha256;
    if (!sourcePath || !expectedSha256) return;
    setCopyingSd(true);
    setCopySdError('');
    try {
      const res = await api.copyFirmwareToSd({
        sourcePath,
        suggestedName: verifyResult.file?.name || selectedFile?.name || 'S5___V30.bin',
        expectedSha256,
      });
      if (!res || res.canceled) return;
      if (res.ok) setCopySdResult(res);
      else setCopySdError(res.error || t('fw.copySdFailed'));
    } catch (err) {
      setCopySdError(err.message || String(err));
    } finally {
      setCopyingSd(false);
    }
  }

  async function runUnlock(enable) {
    if (!api?.setUpdateBypass || actionDisabled) return;
    setBypassError('');
    try {
      const result = await device.runOperation({
        tool: 'firmware-update',
        label: enable ? t('fw.unlockingLabel') : t('fw.restoringLabel'),
        execute: () => api.setUpdateBypass(enable),
      });
      if (!result?.ok) setBypassError(result?.error || t('fw.opFailed'));
    } catch (err) {
      setBypassError(err.message || String(err));
    }
  }

  async function runLuminolRam(enable) {
    if (!api?.setLuminolRam || actionDisabled) return;
    setLumError('');
    setLumRamFreshResult(null);
    try {
      const result = await device.runOperation({
        tool: 'luminol-ram',
        label: enable ? t('fw.lumRamEnablingLabel') : t('fw.lumRamRestoringLabel'),
        execute: () => api.setLuminolRam(enable),
      });
      if (result?.ok) {
        setLumRamFreshResult({ enable });
      } else {
        setLumError(result?.error || t('fw.opFailed'));
      }
    } catch (err) {
      setLumError(err.message || String(err));
    }
  }

  async function runLuminolStage(action) {
    if (!api?.stageFlashUnlock || actionDisabled) return;
    setLumModal(null);
    setLumAck(false);
    setLumError('');
    setLumFreshResult(null);
    try {
      const result = await device.runOperation({
        tool: 'luminol-flash',
        label: t('fw.lumStagingLabel'),
        execute: () => api.stageFlashUnlock({ action, cinema: false, profile: 'luminol' }),
      });
      if (result?.ok && result?.staged) {
        setLumPendingCommit({ action });
      } else {
        setLumError(result?.error || t('fw.opFailed'));
      }
    } catch (err) {
      setLumError(err.message || String(err));
    }
  }

  async function runLuminolVerify() {
    if (!api?.verifyFlashUnlock || actionDisabled) return;
    const action = lumStagedAction;
    setLumError('');
    try {
      const result = await device.runOperation({
        tool: 'luminol-flash',
        label: t('fw.lumVerifyingLabel'),
        execute: () => api.verifyFlashUnlock({ action, cinema: false, profile: 'luminol' }),
      });
      if (result?.ok === true && result?.verified === true) {
        setLumPendingCommit(null);
        setLumFreshResult({ action });
      } else {
        setLumError(result?.error || t('fw.opFailed'));
      }
    } catch (err) {
      setLumError(err.message || String(err));
    }
  }

  async function runLuminolCancel() {
    if (!api?.cancelFlashUnlock || actionDisabled) return;
    setLumError('');
    try {
      const result = await device.runOperation({
        tool: 'luminol-flash',
        label: t('fw.lumCancellingLabel'),
        execute: () => api.cancelFlashUnlock(),
      });
      if (result?.ok) {
        setLumPendingCommit(null);
      } else {
        setLumError(result?.error || t('fw.opFailed'));
      }
    } catch (err) {
      setLumError(err.message || String(err));
    }
  }

  const totalSteps = progress?.total || (progress?.phase === 'update-restore' ? 3 : 6);
  const percent = working ? Math.round(((progress?.done || 0) / totalSteps) * 100) : 0;
  const lumPercent = lumWorking && progress?.total > 0
    ? Math.min(100, Math.round(((progress?.done || 0) / progress.total) * 100))
    : 0;

  const lumRamStatusTag = !connected
    ? <Tag>{t('status.disconnected')}</Tag>
    : !luminolSupported
      ? <Tag color="error">{t('fw.unsupported')}</Tag>
      : ramLuminolState === 'active'
        ? <Tag color="success">{t('fw.lumRamStateActive')}</Tag>
        : ramLuminolState === 'staged'
          ? <Tag color="processing">{t('fw.lumRamStateStaged')}</Tag>
          : ramLuminolState === 'partial'
            ? <Tag color="warning">{t('fw.lumRamStatePartial')}</Tag>
            : <Tag>{t('fw.lumRamStateStock')}</Tag>;

  const lumStatusTag = !connected
    ? <Tag>{t('status.disconnected')}</Tag>
    : !luminolSupported
      ? <Tag color="error">{t('fw.unsupported')}</Tag>
      : lumIsStaged
        ? <Tag color="processing">{t('fw.lumStateStaged')}</Tag>
        : permanentLuminol
          ? <Tag color="success">{t('fw.lumStateInstalled')}</Tag>
          : !pb2Supported
            ? <Tag color="error">{t('fw.lumStateUnknown')}</Tag>
            : hasOpenGatePerm
              ? <Tag color="warning">{t('fw.lumStateOtherPb2')}</Tag>
              : <Tag>{t('fw.lumStateStock')}</Tag>;

  const bypassStatusTag = !connected
    ? <Tag>{t('status.disconnected')}</Tag>
    : !supported
      ? <Tag color="error">{t('fw.unsupported')}</Tag>
      : hasSafetyBlocking
        ? <Tag color="error">{t('fw.menuBtnGray')}</Tag>
        : readyToFlash
          ? <Tag color="success">{t('fw.stateReady')}</Tag>
          : <Tag color="warning">{t('fw.stateLocked')}</Tag>;

  const verifyStatusTag = verifying
    ? <Tag color="processing">{t('fw.verifyingTag')}</Tag>
    : verifyResult
      ? (verifyResult.safe
        ? <Tag color={verifyResult.warnings.length > 0 ? 'warning' : 'success'}>
            {verifyResult.warnings.length > 0 ? 'SAFE TO FLASH (WARN)' : 'SAFE TO FLASH'}
          </Tag>
        : <Tag color="error">DO NOT FLASH</Tag>)
      : <Tag>{t('fw.offlineReady')}</Tag>;

  const verifyDesc = verifyResult?.summary;
  const switches = verifyDesc?.switches;

  return <Flex vertical gap={16} className="fw-update">
    {/* Primary Entry: One-Click Luminol 7-Step Installer */}
    <Card
      id="fwLuminolOneClickCard"
      title={<Space><SafetyCertificateOutlined />{t('lumWiz.cardTitle')}</Space>}
      extra={<Tag color="processing">Luminol v{BUNDLED_LUMINOL_RELEASE.version}</Tag>}
    >
      <Paragraph style={{ marginBottom: 12 }}>
        {t('lumWiz.cardDesc')}
      </Paragraph>
      <Space wrap style={{ marginBottom: 14 }}>
        <Tag>{t('lumWiz.chipStep1')}</Tag>
        <Tag>{t('lumWiz.chipStep2')}</Tag>
        <Tag>{t('lumWiz.chipStep3')}</Tag>
        <Tag>{t('lumWiz.chipStep4')}</Tag>
        <Tag>{t('lumWiz.chipStep5')}</Tag>
        <Tag>{t('lumWiz.chipStep6')}</Tag>
        <Tag>{t('lumWiz.chipStep7')}</Tag>
      </Space>
      <div>
        <Space wrap>
          <Button
            id="btnStartLuminolWizard"
            type="primary"
            size="large"
            icon={<ThunderboltOutlined />}
            onClick={() => setLuminolWizardStep(1)}
          >
            {t('lumWiz.startBtn')}
          </Button>
          <Button
            id="btnOpenLuminolManual"
            size="large"
            icon={<BookOutlined />}
            onClick={() => setLuminolWizardStep(7)}
          >
            {t('lumWiz.s1.openManual')}
          </Button>
        </Space>
      </div>
    </Card>

    {luminolWizardStep !== null && <LuminolInstallWizard
      device={cameraInfo}
      checking={checking}
      busy={!!busy}
      initialStep={luminolWizardStep}
      onClose={() => setLuminolWizardStep(null)}
      onOpenConnect={() => { setLuminolWizardStep(null); navigate?.('connection'); }}
      onRefresh={() => device?.refreshDevice?.()}
      onGetRelease={() => api?.getLuminolRelease?.()}
      onPickFirmware={() => api?.pickFirmware?.()}
      onInstallToSd={opts => api?.installLuminolToSd?.(opts)}
      onSetUpdateBypass={async enable => {
        if (!api?.setUpdateBypass) return { ok: false, error: t('fw.opFailed') };
        const res = await device.runOperation({
          tool: 'firmware-update',
          label: enable ? t('fw.unlockingLabel') : t('fw.restoringLabel'),
          execute: () => api.setUpdateBypass(enable),
        });
        return res;
      }}
      onSubscribeProgress={cb => api?.onProgress?.(cb)}
    />}

    {/* Secondary Collapsible Section: Manual Custom .bin Safe Update Verifier & Legacy Tools */}
    <details className="fw-procedure">
      <summary>{t('lumWiz.advancedSummary')}</summary>
      <Flex vertical gap={16}>
    {/* Top High-Risk Warning */}
    <Alert
      id="fwWarningAlert"
      type="warning"
      showIcon
      icon={<WarningOutlined />}
      title={<Text strong>{t('fw.warnTitle')}</Text>}
      description={<ul className="fw-notes">
        <li>{t('fw.warnRisk')}</li>
        <li><strong>{t('fw.warnBatteryHead')}</strong>{t('fw.warnBatteryBody')}</li>
        <li><strong>{t('fw.warnVerifyHead')}</strong>{t('fw.warnVerifyBody')}</li>
        <li><strong>{t('fw.warnCh4Head')}</strong>{t('fw.warnCh4Body')}</li>
      </ul>}
    />

    {/* Section 1: Safe Update .bin / .upd Verifier */}
    <Card
      id="fwSafeCheckCard"
      title={<Space><SafetyCertificateOutlined /><span>{t('fw.checkerTitle')}</span></Space>}
      extra={selectedFile || verifying ? verifyStatusTag : null}
    >
      <div
        className={`fw-dropzone${dragOver ? ' is-dragover' : ''}`}
        onDragOver={event => { event.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <FileProtectOutlined className="fw-dropzone__icon" />
        <div className="fw-dropzone__copy">
          <Text strong>{selectedFile ? selectedFile.name : t('fw.dropHint')}</Text>
          <Text type="secondary">
            {selectedFile
              ? `${formatBytes(selectedFile.size)} · ${selectedFile.path}`
              : t('fw.dropSub')}
          </Text>
        </div>
        <Space wrap>
          <Button
            id="btnPickFirmware"
            type="primary"
            icon={<FolderOpenOutlined />}
            loading={verifying}
            onClick={handlePickFirmware}
          >
            {selectedFile ? t('fw.pickAnother') : t('fw.pickFile')}
          </Button>
          {selectedFile?.path && <Button
            id="btnReverifyFirmware"
            icon={<ReloadOutlined />}
            disabled={verifying}
            onClick={() => runVerify(selectedFile.path, strictMode, selectedFile, requireGate, allowRestricted)}
          >
            {t('fw.reverify')}
          </Button>}
        </Space>
      </div>

      <details className="fw-check-settings">
        <summary>{t('mobile.fw.advClosed')}{allowRestricted && <Tag color="warning">{t('fw.allowRestricted')}</Tag>}</summary>
        <Flex align="center" justify="space-between" wrap gap={12} style={{ marginTop: 12 }}>
          <Space wrap size={16}>
            <Checkbox
              id="chkStrictVerify"
              checked={strictMode}
              disabled={verifying}
              onChange={handleToggleStrict}
            >
              {t('fw.strictMode')}
            </Checkbox>
            <Checkbox
              id="chkRequireGate"
              checked={requireGate}
              disabled={verifying}
              onChange={handleToggleRequireGate}
            >
              {t('fw.requireGate')}
            </Checkbox>
            <Checkbox
              id="chkAllowRestricted"
              checked={allowRestricted}
              disabled={verifying}
              onChange={handleToggleAllowRestricted}
            >
              {t('fw.allowRestricted')}
            </Checkbox>
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>{t('fw.checkerNote')}</Text>
        </Flex>
      </details>

      {verifying && <div className="fw-verifying">
        <Spin />
        <Text type="secondary">{t('fw.verifyingDesc')}</Text>
      </div>}

      {verifyError && <Alert
        type="error"
        showIcon
        style={{ marginTop: 16 }}
        title={t('fw.verifyFailed')}
        description={verifyError}
      />}

      {verifyResult && !verifying && <div className="fw-result" id="fwVerifyResult">
        <Alert
          type={verifyResult.safe
            ? (verifyResult.warnings.length > 0 ? 'warning' : (verifyDesc.isStockV29 ? 'info' : 'success'))
            : 'error'}
          showIcon
          title={<Text strong>
            {verifyResult.safe
              ? t(verifyDesc.isStockV29 ? 'fw.verdictStockV29' : 'fw.verdictSafe', {
                  sec: (verifyResult.elapsedMs / 1000).toFixed(2),
                })
              : t('fw.verdictUnsafe', {
                  count: verifyDesc.failCount + (verifyResult.strict ? verifyDesc.warnCount : 0),
                  sec: (verifyResult.elapsedMs / 1000).toFixed(2),
                })}
          </Text>}
          description={verifyResult.safe
            ? <div>
                <div>
                  {verifyDesc.isStockV29
                    ? t('fw.verdictStockV29Desc')
                    : verifyDesc.hasInCameraGate
                      ? t('fw.verdictSafeDesc')
                      : t('fw.verdictSafeNoGateDesc')}
                </div>
                {verifyResult.warnings.length > 0 && <ul className="fw-fail-list" style={{ marginTop: 8 }}>
                  {verifyResult.warnings.map((item, idx) => <li key={`sw-${idx}`}>[WARN] {item}</li>)}
                </ul>}
              </div>
            : <ul className="fw-fail-list">
                {verifyResult.failures.map((item, idx) => <li key={idx}>{item}</li>)}
                {verifyResult.strict && verifyResult.warnings.map((item, idx) => <li key={`w-${idx}`}>[STRICT WARN] {item}</li>)}
              </ul>}
        />

        {verifyResult.safe && api?.copyFirmwareToSd && <div style={{ marginTop: 12 }}>
          <Space wrap align="center">
            <Button
              id="btnCopyFirmwareToSd"
              type="primary"
              icon={<SaveOutlined />}
              loading={copyingSd}
              disabled={verifying || copyingSd}
              onClick={handleCopyFirmwareToSd}
            >
              {copyingSd ? t('fw.copySdBusy') : t('fw.copySdBtn')}
            </Button>
          </Space>
          {copyingSd && progress?.phase === 'copy-firmware' && progress.total > 0 && (
            <Progress percent={Math.min(100, Math.round((progress.done / progress.total) * 100))} status="active" style={{ marginTop: 10 }} />
          )}
          {copySdError && <Alert type="error" showIcon style={{ marginTop: 10 }} title={t('fw.copySdFailed')} description={copySdError} />}
          {copySdResult?.ok && <Alert
            id="fwCopySdDone"
            type="success"
            showIcon
            style={{ marginTop: 10 }}
            title={t('fw.copySdDoneTitle')}
            description={<>
              <div>{t('fw.copySdDoneDesc', { file: copySdResult.fileName || copySdResult.path })}</div>
              {copySdResult.hasConflictMc801e && <div style={{ marginTop: 6 }}>{t('fw.copySdConflictMc801e')}</div>}
            </>}
          />}
        </div>}

        <Descriptions column={2} size="small" bordered style={{ marginTop: 14 }} items={[
          { key: 'file', label: t('fw.metaFile'), children: verifyResult.file.name || '—' },
          { key: 'size', label: t('fw.metaSize'), children: formatBytes(verifyResult.file.size) },
          {
            key: 'model',
            label: t('fw.metaModel'),
            children: `${verifyDesc.model || '—'} · ${verifyDesc.versionText || '—'}${verifyDesc.versionBcd ? ` (${verifyDesc.versionBcd})` : ''}${verifyDesc.bodyVersionText && verifyDesc.bodyVersionBcd !== verifyDesc.versionBcd ? ` · ${t('fw.bodyVerLabel')} ${verifyDesc.bodyVersionText}${verifyDesc.bodyVersionBcd ? ` (${verifyDesc.bodyVersionBcd})` : ''}` : ''}`,
          },
          { key: 'crc', label: t('fw.metaCrc'), children: <Text code>{verifyDesc.crc32 || '—'}</Text> },
          {
            key: 'stock',
            label: t('fw.metaComponents'),
            children: verifyDesc.modifiedComponents.length === 0
              ? `${verifyDesc.stockCount}/${verifyDesc.totalComponents} (${t('fw.allStock')})`
              : `${verifyDesc.stockCount}/${verifyDesc.totalComponents} · ${t('fw.modifiedList')}: ${verifyDesc.modifiedComponents.map(m => `[${m.idx}]${m.name}`).join(', ')}`,
          },
          {
            key: 'protected',
            label: t('fw.metaProtected'),
            children: `${verifyDesc.protectedRegionsOk}/${verifyDesc.protectedRegionsTotal}${verifyDesc.protectedBytes ? ` (${verifyDesc.protectedBytes.toLocaleString()} B)` : ''}`,
          },
          {
            key: 'gate',
            label: t('fw.metaGate'),
            children: verifyDesc.hasInCameraGate
              ? <Tag color={verifyDesc.inCameraGateId === 'v1-legacy' || verifyDesc.inCameraGateId === 'unknown' ? 'warning' : 'success'}>
                  {verifyDesc.inCameraGateId === 'unknown'
                    ? t('fw.gateUnknown', { addr: verifyDesc.inCameraGateTarget })
                    : `${t('fw.gateInstalled', { addr: verifyDesc.inCameraGateTarget })}${verifyDesc.inCameraGateId ? ` (${verifyDesc.inCameraGateId})` : ''}`}
                </Tag>
              : <Tag color={verifyResult.requireGate ? 'error' : 'default'}>{t('fw.gateAbsent')}</Tag>,
          },
          {
            key: 'switches',
            label: t('fw.metaSwitches'),
            children: switches?.ecdsa ? <Space size={[4, 4]} wrap>
              <Tag color={switchTagColor(switches.ecdsa, verifyDesc.isStockV29)}>ECDSA {switches.ecdsa.raw}</Tag>
              <Tag color={switchTagColor(switches.uiBtn, verifyDesc.isStockV29)}>UI {switches.uiBtn.raw}</Tag>
              <Tag color={switchTagColor(switches.updVer, verifyDesc.isStockV29)}>VER {switches.updVer.raw}</Tag>
              {switches.subVer && <Tag color={switches.subVer.ok ? 'success' : 'error'}>SUB {switches.subVer.raw}</Tag>}
            </Space> : '—',
          },
          {
            key: 'sha',
            label: 'SHA-256',
            span: 2,
            children: <Text code copyable className="break-text">{verifyResult.file.sha256}</Text>,
          },
        ]} />

        <Collapse
          key={`${verifyResult.file.sha256}-${verifyResult.safe}-${verifyResult.warnings.length}-${lang}`}
          size="small"
          style={{ marginTop: 14 }}
          defaultActiveKey={verifyResult.safe && verifyResult.warnings.length === 0 ? [] : ['details']}
          items={[{
            key: 'details',
            label: t('fw.detailsToggle', {
              pass: verifyDesc.passCount,
              warn: verifyDesc.warnCount,
              fail: verifyDesc.failCount,
            }),
            children: <Flex vertical gap={12}>
              {verifyResult.stages.map(stage => <div key={stage.id} className="fw-stage">
                <Text strong className="fw-stage__title">{stage.title}</Text>
                <ul className="fw-check-list">
                  {stage.checks.map((chk, idx) => {
                    const meta = CHECK_STATUS_META[chk.status] || CHECK_STATUS_META.info;
                    return <li key={idx}>
                      <Tag color={meta.color} icon={meta.icon}>{meta.label}</Tag>
                      <span className="break-text">{chk.message}</span>
                    </li>;
                  })}
                </ul>
              </div>)}
            </Flex>,
          }]}
        />
      </div>}
    </Card>

    <details className="fw-procedure">
      <summary>{t('fw.stepsTitle')}</summary>
      <Steps
        size="small"
        orientation="vertical"
        current={verifyResult?.safe ? (readyToFlash ? 3 : (connected ? 2 : 1)) : 0}
        items={[
          { title: t('fw.step1Title'), content: t('fw.step1Desc') },
          { title: t('fw.step2Title'), content: t('fw.step2Desc') },
          { title: t('fw.step3Title'), content: t('fw.step3Desc') },
          { title: t('fw.step4Title'), content: t('fw.step4Desc') },
        ]}
      />
    </details>

    {/* Section 2: Simplified One-Click Firmware Update Unlock (RAM-only) */}
    <Card
      id="fwBypassCard"
      title={<Space><UnlockOutlined /><span>{t('fw.bypassTitle')}</span></Space>}
      extra={<span id="fwBypassState">{bypassStatusTag}</span>}
    >
      {!connected && <Alert
        type="info"
        showIcon
        title={t('fw.notConnectedTitle')}
        description={cameraInfo?.pythonMissing || (env && !env.python)
          ? t('fw.needPythonDesc')
          : t('fw.notConnectedDesc')}
        action={<Button id="fwConnectBtn" onClick={() => navigate?.('connection')}>{t('og.goConnect')}</Button>}
      />}

      {connected && !supported && <Alert
        type="error"
        showIcon
        title={t('fw.unsupportedTitle')}
        description={bypass?.error || t('fw.unsupportedDesc')}
      />}

      {connected && supported && <>
        {hasSafetyBlocking && <Alert
          id="fwSafetyGateAlert"
          type="warning"
          showIcon
          style={{ marginBottom: 14 }}
          title={t('fw.safetyGateTitle')}
          description={t('fw.safetyGateDesc', { gates: safetyGates.join(gateJoiner) })}
        />}

        <Alert
          type={readyToFlash ? 'success' : 'info'}
          showIcon
          title={readyToFlash ? t('fw.readyBannerTitle') : t('fw.lockedBannerTitle')}
          description={readyToFlash ? t('fw.readyBannerDesc') : t('fw.lockedBannerDesc')}
        />

        <Descriptions column={2} size="small" bordered style={{ marginTop: 14 }} items={[
          {
            key: 'verify',
            label: t('fw.sigLabel'),
            children: bypass.verifyBypassed
              ? <Tag color="success">{bypass.switchOn ? t('fw.sigBypassedSwitch') : t('fw.sigBypassedCode')}</Tag>
              : <Tag color="default">{t('fw.sigStock')}</Tag>,
          },
          {
            key: 'menu',
            label: t('fw.menuBtnLabel'),
            children: bypass.menuUnlocked && !hasSafetyBlocking
              ? <Tag color="success">{t('fw.menuBtnReady')}</Tag>
              : <Tag color="warning">{t('fw.menuBtnGray')}</Tag>,
          },
          ...(allBlockingGates.length > 0 ? [{
            key: 'gates',
            label: t('fw.blockingGatesLabel'),
            span: 2,
            children: <Text type={hasSafetyBlocking ? 'danger' : 'secondary'} style={{ fontSize: 12 }}>
              {allBlockingGates.join(gateJoiner)}
            </Text>,
          }] : []),
        ]} />

        {working && <Progress percent={percent} status="active" style={{ marginTop: 14 }} />}

        <Flex align="center" justify="space-between" wrap gap={12} style={{ marginTop: 16 }}>
          <Space wrap>
            <Button
              id="btnCheckFirmwareUpdate"
              icon={<ReloadOutlined />}
              loading={checking}
              disabled={actionDisabled}
              onClick={() => device?.refreshDevice?.()}
            >
              {t('fw.checkStatusBtn')}
            </Button>
            {!readyToFlash && <Button
              id="btnUnlockFirmwareUpdate"
              type="primary"
              icon={<UnlockOutlined />}
              loading={working}
              disabled={actionDisabled || hasSafetyBlocking}
              onClick={() => runUnlock(true)}
            >
              {t('fw.unlockBtn')}
            </Button>}
            {canRestore && <Popconfirm
              title={t('fw.restoreConfirmTitle')}
              description={t('fw.restoreConfirmDesc')}
              okText={t('fw.restoreConfirmOk')}
              cancelText={t('lut.cancel')}
              disabled={actionDisabled}
              onConfirm={() => runUnlock(false)}
            >
              <Button
                id="btnRestoreFirmwareUpdate"
                icon={<UndoOutlined />}
                loading={working}
                disabled={actionDisabled}
              >
                {t('fw.restoreBtn')}
              </Button>
            </Popconfirm>}
          </Space>
          <Text type="secondary" className="fw-addr-line">
            switch {bypass.switchRaw || '—'} · code {bypass.codeRaw || '—'} · menu {bypass.menuCodeRaw || '—'}
          </Text>
        </Flex>
      </>}

      {bypassError && <Alert type="error" showIcon title={t('fw.opFailed')} description={bypassError} style={{ marginTop: 16 }} />}
      {working && <Paragraph type="secondary" style={{ margin: '12px 0 0' }}>{t('fw.keepUsb')}</Paragraph>}
    </Card>

    {/* Section 3: Flash-Free Luminol Bootstrapper via postboot2 (2 KiB Flash) */}
    <Card
      id="fwLuminolCard"
      title={<Space><ThunderboltOutlined /><span>{t('fw.lumTitle')}</span></Space>}
      extra={<span id="fwLuminolState">{lumStatusTag}</span>}
    >
      <Paragraph type="secondary" style={{ marginTop: 0 }}>{t('fw.lumDesc')}</Paragraph>
      <Space wrap style={{ marginBottom: 12 }}>
        <Button icon={<FolderOpenOutlined />} disabled={actionDisabled || lumIsStaged}
          onClick={() => setPrepareSd('all')}>{t('wiz.card.prepareFirst')}</Button>
        <Button icon={<BgColorsOutlined />} disabled={actionDisabled || lumIsStaged}
          onClick={() => setPrepareSd('lut')}>{t('wiz.card.copyLutsOnly')}</Button>
      </Space>
      {prepareSd && <SdExtensionWizard device={cameraInfo} initialStep={4} prepareOnly initialLutOnly={prepareSd === 'lut'}
        onClose={() => setPrepareSd(null)}
        onCopySd={(files, cardMethod) => api.copySdPackage({ files, cardMethod })}
        onVerifySd={(files, cardMethod) => api.verifySdPackage({ files, cardMethod })}
        onListReleases={options => api.listLuminolReleases?.(options)}
        onFetchRelease={options => api.fetchLuminolRelease?.(options)} />}

      {!connected && showLumCompletion && <LuminolCompletion action={lumFreshResult.action} />}
      {!connected && !showLumCompletion && <Alert
        type="info"
        showIcon
        title={t('fw.notConnectedTitle')}
        description={cameraInfo?.pythonMissing || (env && !env.python)
          ? t('fw.needPythonDesc')
          : t('fw.notConnectedDesc')}
        action={<Button onClick={() => navigate?.('connection')}>{t('og.goConnect')}</Button>}
      />}

      {connected && !luminolSupported && <Alert
        type="error"
        showIcon
        title={t('fw.unsupportedTitle')}
        description={unlock?.error || t('fw.unsupportedDesc')}
      />}

      {connected && luminolSupported && <>
        {/* Mode 1: Pure RAM Temporary Loader (Default, 0-byte Flash write) */}
        <div id="fwLuminolRamSection">
          <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 6 }}>
            <Text strong>{t('fw.lumRamTitle')}</Text>
            {lumRamStatusTag}
          </Flex>
          <Paragraph type="secondary" style={{ marginTop: 0, marginBottom: 12 }}>{t('fw.lumRamDesc')}</Paragraph>

          {showLumRamGuide && ramLuminolState === 'active' && <Alert
            type="success"
            showIcon
            style={{ marginBottom: 12 }}
            title={t('fw.lumRamActiveTitle')}
            description={t('fw.lumRamActiveDesc')}
          />}

          {showLumRamGuide && (lumRamFreshResult || ramLuminolState === 'staged') && ramLuminolState !== 'active' && <Alert
            id="fwLuminolRamDoneAlert"
            type="success"
            showIcon
            style={{ marginBottom: 12 }}
            title={lumRamFreshResult && !lumRamFreshResult.enable ? t('fw.lumRamDoneDisableTitle') : t('fw.lumRamDoneEnableTitle')}
            description={lumRamFreshResult && !lumRamFreshResult.enable ? t('fw.lumRamDoneDisableDesc') : t('fw.lumRamDoneEnableDesc')}
          />}

          <Space wrap>
            <Button
              id="btnEnableLuminolRam"
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={busy?.tool === 'luminol-ram'}
              disabled={actionDisabled || ramLuminolState === 'active'}
              onClick={() => runLuminolRam(true)}
            >
              {ramLuminolState === 'staged' ? t('fw.lumRamReapplyBtn') : t('fw.lumRamEnableBtn')}
            </Button>
            {(ramLuminolState === 'staged' || ramLuminolState === 'partial') && <Button
              id="btnDisableLuminolRam"
              icon={<UndoOutlined />}
              loading={busy?.tool === 'luminol-ram'}
              disabled={actionDisabled}
              onClick={() => runLuminolRam(false)}
            >
              {t('fw.lumRamDisableBtn')}
            </Button>}
          </Space>
        </div>

        <Divider style={{ margin: '18px 0' }} />

        {/* Mode 2: postboot2 v3 Flash Persistence (Online Manual 0x068A35A6 Entry) */}
        <div id="fwLuminolFlashSection">
          <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 6 }}>
            <Text strong>{t('fw.lumFlashTitle')}</Text>
            {lumStatusTag}
          </Flex>
          <Paragraph type="secondary" style={{ marginTop: 0, marginBottom: 12 }}>{t('fw.lumFlashDesc')}</Paragraph>

          {!pb2Supported && <Alert
            type="error"
            showIcon
            style={{ marginBottom: 14 }}
            title={t('fw.lumStateUnknown')}
            description={unlock?.pb2Error || t('og.pb2Unknown')}
          />}

          {pb2Supported && hasOpenGatePerm && !lumIsStaged && <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 14 }}
            title={t('fw.lumReplaceWarn')}
          />}

          {pb2Supported && permanentLuminol && !lumIsStaged && !lumFreshResult && !busy && !lumModal && <Alert
            type="success"
            showIcon
            style={{ marginBottom: 14 }}
            title={t('fw.lumInstalledBannerTitle')}
            description={t('fw.lumInstalledBannerDesc')}
          />}

          {showLumCompletion && <LuminolCompletion action={lumFreshResult.action} />}

          {lumIsStaged && <Alert
            id="fwLuminolStagedAlert"
            type="warning"
            showIcon
            style={{ marginBottom: 14 }}
            title={t('fw.lumCommitTitle')}
            description={<>
              {lumStagedAction === 'uninstall' && <LuminolUninstallNotice />}
              <div><strong>{t('og.flashCommitPath')}</strong></div>
              {lumStagedAction !== 'uninstall' && <div style={{ marginTop: 4 }}>{t('fw.lumCommitDesc')}</div>}
            </>}
          />}

          {lumWorking && <Progress percent={lumPercent} status="active" style={{ marginBottom: 14 }} />}

          <Flex align="center" justify="space-between" wrap gap={12}>
            <Space wrap>
              {lumIsStaged ? <>
                <Button
                  id="btnVerifyLuminolPb2"
                  type="primary"
                  icon={<CheckCircleOutlined />}
                  loading={busy?.tool === 'luminol-flash'}
                  disabled={actionDisabled}
                  onClick={runLuminolVerify}
                >
                  {t('og.flashVerifyBtn')}
                </Button>
                <Button
                  id="btnCancelLuminolPb2"
                  icon={<UndoOutlined />}
                  disabled={actionDisabled}
                  onClick={runLuminolCancel}
                >
                  {t('og.flashCancelBtn')}
                </Button>
              </> : <>
                {(!permanentLuminol || pb2State === 'upgrade_luminol') && <Button
                  id="btnInstallLuminolPb2"
                  icon={<ThunderboltOutlined />}
                  loading={busy?.tool === 'luminol-flash'}
                  disabled={actionDisabled || !pb2Supported}
                  onClick={() => { setLumAck(false); setLumModal('install'); }}
                >
                  {pb2State === 'upgrade_luminol' ? t('fw.lumReinstallBtn') : t('fw.lumInstallBtn')}
                </Button>}
                {(permanentLuminol || pb2State === 'upgrade_luminol') && <Button
                  id="btnUninstallLuminolPb2"
                  danger
                  icon={<UndoOutlined />}
                  loading={busy?.tool === 'luminol-flash'}
                  disabled={actionDisabled || !pb2Supported}
                  onClick={() => { setLumAck(false); setLumModal('uninstall'); }}
                >
                  {t('fw.lumUninstallBtn')}
                </Button>}
              </>}
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>{t('fw.lumSlotNote')}</Text>
          </Flex>
        </div>
      </>}

      {lumError && <Alert type="error" showIcon title={t('fw.opFailed')} description={lumError} style={{ marginTop: 14 }} />}
      {lumWorking && <Paragraph type="secondary" style={{ margin: '12px 0 0' }}>{t('fw.keepUsb')}</Paragraph>}

      <Modal
        open={!!lumModal}
        title={lumModal === 'uninstall' ? t('fw.lumModalUninstallTitle') : t('fw.lumModalInstallTitle')}
        okText={lumModal === 'uninstall' ? t('og.flashModalConfirmUninstall') : t('og.flashModalConfirmInstall')}
        cancelText={t('og.flashModalCancel')}
        okButtonProps={{ danger: lumModal === 'uninstall', disabled: !lumAck || actionDisabled }}
        onCancel={() => { setLumModal(null); setLumAck(false); }}
        onOk={() => runLuminolStage(lumModal)}
      >
        {lumModal === 'uninstall' && <LuminolUninstallNotice />}
        <ul className="fw-notes" style={{ marginBottom: 14 }}>
          <li>{t('fw.lumRisk1')}</li>
          <li>{t('fw.lumRisk2')}</li>
          <li>{t('fw.lumRisk3')}</li>
        </ul>
        <Checkbox checked={lumAck} onChange={e => setLumAck(e.target.checked)}>
          {lumModal === 'uninstall' ? t('fw.lumAckUninstall') : t('fw.lumAckInstall')}
        </Checkbox>
      </Modal>
    </Card>
      </Flex>
    </details>
  </Flex>;
}

function MobileFirmwareUpdate({
  deviceState,
  busy,
  checking,
  progress,
  initialVerifyResult = null,
  pendingCommit: controlledPendingCommit = undefined,
  onPendingCommitChange = null,
  onOpenConnect,
  onRefreshDevice,
  onPickFirmware,
  onVerifyFirmware,
  onCopyFirmwareToSd,
  onCopySd = null,
  onSetUpdateBypass,
  onSetLuminolRam,
  onStageFlash,
  onVerifyFlash,
  onCancelFlash,
  backHandlerRef = null,
  hideLuminol = false,
}) {
  const { lang, t } = useI18n();
  const [luminolWizardStep, setLuminolWizardStep] = useState(null);
  const [helpTopic, setHelpTopic] = useState(null); // null | 'warn' | 'checker' | 'bypass' | 'luminol'
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [strictMode, setStrictMode] = useState(false);
  const [requireGate, setRequireGate] = useState(false);
  const [allowRestricted, setAllowRestricted] = useState(false);
  const [selectedFile, setSelectedFile] = useState(initialVerifyResult?.file || null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [verifyResult, setVerifyResult] = useState(initialVerifyResult);
  const [copyingSd, setCopyingSd] = useState(false);
  const [copySdResult, setCopySdResult] = useState(null);
  const [copySdError, setCopySdError] = useState('');
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [bypassError, setBypassError] = useState('');
  const [lumConfirmAction, setLumConfirmAction] = useState(null); // null | 'install' | 'uninstall'
  const [lumAck, setLumAck] = useState(false);
  const [localPendingCommit, setLocalPendingCommit] = useState(null);
  const [lumRamFreshResult, setLumRamFreshResult] = useState(null);
  const [lumError, setLumError] = useState('');

  const isControlledCommit = typeof onPendingCommitChange === 'function';
  const pendingCommit = isControlledCommit ? (controlledPendingCommit || null) : localPendingCommit;
  const setPendingCommit = next => {
    if (isControlledCommit) onPendingCommitChange(next);
    else setLocalPendingCommit(next);
  };

  const bypass = deviceState?.updateBypass;
  const unlock = deviceState?.unlock;
  const connected = !!deviceState?.connected && !deviceState?.error;
  const deviceSessionKey = deviceState?.deviceSessionKey || (deviceState?.mock ? 'mock' : null);
  const [lumFreshResult, setLumFreshResult] = useLuminolCompletion(connected, deviceSessionKey, !!busy);
  const supported = !!bypass?.supported;
  const safetyGates = formatGates(bypass, t, 'safety');
  const hasSafetyBlocking = safetyGates.length > 0;
  const readyToFlash = !!bypass?.readyToFlash && !hasSafetyBlocking;
  const canRestore = !!bypass?.canRestore;
  const working = busy && (progress?.phase === 'update-bypass' || progress?.phase === 'update-restore');
  const lumWorking = busy && ['flash-stage', 'flash-verify', 'flash-cancel', 'luminol-ram-enable', 'luminol-ram-disable'].includes(progress?.phase);
  const totalSteps = progress?.total || (progress?.phase === 'update-restore' ? 3 : 6);
  const percent = working ? Math.min(100, Math.round(((progress?.done || 0) / totalSteps) * 100)) : 0;
  const lumPct = lumWorking && progress?.total > 0
    ? Math.min(100, Math.round(((progress?.done || 0) / progress.total) * 100))
    : 0;
  const copyPct = copyingSd && progress?.phase === 'copy-firmware' && progress.total > 0
    ? Math.min(100, Math.round((progress.done / progress.total) * 100))
    : 0;

  const pb2State = unlock?.pb2State || 'stock';
  const pb2Supported = unlock?.pb2Supported !== false && pb2State !== 'unknown';
  const luminolSupported = !!(unlock?.luminolSupported ?? unlock?.supported);
  const permanentLuminol = !!unlock?.permanentLuminol || pb2State === 'installed_luminol';
  const ramLuminolState = unlock?.ramLuminolState || (unlock?.ramLuminol ? 'staged' : 'stock');
  const hasOpenGatePerm = pb2State === 'installed_standard' || pb2State === 'installed_cinema' || pb2State === 'upgrade';
  const lumIsStaged = (!!pendingCommit && (!pendingCommit.profile || pendingCommit.profile === 'luminol'))
    || !!unlock?.flashStaged;
  const lumStagedAction = pendingCommit?.action || (permanentLuminol ? 'uninstall' : 'install');
  const showLumCompletion = lumFreshResult && !lumIsStaged && !lumConfirmAction;
  const showLumRamGuide = !lumFreshResult && !lumIsStaged && !busy && !lumConfirmAction;

  useEffect(() => {
    if (connected) return;
    setLumConfirmAction(null);
    setLumAck(false);
    setLumRamFreshResult(null);
    if (!isControlledCommit) setLocalPendingCommit(null);
  }, [connected, isControlledCommit]);

  async function runVerify(
    fileMeta,
    strict = strictMode,
    needGate = requireGate,
    allowRestr = allowRestricted,
  ) {
    const uri = fileMeta?.uri || fileMeta?.path;
    if (!onVerifyFirmware || !uri || verifying) return;
    setVerifying(true);
    setVerifyError('');
    setCopySdResult(null);
    setCopySdError('');
    setSelectedFile(fileMeta);
    try {
      const res = await onVerifyFirmware({
        uri,
        name: fileMeta.name || '',
        strict,
        requireGate: needGate,
        allowRestricted: allowRestr,
        lang,
      });
      if (!res?.ok) {
        setVerifyResult(null);
        setVerifyError(res?.error || t('fw.verifyFailed'));
      } else {
        setVerifyResult(res);
      }
    } catch (err) {
      setVerifyResult(null);
      setVerifyError(err.message || String(err));
    } finally {
      setVerifying(false);
    }
  }

  async function handlePickFirmware() {
    if (verifying) return;
    if (!onPickFirmware) {
      setVerifyError(t('mobile.fw.needAndroid'));
      return;
    }
    setVerifyError('');
    try {
      const picked = await onPickFirmware();
      if (!picked || picked.canceled) return;
      if (!picked.ok || !picked.uri) {
        setVerifyError(picked.error || t('fw.verifyFailed'));
        return;
      }
      await runVerify(picked, strictMode, requireGate, allowRestricted);
    } catch (err) {
      setVerifyError(err.message || String(err));
    }
  }

  async function handleToggleStrict(event) {
    const next = event.target.checked;
    setStrictMode(next);
    if ((selectedFile?.uri || selectedFile?.path) && !verifying) {
      await runVerify(selectedFile, next, requireGate, allowRestricted);
    }
  }

  async function handleToggleRequireGate(event) {
    const next = event.target.checked;
    setRequireGate(next);
    if ((selectedFile?.uri || selectedFile?.path) && !verifying) {
      await runVerify(selectedFile, strictMode, next, allowRestricted);
    }
  }

  async function handleToggleAllowRestricted(event) {
    const next = event.target.checked;
    setAllowRestricted(next);
    if ((selectedFile?.uri || selectedFile?.path) && !verifying) {
      await runVerify(selectedFile, strictMode, requireGate, next);
    }
  }

  async function handleMobileCopyToSd() {
    if (!onCopyFirmwareToSd || !verifyResult?.safe || copyingSd || verifying) return;
    const sourceUri = selectedFile?.uri || verifyResult.file?.path;
    const expectedSha256 = verifyResult.file?.sha256;
    if (!sourceUri || !expectedSha256) return;
    setCopyingSd(true);
    setCopySdError('');
    try {
      const res = await onCopyFirmwareToSd({
        sourceUri,
        suggestedName: verifyResult.file?.name || selectedFile?.name || 'S5___V30.bin',
        expectedSha256,
      });
      if (!res || res.canceled) return;
      if (res.ok) setCopySdResult(res);
      else setCopySdError(res.error || t('fw.copySdFailed'));
    } catch (err) {
      setCopySdError(err.message || String(err));
    } finally {
      setCopyingSd(false);
    }
  }

  async function runUnlock(enable) {
    if (!onSetUpdateBypass || busy) return;
    setConfirmRestore(false);
    setBypassError('');
    try {
      const res = await onSetUpdateBypass(enable);
      if (!res?.ok) setBypassError(res?.error || t('fw.opFailed'));
    } catch (err) {
      setBypassError(err.message || String(err));
    }
  }

  async function runLuminolRam(enable) {
    if (!onSetLuminolRam || busy) return;
    setLumError('');
    setLumRamFreshResult(null);
    try {
      const res = await onSetLuminolRam(enable);
      if (res?.ok) {
        setLumRamFreshResult({ enable });
      } else {
        setLumError(res?.error || t('fw.opFailed'));
      }
    } catch (err) {
      setLumError(err.message || String(err));
    }
  }

  async function runLuminolStage(action) {
    if (!onStageFlash || busy) return;
    setLumConfirmAction(null);
    setLumAck(false);
    setLumError('');
    setLumFreshResult(null);
    try {
      const res = await onStageFlash({ action, cinema: false, profile: 'luminol' });
      if (res?.ok && res?.staged) {
        setPendingCommit({ action, cinema: false, profile: 'luminol', sessionKey: deviceSessionKey });
      } else {
        setLumError(res?.error || t('fw.opFailed'));
      }
    } catch (err) {
      setLumError(err.message || String(err));
    }
  }

  async function runLuminolVerify() {
    if (!onVerifyFlash || busy) return;
    const action = lumStagedAction;
    setLumError('');
    try {
      const res = await onVerifyFlash({ action, cinema: false, profile: 'luminol' });
      if (res?.ok === true && res?.verified === true) {
        setPendingCommit(null);
        setLumFreshResult({ action });
      } else {
        setLumError(res?.error || t('fw.opFailed'));
      }
    } catch (err) {
      setLumError(err.message || String(err));
    }
  }

  async function runLuminolCancel() {
    if (!onCancelFlash || busy) return;
    setLumError('');
    try {
      const res = await onCancelFlash();
      if (res?.ok) {
        setPendingCommit(null);
      } else {
        setLumError(res?.error || t('fw.opFailed'));
      }
    } catch (err) {
      setLumError(err.message || String(err));
    }
  }

  const lumRamBadgeClass = !connected
    ? 'm-pill'
    : !luminolSupported
      ? 'm-pill is-err'
      : ramLuminolState === 'active'
        ? 'm-pill is-ok'
        : ramLuminolState === 'staged'
          ? 'm-pill is-info'
          : ramLuminolState === 'partial'
            ? 'm-pill is-warn'
            : 'm-pill';
  const lumRamBadgeText = !connected
    ? t('status.disconnected')
    : !luminolSupported
      ? t('fw.unsupported')
      : ramLuminolState === 'active'
        ? t('fw.lumRamStateActive')
        : ramLuminolState === 'staged'
          ? t('fw.lumRamStateStaged')
          : ramLuminolState === 'partial'
            ? t('fw.lumRamStatePartial')
            : t('fw.lumRamStateStock');

  const lumBadgeClass = !connected
    ? 'm-pill'
    : !luminolSupported || !pb2Supported
      ? 'm-pill is-err'
      : lumIsStaged
        ? 'm-pill is-info'
        : permanentLuminol
          ? 'm-pill is-ok'
          : hasOpenGatePerm
            ? 'm-pill is-warn'
            : 'm-pill';
  const lumBadgeText = !connected
    ? t('status.disconnected')
    : !luminolSupported
      ? t('fw.unsupported')
      : lumIsStaged
        ? t('fw.lumStateStaged')
        : permanentLuminol
          ? t('fw.lumStateInstalled')
          : !pb2Supported
            ? t('fw.lumStateUnknown')
            : hasOpenGatePerm
              ? t('fw.lumStateOtherPb2')
              : t('fw.lumStateStock');

  const verifyDesc = verifyResult?.summary;
  const switches = verifyDesc?.switches;

  const verifyBadgeClass = verifying
    ? 'm-pill is-info'
    : verifyResult
      ? (verifyResult.safe
        ? (verifyResult.warnings.length > 0 ? 'm-pill is-warn' : 'm-pill is-ok')
        : 'm-pill is-err')
      : 'm-pill';
  const verifyBadgeText = verifying
    ? t('fw.verifyingTag')
    : verifyResult
      ? (verifyResult.safe ? t('mobile.fw.safeTitle') : t('mobile.fw.unsafeTitle'))
      : t('fw.offlineReady');

  const bypassBadgeClass = !connected
    ? 'm-pill'
    : !supported || hasSafetyBlocking
      ? 'm-pill is-err'
      : readyToFlash
        ? 'm-pill is-ok'
        : 'm-pill is-warn';
  const bypassBadgeText = !connected
    ? t('status.disconnected')
    : !supported
      ? t('fw.unsupported')
      : hasSafetyBlocking
        ? t('fw.menuBtnGray')
        : readyToFlash
          ? t('mobile.home.firmwareBadge')
          : t('fw.stateLocked');

  return <section className="stack" aria-label={t('mobile.home.firmwareTitle')}>
    {/* Primary Entry: One-Click Luminol 7-Step Installer */}
    <div id="fwLuminolOneClickCard" className="white-card">
      <div className="card-head">
        <strong>{t('lumWiz.cardTitle')}</strong>
        <span className="m-pill is-info">v{BUNDLED_LUMINOL_RELEASE.version}</span>
      </div>
      <p className="m-subcopy">{t('lumWiz.cardDesc')}</p>
      <div className="btn-row" style={{ marginTop: 12 }}>
        <button
          id="btnStartLuminolWizard"
          type="button"
          className="primary-btn"
          onClick={() => setLuminolWizardStep(1)}
        >
          <ThunderboltOutlined />{t('lumWiz.startBtn')}
        </button>
        <button
          id="btnOpenLuminolManual"
          type="button"
          className="ghost-btn"
          onClick={() => setLuminolWizardStep(7)}
        >
          <BookOutlined />{t('lumWiz.s1.openManual')}
        </button>
      </div>
    </div>

    {luminolWizardStep !== null && <LuminolInstallWizard
      device={deviceState}
      checking={checking}
      busy={busy}
      initialStep={luminolWizardStep}
      backHandlerRef={backHandlerRef}
      onClose={() => setLuminolWizardStep(null)}
      onOpenConnect={() => { setLuminolWizardStep(null); onOpenConnect?.(); }}
      onRefresh={onRefreshDevice}
      onPickFirmware={onPickFirmware}
      onVerifyFirmware={onVerifyFirmware}
      onCopyFirmwareToSd={onCopyFirmwareToSd}
      onCopySd={onCopySd}
      onSetUpdateBypass={onSetUpdateBypass}
    />}

    {/* Secondary Collapsible Section: Manual Custom .bin Safe Update Verifier */}
    <details className="fw-procedure">
      <summary>{t('lumWiz.advancedSummary')}</summary>
      <div className="stack" style={{ marginTop: 10 }}>
    {/* Single-line safety banner with tap-to-open detail icon */}
    <button
      id="fwWarningAlert"
      type="button"
      className="m-tip-bar is-warn"
      onClick={() => setHelpTopic('warn')}
    >
      <WarningOutlined />
      <span>{t('mobile.fw.tipShort')}</span>
      <InfoCircleOutlined className="m-tip-bar__info" />
    </button>

    {/* Step 1: Check Firmware Safety (Offline) */}
    <div id="fwSafeCheckCard" className="white-card">
      <div className="card-head">
        <div className="card-head__left">
          <strong>{t('mobile.fw.step1Head')}</strong>
          <button
            type="button"
            className="m-help-btn"
            aria-label={t('fw.checkerTitle')}
            onClick={() => setHelpTopic('checker')}
          >
            <QuestionCircleOutlined />
          </button>
        </div>
        {(selectedFile || verifying) && <span className={verifyBadgeClass}>{verifyBadgeText}</span>}
      </div>

      <p className="m-subcopy">
        {selectedFile
          ? `${selectedFile.name}${Number.isFinite(selectedFile.size) ? ` · ${(selectedFile.size / 1048576).toFixed(1)} MB` : ''}`
          : t('mobile.fw.step1Desc')}
      </p>

      <div className="btn-row" style={{ marginTop: 12 }}>
        <button
          id="btnPickFirmware"
          type="button"
          className={selectedFile ? 'ghost-btn' : 'primary-btn'}
          disabled={verifying}
          onClick={handlePickFirmware}
        >
          <FolderOpenOutlined />
          {verifying ? t('fw.verifyingTag') : selectedFile ? t('fw.pickAnother') : t('fw.pickFile')}
        </button>
        {(selectedFile?.uri || selectedFile?.path) && <button
          id="btnReverifyFirmware"
          type="button"
          className="ghost-btn"
          disabled={verifying}
          onClick={() => runVerify(selectedFile, strictMode, requireGate)}
        >
          <ReloadOutlined spin={verifying} />
          {t('fw.reverify')}
        </button>}
      </div>

      {verifying && <div className="notice-bar is-ok" role="status" style={{ marginTop: 12 }}>
        <ReloadOutlined spin />
        <span>{t('fw.verifyingDesc')}</span>
      </div>}

      {verifyError && <div className="notice-bar is-error" role="alert" style={{ marginTop: 12 }}>
        <WarningOutlined />
        <span>{verifyError}</span>
      </div>}

      {verifyResult && !verifying && <div id="fwVerifyResult" style={{ marginTop: 12 }}>
        <div
          role="status"
          className={'notice-bar ' + (verifyResult.safe
            ? (verifyResult.warnings.length > 0 ? 'is-warn' : 'is-ok')
            : 'is-error')}
        >
          {verifyResult.safe ? <CheckCircleFilled /> : <WarningOutlined />}
          <div className="notice-copy">
            <strong>
              {verifyResult.safe
                ? t(verifyDesc.isStockV29 ? 'mobile.fw.safeStockTitle' : 'mobile.fw.safeTitle')
                : t('mobile.fw.unsafeTitle')}
            </strong>
            <span>
              {verifyResult.safe
                ? t(verifyDesc.isStockV29 ? 'mobile.fw.safeStockDesc' : 'mobile.fw.safeDesc')
                : t('mobile.fw.unsafeDesc', {
                    count: verifyDesc.failCount + (verifyResult.strict ? verifyDesc.warnCount : 0),
                  })}
            </span>
          </div>
        </div>

        <div className="kv-list" style={{ marginTop: 10 }}>
          <div>
            <span>{t('mobile.fw.modelLabel')}</span>
            <strong>{`${verifyDesc.model === 'MC801' ? 'DC-S5' : (verifyDesc.model || '—')} · ${verifyDesc.versionText || '—'}`}</strong>
          </div>
          <div>
            <span>{t('mobile.fw.statusLabel')}</span>
            <strong>
              {verifyResult.safe
                ? t('mobile.fw.passShort', { sec: (verifyResult.elapsedMs / 1000).toFixed(1) })
                : t('mobile.fw.failShort', { count: verifyDesc.failCount + (verifyResult.strict ? verifyDesc.warnCount : 0) })}
            </strong>
          </div>
        </div>

        {verifyResult.safe && onCopyFirmwareToSd && <>
          <button
            id="btnCopyFirmwareToSd"
            type="button"
            className="primary-btn"
            style={{ marginTop: 12 }}
            disabled={verifying || copyingSd}
            onClick={handleMobileCopyToSd}
          >
            <SaveOutlined />{copyingSd ? t('fw.copySdBusy') : t('fw.copySdBtn')}
          </button>

          {copyingSd && <div className="progress-card" role="status" style={{ marginTop: 10 }}>
            <div className="progress-card__head">
              <span>{t('fw.copySdBusy')}</span>
              <span>{copyPct}%</span>
            </div>
            <div className="progress-track"><div style={{ width: `${copyPct}%` }} /></div>
          </div>}

          {copySdError && <div className="notice-bar is-error" role="alert" style={{ marginTop: 10 }}>
            <WarningOutlined />
            <span>{copySdError}</span>
          </div>}

          {copySdResult?.ok && <div id="fwCopySdDone" className="notice-bar is-ok" role="status" style={{ marginTop: 10 }}>
            <CheckCircleFilled />
            <div className="notice-copy">
              <strong>{t('fw.copySdDoneTitle')}</strong>
              <span>{t('fw.copySdDoneDesc', { file: copySdResult.fileName || verifyResult.file.name })}</span>
            </div>
          </div>}
        </>}
      </div>}
    </div>

    {/* Step 2: One-Click Camera Unlock */}
    <div id="fwBypassCard" className="white-card">
      <div className="card-head">
        <div className="card-head__left">
          <strong>{t('mobile.fw.step2Head')}</strong>
          <button
            type="button"
            className="m-help-btn"
            aria-label={t('fw.stepsTitle')}
            onClick={() => setHelpTopic('bypass')}
          >
            <QuestionCircleOutlined />
          </button>
        </div>
        <span id="fwBypassState" className={bypassBadgeClass}>{bypassBadgeText}</span>
      </div>

      {!connected && <>
        <p className="m-subcopy">{t('mobile.fw.needConnect')}</p>
        <button
          id="fwConnectBtn"
          type="button"
          className="primary-btn"
          style={{ marginTop: 12 }}
          disabled={busy}
          onClick={() => onOpenConnect?.()}
        >
          <UsbOutlined />{t('og.connectFirst')}
        </button>
      </>}

      {connected && !supported && <div className="notice-bar is-error" role="alert">
        <WarningOutlined />
        <span>{t('og.only29')}</span>
      </div>}

      {connected && supported && <>
        {hasSafetyBlocking && <div id="fwSafetyGateAlert" className="notice-bar is-warn" role="alert" style={{ marginBottom: 12 }}>
          <WarningOutlined />
          <span>{t('mobile.fw.wirelessBlock')}</span>
        </div>}

        {readyToFlash ? (
          <div className="notice-bar is-ok" role="status">
            <CheckCircleFilled />
            <div className="notice-copy">
              <strong>{t('mobile.fw.readyTitle')}</strong>
              <span>{t('mobile.fw.readyDesc')}</span>
            </div>
          </div>
        ) : (
          <p className="m-subcopy">{t('mobile.fw.lockedDesc')}</p>
        )}

        {working && <div className="progress-card" role="status" style={{ marginTop: 12 }}>
          <div className="progress-card__head">
            <span>{progress?.phase === 'update-restore' ? t('fw.restoringLabel') : t('fw.unlockingLabel')}</span>
            <span>{percent}%</span>
          </div>
          <div className="progress-track"><div style={{ width: `${percent}%` }} /></div>
        </div>}

        <div className="stack" style={{ marginTop: 12, gap: 10 }}>
          {!readyToFlash && <button
            id="btnUnlockFirmwareUpdate"
            type="button"
            className="primary-btn"
            disabled={busy || hasSafetyBlocking}
            onClick={() => runUnlock(true)}
          >
            <UnlockOutlined />{working ? t('fw.unlockingLabel') : t('mobile.fw.unlockBtn')}
          </button>}

          {(hasSafetyBlocking || canRestore) && <div className="btn-row">
            <button
              id="btnCheckFirmwareUpdate"
              type="button"
              className="ghost-btn"
              disabled={busy || checking}
              onClick={() => onRefreshDevice?.()}
            >
              <ReloadOutlined spin={checking} />{t('mobile.fw.refreshBtn')}
            </button>
            {canRestore && !confirmRestore && <button
              id="btnRestoreFirmwareUpdate"
              type="button"
              className="ghost-btn"
              disabled={busy}
              onClick={() => setConfirmRestore(true)}
            >
              <UndoOutlined />{t('mobile.fw.restoreBtn')}
            </button>}
          </div>}

          {canRestore && confirmRestore && <div className="confirm-bar">
            <span>{t('mobile.fw.restoreAsk')}</span>
            <div>
              <button
                id="btnConfirmRestoreFirmware"
                type="button"
                className="primary-btn is-compact"
                disabled={busy}
                onClick={() => runUnlock(false)}
              >{t('mobile.audio.confirm')}</button>
              <button
                type="button"
                className="ghost-btn is-compact"
                disabled={busy}
                onClick={() => setConfirmRestore(false)}
              >{t('lut.cancel')}</button>
            </div>
          </div>}
        </div>
      </>}

      {bypassError && <div className="notice-bar is-error" role="alert" style={{ marginTop: 12 }}>
        <WarningOutlined />
        <span>{bypassError}</span>
      </div>}
    </div>

    {/* Step 3: Flash-Free SD Extension bootstrapper (moved to the standalone 一键SD扩展 wizard) */}
    {!hideLuminol && <>
    <div id="fwLuminolCard" className="white-card">
      <div className="card-head">
        <div className="card-head__left">
          <strong>{t('fw.lumTitleShort')}</strong>
          <button
            type="button"
            className="m-help-btn"
            aria-label={t('fw.lumTitle')}
            onClick={() => setHelpTopic('luminol')}
          >
            <QuestionCircleOutlined />
          </button>
        </div>
        <span id="fwLuminolState" className={lumBadgeClass}>{lumBadgeText}</span>
      </div>

      <p className="m-subcopy">{t('fw.lumDesc')}</p>

      {!connected && showLumCompletion && <LuminolCompletion action={lumFreshResult.action} mobile />}
      {!connected && !showLumCompletion && <button
        type="button"
        className="ghost-btn"
        style={{ marginTop: 12 }}
        disabled={busy}
        onClick={() => onOpenConnect?.()}
      >
        <UsbOutlined />{t('og.connectFirst')}
      </button>}

      {connected && !luminolSupported && <div className="notice-bar is-error" role="alert" style={{ marginTop: 12 }}>
        <WarningOutlined />
        <span>{t('og.only29')}</span>
      </div>}

      {connected && luminolSupported && <>
        {/* Mode 1: Pure RAM Temporary Loader (Recommended · 0-byte Flash write) */}
        <div id="fwLuminolRamSection" style={{ marginTop: 12 }}>
          <div className="card-head" style={{ marginBottom: 6 }}>
            <strong style={{ fontSize: 13 }}>{t('fw.lumRamTitle')}</strong>
            <span className={lumRamBadgeClass}>{lumRamBadgeText}</span>
          </div>
          <p className="m-subcopy">{t('fw.lumRamDesc')}</p>

          {showLumRamGuide && ramLuminolState === 'active' && <div className="notice-bar is-ok" role="status" style={{ marginTop: 10 }}>
            <CheckCircleFilled />
            <div className="notice-copy">
              <strong>{t('fw.lumRamActiveTitle')}</strong>
              <span>{t('fw.lumRamActiveDesc')}</span>
            </div>
          </div>}

          {showLumRamGuide && (lumRamFreshResult || ramLuminolState === 'staged') && ramLuminolState !== 'active' && <div id="fwLuminolRamDoneAlert" className="notice-bar is-ok" role="status" style={{ marginTop: 10 }}>
            <CheckCircleFilled />
            <div className="notice-copy">
              <strong>{lumRamFreshResult && !lumRamFreshResult.enable ? t('fw.lumRamDoneDisableTitle') : t('fw.lumRamDoneEnableTitle')}</strong>
              <span>{lumRamFreshResult && !lumRamFreshResult.enable ? t('fw.lumRamDoneDisableDesc') : t('fw.lumRamDoneEnableDesc')}</span>
            </div>
          </div>}

          <div className="stack" style={{ marginTop: 10, gap: 8 }}>
            <button
              id="btnEnableLuminolRam"
              type="button"
              className="primary-btn"
              disabled={busy || ramLuminolState === 'active'}
              onClick={() => runLuminolRam(true)}
            >
              <ThunderboltOutlined />{ramLuminolState === 'staged' ? t('fw.lumRamReapplyBtn') : t('fw.lumRamEnableBtn')}
            </button>
            {(ramLuminolState === 'staged' || ramLuminolState === 'partial') && <button
              id="btnDisableLuminolRam"
              type="button"
              className="ghost-btn"
              disabled={busy}
              onClick={() => runLuminolRam(false)}
            >
              <UndoOutlined />{t('fw.lumRamDisableBtn')}
            </button>}
          </div>
        </div>

        {/* Mode 2: postboot2 v3 Flash Persistence (Online Manual 0x068A35A6 Entry) */}
        <div id="fwLuminolFlashSection" style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--ui-line)' }}>
          <div className="card-head" style={{ marginBottom: 6 }}>
            <strong style={{ fontSize: 13 }}>{t('fw.lumFlashTitle')}</strong>
            <span className={lumBadgeClass}>{lumBadgeText}</span>
          </div>
          <p className="m-subcopy">{t('fw.lumFlashDesc')}</p>

          {!pb2Supported && <div className="notice-bar is-error" role="alert" style={{ marginTop: 10 }}>
            <WarningOutlined />
            <span>{unlock?.pb2Error || t('og.pb2Unknown')}</span>
          </div>}

          {pb2Supported && hasOpenGatePerm && !lumIsStaged && <div className="notice-bar is-warn" role="status" style={{ marginTop: 10 }}>
            <WarningOutlined />
            <span>{t('fw.lumReplaceWarn')}</span>
          </div>}

          {pb2Supported && permanentLuminol && !lumIsStaged && !lumFreshResult && !busy && !lumConfirmAction && <div className="notice-bar is-ok" role="status" style={{ marginTop: 10 }}>
            <CheckCircleFilled />
            <div className="notice-copy">
              <strong>{t('fw.lumInstalledBannerTitle')}</strong>
              <span>{t('fw.lumInstalledBannerDesc')}</span>
            </div>
          </div>}

          {showLumCompletion && <LuminolCompletion action={lumFreshResult.action} mobile />}

          {lumIsStaged && <div id="fwLuminolStagedAlert" className="notice-bar is-warn" role="status" style={{ marginTop: 10 }}>
            <WarningOutlined />
            <div className="notice-copy">
              <strong>{t('fw.lumCommitTitle')}</strong>
              {lumStagedAction === 'uninstall' && <LuminolUninstallNotice />}
              <span>{t('og.flashCommitPath')}</span>
              {lumStagedAction !== 'uninstall' && <span>{t('fw.lumCommitDesc')}</span>}
            </div>
          </div>}

          {lumWorking && <div className="progress-card" role="status" style={{ marginTop: 10 }}>
            <div className="progress-card__head">
              <span>
                {progress?.phase === 'flash-verify'
                  ? t('fw.lumVerifyingLabel')
                  : progress?.phase === 'luminol-ram-enable'
                    ? t('fw.lumRamEnablingLabel')
                    : progress?.phase === 'luminol-ram-disable'
                      ? t('fw.lumRamRestoringLabel')
                      : t('fw.lumStagingLabel')}
              </span>
              <span>{lumPct}%</span>
            </div>
            <div className="progress-track"><div style={{ width: `${lumPct}%` }} /></div>
          </div>}

          <div className="stack" style={{ marginTop: 10, gap: 10 }}>
            {lumIsStaged ? <>
              <button
                id="btnVerifyLuminolPb2"
                type="button"
                className="primary-btn"
                disabled={busy}
                onClick={runLuminolVerify}
              >
                <CheckCircleOutlined />{t('og.flashVerifyBtn')}
              </button>
              <button
                id="btnCancelLuminolPb2"
                type="button"
                className="ghost-btn"
                disabled={busy}
                onClick={runLuminolCancel}
              >
                <UndoOutlined />{t('og.flashCancelBtn')}
              </button>
            </> : lumConfirmAction ? <div className="confirm-bar" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
              <strong>{lumConfirmAction === 'uninstall' ? t('fw.lumModalUninstallTitle') : t('fw.lumModalInstallTitle')}</strong>
              {lumConfirmAction === 'uninstall' && <LuminolUninstallNotice />}
              <label className="m-check-row" style={{ margin: 0 }}>
                <input type="checkbox" checked={lumAck} onChange={e => setLumAck(e.target.checked)} />
                <span>{lumConfirmAction === 'uninstall' ? t('fw.lumAckUninstall') : t('fw.lumAckInstall')}</span>
              </label>
              <div className="btn-row">
                <button
                  id="btnConfirmLuminolPb2"
                  type="button"
                  className="primary-btn is-compact"
                  disabled={busy || !lumAck}
                  onClick={() => runLuminolStage(lumConfirmAction)}
                >
                  {lumConfirmAction === 'uninstall' ? t('og.flashModalConfirmUninstall') : t('og.flashModalConfirmInstall')}
                </button>
                <button
                  type="button"
                  className="ghost-btn is-compact"
                  disabled={busy}
                  onClick={() => { setLumConfirmAction(null); setLumAck(false); }}
                >
                  {t('og.flashModalCancel')}
                </button>
              </div>
            </div> : <>
              {(!permanentLuminol || pb2State === 'upgrade_luminol') && <button
                id="btnInstallLuminolPb2"
                type="button"
                className="ghost-btn"
                disabled={busy || !pb2Supported}
                onClick={() => { setLumAck(false); setLumConfirmAction('install'); }}
              >
                <ThunderboltOutlined />{pb2State === 'upgrade_luminol' ? t('fw.lumReinstallBtn') : t('fw.lumInstallBtn')}
              </button>}
              {(permanentLuminol || pb2State === 'upgrade_luminol') && <button
                id="btnUninstallLuminolPb2"
                type="button"
                className="ghost-btn"
                disabled={busy || !pb2Supported}
                onClick={() => { setLumAck(false); setLumConfirmAction('uninstall'); }}
              >
                <UndoOutlined />{t('fw.lumUninstallBtn')}
              </button>}
            </>}
          </div>
        </div>
      </>}

      {lumError && <div className="notice-bar is-error" role="alert" style={{ marginTop: 12 }}>
        <WarningOutlined />
        <span>{lumError}</span>
      </div>}
    </div>
    </>}

    {/* Quiet collapsible advanced options & technical report (for power users) */}
    <div className="quiet-footer">
      <button
        type="button"
        className="text-link"
        aria-expanded={showAdvanced}
        onClick={() => setShowAdvanced(v => !v)}
      >
        {showAdvanced ? t('mobile.fw.advOpen') : t('mobile.fw.advClosed')}
      </button>

      {showAdvanced && <div className="white-card adv-box">
        <div className="m-check-group" style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}>
          <label className="m-check-row">
            <input id="chkStrictVerify" type="checkbox" checked={strictMode} disabled={verifying} onChange={handleToggleStrict} />
            <span>{t('fw.strictMode')}</span>
          </label>
          <label className="m-check-row">
            <input id="chkRequireGate" type="checkbox" checked={requireGate} disabled={verifying} onChange={handleToggleRequireGate} />
            <span>{t('fw.requireGate')}</span>
          </label>
          <label className="m-check-row">
            <input id="chkAllowRestricted" type="checkbox" checked={allowRestricted} disabled={verifying} onChange={handleToggleAllowRestricted} />
            <span>{t('fw.allowRestricted')}</span>
          </label>
        </div>

        {verifyResult && !verifying && <>
          <div className="kv-list" style={{ marginTop: 12 }}>
            <div><span>{t('fw.metaCrc')}</span><strong className="m-mono">{verifyDesc.crc32 || '—'}</strong></div>
            <div><span>{t('fw.metaComponents')}</span><strong>{`${verifyDesc.stockCount}/${verifyDesc.totalComponents}`}</strong></div>
            <div><span>{t('fw.metaProtected')}</span><strong>{`${verifyDesc.protectedRegionsOk}/${verifyDesc.protectedRegionsTotal}`}</strong></div>
            {switches?.ecdsa && <div className="kv-stack">
              <span>{t('fw.metaSwitches')}</span>
              <div className="m-chip-row">
                <span className={'m-pill is-' + (switches.ecdsa.state === 'unlocked' ? 'ok' : switches.ecdsa.ok ? 'warn' : 'err')}>ECDSA {switches.ecdsa.raw}</span>
                <span className={'m-pill is-' + (switches.uiBtn.state === 'unlocked' ? 'ok' : switches.uiBtn.ok ? 'warn' : 'err')}>UI {switches.uiBtn.raw}</span>
                <span className={'m-pill is-' + (switches.updVer.state === 'unlocked' ? 'ok' : switches.updVer.ok ? 'warn' : 'err')}>VER {switches.updVer.raw}</span>
                {switches.subVer && <span className={'m-pill is-' + (switches.subVer.ok ? 'ok' : 'err')}>SUB {switches.subVer.raw}</span>}
              </div>
            </div>}
            <div className="kv-stack">
              <span>SHA-256</span>
              <code className="m-hash">{verifyResult.file.sha256}</code>
            </div>
          </div>

          <div className="m-stages">
            {verifyResult.stages.map(stage => <div key={stage.id} className="m-stage">
              <strong className="m-stage__title">{stage.title}</strong>
              <ul className="m-stage__list">
                {stage.checks.map((chk, idx) => {
                  const badgeTone = chk.status === 'pass' ? 'ok' : chk.status === 'fail' ? 'err' : chk.status === 'warn' ? 'warn' : 'info';
                  const label = (CHECK_STATUS_META[chk.status] || CHECK_STATUS_META.info).label;
                  return <li key={idx}>
                    <span className={`m-pill is-${badgeTone}`}>{label}</span>
                    <span className="m-wrap">{chk.message}</span>
                  </li>;
                })}
              </ul>
            </div>)}
          </div>
        </>}

        {connected && supported && <p className="m-addr-note">
          switch {bypass.switchRaw || '—'} · code {bypass.codeRaw || '—'} · menu {bypass.menuCodeRaw || '—'}
        </p>}
      </div>}
    </div>

    {/* Tap-to-open Help Modal */}
    {helpTopic && <div className="m-help-overlay" role="dialog" aria-modal="true" onClick={() => setHelpTopic(null)}>
      <div className="m-help-sheet" onClick={e => e.stopPropagation()}>
        <div className="m-help-sheet__head">
          <strong>
            {helpTopic === 'warn'
              ? t('fw.warnTitle')
              : helpTopic === 'checker'
                ? t('fw.checkerTitle')
                : helpTopic === 'luminol'
                  ? t('fw.lumTitle')
                  : t('fw.stepsTitle')}
          </strong>
          <button type="button" className="m-help-close" aria-label={t('lut.done')} onClick={() => setHelpTopic(null)}>
            <CloseOutlined />
          </button>
        </div>

        {helpTopic === 'warn' && <ul className="m-bullet-list">
          <li>{t('fw.warnRisk')}</li>
          <li><strong>{t('fw.warnBatteryHead')}</strong>{t('fw.warnBatteryBody')}</li>
          <li><strong>{t('fw.warnVerifyHead')}</strong>{t('fw.warnVerifyBody')}</li>
          <li><strong>{t('fw.warnCh4Head')}</strong>{t('fw.warnCh4Body')}</li>
        </ul>}

        {helpTopic === 'checker' && <div className="m-help-body">
          <p>{t('fw.checkerNote')}</p>
          <p>{t('fw.dropSub')}</p>
        </div>}

        {helpTopic === 'luminol' && <ul className="m-bullet-list">
          <li>{t('fw.lumRisk1')}</li>
          <li>{t('fw.lumRisk2')}</li>
          <li>{t('fw.lumRisk3')}</li>
          <li>{t('fw.lumSlotNote')}</li>
        </ul>}

        {helpTopic === 'bypass' && <ol className="m-steps-list">
          <li><p>{t('mobile.fw.g1')}</p></li>
          <li><p>{t('mobile.fw.g2')}</p></li>
          <li><p>{t('mobile.fw.g3')}</p></li>
          <li><p>{t('mobile.fw.g4')}</p></li>
        </ol>}

        <button type="button" className="primary-btn" style={{ marginTop: 16 }} onClick={() => setHelpTopic(null)}>
          {t('lut.done')}
        </button>
      </div>
    </div>}
      </div>
    </details>
  </section>;
}
