const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, nativeTheme, shell } = require('electron');
const { Runtime } = require('./runtime');
const afBoost = require('./af-boost');

const LOG = path.join(os.tmpdir(), 'lumixtool_startup.log');
function logLine(message) {
  try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${message}\n`); } catch {}
}
logLine('--- LumixTool boot ---');
process.on('uncaughtException', error => logLine(`uncaught: ${error.stack || error}`));
process.on('unhandledRejection', error => logLine(`rejection: ${error?.stack || error}`));
if (!app || typeof app.whenReady !== 'function') {
  logLine('FATAL: Electron API missing; clear ELECTRON_RUN_AS_NODE.');
  process.exit(1);
}

app.setName('LumixTool');
const userData = path.join(app.getPath('appData'), 'LumixTool');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
let win = null;
let operation = null;
const runtime = new Runtime({
  configPath: path.join(app.getPath('userData'), 'config.json'),
  legacyConfigPath: path.join(app.getPath('appData'), 's5-focus-sound', 'config.json'),
  // Packaged builds unpack python/ from the asar so an external interpreter can read it.
  scriptPath: path.join(__dirname.replace(/app\.asar$/, 'app.asar.unpacked'), 'python', 's5focus.py'),
  // Release builds ship the official Windows embeddable Python under resources/python.
  bundledPython: app.isPackaged && process.platform === 'win32' ? path.join(process.resourcesPath, 'python', 'python.exe') : null,
  mock: process.env.LUMIXTOOL_MOCK === '1',
  autoTriggerFlash: process.env.LUMIXTOOL_MOCK === '1',
  onProgress: progress => {
    if (win && !win.isDestroyed()) win.webContents.send('progress', progress);
  },
});

function createWindow() {
  win = new BrowserWindow({
    width: 1220, height: 850, minWidth: 960, minHeight: 700,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141414' : '#f5f5f5', title: 'LumixTool',
    autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.on('before-input-event', (event, input) => {
    if (operation && (input.key === 'F5' || ((input.control || input.meta) && input.key.toLowerCase() === 'r'))) event.preventDefault();
  });
  win.webContents.on('did-fail-load', (_event, code, description) => logLine(`PAGE LOAD FAILED ${code} ${description}`));
  // Electron 45 uses the console-message event's details object.
  win.webContents.on('console-message', event => logLine(`RENDERER: ${event.level} ${event.message}`));
  win.webContents.on('render-process-gone', (_event, details) => {
    logLine(`RENDERER EXIT: ${details.reason} (exitCode ${details.exitCode}) appDir=${path.dirname(process.execPath)}`);
    if (details.reason !== 'launch-failed') return;
    // Chromium's sandboxed renderer runs with a restricted token that can only
    // read files the Users/Everyone groups may read. Folders whose ACL grants
    // only the owner (seen on a custom-ACL data drive) make it fail to start,
    // and the app would otherwise exit without ever showing a window.
    const appDir = path.dirname(process.execPath);
    dialog.showMessageBoxSync({
      type: 'error', title: 'LumixTool 无法启动',
      message: 'LumixTool 的界面进程无法读取程序文件，窗口打不开。',
      detail: `程序所在文件夹：\n${appDir}\n\n这个文件夹的权限只允许你的账户访问，Windows 的界面沙箱进程读不到其中的文件。\n\n解决办法（任选其一）：\n1. 把整个 LumixTool 文件夹移到桌面或「文档」等系统默认目录再运行；\n2. 在 cmd 中给 Users 组读取权限：\n   icacls "${appDir}" /grant *S-1-5-32-545:(OI)(CI)RX /T`,
      buttons: ['退出'],
    });
    app.quit();
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.once('did-finish-load', () => logLine('PAGE LOADED'));
  win.on('close', event => {
    if (!operation || operation === 'status' || operation === 'driver-status') return;
    const answer = dialog.showMessageBoxSync(win, {
      type: 'warning', title: '操作尚未完成',
      message: '设备操作正在进行，确定退出 LumixTool？',
      detail: '建议等待完成。退出会中断相机操作；已启动的管理员驱动脚本可能继续运行。',
      buttons: ['继续等待', '退出'], defaultId: 0, cancelId: 0,
    });
    if (answer === 0) event.preventDefault();
  });
  win.on('closed', () => { win = null; });
  if (process.env.LUMIXTOOL_DEV_URL) win.loadURL(process.env.LUMIXTOOL_DEV_URL);
  else win.loadFile(path.join(__dirname, 'renderer-dist', 'index.html'));
}

nativeTheme.on('updated', () => {
  if (win && !win.isDestroyed()) win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#141414' : '#f5f5f5');
});

// Serialize device access even if more than one renderer request arrives.
async function deviceOperation(name, callback) {
  if (operation) return { ok: false, busy: true, error: '另一个操作正在进行，请等待完成。' };
  operation = name;
  try { return await callback(); }
  catch (error) { return { ok: false, connected: false, error: error.message || String(error) }; }
  finally { operation = null; }
}

ipcMain.handle('env', () => runtime.environment());
ipcMain.handle('pick-python', async () => {
  if (operation) return { ok: false, error: '请等待相机操作完成后再更换 Python。' };
  const result = await dialog.showOpenDialog(win, {
    title: '为 LumixTool 选择 Python 3', properties: ['openFile'],
    filters: process.platform === 'win32' ? [{ name: 'Python', extensions: ['exe'] }] : [],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return runtime.setPython(result.filePaths[0]);
});
ipcMain.handle('pick-audio', async () => {
  if (operation && operation !== 'status') return null;
  const result = await dialog.showOpenDialog(win, {
    title: '选择替换音效', properties: ['openFile'],
    filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus'] }],
  });
  return result.canceled ? null : result.filePaths[0] || null;
});
ipcMain.handle('pick-firmware', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '选择待校验的 S5 固件文件 (.bin / .upd)', properties: ['openFile'],
    filters: [
      { name: 'LUMIX 固件文件', extensions: ['bin', 'upd', 'BIN', 'UPD'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const filePath = result.filePaths[0];
  try {
    const stat = await fs.promises.stat(filePath);
    return { path: filePath, name: path.basename(filePath), size: stat.size };
  } catch {
    return { path: filePath, name: path.basename(filePath), size: 0 };
  }
});
ipcMain.handle('verify-firmware', async (_event, filePath, options) => {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    return { ok: false, error: '无效的固件文件路径。' };
  }
  try {
    return await runtime.verifyFirmware(filePath, {
      strict: options?.strict === true,
      requireGate: options?.requireGate === true,
      requireUnlockSwitches: options?.requireUnlockSwitches === true,
      allowPartitions: Array.isArray(options?.allowPartitions)
        ? options.allowPartitions.filter(x => typeof x === 'string')
        : [],
      lang: typeof options?.lang === 'string' ? options.lang : 'zh',
    });
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
});
ipcMain.handle('read-file', async (_event, filename) => {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new Error('无效的文件路径。');
  const stat = await fs.promises.stat(filename);
  if (!stat.isFile() || stat.size > 100 * 1024 * 1024) throw new Error('请选择不超过 100 MB 的音频文件。');
  return fs.promises.readFile(filename);
});
ipcMain.handle('status', () => deviceOperation('status', () => runtime.inspect()));
ipcMain.handle('driver-status', () => deviceOperation('driver-status', () => runtime.driverStatus()));
ipcMain.handle('driver-install', () => deviceOperation('driver-install', () => runtime.installDriver()));
ipcMain.handle('driver-uninstall', (_event, options) => deviceOperation('driver-uninstall', () => runtime.uninstallDriver({ removeCertificate: options?.removeCertificate === true })));
const ALLOWED_EXTERNAL_URLS = new Set([
  'https://zadig.akeo.ie/',
  'https://github.com/USER-HFC/Lumix_Tool',
]);
ipcMain.handle('open-external', async (_event, url) => {
  if (!ALLOWED_EXTERNAL_URLS.has(url)) return { ok: false, error: '不允许打开此链接。' };
  try { await shell.openExternal(url); return { ok: true }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('dump', () => deviceOperation('dump', () => runtime.inspect()));
ipcMain.handle('scan-memory', () => deviceOperation('scan-memory', () => runtime.scanMemory()));
const DUMP_BLOCK = 1024;
const DUMP_DRAM_START = 0x80000000;
const DUMP_DRAM_END = 0xA0000000;
const DUMP_MAX_BYTES = 64 * 1024 * 1024;

function validateDumpParams(start, length) {
  if (!Number.isInteger(start) || !Number.isInteger(length)
      || start % DUMP_BLOCK !== 0 || length <= 0 || length % DUMP_BLOCK !== 0
      || start < DUMP_DRAM_START || start + length > DUMP_DRAM_END || length > DUMP_MAX_BYTES) {
    return `地址范围无效：必须按 1 KiB 对齐，位于 0x80000000–0xA0000000 内且单次不超过 ${DUMP_MAX_BYTES / 1048576} MiB。`;
  }
  return null;
}

async function promptDumpMemoryPath(start, length, suggestedName) {
  const kib = Math.round(length / 1024);
  const startHex = `0x${(start >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
  const defaultName = typeof suggestedName === 'string' && suggestedName.trim()
    ? suggestedName.trim().replace(/[<>:"/\\|?*]+/g, '_')
    : `DC-S5-ram-${startHex}-${kib}KiB.bin`;
  const result = await dialog.showSaveDialog(win, {
    title: '保存相机内存 Dump (.bin)',
    defaultPath: defaultName,
    filters: [{ name: '二进制 Dump', extensions: ['bin'] }],
  });
  if (result.canceled || !result.filePath) return { ok: true, canceled: true };
  return { ok: true, path: result.filePath };
}

ipcMain.handle('pick-dump-memory-path', async (_event, options = {}) => {
  if (operation && operation !== 'status') return { ok: false, busy: true, error: '另一个操作正在进行，请等待完成。' };
  const start = Number(options?.start);
  const length = Number(options?.length);
  const rangeError = validateDumpParams(start, length);
  if (rangeError) return { ok: false, error: rangeError };
  return promptDumpMemoryPath(start, length, options?.suggestedName);
});

ipcMain.handle('pick-calibration-dir', async () => {
  if (operation && operation !== 'status') return { ok: false, busy: true, error: '另一个操作正在进行，请等待完成。' };
  const result = await dialog.showOpenDialog(win, {
    title: '选择设备校准区备份保存目录',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths?.[0]) return { ok: true, canceled: true };
  return { ok: true, dir: result.filePaths[0] };
});

ipcMain.handle('dump-memory', async (_event, options = {}) => {
  const start = Number(options?.start);
  const length = Number(options?.length);
  const rangeError = validateDumpParams(start, length);
  if (rangeError) return { ok: false, error: rangeError };
  let outPath = options?.outPath;
  if (outPath != null) {
    if (typeof outPath !== 'string' || !path.isAbsolute(outPath)) {
      return { ok: false, error: '输出文件路径无效。' };
    }
  } else {
    if (operation) return { ok: false, busy: true, error: '另一个操作正在进行，请等待完成。' };
    const picked = await promptDumpMemoryPath(start, length, options?.suggestedName);
    if (picked.canceled || !picked.path) return { ok: true, canceled: true };
    outPath = picked.path;
  }
  return deviceOperation('dump-memory', () => runtime.dumpMemory({ start, length, outPath }));
});

ipcMain.handle('dump-calibration', async (_event, options = {}) => {
  let outDir = options?.outDir;
  if (outDir != null) {
    if (typeof outDir !== 'string' || !path.isAbsolute(outDir)) {
      return { ok: false, error: '请选择有效的备份目录。' };
    }
  } else {
    if (operation) return { ok: false, busy: true, error: '另一个操作正在进行，请等待完成。' };
    const result = await dialog.showOpenDialog(win, {
      title: '选择设备校准区备份保存目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths?.[0]) return { ok: true, canceled: true };
    outDir = result.filePaths[0];
  }
  return deviceOperation('dump-calibration', () => runtime.dumpCalibration({ outDir }));
});
ipcMain.handle('set-unlock', (_event, payload) => {
  const normalized = payload && typeof payload === 'object'
    ? { enable: payload.enable === true, cinema: payload.cinema === true }
    : payload === true;
  return deviceOperation('set-unlock', () => runtime.setUnlock(normalized));
});
ipcMain.handle('flash-stage', (_event, options) => deviceOperation('flash-stage', () => runtime.stageFlashUnlock(options || {})));
ipcMain.handle('flash-verify', (_event, options) => deviceOperation('flash-verify', () => runtime.verifyFlashUnlock(options || {})));
ipcMain.handle('flash-cancel', () => deviceOperation('flash-cancel', () => runtime.cancelFlashUnlock()));
ipcMain.handle('set-update-bypass', (_event, enable) => deviceOperation('set-update-bypass', () => runtime.setUpdateBypass(enable === true)));
ipcMain.handle('set-lut', (_event, options) => deviceOperation('set-lut', () => runtime.setLut(options || {})));
ipcMain.handle('upload-lut-slot', (_event, options) => deviceOperation('upload-lut-slot', () => runtime.uploadLutSlot(options || {})));
ipcMain.handle('save-vlt', async (_event, { filename, content } = {}) => {
  if (typeof content !== 'string' || !content.length) return { ok: false, error: 'VLT 内容为空。' };
  const safeName = (typeof filename === 'string' && filename.trim() ? filename.trim() : 'CUSTOM.VLT');
  const result = await dialog.showSaveDialog(win, {
    title: '保存松下 .VLT 文件（请保存到 SD 卡根目录）',
    defaultPath: safeName,
    filters: [{ name: 'Panasonic VLT', extensions: ['VLT', 'vlt'] }],
  });
  if (result.canceled || !result.filePath) return { ok: true, canceled: true };
  await fs.promises.writeFile(result.filePath, content, 'ascii');
  return { ok: true, path: result.filePath };
});
ipcMain.handle('memory-map', (_event, version) => runtime.memoryMap(version));
ipcMain.handle('export-memory', (_event, version) => deviceOperation('export-memory', async () => {
  const cached = runtime.memoryMap(version);
  if (!cached.ok || !cached.map) return { ok: false, error: cached.error || '请先扫描内存。' };
  const result = await dialog.showSaveDialog(win, {
    title: '导出内存扫描 JSON', defaultPath: `LumixTool-memory-${cached.map.bodyVersion}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { ok: true, canceled: true };
  await fs.promises.writeFile(result.filePath, JSON.stringify(cached.map, null, 2), 'utf8');
  return { ok: true };
}));
ipcMain.handle('apply-slot', (_event, payload) => deviceOperation('apply-slot', () => runtime.soundBatch('apply', { ...payload, indices: [payload?.index] })));
ipcMain.handle('apply-slots', (_event, payload) => deviceOperation('apply-slots', () => runtime.soundBatch('apply', payload)));
ipcMain.handle('restore-id', (_event, payload) => deviceOperation('restore-id', () => runtime.soundBatch('restore', { ...payload, indices: [payload?.index] })));
ipcMain.handle('restore-all', (_event, payload) => deviceOperation('restore-all', () => runtime.soundBatch('restore', { version: payload?.version })));
ipcMain.handle('rename-sound', (_event, payload) => deviceOperation('rename-sound', () => runtime.renameSound(payload)));
ipcMain.handle('apply', (_event, payload) => deviceOperation('apply', () => runtime.apply(payload)));
ipcMain.handle('restore', () => deviceOperation('restore', () => runtime.restore()));
ipcMain.handle('mock-configure', (_event, options) => {
  if (operation) return { ok: false, error: '请等待当前操作完成。' };
  return runtime.configureMock(options);
});

const AF_ASSETS_DIR = path.join(__dirname.replace(/app\.asar$/, 'app.asar.unpacked'), 'assets', 'af-boost');
ipcMain.handle('af-boost-assets', () => {
  const pluginPath = path.join(AF_ASSETS_DIR, 'AF_BOOST.S5P');
  const multiPath = path.join(AF_ASSETS_DIR, 'HM_D_NW.BIN');
  const sngPath = path.join(AF_ASSETS_DIR, 'HM_SNG.BIN');
  return {
    ok: true,
    plugin: fs.existsSync(pluginPath) ? afBoost.inspectS5pPlugin(pluginPath) : null,
    multi: fs.existsSync(multiPath) ? afBoost.inspectCdnnModel(multiPath, 6) : null,
    portrait: fs.existsSync(sngPath) ? afBoost.inspectCdnnModel(sngPath, 2) : null,
  };
});
ipcMain.handle('af-boost-pick-sd', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '选择相机 SD 卡根目录（例如 G:\\）',
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths?.[0]) return { ok: true, canceled: true };
  return { ok: true, dir: result.filePaths[0] };
});
ipcMain.handle('af-boost-pick-file', async (_event, kind) => {
  const isPlugin = kind === 'plugin';
  const result = await dialog.showOpenDialog(win, {
    title: isPlugin ? '选择 Luminol 流式对焦插件 (.s5p)' : '选择 CDNN 对焦识别模型 (.bin)',
    properties: ['openFile'],
    filters: isPlugin
      ? [{ name: 'Luminol Plugin', extensions: ['s5p', 'S5P'] }]
      : [{ name: 'CDNN Model (4 MiB)', extensions: ['bin', 'BIN'] }],
  });
  if (result.canceled || !result.filePaths?.[0]) return { ok: true, canceled: true };
  const filePath = result.filePaths[0];
  if (isPlugin) return afBoost.inspectS5pPlugin(filePath);
  const expected = kind === 'multi' ? 6 : (kind === 'portrait' ? 2 : null);
  return afBoost.inspectCdnnModel(filePath, expected);
});
ipcMain.handle('af-boost-deploy-sd', (_event, options = {}) => {
  try {
    return afBoost.deployAfBoostToSd(options || {});
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
});
ipcMain.handle('af-boost-remove-sd', (_event, sdRoot) => {
  try {
    return afBoost.removeAfBoostFromSd(sdRoot);
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
});
ipcMain.handle('af-boost-read-bench', (_event, sdRoot) => {
  try {
    return afBoost.readSdBenchmarks(sdRoot);
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
});
ipcMain.handle('af-boost-export-feedback', (_event, options = {}) => {
  try {
    return afBoost.buildAfFeedbackReport(options || {});
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
});

app.whenReady().then(() => {
  logLine('app ready');
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch(error => logLine(`whenReady failed: ${error.stack || error}`));
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
