import {
  Alert, Button, Card, Checkbox, Collapse, Descriptions, Flex, Popconfirm,
  Progress, Space, Spin, Steps, Tag, Typography,
} from 'antd';
import {
  CheckCircleOutlined, CloseCircleOutlined, FileProtectOutlined,
  FolderOpenOutlined, InfoCircleOutlined, ReloadOutlined,
  SafetyCertificateOutlined, UndoOutlined, UnlockOutlined, WarningOutlined,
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

export default function FirmwareUpdate({ device, navigate }) {
  const { t } = useI18n();
  const { api, device: cameraInfo = {}, busy, progress, locked, checking, env } = device || {};

  // --- Safe Update .bin verifier state (offline, v2 strict by default) ---
  const [strictMode, setStrictMode] = useState(true);
  const [allowNoGate, setAllowNoGate] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [verifyResult, setVerifyResult] = useState(null);
  const [dragOver, setDragOver] = useState(false);

  // --- Camera RAM firmware-update unlock state ---
  const [bypassError, setBypassError] = useState('');
  const bypass = cameraInfo?.updateBypass;
  const connected = !!cameraInfo?.connected && !cameraInfo?.error;
  const supported = !!bypass?.supported;
  const readyToFlash = !!bypass?.readyToFlash;
  const canRestore = !!bypass?.canRestore;
  const working = busy?.tool === 'firmware-update';
  const actionDisabled = !!locked || working;

  async function runVerify(filePath, strict = strictMode, meta = null, noGate = allowNoGate) {
    if (!api?.verifyFirmware || !filePath || verifying) return;
    setVerifying(true);
    setVerifyError('');
    if (meta) setSelectedFile(meta);
    try {
      const res = await api.verifyFirmware(filePath, { strict, allowNoGate: noGate });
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
      await runVerify(picked.path, strictMode, picked, allowNoGate);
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
    await runVerify(filePath, strictMode, { path: filePath, name: file.name, size: file.size }, allowNoGate);
  }

  async function handleToggleStrict(event) {
    const next = event.target.checked;
    setStrictMode(next);
    if (selectedFile?.path && !verifying) {
      await runVerify(selectedFile.path, next, selectedFile, allowNoGate);
    }
  }

  async function handleToggleAllowNoGate(event) {
    const next = event.target.checked;
    setAllowNoGate(next);
    if (selectedFile?.path && !verifying) {
      await runVerify(selectedFile.path, strictMode, selectedFile, next);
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

  const totalSteps = progress?.total || (progress?.phase === 'update-restore' ? 2 : 7);
  const percent = working ? Math.round(((progress?.done || 0) / totalSteps) * 100) : 0;

  const bypassStatusTag = !connected
    ? <Tag>{t('status.disconnected')}</Tag>
    : !supported
      ? <Tag color="error">{t('fw.unsupported')}</Tag>
      : readyToFlash
        ? <Tag color="success">{t('fw.stateReady')}</Tag>
        : <Tag color="warning">{t('fw.stateLocked')}</Tag>;

  const verifyStatusTag = verifying
    ? <Tag color="processing">{t('fw.verifyingTag')}</Tag>
    : verifyResult
      ? (verifyResult.safe
        ? <Tag color="success">SAFE TO FLASH</Tag>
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
            onClick={() => runVerify(selectedFile.path, strictMode, selectedFile)}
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
            id="chkAllowNoGate"
            checked={allowNoGate}
            disabled={verifying}
            onChange={handleToggleAllowNoGate}
          >
            {t('fw.allowNoGate')}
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
          type={verifyResult.safe ? (verifyResult.warnings.length > 0 ? 'warning' : 'success') : 'error'}
          showIcon
          title={<Text strong>
            {verifyResult.safe
              ? t('fw.verdictSafe', { sec: (verifyResult.elapsedMs / 1000).toFixed(2) })
              : t('fw.verdictUnsafe', {
                  count: verifyDesc.failCount + (verifyResult.strict ? verifyDesc.warnCount : 0),
                  sec: (verifyResult.elapsedMs / 1000).toFixed(2),
                })}
          </Text>}
          description={verifyResult.safe
            ? <div>
                <div>{verifyDesc.hasInCameraGate ? t('fw.verdictSafeDesc') : t('fw.verdictSafeNoGateDesc')}</div>
                {verifyResult.warnings.length > 0 && <ul className="fw-fail-list" style={{ marginTop: 8 }}>
                  {verifyResult.warnings.map((item, idx) => <li key={`sw-${idx}`}>[WARN] {item}</li>)}
                </ul>}
              </div>
            : <ul className="fw-fail-list">
                {verifyResult.failures.map((item, idx) => <li key={idx}>{item}</li>)}
                {verifyResult.strict && verifyResult.warnings.map((item, idx) => <li key={`w-${idx}`}>[STRICT WARN] {item}</li>)}
              </ul>}
        />

        <Descriptions column={2} size="small" bordered style={{ marginTop: 14 }} items={[
          { key: 'file', label: t('fw.metaFile'), children: verifyResult.file.name || '—' },
          { key: 'size', label: t('fw.metaSize'), children: formatBytes(verifyResult.file.size) },
          { key: 'model', label: t('fw.metaModel'), children: `${verifyDesc.model || '—'} · ${verifyDesc.versionText || '—'}${verifyDesc.versionBcd ? ` (${verifyDesc.versionBcd})` : ''}` },
          { key: 'crc', label: t('fw.metaCrc'), children: <Text code>{verifyDesc.crc32 || '—'}</Text> },
          {
            key: 'stock',
            label: t('fw.metaComponents'),
            children: verifyDesc.modifiedComponents.length === 0
              ? `${verifyDesc.stockCount}/${verifyDesc.totalComponents}（${t('fw.allStock')}）`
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
              : <Tag color={verifyResult.allowNoGate ? 'warning' : 'error'}>{t('fw.gateAbsent')}</Tag>,
          },
          {
            key: 'switches',
            label: t('fw.metaSwitches'),
            children: switches?.ecdsa ? <Space size={[4, 4]} wrap>
              <Tag color={switches.ecdsa.ok ? 'success' : 'error'}>ECDSA {switches.ecdsa.raw}</Tag>
              <Tag color={switches.uiBtn.ok ? 'success' : 'error'}>UI {switches.uiBtn.raw}</Tag>
              <Tag color={switches.updVer.ok ? 'success' : 'error'}>VER {switches.updVer.raw}</Tag>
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
          key={`${verifyResult.file.sha256}-${verifyResult.safe}-${verifyResult.warnings.length}`}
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
            children: bypass.menuUnlocked
              ? <Tag color="success">{t('fw.menuBtnReady')}</Tag>
              : <Space size={6} wrap>
                  <Tag color="warning">{t('fw.menuBtnGray')}</Tag>
                  {bypass.blockingGates?.length > 0 && <Text type="secondary" style={{ fontSize: 12 }}>
                    {bypass.blockingGates.join('；')}
                  </Text>}
                </Space>,
          },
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
              disabled={actionDisabled}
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
