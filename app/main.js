const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, nativeTheme, shell } = require('electron');
const { Runtime } = require('./runtime');
const palette = require(path.join(__dirname, 'src', 'palette.json'));
const luminolRelease = require(path.join(__dirname, 'src', 'luminol-release.json'));
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? palette.dark : palette.light).bg;
const { createOfficialRestore } = require(path.join(__dirname, 'official-restore.js'));
const { listLuminolReleases, fetchLuminolRelease } = require(path.join(__dirname, 'luminol-releases.js'));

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
  // Release builds ship standalone Python under resources/python.
  bundledPython: app.isPackaged
    ? (process.platform === 'win32'
        ? path.join(process.resourcesPath, 'python', 'python.exe')
        : process.platform === 'darwin'
          ? path.join(process.resourcesPath, 'python', 'bin', 'python3')
          : null)
    : null,
  mock: process.env.LUMIXTOOL_MOCK === '1',
  autoTriggerFlash: process.env.LUMIXTOOL_MOCK === '1',
  onProgress: progress => {
    if (win && !win.isDestroyed()) win.webContents.send('progress', progress);
  },
});

function createWindow() {
  win = new BrowserWindow({
    width: 1220, height: 850, minWidth: 960, minHeight: 700,
    backgroundColor: windowBackground(), title: 'LumixTool',
    autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false);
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
    const detail = process.platform === 'darwin'
      ? `程序所在路径：\n${appDir}\n\n请检查应用包是否完整或文件权限是否正常，建议将 LumixTool.app 移至「应用程序」目录后再打开。`
      : `程序所在文件夹：\n${appDir}\n\n这个文件夹的权限只允许你的账户访问，Windows 的界面沙箱进程读不到其中的文件。\n\n解决办法（任选其一）：\n1. 把整个 LumixTool 文件夹移到桌面或「文档」等系统默认目录再运行；\n2. 在 cmd 中给 Users 组读取权限：\n   icacls "${appDir}" /grant *S-1-5-32-545:(OI)(CI)RX /T`;
    dialog.showMessageBoxSync({
      type: 'error', title: 'LumixTool 无法启动',
      message: 'LumixTool 的界面进程无法读取程序文件，窗口打不开。',
      detail,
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
      detail: process.platform === 'win32'
        ? '建议等待完成。退出会中断相机操作；已启动的管理员驱动脚本可能继续运行。'
        : '建议等待完成。退出会中断当前相机操作。',
      buttons: ['继续等待', '退出'], defaultId: 0, cancelId: 0,
    });
    if (answer === 0) event.preventDefault();
  });
  win.on('closed', () => { win = null; });
  if (process.env.LUMIXTOOL_DEV_URL) win.loadURL(process.env.LUMIXTOOL_DEV_URL);
  else win.loadFile(path.join(__dirname, 'renderer-dist', 'index.html'));
}

nativeTheme.on('updated', () => {
  if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground());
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
      allowRestricted: options?.allowRestricted === true,
      allowPartitions: Array.isArray(options?.allowPartitions)
        ? options.allowPartitions.filter(x => typeof x === 'string')
        : [],
      lang: typeof options?.lang === 'string' ? options.lang : 'zh',
    });
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
});
const officialRestore = createOfficialRestore({
  cacheDir: path.join(userData, 'official-restore'),
  async chooseTarget(name) {
    const root = await detectCameraSdRoot();
    const result = await dialog.showSaveDialog(win, {
      defaultPath: root ? path.join(root, name) : name,
      filters: [{ name, extensions: [path.extname(name).slice(1)] }],
      properties: ['showOverwriteConfirmation'],
    });
    return result.canceled ? null : result.filePath;
  },
});
ipcMain.handle('get-official-restore', (_event, options) => officialRestore.get(options));
ipcMain.handle('fetch-official-restore', (_event, options) => officialRestore.fetch(options));
ipcMain.handle('save-official-restore', (_event, options) => officialRestore.save(options));

ipcMain.handle('copy-firmware-to-sd', async (_event, options) => {
  const sourcePath = options?.sourcePath;
  const expectedSha256 = options?.expectedSha256;
  const suggestedName = typeof options?.suggestedName === 'string' && options.suggestedName.trim()
    ? path.basename(options.suggestedName.trim())
    : 'S5___V30.bin';
  if (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath)) {
    return { ok: false, error: '无效的源固件文件路径。' };
  }
  const picked = await dialog.showSaveDialog(win, {
    title: '选择存储卡根目录保存固件',
    defaultPath: suggestedName,
    filters: [
      { name: 'LUMIX 固件文件', extensions: ['bin', 'upd', 'BIN', 'UPD'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (picked.canceled || !picked.filePath) {
    return { ok: true, canceled: true };
  }
  return runtime.copyFirmwareToSd({
    sourcePath,
    destPath: picked.filePath,
    expectedSha256,
  });
});
// A missing or ambiguous drive leaves the directory picker at its usual location.
async function detectCameraSdRoot() {
  if (process.platform === 'darwin') {
    try {
      const entries = await fs.promises.readdir('/Volumes');
      const matches = [];
      for (const name of entries) {
        if (!name || name.startsWith('.')) continue;
        const root = path.join('/Volumes', name);
        try {
          const real = await fs.promises.realpath(root);
          if (real === '/') continue;
          const info = await fs.promises.stat(root);
          if (!info.isDirectory()) continue;
          if (name.toUpperCase() === 'LUMIX') {
            matches.push(root);
            continue;
          }
          const hasDcim = await fs.promises.stat(path.join(root, 'DCIM')).then(s => s.isDirectory(), () => false);
          const hasDk = await fs.promises.stat(path.join(root, 'S5_DK.BIN')).then(s => s.isFile(), () => false);
          if (hasDcim || hasDk) matches.push(root);
        } catch {}
      }
      return matches.length === 1 ? matches[0] : undefined;
    } catch {
      return undefined;
    }
  }
  if (process.platform !== 'win32') return undefined;
  const query = `
    foreach ($drive in [IO.DriveInfo]::GetDrives()) {
      try {
        if ($drive.DriveType -ne 'Removable' -or !$drive.IsReady) { continue }
        $root = $drive.RootDirectory.FullName
        if ($drive.VolumeLabel -eq 'LUMIX' -or
            [IO.Directory]::Exists([IO.Path]::Combine($root, 'DCIM')) -or
            [IO.File]::Exists([IO.Path]::Combine($root, 'S5_DK.BIN'))) { $root }
      } catch { continue }
    }`;
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query],
      { windowsHide: true, timeout: 3000 }, (error, stdout) => {
        const roots = stdout.trim().split(/\r?\n/);
        resolve(!error && roots.length === 1 && /^[A-Z]:\\$/i.test(roots[0]) ? roots[0] : undefined);
      });
  });
}

function validateSdPackage(options) {
  const list = Array.isArray(options?.files) ? options.files : [];
  const invalid = (rel, error) => ({ ok: false, code: 'SD_VERIFY', path: rel, error });
  if (!list.length || list.length > 64) return invalid('', '文件列表无效。');
  const files = [];
  const names = new Set();
  let total = 0;
  for (const item of list) {
    const rel = typeof item?.path === 'string' ? item.path.replace(/\\/g, '/') : '';
    if (!/^(S5_DK\.BIN|(?:MODS|LUT)\/[A-Za-z0-9_.-]+)$/i.test(rel) || rel.endsWith('.') ||
        /^(?:MODS|LUT)\/(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(rel) || names.has(rel.toLowerCase())) {
      return invalid(rel, '文件名无效或重复。');
    }
    names.add(rel.toLowerCase());
    const b64 = typeof item?.base64 === 'string' ? item.base64 : '';
    if (b64.length > 4 * 1024 * 1024) return invalid(rel, '文件过大。');
    const buffer = Buffer.from(b64, 'base64');
    if (!buffer.length || buffer.toString('base64') !== b64) return invalid(rel, '源文件为空或编码无效。');
    total += buffer.length;
    if (total > 16 * 1024 * 1024) return invalid(rel, '文件总大小超出限制。');
    files.push({ rel, buffer });
  }
  return { ok: true, files, total };
}

async function sdFileMatches(target, expected, required) {
  try {
    const info = await fs.promises.lstat(target);
    if (!info.isFile()) throw new Error('目标不是普通文件。');
    let actualBytes = info.size;
    if (info.size === expected.length) {
      const contents = await fs.promises.readFile(target);
      if (contents.equals(expected)) return true;
      actualBytes = contents.length;
    }
    if (!required) return false;
    throw Object.assign(new Error('文件内容校验失败。'), { expectedBytes: expected.length, actualBytes });
  } catch (error) {
    if (!required && error.code === 'ENOENT') return false;
    throw Object.assign(error, { sdCode: 'SD_VERIFY' });
  }
}

async function replaceSdFile(target, buffer) {
  const temp = path.join(path.dirname(target), `.lumix-${require('node:crypto').randomUUID()}.tmp`);
  let handle = await fs.promises.open(temp, 'wx');
  let pending = true;
  try {
    await handle.writeFile(buffer);
    try {
      await handle.sync();
    } catch (error) {
      throw Object.assign(error, { sdCode: 'SD_SYNC' });
    }
    await handle.close();
    handle = undefined;
    await sdFileMatches(temp, buffer, true);
    await fs.promises.rename(temp, target);
    pending = false;
  } finally {
    if (handle) await handle.close().catch(() => {});
    if (pending) await fs.promises.unlink(temp).catch(() => {});
  }
}

async function checkSdDirectory(root, rel, create) {
  if (!rel.includes('/')) return;
  const dir = path.dirname(path.join(root, rel));
  let info;
  try {
    info = await fs.promises.lstat(dir);
  } catch (error) {
    if (!create || error.code !== 'ENOENT') throw error;
    await fs.promises.mkdir(dir);
    info = await fs.promises.lstat(dir);
  }
  if (!info.isDirectory()) throw new Error('目标子目录无效。');
}

async function processSdPackage(options, verifiedOnly) {
  const source = validateSdPackage(options);
  if (!source.ok) return source;
  const { files, total } = source;
  let rel = '';
  let code = verifiedOnly ? 'SD_VERIFY' : 'SD_WRITE';
  try {
    const picked = await dialog.showOpenDialog(win, {
      title: '选择 SD 卡根目录',
      defaultPath: options?.cardMethod === 'pcstorage' ? await detectCameraSdRoot() : undefined,
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.[0]) return { ok: true, canceled: true };
    const root = picked.filePaths[0];
    if (!verifiedOnly) {
      for (const file of files) {
        rel = file.rel;
        await checkSdDirectory(root, rel, true);
        const target = path.join(root, rel);
        if (!await sdFileMatches(target, file.buffer, false)) await replaceSdFile(target, file.buffer);
      }
    }
    code = 'SD_VERIFY';
    for (const file of files) {
      rel = file.rel;
      await checkSdDirectory(root, rel, false);
      await sdFileMatches(path.join(root, rel), file.buffer, true);
    }
    return { ok: true, directory: root, files: files.map(file => file.rel), bytes: total, verifiedOnly };
  } catch (error) {
    return {
      ok: false, code: error.sdCode || code, path: rel, error: error.message || String(error),
      ...(error.actualBytes === undefined ? {} : { actualBytes: error.actualBytes, expectedBytes: error.expectedBytes }),
    };
  }
}

ipcMain.handle('copy-sd-package', (_event, options) => processSdPackage(options, false));
ipcMain.handle('verify-sd-package', (_event, options) => processSdPackage(options, true));
ipcMain.handle('list-luminol-releases', (_event, options = {}) => listLuminolReleases({
  source: options?.source || 'auto',
  repo: options?.repo,
  repos: options?.repos,
}));
ipcMain.handle('fetch-luminol-release', (_event, options = {}) => fetchLuminolRelease({
  source: options?.source || 'auto',
  repo: options?.repo,
  repos: options?.repos,
  tag: options?.tag,
  release: options?.release,
  cacheDir: path.join(app.getPath('userData'), 'cache'),
}));

function resolveBundledLuminolFirmware(variant) {
  const safeVariant = variant === 'net' ? 'net' : 'base';
  const entry = luminolRelease?.firmwares?.[safeVariant];
  const targetName = entry?.targetName || 'S5___V30.BIN';
  if (runtime.mock) {
    return {
      available: true,
      mock: true,
      path: `MOCK_BUNDLED:${safeVariant}`,
      size: entry?.expectedBytes || 90238464,
      targetName,
    };
  }
  const filename = entry?.bundledFilename;
  if (!filename) return { available: false, path: null, size: 0, targetName };
  const candidates = [];
  if (app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'luminol-firmware', filename));
  }
  candidates.push(path.join(__dirname, 'vendor', 'luminol-firmware', filename));
  for (const candidate of candidates) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && stat.size > 0) {
        return { available: true, path: candidate, size: stat.size, targetName };
      }
    } catch {}
  }
  return { available: false, path: null, size: 0, targetName };
}

ipcMain.handle('get-luminol-release', () => ({
  ok: true,
  version: luminolRelease.version,
  releaseDate: luminolRelease.releaseDate,
  source: luminolRelease.distribution?.mode || 'bundled',
  distribution: luminolRelease.distribution,
  firmwares: {
    base: resolveBundledLuminolFirmware('base'),
    net: resolveBundledLuminolFirmware('net'),
  },
}));

ipcMain.handle('install-luminol-to-sd', async (_event, options) => {
  const variant = options?.variant === 'net' ? 'net' : 'base';
  const skipFirmware = options?.skipFirmware === true;
  const source = validateSdPackage(options);
  if (!source.ok) return source;
  const bundled = resolveBundledLuminolFirmware(variant);
  let sourcePath = bundled.available ? bundled.path : null;
  if (typeof options?.firmwarePath === 'string' && path.isAbsolute(options.firmwarePath)) {
    sourcePath = options.firmwarePath;
  }
  if (!skipFirmware && !sourcePath) {
    return { ok: false, code: 'FW_MISSING', error: '当前安装包未内置该版本的底座固件，请先在步骤 2 选择本地 .bin 文件。' };
  }
  let destDir = null;
  if (runtime.mock) {
    destDir = 'MOCK_SD:/';
  } else {
    const picked = await dialog.showOpenDialog(win, {
      title: '选择 SD 卡根目录',
      defaultPath: options?.cardMethod === 'pcstorage' ? await detectCameraSdRoot() : undefined,
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.[0]) return { ok: true, canceled: true };
    destDir = picked.filePaths[0];
  }
  return runtime.installLuminolToSd({
    sourcePath,
    destDir,
    targetName: bundled.targetName || 'S5___V30.BIN',
    variant,
    files: source.files,
    skipFirmware,
    lang: typeof options?.lang === 'string' ? options.lang : 'zh',
  });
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
ipcMain.handle('set-luminol-ram', (_event, enable) => deviceOperation('set-luminol-ram', () => runtime.setLuminolRam(enable === true)));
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

app.whenReady().then(() => {
  logLine('app ready');
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch(error => logLine(`whenReady failed: ${error.stack || error}`));
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
