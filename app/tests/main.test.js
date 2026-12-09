const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const palette = require('../src/palette.json');
const { EventEmitter } = require('node:events');

async function launch({ dark = false, devUrl, saveResult = { canceled: true }, sd, platform } = {}) {
  const handlers = new Map();
  const windows = [];
  const calls = [];
  const app = new EventEmitter();
  const paths = { appData: '/local/app-data', userData: '/local/old' };
  Object.assign(app, {
    setName: name => { app.name = name; },
    getPath: key => paths[key], setPath: (key, value) => { paths[key] = value; },
    whenReady: () => Promise.resolve(), quit() {},
  });
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super(); this.options = options;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = handler => { this.openHandler = handler; };
      this.webContents.send = (...args) => calls.push(args);
      windows.push(this);
    }
    static getAllWindows() { return windows; }
    setMenuBarVisibility() {}
    loadFile(filename) { this.filename = filename; }
    loadURL(url) { this.url = url; }
    setBackgroundColor(color) { this.backgroundColor = color; }
    isDestroyed() { return false; }
    show() {}
  }
  let runtime;
  class Runtime {
    constructor(options) { this.options = options; runtime = this; }
    async environment() { return { mock: false }; }
    async status() { return { connected: false }; }
    async inspect() { return this.status(); }
    async apply(payload) { calls.push(payload); return { ok: true }; }
    async restore() { return { ok: true }; }
    async driverStatus() { return { supported: false }; }
    async installDriver() { return { ok: true, message: 'installed' }; }
    async uninstallDriver(options) { calls.push(options); return { ok: true, message: 'uninstalled' }; }
    configureMock() { return { ok: false }; }
  }
  const ipcMain = { handle: (name, callback) => handlers.set(name, callback) };
  const fakeProcess = new EventEmitter();
  Object.assign(fakeProcess, { env: { LUMIXTOOL_DEV_URL: devUrl }, platform: platform || (sd ? 'win32' : 'darwin'), exit: () => { throw new Error('unexpected exit'); } });
  const nativeTheme = new EventEmitter();
  nativeTheme.shouldUseDarkColors = dark;
  const electron = { app, BrowserWindow, ipcMain, nativeTheme, shell: { openExternal: async url => { calls.push(url); } }, dialog: {
    showMessageBoxSync: () => 0,
    showSaveDialog: async (_window, options) => { calls.push({ saveDialog: options }); return saveResult; },
    showOpenDialog: async (_window, options) => { calls.push(options); return sd.picked; },
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8'), {
    __dirname: path.resolve(__dirname, '..'), process: fakeProcess, Buffer,
    require: name => name === 'electron' ? electron : name === './runtime' ? { Runtime }
      : name === 'node:child_process' && sd ? { execFile: sd.execFile }
      : name === 'node:fs' ? { ...fs, appendFileSync() {}, mkdirSync() {}, promises: sd?.io || {
        ...fs.promises, writeFile: async (filename, data) => { calls.push({ filename, data }); },
      } } : require(name),
  });
  await Promise.resolve();
  return { handlers, windows, calls, runtime, app, paths, nativeTheme };
}

test('main loads the built React renderer with sandboxed preload and no tool discovery IPC', async () => {
  const { windows: [window], runtime, app, paths, handlers } = await launch();
  assert.equal(app.name, 'LumixTool');
  assert.equal(paths.userData, path.normalize('/local/app-data/LumixTool'));
  assert.equal(runtime.options.legacyConfigPath, path.normalize('/local/app-data/s5-focus-sound/config.json'));
  assert.equal(window.options.title, 'LumixTool');
  assert.equal(window.options.webPreferences.contextIsolation, true);
  assert.equal(window.options.webPreferences.nodeIntegration, false);
  assert.equal(window.options.webPreferences.sandbox, true);
  assert.equal(window.openHandler().action, 'deny');
  let navigationPrevented = false;
  window.webContents.emit('will-navigate', { preventDefault() { navigationPrevented = true; } });
  assert.equal(navigationPrevented, true);
  assert.equal(window.filename, path.resolve(__dirname, '../renderer-dist/index.html'));
  assert.equal(window.options.backgroundColor, palette.light.bg);
  assert.equal(handlers.has('list-tools'), false);
});

test('main uses the dev URL when provided and follows native theme changes', async () => {
  const { windows: [window], nativeTheme } = await launch({ dark: true, devUrl: 'http://127.0.0.1:5173' });
  assert.equal(window.url, 'http://127.0.0.1:5173');
  assert.equal(window.filename, undefined);
  assert.equal(window.options.backgroundColor, palette.dark.bg);
  nativeTheme.shouldUseDarkColors = false;
  nativeTheme.emit('updated');
  assert.equal(window.backgroundColor, palette.light.bg);
});

test('SD picker suggests only a unique camera drive and verifies the selected copy', async t => {
  const root = await fs.promises.mkdtemp(path.join(require('node:os').tmpdir(), 'lumix-sd-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  let volumes = 'G:\\\r\n';
  let scans = 0;
  const sd = {
    execFile: (_exe, _args, _options, callback) => { scans++; callback(null, volumes); },
    io: { ...fs.promises }, picked: { filePaths: [root] },
  };
  const { handlers, calls } = await launch({ sd });
  const files = [{ path: 'MODS/LIST.TXT', base64: Buffer.from('new list').toString('base64') }];
  const copy = cardMethod => handlers.get('copy-sd-package')({}, { cardMethod, files });
  await fs.promises.mkdir(path.join(root, 'MODS'));
  await fs.promises.writeFile(path.join(root, 'MODS', 'LIST.TXT'), 'outdated longer list');
  assert.equal((await copy('pcstorage')).ok, true);
  assert.equal(calls.at(-1).defaultPath, 'G:\\');
  assert.equal(await fs.promises.readFile(path.join(root, 'MODS', 'LIST.TXT'), 'utf8'), 'new list');
  volumes += 'H:\\\r\n';
  sd.picked = { canceled: true };
  assert.equal((await copy('pcstorage')).canceled, true);
  assert.equal(calls.at(-1).defaultPath, undefined);
  await copy('reader');
  assert.equal(scans, 2);
  sd.picked = { filePaths: [root] };
  sd.io.readFile = async () => Buffer.from('old list');
  assert.equal((await copy('reader')).code, 'SD_VERIFY');
  files[0].path = '../LIST.TXT';
  assert.equal((await copy('pcstorage')).ok, false);
  assert.equal(scans, 2);
});

test('macOS SD picker suggests a unique camera volume under /Volumes and ignores ambiguous/root volumes', async () => {
  let volumes = ['Macintosh HD', 'LUMIX'];
  const vol = (...parts) => path.join('/Volumes', ...parts);
  const sd = {
    picked: { canceled: true },
    io: {
      ...fs.promises,
      readdir: async dir => (dir === '/Volumes' ? volumes : []),
      realpath: async p => (p === vol('Macintosh HD') ? '/' : p),
      stat: async p => {
        if (p === vol('LUMIX') || p === vol('CARD_A') || p === vol('CARD_B') || p === vol('CARD_A', 'DCIM')) {
          return { isDirectory: () => true, isFile: () => false };
        }
        if (p === vol('CARD_B', 'S5_DK.BIN')) {
          return { isDirectory: () => false, isFile: () => true };
        }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
    },
  };
  const { handlers, calls } = await launch({ sd, platform: 'darwin' });
  const verify = () => handlers.get('verify-sd-package')({}, {
    cardMethod: 'pcstorage',
    files: [{ path: 'MODS/LIST.TXT', base64: Buffer.from('ok').toString('base64') }],
  });
  assert.equal((await verify()).canceled, true);
  assert.equal(calls.at(-1).defaultPath, path.join('/Volumes', 'LUMIX'));

  volumes = ['Macintosh HD', 'CARD_A', 'CARD_B'];
  assert.equal((await verify()).canceled, true);
  assert.equal(calls.at(-1).defaultPath, undefined);
});

const sdFile = (path, text) => ({ path, base64: Buffer.from(text).toString('base64') });
async function sdFixture(t) {
  const root = await fs.promises.mkdtemp(path.join(require('node:os').tmpdir(), 'lumix-sd-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const sd = { io: { ...fs.promises }, picked: { filePaths: [root] } };
  const { handlers, calls } = await launch({ sd });
  const run = channel => files => handlers.get(channel)({}, { cardMethod: 'reader', files });
  return { sd, root, calls, copy: run('copy-sd-package'), verify: run('verify-sd-package') };
}

test('both SD operations reject invalid sources anywhere in the list before opening the picker', async t => {
  const { copy, verify, calls, root } = await sdFixture(t);
  const first = sdFile('MODS/LIST.TXT', 'ok');
  for (const run of [copy, verify]) {
    for (const bad of [
      sdFile('S5_DK.BIN', ''), { path: 'MODS/file', base64: '???' }, { path: 'MODS/file', base64: 'YQ==?' },
      sdFile('MODS/..', 'x'), sdFile('MODS/../file', 'x'), sdFile('MODS/NUL', 'x'), sdFile('mods/list.txt', 'x'),
    ]) {
      const r = await run([first, bad]);
      assert.equal(r.ok, false);
      assert.equal(r.path, bad.path);
    }
  }
  assert.equal(calls.some(x => x.properties), false);
  assert.deepEqual(await fs.promises.readdir(root), []);
});

test('SD copy exclusively stages, syncs, closes, verifies and replaces before checking the final file', async t => {
  const { root, sd: { io }, copy } = await sdFixture(t);
  const file = sdFile('MODS/LIST.TXT', 'new');
  const target = path.join(root, file.path);
  const steps = [];
  let temp;
  io.open = async (name, flags) => {
    assert.equal(path.dirname(name), path.dirname(target));
    assert.notEqual(name, target);
    assert.equal(flags, 'wx');
    steps.push('open');
    temp = name;
    const h = await fs.promises.open(name, flags);
    return {
      writeFile: async b => { steps.push('write'); await h.writeFile(b); },
      sync: async () => { steps.push('sync'); await h.sync(); },
      close: async () => { steps.push('close'); await h.close(); },
    };
  };
  io.readFile = async name => {
    steps.push(name === temp ? 'temp' : 'final');
    return fs.promises.readFile(name);
  };
  io.rename = async (src, dst) => {
    assert.equal(src, temp);
    assert.equal(dst, target);
    steps.push('rename');
    await fs.promises.rename(src, dst);
  };
  const r = await copy([file]);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.bytes, 3);
  assert.deepEqual(steps, ['open', 'write', 'sync', 'close', 'temp', 'rename', 'final']);
  steps.length = 0;
  assert.equal((await copy([file])).ok, true);
  assert.deepEqual(steps, ['final', 'final']);
});

for (const [fault, expected] of [
  ['write', 'SD_WRITE'], ['sync', 'SD_SYNC'], ['close', 'SD_WRITE'], ['empty', 'SD_VERIFY'],
  ['same-length corruption', 'SD_VERIFY'], ['rename', 'SD_WRITE'],
]) {
  test(`SD copy preserves the old file and removes staging on ${fault} failure`, async t => {
    const { root, sd: { io }, copy } = await sdFixture(t);
    const file = sdFile('S5_DK.BIN', 'new');
    const target = path.join(root, file.path);
    await fs.promises.writeFile(target, 'old');
    let closed = false;
    const fail = () => { throw new Error('simulated error'); };
    io.open = async (...args) => {
      const h = await fs.promises.open(...args);
      return {
        writeFile: async b => {
          if (fault === 'write') fail();
          if (fault !== 'empty') await h.writeFile(fault === 'same-length corruption' ? 'bad' : b);
        },
        sync: () => fault === 'sync' ? fail() : h.sync(),
        close: async () => { await h.close(); closed = true; if (fault === 'close') fail(); },
      };
    };
    if (fault === 'rename') io.rename = fail;
    const r = await copy([file]);
    assert.equal(r.ok, false);
    assert.equal(r.code, expected);
    assert.equal(r.path, file.path);
    assert.equal(closed, true);
    assert.equal(await fs.promises.readFile(target, 'utf8'), 'old');
    assert.deepEqual(await fs.promises.readdir(root), [file.path]);
  });
}

test('final SD verification detects an earlier file becoming empty during a later replacement', async t => {
  const { root, sd: { io }, copy } = await sdFixture(t);
  const one = sdFile('MODS/one', 'first'), two = sdFile('MODS/two', 'second');
  io.rename = async (src, dst) => {
    await fs.promises.rename(src, dst);
    if (dst === path.join(root, two.path)) await fs.promises.truncate(path.join(root, one.path));
  };
  const r = await copy([one, two]);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'SD_VERIFY');
  assert.equal(r.path, one.path);
  assert.equal(r.actualBytes, 0);
  assert.equal(r.expectedBytes, 5);
});

test('SD verification only reads the selected directory, including missing and damaged files', async t => {
  const { root, sd, calls, verify } = await sdFixture(t);
  const files = [sdFile('MODS/one', 'first'), sdFile('MODS/two', 'second')];
  const attempts = [];
  for (const name of Object.keys(sd.io)) {
    if (['lstat', 'readFile'].includes(name)) continue;
    sd.io[name] = () => { attempts.push(name); throw new Error(name); };
  }
  assert.equal((await verify(files)).code, 'SD_VERIFY');
  assert.deepEqual([...calls.at(-1).properties], ['openDirectory']);
  assert.deepEqual(await fs.promises.readdir(root), []);
  await fs.promises.mkdir(path.join(root, 'MODS'));
  await fs.promises.writeFile(path.join(root, files[0].path), 'first');
  const second = path.join(root, files[1].path);
  for (const content of [undefined, '', 'wrong!']) {
    if (content !== undefined) await fs.promises.writeFile(second, content);
    const r = await verify(files);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'SD_VERIFY');
    assert.equal(r.path, files[1].path);
    if (content !== undefined) assert.equal(await fs.promises.readFile(second, 'utf8'), content);
  }
  await fs.promises.writeFile(second, 'second');
  const r = await verify(files);
  assert.equal(r.ok, true);
  assert.equal(r.verifiedOnly, true);
  assert.equal(r.bytes, 11);
  assert.deepEqual([...r.files], files.map(f => f.path));
  sd.picked = { canceled: true };
  assert.equal((await verify(files)).canceled, true);
  assert.deepEqual(attempts, []);
});

test('preload sends the SD verification request to a separate channel', () => {
  let api;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), { require: () => ({
    contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
    ipcRenderer: { invoke: (...args) => args },
  }) });
  const options = { files: [], cardMethod: 'pcstorage' };
  assert.deepEqual(api.verifySdPackage(options), ['verify-sd-package', options]);
  assert.deepEqual(api.copySdPackage(options), ['copy-sd-package', options]);
  const restore = { modelId: 'dc-s5', kind: 'bin' };
  assert.deepEqual(api.getOfficialRestore(restore), ['get-official-restore', restore]);
  assert.deepEqual(api.fetchOfficialRestore(restore), ['fetch-official-restore', restore]);
  assert.deepEqual(api.saveOfficialRestore(restore), ['save-official-restore', restore]);
});

test('SD copy and verification accept LUT/ files and LUT/LIST.TXT while rejecting invalid LUT paths', async t => {
  const { root, copy, verify } = await sdFixture(t);
  const lutFiles = [
    sdFile('LUT/CINEWARM.VLT', '#VLT\n'),
    sdFile('LUT/LIST.TXT', 'CINEWARM.VLT\n'),
  ];
  const written = await copy(lutFiles);
  assert.equal(written.ok, true);
  assert.deepEqual([...written.files], ['LUT/CINEWARM.VLT', 'LUT/LIST.TXT']);
  assert.equal(await fs.promises.readFile(path.join(root, 'LUT/LIST.TXT'), 'utf8'), 'CINEWARM.VLT\n');
  const verified = await verify(lutFiles);
  assert.equal(verified.ok, true);
  assert.equal(verified.verifiedOnly, true);
  for (const bad of ['LUT/../evil.vlt', 'LUT/CON.VLT', 'LUT/bad.']) {
    const res = await copy([sdFile(bad, 'x')]);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'SD_VERIFY');
  }
});

test('official restore IPC rejects unrelated camera models before opening a picker', async () => {
  const { handlers, calls } = await launch();
  for (const action of ['get', 'fetch', 'save']) {
    const result = await handlers.get(action + '-official-restore')({}, { modelId: 'dc-s5d', kind: 'bin' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'RESTORE_MODEL');
  }
  assert.equal(calls.length, 0);
});

test('main serializes apply, restore and status; forwards PCM payload unchanged; keeps progress IPC', async () => {
  const { handlers, runtime, windows: [window], calls } = await launch();
  let complete;
  runtime.apply = payload => {
    calls.push(payload);
    return new Promise(resolve => { complete = resolve; });
  };
  const payload = { pcm: new ArrayBuffer(88200), samples: 44100 };
  const pending = handlers.get('apply')({}, payload);
  assert.equal((await handlers.get('restore')()).busy, true);
  assert.equal((await handlers.get('status')()).busy, true);
  assert.equal(calls[0], payload);
  runtime.options.onProgress({ done: 2000, total: 44100 });
  assert.equal(calls[1][0], 'progress');
  assert.deepEqual(calls[1][1], { done: 2000, total: 44100 });
  let closePrevented = false;
  window.emit('close', { preventDefault() { closePrevented = true; } });
  assert.equal(closePrevented, true);
  let reloadPrevented = false;
  window.webContents.emit('before-input-event', { preventDefault() { reloadPrevented = true; } }, { key: 'r', meta: true });
  assert.equal(reloadPrevented, true);
  complete({ ok: true });
  assert.equal((await pending).ok, true);
  assert.equal((await handlers.get('restore')()).ok, true);
  runtime.apply = async () => { throw new Error('backend error text'); };
  assert.equal((await handlers.get('apply')({}, payload)).error, 'backend error text');
  assert.equal((await handlers.get('status')()).connected, false);
});

test('renderer CSP allows Ant Design styles and local audio, with no inline scripts or remote resources', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.ok(html.includes("script-src 'self';"));
  assert.ok(html.includes("style-src 'self' 'unsafe-inline';"));
  assert.ok(html.includes("img-src 'self' data: blob:;"));
  assert.ok(html.includes("media-src 'self' blob: data:;"));
  assert.ok(html.includes("connect-src 'self';"));
  assert.ok(!html.includes('https://'));
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.ok(match[1].includes('src='));
    assert.equal(match[2].trim(), '');
    const source = /src="([^"]+)"/.exec(match[1])[1];
    assert.ok(fs.existsSync(path.join(__dirname, '..', source)), `missing local resource: ${source}`);
  }
});

test('sound batch IPC holds the device lock through the entire batch and exposes explicit channels', async () => {
  const { handlers, runtime } = await launch();
  let finish;
  let received;
  runtime.soundBatch = (kind, payload) => {
    received = { kind, payload };
    return new Promise(resolve => { finish = resolve; });
  };
  const payload = { indices: [1, 20, 21], pcm: new ArrayBuffer(2), samples: 1 };
  const pending = handlers.get('apply-slots')({}, payload);
  assert.equal(received.kind, 'apply');
  assert.equal(received.payload, payload);
  for (const channel of ['status', 'dump', 'restore-all', 'restore-id', 'apply-slot', 'rename-sound']) {
    assert.equal((await handlers.get(channel)({}, { index: 1 })).busy, true, channel);
  }
  finish({ ok: false, failedIndex: 20, succeeded: [1] });
  const result = await pending;
  assert.equal(result.failedIndex, 20);
  assert.deepEqual(result.succeeded, [1]);
  assert.equal((await handlers.get('status')()).connected, false);
});

test('driver IPC shares the camera lock in both directions and sanitizes uninstall options', async () => {
  const { handlers, runtime, calls } = await launch();
  assert.equal((await handlers.get('driver-status')()).supported, false);
  for (const driverChannel of ['driver-status', 'driver-install', 'driver-uninstall']) {
    let finish;
    runtime[driverChannel === 'driver-status' ? 'driverStatus' : driverChannel === 'driver-install' ? 'installDriver' : 'uninstallDriver'] = () => new Promise(resolve => { finish = resolve; });
    const pending = handlers.get(driverChannel)({}, { removeCertificate: true });
    for (const channel of ['status', 'apply', 'restore', 'dump', 'apply-slots', 'driver-install', 'driver-uninstall', 'driver-status']) {
      assert.equal((await handlers.get(channel)({}, {})).busy, true, `${driverChannel} locks ${channel}`);
    }
    assert.equal(handlers.get('mock-configure')({}, {}).ok, false);
    finish({ ok: true });
    assert.equal((await pending).ok, true);
  }
  let finishApply;
  runtime.apply = () => new Promise(resolve => { finishApply = resolve; });
  const camera = handlers.get('apply')({}, {});
  assert.equal((await handlers.get('driver-install')()).busy, true);
  finishApply({ ok: true });
  await camera;
  runtime.uninstallDriver = async options => { calls.push(options); return { ok: true }; };
  await handlers.get('driver-uninstall')({}, { removeCertificate: 'yes', scriptPath: 'untrusted.ps1' });
  assert.equal(calls.at(-1).removeCertificate, false);
  assert.deepEqual(Object.keys(calls.at(-1)), ['removeCertificate']);
  await handlers.get('driver-uninstall')({}, { removeCertificate: true });
  assert.equal(calls.at(-1).removeCertificate, true);
});

test('external links use an exact main-process allowlist', async () => {
  const { handlers, calls } = await launch();
  for (const url of ['http://zadig.akeo.ie/', 'https://zadig.akeo.ie', 'https://zadig.akeo.ie/evil', 'https://zadig.akeo.ie.evil/', 'http://github.com/USER-HFC/Lumix_Tool', 'https://github.com/USER-HFC/Lumix_Tool/evil', 'https://github.com/USER-HFC/Lumix_Tool/', 'file:///tmp/evil', null]) {
    assert.equal((await handlers.get('open-external')({}, url)).ok, false);
  }
  assert.equal(calls.length, 0);
  assert.equal((await handlers.get('open-external')({}, 'https://zadig.akeo.ie/')).ok, true);
  assert.equal((await handlers.get('open-external')({}, 'https://github.com/USER-HFC/Lumix_Tool')).ok, true);
  assert.deepEqual(calls, ['https://zadig.akeo.ie/', 'https://github.com/USER-HFC/Lumix_Tool']);
});

test('preload exposes explicit driver methods and fixes the Zadig and GitHub URLs', () => {
  let api;
  const calls = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
    ipcRenderer: { invoke: (...args) => { calls.push(args); } }, webUtils: {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), { require: () => electron });
  api.driverStatus(); api.installDriver(); api.uninstallDriver({ removeCertificate: true }); api.openZadig('https://evil.example/'); api.openGithub('https://evil.example/');
  assert.equal(calls[0][0], 'driver-status');
  assert.equal(calls[1][0], 'driver-install');
  assert.equal(calls[2][0], 'driver-uninstall');
  assert.equal(calls[2][1].removeCertificate, true);
  assert.deepEqual(calls[3], ['open-external', 'https://zadig.akeo.ie/']);
  assert.deepEqual(calls[4], ['open-external', 'https://github.com/USER-HFC/Lumix_Tool']);
});

test('Vite development HTML keeps refresh scripts external and only adds the local WebSocket origin', async () => {
  const { createServer } = await import('vite');
  const server = await createServer({ root: path.resolve(__dirname, '..') });
  try {
    const html = await server.transformIndexHtml('/', fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    assert.ok(html.includes("script-src 'self';"));
    assert.ok(html.includes("connect-src 'self' ws://127.0.0.1:5173;"));
    assert.ok(html.includes('src="/@lumix-refresh"'));
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      assert.ok(match[1].includes('src='), 'development must not inject an inline script');
      assert.equal(match[2].trim(), '');
    }
    let refreshHandler;
    server.config.plugins.find(plugin => plugin.name === 'development-csp').configureServer({
      middlewares: { use: (_route, handler) => { refreshHandler = handler; } },
    });
    let script;
    refreshHandler({}, { setHeader() {}, end(value) { script = value; } });
    assert.ok(script.includes('from "/@react-refresh"'));
    assert.ok(!script.includes('__BASE__'));
  } finally { await server.close(); }
});

test('memory scan holds the shared device lock and forwards scan progress', async () => {
  const { handlers, runtime, calls } = await launch();
  let finish;
  runtime.scanMemory = () => new Promise(resolve => { finish = resolve; });
  runtime.memoryMap = version => ({ ok: true, map: { bodyVersion: version } });
  const pending = handlers.get('scan-memory')();
  for (const channel of ['status', 'dump', 'apply-slots', 'restore-id', 'driver-install', 'scan-memory']) {
    assert.equal((await handlers.get(channel)({}, {})).busy, true, channel);
  }
  runtime.options.onProgress({ phase: 'scan', done: 1024, total: 8192 });
  assert.equal(calls.at(-1)[1].phase, 'scan');
  assert.equal(handlers.get('memory-map')({}, '0x0290').map.bodyVersion, '0x0290');
  finish({ ok: true });
  assert.equal((await pending).ok, true);
  assert.equal((await handlers.get('status')()).connected, false);
});

test('memory export saves the main-process cached map through a native dialog', async () => {
  const { handlers, runtime, calls } = await launch({ saveResult: { canceled: false, filePath: '/tmp/map.json' } });
  const map = { bodyVersion: '0x0290', scannedAt: 'now', start: '0x8F000000', length: 1024, runs: [] };
  runtime.memoryMap = version => ({ ok: true, map: version === '0x0290' ? map : null });
  assert.equal((await handlers.get('export-memory')({}, '0x0208')).ok, false);
  assert.equal(calls.length, 0);
  assert.equal((await handlers.get('export-memory')({}, '0x0290')).ok, true);
  assert.equal(calls[0].saveDialog.defaultPath, 'LumixTool-memory-0x0290.json');
  assert.equal(calls[1].filename, '/tmp/map.json');
  assert.deepEqual(JSON.parse(calls[1].data), map);
  const canceled = await launch();
  canceled.runtime.memoryMap = () => ({ ok: true, map });
  assert.equal((await canceled.handlers.get('export-memory')({}, '0x0290')).canceled, true);
  assert.equal(canceled.calls.length, 1);
});

test('preload exposes only explicit memory scan/cache/export channels', () => {
  let api;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), { require: () => ({
    contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
    ipcRenderer: { invoke: (...args) => { calls.push(args); } }, webUtils: {},
  }) });
  api.scanMemory(); api.memoryMap('0x0290'); api.exportMemory('0x0290');
  assert.deepEqual(calls, [['scan-memory'], ['memory-map', '0x0290'], ['export-memory', '0x0290']]);
});

test('main serializes the open-gate unlock and forwards only booleans', async () => {
  const { handlers, runtime, calls } = await launch();
  let complete;
  runtime.setUnlock = enable => {
    calls.push(enable);
    if (enable === false) return Promise.resolve({ ok: true, unlocked: false });
    return new Promise(resolve => { complete = resolve; });
  };
  const pending = handlers.get('set-unlock')({}, true);
  assert.equal((await handlers.get('status')()).busy, true);
  assert.equal(calls[0], true);
  complete({ ok: true, unlocked: true });
  assert.deepEqual(await pending, { ok: true, unlocked: true });
  await handlers.get('set-unlock')({}, 'yes');
  assert.equal(calls[1], false);
});

test('preload exposes the open-gate unlock and flash persistence channels', () => {
  let api;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), { require: () => ({
    contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
    ipcRenderer: { invoke: (...args) => { calls.push(args); } }, webUtils: {},
  }) });
  api.setUnlock(true);
  api.setUnlock('yes');
  api.setUnlock({ enable: true, cinema: true });
  api.stageFlashUnlock({ action: 'install', cinema: true });
  api.verifyFlashUnlock({ action: 'install', cinema: true });
  api.cancelFlashUnlock();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['set-unlock', true],
    ['set-unlock', false],
    ['set-unlock', { enable: true, cinema: true }],
    ['flash-stage', { action: 'install', cinema: true }],
    ['flash-verify', { action: 'install', cinema: true }],
    ['flash-cancel'],
  ]);
});
