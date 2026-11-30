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

test('mock dumpCalibration exports verified V2.9 calibration and refuses unverified bodies', async t => {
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

  // Unverified camera (0x0280) must be refused by dumpCalibration while general dumpMemory still works
  runtime.configureMock({ scenario: 'unverified' });
  const calRefusedDir = path.join(directory, 'unverified-cal');
  fs.mkdirSync(calRefusedDir, { recursive: true });
  const refused = await runtime.dumpCalibration({ outDir: calRefusedDir });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /0x0290/);
  assert.deepEqual(fs.readdirSync(calRefusedDir), []);

  const genOut = path.join(directory, 'unverified-ram.bin');
  const genRes = await runtime.dumpMemory({ start: 0x862E0000, length: 4096, outPath: genOut });
  assert.equal(genRes.ok, true);
  assert.equal(genRes.body_version, '0x0280');
});

test('main IPC validates dump ranges before dialogs and keeps file dialogs outside device lock', async () => {
  const handlers = new Map();
  const dialogCalls = [];
  const runtimeCalls = [];
  let dialogOpenResolve;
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
  class MockRuntime {
    async status() { return { connected: true }; }
    async inspect() { return this.status(); }
    async dumpMemory(opts) { runtimeCalls.push(['dumpMemory', opts]); return { ok: true, ...opts }; }
    async dumpCalibration(opts) { runtimeCalls.push(['dumpCalibration', opts]); return { ok: true, ...opts }; }
  }
  const electron = {
    app,
    BrowserWindow,
    ipcMain: { handle: (name, cb) => handlers.set(name, cb) },
    nativeTheme: new EventEmitter(),
    shell: { openExternal: async () => {} },
    dialog: {
      showOpenDialog: async (_w, opts) => {
        dialogCalls.push(['open', opts]);
        return new Promise(resolve => { dialogOpenResolve = resolve; });
      },
      showSaveDialog: async (_w, opts) => {
        dialogCalls.push(['save', opts]);
        return { canceled: true };
      },
      showMessageBoxSync: () => 0,
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8'), {
    __dirname: path.resolve(__dirname, '..'),
    process: Object.assign(new EventEmitter(), { env: {}, platform: 'darwin', exit() {} }),
    require: name => name === 'electron' ? electron
      : name === './runtime' ? { Runtime: MockRuntime }
        : name === 'node:fs' ? { ...fs, appendFileSync() {}, mkdirSync() {} }
          : require(name),
  });
  await Promise.resolve();

  // Misaligned, >0xA0000000, or >64 MiB must fail BEFORE opening any save dialog
  for (const bad of [
    { start: 0x862E0001, length: 1024 },
    { start: 0x862E0000, length: 512 },
    { start: 0x9FFFFC00, length: 2048 },
    { start: 0x80000000, length: 65 * 1024 * 1024 },
  ]) {
    assert.equal((await handlers.get('pick-dump-memory-path')({}, bad)).ok, false);
    assert.equal((await handlers.get('dump-memory')({}, bad)).ok, false);
  }
  assert.equal(dialogCalls.length, 0);

  // While calibration directory picker is open, device lock must NOT be held (status succeeds!)
  const pickingCal = handlers.get('pick-calibration-dir')();
  assert.equal((await handlers.get('status')()).busy, undefined);
  dialogOpenResolve({ canceled: true });
  const calPickRes = await pickingCal;
  assert.equal(calPickRes.ok, true);
  assert.equal(calPickRes.canceled, true);
  assert.equal(runtimeCalls.length, 0);

  // Canceling save dialog in dump-memory must not touch runtime
  const dumpCancelRes = await handlers.get('dump-memory')({}, { start: 0x862E0000, length: 4096 });
  assert.equal(dumpCancelRes.ok, true);
  assert.equal(dumpCancelRes.canceled, true);
  assert.equal(runtimeCalls.length, 0);

  // Passing pre-picked outPath/outDir runs runtime directly without re-opening dialogs
  const outPath = path.resolve('/tmp/direct.bin');
  const outDir = path.resolve('/tmp/cal-dir');
  assert.equal((await handlers.get('dump-memory')({}, { start: 0x862E0000, length: 4096, outPath })).ok, true);
  assert.equal((await handlers.get('dump-calibration')({}, { outDir })).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(runtimeCalls)), [
    ['dumpMemory', { start: 0x862E0000, length: 4096, outPath }],
    ['dumpCalibration', { outDir }],
  ]);
});

test('preload exposes dump channels and Memory UI gates calibration backup + supports i18n', async () => {
  let api;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
      ipcRenderer: { invoke: (...args) => calls.push(args) },
      webUtils: {},
    }),
  });
  api.pickDumpMemoryPath({ start: 0x862E0000, length: 0x20000 });
  api.pickCalibrationDir();
  api.dumpMemory({ start: 0x862E0000, length: 0x20000 });
  api.dumpCalibration();
  api.dumpCalibration({ outDir: '/tmp/cal' });
  assert.deepEqual(calls, [
    ['pick-dump-memory-path', { start: 0x862E0000, length: 0x20000 }],
    ['pick-calibration-dir'],
    ['dump-memory', { start: 0x862E0000, length: 0x20000 }],
    ['dump-calibration'],
    ['dump-calibration', { outDir: '/tmp/cal' }],
  ]);

  const { createServer } = await import('vite');
  const server = await createServer({ root: path.resolve(__dirname, '..') });
  try {
    const { default: Memory } = await server.ssrLoadModule('/src/tools/memory/Memory.jsx');
    const { I18nProvider } = await server.ssrLoadModule('/src/i18n.jsx');
    const html = renderToStaticMarkup(React.createElement(Memory, {
      device: { api: {}, ready: true, locked: false, device: { connected: true, verified: true, body_version: '0x0290' } },
    }));
    for (const id of ['calibrationDumpCard', 'btnDumpCalibration', 'memoryDumpCard', 'btnDumpMemory', 'dumpPresetSelect', 'dumpStartInput', 'dumpLengthInput']) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
    assert.ok(!html.includes('id="calUnsupportedAlert"'));
    assert.ok(html.includes('0x862E0000'));
    assert.ok(html.includes('eep_adj'));
    assert.ok(html.includes('eep_fix'));

    // Unverified device (0x0280 / verified:false): btnDumpCalibration disabled + warning shown, btnDumpMemory stays enabled
    const unverifiedHtml = renderToStaticMarkup(React.createElement(Memory, {
      device: { api: {}, ready: false, locked: false, device: { connected: true, verified: false, body_version: '0x0280' } },
    }));
    assert.ok(unverifiedHtml.includes('id="calUnsupportedAlert"'));
    assert.match(unverifiedHtml, /<button[^>]*id="btnDumpCalibration"[^>]*disabled/);
    assert.doesNotMatch(unverifiedHtml, /<button[^>]*id="btnDumpMemory"[^>]*disabled/);

    // English i18n renders localized new cards without Chinese headings
    const enHtml = renderToStaticMarkup(React.createElement(
      I18nProvider,
      { initialLang: 'en' },
      React.createElement(Memory, {
        device: { api: {}, ready: true, locked: false, device: { connected: true, verified: true, body_version: '0x0290' } },
      }),
    ));
    assert.ok(enHtml.includes('Calibration / EEPROM One-Click Backup'));
    assert.ok(enHtml.includes('Camera RAM Dump'));
    assert.ok(enHtml.includes('Export RAM Dump (.bin)'));
  } finally {
    await server.close();
  }
});
