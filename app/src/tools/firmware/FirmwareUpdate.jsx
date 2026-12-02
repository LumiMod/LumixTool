import {
  Alert, Button, Card, Checkbox, Collapse, Descriptions, Flex, Popconfirm,
  Progress, Space, Spin, Steps, Tag, Typography,
} from 'antd';
import {
  CheckCircleFilled, CheckCircleOutlined, CloseCircleOutlined, CloseOutlined, DownOutlined, FileProtectOutlined,
  FolderOpenOutlined, InfoCircleOutlined, QuestionCircleOutlined, ReloadOutlined,
  SafetyCertificateOutlined, SaveOutlined, UndoOutlined, UnlockOutlined, UpOutlined, UsbOutlined, WarningOutlined,
} from '@ant-design/icons';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import './FirmwareUpdate.css';

const { Text, Paragraph } = Typography;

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
  if (sw.state === 'stock') return isStockV29 ? 'blue' : (sw.ok ? 'warning' : 'error');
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
  onOpenConnect = null,
  onRefreshDevice = null,
  onPickFirmware = null,
  onVerifyFirmware = null,
  onCopyFirmwareToSd = null,
  onSetUpdateBypass = null,
} = {}) {
  if (!mobile) return <DesktopFirmwareUpdate device={device} navigate={navigate} />;
  return <MobileFirmwareUpdate
    deviceState={deviceState}
    busy={busy}
    checking={checking}
    progress={progress}
    initialVerifyResult={initialVerifyResult}
    onOpenConnect={onOpenConnect}
    onRefreshDevice={onRefreshDevice}
    onPickFirmware={onPickFirmware}
    onVerifyFirmware={onVerifyFirmware}
    onCopyFirmwareToSd={onCopyFirmwareToSd}
    onSetUpdateBypass={onSetUpdateBypass}
  />;
}

function DesktopFirmwareUpdate({ device, navigate }) {
  const { lang, t } = useI18n();
  const { api, device: cameraInfo = {}, busy, progress, locked, checking, env } = device || {};

  // --- Safe Update .bin verifier state (offline, generic anti-brick by default) ---
  const [strictMode, setStrictMode] = useState(false);
  const [requireGate, setRequireGate] = useState(false);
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
  const connected = !!cameraInfo?.connected && !cameraInfo?.error;
  const supported = !!bypass?.supported;
  const safetyGates = formatGates(bypass, t, 'safety');
  const allBlockingGates = formatGates(bypass, t, 'all');
  const hasSafetyBlocking = safetyGates.length > 0;
  const gateJoiner = lang === 'en' ? '; ' : '；';
  const readyToFlash = !!bypass?.readyToFlash && !hasSafetyBlocking;
  const canRestore = !!bypass?.canRestore;
  const working = busy?.tool === 'firmware-update';
  const actionDisabled = !!locked || working;

  async function runVerify(filePath, strict = strictMode, meta = null, needGate = requireGate) {
    if (!api?.verifyFirmware || !filePath || verifying) return;
    setVerifying(true);
    setVerifyError('');
    setCopySdResult(null);
    setCopySdError('');
    if (meta) setSelectedFile(meta);
    try {
      const res = await api.verifyFirmware(filePath, { strict, requireGate: needGate, lang });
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
      await runVerify(picked.path, strictMode, picked, requireGate);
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
    await runVerify(filePath, strictMode, { path: filePath, name: file.name, size: file.size }, requireGate);
  }

  async function handleToggleStrict(event) {
    const next = event.target.checked;
    setStrictMode(next);
    if (selectedFile?.path && !verifying) {
      await runVerify(selectedFile.path, next, selectedFile, requireGate);
    }
  }

  async function handleToggleRequireGate(event) {
    const next = event.target.checked;
    setRequireGate(next);
    if (selectedFile?.path && !verifying) {
      await runVerify(selectedFile.path, strictMode, selectedFile, next);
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

  const totalSteps = progress?.total || (progress?.phase === 'update-restore' ? 3 : 6);
  const percent = working ? Math.round(((progress?.done || 0) / totalSteps) * 100) : 0;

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

    {/* Step-by-step Workflow Guide */}
    <Card size="small" title={t('fw.stepsTitle')} extra={<Tag color="blue">DC-S5 (MC801) · V2.9</Tag>}>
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
    </Card>

    {/* Section 1: Safe Update .bin / .upd Verifier */}
    <Card
      id="fwSafeCheckCard"
      title={<Space><SafetyCertificateOutlined /><span>{t('fw.checkerTitle')}</span></Space>}
      extra={verifyStatusTag}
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
            onClick={() => runVerify(selectedFile.path, strictMode, selectedFile, requireGate)}
          >
            {t('fw.reverify')}
          </Button>}
        </Space>
      </div>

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
        </Space>
        <Text type="secondary" style={{ fontSize: 12 }}>{t('fw.checkerNote')}</Text>
      </Flex>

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
          { key: 'model', label: t('fw.metaModel'), children: `${verifyDesc.model || '—'} · ${verifyDesc.versionText || '—'}${verifyDesc.versionBcd ? ` (${verifyDesc.versionBcd})` : ''}` },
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
              ? <Tag color={verifyDesc.inCameraGateId === 'v1-legacy' ? 'warning' : 'success'}>
                  {t('fw.gateInstalled', { addr: verifyDesc.inCameraGateTarget })}{verifyDesc.inCameraGateId ? ` (${verifyDesc.inCameraGateId})` : ''}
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
  </Flex>;
}

function MobileFirmwareUpdate({
  deviceState,
  busy,
  checking,
  progress,
  initialVerifyResult = null,
  onOpenConnect,
  onRefreshDevice,
  onPickFirmware,
  onVerifyFirmware,
  onCopyFirmwareToSd,
  onSetUpdateBypass,
}) {
  const { lang, t } = useI18n();
  const [helpTopic, setHelpTopic] = useState(null); // null | 'warn' | 'checker' | 'bypass'
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [strictMode, setStrictMode] = useState(false);
  const [requireGate, setRequireGate] = useState(false);
  const [selectedFile, setSelectedFile] = useState(initialVerifyResult?.file || null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [verifyResult, setVerifyResult] = useState(initialVerifyResult);
  const [copyingSd, setCopyingSd] = useState(false);
  const [copySdResult, setCopySdResult] = useState(null);
  const [copySdError, setCopySdError] = useState('');
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [bypassError, setBypassError] = useState('');

  const bypass = deviceState?.updateBypass;
  const connected = !!deviceState?.connected && !deviceState?.error;
  const supported = !!bypass?.supported;
  const safetyGates = formatGates(bypass, t, 'safety');
  const hasSafetyBlocking = safetyGates.length > 0;
  const readyToFlash = !!bypass?.readyToFlash && !hasSafetyBlocking;
  const canRestore = !!bypass?.canRestore;
  const working = busy && (progress?.phase === 'update-bypass' || progress?.phase === 'update-restore');
  const totalSteps = progress?.total || (progress?.phase === 'update-restore' ? 3 : 6);
  const percent = working ? Math.min(100, Math.round(((progress?.done || 0) / totalSteps) * 100)) : 0;
  const copyPct = copyingSd && progress?.phase === 'copy-firmware' && progress.total > 0
    ? Math.min(100, Math.round((progress.done / progress.total) * 100))
    : 0;

  async function runVerify(fileMeta, strict = strictMode, needGate = requireGate) {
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
      await runVerify(picked, strictMode, requireGate);
    } catch (err) {
      setVerifyError(err.message || String(err));
    }
  }

  async function handleToggleStrict(event) {
    const next = event.target.checked;
    setStrictMode(next);
    if ((selectedFile?.uri || selectedFile?.path) && !verifying) {
      await runVerify(selectedFile, next, requireGate);
    }
  }

  async function handleToggleRequireGate(event) {
    const next = event.target.checked;
    setRequireGate(next);
    if ((selectedFile?.uri || selectedFile?.path) && !verifying) {
      await runVerify(selectedFile, strictMode, next);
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
        <span className={verifyBadgeClass}>{verifyBadgeText}</span>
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
  </section>;
}
