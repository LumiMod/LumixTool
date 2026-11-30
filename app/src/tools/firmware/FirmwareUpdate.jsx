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

export default function FirmwareUpdate({ device, navigate }) {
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
