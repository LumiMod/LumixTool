const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { Runtime } = require('../runtime');
const { verifyFirmwareBuffer, verifyFirmwareFile, EXPECTED_FILE_SIZE } = require('../firmware-safety');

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

test('firmware update bypass toggles mock camera with progress and restores cleanly', async t => {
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
  assert.ok(events.some(event => event.phase === 'update-bypass' && event.done === 7 && event.total === 7));

  const after = await runtime.status();
  assert.equal(after.updateBypass.readyToFlash, true);
  assert.equal(after.updateBypass.canRestore, true);

  const restored = await runtime.setUpdateBypass(false);
  assert.equal(restored.ok, true);
  assert.equal(restored.updateBypass.readyToFlash, false);
  assert.equal(restored.updateBypass.canRestore, false);
  assert.ok(events.some(event => event.phase === 'update-restore' && event.done === 2 && event.total === 2));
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
  assert.match(platformRefused.error, /Windows WinUSB/);
});

test('firmware safety verifier rejects wrong size and missing files cleanly', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumixtool-fw-verify-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const missing = await verifyFirmwareFile(path.join(directory, 'missing.bin'));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /找不到固件文件/);

  const smallRes = await verifyFirmwareBuffer(Buffer.alloc(1024), { fileName: 'tiny.bin' });
  assert.equal(smallRes.ok, true);
  assert.equal(smallRes.safe, false);
  assert.equal(smallRes.verdict, 'DO_NOT_FLASH');
  assert.equal(smallRes.file.expectedSize, EXPECTED_FILE_SIZE);
  assert.ok(smallRes.failures.some(f => f.includes('文件大小错误')));

  // Attempt to whitelist an un-unlockable hard-locked partition (usbcharge / eep_adj) must FAIL
  const badWhitelist = await verifyFirmwareBuffer(Buffer.alloc(1024), {
    fileName: 'tiny.bin',
    allowPartitions: ['usbcharge', 'eep_adj'],
  });
  assert.equal(badWhitelist.safe, false);
  assert.ok(badWhitelist.failures.some(f => f.includes('usbcharge')));
  assert.ok(badWhitelist.failures.some(f => f.includes('eep_adj')));
});

test('main IPC and preload expose pick-firmware, verify-firmware, and set-update-bypass safely', async () => {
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
    allowNoGate: true,
    allowPartitions: ['postboot3'],
  });
  assert.equal(verified.ok, true);
  assert.equal(calls[0][0], 'verifyFirmware');
  assert.equal(calls[0][1], path.resolve('/tmp/S5___V30.bin'));
  assert.equal(calls[0][2].strict, true);
  assert.equal(calls[0][2].allowNoGate, true);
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
  api.verifyFirmware('/tmp/a.bin', { strict: true });
  api.setUpdateBypass(true);
  api.setUpdateBypass('yes');
  assert.deepEqual(preloadCalls, [
    ['pick-firmware'],
    ['verify-firmware', '/tmp/a.bin', { strict: true }],
    ['set-update-bypass', true],
    ['set-update-bypass', false],
  ]);
});

test('FirmwareUpdate UI renders warning, steps, offline verifier, and bypass states', async () => {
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
    const { default: FirmwareUpdate } = await server.ssrLoadModule('/src/tools/firmware/FirmwareUpdate.jsx');
    const makeBypass = extra => ({
      supported: true, firmware: 'MC801 2.9', switchOn: false, codeState: 'stock',
      verifyBypassed: false, menuCodeUnlocked: false, btnState: 2, menuUnlocked: false,
      blockingGates: ['USB/服务模式禁止更新标志 (0x88AA0DE4=1)'],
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
    assert.ok(lockedHtml.includes('id="chkAllowNoGate"'));
    assert.ok(lockedHtml.includes('id="btnCheckFirmwareUpdate"'));
    assert.ok(lockedHtml.includes('id="btnUnlockFirmwareUpdate"'));
    assert.ok(!lockedHtml.includes('id="btnRestoreFirmwareUpdate"'));

    const readyHtml = render(base(makeBypass({
      switchOn: true, verifyBypassed: true, menuCodeUnlocked: true,
      btnState: 4, menuUnlocked: true, blockingGates: [],
      readyToFlash: true, canRestore: true, switchRaw: '0x0001', menuCodeRaw: '0x2104',
    })));
    assert.ok(readyHtml.includes('id="btnCheckFirmwareUpdate"'));
    assert.ok(readyHtml.includes('id="btnRestoreFirmwareUpdate"'));
    assert.ok(!readyHtml.includes('id="btnUnlockFirmwareUpdate"'));

    const disconnectedHtml = render({ ...base({}), device: { connected: false } });
    assert.ok(disconnectedHtml.includes('id="fwConnectBtn"'));
    assert.ok(disconnectedHtml.includes('id="btnPickFirmware"'));
  } finally {
    await server.close();
  }
});
