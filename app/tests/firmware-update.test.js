const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { Runtime } = require('../runtime');
const {
  verifyFirmwareBuffer,
  verifyFirmwareFile,
  inspectProgramStage,
  decryptAes5Cbc,
  decodeThumbBranchW,
  computeCrc32,
  EXPECTED_FILE_SIZE,
  KNOWN_GATES,
  RESTRICTED_PARTITION_NAMES,
  STOCK_HDR_A_28B,
  STOCK_HDR_B_32B,
  V29_STOCK_COMPONENTS,
  V29_UPDATER_GUARDS,
  V29_PROTECTED_PROGRAM_REGIONS,
  SWITCH_STOCK,
  SWITCH_UNLOCKED,
} = require('../firmware-safety');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumixtool-fw-'));
  const events = [];
  const runtime = new Runtime({
    configPath: path.join(directory, 'config.json'),
    legacyConfigPath: path.join(directory, 'old.json'),
    mock: true,
    onProgress: event => events.push(event),
  });
  return { runtime, events, directory };
}

function encodeThumbBranchW(fromVa, toVa) {
  const disp = toVa - (fromVa + 4);
  const s = (disp >>> 24) & 1;
  const i1 = (disp >>> 23) & 1;
  const i2 = (disp >>> 22) & 1;
  const j1 = (1 ^ s ^ i1) & 1;
  const j2 = (1 ^ s ^ i2) & 1;
  const imm10 = (disp >>> 12) & 0x3FF;
  const imm11 = (disp >>> 1) & 0x7FF;
  const hw1 = (0xF000 | (s << 10) | imm10) & 0xFFFF;
  const hw2 = (0x9000 | (j1 << 13) | (j2 << 11) | imm11) & 0xFFFF;
  const out = Buffer.alloc(4);
  out.writeUInt16LE(hw1, 0);
  out.writeUInt16LE(hw2, 2);
  return out;
}

function buildMinimalV29Container({ versionBcd = 0x0290, hdr20 = 0x00010004 } = {}) {
  const buf = Buffer.alloc(EXPECTED_FILE_SIZE, 0);
  STOCK_HDR_A_28B.copy(buf, 0x000);
  buf.writeUInt16LE(versionBcd, 0x01C);
  buf.writeUInt16LE(versionBcd, 0x01E);
  STOCK_HDR_B_32B.copy(buf, 0x020);
  buf.writeUInt32LE(hdr20 >>> 0, 0x020);
  buf.copy(buf, 0x2A0, 0x000, 0x040);
  buf.writeUInt32LE(0x00001400, 0x2E0);
  buf.writeUInt32LE(0x0560D800, 0x2E4);
  buf.writeUInt32LE(48, 0x2E8);
  for (let i = 0; i < V29_STOCK_COMPONENTS.length; i++) {
    const spec = V29_STOCK_COMPONENTS[i];
    const o = 0x2EC + i * 0x5C;
    buf.write(spec.name, o, 'ascii');
    buf.writeUInt32LE(spec.relOff, o + 0x0C);
    buf.writeUInt32LE(spec.bytes, o + 0x10);
    buf.writeUInt32LE(spec.flashAddr, o + 0x14);
    buf.writeUInt32LE(spec.enc, o + 0x18);
    // Keep table SHA as all zeros (will mismatch decrypted plaintext unless updated)
  }
  buf.writeUInt32LE(computeCrc32(buf.subarray(0x200)), 0x40);
  return buf;
}

function runProgramStage(progPlain, opts = {}) {
  const checks = [];
  const summary = {
    isStockV29: false,
    hasInCameraGate: false,
    inCameraGateTarget: null,
    inCameraGateId: null,
    switches: {},
    protectedRegionsOk: 0,
    protectedRegionsTotal: V29_PROTECTED_PROGRAM_REGIONS.length,
    protectedBytes: 0,
  };
  inspectProgramStage(progPlain, {
    requireGate: false,
    requireUnlockSwitches: false,
    allComponentsStock: false,
    lang: 'zh',
    ...opts,
    record: (_stageIdx, status, message) => checks.push({ status, message }),
    summary,
  });
  return {
    checks,
    fails: checks.filter(c => c.status === 'fail').map(c => c.message),
    warns: checks.filter(c => c.status === 'warn').map(c => c.message),
    passes: checks.filter(c => c.status === 'pass').map(c => c.message),
    infos: checks.filter(c => c.status === 'info').map(c => c.message),
    summary,
  };
}

function makeSyntheticProgram({
  ecdsa = SWITCH_UNLOCKED.ecdsa,
  uiBtn = SWITCH_UNLOCKED.uiBtn,
  updVer = SWITCH_UNLOCKED.updVer,
  subVer = SWITCH_STOCK.subVer,
  bodyVer0 = 0x0290,
  bodyVer1 = bodyVer0,
  gateBytes = Buffer.from('41986423', 'hex'),
  caveFill = 0xFF,
} = {}) {
  const PROG_BASE = 0x06280000;
  const prog = Buffer.alloc(16674816, 0x00);
  prog.fill(caveFill, 0x070F8000 - PROG_BASE, 0x070FA000 - PROG_BASE);
  prog.writeUInt16LE(bodyVer0, 0x063B0000 - PROG_BASE);
  prog.writeUInt16LE(bodyVer1, 0x063B0002 - PROG_BASE);
  for (const [va, val] of V29_UPDATER_GUARDS) {
    prog.writeUInt16LE(val, va - PROG_BASE);
  }
  prog.writeUInt16LE(ecdsa, 0x068C704E - PROG_BASE);
  prog.writeUInt16LE(uiBtn, 0x0681E9A2 - PROG_BASE);
  prog.writeUInt16LE(updVer, 0x06867D12 - PROG_BASE);
  prog.writeUInt16LE(subVer, 0x0681E9DE - PROG_BASE);
  gateBytes.copy(prog, 0x068C7274 - PROG_BASE);
  return prog;
}

test('firmware update bypass toggles mock camera with 6/3-step data-only progress and restores cleanly', async t => {
  const { runtime, events, directory } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const before = await runtime.status();
  assert.equal(before.updateBypass.supported, true);
  assert.equal(before.updateBypass.readyToFlash, false);
  assert.equal(before.updateBypass.canRestore, false);

  const enabled = await runtime.setUpdateBypass(true);
  assert.equal(enabled.ok, true);
  assert.equal(enabled.updateBypass.readyToFlash, true);
  assert.equal(enabled.updateBypass.verifyBypassed, true);
  assert.equal(enabled.updateBypass.menuUnlocked, true);
  assert.equal(enabled.updateBypass.menuCodeUnlocked, false);
  assert.ok(events.some(event => event.phase === 'update-bypass' && event.done === 6 && event.total === 6));

  const after = await runtime.status();
  assert.equal(after.updateBypass.readyToFlash, true);
  assert.equal(after.updateBypass.canRestore, true);

  const restored = await runtime.setUpdateBypass(false);
  assert.equal(restored.ok, true);
  assert.equal(restored.updateBypass.readyToFlash, false);
  assert.equal(restored.updateBypass.menuUnlocked, false);
  assert.equal(restored.updateBypass.canRestore, false);
  assert.ok(events.some(event => event.phase === 'update-restore' && event.done === 3 && event.total === 3));
});

test('firmware update bypass refuses unverified firmware, invalid arguments, and non-Windows live mode', async t => {
  const { runtime, directory } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  runtime.configureMock({ scenario: 'unverified' });
  const refused = await runtime.setUpdateBypass(true);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /仅支持初代 DC-S5/);
  assert.equal((await runtime.status()).updateBypass.supported, false);

  runtime.configureMock({ scenario: 'connected' });
  assert.match((await runtime.setUpdateBypass('yes')).error, /参数无效/);
  assert.match((await runtime.setUpdateBypass(1)).error, /参数无效/);

  const live = new Runtime({
    configPath: path.join(directory, 'live.json'),
    legacyConfigPath: path.join(directory, 'old.json'),
    platform: 'linux',
  });
  const platformRefused = await live.setUpdateBypass(true);
  assert.equal(platformRefused.ok, false);
  assert.match(platformRefused.error, /Windows 或 macOS/);
});

test('firmware safety verifier rejects wrong size, missing files, and hard-lock whitelist cleanly (zh/en/ja)', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumixtool-fw-verify-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const missing = await verifyFirmwareFile(path.join(directory, 'missing.bin'));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /找不到固件文件/);

  const missingEn = await verifyFirmwareFile(path.join(directory, 'missing.bin'), { lang: 'en' });
  assert.equal(missingEn.ok, false);
  assert.match(missingEn.error, /not found/i);

  const smallRes = await verifyFirmwareBuffer(Buffer.alloc(1024), { fileName: 'tiny.bin' });
  assert.equal(smallRes.ok, true);
  assert.equal(smallRes.safe, false);
  assert.equal(smallRes.verdict, 'DO_NOT_FLASH');
  assert.equal(smallRes.file.expectedSize, EXPECTED_FILE_SIZE);
  assert.ok(smallRes.failures.some(f => f.includes('文件大小错误')));

  const smallEn = await verifyFirmwareBuffer(Buffer.alloc(1024), { fileName: 'tiny.bin', lang: 'en' });
  assert.ok(smallEn.failures.some(f => f.includes('Invalid file size')));
  assert.ok(!/[\u4e00-\u9fff]/.test(smallEn.failures.join(' ')), 'English mode must not emit Chinese failure text');

  const smallJa = await verifyFirmwareBuffer(Buffer.alloc(1024), { fileName: 'tiny.bin', lang: 'ja' });
  assert.ok(smallJa.failures.some(f => f.includes('ファイルサイズ不一致')));

  // Attempt to whitelist an un-unlockable hard-locked partition (usbcharge / eep_adj) must FAIL
  const badWhitelist = await verifyFirmwareBuffer(Buffer.alloc(1024), {
    fileName: 'tiny.bin',
    allowPartitions: ['usbcharge', 'eep_adj'],
  });
  assert.equal(badWhitelist.safe, false);
  assert.ok(badWhitelist.failures.some(f => f.includes('usbcharge')));
  assert.ok(badWhitelist.failures.some(f => f.includes('eep_adj')));
});

test('Stage 1 & Stage 2 detect hdr[0x20] tampering, bad CRC, padding, and never emit false hard-lock PASS on continue', async () => {
  // Base valid Stage 1 header; Stage 2 table SHAs are zero so SHA check fails and triggers `continue`
  const base = buildMinimalV29Container({ versionBcd: 0x0300 });
  const baseRes = await verifyFirmwareBuffer(base, { fileName: 'synthetic.bin' });
  const stage1Fails = baseRes.stages.find(s => s.id === 'container').checks.filter(c => c.status === 'fail');
  assert.deepEqual(stage1Fails, [], 'Valid Stage 1 header should have 0 Stage 1 failures');
  assert.equal(baseRes.summary.versionText, 'V3.0');

  // Regression for P1-5: when hard-locked partitions fail metadata or SHA-256 and `continue`,
  // Stage 2 MUST NOT output the contradictory green PASS claiming all 23 hard-locked partitions passed!
  const stage2Checks = baseRes.stages.find(s => s.id === 'components').checks;
  assert.ok(stage2Checks.some(c => c.status === 'fail' && c.message.includes('loader1')));
  assert.ok(!stage2Checks.some(c => c.status === 'pass' && c.message.includes('23')),
    'Must not emit green PASS for 23 hard-locked partitions when SHA/metadata failed');

  // Tamper loader1 flash_addr (hard-lock metadata failure -> continue)
  const badFlash = Buffer.from(base);
  badFlash.writeUInt32LE(0x02020000, 0x2EC + 0x14);
  badFlash.writeUInt32LE(computeCrc32(badFlash.subarray(0x200)), 0x40);
  const flashRes = await verifyFirmwareBuffer(badFlash);
  const s2Flash = flashRes.stages.find(s => s.id === 'components').checks;
  assert.ok(s2Flash.some(c => c.status === 'fail' && c.message.includes('flash_addr')));
  assert.ok(!s2Flash.some(c => c.status === 'pass' && c.message.includes('23')));

  // Tamper hdr[0x20] with bit17=1 (full NAND erase) & u_type=3 (breaks calibration preservation)
  const badHdr20 = Buffer.from(base);
  badHdr20.writeUInt32LE(0x00020003, 0x020);
  badHdr20.writeUInt32LE(0x00020003, 0x2C0);
  badHdr20.writeUInt32LE(computeCrc32(badHdr20.subarray(0x200)), 0x40);
  const hdr20Res = await verifyFirmwareBuffer(badHdr20);
  assert.ok(hdr20Res.failures.some(f => f.includes('hdr[0x20..0x23]') && f.includes('0x00020003')));

  // Tamper outer reserved padding 0x044..0x1FF and component table tail 0x142C..0x1600
  const badPad = Buffer.from(base);
  badPad[0x100] = 0xAA;
  badPad[0x1500] = 0xBB;
  badPad.writeUInt32LE(computeCrc32(badPad.subarray(0x200)), 0x40);
  const padRes = await verifyFirmwareBuffer(badPad);
  assert.ok(padRes.failures.some(f => f.includes('0x044..0x1FF')));
  assert.ok(padRes.failures.some(f => f.includes('0x142C..0x1600')));

  // Corrupt outer CRC32
  const badCrc = Buffer.from(base);
  badCrc.writeUInt32LE(0xDEADBEEF, 0x40);
  const crcRes = await verifyFirmwareBuffer(badCrc);
  assert.ok(crcRes.failures.some(f => f.includes('CRC32')));

  // Stage 2 allowRestricted policy: allows 24 non-hard-locked RESTRICTED partitions with WARN,
  // while keeping 23 hard-locked partitions and 9 runtime magic checks strictly enforced!
  assert.equal(RESTRICTED_PARTITION_NAMES.length, 24);
  const restrBuf = Buffer.from(base);
  for (const idx of [0, 19, 20]) { // 0=loader1 (BOOT), 19=music (RESTRICTED), 20=osdover (RESTRICTED + FDL Font magic)
    const spec = V29_STOCK_COMPONENTS[idx];
    const o = 0x2EC + idx * 0x5C;
    const iv = restrBuf.subarray(o + 0x3C, o + 0x4C);
    const plain = decryptAes5Cbc(restrBuf, spec.relOff + 0x200, spec.bytes, iv);
    const digest = crypto.createHash('sha256').update(plain).digest();
    digest.copy(restrBuf, o + 0x1C);
  }
  restrBuf.writeUInt32LE(computeCrc32(restrBuf.subarray(0x200)), 0x40);

  const restrDefault = await verifyFirmwareBuffer(restrBuf, { allowRestricted: false });
  assert.ok(restrDefault.failures.some(f => f.includes('[19] music') && f.includes('默认严格锁定拦截')));
  assert.ok(restrDefault.failures.some(f => f.includes('[0] loader1') && f.includes('硬红线触发')));
  assert.ok(restrDefault.failures.some(f => f.includes('[20] osdover') && f.includes('运行期头魔数损坏')));

  const restrAllowed = await verifyFirmwareBuffer(restrBuf, { allowRestricted: true });
  assert.equal(restrAllowed.allowRestricted, true);
  assert.ok(!restrAllowed.failures.some(f => f.includes('[19] music')), 'music should not fail when allowRestricted=true');
  assert.ok(restrAllowed.warnings.some(w => w.includes('[19] music') && w.includes('允许修改非硬锁受限分区')));
  assert.ok(restrAllowed.failures.some(f => f.includes('[0] loader1') && f.includes('硬红线触发')),
    'Hard-locked BOOT partition must NEVER be unlocked by allowRestricted');
  assert.ok(restrAllowed.failures.some(f => f.includes('[20] osdover') && f.includes('运行期头魔数损坏')),
    'Runtime header magic check must STILL fail when allowRestricted=true');
});

test('Stage 3 verifies stock V2.9 recognition, switch rules, 0x0681E9DE==0xE009 lens-bug, gate B.W decoding, and protected regions', () => {
  // 1. Thumb B.W decoder check
  const bwToCave = encodeThumbBranchW(0x068C7274, 0x070F8000);
  assert.equal(decodeThumbBranchW(0x068C7274, bwToCave.readUInt16LE(0), bwToCave.readUInt16LE(2)), 0x070F8000);
  const bwWrong = encodeThumbBranchW(0x068C7274, 0x070F8100);
  assert.equal(decodeThumbBranchW(0x068C7274, bwWrong.readUInt16LE(0), bwWrong.readUInt16LE(2)), 0x070F8100);
  assert.equal(decodeThumbBranchW(0x068C7274, 0x9841, 0x2364), null);

  // 2. Pure stock V2.9 switches + stock gate pass-through => 0 switch/gate fails, 1 un-unlocked warning (isStockV29=true)
  const stockProg = makeSyntheticProgram({
    ecdsa: SWITCH_STOCK.ecdsa,
    uiBtn: SWITCH_STOCK.uiBtn,
    updVer: SWITCH_STOCK.updVer,
    subVer: SWITCH_STOCK.subVer,
  });
  const stockStage = runProgramStage(stockProg, { allComponentsStock: true });
  assert.equal(stockStage.summary.isStockV29, true);
  // Only the 47 protected regions fail on synthetic zero-filled buffer; switches/guards/gate have 0 fails and 1 un-unlocked WARN
  assert.equal(stockStage.warns.length, 1);
  const nonRegionStockFails = stockStage.fails.filter(f => !f.includes('核心保护区'));
  assert.deepEqual(nonRegionStockFails, []);
  assert.ok(stockStage.warns.some(m => m.includes('未解锁固件警告') && m.includes('100% 纯官方原厂 V2.9')));

  // Pure stock V2.9 under requireUnlockSwitches=true MUST fail instead of warning
  const stockReqUnlock = runProgramStage(stockProg, { allComponentsStock: true, requireUnlockSwitches: true });
  assert.equal(stockReqUnlock.summary.isStockV29, true);
  assert.equal(stockReqUnlock.summary.switches.ecdsa.ok, false);
  assert.ok(stockReqUnlock.fails.some(m => m.includes('未解锁固件警告')));

  // Version-bumped stock repack (e.g. header BCD 0x0300) must NOT be labeled isStockV29
  const bumpedChecks = [];
  const bumpedSummary = {
    versionBcd: '0x0300',
    isStockV29: false,
    hasInCameraGate: false,
    inCameraGateTarget: null,
    inCameraGateId: null,
    switches: {},
    protectedRegionsOk: 0,
    protectedRegionsTotal: V29_PROTECTED_PROGRAM_REGIONS.length,
    protectedBytes: 0,
  };
  inspectProgramStage(stockProg, {
    requireGate: false,
    requireUnlockSwitches: false,
    allComponentsStock: true,
    lang: 'zh',
    record: (_s, status, message) => bumpedChecks.push({ status, message }),
    summary: bumpedSummary,
  });
  assert.equal(bumpedSummary.isStockV29, false);
  assert.equal(bumpedChecks.filter(c => c.status === 'warn').length, 3);

  // 3. Custom firmware without external gate: default requireGate=false produces 0 gate fails; requireGate=true fails
  const customProg = makeSyntheticProgram();
  const customDefault = runProgramStage(customProg, { requireGate: false });
  assert.equal(customDefault.summary.isStockV29, false);
  assert.equal(customDefault.warns.length, 0);
  assert.deepEqual(customDefault.fails.filter(f => !f.includes('核心保护区')), []);

  const customReqGate = runProgramStage(customProg, { requireGate: true });
  assert.ok(customReqGate.fails.some(f => f.includes('缺少第三方机内硬门禁')));

  // 4. Custom firmware with stock switches emits warnings (not fails) unless requireUnlockSwitches=true
  const customStockSw = runProgramStage(stockProg, { allComponentsStock: false, requireUnlockSwitches: false });
  assert.equal(customStockSw.warns.length, 3);
  assert.deepEqual(customStockSw.fails.filter(f => !f.includes('核心保护区')), []);

  // 5. Dangerous switches: 0x068C704E==0xE021 (skips SHA-256) and 0x0681E9DE==0xE009 (lens-bug) ALWAYS FAIL
  const badSwitches = runProgramStage(makeSyntheticProgram({ ecdsa: 0xE021, subVer: 0xE009 }));
  assert.ok(badSwitches.fails.some(f => f.includes('0x068C704E=0xE021')));
  assert.ok(badSwitches.fails.some(f => f.includes('0x0681E9DE=0xE009')));

  // Valid subVer=0xE00A passes
  const goodSubVer = runProgramStage(makeSyntheticProgram({ subVer: 0xE00A }));
  assert.ok(goodSubVer.passes.some(m => m.includes('0x0681E9DE=0xE00A')));

  // 6. Updater guard tampering fails
  const badGuardProg = makeSyntheticProgram();
  badGuardProg.writeUInt16LE(0xBEEF, 0x068C704A - 0x06280000);
  const badGuardRes = runProgramStage(badGuardProg);
  assert.ok(badGuardRes.fails.some(f => f.includes('pkg_tbl_flag_ldrh_1a')));

  // 7. Gate branch target decoding, empty-cave FAIL, unknown third-party gate WARN/FAIL & dirty cave detection
  assert.ok(KNOWN_GATES.some(g => g.id === 'v2.1' && g.size === 5224 && !g.legacy));

  const wrongTargetRes = runProgramStage(makeSyntheticProgram({ gateBytes: bwWrong }));
  assert.ok(wrongTargetRes.fails.some(f => f.includes('跳转目标非法') && f.includes('0x070F8100')));

  // Branching into an all-0xFF empty cave MUST ALWAYS FAIL (crash hazard)
  const emptyCaveGateRes = runProgramStage(makeSyntheticProgram({ gateBytes: bwToCave, caveFill: 0xFF }));
  assert.ok(emptyCaveGateRes.fails.some(f => f.includes('全为 0xFF')));

  // Non-empty unknown third-party gate payload: WARN by default (requireGate=false), FAIL under requireGate=true
  const unknownNonEmptyDefault = runProgramStage(makeSyntheticProgram({ gateBytes: bwToCave, caveFill: 0xAA }), { requireGate: false });
  assert.equal(unknownNonEmptyDefault.summary.hasInCameraGate, true);
  assert.equal(unknownNonEmptyDefault.summary.inCameraGateId, 'unknown');
  assert.equal(unknownNonEmptyDefault.summary.inCameraGateTarget, '0x070F8000');
  assert.deepEqual(unknownNonEmptyDefault.fails.filter(f => !f.includes('核心保护区')), []);
  assert.ok(unknownNonEmptyDefault.warns.some(w => w.includes('未知第三方机内门禁')));

  const unknownNonEmptyStrict = runProgramStage(makeSyntheticProgram({ gateBytes: bwToCave, caveFill: 0xAA }), { requireGate: true });
  assert.ok(unknownNonEmptyStrict.fails.some(f => f.includes('已知外部门禁指纹不匹配')));

  const illegalGateOpRes = runProgramStage(makeSyntheticProgram({ gateBytes: Buffer.from('00bf00bf', 'hex') }));
  assert.ok(illegalGateOpRes.fails.some(f => f.includes('指令非法')));

  const dirtyCaveRes = runProgramStage(makeSyntheticProgram({ caveFill: 0xAA }));
  assert.ok(dirtyCaveRes.warns.some(w => w.includes('非 0xFF')));

  // 8. Body display version pair (0x063B0000 / 0x063B0002) validation
  const bodyVerCustom = runProgramStage(makeSyntheticProgram({ bodyVer0: 0x0200, bodyVer1: 0x0200 }));
  assert.equal(bodyVerCustom.summary.bodyVersionBcd, '0x0200');
  assert.equal(bodyVerCustom.summary.bodyVersionText, 'V2.0');
  assert.equal(bodyVerCustom.warns.length, 0);
  assert.deepEqual(bodyVerCustom.fails.filter(f => !f.includes('核心保护区')), []);

  // Custom body version with stock switches must NOT be misclassified as pure stock V2.9
  const bodyVerStockSw = runProgramStage(makeSyntheticProgram({
    ecdsa: SWITCH_STOCK.ecdsa,
    uiBtn: SWITCH_STOCK.uiBtn,
    updVer: SWITCH_STOCK.updVer,
    subVer: SWITCH_STOCK.subVer,
    bodyVer0: 0x0200,
    bodyVer1: 0x0200,
  }), { allComponentsStock: true });
  assert.equal(bodyVerStockSw.summary.isStockV29, false);

  const bodyVerMismatch = runProgramStage(makeSyntheticProgram({ bodyVer0: 0x0200, bodyVer1: 0x0290 }));
  assert.ok(bodyVerMismatch.fails.some(f => f.includes('机身显示版本号双份副本不一致')));

  const bodyVerInvalid = runProgramStage(makeSyntheticProgram({ bodyVer0: 0x02A0, bodyVer1: 0x02A0 }));
  assert.ok(bodyVerInvalid.fails.some(f => f.includes('机身显示版本号非法')));

  // 9. Protected region tamper is detected (all 48 checked, 1,965,678 B)
  assert.equal(customDefault.summary.protectedRegionsTotal, 48);
  assert.equal(customDefault.summary.protectedBytes, 1965678);
  assert.equal(customDefault.summary.protectedRegionsOk, 0);
});

test('main IPC and preload expose pick-firmware, verify-firmware (requireGate + lang), and set-update-bypass safely', async () => {
  const handlers = new Map();
  const calls = [];
  const app = new EventEmitter();
  const paths = { appData: '/local/app-data', userData: '/local/old' };
  Object.assign(app, {
    setName() {},
    getPath: key => paths[key],
    setPath: (key, value) => { paths[key] = value; },
    whenReady: () => Promise.resolve(),
    quit() {},
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.send = () => {};
    }
    static getAllWindows() { return []; }
    setMenuBarVisibility() {}
    loadFile() {}
    setBackgroundColor() {}
    isDestroyed() { return false; }
    show() {}
  }
  let runtime;
  class MockRuntime {
    constructor() { runtime = this; }
    async status() { return { connected: false }; }
    async inspect() { return this.status(); }
    async setUpdateBypass(enable) { calls.push(['setUpdateBypass', enable]); return { ok: true }; }
    async verifyFirmware(filePath, options) { calls.push(['verifyFirmware', filePath, options]); return { ok: true, safe: true }; }
  }
  const electron = {
    app,
    BrowserWindow,
    ipcMain: { handle: (name, cb) => handlers.set(name, cb) },
    nativeTheme: new EventEmitter(),
    shell: { openExternal: async () => {} },
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: [path.resolve('/tmp/S5___V30.bin')] }),
      showMessageBoxSync: () => 0,
      showSaveDialog: async () => ({ canceled: true }),
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8'), {
    __dirname: path.resolve(__dirname, '..'),
    process: Object.assign(new EventEmitter(), { env: {}, platform: 'darwin', exit() {} }),
    require: name => name === 'electron' ? electron
      : name === './runtime' ? { Runtime: MockRuntime }
        : name === 'node:fs' ? { ...fs, appendFileSync() {}, mkdirSync() {}, promises: { ...fs.promises, stat: async () => ({ size: EXPECTED_FILE_SIZE, isFile: () => true }) } }
          : require(name),
  });
  await Promise.resolve();

  const picked = await handlers.get('pick-firmware')();
  assert.equal(picked.name, 'S5___V30.bin');
  assert.equal(picked.size, EXPECTED_FILE_SIZE);

  assert.equal((await handlers.get('verify-firmware')({}, 'relative.bin', { strict: true })).ok, false);
  const verified = await handlers.get('verify-firmware')({}, path.resolve('/tmp/S5___V30.bin'), {
    strict: true,
    requireGate: true,
    allowRestricted: true,
    allowPartitions: ['postboot3'],
    lang: 'en',
  });
  assert.equal(verified.ok, true);
  assert.equal(calls[0][0], 'verifyFirmware');
  assert.equal(calls[0][1], path.resolve('/tmp/S5___V30.bin'));
  assert.equal(calls[0][2].strict, true);
  assert.equal(calls[0][2].requireGate, true);
  assert.equal(calls[0][2].allowRestricted, true);
  assert.equal(calls[0][2].lang, 'en');
  assert.deepEqual(calls[0][2].allowPartitions, ['postboot3']);

  let complete;
  runtime.setUpdateBypass = enable => {
    calls.push(['setUpdateBypass', enable]);
    return new Promise(resolve => { complete = resolve; });
  };
  const pending = handlers.get('set-update-bypass')({}, true);
  assert.equal((await handlers.get('status')()).busy, true);
  complete({ ok: true });
  assert.equal((await pending).ok, true);
  assert.deepEqual(calls[1], ['setUpdateBypass', true]);

  let api;
  const preloadCalls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
      ipcRenderer: { invoke: (...args) => preloadCalls.push(args) },
      webUtils: {},
    }),
  });
  api.pickFirmware();
  api.verifyFirmware('/tmp/a.bin', { strict: true, requireGate: true, lang: 'en' });
  api.setUpdateBypass(true);
  api.setUpdateBypass('yes');
  assert.deepEqual(preloadCalls, [
    ['pick-firmware'],
    ['verify-firmware', '/tmp/a.bin', { strict: true, requireGate: true, lang: 'en' }],
    ['set-update-bypass', true],
    ['set-update-bypass', false],
  ]);
});

test('FirmwareUpdate UI renders warning, steps, offline verifier, safety gates, and bypass states', async () => {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: path.resolve(__dirname, '..'),
    plugins: [{
      name: 'ssr-stub-css',
      enforce: 'pre',
      resolveId(id) { if (id.endsWith('.css')) return '\0stub-css'; },
      load(id) { if (id === '\0stub-css') return 'export default "";'; },
    }],
  });
  try {
    const { default: FirmwareUpdate, LuminolCompletion } = await server.ssrLoadModule('/src/tools/firmware/FirmwareUpdate.jsx');
    const makeBypass = extra => ({
      supported: true, firmware: 'MC801 2.9', switchOn: false, codeState: 'stock',
      verifyBypassed: false, menuCodeUnlocked: false, btnState: 2, menuUnlocked: false,
      blockingGates: ['USB/服务模式禁止更新标志 (0x88AA0DE4=1)'],
      safetyBlockingGates: [],
      blockingGateDetails: [{ id: 'gate1', kind: 'usb', addr: '0x88AA0DE4', value: '1' }],
      readyToFlash: false, canRestore: false, codeRaw: '0xD021', switchRaw: '0x0000', menuCodeRaw: '0x2102',
      ...extra,
    });
    const base = (updateBypass, extra = {}) => ({
      api: {}, ready: true, locked: false, checking: false, busy: null, progress: null,
      env: { python: 'python' }, refreshDevice() {}, runOperation: async () => ({ ok: true }),
      device: { connected: true, body_version: '0x0290', updateBypass, ...extra },
    });
    const render = device => renderToStaticMarkup(React.createElement(FirmwareUpdate, { device, navigate() {} }));

    const lockedHtml = render(base(makeBypass({})));
    assert.ok(lockedHtml.includes('id="fwWarningAlert"'));
    assert.ok(lockedHtml.includes('id="btnPickFirmware"'));
    assert.ok(lockedHtml.includes('id="chkStrictVerify"'));
    assert.ok(lockedHtml.includes('id="chkRequireGate"'));
    assert.ok(lockedHtml.includes('id="chkAllowRestricted"'));
    assert.ok(lockedHtml.includes('id="btnCheckFirmwareUpdate"'));
    assert.ok(lockedHtml.includes('id="btnUnlockFirmwareUpdate"'));
    assert.ok(!lockedHtml.includes('id="btnRestoreFirmwareUpdate"'));
    assert.ok(lockedHtml.includes('0x88AA0DE4=1'));
    assert.ok(lockedHtml.includes('SHA-256'), 'Copy must clarify 0x8631801A=1 skips ECDSA and per-component SHA-256');

    const readyHtml = render(base(makeBypass({
      switchOn: true, verifyBypassed: true, menuCodeUnlocked: false,
      btnState: 4, menuUnlocked: true, blockingGates: [], blockingGateDetails: [],
      readyToFlash: true, canRestore: true, switchRaw: '0x0001', menuCodeRaw: '0x2102',
    })));
    assert.ok(readyHtml.includes('id="btnCheckFirmwareUpdate"'));
    assert.ok(readyHtml.includes('id="btnRestoreFirmwareUpdate"'));
    assert.ok(!readyHtml.includes('id="btnUnlockFirmwareUpdate"'));

    // Regression for P1-2: even if menuUnlocked/menuCodeUnlocked were true, wireless safety gates MUST be rendered and block unlock
    const safetyGateHtml = render(base(makeBypass({
      switchOn: true, verifyBypassed: true, menuCodeUnlocked: true, menuUnlocked: true,
      readyToFlash: true, canRestore: true,
      blockingGates: ['无线/网络标志 (0x88CC1C80=0x1)'],
      safetyBlockingGates: ['无线/网络标志 (0x88CC1C80=0x1)'],
      blockingGateDetails: [{ id: 'gate4', kind: 'safety', addr: '0x88CC1C80', value: '0x1' }],
    })));
    assert.ok(safetyGateHtml.includes('id="fwSafetyGateAlert"'));
    assert.ok(safetyGateHtml.includes('0x88CC1C80'));
    assert.match(safetyGateHtml, /<button[^>]*id="btnUnlockFirmwareUpdate"[^>]*disabled/);

    const disconnectedHtml = render({ ...base({}), device: { connected: false } });
    assert.ok(disconnectedHtml.includes('id="fwConnectBtn"'));
    assert.ok(disconnectedHtml.includes('id="btnPickFirmware"'));

    // Flash-Free Luminol Dual-Mode card (Desktop + Mobile)
    const lumStockHtml = render(base(makeBypass({}), {
      unlock: {
        supported: true, luminolSupported: true, pb2State: 'stock', pb2Supported: true,
        permanentLuminol: false, flashStaged: false, ramLuminol: false, ramLuminolState: 'stock',
      },
    }));
    assert.ok(lumStockHtml.includes('id="fwLuminolCard"'));
    assert.ok(lumStockHtml.includes('id="fwLuminolRamSection"'));
    assert.ok(lumStockHtml.includes('id="btnEnableLuminolRam"'));
    assert.ok(!lumStockHtml.includes('id="btnDisableLuminolRam"'));
    assert.ok(lumStockHtml.includes('id="fwLuminolFlashSection"'));
    assert.ok(lumStockHtml.includes('id="btnInstallLuminolPb2"'));
    assert.ok(!lumStockHtml.includes('id="btnUninstallLuminolPb2"'));

    const lumRamStagedHtml = render(base(makeBypass({}), {
      unlock: {
        supported: true, luminolSupported: true, pb2State: 'stock', pb2Supported: true,
        permanentLuminol: false, flashStaged: false, ramLuminol: true, ramLuminolState: 'staged',
      },
    }));
    assert.ok(lumRamStagedHtml.includes('id="btnDisableLuminolRam"'));
    assert.ok(lumRamStagedHtml.includes('id="fwLuminolRamDoneAlert"'));

    const lumInstalledHtml = render(base(makeBypass({}), {
      unlock: { supported: true, luminolSupported: true, pb2State: 'installed_luminol', pb2Supported: true, permanentLuminol: true, flashStaged: false },
    }));
    assert.ok(lumInstalledHtml.includes('id="btnUninstallLuminolPb2"'));
    assert.ok(lumInstalledHtml.includes('在线手册'));

    const lumStagedHtml = render(base(makeBypass({}), {
      unlock: { supported: true, luminolSupported: true, pb2State: 'stock', pb2Supported: true, permanentLuminol: false, flashStaged: true },
    }));
    assert.ok(lumStagedHtml.includes('id="btnVerifyLuminolPb2"'));
    assert.ok(lumStagedHtml.includes('id="btnCancelLuminolPb2"'));

    for (const mobile of [false, true]) {
      const device = base(makeBypass({}), {
        unlock: { supported: true, pb2State: 'installed_luminol', flashStaged: true, ramLuminolState: 'staged' },
      });
      const staged = renderToStaticMarkup(React.createElement(FirmwareUpdate, { mobile, device, deviceState: device.device }));
      assert.match(staged, /MENU.*录制质量.*黑屏.*重启/);
      assert.match(staged, /保持供电/);
      assert.doesNotMatch(staged, /id="fwLuminol(?:Ram)?DoneAlert"/);
      for (const action of ['install', 'uninstall']) {
        const guide = renderToStaticMarkup(React.createElement(LuminolCompletion, { mobile, action }));
        assert.match(guide, /校验通过.*断开 USB.*关闭相机.*<strong>取下电池.*5 秒.*装回<\/strong>.*开机.*在线手册/);
        if (action === 'install') {
          assert.match(guide, /准备 SD 卡.*S5_DK.BIN.*安全弹出.*系统确认.*断开 USB.*装回相机.*取下电池.*5 秒.*开机.*首次使用/);
        } else {
          assert.doesNotMatch(guide, /SD 卡|安全弹出|S5_DK.BIN|首次使用/);
        }
      }
    }

    const mobileLumHtml = renderToStaticMarkup(React.createElement(FirmwareUpdate, {
      mobile: true,
      deviceState: {
        connected: true,
        body_version: '0x0290',
        updateBypass: makeBypass({}),
        unlock: {
          supported: true, luminolSupported: true, pb2State: 'installed_luminol', pb2Supported: true,
          permanentLuminol: true, flashStaged: false, ramLuminol: true, ramLuminolState: 'staged',
        },
      },
    }));
    assert.ok(mobileLumHtml.includes('id="fwLuminolCard"'));
    assert.ok(mobileLumHtml.includes('id="btnEnableLuminolRam"'));
    assert.ok(mobileLumHtml.includes('id="btnDisableLuminolRam"'));
    assert.ok(mobileLumHtml.includes('id="btnUninstallLuminolPb2"'));
  } finally {
    await server.close();
  }
});

test('mock runtime supports Luminol Dual-Mode (Pure RAM + postboot2 Flash) lifecycle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumix-luminol-pb2-'));
  try {
    const rt = new Runtime({
      configPath: path.join(dir, 'config.json'),
      platform: 'win32',
      mock: true,
      autoTriggerFlash: false,
      onProgress: () => {},
    });
    const st0 = await rt.status();
    assert.equal(st0.unlock.pb2State, 'stock');
    assert.equal(st0.unlock.luminolSupported, true);
    assert.equal(st0.unlock.permanentLuminol, false);
    assert.equal(st0.unlock.ramLuminol, false);
    assert.equal(st0.unlock.ramLuminolState, 'stock');

    // Mode 1: Pure RAM enable -> staged -> restore -> stock
    const ramOn = await rt.setLuminolRam(true);
    assert.equal(ramOn.ok, true);
    assert.equal(ramOn.state, 'staged');
    assert.equal(ramOn.loaderBytes, 984);
    assert.equal((await rt.status()).unlock.ramLuminol, true);
    assert.equal((await rt.status()).unlock.ramLuminolState, 'staged');
    const ramOff = await rt.setLuminolRam(false);
    assert.equal(ramOff.ok, true);
    assert.equal(ramOff.state, 'stock');
    assert.equal((await rt.status()).unlock.ramLuminol, false);

    const staged = await rt.stageFlashUnlock({ action: 'install', cinema: false, profile: 'luminol' });
    assert.equal(staged.ok, true);
    assert.equal(staged.staged, true);
    assert.equal(staged.profile, 'luminol');

    // Mismatched profile must be refused
    const mismatch = await rt.verifyFlashUnlock({ action: 'install', cinema: false, profile: 'opengate' });
    assert.equal(mismatch.ok, false);

    // Before camera trigger
    const notYet = await rt.verifyFlashUnlock({ action: 'install', cinema: false, profile: 'luminol' });
    assert.equal(notYet.ok, false);
    assert.equal(notYet.notTriggered, true);

    assert.equal(rt.simulateFlashMenuTrigger(), true);
    const verified = await rt.verifyFlashUnlock({ action: 'install', cinema: false, profile: 'luminol' });
    assert.equal(verified.ok, true);
    assert.equal(verified.verified, true);
    assert.equal(verified.profile, 'luminol');

    const st1 = await rt.status();
    assert.equal(st1.unlock.pb2State, 'installed_luminol');
    assert.equal(st1.unlock.permanentLuminol, true);
    assert.equal(st1.unlock.permanentInstalled, false);

    // Uninstall back to stock
    const uStage = await rt.stageFlashUnlock({ action: 'uninstall', cinema: false, profile: 'luminol' });
    assert.equal(uStage.ok, true);
    assert.equal(rt.simulateFlashMenuTrigger(), true);
    const uVer = await rt.verifyFlashUnlock({ action: 'uninstall', cinema: false, profile: 'luminol' });
    assert.equal(uVer.ok, true);
    const st2 = await rt.status();
    assert.equal(st2.unlock.pb2State, 'stock');
    assert.equal(st2.unlock.permanentLuminol, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
