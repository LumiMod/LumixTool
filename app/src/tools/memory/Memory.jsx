import { useMemo, useState } from 'react';
import {
  Alert, Button, Card, Descriptions, Empty, Flex, Input, InputNumber,
  Progress, Select, Space, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import {
  CheckCircleFilled, CloseOutlined, DownloadOutlined, FolderOpenOutlined, InfoCircleOutlined,
  QuestionCircleOutlined, SafetyCertificateOutlined, ScanOutlined, UsbOutlined, WarningOutlined,
} from '@ant-design/icons';
import { BLOCK, END, KINDS, START, hexAddress, liveRegions, markRange, memoryStats } from '../../../memory.mjs';
import { useI18n } from '../../i18n';

const { Text, Paragraph } = Typography;
const names = { 'free-0x55': '空闲（0x55）', lumixtool: 'LumixTool', data: '其他数据', zero: '全零' };

const DRAM_START = 0x80000000;
const DRAM_END = 0xA0000000;
const MAX_DUMP_KIB = 64 * 1024;

const DUMP_PRESETS = [
  { id: 'eep-adj',    start: 0x862E0000, kib: 128,   file: 'DC-S5-eep_adj-0x862E0000.bin' },
  { id: 'eep-fix',    start: 0x86300000, kib: 128,   file: 'DC-S5-eep_fix-0x86300000.bin' },
  { id: 'eeprom-all', start: 0x862A0000, kib: 512,   file: 'DC-S5-eeprom_all-0x862A0000-512KiB.bin' },
  { id: 'eep-ow',     start: 0x862A0000, kib: 256,   file: 'DC-S5-eep_ow-0x862A0000-256KiB.bin' },
  { id: 'boot',       start: 0x80000000, kib: 2048,  file: 'DC-S5-boot-0x80000000-2MiB.bin' },
  { id: 'scratch',    start: 0x8F000000, kib: 8192,  file: 'DC-S5-scratch-0x8F000000-8MiB.bin' },
  { id: 'program',    start: 0x86280000, kib: 16284, file: 'DC-S5-program-0x86280000.bin' },
  { id: 'postboot',   start: 0x87267000, kib: 13824, file: 'DC-S5-postboot-0x87267000.bin' },
  { id: 'rootfs',     start: 0x83100000, kib: 13312, file: 'DC-S5-rootfs-0x83100000-13MiB.bin' },
  { id: 'custom',     start: null,       kib: null,  file: '' },
];

const CALIBRATION_INFO = [
  { key: 'eep_ow_a', name: 'eep_ow_a', addr: '0x862A0000', size: '128 KiB' },
  { key: 'eep_ow_b', name: 'eep_ow_b', addr: '0x862C0000', size: '128 KiB' },
  { key: 'eep_adj',  name: 'eep_adj',  addr: '0x862E0000', size: '128 KiB' },
  { key: 'eep_fix',  name: 'eep_fix',  addr: '0x86300000', size: '128 KiB' },
];

function parseHexAddress(text) {
  const trimmed = String(text || '').trim();
  if (!/^(0x)?[0-9a-fA-F]{1,8}$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed.replace(/^0x/i, ''), 16);
  return Number.isSafeInteger(value) ? value : null;
}

function estimateEta(kib, t) {
  const sec = Math.max(1, Math.round(kib * 0.004));
  return sec >= 60 ? t('mem.etaMin', { n: (sec / 60).toFixed(1) }) : t('mem.etaSec', { n: sec });
}

export default function Memory({
  mobile = false,
  device = null,
  deviceState = null,
  busy = false,
  progress = null,
  onOpenConnect = null,
  onDumpCalibration = null,
  onDumpMemory = null,
  onScanMemory = null,
  onExportMemory = null,
} = {}) {
  if (!mobile) return <DesktopMemory device={device} />;
  return <MobileMemory
    deviceState={deviceState}
    busy={busy}
    progress={progress}
    onOpenConnect={onOpenConnect}
    onDumpCalibration={onDumpCalibration}
    onDumpMemory={onDumpMemory}
    onScanMemory={onScanMemory}
    onExportMemory={onExportMemory}
  />;
}

function DesktopMemory({ device }) {
  const { token } = theme.useToken();
  const { t } = useI18n();
  const [feedback, setFeedback] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [picking, setPicking] = useState(false);

  // Calibration backup & RAM dump states
  const [calFeedback, setCalFeedback] = useState(null);
  const [calResult, setCalResult] = useState(null);
  const [presetId, setPresetId] = useState('eep-adj');
  const [startHex, setStartHex] = useState('0x862E0000');
  const [lengthKib, setLengthKib] = useState(128);
  const [dumpFeedback, setDumpFeedback] = useState(null);
  const [dumpResult, setDumpResult] = useState(null);

  const { api, ready, locked, progress } = device;
  const canRead = !!(ready || (device.device?.connected && !device.device?.error));
  const bodyVersion = String(device.device?.body_version || '').toLowerCase();
  const canDumpCalibration = canRead && bodyVersion === '0x0290' && device.device?.verified === true;
  const map = device.device?.memoryMap;
  const entries = device.device?.soundTable?.entries || [];
  const live = liveRegions(entries);
  const stats = memoryStats(map, entries);
  const colors = { 'free-0x55': token.colorSuccess, lumixtool: token.colorPrimary, data: token.colorTextQuaternary, zero: token.colorWarning };
  const scanning = device.busy && progress?.phase === 'scan';
  const dumpingCal = device.busy?.tool === 'memory-cal' || (device.busy && progress?.phase === 'dump-cal');
  const dumpingMem = device.busy?.tool === 'memory-dump' || (device.busy && progress?.phase === 'dump-mem');
  // Overlay current table ownership: a scan only recognizes the header block,
  // while dump identifies the full live PCM span.
  const displayMap = map && live.reduce((current, region) => markRange(current, region.start, region.end, 'lumixtool'), map);

  const parsedRange = useMemo(() => {
    const start = parseHexAddress(startHex);
    const kib = Number(lengthKib);
    if (start === null) return { ok: false, error: t('mem.errStartFormat') };
    if (start % BLOCK !== 0) return { ok: false, error: t('mem.errStartAlign') };
    if (!Number.isInteger(kib) || kib < 1 || kib > MAX_DUMP_KIB) {
      return { ok: false, error: t('mem.errLength', { max: MAX_DUMP_KIB.toLocaleString() }) };
    }
    const length = kib * BLOCK;
    if (start < DRAM_START || start + length > DRAM_END) {
      return { ok: false, error: t('mem.errRange') };
    }
    return { ok: true, start, length, end: start + length, kib };
  }, [startHex, lengthKib, t]);

  function selectPreset(id) {
    setPresetId(id);
    const preset = DUMP_PRESETS.find(item => item.id === id);
    if (preset && preset.start !== null) {
      setStartHex(hexAddress(preset.start));
      setLengthKib(preset.kib);
    }
  }

  async function scan() {
    setFeedback(null);
    try {
      const result = await device.runOperation({ tool: 'memory', label: '正在扫描内存（只读）', execute: () => api.scanMemory() });
      setFeedback(result.ok ? { ok: true, text: '只读扫描完成，内存地图已更新。' } : { ok: false, text: result.error || '扫描失败，请检查连接后重试。' });
    } catch (error) { setFeedback({ ok: false, text: error.message || String(error) }); }
  }

  async function exportMap() {
    setExporting(true);
    try {
      const result = await api.exportMemory(map.bodyVersion);
      if (!result.canceled) setFeedback({ ok: result.ok, text: result.ok ? '内存扫描 JSON 已导出。' : result.error });
    } catch (error) { setFeedback({ ok: false, text: error.message || String(error) }); }
    finally { setExporting(false); }
  }

  async function runDumpCalibration() {
    if (!api?.dumpCalibration || !canDumpCalibration || picking) return;
    setCalFeedback(null);
    let outDir;
    if (api.pickCalibrationDir) {
      setPicking(true);
      try {
        const picked = await api.pickCalibrationDir();
        if (!picked || picked.canceled || !picked.dir) {
          if (picked && picked.ok === false && picked.error) setCalFeedback({ ok: false, text: picked.error });
          return;
        }
        outDir = picked.dir;
      } catch (error) {
        setCalFeedback({ ok: false, text: error.message || String(error) });
        return;
      } finally {
        setPicking(false);
      }
    }
    try {
      const result = await device.runOperation({
        tool: 'memory-cal',
        label: t('mem.calBusyLabel'),
        execute: () => (outDir ? api.dumpCalibration({ outDir }) : api.dumpCalibration()),
      });
      if (result?.canceled) return;
      if (result?.ok) {
        setCalResult(result);
        setCalFeedback({ ok: true, text: t('mem.calDone', { sec: (result.elapsedMs / 1000).toFixed(2) }) });
      } else {
        setCalFeedback({ ok: false, text: result?.error || t('mem.calFailed') });
      }
    } catch (error) {
      setCalFeedback({ ok: false, text: error.message || String(error) });
    }
  }

  async function runDumpMemory() {
    if (!api?.dumpMemory || !parsedRange.ok || picking) return;
    setDumpFeedback(null);
    const preset = DUMP_PRESETS.find(item => item.id === presetId);
    const suggestedName = preset?.file || `DC-S5-ram-${hexAddress(parsedRange.start)}-${parsedRange.kib}KiB.bin`;
    let outPath;
    if (api.pickDumpMemoryPath) {
      setPicking(true);
      try {
        const picked = await api.pickDumpMemoryPath({
          start: parsedRange.start,
          length: parsedRange.length,
          suggestedName,
        });
        if (!picked || picked.canceled || !picked.path) {
          if (picked && picked.ok === false && picked.error) setDumpFeedback({ ok: false, text: picked.error });
          return;
        }
        outPath = picked.path;
      } catch (error) {
        setDumpFeedback({ ok: false, text: error.message || String(error) });
        return;
      } finally {
        setPicking(false);
      }
    }
    try {
      const result = await device.runOperation({
        tool: 'memory-dump',
        label: t('mem.dumpBusyLabel', { kib: parsedRange.kib.toLocaleString() }),
        execute: () => api.dumpMemory({
          start: parsedRange.start,
          length: parsedRange.length,
          ...(outPath ? { outPath } : { suggestedName }),
        }),
      });
      if (result?.canceled) return;
      if (result?.ok) {
        setDumpResult(result);
        setDumpFeedback({
          ok: true,
          text: t('mem.dumpDone', {
            kib: (result.length / 1024).toLocaleString(),
            sec: (result.elapsedMs / 1000).toFixed(2),
          }),
        });
      } else {
        setDumpFeedback({ ok: false, text: result?.error || t('mem.dumpFailed') });
      }
    } catch (error) {
      setDumpFeedback({ ok: false, text: error.message || String(error) });
    }
  }

  const columns = [
    { title: '起始地址', dataIndex: 'start', render: value => <Text code>{value}</Text> },
    { title: '结束地址（不含）', dataIndex: 'end', render: value => <Text code>{value}</Text> },
    { title: '大小', dataIndex: 'kib', render: value => `${value.toLocaleString()} KiB` },
    { title: '类型', dataIndex: 'kind', render: kind => <Tag color={colors[kind]}>{names[kind]}</Tag> },
  ];

  const calColumns = [
    { title: t('mem.calColPart'), dataIndex: 'name', render: value => <Text code>{value}</Text> },
    { title: t('mem.calColAddr'), dataIndex: 'addr', render: value => <Text code>{value}</Text> },
    { title: t('mem.calColSize'), dataIndex: 'size' },
    { title: t('mem.calColDesc'), dataIndex: 'key', render: key => t(`mem.calDesc.${key}`) },
  ];

  const dumpPct = progress?.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  return <Space orientation="vertical" size="large" className="full-width">
    <Alert showIcon type="info" title={t('mem.readOnlyTitle')} description={t('mem.readOnlyDesc')} />

    {/* 1. Device Calibration / EEPROM One-Click Backup */}
    <Card
      id="calibrationDumpCard"
      title={<Space><SafetyCertificateOutlined /><span>{t('mem.calTitle')}</span><Tag color="blue">{t('mem.calTag')}</Tag></Space>}
      extra={<Button
        id="btnDumpCalibration"
        type="primary"
        icon={<FolderOpenOutlined />}
        disabled={!canDumpCalibration || locked || exporting || picking}
        loading={!!dumpingCal}
        onClick={runDumpCalibration}
      >{t('mem.calBtn')}</Button>}
    >
      <Paragraph type="secondary" style={{ marginTop: 0 }}>
        {t('mem.calDescPre')}<Text code>eep_adj</Text>{t('mem.calDescMid1')}<Text code>eep_fix</Text>{t('mem.calDescMid2')}
        <Text code>0x862A0000–0x86320000</Text>{t('mem.calDescMid3')}<Text code>.bin</Text>{t('mem.calDescMid4')}
        <Text code>manifest.json</Text>{t('mem.calDescPost')}
      </Paragraph>
      {canRead && !canDumpCalibration && <Alert
        id="calUnsupportedAlert"
        type="warning"
        showIcon
        style={{ marginBottom: 14 }}
        title={t('mem.calUnsupportedTitle')}
        description={t('mem.calUnsupportedDesc')}
      />}
      <Table
        rowKey="key"
        columns={calColumns}
        dataSource={CALIBRATION_INFO}
        size="small"
        pagination={false}
      />
      {dumpingCal && <div role="status" style={{ marginTop: 14 }}>
        <Text>{t('mem.calProgressTitle')}</Text>
        <Progress percent={dumpPct} status="active" />
        <Text type="secondary">{(progress?.done || 0).toLocaleString()} / {(progress?.total || 512).toLocaleString()} KiB</Text>
      </div>}
      {calFeedback && <Alert style={{ marginTop: 14 }} showIcon type={calFeedback.ok ? 'success' : 'error'} title={calFeedback.text} />}
      {calResult && <Descriptions column={1} size="small" bordered style={{ marginTop: 14 }} items={[
        { key: 'dir', label: t('mem.calDir'), children: <Text code copyable className="break-text">{calResult.dir}</Text> },
        ...(calResult.identify ? [{ key: 'id', label: t('mem.calIdentify'), children: <Text code className="break-text">{calResult.identify.ascii} ({calResult.identify.hex})</Text> }] : []),
        ...calResult.partitions.map(part => ({
          key: part.id,
          label: `${part.file} (${part.start})`,
          children: <Text code copyable className="break-text">{part.sha256}</Text>,
        })),
      ]} />}
    </Card>

    {/* 2. RAM Memory Dump (Presets + Custom Range) */}
    <Card
      id="memoryDumpCard"
      title={<Space><DownloadOutlined /><span>{t('mem.dumpTitle')}</span><Tag>{t('mem.dumpTag')}</Tag></Space>}
      extra={<Button
        id="btnDumpMemory"
        type="primary"
        icon={<DownloadOutlined />}
        disabled={!canRead || locked || exporting || picking || !parsedRange.ok}
        loading={!!dumpingMem}
        onClick={runDumpMemory}
      >{t('mem.dumpBtn')}</Button>}
    >
      <Space orientation="vertical" size="middle" className="full-width">
        <Flex gap={12} wrap align="center">
          <div style={{ flex: '2 1 320px' }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>{t('mem.dumpPresetLabel')}</Text>
            <Select
              id="dumpPresetSelect"
              className="full-width"
              value={presetId}
              disabled={locked || exporting || picking}
              onChange={selectPreset}
              options={DUMP_PRESETS.map(p => ({ value: p.id, label: t(`mem.preset.${p.id}`) }))}
            />
          </div>
          <div style={{ flex: '1 1 170px' }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>{t('mem.dumpStartLabel')}</Text>
            <Input
              id="dumpStartInput"
              value={startHex}
              disabled={locked || exporting || picking}
              placeholder="0x862E0000"
              onChange={event => { setStartHex(event.target.value); setPresetId('custom'); }}
            />
          </div>
          <div style={{ flex: '1 1 150px' }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>{t('mem.dumpLengthLabel')}</Text>
            <InputNumber
              id="dumpLengthInput"
              className="full-width"
              min={1}
              max={MAX_DUMP_KIB}
              step={128}
              value={lengthKib}
              disabled={locked || exporting || picking}
              onChange={value => { setLengthKib(value ?? 1); setPresetId('custom'); }}
            />
          </div>
        </Flex>

        {parsedRange.ok ? (
          <Text type="secondary">
            {t('mem.dumpRangeSummary')}<Text code>{hexAddress(parsedRange.start)}</Text> – <Text code>{hexAddress(parsedRange.end)}</Text>
            {t('mem.dumpRangeMeta', {
              kib: parsedRange.kib.toLocaleString(),
              mib: (parsedRange.length / 1048576).toFixed(2),
              eta: estimateEta(parsedRange.kib, t),
            })}
          </Text>
        ) : (
          <Alert type="warning" showIcon title={parsedRange.error} />
        )}

        {dumpingMem && <div role="status">
          <Text>{t('mem.dumpProgressTitle')}</Text>
          <Progress percent={dumpPct} status="active" />
          <Text type="secondary">{(progress?.done || 0).toLocaleString()} / {(progress?.total || parsedRange.kib || 1).toLocaleString()} KiB</Text>
        </div>}

        {dumpFeedback && <Alert showIcon type={dumpFeedback.ok ? 'success' : 'error'} title={dumpFeedback.text} />}

        {dumpResult && <Descriptions column={2} size="small" bordered items={[
          { key: 'path', label: t('mem.dumpSavedPath'), span: 2, children: <Text code copyable className="break-text">{dumpResult.path}</Text> },
          { key: 'range', label: t('mem.dumpAddrRange'), children: <Text code>{dumpResult.start} – {dumpResult.end}</Text> },
          { key: 'size', label: t('mem.dumpFileSize'), children: `${dumpResult.length.toLocaleString()} B (${(dumpResult.length / 1024).toLocaleString()} KiB)` },
          { key: 'sha', label: 'SHA-256', span: 2, children: <Text code copyable className="break-text">{dumpResult.sha256}</Text> },
        ]} />}
      </Space>
    </Card>

    {/* 3. Existing Scratch RAM Scanner */}
    <Card title="内存扫描（暂存区）" extra={<Space>
      <Button id="scanMemory" type="primary" icon={<ScanOutlined />} disabled={!ready || locked || exporting || picking} loading={!!scanning} onClick={scan}>扫描内存</Button>
      <Button id="exportMemory" icon={<DownloadOutlined />} disabled={!map || locked || exporting || picking} loading={exporting} onClick={exportMap}>导出 JSON</Button>
    </Space>}>
      <Descriptions column={2} size="small" items={[
        { key: 'time', label: '上次扫描', children: map ? new Date(map.scannedAt).toLocaleString('zh-CN') : '尚未扫描' },
        { key: 'body', label: '机身版本', children: map?.bodyVersion || device.device?.body_version || '—' },
      ]} />
      {scanning && <div role="status"><Text>正在只读扫描 RAM…</Text><Progress percent={Math.min(100, Math.round(progress.done / progress.total * 100))} status="active" /><Text type="secondary">{progress.done.toLocaleString()} / {progress.total.toLocaleString()} KiB</Text></div>}
      {feedback && <Alert className="page-notice" showIcon type={feedback.ok ? 'success' : 'error'} title={feedback.text} />}
      {!map && <Paragraph type="secondary">扫描范围 {hexAddress(START)}–{hexAddress(END)}（{((END - START) / 1048576).toFixed(2)} MiB）。模拟扫描约 3 秒，实机扫描时间以进度为准。</Paragraph>}
    </Card>
    <Card title="空间概览">
      <Descriptions column={{ xs: 1, sm: 2, xl: 3 }} items={[
        ['total', '暂存区总容量', stats.totalBytes],
        ['free', '可写入空间', stats.totalFree],
        ['largest', '最大连续可写入', stats.largestFree],
        ['used', 'LumixTool 当前使用', stats.used],
        ...(stats.staleMarked > 0 ? [['stale', '已释放槽位残留', stats.staleMarked]] : []),
      ].map(([key, label, value]) => ({ key, label, children: map || key === 'used' || key === 'total' ? `${(value / BLOCK).toLocaleString()} KiB` : '—' }))} />
      <Descriptions size="small" style={{ marginTop: 8 }} title={<Text type="secondary">区段类型构成（合计 {((map?.length ?? (END - START)) / BLOCK).toLocaleString()} KiB）</Text>} column={{ xs: 2, sm: 4 }} items={[
        ['free0x55', '空闲（0x55）', stats.free0x55],
        ['marked', 'LumixTool', stats.marked],
        ['data', '其他数据', stats.data],
        ['zero', '全零', stats.zero],
      ].map(([key, label, value]) => ({ key, label, children: map ? `${(value / BLOCK).toLocaleString()} KiB` : '—' }))} />
      <Paragraph type="secondary" style={{ marginTop: 8 }}>暂存区总容量 = LumixTool 标记 + 可写入空间；可写入空间 = 空闲（0x55）+ 其他数据 + 全零（暂存区热重启后会残留旧数据，残留数据可以安全覆盖）。当前使用量来自音效表（含 16 字节头与 2 KiB 尾部静音保护区，向上取整到 1 KiB）。</Paragraph>
      <Space wrap>{KINDS.map(kind => <Space key={kind}><span className="memory-legend" style={{ background: colors[kind] }} /><Text>{names[kind]}</Text></Space>)}</Space>
      <div id="memoryMap" className="memory-map" role="img" aria-label="RAM 暂存区内存分布" style={{ background: token.colorFillSecondary }}>
        {displayMap?.runs.map(item => <Tooltip key={item.start} title={`${names[item.kind]} · ${item.start}–${item.end}（结束地址不含） · ${item.kib} KiB`}>
          <div tabIndex={0} aria-label={`${names[item.kind]} ${item.start}–${item.end} ${item.kib} KiB`}
            style={{ width: `${(Number(item.end) - Number(item.start)) / map.length * 100}%`, background: colors[item.kind] }} />
        </Tooltip>)}
      </div>
      {map ? <Flex justify="space-between"><Text code>{map.start}</Text><Text code>{hexAddress(Number(map.start) + map.length)}</Text></Flex> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="扫描后显示内存分布" />}
    </Card>
    <Card title="音效当前占用位置">
      {live.length ? <Space orientation="vertical">{live.map(region => <Text key={region.index}>#{region.index} → <Text code>{hexAddress(region.start)}</Text>（{((region.end - region.start) / BLOCK).toLocaleString()} KiB）</Text>)}</Space>
        : <Text type="secondary">当前音效表没有指向暂存区的条目。</Text>}
    </Card>
    <Card title="扫描区段" extra={<Text type="secondary">已叠加声表当前占用，与上方分布图一致</Text>}>
      <Table id="memoryRuns" rowKey="start" columns={columns} dataSource={displayMap?.runs || []} size="small"
        pagination={{ pageSize: 20, showSizeChanger: false }} scroll={{ x: 650 }} locale={{ emptyText: '请先扫描内存' }} />
    </Card>
  </Space>;
}

function MobileMemory({
  deviceState,
  busy,
  progress,
  onOpenConnect,
  onDumpCalibration,
  onDumpMemory,
  onScanMemory,
  onExportMemory,
}) {
  const { t } = useI18n();
  const [helpTopic, setHelpTopic] = useState(null); // null | 'cal' | 'dump'
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showCalHashes, setShowCalHashes] = useState(false);
  const [calFeedback, setCalFeedback] = useState(null);
  const [calResult, setCalResult] = useState(null);
  const [presetId, setPresetId] = useState('eep-adj');
  const [startHex, setStartHex] = useState('0x862E0000');
  const [lengthKib, setLengthKib] = useState('128');
  const [dumpFeedback, setDumpFeedback] = useState(null);
  const [dumpResult, setDumpResult] = useState(null);
  const [scanFeedback, setScanFeedback] = useState(null);

  const connected = !!deviceState?.connected && !deviceState?.error;
  const ready = connected && !!deviceState?.soundTable?.ok;
  const bodyVersion = String(deviceState?.body_version || '').toLowerCase();
  const canDumpCalibration = connected && bodyVersion === '0x0290' && deviceState?.verified === true;
  const map = deviceState?.memoryMap || null;
  const entries = deviceState?.soundTable?.entries || [];
  const live = liveRegions(entries);
  const stats = memoryStats(map, entries);
  const displayMap = map && live.reduce((current, region) => markRange(current, region.start, region.end, 'lumixtool'), map);

  const dumpingCal = busy && progress?.phase === 'dump-cal';
  const dumpingMem = busy && progress?.phase === 'dump-mem';
  const scanning = busy && progress?.phase === 'scan';
  const dumpPct = progress?.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  const parsedRange = useMemo(() => {
    const start = parseHexAddress(startHex);
    const kib = Number(lengthKib);
    if (start === null) return { ok: false, error: t('mem.errStartFormat') };
    if (start % BLOCK !== 0) return { ok: false, error: t('mem.errStartAlign') };
    if (!Number.isInteger(kib) || kib < 1 || kib > MAX_DUMP_KIB) {
      return { ok: false, error: t('mem.errLength', { max: MAX_DUMP_KIB.toLocaleString() }) };
    }
    const length = kib * BLOCK;
    if (start < DRAM_START || start + length > DRAM_END) {
      return { ok: false, error: t('mem.errRange') };
    }
    return { ok: true, start, length, end: start + length, kib };
  }, [startHex, lengthKib, t]);

  function selectPreset(id) {
    setPresetId(id);
    const preset = DUMP_PRESETS.find(item => item.id === id);
    if (preset && preset.start !== null) {
      setStartHex(hexAddress(preset.start));
      setLengthKib(String(preset.kib));
    }
  }

  async function handleDumpCalibration() {
    if (!onDumpCalibration || !canDumpCalibration || busy) return;
    setCalFeedback(null);
    try {
      const result = await onDumpCalibration();
      if (!result || result.canceled) return;
      if (result.ok) {
        setCalResult(result);
        setCalFeedback({ ok: true, text: t('mobile.mem.backupDoneDesc', { file: result.fileName || 'calibration.zip' }) });
      } else {
        setCalFeedback({ ok: false, text: result.error || t('mem.calFailed') });
      }
    } catch (error) {
      setCalFeedback({ ok: false, text: error.message || String(error) });
    }
  }

  async function handleDumpMemory() {
    if (!onDumpMemory || !connected || !parsedRange.ok || busy) return;
    setDumpFeedback(null);
    const preset = DUMP_PRESETS.find(item => item.id === presetId);
    const suggestedName = preset?.file || `DC-S5-ram-${hexAddress(parsedRange.start)}-${parsedRange.kib}KiB.bin`;
    try {
      const result = await onDumpMemory({
        start: parsedRange.start,
        length: parsedRange.length,
        suggestedName,
      });
      if (!result || result.canceled) return;
      if (result.ok) {
        setDumpResult(result);
        setDumpFeedback({
          ok: true,
          text: t('mem.dumpDone', {
            kib: (result.length / 1024).toLocaleString(),
            sec: ((result.elapsedMs || 0) / 1000).toFixed(2),
          }),
        });
      } else {
        setDumpFeedback({ ok: false, text: result.error || t('mem.dumpFailed') });
      }
    } catch (error) {
      setDumpFeedback({ ok: false, text: error.message || String(error) });
    }
  }

  async function handleScanMemory() {
    if (!onScanMemory || !ready || busy) return;
    setScanFeedback(null);
    try {
      const result = await onScanMemory();
      setScanFeedback({ ok: !!result?.ok, text: result?.ok ? t('mobile.mem.scanDone') : (result?.error || 'Scan failed') });
    } catch (error) {
      setScanFeedback({ ok: false, text: error.message || String(error) });
    }
  }

  async function handleExportMemory() {
    if (!onExportMemory || !map || busy) return;
    try {
      const result = await onExportMemory(map.bodyVersion);
      if (result && !result.canceled) {
        setScanFeedback({ ok: !!result.ok, text: result.ok ? t('mobile.mem.exportDone') : (result.error || 'Export failed') });
      }
    } catch (error) {
      setScanFeedback({ ok: false, text: error.message || String(error) });
    }
  }

  const barColors = { 'free-0x55': '#22c55e', lumixtool: '#2563eb', data: '#cbd5e1', zero: '#f59e0b' };

  return <section className="stack" aria-label={t('mobile.home.memoryTitle')}>
    {/* Main Card: One-Click Calibration Backup */}
    <div id="calibrationDumpCard" className="white-card">
      <div className="card-head">
        <div className="card-head__left">
          <strong>{t('mobile.mem.heroTitle')}</strong>
          <button
            type="button"
            className="m-help-btn"
            aria-label={t('mem.calTitle')}
            onClick={() => setHelpTopic('cal')}
          >
            <QuestionCircleOutlined />
          </button>
        </div>
        <span className="m-pill is-info">DC-S5 2.9</span>
      </div>

      <p className="m-subcopy">{t('mobile.mem.heroDesc')}</p>

      <div className="kv-list" style={{ marginTop: 12 }}>
        <div><span>{t('mobile.mem.itemContent')}</span><strong>{t('mobile.mem.itemContentVal')}</strong></div>
        <div><span>{t('mobile.mem.itemFormat')}</span><strong>{t('mobile.mem.itemFormatVal')}</strong></div>
        <div><span>{t('mobile.mem.itemSafe')}</span><strong>{t('mobile.mem.itemSafeVal')}</strong></div>
      </div>

      {connected && !canDumpCalibration && <div id="calUnsupportedAlert" className="notice-bar is-warn" role="alert" style={{ marginTop: 12 }}>
        <WarningOutlined />
        <span>{t('mobile.mem.only29')}</span>
      </div>}

      {dumpingCal && <div className="progress-card" role="status" style={{ marginTop: 12 }}>
        <div className="progress-card__head">
          <span>{t('mobile.mem.backingUp')}</span>
          <span>{dumpPct}%</span>
        </div>
        <div className="progress-track"><div style={{ width: `${dumpPct}%` }} /></div>
      </div>}

      {calFeedback && <div className={'notice-bar ' + (calFeedback.ok ? 'is-ok' : 'is-error')} role="status" style={{ marginTop: 12 }}>
        {calFeedback.ok ? <CheckCircleFilled /> : <WarningOutlined />}
        <div className="notice-copy">
          {calFeedback.ok && <strong>{t('mobile.mem.backupDoneTitle')}</strong>}
          <span>{calFeedback.text}</span>
        </div>
      </div>}

      {calResult && <div style={{ marginTop: 8 }}>
        <button type="button" className="text-link" style={{ paddingLeft: 0 }} onClick={() => setShowCalHashes(v => !v)}>
          {showCalHashes ? t('mobile.mem.hideHash') : t('mobile.mem.viewHash')}
        </button>
        {showCalHashes && <div className="kv-list" style={{ marginTop: 6 }}>
          {calResult.identify && <div className="kv-stack">
            <span>{t('mem.calIdentify')}</span>
            <code className="m-hash">{calResult.identify.ascii}</code>
          </div>}
          {(calResult.partitions || []).map(part => <div key={part.id} className="kv-stack">
            <span>{part.file}</span>
            <code className="m-hash">{part.sha256}</code>
          </div>)}
        </div>}
      </div>}

      {!connected ? (
        <button id="memConnectBtn" type="button" className="primary-btn" style={{ marginTop: 14 }} disabled={busy} onClick={() => onOpenConnect?.()}>
          <UsbOutlined />{t('mobile.mem.connectFirst')}
        </button>
      ) : (
        <button
          id="btnDumpCalibration"
          type="button"
          className="primary-btn"
          style={{ marginTop: 14 }}
          disabled={!canDumpCalibration || busy}
          onClick={handleDumpCalibration}
        >
          <FolderOpenOutlined />{dumpingCal ? t('mobile.mem.backingUp') : t('mobile.mem.backupBtn')}
        </button>
      )}
    </div>

    {/* Quiet collapsible footer for advanced developer tools (RAM Dump + Scratch Scan) */}
    <div className="quiet-footer">
      <button
        id="btnToggleAdvancedMem"
        type="button"
        className="text-link"
        aria-expanded={showAdvanced}
        onClick={() => setShowAdvanced(v => !v)}
      >
        {showAdvanced ? t('mobile.mem.advOpen') : t('mobile.mem.advClosed')}
      </button>

      {showAdvanced && <div className="stack adv-box">
        {/* Advanced 1: Custom RAM Dump (.bin) */}
        <div id="memoryDumpCard" className="white-card">
          <div className="card-head">
            <div className="card-head__left">
              <strong>{t('mobile.mem.dumpTitle')}</strong>
              <button
                type="button"
                className="m-help-btn"
                aria-label={t('mem.dumpTitle')}
                onClick={() => setHelpTopic('dump')}
              >
                <QuestionCircleOutlined />
              </button>
            </div>
            <span className="m-pill">{t('mem.dumpTag')}</span>
          </div>

          <div className="m-form">
            <label className="m-field">
              <span>{t('mem.dumpPresetLabel')}</span>
              <select
                id="dumpPresetSelect"
                value={presetId}
                disabled={busy}
                onChange={event => selectPreset(event.target.value)}
              >
                {DUMP_PRESETS.map(p => <option key={p.id} value={p.id}>{t(`mem.preset.${p.id}`)}</option>)}
              </select>
            </label>

            <div className="m-field-row">
              <label className="m-field">
                <span>{t('mem.dumpStartLabel')}</span>
                <input
                  id="dumpStartInput"
                  type="text"
                  value={startHex}
                  disabled={busy}
                  placeholder="0x862E0000"
                  onChange={event => { setStartHex(event.target.value); setPresetId('custom'); }}
                />
              </label>
              <label className="m-field">
                <span>{t('mem.dumpLengthLabel')}</span>
                <input
                  id="dumpLengthInput"
                  type="number"
                  min={1}
                  max={MAX_DUMP_KIB}
                  step={128}
                  value={lengthKib}
                  disabled={busy}
                  onChange={event => { setLengthKib(event.target.value); setPresetId('custom'); }}
                />
              </label>
            </div>
          </div>

          {!parsedRange.ok && <div className="notice-bar is-warn" role="alert" style={{ marginTop: 10 }}>
            <WarningOutlined />
            <span>{parsedRange.error}</span>
          </div>}

          {dumpingMem && <div className="progress-card" role="status" style={{ marginTop: 12 }}>
            <div className="progress-card__head">
              <span>{t('mem.dumpProgressTitle')}</span>
              <span>{dumpPct}%</span>
            </div>
            <div className="progress-track"><div style={{ width: `${dumpPct}%` }} /></div>
          </div>}

          {dumpFeedback && <div className={'notice-bar ' + (dumpFeedback.ok ? 'is-ok' : 'is-error')} role="status" style={{ marginTop: 12 }}>
            {dumpFeedback.ok ? <CheckCircleFilled /> : <WarningOutlined />}
            <span>{dumpFeedback.text}</span>
          </div>}

          {dumpResult && <div className="kv-list" style={{ marginTop: 10 }}>
            <div><span>{t('mem.dumpSavedPath')}</span><strong className="m-wrap">{dumpResult.fileName || dumpResult.path || '—'}</strong></div>
            <div className="kv-stack">
              <span>SHA-256</span>
              <code className="m-hash">{dumpResult.sha256}</code>
            </div>
          </div>}

          <button
            id="btnDumpMemory"
            type="button"
            className="ghost-btn"
            style={{ marginTop: 12 }}
            disabled={!connected || busy || !parsedRange.ok}
            onClick={handleDumpMemory}
          >
            <DownloadOutlined />{dumpingMem ? t('mem.dumpProgressTitle') : t('mobile.mem.dumpBtn')}
          </button>
        </div>

        {/* Advanced 2: Scratch RAM Scan */}
        <div className="white-card">
          <div className="card-head">
            <strong>{t('mobile.mem.scanTitle')}</strong>
            <span className="muted-tag">{map ? `${Math.floor(stats.totalFree / BLOCK).toLocaleString()} KiB` : t('mobile.mem.notScanned')}</span>
          </div>

          <div className="kv-list">
            <div><span>{t('mobile.mem.freeSpace')}</span><strong>{map ? `${Math.floor(stats.totalFree / BLOCK).toLocaleString()} KiB` : '—'}</strong></div>
            <div><span>{t('mobile.mem.usedSpace')}</span><strong>{`${Math.floor(stats.used / BLOCK).toLocaleString()} KiB`}</strong></div>
          </div>

          {displayMap && <div id="memoryMap" className="m-mem-bar" role="img" aria-label="RAM Scratch Map">
            {displayMap.runs.map(item => <div
              key={item.start}
              style={{ width: `${(Number(item.end) - Number(item.start)) / map.length * 100}%`, background: barColors[item.kind] || '#cbd5e1' }}
            />)}
          </div>}

          {scanning && <div className="progress-card" role="status" style={{ marginTop: 10 }}>
            <div className="progress-card__head">
              <span>{t('mobile.mem.scanTitle')}</span>
              <span>{dumpPct}%</span>
            </div>
            <div className="progress-track"><div style={{ width: `${dumpPct}%` }} /></div>
          </div>}

          {scanFeedback && <div className={'notice-bar ' + (scanFeedback.ok ? 'is-ok' : 'is-error')} role="status" style={{ marginTop: 10 }}>
            {scanFeedback.ok ? <CheckCircleFilled /> : <WarningOutlined />}
            <span>{scanFeedback.text}</span>
          </div>}

          <div className="btn-row" style={{ marginTop: 12 }}>
            <button id="scanMemory" type="button" className="ghost-btn is-compact" disabled={!ready || busy} onClick={handleScanMemory}>
              <ScanOutlined />{t('mobile.mem.scanBtn')}
            </button>
            <button id="exportMemory" type="button" className="ghost-btn is-compact" disabled={!map || busy} onClick={handleExportMemory}>
              <DownloadOutlined />{t('mobile.mem.exportJson')}
            </button>
          </div>
        </div>
      </div>}
    </div>

    {/* Tap-to-open Help Modal */}
    {helpTopic && <div className="m-help-overlay" role="dialog" aria-modal="true" onClick={() => setHelpTopic(null)}>
      <div className="m-help-sheet" onClick={e => e.stopPropagation()}>
        <div className="m-help-sheet__head">
          <strong>{helpTopic === 'cal' ? t('mem.calTitle') : t('mem.dumpTitle')}</strong>
          <button type="button" className="m-help-close" aria-label={t('lut.done')} onClick={() => setHelpTopic(null)}>
            <CloseOutlined />
          </button>
        </div>

        {helpTopic === 'cal' ? (
          <>
            <p className="m-subcopy">{t('mem.readOnlyDesc')}</p>
            <div className="m-part-list">
              {CALIBRATION_INFO.map(item => <div key={item.key} className="m-part-row">
                <div className="m-part-row__top">
                  <code className="m-mono">{item.name}</code>
                  <span>{item.addr} · {item.size}</span>
                </div>
                <small>{t(`mem.calDesc.${item.key}`)}</small>
              </div>)}
            </div>
          </>
        ) : (
          <div className="m-help-body">
            <p>{t('mem.readOnlyDesc')}</p>
            <p>{t('mem.errRange')}</p>
          </div>
        )}

        <button type="button" className="primary-btn" style={{ marginTop: 16 }} onClick={() => setHelpTopic(null)}>
          {t('lut.done')}
        </button>
      </div>
    </div>}
  </section>;
}
