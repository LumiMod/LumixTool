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

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumixtool-memdump-'));
  const events = [];
  const runtime = new Runtime({
    configPath: path.join(directory, 'config.json'),
    legacyConfigPath: path.join(directory, 'old.json'),
    mock: true,
    onProgress: event => events.push(event),
  });
  return { runtime, events, directory };
}

test('mock dumpMemory writes exact binary, emits progress, computes SHA-256, and validates bounds', async t => {
  const { runtime, events, directory } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const outPath = path.join(directory, 'eep_adj.bin');
  const res = await runtime.dumpMemory({ start: 0x862E0000, length: 0x20000, outPath });
  assert.equal(res.ok, true);
  assert.equal(res.start, '0x862E0000');
  assert.equal(res.end, '0x86300000');
  assert.equal(res.length, 0x20000);
  const raw = fs.readFileSync(outPath);
  assert.equal(raw.length, 0x20000);
  assert.equal(res.sha256, crypto.createHash('sha256').update(raw).digest('hex'));
  assert.ok(events.some(e => e.phase === 'dump-mem' && e.done === 128 && e.total === 128));

  assert.equal((await runtime.dumpMemory({ start: 0x862E0001, length: 1024, outPath })).ok, false);
  assert.equal((await runtime.dumpMemory({ start: 0x70000000, length: 1024, outPath })).ok, false);
  assert.equal((await runtime.dumpMemory({ start: 0x862E0000, length: 65 * 1024 * 1024, outPath })).ok, false);
  assert.equal((await runtime.dumpMemory({ start: 0x862E0000, length: 1024, outPath: 'relative.bin' })).ok, false);
});

test('mock dumpCalibration exports combined 512 KiB bin, 4 split EEPROM files, identify info, and manifest.json', async t => {
  const { runtime, events, directory } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const res = await runtime.dumpCalibration({ outDir: directory });
  assert.equal(res.ok, true);
  assert.equal(res.totalBytes, 512 * 1024);
  assert.equal(res.partitions.length, 4);
  assert.ok(events.some(e => e.phase === 'dump-cal' && e.done === 512 && e.total === 512));
  assert.ok(fs.existsSync(res.manifestPath));

  const manifest = JSON.parse(fs.readFileSync(res.manifestPath, 'utf8'));
  assert.equal(manifest.bodyVersion, '0x0290');
  assert.equal(manifest.partitions.length, 4);
  assert.deepEqual(manifest.partitions.map(p => p.id), ['eep_ow_a', 'eep_ow_b', 'eep_adj', 'eep_fix']);
  assert.ok(manifest.identify.ascii.includes('MC801'));

  const combined = fs.readFileSync(path.join(res.dir, manifest.combined.file));
  assert.equal(combined.length, 512 * 1024);
  for (const part of res.partitions) {
    const partBuf = fs.readFileSync(part.path);
    assert.equal(partBuf.length, 128 * 1024);
    assert.equal(part.sha256, crypto.createHash('sha256').update(partBuf).digest('hex'));
  }
});

test('preload exposes dumpMemory and dumpCalibration channels and Memory UI renders dump controls', async () => {
  let api;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
      ipcRenderer: { invoke: (...args) => calls.push(args) },
      webUtils: {},
    }),
  });
  api.dumpMemory({ start: 0x862E0000, length: 0x20000 });
  api.dumpCalibration();
  assert.deepEqual(calls, [
    ['dump-memory', { start: 0x862E0000, length: 0x20000 }],
    ['dump-calibration'],
  ]);

  const { createServer } = await import('vite');
  const server = await createServer({ root: path.resolve(__dirname, '..') });
  try {
    const { default: Memory } = await server.ssrLoadModule('/src/tools/memory/Memory.jsx');
    const html = renderToStaticMarkup(React.createElement(Memory, {
      device: { api: {}, ready: true, locked: false, device: { connected: true, body_version: '0x0290' } },
    }));
    for (const id of ['calibrationDumpCard', 'btnDumpCalibration', 'memoryDumpCard', 'btnDumpMemory', 'dumpPresetSelect', 'dumpStartInput', 'dumpLengthInput']) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
    assert.ok(html.includes('0x862E0000'));
    assert.ok(html.includes('eep_adj'));
    assert.ok(html.includes('eep_fix'));
  } finally {
    await server.close();
  }
});
