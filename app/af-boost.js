const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const CDNN_MAGIC = 0x4E4E4443; // "CDNN"
const CDNN_MODEL_BYTES = 4 * 1024 * 1024;
const CDNN_MAX_VER_FIELD = 0x01D08000;
const S5P1_MAGIC = 0x31503553; // "S5P1"
const S5P1_ABI_MAJOR = 2;

const ANCHORS_ENHANCED = Buffer.alloc(20);
[0.75, 1.5, 3.0, 7.0, 16.0].forEach((v, i) => ANCHORS_ENHANCED.writeFloatLE(v, i * 4));

const ANCHORS_STOCK = Buffer.alloc(20);
[3.0, 6.0, 9.0, 16.0, 32.0].forEach((v, i) => ANCHORS_STOCK.writeFloatLE(v, i * 4));

const KNOWN_MODELS = {
  ed9fcb3a97f5992cd9e0b9369baad961c09b0f61b2ccc0700f8389be88ec6e56: 'V4 Ultimate 6-Class (全能人像之王)',
  a9b1c6792b0d87be727a40ce3f470675e4547eb60a1d4e10f349d8e917ff2002: 'V3 Final Portrait (人像眼控终极版)',
  d74e1f38fa7ce7a40ed49e6ffc3fd65bae70ae77eb9d37add2f896abc52897d6: 'Stock DC-S5 V2.9 hm_d_nw (原厂6类)',
  b510989f1e12fd1e6a2efbc5306b125289cb796c48e5ffefe7e4d4ce26390a50: 'Stock DC-S5 V2.9 hm_d_nw_sng (原厂人像)',
};

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function inspectCdnnBuffer(buf, expectedClasses = null) {
  if (!Buffer.isBuffer(buf)) return { ok: false, error: '无效的缓冲区。' };
  if (buf.length !== CDNN_MODEL_BYTES) {
    return {
      ok: false,
      error: `模型体积必须为精确 4 MiB (${CDNN_MODEL_BYTES} B)，当前为 ${buf.length} B。`,
    };
  }
  const magic = buf.readUInt32LE(0);
  if (magic !== CDNN_MAGIC) {
    return {
      ok: false,
      error: `魔数不匹配：期望 "CDNN" (0x4E4E4443)，当前为 0x${magic.toString(16).toUpperCase()}。`,
    };
  }
  const verField = buf.readUInt32LE(12);
  if (verField > CDNN_MAX_VER_FIELD) {
    return {
      ok: false,
      error: `模型头部版本/长度字段越界 (0x${verField.toString(16)})。`,
    };
  }
  const classCount = buf.readUInt16LE(16);
  if (classCount !== 6 && classCount !== 2) {
    return {
      ok: false,
      error: `不支持的类别数 (${classCount})，DC-S5 仅支持 6 类 (hm_d_nw) 或 2 类 (hm_d_nw_sng)。`,
    };
  }
  if (expectedClasses !== null && classCount !== expectedClasses) {
    return {
      ok: false,
      error: `模型槽位不匹配：期望 ${expectedClasses} 类模型，当前文件为 ${classCount} 类模型。`,
    };
  }

  const enhancedOff = buf.indexOf(ANCHORS_ENHANCED);
  const stockOff = buf.indexOf(ANCHORS_STOCK);
  let anchorProfile = 'custom';
  let anchors = null;
  if (enhancedOff >= 0) {
    anchorProfile = 'enhanced';
    anchors = [0.75, 1.5, 3.0, 7.0, 16.0];
  } else if (stockOff >= 0) {
    anchorProfile = 'stock';
    anchors = [3.0, 6.0, 9.0, 16.0, 32.0];
  }

  const sha256 = sha256Buffer(buf);
  return {
    ok: true,
    size: buf.length,
    classCount,
    slot: classCount === 6 ? 'multi' : 'portrait',
    targetFilename: classCount === 6 ? 'HM_D_NW.BIN' : 'HM_SNG.BIN',
    anchorProfile,
    anchors,
    sha256,
    knownName: KNOWN_MODELS[sha256] || (anchorProfile === 'enhanced' ? 'Custom Enhanced CDNN' : 'Custom CDNN'),
  };
}

function inspectCdnnModel(filePath, expectedClasses = null) {
  if (typeof filePath !== 'string' || !filePath) return { ok: false, error: '未选择模型文件。' };
  if (!fs.existsSync(filePath)) return { ok: false, error: `文件不存在：${filePath}` };
  const buf = fs.readFileSync(filePath);
  const info = inspectCdnnBuffer(buf, expectedClasses);
  return { ...info, path: filePath, name: path.basename(filePath) };
}

function inspectS5pBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 32) {
    return { ok: false, error: '插件文件过小，不是有效的 .s5p 文件。' };
  }
  const magic = buf.readUInt32LE(0);
  if (magic !== S5P1_MAGIC) {
    return { ok: false, error: `插件魔数无效：期望 "S5P1"，当前 0x${magic.toString(16).toUpperCase()}。` };
  }
  const abiMajor = buf.readUInt32LE(4);
  if (abiMajor !== S5P1_ABI_MAJOR) {
    return { ok: false, error: `插件 ABI 版本不匹配：期望 v${S5P1_ABI_MAJOR}，当前 v${abiMajor}。` };
  }
  const entryOff = buf.readUInt32LE(8);
  const payloadSize = buf.readUInt32LE(12);
  const bssSize = buf.readUInt32LE(16);
  const relocCount = buf.readUInt32LE(20);
  const expectedCrc = buf.readUInt32LE(24);
  const expectedTotal = 32 + payloadSize + relocCount * 4;
  if (buf.length !== expectedTotal) {
    return { ok: false, error: `插件长度异常：头部声明 ${expectedTotal} B，实际 ${buf.length} B。` };
  }
  const actualCrc = zlib.crc32(buf.subarray(32)) >>> 0;
  if (actualCrc !== expectedCrc) {
    return {
      ok: false,
      error: `插件 CRC32 校验失败：期望 0x${expectedCrc.toString(16)}，实际 0x${actualCrc.toString(16)}。`,
    };
  }
  return {
    ok: true,
    abiMajor,
    entryOff,
    payloadSize,
    bssSize,
    relocCount,
    crc32: `0x${actualCrc.toString(16).toUpperCase().padStart(8, '0')}`,
    size: buf.length,
    sha256: sha256Buffer(buf),
  };
}

function inspectS5pPlugin(filePath) {
  if (typeof filePath !== 'string' || !filePath) return { ok: false, error: '未选择插件文件。' };
  if (!fs.existsSync(filePath)) return { ok: false, error: `插件文件不存在：${filePath}` };
  const buf = fs.readFileSync(filePath);
  const info = inspectS5pBuffer(buf);
  return { ...info, path: filePath, name: path.basename(filePath) };
}

function updateListTxtContent(existingText, pluginFilename = 'AF_BOOST.S5P', enable = true) {
  const lines = (existingText || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  const upperTarget = pluginFilename.toUpperCase();
  const filtered = lines.filter(l => l.toUpperCase() !== upperTarget);
  if (enable) filtered.push(upperTarget);
  return filtered.length ? `${filtered.join('\r\n')}\r\n` : '';
}

function copyAndVerify(srcPath, dstPath) {
  const srcBuf = fs.readFileSync(srcPath);
  const srcHash = sha256Buffer(srcBuf);
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  fs.writeFileSync(dstPath, srcBuf);
  const dstHash = sha256Buffer(fs.readFileSync(dstPath));
  if (srcHash !== dstHash) {
    throw new Error(`写入校验失败：${dstPath}`);
  }
  return { dstPath, bytes: srcBuf.length, sha256: dstHash };
}

function deployAfBoostToSd({ sdRoot, pluginPath, multiModelPath = null, sngModelPath = null, enableInListTxt = true }) {
  if (typeof sdRoot !== 'string' || !sdRoot || !fs.existsSync(sdRoot)) {
    return { ok: false, error: '请选择有效的 SD 卡根目录。' };
  }
  if (!fs.statSync(sdRoot).isDirectory()) {
    return { ok: false, error: '所选路径不是目录。' };
  }

  const pluginInfo = inspectS5pPlugin(pluginPath);
  if (!pluginInfo.ok) return { ok: false, error: `插件校验失败：${pluginInfo.error}` };

  let multiInfo = null;
  if (multiModelPath) {
    multiInfo = inspectCdnnModel(multiModelPath, 6);
    if (!multiInfo.ok) return { ok: false, error: `6类模型校验失败：${multiInfo.error}` };
  }

  let sngInfo = null;
  if (sngModelPath) {
    sngInfo = inspectCdnnModel(sngModelPath, 2);
    if (!sngInfo.ok) return { ok: false, error: `人像模型校验失败：${sngInfo.error}` };
  }

  if (!multiInfo && !sngInfo) {
    return { ok: false, error: '请至少选择一个 CDNN 模型文件（6类或人像）进行部署。' };
  }

  const modsDir = path.join(sdRoot, 'MODS');
  const afDir = path.join(modsDir, 'AF');
  fs.mkdirSync(afDir, { recursive: true });

  const written = [];
  written.push({ kind: 'plugin', ...copyAndVerify(pluginPath, path.join(modsDir, 'AF_BOOST.S5P')) });
  if (multiInfo) {
    written.push({ kind: 'multi', ...copyAndVerify(multiModelPath, path.join(afDir, 'HM_D_NW.BIN')) });
  }
  if (sngInfo) {
    written.push({ kind: 'portrait', ...copyAndVerify(sngModelPath, path.join(afDir, 'HM_SNG.BIN')) });
  }

  const listPath = path.join(modsDir, 'LIST.TXT');
  const existingList = fs.existsSync(listPath) ? fs.readFileSync(listPath, 'utf8') : '';
  const nextList = updateListTxtContent(existingList, 'AF_BOOST.S5P', enableInListTxt);
  fs.writeFileSync(listPath, nextList, 'utf8');

  return {
    ok: true,
    sdRoot,
    listPath,
    written,
    plugin: pluginInfo,
    multi: multiInfo,
    portrait: sngInfo,
  };
}

function removeAfBoostFromSd(sdRoot) {
  if (typeof sdRoot !== 'string' || !sdRoot || !fs.existsSync(sdRoot)) {
    return { ok: false, error: '请选择有效的 SD 卡根目录。' };
  }
  const modsDir = path.join(sdRoot, 'MODS');
  const afDir = path.join(modsDir, 'AF');
  const targets = [
    path.join(modsDir, 'AF_BOOST.S5P'),
    path.join(afDir, 'HM_D_NW.BIN'),
    path.join(afDir, 'HM_SNG.BIN'),
  ];
  const removed = [];
  for (const t of targets) {
    if (fs.existsSync(t)) {
      fs.unlinkSync(t);
      removed.push(t);
    }
  }
  const listPath = path.join(modsDir, 'LIST.TXT');
  if (fs.existsSync(listPath)) {
    const existing = fs.readFileSync(listPath, 'utf8');
    const updated = updateListTxtContent(existing, 'AF_BOOST.S5P', false);
    fs.writeFileSync(listPath, updated, 'utf8');
  }
  return { ok: true, sdRoot, removed };
}

function parseBenchCsv(text) {
  const lines = (text || '').trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return null;
  const headers = lines[0].split(',').map(s => s.trim());
  const values = lines[lines.length - 1].split(',').map(s => s.trim());
  const row = {};
  headers.forEach((h, i) => { row[h] = values[i] ?? ''; });
  return row;
}

function readSdBenchmarks(sdRoot) {
  if (typeof sdRoot !== 'string' || !sdRoot || !fs.existsSync(sdRoot)) {
    return { ok: false, error: '请选择有效的 SD 卡根目录。' };
  }
  const afDir = path.join(sdRoot, 'MODS', 'AF');
  const stPath = path.join(afDir, 'BENCH_ST.CSV');
  const usPath = path.join(afDir, 'BENCH_US.CSV');
  const cmpPath = path.join(afDir, 'COMPARE.TXT');
  return {
    ok: true,
    stock: fs.existsSync(stPath) ? parseBenchCsv(fs.readFileSync(stPath, 'utf8')) : null,
    ours: fs.existsSync(usPath) ? parseBenchCsv(fs.readFileSync(usPath, 'utf8')) : null,
    compareText: fs.existsSync(cmpPath) ? fs.readFileSync(cmpPath, 'utf8') : null,
    paths: { stock: stPath, ours: usPath, compare: cmpPath },
  };
}

function buildAfFeedbackReport({
  sdRoot,
  lens = '',
  scene = '',
  issueType = '综合体验',
  rating = 5,
  notes = '',
  outPath = null,
} = {}) {
  const bench = readSdBenchmarks(sdRoot);
  if (!bench.ok) return bench;

  const modsDir = path.join(sdRoot, 'MODS');
  const afDir = path.join(modsDir, 'AF');
  const pluginInfo = fs.existsSync(path.join(modsDir, 'AF_BOOST.S5P'))
    ? inspectS5pPlugin(path.join(modsDir, 'AF_BOOST.S5P'))
    : null;
  const multiInfo = fs.existsSync(path.join(afDir, 'HM_D_NW.BIN'))
    ? inspectCdnnModel(path.join(afDir, 'HM_D_NW.BIN'), 6)
    : null;
  const sngInfo = fs.existsSync(path.join(afDir, 'HM_SNG.BIN'))
    ? inspectCdnnModel(path.join(afDir, 'HM_SNG.BIN'), 2)
    : null;

  const st = bench.stock;
  const us = bench.ours;
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const lines = [
    '# DC-S5 对焦增强实机反馈报告 (AF Boost Feedback)',
    '',
    `- **生成时间**: ${now}`,
    `- **镜头型号**: ${lens || '未填写'}`,
    `- **测试场景**: ${scene || '未填写'}`,
    `- **反馈类别**: ${issueType || '综合体验'}`,
    `- **主观评分**: ${rating}/5`,
    `- **补充说明**: ${notes || '无'}`,
    '',
    '## 1. 固件与模型环境指纹',
    `- **插件 (AF_BOOST.S5P)**: ${pluginInfo?.ok ? `CRC32 ${pluginInfo.crc32} · ${pluginInfo.size} B · SHA256 ${pluginInfo.sha256.slice(0, 12)}` : '未检测到'}`,
    `- **6类模型 (HM_D_NW.BIN)**: ${multiInfo?.ok ? `${multiInfo.knownName} · Anchors ${JSON.stringify(multiInfo.anchors)} · SHA256 ${multiInfo.sha256.slice(0, 12)}` : '未检测到'}`,
    `- **人像模型 (HM_SNG.BIN)**: ${sngInfo?.ok ? `${sngInfo.knownName} · Anchors ${JSON.stringify(sngInfo.anchors)} · SHA256 ${sngInfo.sha256.slice(0, 12)}` : '未检测到'}`,
    '',
    '## 2. 机内实测双文件量化对比（BENCH_ST.CSV vs BENCH_US.CSV）',
    '| 指标 | 原厂基线 (BENCH_ST) | 终极增强 (BENCH_US) |',
    '|---|---:|---:|',
    `| DRAM 硬件指纹 | ${st?.dram_anchor ?? '-'} | ${us?.dram_anchor ?? '-'} |`,
    `| 统计帧数 | ${st?.frames ?? '-'} | ${us?.frames ?? '-'} |`,
    `| 主体检出率 | ${st ? `${st.det_pct}%` : '-'} | ${us ? `${us.det_pct}%` : '-'} |`,
    `| 眼控锁定率 | ${st ? `${st.eye_pct}%` : '-'} | ${us ? `${us.eye_pct}%` : '-'} |`,
    `| 平均置信度 | ${st ? `${st.conf_pct}%` : '-'} | ${us ? `${us.conf_pct}%` : '-'} |`,
    `| 中心抖动 (px) | ${st?.center_jitter_px ?? '-'} | ${us?.center_jitter_px ?? '-'} |`,
    `| 框体呼吸 (px) | ${st?.roi_breath_px ?? '-'} | ${us?.roi_breath_px ?? '-'} |`,
    `| 突发丢框 / 补框救回 | ${st ? `${st.dropouts} / ${st.coast_rescues}` : '-'} | ${us ? `${us.dropouts} / ${us.coast_rescues}` : '-'} |`,
    `| DFD 拉风箱反转次数 | ${st?.dfd_reversals ?? '-'} | ${us?.dfd_reversals ?? '-'} |`,
    `| 平均 / 最快合焦耗时 (ms) | ${st ? `${st.lock_avg_ms} / ${st.lock_min_ms}` : '-'} | ${us ? `${us.lock_avg_ms} / ${us.lock_min_ms}` : '-'} |`,
    `| DSP 推理延迟 (ms) / FPS | ${st ? `${st.dsp_avg_ms} ms / ${st.fps}` : '-'} | ${us ? `${us.dsp_avg_ms} ms / ${us.fps}` : '-'} |`,
    '',
  ];
  const markdown = lines.join('\n');
  const targetPath = outPath || path.join(afDir, 'FEEDBACK.MD');
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, markdown, 'utf8');
  return { ok: true, path: targetPath, markdown, stock: st, ours: us };
}

module.exports = {
  CDNN_MAGIC,
  CDNN_MODEL_BYTES,
  S5P1_MAGIC,
  S5P1_ABI_MAJOR,
  KNOWN_MODELS,
  inspectCdnnBuffer,
  inspectCdnnModel,
  inspectS5pBuffer,
  inspectS5pPlugin,
  updateListTxtContent,
  deployAfBoostToSd,
  removeAfBoostFromSd,
  parseBenchCsv,
  readSdBenchmarks,
  buildAfFeedbackReport,
};
