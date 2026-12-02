const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const {
  CDNN_MAGIC,
  CDNN_MODEL_BYTES,
  S5P1_MAGIC,
  S5P1_ABI_MAJOR,
  inspectCdnnBuffer,
  inspectS5pBuffer,
  updateListTxtContent,
  deployAfBoostToSd,
  removeAfBoostFromSd,
  readSdBenchmarks,
  buildAfFeedbackReport,
} = require('../af-boost');

function makeFakeCdnn(classCount, enhanced = true) {
  const buf = Buffer.alloc(CDNN_MODEL_BYTES, 0);
  buf.writeUInt32LE(CDNN_MAGIC, 0);
  buf.writeUInt32LE(0x00100000, 12);
  buf.writeUInt16LE(classCount, 16);
  const anchors = enhanced ? [0.75, 1.5, 3.0, 7.0, 16.0] : [3.0, 6.0, 9.0, 16.0, 32.0];
  anchors.forEach((v, i) => buf.writeFloatLE(v, 0x1000 + i * 4));
  return buf;
}

function makeFakeS5p(payloadBytes = 64, relocCount = 2) {
  const payload = Buffer.alloc(payloadBytes, 0xAB);
  const relocs = Buffer.alloc(relocCount * 4, 0);
  const body = Buffer.concat([payload, relocs]);
  const crc = zlib.crc32(body) >>> 0;
  const hdr = Buffer.alloc(32, 0);
  hdr.writeUInt32LE(S5P1_MAGIC, 0);
  hdr.writeUInt32LE(S5P1_ABI_MAJOR, 4);
  hdr.writeUInt32LE(0x01, 8);
  hdr.writeUInt32LE(payloadBytes, 12);
  hdr.writeUInt32LE(512, 16);
  hdr.writeUInt32LE(relocCount, 20);
  hdr.writeUInt32LE(crc, 24);
  return Buffer.concat([hdr, body]);
}

test('inspectCdnnBuffer detects enhanced 6-class & stock 2-class models and rejects invalid inputs', () => {
  const m6 = inspectCdnnBuffer(makeFakeCdnn(6, true), 6);
  assert.equal(m6.ok, true);
  assert.equal(m6.slot, 'multi');
  assert.equal(m6.anchorProfile, 'enhanced');
  assert.deepEqual(m6.anchors, [0.75, 1.5, 3.0, 7.0, 16.0]);

  const m2 = inspectCdnnBuffer(makeFakeCdnn(2, false), 2);
  assert.equal(m2.ok, true);
  assert.equal(m2.slot, 'portrait');
  assert.equal(m2.anchorProfile, 'stock');

  const wrongSlot = inspectCdnnBuffer(makeFakeCdnn(2, true), 6);
  assert.equal(wrongSlot.ok, false);

  const badSize = inspectCdnnBuffer(Buffer.alloc(1024));
  assert.equal(badSize.ok, false);
});

test('inspectS5pBuffer validates S5P1 header and CRC32', () => {
  const good = makeFakeS5p();
  const res = inspectS5pBuffer(good);
  assert.equal(res.ok, true);
  assert.equal(res.abiMajor, 2);

  const corrupted = Buffer.from(good);
  corrupted[40] ^= 0xFF;
  assert.equal(inspectS5pBuffer(corrupted).ok, false);
});

test('updateListTxtContent preserves existing plugins and avoids duplicates', () => {
  const first = updateListTxtContent('LUT17.S5P\r\nV_PATCH.S5P\r\n', 'AF_BOOST.S5P', true);
  assert.equal(first, 'LUT17.S5P\r\nV_PATCH.S5P\r\nAF_BOOST.S5P\r\n');

  const idempotent = updateListTxtContent(first, 'af_boost.s5p', true);
  assert.equal(idempotent, 'LUT17.S5P\r\nV_PATCH.S5P\r\nAF_BOOST.S5P\r\n');

  const removed = updateListTxtContent(idempotent, 'AF_BOOST.S5P', false);
  assert.equal(removed, 'LUT17.S5P\r\nV_PATCH.S5P\r\n');
});

test('deployAfBoostToSd and removeAfBoostFromSd perform full SHA-256 verified roundtrip', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumix-af-boost-'));
  try {
    const srcDir = path.join(tmp, 'src');
    const sdDir = path.join(tmp, 'sd');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(path.join(sdDir, 'MODS'), { recursive: true });
    fs.writeFileSync(path.join(sdDir, 'MODS', 'LIST.TXT'), 'LUT17.S5P\r\n', 'utf8');

    const pluginPath = path.join(srcDir, 'af_boost.s5p');
    const multiPath = path.join(srcDir, 'hm_d_nw.bin');
    const sngPath = path.join(srcDir, 'hm_d_nw_sng.bin');
    fs.writeFileSync(pluginPath, makeFakeS5p());
    fs.writeFileSync(multiPath, makeFakeCdnn(6, true));
    fs.writeFileSync(sngPath, makeFakeCdnn(2, true));

    const dep = deployAfBoostToSd({
      sdRoot: sdDir,
      pluginPath,
      multiModelPath: multiPath,
      sngModelPath: sngPath,
      enableInListTxt: true,
    });
    assert.equal(dep.ok, true);
    assert.equal(dep.written.length, 3);
    assert.equal(fs.existsSync(path.join(sdDir, 'MODS', 'AF_BOOST.S5P')), true);
    assert.equal(fs.existsSync(path.join(sdDir, 'MODS', 'AF', 'HM_D_NW.BIN')), true);
    assert.equal(fs.existsSync(path.join(sdDir, 'MODS', 'AF', 'HM_SNG.BIN')), true);
    assert.equal(
      fs.readFileSync(path.join(sdDir, 'MODS', 'LIST.TXT'), 'utf8'),
      'LUT17.S5P\r\nAF_BOOST.S5P\r\n',
    );

    const rem = removeAfBoostFromSd(sdDir);
    assert.equal(rem.ok, true);
    assert.equal(rem.removed.length, 3);
    assert.equal(fs.existsSync(path.join(sdDir, 'MODS', 'AF_BOOST.S5P')), false);
    assert.equal(
      fs.readFileSync(path.join(sdDir, 'MODS', 'LIST.TXT'), 'utf8'),
      'LUT17.S5P\r\n',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('readSdBenchmarks reads separate BENCH_ST.CSV (stock) and BENCH_US.CSV (ours) cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumix-af-bench-'));
  try {
    const afDir = path.join(tmp, 'MODS', 'AF');
    fs.mkdirSync(afDir, { recursive: true });
    const hdr = 'profile,dram_anchor,stab_on,frames,det_pct,eye_pct,conf_pct,center_jitter_px,roi_breath_px,dropouts,coast_rescues,dfd_reversals,lock_avg_ms,lock_min_ms,dsp_avg_ms,fps\r\n';
    fs.writeFileSync(path.join(afDir, 'BENCH_ST.CSV'), `${hdr}STOCK_BASELINE,STOCK_V29_3.00,0,300,62,24,58,4.1,5.2,9,0,5,380,290,28,60\r\n`, 'utf8');
    fs.writeFileSync(path.join(afDir, 'BENCH_US.CSV'), `${hdr}OURS_ULTIMATE,V4_ULTIMATE_0.75,1,300,94,78,74,0.8,0.9,2,14,1,165,120,28,60\r\n`, 'utf8');
    fs.writeFileSync(path.join(afDir, 'COMPARE.TXT'), '=== LUMIX DC-S5 AF Quantitative A/B Report ===\r\n', 'utf8');

    const res = readSdBenchmarks(tmp);
    assert.equal(res.ok, true);
    assert.equal(res.stock.profile, 'STOCK_BASELINE');
    assert.equal(res.stock.det_pct, '62');
    assert.equal(res.ours.profile, 'OURS_ULTIMATE');
    assert.equal(res.ours.det_pct, '94');
    assert.equal(res.ours.center_jitter_px, '0.8');
    assert.match(res.compareText, /Quantitative A\/B Report/);

    const fb = buildAfFeedbackReport({
      sdRoot: tmp,
      lens: 'LUMIX S 50mm F1.8',
      scene: '室内暗光人像',
      issueType: '综合体验',
      rating: 5,
      notes: '锁眼明显稳了',
    });
    assert.equal(fb.ok, true);
    assert.equal(fs.existsSync(fb.path), true);
    assert.match(fb.markdown, /LUMIX S 50mm F1\.8/);
    assert.match(fb.markdown, /94%/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
