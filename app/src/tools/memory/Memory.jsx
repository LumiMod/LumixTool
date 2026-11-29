import { useMemo, useState } from 'react';
import {
  Alert, Button, Card, Descriptions, Empty, Flex, Input, InputNumber,
  Progress, Select, Space, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import { DownloadOutlined, FolderOpenOutlined, SafetyCertificateOutlined, ScanOutlined } from '@ant-design/icons';
import { BLOCK, END, KINDS, START, hexAddress, liveRegions, markRange, memoryStats } from '../../../memory.mjs';

const { Text, Paragraph } = Typography;
const names = { 'free-0x55': '空闲（0x55）', lumixtool: 'LumixTool', data: '其他数据', zero: '全零' };

const DRAM_START = 0x80000000;
const DRAM_END = 0xA0000000;
const MAX_DUMP_KIB = 64 * 1024;

const DUMP_PRESETS = [
  { id: 'eep-adj',    label: '工厂校准区 eep_adj（传感器 / 机身校准 · 128 KiB）',  start: 0x862E0000, kib: 128,   file: 'DC-S5-eep_adj-0x862E0000.bin' },
  { id: 'eep-fix',    label: '工厂固定区 eep_fix（机型 / 固定参数 · 128 KiB）',     start: 0x86300000, kib: 128,   file: 'DC-S5-eep_fix-0x86300000.bin' },
  { id: 'eeprom-all', label: '全部 EEPROM / 校准区镜像（4 分区合集 · 512 KiB）',    start: 0x862A0000, kib: 512,   file: 'DC-S5-eeprom_all-0x862A0000-512KiB.bin' },
  { id: 'eep-ow',     label: '用户覆写区 eep_ow_a + eep_ow_b（256 KiB）',          start: 0x862A0000, kib: 256,   file: 'DC-S5-eep_ow-0x862A0000-256KiB.bin' },
  { id: 'boot',       label: '低端引导区 loader3 / zboot / DTB（2 MiB）',          start: 0x80000000, kib: 2048,  file: 'DC-S5-boot-0x80000000-2MiB.bin' },
  { id: 'scratch',    label: 'LumixTool 音效暂存区（8 MiB）',                       start: 0x8F000000, kib: 8192,  file: 'DC-S5-scratch-0x8F000000-8MiB.bin' },
  { id: 'program',    label: '主程序运行时 RAM · 03_program（15.90 MiB）',          start: 0x86280000, kib: 16284, file: 'DC-S5-program-0x86280000.bin' },
  { id: 'postboot',   label: '扩展程序 RAM · postboot1~5（13.50 MiB）',             start: 0x87267000, kib: 13824, file: 'DC-S5-postboot-0x87267000.bin' },
  { id: 'rootfs',     label: 'Linux rootfs1 + rootfs2（13 MiB）',                   start: 0x83100000, kib: 13312, file: 'DC-S5-rootfs-0x83100000-13MiB.bin' },
  { id: 'custom',     label: '自定义物理地址范围…',                                 start: null,       kib: null,  file: '' },
];

const CALIBRATION_INFO = [
  { key: 'eep_ow_a', name: 'eep_ow_a', addr: '0x862A0000', size: '128 KiB', desc: '用户覆写 EEPROM A（实时机身配置、LUT 槽位）' },
  { key: 'eep_ow_b', name: 'eep_ow_b', addr: '0x862C0000', size: '128 KiB', desc: '用户覆写 EEPROM B（备份副本）' },
  { key: 'eep_adj',  name: 'eep_adj',  addr: '0x862E0000', size: '128 KiB', desc: '工厂传感器 / 白平衡 / IBIS 机身校准区（单机唯一）' },
  { key: 'eep_fix',  name: 'eep_fix',  addr: '0x86300000', size: '128 KiB', desc: '工厂固定参数区（机型标识、功能位、固定校准表）' },
];

function parseHexAddress(text) {
  const trimmed = String(text || '').trim();
  if (!/^(0x)?[0-9a-fA-F]{1,8}$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed.replace(/^0x/i, ''), 16);
  return Number.isSafeInteger(value) ? value : null;
}

function estimateSeconds(kib) {
  const sec = Math.max(1, Math.round(kib * 0.004));
  return sec >= 60 ? `约 ${(sec / 60).toFixed(1)} 分钟` : `约 ${sec} 秒`;
}

export default function Memory({ device }) {
  const { token } = theme.useToken();
  const [feedback, setFeedback] = useState(null);
  const [exporting, setExporting] = useState(false);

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
    if (start === null) return { ok: false, error: '起始地址格式无效，请输入十六进制地址（如 0x862E0000）。' };
    if (start % BLOCK !== 0) return { ok: false, error: '起始地址必须按 1 KiB (0x400) 对齐。' };
    if (!Number.isInteger(kib) || kib < 1 || kib > MAX_DUMP_KIB) {
      return { ok: false, error: `读取长度必须为 1–${MAX_DUMP_KIB.toLocaleString()} KiB（最大 64 MiB）的整数。` };
    }
    const length = kib * BLOCK;
    if (start < DRAM_START || start + length > DRAM_END) {
      return { ok: false, error: '地址范围必须完整位于物理 DRAM 区间 0x80000000–0xA0000000 内。' };
    }
    return { ok: true, start, length, end: start + length, kib };
  }, [startHex, lengthKib]);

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
    if (!api?.dumpCalibration) return;
    setCalFeedback(null);
    try {
      const result = await device.runOperation({
        tool: 'memory-cal',
        label: '正在备份设备校准区（只读 512 KiB）',
        execute: () => api.dumpCalibration(),
      });
      if (result?.canceled) return;
      if (result?.ok) {
        setCalResult(result);
        setCalFeedback({ ok: true, text: `设备校准区备份完成（512 KiB，耗时 ${(result.elapsedMs / 1000).toFixed(2)}s），已生成 4 个独立分区文件与 SHA-256 清单。` });
      } else {
        setCalFeedback({ ok: false, text: result?.error || '备份失败，请检查相机连接后重试。' });
      }
    } catch (error) {
      setCalFeedback({ ok: false, text: error.message || String(error) });
    }
  }

  async function runDumpMemory() {
    if (!api?.dumpMemory || !parsedRange.ok) return;
    setDumpFeedback(null);
    const preset = DUMP_PRESETS.find(item => item.id === presetId);
    const suggestedName = preset?.file || `DC-S5-ram-${hexAddress(parsedRange.start)}-${parsedRange.kib}KiB.bin`;
    try {
      const result = await device.runOperation({
        tool: 'memory-dump',
        label: `正在导出内存 Dump (${parsedRange.kib.toLocaleString()} KiB)`,
        execute: () => api.dumpMemory({
          start: parsedRange.start,
          length: parsedRange.length,
          suggestedName,
        }),
      });
      if (result?.canceled) return;
      if (result?.ok) {
        setDumpResult(result);
        setDumpFeedback({ ok: true, text: `RAM Dump 导出完成（${(result.length / 1024).toLocaleString()} KiB，耗时 ${(result.elapsedMs / 1000).toFixed(2)}s）。` });
      } else {
        setDumpFeedback({ ok: false, text: result?.error || '导出失败，请检查相机连接后重试。' });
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
    { title: '分区', dataIndex: 'name', render: value => <Text code>{value}</Text> },
    { title: 'RAM 物理地址', dataIndex: 'addr', render: value => <Text code>{value}</Text> },
    { title: '大小', dataIndex: 'size' },
    { title: '用途说明', dataIndex: 'desc' },
  ];

  const dumpPct = progress?.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  return <Space orientation="vertical" size="large" className="full-width">
    <Alert showIcon type="info" title="只读诊断，不会写入相机" description="所有扫描、校准区备份与 RAM Dump 均只通过服务模式 0x5C / 0x38 只读读取，不会写入或修改相机内存与 NAND。" />

    {/* 1. Device Calibration / EEPROM One-Click Backup */}
    <Card
      id="calibrationDumpCard"
      title={<Space><SafetyCertificateOutlined /><span>设备校准区 / EEPROM 一键备份</span><Tag color="blue">DC-S5 2.9 · 512 KiB</Tag></Space>}
      extra={<Button
        id="btnDumpCalibration"
        type="primary"
        icon={<FolderOpenOutlined />}
        disabled={!canRead || locked || exporting}
        loading={!!dumpingCal}
        onClick={runDumpCalibration}
      >一键备份全部校准区（512 KiB）</Button>}
    >
      <Paragraph type="secondary" style={{ marginTop: 0 }}>
        每台相机的工厂校准区（<Text code>eep_adj</Text>）与固定参数区（<Text code>eep_fix</Text>）包含本机独有的传感器/白平衡/IBIS 校准与硬件标识。点击备份将读取 RAM 镜像 <Text code>0x862A0000–0x86320000</Text>（约 1.5–2.5 秒），自动保存合并文件、4 个独立分区 <Text code>.bin</Text>、服务识别信息与 <Text code>manifest.json</Text>（含 SHA-256）。
      </Paragraph>
      <Table
        rowKey="key"
        columns={calColumns}
        dataSource={CALIBRATION_INFO}
        size="small"
        pagination={false}
      />
      {dumpingCal && <div role="status" style={{ marginTop: 14 }}>
        <Text>正在只读备份设备校准区 / EEPROM…</Text>
        <Progress percent={dumpPct} status="active" />
        <Text type="secondary">{(progress?.done || 0).toLocaleString()} / {(progress?.total || 512).toLocaleString()} KiB</Text>
      </div>}
      {calFeedback && <Alert style={{ marginTop: 14 }} showIcon type={calFeedback.ok ? 'success' : 'error'} title={calFeedback.text} />}
      {calResult && <Descriptions column={1} size="small" bordered style={{ marginTop: 14 }} items={[
        { key: 'dir', label: '备份目录', children: <Text code copyable className="break-text">{calResult.dir}</Text> },
        ...(calResult.identify ? [{ key: 'id', label: '0x38 设备识别', children: <Text code className="break-text">{calResult.identify.ascii} ({calResult.identify.hex})</Text> }] : []),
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
      title={<Space><DownloadOutlined /><span>相机内存（RAM）Dump</span><Tag>只读 · 0x5C</Tag></Space>}
      extra={<Button
        id="btnDumpMemory"
        type="primary"
        icon={<DownloadOutlined />}
        disabled={!canRead || locked || exporting || !parsedRange.ok}
        loading={!!dumpingMem}
        onClick={runDumpMemory}
      >导出 RAM Dump (.bin)</Button>}
    >
      <Space orientation="vertical" size="middle" className="full-width">
        <Flex gap={12} wrap align="center">
          <div style={{ flex: '2 1 320px' }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>快捷区域预设</Text>
            <Select
              id="dumpPresetSelect"
              className="full-width"
              value={presetId}
              disabled={locked || exporting}
              onChange={selectPreset}
              options={DUMP_PRESETS.map(p => ({ value: p.id, label: p.label }))}
            />
          </div>
          <div style={{ flex: '1 1 170px' }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>起始物理地址（Hex）</Text>
            <Input
              id="dumpStartInput"
              value={startHex}
              disabled={locked || exporting}
              placeholder="0x862E0000"
              onChange={event => { setStartHex(event.target.value); setPresetId('custom'); }}
            />
          </div>
          <div style={{ flex: '1 1 150px' }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>读取长度（KiB）</Text>
            <InputNumber
              id="dumpLengthInput"
              className="full-width"
              min={1}
              max={MAX_DUMP_KIB}
              step={128}
              value={lengthKib}
              disabled={locked || exporting}
              onChange={value => { setLengthKib(value ?? 1); setPresetId('custom'); }}
            />
          </div>
        </Flex>

        {parsedRange.ok ? (
          <Text type="secondary">
            读取区间：<Text code>{hexAddress(parsedRange.start)}</Text> – <Text code>{hexAddress(parsedRange.end)}</Text>
            {' '}（{parsedRange.kib.toLocaleString()} KiB / {(parsedRange.length / 1048576).toFixed(2)} MiB，实机 {estimateSeconds(parsedRange.kib)}；导出大于 4 MiB 时请轻触相机屏幕防止自动休眠）
          </Text>
        ) : (
          <Alert type="warning" showIcon title={parsedRange.error} />
        )}

        {dumpingMem && <div role="status">
          <Text>正在只读导出相机 RAM…</Text>
          <Progress percent={dumpPct} status="active" />
          <Text type="secondary">{(progress?.done || 0).toLocaleString()} / {(progress?.total || parsedRange.kib || 1).toLocaleString()} KiB</Text>
        </div>}

        {dumpFeedback && <Alert showIcon type={dumpFeedback.ok ? 'success' : 'error'} title={dumpFeedback.text} />}

        {dumpResult && <Descriptions column={2} size="small" bordered items={[
          { key: 'path', label: '已保存文件', span: 2, children: <Text code copyable className="break-text">{dumpResult.path}</Text> },
          { key: 'range', label: '地址区间', children: <Text code>{dumpResult.start} – {dumpResult.end}</Text> },
          { key: 'size', label: '文件大小', children: `${dumpResult.length.toLocaleString()} B (${(dumpResult.length / 1024).toLocaleString()} KiB)` },
          { key: 'sha', label: 'SHA-256', span: 2, children: <Text code copyable className="break-text">{dumpResult.sha256}</Text> },
        ]} />}
      </Space>
    </Card>

    {/* 3. Existing Scratch RAM Scanner */}
    <Card title="内存扫描（暂存区）" extra={<Space>
      <Button id="scanMemory" type="primary" icon={<ScanOutlined />} disabled={!ready || locked || exporting} loading={!!scanning} onClick={scan}>扫描内存</Button>
      <Button id="exportMemory" icon={<DownloadOutlined />} disabled={!map || locked || exporting} loading={exporting} onClick={exportMap}>导出 JSON</Button>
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
