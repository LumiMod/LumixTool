const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { DriverManager, DRIVER_SCENARIOS, DRIVER_RESULTS } = require('./driver');
const { EXPECTED_FILE_SIZE, verifyFirmwareFile } = require('./firmware-safety');
const mockTable = require('./mock-sound-table.json');
const { START, END, BLOCK, TAIL_BYTES, validMap, liveRegions, planAllocation, markRange, mockMemoryMap, hexAddress } = require('./memory.mjs');
const SCRATCH_VIRTUAL = START - 0x80000000;
const isScratch = addr => Number(addr) >= SCRATCH_VIRTUAL && Number(addr) < END - 0x80000000;
// Stock sound-table entries point into the firmware program image (virtual
// 0x06280000..0x07280000 on 2.90). Anything else was patched, including entries
// written to the 0x8B5B0000 scratch briefly used in commit e59b596.
const isStockAddress = addr => Number(addr) >= 0x06280000 && Number(addr) < 0x07280000;
const validIndex = index => Number.isInteger(index) && index >= 0 && index < 28;
const validHex = hex => typeof hex === 'string' && /^[0-9a-f]{64}$/i.test(hex);
const DRAM_START = 0x80000000;
const DRAM_END = 0xA0000000;
const LIVE_PLATFORMS = new Set(['win32', 'darwin']);
const DARWIN_PYTHON_PATHS = [
  '/opt/homebrew/bin/python3',
  '/usr/local/bin/python3',
  '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
  '/Library/Developer/CommandLineTools/usr/bin/python3',
  '/Applications/Xcode.app/Contents/Developer/usr/bin/python3',
];

function resolveDarwinPythonCandidates() {
  const found = DARWIN_PYTHON_PATHS.filter(candidate => {
    try { return fs.existsSync(candidate); } catch { return false; }
  });
  for (const dir of String(process.env.PATH || '').split(':')) {
    if (!dir || dir === '/usr/bin') continue;
    const candidate = path.join(dir, 'python3');
    try {
      if (fs.existsSync(candidate)) found.push(candidate);
    } catch {}
  }
  const hasRealSystemPython = [
    '/Library/Developer/CommandLineTools/usr/bin/python3',
    '/Applications/Xcode.app/Contents/Developer/usr/bin/python3',
  ].some(candidate => {
    try { return fs.existsSync(candidate); } catch { return false; }
  });
  if (hasRealSystemPython) found.push('/usr/bin/python3');
  return found;
}
const MAX_DUMP_BYTES = 64 * 1024 * 1024;
const CALIBRATION_START = 0x862A0000;
const CALIBRATION_LENGTH = 0x80000;
const CALIBRATION_PARTITIONS = [
  { id: 'eep_ow_a', file: 'eep_ow_a_0x862A0000.bin', offset: 0x00000, start: 0x862A0000, length: 0x20000, label: '用户覆写区 A (eep_ow_a)' },
  { id: 'eep_ow_b', file: 'eep_ow_b_0x862C0000.bin', offset: 0x20000, start: 0x862C0000, length: 0x20000, label: '用户覆写区 B (eep_ow_b)' },
  { id: 'eep_adj',  file: 'eep_adj_0x862E0000.bin',  offset: 0x40000, start: 0x862E0000, length: 0x20000, label: '工厂校准区 (eep_adj)' },
  { id: 'eep_fix',  file: 'eep_fix_0x86300000.bin',  offset: 0x60000, start: 0x86300000, length: 0x20000, label: '工厂固定区 (eep_fix)' },
];

function validateDumpRange(start, length) {
  if (!Number.isInteger(start) || !Number.isInteger(length)
      || start % BLOCK !== 0 || length <= 0 || length % BLOCK !== 0
      || start < DRAM_START || start + length > DRAM_END || length > MAX_DUMP_BYTES) {
    throw new Error(`地址范围无效：必须按 1 KiB 对齐，位于 0x80000000–0xA0000000 内且单次不超过 ${MAX_DUMP_BYTES / 1048576} MiB。`);
  }
}

function formatTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function pcmBuffer(payload) {
  if (!payload || !Number.isInteger(payload.samples) || payload.samples < 1 || payload.samples > 132300) {
    throw new Error('采样数量无效：音频必须大于 0 秒且不超过 3 秒。');
  }
  let pcm;
  try { pcm = Buffer.from(payload.pcm); } catch { throw new Error('PCM 数据无效。'); }
  if (pcm.length !== payload.samples * 2) throw new Error('PCM size mismatch');
  return pcm;
}

// Keep partial stdout lines: PROGRESS and final JSON can be split anywhere.
function lineReader(callback) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  function consume(text, finish = false) {
    pending += text;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    if (finish && pending) { lines.push(pending); pending = ''; }
    for (const line of lines) if (line.trim()) callback(line.trim());
  }
  return { write: chunk => consume(decoder.write(chunk)), end: () => consume(decoder.end(), true) };
}

function parseResult({ code, stdout, stderr }) {
  const last = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
  try {
    const value = JSON.parse(last);
    if (value && typeof value === 'object' && !Array.isArray(value) && code === 0) return value;
  } catch {}
  return { ok: false, connected: false, error: [stderr.trim(), stdout.trim()].filter(Boolean).join('\n') || `后端未返回有效结果（退出码 ${code}）。` };
}

class Runtime {
  constructor({ configPath, legacyConfigPath, scriptPath, bundledPython = null, mock = false, autoTriggerFlash = false, onProgress = () => {}, platform = process.platform }) {
    Object.assign(this, { configPath, legacyConfigPath, scriptPath, bundledPython, mock, autoTriggerFlash: Boolean(autoTriggerFlash), onProgress, platform });
    this.python = null;
    this.mockState = {
      scenario: 'connected', failNext: false, custom: false,
      unlock: false, cinema: false, pb2State: 'stock', flashStaged: false,
      stagedFlash: null, flashTriggered: false,
      ramLuminolState: 'stock',
      lut: { enabled: false, mode: 'stock', playbackFix: false },
      updateBypass: false,
      driverScenario: 'ok', driverResult: 'success',
    };
    this.driver = new DriverManager({ platform, mock, mockState: this.mockState });
    this.mockEntries = mockTable.map(entry => ({ ...entry }));
    this.soundsPath = path.join(path.dirname(configPath), mock ? 'sounds-mock.json' : 'sounds.json');
    this.memoryPath = path.join(path.dirname(configPath), mock ? 'memory-maps-mock.json' : 'memory-maps.json');
    if (mock) {
      this.mockRam = Buffer.alloc(END - START, 0x55);
      for (const item of mockMemoryMap().runs) if (item.kind !== 'free-0x55') {
        this.mockRam.fill(item.kind === 'zero' ? 0 : 0xA7, Number(item.start) - START, Number(item.end) - START);
      }
    }
    this.batchContext = null;
    this.inconsistentSlots = new Set();
    // Never overwrite the new config, even if the legacy file is newer.
    if (!fs.existsSync(configPath) && fs.existsSync(legacyConfigPath)) {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.copyFileSync(legacyConfigPath, configPath, fs.constants.COPYFILE_EXCL);
    }
  }

  loadConfig() {
    try { return JSON.parse(fs.readFileSync(this.configPath, 'utf8')); } catch { return {}; }
  }

  loadSounds() {
    try { return JSON.parse(fs.readFileSync(this.soundsPath, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return {};
      throw new Error(`无法读取音效备份，请检查 ${this.soundsPath}：${error.message}`);
    }
  }

  saveSounds(sounds) {
    fs.mkdirSync(path.dirname(this.soundsPath), { recursive: true });
    const temporary = `${this.soundsPath}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(sounds, null, 2));
    fs.renameSync(temporary, this.soundsPath);
  }

  emitProgress(progress) {
    if (this.progressPhase) progress = { ...progress, phase: this.progressPhase };
    const batch = this.batchContext;
    this.onProgress(batch ? { ...progress, ...batch,
      overallDone: batch.completedUnits + progress.done,
      overallTotal: batch.count * progress.total } : progress);
  }

  supportsLiveUsb() {
    return LIVE_PLATFORMS.has(this.platform);
  }

  async dump() {
    if (this.mock) {
      if (!['connected', 'region-not-free', 'unverified'].includes(this.mockState.scenario)) return { ok: false, error: '模拟设备未就绪。' };
      return { ok: true, entries: this.mockEntries.map(entry => ({ ...entry })) };
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机读取仅支持 Windows 或 macOS 环境。' };
    return this.run(['dump']);
  }

  async soundTable(version) {
    if (typeof version !== 'string' || !/^0x[0-9a-f]{4}$/i.test(version)) return { ok: false, error: '无法识别机身版本，未保存音效备份。' };
    const table = await this.dump();
    if (!table.ok) return table;
    if (table.entries?.length !== 28 || new Set(table.entries.map(e => e.index)).size !== 28 ||
        table.entries.some(e => !validIndex(e.index) || !validHex(e.hex))) return { ok: false, error: '音效表数据不完整，未保存备份。' };
    const sounds = this.loadSounds();
    const key = version.toLowerCase();
    const saved = sounds[key] || { originals: {}, labels: {} };
    saved.originals ||= {};
    saved.labels ||= {};
    for (const entry of table.entries) {
      const raw = Buffer.from(entry.hex, 'hex');
      if (isStockAddress(raw.readUInt32LE(4)) && !Object.hasOwn(saved.originals, entry.index)) {
        saved.originals[entry.index] = entry.hex;
      }
    }
    sounds[key] = saved;
    this.saveSounds(sounds);
    return { ...table, version: key, ...saved };
  }

  async inspect() {
    const status = await this.status();
    if (!status.connected || status.error) return status;
    const soundTable = await this.soundTable(status.body_version);
    return { ...status, soundTable, ...(soundTable.ok ? {} : { error: soundTable.error }),
      memoryMap: this.memoryMap(status.body_version).map,
      custom: soundTable.ok ? liveRegions(soundTable.entries).length > 0 : status.custom };
  }

  loadMemoryMaps() {
    try {
      const maps = JSON.parse(fs.readFileSync(this.memoryPath, 'utf8'));
      return maps && typeof maps === 'object' && !Array.isArray(maps) ? maps : {};
    }
    catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return {};
      throw new Error(`无法读取内存扫描缓存，请检查 ${this.memoryPath}：${error.message}`);
    }
  }

  memoryMap(version) {
    if (typeof version !== 'string' || !/^0x[0-9a-f]{4}$/i.test(version)) return { ok: false, map: null, error: '无法识别机身版本。' };
    const key = version.toLowerCase();
    const map = this.loadMemoryMaps()[key];
    return { ok: true, map: validMap(map) && map.bodyVersion === key ? map : null };
  }

  saveMemoryMap(map) {
    if (!validMap(map)) throw new Error('内存扫描数据无效，请重新扫描。');
    const maps = this.loadMemoryMaps();
    maps[map.bodyVersion] = map;
    fs.mkdirSync(path.dirname(this.memoryPath), { recursive: true });
    fs.writeFileSync(`${this.memoryPath}.tmp`, JSON.stringify(maps, null, 2));
    fs.renameSync(`${this.memoryPath}.tmp`, this.memoryPath);
  }

  async scanMemory(expectedVersion) {
    const status = await this.status();
    if (!status.connected || status.error || !/^0x[0-9a-f]{4}$/i.test(status.body_version)) return { ok: false, error: status.error || '请先连接相机。' };
    const bodyVersion = status.body_version.toLowerCase();
    if (expectedVersion && expectedVersion.toLowerCase() !== bodyVersion) return { ok: false, error: '机身版本已变化，请刷新后重新扫描。' };
    this.progressPhase = 'scan';
    this.emitProgress({ done: 0, total: (END - START) / BLOCK });
    try {
      let result;
      if (this.mock) {
        for (let step = 1; step <= 20; step++) {
          await new Promise(resolve => setTimeout(resolve, 150));
          this.emitProgress({ done: Math.round((END - START) / BLOCK * step / 20), total: (END - START) / BLOCK });
        }
        const runs = [];
        for (let offset = 0; offset < this.mockRam.length; offset += BLOCK) {
          const block = this.mockRam.subarray(offset, offset + BLOCK);
          const kind = block.every(value => value === 0x55) ? 'free-0x55' : block.every(value => value === 0) ? 'zero'
            : block.subarray(0, 8).toString() === 'LMXTSLOT' ? 'lumixtool' : 'data';
          const previous = runs.at(-1);
          if (previous?.kind === kind) { previous.end = hexAddress(START + offset + BLOCK); previous.kib++; }
          else runs.push({ start: hexAddress(START + offset), end: hexAddress(START + offset + BLOCK), kind, kib: 1 });
        }
        result = { ok: true, start: hexAddress(START), length: END - START, runs };
      } else result = await this.run(['scan']);
      if (!result.ok) return result;
      const map = { scannedAt: new Date().toISOString(), bodyVersion, start: result.start, length: result.length, runs: result.runs };
      this.saveMemoryMap(map);
      return { ok: true, map };
    } finally { this.progressPhase = null; }
  }

  async dumpMemory({ start, length, outPath, phase = 'dump-mem', includeIdentify = false, requireV29 = false } = {}) {
    try { validateDumpRange(start, length); }
    catch (error) { return { ok: false, error: error.message }; }
    if (typeof outPath !== 'string' || !path.isAbsolute(outPath)) {
      return { ok: false, error: '输出文件路径无效。' };
    }
    const t0 = Date.now();
    const totalBlocks = length / BLOCK;
    this.progressPhase = phase;
    this.emitProgress({ done: 0, total: totalBlocks });
    try {
      if (this.mock) {
        if (requireV29 && this.mockState.scenario === 'unverified') {
          return {
            ok: false,
            error: '一键校准备份仅支持已验证的初代 DC-S5 (MC801) 固件 2.9 (0x0290)；其他机型或固件请改用通用 RAM Dump。',
          };
        }
        if (!['connected', 'region-not-free', 'unverified'].includes(this.mockState.scenario)) {
          return { ok: false, error: '模拟设备未就绪，请先连接相机。' };
        }
        const steps = 10;
        for (let step = 1; step <= steps; step++) {
          await new Promise(resolve => setTimeout(resolve, 40));
          this.emitProgress({ done: Math.round(totalBlocks * step / steps), total: totalBlocks });
        }
        const buf = Buffer.alloc(length);
        for (let off = 0; off < length; off += BLOCK) {
          const addr = start + off;
          if (addr >= START && addr + BLOCK <= END && this.mockRam) {
            this.mockRam.copy(buf, off, addr - START, addr - START + BLOCK);
          } else {
            buf.write(`LMXTDUMP:${hexAddress(addr)}`, off, 'ascii');
          }
        }
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, buf);
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        const bodyVersion = this.mockState.scenario === 'unverified' ? '0x0280' : '0x0290';
        const res = {
          ok: true,
          path: outPath,
          start: hexAddress(start),
          end: hexAddress(start + length),
          length,
          sha256,
          body_version: bodyVersion,
          elapsedMs: Date.now() - t0,
        };
        if (includeIdentify) {
          const idBuf = Buffer.alloc(32, 0);
          idBuf.write('MC801 MOCK CALIBRATION', 0, 'ascii');
          res.identify = { hex: idBuf.toString('hex'), ascii: idBuf.toString('ascii').replace(/[^\x20-\x7e]/g, '.') };
        }
        return res;
      }
      if (!this.supportsLiveUsb()) return { ok: false, error: '实机读取仅支持 Windows 或 macOS 环境。' };
      const res = await this.run([
        'dump-mem',
        hexAddress(start),
        String(length),
        outPath,
        includeIdentify ? '1' : '0',
        requireV29 ? '1' : '0',
      ]);
      return res.ok ? { ...res, elapsedMs: Date.now() - t0 } : res;
    } finally { this.progressPhase = null; }
  }

  async dumpCalibration({ outDir } = {}) {
    if (typeof outDir !== 'string' || !path.isAbsolute(outDir)) {
      return { ok: false, error: '请选择有效的备份目录。' };
    }
    const t0 = Date.now();
    const targetDir = path.join(outDir, `DC-S5-calibration-${formatTimestamp()}`);
    const combinedName = 'eeprom_all_0x862A0000_512KiB.bin';
    const combinedPath = path.join(targetDir, combinedName);
    const dumped = await this.dumpMemory({
      start: CALIBRATION_START,
      length: CALIBRATION_LENGTH,
      outPath: combinedPath,
      phase: 'dump-cal',
      includeIdentify: true,
      requireV29: true,
    });
    if (!dumped.ok) {
      try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch {}
      return dumped;
    }
    if (String(dumped.body_version || '').toLowerCase() !== '0x0290') {
      try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch {}
      return {
        ok: false,
        error: `一键校准备份仅支持初代 DC-S5 (MC801) 固件 2.9 (0x0290)，当前返回 ${dumped.body_version || '未知版本'}；请改用通用 RAM Dump。`,
      };
    }
    const raw = fs.readFileSync(combinedPath);
    const partitions = CALIBRATION_PARTITIONS.map(part => {
      const slice = raw.subarray(part.offset, part.offset + part.length);
      const filePath = path.join(targetDir, part.file);
      fs.writeFileSync(filePath, slice);
      const sha256 = crypto.createHash('sha256').update(slice).digest('hex');
      return {
        id: part.id,
        label: part.label,
        file: part.file,
        path: filePath,
        start: hexAddress(part.start),
        end: hexAddress(part.start + part.length),
        length: part.length,
        sha256,
      };
    });
    const manifest = {
      tool: 'LumixTool',
      model: 'DC-S5 (MC801)',
      bodyVersion: dumped.body_version || null,
      createdAt: new Date().toISOString(),
      note: 'Read-only RAM mirror backup of DC-S5 EEPROM/calibration regions (0x862A0000..0x86320000).',
      identify: dumped.identify || null,
      combined: {
        file: combinedName,
        start: dumped.start,
        end: dumped.end,
        length: dumped.length,
        sha256: dumped.sha256,
      },
      partitions: partitions.map(({ path: _p, ...rest }) => rest),
    };
    const manifestPath = path.join(targetDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    return {
      ok: true,
      dir: targetDir,
      manifestPath,
      bodyVersion: dumped.body_version || null,
      identify: dumped.identify || null,
      totalBytes: dumped.length,
      elapsedMs: Date.now() - t0,
      combined: manifest.combined,
      partitions,
    };
  }

  // Open-gate v1.5/v1.7 RAM unlock: expanded top-of-menu tables + live HDMI +
  // unlimited recording + optional Cinema Mode (Zero V-Log NR & Sharpening).
  async setUnlock(input) {
    let enable;
    let cinema = false;
    if (typeof input === 'boolean') {
      enable = input;
    } else if (input && typeof input === 'object' && typeof input.enable === 'boolean') {
      enable = input.enable;
      cinema = input.cinema === true;
    } else {
      return { ok: false, error: '解锁参数无效。' };
    }
    const wantCinema = enable && cinema;
    if (this.mock) {
      if (this.mockState.scenario === 'unverified') {
        return { ok: false, supported: false, error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' };
      }
      if (!['connected', 'region-not-free'].includes(this.mockState.scenario)) {
        return { ok: false, error: '模拟设备未就绪，请先连接相机。' };
      }
      this.progressPhase = enable ? 'unlock' : 'lock';
      const total = wantCinema ? 23 : 11;
      try {
        for (let step = 1; step <= total; step++) {
          await new Promise(resolve => setTimeout(resolve, 40));
          this.emitProgress({ done: step, total });
        }
        this.mockState.unlock = enable;
        this.mockState.cinema = wantCinema;
        return {
          ok: true,
          unlocked: enable,
          cinemaMode: wantCinema,
          verifiedWords: total,
          logs: [enable
            ? `纯 RAM 解锁完成：6K 片门全开 + 5.9K + 实时 HDMI + 不限时录制${wantCinema ? ' + Cinema Mode' : ''}`
            : '恢复并校验完成：已还原全部 RAM 补丁为原厂默认状态'],
        };
      } finally { this.progressPhase = null; }
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机解锁仅支持 Windows 或 macOS 环境。' };
    this.progressPhase = enable ? 'unlock' : 'lock';
    try { return await this.run(['set-unlock', enable ? '1' : '0', wantCinema ? '1' : '0']); }
    finally { this.progressPhase = null; }
  }

  async setLuminolRam(enable) {
    if (typeof enable !== 'boolean') {
      return { ok: false, error: 'Luminol RAM 引导参数无效。' };
    }
    if (this.mock) {
      if (this.mockState.scenario === 'unverified') {
        return { ok: false, supported: false, error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' };
      }
      if (!['connected', 'region-not-free'].includes(this.mockState.scenario)) {
        return { ok: false, error: '模拟设备未就绪，请先连接相机。' };
      }
      if (!enable && this.mockState.ramLuminolState === 'active') {
        return {
          ok: false,
          error: 'S5_DK.BIN 与插件当前已在内存中运行，为避免动态 Hook 残留，请直接拔出电池 5 秒后重新装回即可完全恢复原厂 RAM',
        };
      }
      this.progressPhase = enable ? 'luminol-ram-enable' : 'luminol-ram-disable';
      const total = enable ? 12 : 1;
      try {
        for (let step = 1; step <= total; step++) {
          await new Promise(resolve => setTimeout(resolve, 35));
          this.emitProgress({ done: step, total });
        }
        if (enable && this.mockState.ramLuminolState === 'active') {
          return {
            ok: true,
            enabled: true,
            state: 'active',
            alreadyActive: true,
            logs: ['Luminol Stage-1 与 S5_DK.BIN 当前已在 RAM 中运行，无需重复写入'],
          };
        }
        this.mockState.ramLuminolState = enable ? 'staged' : 'stock';
        return {
          ok: true,
          enabled: enable,
          state: this.mockState.ramLuminolState,
          ...(enable ? { loaderBytes: 984 } : {}),
          logs: [enable
            ? '已将 984 字节 Luminol Stage-1 引导器写入 RAM (0x870FA000)（0 字节写入 Flash）'
            : '已恢复原厂 RAM Hook（0x864759C6 / 0x86642F5C）并清理引导状态（0 字节写入 Flash）'],
        };
      } finally { this.progressPhase = null; }
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机写入仅支持 Windows 或 macOS 环境。' };
    this.progressPhase = enable ? 'luminol-ram-enable' : 'luminol-ram-disable';
    try { return await this.run(['set-luminol-ram', enable ? '1' : '0']); }
    finally { this.progressPhase = null; }
  }

  simulateFlashMenuTrigger() {
    if (!this.mock || !this.mockState.flashStaged || !this.mockState.stagedFlash) return false;
    this.mockState.flashTriggered = true;
    return true;
  }

  async stageFlashUnlock({ action, cinema = false, profile = 'opengate' } = {}) {
    if (action !== 'install' && action !== 'uninstall') {
      return { ok: false, error: 'Flash 持久化操作参数无效。' };
    }
    const normProfile = profile || 'opengate';
    if (normProfile !== 'opengate' && normProfile !== 'luminol') {
      return { ok: false, error: 'Flash 持久化配置类型无效。' };
    }
    const wantLuminol = normProfile === 'luminol';
    const wantCinema = action === 'install' && !wantLuminol && cinema === true;
    if (this.mock) {
      if (this.mockState.scenario === 'unverified') {
        return { ok: false, supported: false, error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' };
      }
      if (!['connected', 'region-not-free'].includes(this.mockState.scenario)) {
        return { ok: false, error: '模拟设备未就绪，请先连接相机。' };
      }
      if (this.mockState.pb2State === 'unknown') {
        return { ok: false, error: '检测到非标准 postboot2 内存内容，已拒绝写入 Flash。' };
      }
      if (this.mockState.flashTriggered) {
        return { ok: false, error: '检测到尚未校验的已触发 Flash 提交，请先执行校验后再重新暂存。' };
      }
      this.progressPhase = 'flash-stage';
      try {
        for (let step = 1; step <= 16; step++) {
          await new Promise(resolve => setTimeout(resolve, 40));
          this.emitProgress({ done: step, total: 16 });
        }
        this.mockState.flashStaged = true;
        this.mockState.stagedFlash = { action, cinema: wantCinema, profile: normProfile };
        this.mockState.flashTriggered = false;
        return { ok: true, staged: true, action, profile: normProfile, cinemaMode: wantCinema, pb2StateBefore: this.mockState.pb2State };
      } finally { this.progressPhase = null; }
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机写入仅支持 Windows 或 macOS 环境。' };
    this.progressPhase = 'flash-stage';
    const cliArgs = wantLuminol
      ? ['flash-stage', action, '0', 'luminol']
      : ['flash-stage', action, wantCinema ? '1' : '0'];
    try { return await this.run(cliArgs); }
    finally { this.progressPhase = null; }
  }

  async verifyFlashUnlock({ action, cinema = false, profile = 'opengate' } = {}) {
    if (action !== 'install' && action !== 'uninstall') {
      return { ok: false, error: 'Flash 校验参数无效。' };
    }
    const normProfile = profile || 'opengate';
    if (normProfile !== 'opengate' && normProfile !== 'luminol') {
      return { ok: false, error: 'Flash 校验配置类型无效。' };
    }
    const wantLuminol = normProfile === 'luminol';
    const wantCinema = action === 'install' && !wantLuminol && cinema === true;
    if (this.mock) {
      if (this.mockState.scenario === 'unverified') {
        return { ok: false, supported: false, error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' };
      }
      if (!['connected', 'region-not-free'].includes(this.mockState.scenario)) {
        return { ok: false, error: '模拟设备未就绪，请先连接相机。' };
      }
      const staged = this.mockState.stagedFlash;
      if (!this.mockState.flashStaged || !staged) {
        return {
          ok: false,
          notTriggered: true,
          error: '尚未检测到已暂存的 Flash 任务，请先执行暂存后再校验。',
        };
      }
      if (staged.action !== action || staged.cinema !== wantCinema || (staged.profile || 'opengate') !== normProfile) {
        return { ok: false, error: 'Flash 校验参数与暂存镜像不匹配。' };
      }
      if (!this.mockState.flashTriggered) {
        if (this.autoTriggerFlash) {
          this.mockState.flashTriggered = true;
        } else {
          return {
            ok: false,
            notTriggered: true,
            error: '尚未检测到相机菜单触发：请保持 USB 连接，在相机上打开 MENU → 视频 → 录制质量，看到列表后再点击「完成校验」。',
          };
        }
      }
      this.progressPhase = 'flash-verify';
      try {
        for (let step = 1; step <= 3; step++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          this.emitProgress({ done: step, total: 3 });
        }
        this.mockState.flashStaged = false;
        this.mockState.stagedFlash = null;
        this.mockState.flashTriggered = false;
        this.mockState.pb2State = action === 'install'
          ? (wantLuminol ? 'installed_luminol' : (wantCinema ? 'installed_cinema' : 'installed_standard'))
          : 'stock';
        return {
          ok: true,
          verified: true,
          action,
          profile: normProfile,
          cinemaMode: wantCinema,
          verifiedBytes: 2048,
        };
      } finally { this.progressPhase = null; }
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机校验仅支持 Windows 或 macOS 环境。' };
    this.progressPhase = 'flash-verify';
    const cliArgs = wantLuminol
      ? ['flash-verify', action, '0', 'luminol']
      : ['flash-verify', action, wantCinema ? '1' : '0'];
    try { return await this.run(cliArgs); }
    finally { this.progressPhase = null; }
  }

  async cancelFlashUnlock() {
    if (this.mock) {
      if (this.mockState.flashTriggered) {
        return {
          ok: false,
          alreadyTriggered: true,
          error: '相机已通过菜单触发 Flash 写入，无法取消。请点击「完成校验」核对结果。',
        };
      }
      const hadStaged = !!this.mockState.flashStaged;
      this.mockState.flashStaged = false;
      this.mockState.stagedFlash = null;
      this.mockState.flashTriggered = false;
      return hadStaged ? { ok: true, cancelled: true } : { ok: true, cancelled: false, alreadyClean: true };
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机操作仅支持 Windows 或 macOS 环境。' };
    this.progressPhase = 'flash-cancel';
    try { return await this.run(['flash-cancel']); }
    finally { this.progressPhase = null; }
  }

  async setLut({ enable, mode = 'fast', playbackFix = true } = {}) {
    if (typeof enable !== 'boolean') return { ok: false, error: 'LUT 参数无效。' };
    if (!['fast', 'lossless'].includes(mode)) return { ok: false, error: 'LUT 模式无效。' };
    if (this.mock) {
      if (this.mockState.scenario === 'unverified') {
        return { ok: false, supported: false, error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' };
      }
      if (!['connected', 'region-not-free'].includes(this.mockState.scenario)) {
        return { ok: false, error: '模拟设备未就绪，请先连接相机。' };
      }
      this.progressPhase = enable ? 'lut-enable' : 'lut-restore';
      try {
        const steps = enable ? 16 : 4;
        for (let step = 1; step <= steps; step++) {
          await new Promise(resolve => setTimeout(resolve, 60));
          this.emitProgress({ done: step, total: steps });
        }
        this.mockState.lut = enable
          ? { enabled: true, mode, playbackFix: !!playbackFix }
          : { enabled: false, mode: 'stock', playbackFix: false };
        return { ok: true, ...this.mockState.lut };
      } finally { this.progressPhase = null; }
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机写入仅支持 Windows 或 macOS 环境。' };
    this.progressPhase = enable ? 'lut-enable' : 'lut-restore';
    try {
      return await this.run(['set-lut', enable ? '1' : '0', mode, playbackFix ? '1' : '0']);
    } finally { this.progressPhase = null; }
  }

  async uploadLutSlot({ slot = 0, beefBase64 = '' } = {}) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 4) return { ok: false, error: 'LUT 槽位必须为 0..4。' };
    const buf = Buffer.from(String(beefBase64 || ''), 'base64');
    if (buf.length !== 2920 || buf.readUInt32LE(0) !== 0x0001BEEF) {
      return { ok: false, error: '无效的 0xBEEF LUT 数据。' };
    }
    if (this.mock) {
      if (this.mockState.scenario === 'unverified') {
        return { ok: false, supported: false, error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' };
      }
      if (!['connected', 'region-not-free'].includes(this.mockState.scenario)) {
        return { ok: false, error: '模拟设备未就绪，请先连接相机。' };
      }
      this.progressPhase = 'lut-upload';
      try {
        for (let step = 1; step <= 10; step++) {
          await new Promise(resolve => setTimeout(resolve, 40));
          this.emitProgress({ done: step, total: 10 });
        }
        return { ok: true, slot, addr: hexAddress(0x862B6000 + slot * 0xC00), bytes: 2920 };
      } finally { this.progressPhase = null; }
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机写入仅支持 Windows 或 macOS 环境。' };
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumixtool-lut-'));
    const filename = path.join(directory, 'slot.beef');
    this.progressPhase = 'lut-upload';
    try {
      fs.writeFileSync(filename, buf);
      return await this.run(['upload-lut', String(slot), filename]);
    } finally {
      this.progressPhase = null;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }

  mockUpdateBypassInfo(scenario = this.mockState.scenario, enabled = !!this.mockState.updateBypass) {
    if (scenario === 'unverified') {
      return {
        supported: false,
        firmware: 'MC801 2.9',
        switchOn: false,
        codeState: 'unknown',
        verifyBypassed: false,
        menuCodeUnlocked: false,
        btnState: 2,
        menuUnlocked: false,
        blockingGates: [],
        safetyBlockingGates: [],
        blockingGateDetails: [],
        readyToFlash: false,
        canRestore: false,
        error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9',
      };
    }
    return {
      supported: true,
      firmware: 'MC801 2.9',
      switchOn: enabled,
      codeState: 'stock',
      verifyBypassed: enabled,
      menuCodeUnlocked: false,
      btnState: enabled ? 4 : 2,
      menuUnlocked: enabled,
      blockingGates: enabled ? [] : ['USB/服务模式禁止更新标志 (0x88AA0DE4=1)'],
      safetyBlockingGates: [],
      blockingGateDetails: enabled ? [] : [{ id: 'gate1', kind: 'usb', addr: '0x88AA0DE4', value: '1' }],
      readyToFlash: enabled,
      canRestore: enabled,
      codeRaw: '0xD021',
      switchRaw: enabled ? '0x0001' : '0x0000',
      menuCodeRaw: '0x2102',
    };
  }

  async setUpdateBypass(enable) {
    if (typeof enable !== 'boolean') return { ok: false, error: '固件更新解锁参数无效。' };
    if (this.mock) {
      if (this.mockState.scenario === 'unverified') {
        return { ok: false, supported: false, error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' };
      }
      if (!['connected', 'region-not-free'].includes(this.mockState.scenario)) {
        return { ok: false, error: '模拟设备未就绪，请先连接相机。' };
      }
      this.progressPhase = enable ? 'update-bypass' : 'update-restore';
      try {
        const total = enable ? 6 : 3;
        for (let step = 1; step <= total; step++) {
          await new Promise(resolve => setTimeout(resolve, 60));
          this.emitProgress({ done: step, total });
        }
        this.mockState.updateBypass = enable;
        return { ok: true, updateBypass: this.mockUpdateBypassInfo(this.mockState.scenario, enable) };
      } finally { this.progressPhase = null; }
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机解锁仅支持 Windows 或 macOS 环境。' };
    this.progressPhase = enable ? 'update-bypass' : 'update-restore';
    try { return await this.run(['set-update-bypass', enable ? '1' : '0']); }
    finally { this.progressPhase = null; }
  }

  async verifyFirmware(filePath, options = {}) {
    return verifyFirmwareFile(filePath, {
      strict: options?.strict === true,
      requireGate: options?.requireGate === true,
      requireUnlockSwitches: options?.requireUnlockSwitches === true,
      allowRestricted: options?.allowRestricted === true,
      allowPartitions: Array.isArray(options?.allowPartitions) ? options.allowPartitions : [],
      lang: typeof options?.lang === 'string' ? options.lang : 'zh',
    });
  }

  async copyFirmwareToSd({ sourcePath, destPath, expectedSha256 } = {}) {
    if (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath)) {
      return { ok: false, error: '无效的源固件文件路径。' };
    }
    if (typeof destPath !== 'string' || !path.isAbsolute(destPath)) {
      return { ok: false, error: '请选择有效的存储卡保存路径。' };
    }
    if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(expectedSha256)) {
      return { ok: false, error: '请先完成固件安全检测后再拷贝到存储卡。' };
    }
    const resolvedSrc = path.resolve(sourcePath);
    const resolvedDest = path.resolve(destPath);
    if (resolvedSrc.toLowerCase() === resolvedDest.toLowerCase()) {
      return { ok: false, error: '目标位置不能与原固件文件相同，请选择存储卡根目录保存。' };
    }
    let stat;
    try {
      stat = await fs.promises.stat(resolvedSrc);
    } catch {
      return { ok: false, error: `找不到源固件文件：${resolvedSrc}` };
    }
    if (!stat.isFile() || stat.size !== EXPECTED_FILE_SIZE) {
      return { ok: false, error: '源固件文件大小异常，请重新校验后再拷贝。' };
    }

    const t0 = Date.now();
    const tmpPath = `${resolvedDest}.lumixtmp`;
    const totalKib = Math.max(1, Math.floor(stat.size / 1024));
    const hash = crypto.createHash('sha256');
    let copied = 0;
    let lastReport = 0;
    let srcHandle = null;
    let dstHandle = null;
    this.progressPhase = 'copy-firmware';
    try {
      await fs.promises.mkdir(path.dirname(resolvedDest), { recursive: true });
      this.emitProgress({ done: 0, total: totalKib });
      srcHandle = await fs.promises.open(resolvedSrc, 'r');
      dstHandle = await fs.promises.open(tmpPath, 'w');
      const chunk = Buffer.allocUnsafe(256 * 1024);
      while (true) {
        const { bytesRead } = await srcHandle.read(chunk, 0, chunk.length, null);
        if (bytesRead <= 0) break;
        const slice = bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead);
        await dstHandle.write(slice, 0, slice.length, null);
        hash.update(slice);
        copied += bytesRead;
        if (copied - lastReport >= 1024 * 1024 || copied >= stat.size) {
          lastReport = copied;
          this.emitProgress({ done: Math.min(totalKib, Math.floor(copied / 1024)), total: totalKib });
        }
      }
      await dstHandle.sync();
      await dstHandle.close();
      dstHandle = null;
      await srcHandle.close();
      srcHandle = null;

      const actualSha = hash.digest('hex');
      if (copied !== EXPECTED_FILE_SIZE || actualSha !== expectedSha256.toLowerCase()) {
        try { fs.unlinkSync(tmpPath); } catch {}
        return { ok: false, error: '源固件在拷贝期间发生变化（SHA-256 不一致），已取消保存。' };
      }
      await fs.promises.rename(tmpPath, resolvedDest);
      const destName = path.basename(resolvedDest);
      const hasConflictMc801e = destName.toLowerCase() === 'mc801.upd'
        && fs.existsSync(path.join(path.dirname(resolvedDest), 'MC801e.upd'));
      return {
        ok: true,
        path: resolvedDest,
        fileName: destName,
        bytes: copied,
        sha256: actualSha,
        hasConflictMc801e,
        elapsedMs: Date.now() - t0,
      };
    } catch (error) {
      if (dstHandle) { try { await dstHandle.close(); } catch {} }
      if (srcHandle) { try { await srcHandle.close(); } catch {} }
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      return { ok: false, error: error.message || String(error) };
    } finally {
      this.progressPhase = null;
    }
  }

  async installLuminolToSd({
    sourcePath,
    destDir,
    targetName = 'S5___V30.BIN',
    variant = 'base',
    files = [],
    skipFirmware = false,
    lang = 'zh',
  } = {}) {
    const safeVariant = variant === 'net' ? 'net' : 'base';
    const safeTargetName = typeof targetName === 'string' && /^[A-Z0-9_.-]{1,12}$/i.test(targetName.trim())
      ? targetName.trim()
      : 'S5___V30.BIN';
    const t0 = Date.now();
    const totalPluginBytes = files.reduce((sum, item) => sum + (item?.buffer?.length || 0), 0);

    if (this.mock) {
      const stages = skipFirmware
        ? [{ phase: 'luminol-sd-copy-mods', steps: Math.max(2, files.length) }]
        : [
            { phase: 'luminol-sd-safety', steps: 2 },
            { phase: 'luminol-sd-copy-fw', steps: 6 },
            { phase: 'luminol-sd-verify-fw', steps: 4 },
            { phase: 'luminol-sd-copy-mods', steps: Math.max(2, files.length) },
          ];
      try {
        for (const s of stages) {
          this.progressPhase = s.phase;
          for (let i = 1; i <= s.steps; i++) {
            await new Promise(resolve => setTimeout(resolve, 45));
            this.emitProgress({ done: i, total: s.steps, phase: s.phase });
          }
        }
        return {
          ok: true,
          mock: true,
          skipFirmware,
          variant: safeVariant,
          directory: destDir || 'MOCK_SD:/',
          firmwareName: skipFirmware ? null : safeTargetName,
          firmwareSha256: skipFirmware ? null : (safeVariant === 'net' ? 'b' : 'a').repeat(64),
          firmwareBytes: skipFirmware ? 0 : EXPECTED_FILE_SIZE,
          pluginFiles: files.map(f => f.rel),
          totalPluginBytes,
          elapsedMs: Date.now() - t0,
        };
      } finally {
        this.progressPhase = null;
      }
    }

    if (!skipFirmware && (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath))) {
      return { ok: false, code: 'FW_MISSING', error: '未找到可用的 Luminol 底座固件文件。' };
    }
    if (typeof destDir !== 'string' || !path.isAbsolute(destDir)) {
      return { ok: false, code: 'SD_DIR', error: '请选择有效的 SD 卡根目录。' };
    }

    const resolvedDir = path.resolve(destDir);

    // Hard red-line: reject SD card root containing MC801e.upd
    try {
      const entries = await fs.promises.readdir(resolvedDir);
      if (entries.some(name => name.toLowerCase() === 'mc801e.upd')) {
        return { ok: false, code: 'MC801E_CONFLICT', error: '检测到 SD 卡根目录存在高危文件 MC801e.upd，已中止操作。请先删除 MC801e.upd。' };
      }
    } catch (error) {
      return { ok: false, code: 'SD_DIR', error: `无法读取 SD 卡目录：${error.message || error}` };
    }

    let readbackSha = null;
    let readTotal = 0;
    const tmpPath = path.join(resolvedDir, `.lumix-${crypto.randomUUID()}.tmp`);
    let srcHandle = null;
    let dstHandle = null;

    try {
      if (!skipFirmware) {
        const resolvedSrc = path.resolve(sourcePath);
        const resolvedDest = path.join(resolvedDir, safeTargetName);

        // Stage 1: Safe-Updater strict verification on source firmware
        this.progressPhase = 'luminol-sd-safety';
        this.emitProgress({ done: 0, total: 1, phase: 'luminol-sd-safety' });
        let verifyRes;
        try {
          verifyRes = await verifyFirmwareFile(resolvedSrc, {
            strict: true,
            allowPartitions: safeVariant === 'net' ? ['rootfs1'] : [],
            lang,
          });
        } catch (error) {
          return { ok: false, code: 'FW_VERIFY', error: error.message || String(error) };
        }
        if (!verifyRes?.ok || !verifyRes?.safe || !verifyRes?.sha256) {
          const reason = verifyRes?.error || verifyRes?.summary || '固件未通过 Safe-Updater 安全校验。';
          return { ok: false, code: 'FW_UNSAFE', error: reason, verifyResult: verifyRes };
        }
        this.emitProgress({ done: 1, total: 1, phase: 'luminol-sd-safety' });

        const expectedSha = verifyRes.sha256.toLowerCase();
        const totalKib = Math.max(1, Math.floor(EXPECTED_FILE_SIZE / 1024));

        // Stage 2: Stream copy firmware (~90 MiB) to SD root + fsync + atomic rename
        this.progressPhase = 'luminol-sd-copy-fw';
        this.emitProgress({ done: 0, total: totalKib, phase: 'luminol-sd-copy-fw' });
        const writeHash = crypto.createHash('sha256');
        let copied = 0;
        let lastReport = 0;
        srcHandle = await fs.promises.open(resolvedSrc, 'r');
        dstHandle = await fs.promises.open(tmpPath, 'w');
        const chunk = Buffer.allocUnsafe(256 * 1024);
        while (true) {
          const { bytesRead } = await srcHandle.read(chunk, 0, chunk.length, null);
          if (bytesRead <= 0) break;
          const slice = bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead);
          await dstHandle.write(slice, 0, slice.length, null);
          writeHash.update(slice);
          copied += bytesRead;
          if (copied - lastReport >= 1024 * 1024 || copied >= EXPECTED_FILE_SIZE) {
            lastReport = copied;
            this.emitProgress({ done: Math.min(totalKib, Math.floor(copied / 1024)), total: totalKib, phase: 'luminol-sd-copy-fw' });
          }
        }
        await dstHandle.sync();
        await dstHandle.close();
        dstHandle = null;
        await srcHandle.close();
        srcHandle = null;

        if (copied !== EXPECTED_FILE_SIZE || writeHash.digest('hex') !== expectedSha) {
          await fs.promises.unlink(tmpPath).catch(() => {});
          return { ok: false, code: 'FW_COPY_HASH', error: '源固件在拷贝期间发生变化（SHA-256 不一致），已取消保存。' };
        }
        await fs.promises.rename(tmpPath, resolvedDest);

        // Stage 3: Full 90 MiB readback SHA-256 verification from SD card
        this.progressPhase = 'luminol-sd-verify-fw';
        this.emitProgress({ done: 0, total: totalKib, phase: 'luminol-sd-verify-fw' });
        const readbackHash = crypto.createHash('sha256');
        lastReport = 0;
        srcHandle = await fs.promises.open(resolvedDest, 'r');
        while (true) {
          const { bytesRead } = await srcHandle.read(chunk, 0, chunk.length, null);
          if (bytesRead <= 0) break;
          const slice = bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead);
          readbackHash.update(slice);
          readTotal += bytesRead;
          if (readTotal - lastReport >= 1024 * 1024 || readTotal >= EXPECTED_FILE_SIZE) {
            lastReport = readTotal;
            this.emitProgress({ done: Math.min(totalKib, Math.floor(readTotal / 1024)), total: totalKib, phase: 'luminol-sd-verify-fw' });
          }
        }
        await srcHandle.close();
        srcHandle = null;

        readbackSha = readbackHash.digest('hex');
        if (readTotal !== EXPECTED_FILE_SIZE || readbackSha !== expectedSha) {
          await fs.promises.unlink(resolvedDest).catch(() => {});
          return { ok: false, code: 'FW_READBACK_MISMATCH', error: 'SD 卡固件读回 SHA-256 校验失败，已删除损坏文件，请检查存储卡或读卡器后重试。' };
        }
      }

      // Stage 4: Copy & byte-for-byte verify S5_DK.BIN, MODS/LIST.TXT, and selected plugins
      this.progressPhase = 'luminol-sd-copy-mods';
      const totalFiles = Math.max(1, files.length);
      this.emitProgress({ done: 0, total: totalFiles, phase: 'luminol-sd-copy-mods' });
      for (let idx = 0; idx < files.length; idx++) {
        const item = files[idx];
        const target = path.join(resolvedDir, item.rel);
        const dir = path.dirname(target);
        await fs.promises.mkdir(dir, { recursive: true });
        const fileTmp = path.join(dir, `.lumix-${crypto.randomUUID()}.tmp`);
        let fh = null;
        try {
          fh = await fs.promises.open(fileTmp, 'wx');
          await fh.writeFile(item.buffer);
          await fh.sync();
          await fh.close();
          fh = null;
          const readBack = await fs.promises.readFile(fileTmp);
          if (!readBack.equals(item.buffer)) {
            throw new Error(`文件 ${item.rel} 读回校验失败。`);
          }
          await fs.promises.rename(fileTmp, target);
        } catch (err) {
          if (fh) await fh.close().catch(() => {});
          await fs.promises.unlink(fileTmp).catch(() => {});
          throw err;
        }
        const finalRead = await fs.promises.readFile(target);
        if (!finalRead.equals(item.buffer)) {
          return { ok: false, code: 'SD_VERIFY', path: item.rel, error: `插件文件 ${item.rel} 校验失败。` };
        }
        this.emitProgress({ done: idx + 1, total: totalFiles, phase: 'luminol-sd-copy-mods' });
      }

      return {
        ok: true,
        skipFirmware,
        variant: safeVariant,
        directory: resolvedDir,
        firmwareName: skipFirmware ? null : safeTargetName,
        firmwareSha256: readbackSha,
        firmwareBytes: readTotal,
        pluginFiles: files.map(f => f.rel),
        totalPluginBytes,
        elapsedMs: Date.now() - t0,
      };
    } catch (error) {
      if (dstHandle) await dstHandle.close().catch(() => {});
      if (srcHandle) await srcHandle.close().catch(() => {});
      await fs.promises.unlink(tmpPath).catch(() => {});
      return { ok: false, code: 'SD_WRITE', error: error.message || String(error) };
    } finally {
      this.progressPhase = null;
    }
  }

  renameSound({ version, index, label } = {}) {
    if (typeof version !== 'string' || !validIndex(index) || typeof label !== 'string' || label.length > 80) return { ok: false, error: '音效名称无效（最多 80 字）。' };
    const sounds = this.loadSounds();
    const saved = sounds[version.toLowerCase()];
    if (!saved) return { ok: false, error: '请先连接并读取音效表。' };
    saved.labels[index] = label.trim();
    this.saveSounds(sounds);
    return { ok: true, labels: saved.labels };
  }

  async testPython(executable) {
    return new Promise(resolve => {
      const child = spawn(executable, ['-c', 'import sys;print(sys.version_info[0])'], { windowsHide: true });
      let output = '';
      const timer = setTimeout(() => { child.kill(); resolve(false); }, 8000);
      child.stdout.on('data', data => { output += data; });
      child.stderr.resume();
      child.on('error', () => { clearTimeout(timer); resolve(false); });
      child.on('close', code => { clearTimeout(timer); resolve(code === 0 && output.trim() === '3'); });
    });
  }

  async findPython() {
    if (this.python) return this.python;
    const platformCandidates = this.platform === 'darwin'
      ? resolveDarwinPythonCandidates()
      : [
          this.platform === 'win32' && 'C:\\Users\\28985\\.dsh\\dsh-runtimes\\dsh-next-primary-runtime\\dependencies\\python\\python.exe',
          'python3', 'python', 'py',
        ];
    const candidates = [...new Set([
      this.loadConfig().python,
      process.env.LUMIXTOOL_PYTHON,
      this.bundledPython,
      process.env.S5_PYTHON,
      ...platformCandidates,
    ].filter(Boolean))];
    for (const candidate of candidates) {
      if (await this.testPython(candidate)) return (this.python = candidate);
    }
    return null;
  }

  async setPython(executable) {
    if (!await this.testPython(executable)) return { ok: false, error: '所选文件不是可用的 Python 3。请检查路径后重试。' };
    const config = { ...this.loadConfig(), python: executable };
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2));
    this.python = executable;
    return { ok: true, python: executable };
  }

  async environment() {
    return {
      python: this.mock ? (this.mockState.scenario === 'python-missing' ? null : 'Mock · 无需 Python') : await this.findPython(),
      platform: this.platform, mock: this.mock, mockState: this.mock ? { ...this.mockState } : null,
      userData: path.dirname(this.configPath),
    };
  }

  async run(args) {
    const executable = await this.findPython();
    if (!executable) return { connected: false, ok: false, pythonMissing: true, error: '未找到 Python 3，请在设置中选择 Python 可执行文件。' };
    const result = await new Promise((resolve, reject) => {
      const child = spawn(executable, ['-u', this.scriptPath, ...args], { windowsHide: true });
      let stdout = '', stderr = '';
      const outputDecoder = new StringDecoder('utf8');
      const errorDecoder = new StringDecoder('utf8');
      const reader = lineReader(line => {
        const match = /^PROGRESS\s+(\d+)\s+(\d+)$/.exec(line);
        if (match && Number(match[2]) > 0) this.emitProgress({ done: Number(match[1]), total: Number(match[2]) });
      });
      // Writes can legitimately take several minutes; device reads have a deadline.
      const timer = ['status', 'dump'].includes(args[0]) ? setTimeout(() => child.kill(), 20000) : null;
      child.stdout.on('data', data => { stdout += outputDecoder.write(data); reader.write(data); });
      child.stderr.on('data', data => { stderr += errorDecoder.write(data); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        stdout += outputDecoder.end();
        stderr += errorDecoder.end();
        reader.end();
        resolve({ code, stdout, stderr });
      });
    });
    return parseResult(result);
  }

  async status() {
    if (this.mock) {
      const { scenario, custom, unlock } = this.mockState;
      if (scenario === 'python-missing') return { connected: false, pythonMissing: true, error: '未找到 Python 3，请在设置中指定路径。' };
      if (scenario === 'disconnected') return { connected: false };
      if (!this.driver.mockStatus().ok) return { connected: false };
      if (scenario === 'error') return { connected: true, error: '模拟 USB 读取失败：设备被其他程序占用。' };
      const pb2State = this.mockState.pb2State || 'stock';
      const permanentInstalled = scenario !== 'unverified' && (pb2State === 'installed_standard' || pb2State === 'installed_cinema');
      const permanentCinema = scenario !== 'unverified' && pb2State === 'installed_cinema';
      const permanentLuminol = scenario !== 'unverified' && pb2State === 'installed_luminol';
      const ramUnlocked = scenario !== 'unverified' && !!unlock;
      const ramCinema = scenario !== 'unverified' && !!this.mockState.cinema;
      const unlockInfo = {
        totalAnchors: 47, totalPatches: 11, totalCinemaPatches: 12,
        verifiedAnchors: scenario === 'unverified' ? 0 : 47,
        supported: scenario !== 'unverified',
        firmware: 'MC801 2.9',
        unlocked: ramUnlocked || permanentInstalled,
        ramUnlocked,
        fullyUnlocked: ramUnlocked || permanentInstalled,
        stock: scenario !== 'unverified' && !ramUnlocked && !ramCinema && pb2State === 'stock',
        unlockedWords: scenario === 'unverified' ? 0 : (ramUnlocked ? 11 : 0),
        cinemaMode: ramCinema || permanentCinema,
        ramCinema,
        cinemaSupported: scenario !== 'unverified',
        cinemaWords: scenario === 'unverified' ? 0 : (ramCinema ? 12 : 0),
        pb2State: scenario === 'unverified' ? 'unknown' : pb2State,
        pb2Supported: scenario !== 'unverified' && pb2State !== 'unknown',
        permanentInstalled,
        permanentCinema,
        permanentLuminol,
        luminolSupported: scenario !== 'unverified',
        ramLuminol: scenario !== 'unverified' && ['staged', 'active'].includes(this.mockState.ramLuminolState || 'stock'),
        ramLuminolState: scenario === 'unverified' ? 'stock' : (this.mockState.ramLuminolState || 'stock'),
        flashStaged: scenario !== 'unverified' && !!this.mockState.flashStaged,
        ...(scenario === 'unverified' ? { error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' } : {}),
      };
      const lutState = this.mockState.lut || { enabled: false, mode: 'stock', playbackFix: false };
      const lutInfo = {
        supported: scenario !== 'unverified',
        firmware: 'MC801 2.9',
        enabled: scenario !== 'unverified' && !!lutState.enabled,
        mode: scenario !== 'unverified' && lutState.enabled ? lutState.mode : 'stock',
        playbackFix: scenario !== 'unverified' && !!lutState.playbackFix,
        viewAssistMonitor: 1,
        activeLutId: 1,
        ...(scenario === 'unverified' ? { error: '固件特征不匹配，仅支持初代 DC-S5 (MC801) 官方固件 2.9' } : {}),
      };
      const updateBypassInfo = this.mockUpdateBypassInfo(scenario, !!this.mockState.updateBypass);
      if (scenario === 'unverified') return { connected: true, model: 'DC-S5', body_version: '0x0280', custom, verified: false, table_problem: null, unlock: unlockInfo, lut: lutInfo, updateBypass: updateBypassInfo };
      return { connected: true, model: 'DC-S5', body_version: '0x0290', custom, verified: true, table_problem: null, unlock: unlockInfo, lut: lutInfo, updateBypass: updateBypassInfo };
    }
    if (!await this.findPython()) return { connected: false, pythonMissing: true, error: '未找到 Python 3，请在设置中指定路径。' };
    if (!this.supportsLiveUsb()) return { connected: false, platformNote: '当前实机连接支持 Windows (WinUSB) 与 macOS (IOKit)；其他平台请启用模拟模式。' };
    return this.run(['status']);
  }

  configureMock(options = {}) {
    if (!this.mock) return { ok: false, error: '模拟模式未启用。' };
    if (['connected', 'disconnected', 'error', 'python-missing', 'region-not-free', 'unverified'].includes(options.scenario)) {
      this.mockState.scenario = options.scenario;
      this.mockState.staleNext = options.scenario === 'region-not-free';
    }
    if (typeof options.failNext === 'boolean') this.mockState.failNext = options.failNext;
    if (DRIVER_SCENARIOS.includes(options.driverScenario)) this.mockState.driverScenario = options.driverScenario;
    if (DRIVER_RESULTS.includes(options.driverResult)) this.mockState.driverResult = options.driverResult;
    return { ok: true, ...this.mockState };
  }

  driverStatus() { return this.driver.status(); }
  installDriver() { return this.driver.change('install'); }
  uninstallDriver(options) { return this.driver.change('uninstall', options); }

  async mockOperation(kind, total) {
    if (this.mockState.scenario === 'unverified') return { ok: false, error: 'unsupported firmware: body version 0x0280 has not been verified (verified: 0x0290); writing is disabled' };
    if (!['connected', 'region-not-free'].includes(this.mockState.scenario)) return { ok: false, error: '模拟设备未就绪，请先连接设备。' };
    const failure = this.mockState.failNext;
    this.mockState.failNext = false;
    for (let step = 1; step <= 20; step++) {
      await new Promise(resolve => setTimeout(resolve, 150));
      this.emitProgress({ done: Math.round(total * step / 20), total });
      if (failure && step === 12) return { ok: false, error: '模拟写入失败：USB 传输超时。请检查连接后重试。' };
    }
    this.mockState.custom = kind === 'apply';
    return { ok: true };
  }

  async apply(payload) {
    // Compatibility IPC uses the same allocator, never a hidden fixed address.
    const result = await this.soundBatch('apply', { ...payload, indices: [1] });
    return result.ok ? { ok: true } : result;
  }

  async restore() {
    if (this.mock) {
      const result = await this.restoreId(1, mockTable[1].hex);
      return result.ok ? { ok: true } : result;
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机恢复仅支持 Windows 或 macOS 环境。' };
    const result = await this.run(['restore']);
    if (result && result.ok) this.inconsistentSlots.delete(1);
    return result;
  }

  async applySlot(payload) {
    const pcm = pcmBuffer(payload);
    if (!validIndex(payload.index)) throw new Error('音效编号必须为 0–27。');
    if (this.inconsistentSlots.has(payload.index)) {
      return {
        ok: false,
        index: payload.index,
        unrecovered: true,
        error: `音效槽位 #${payload.index} 上次写入中断且未能自动恢复，已阻止继续写入；请先恢复原厂音效（或拔电池重连）并重新读取后再试。`,
      };
    }
    const addr = payload.regionAddr;
    const spanLength = 16 + pcm.length + TAIL_BYTES;
    if (!Number.isInteger(addr) || addr % BLOCK || addr < START || addr + spanLength > END) throw new Error('写入地址必须按 1 KiB 对齐，且完整位于 RAM 暂存区。');
    if (this.mock) {
      if (this.mockState.scenario === 'unverified') return { ok: false, error: 'unsupported firmware: body version 0x0280 has not been verified (verified: 0x0290); writing is disabled' };
      if (this.mockState.staleNext) {
        this.mockState.staleNext = false;
        // Simulate another entry having claimed this span since the last scan.
        const other = (payload.index + 1) % 28;
        this.mockRam.write('LMXTSLOT', addr - START);
        this.mockRam.writeUInt32LE(other, addr - START + 8);
        this.mockRam.writeUInt32LE(1, addr - START + 12);
      }
      const span = this.mockRam.subarray(addr - START, addr - START + spanLength);
      // Same rule as s5focus.region_is_free: the 0x8F scratch keeps stale bytes
      // across warm reboots, so only a valid header of another entry blocks a write.
      for (let offset = 0; offset < span.length; offset += BLOCK) {
        const block = span.subarray(offset, offset + 16);
        if (block.length < 16) break;
        const headerIndex = block.readUInt32LE(8), headerSamples = block.readUInt32LE(12);
        const foreignHeader = block.subarray(0, 8).toString() === 'LMXTSLOT' && headerIndex < 28 &&
          headerSamples > 0 && headerSamples <= 132300 && headerIndex !== payload.index;
        if (foreignHeader) {
          return { ok: false, error: 'region not free', address: hexAddress(addr), index: payload.index };
        }
      }
      const result = await this.mockOperation('apply', payload.samples);
      if (!result.ok) return result;
      const raw = Buffer.from(this.mockEntries[payload.index].hex, 'hex');
      span.write('LMXTSLOT', 0);
      span.writeUInt32LE(payload.index, 8);
      span.writeUInt32LE(payload.samples, 12);
      pcm.copy(span, 16);
      span.fill(0, 16 + pcm.length, spanLength);
      const virtual = addr + 16 - 0x80000000;
      raw.writeUInt32LE(virtual, 4);
      raw.writeUInt32LE(payload.samples * 2, 0x14);
      this.mockEntries[payload.index] = { ...this.mockEntries[payload.index], addr: hexAddress(virtual), size: payload.samples * 2, hex: raw.toString('hex') };
      this.mockState.custom = true;
      return { ok: true, index: payload.index, entry: raw.toString('hex') };
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机写入仅支持 Windows 或 macOS 环境。' };
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumixtool-'));
    const filename = path.join(directory, 'audio.pcm');
    try {
      fs.writeFileSync(filename, pcm);
      const result = await this.run(['apply-slot', String(payload.index), filename, String(payload.samples), hexAddress(addr)]);
      if (result && result.unrecovered) this.inconsistentSlots.add(payload.index);
      return result;
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  }

  async restoreId(index, hex) {
    if (!validIndex(index) || !validHex(hex) || !isStockAddress(Buffer.from(hex, 'hex').readUInt32LE(4))) {
      return { ok: false, error: '没有可用的原始表项，无法单独恢复（拔电池可恢复）。' };
    }
    if (this.mock) {
      const result = await this.mockOperation('restore', 32);
      if (!result.ok) return result;
      const raw = Buffer.from(hex, 'hex');
      this.mockEntries[index] = { ...this.mockEntries[index], hex,
        addr: `0x${raw.readUInt32LE(4).toString(16).padStart(8, '0').toUpperCase()}`, size: raw.readUInt32LE(0x14) };
      this.mockState.custom = this.mockEntries.some(entry => isScratch(entry.addr));
      this.inconsistentSlots.delete(index);
      return { ok: true, index, entry: hex };
    }
    if (!this.supportsLiveUsb()) return { ok: false, error: '实机恢复仅支持 Windows 或 macOS 环境。' };
    const result = await this.run(['restore-id', String(index), hex]);
    if (result && result.ok) this.inconsistentSlots.delete(index);
    return result;
  }

  // The IPC caller holds its device lock for this entire loop, including the
  // initial backup and the gaps between entries. Never continue after failure.
  async soundBatch(kind, payload = {}) {
    const succeeded = [];
    let indices = payload.indices;
    try {
      if (kind === 'apply') pcmBuffer(payload);
      if (indices != null && (!Array.isArray(indices) || !indices.length || indices.length > 28 || indices.some(i => !validIndex(i)) || new Set(indices).size !== indices.length)) {
        throw new Error('请选择 0–27 之间不重复的音效编号。');
      }
      if (kind === 'apply' && !indices) throw new Error('请选择要替换的音效。');
      const device = await this.inspect();
      if (!device.connected || device.error || !device.soundTable?.ok) throw new Error(device.error || device.soundTable?.error || '设备未就绪，无法读取音效备份。');
      if (payload.version && payload.version !== device.soundTable.version) throw new Error('机身版本已变化，请刷新后重新操作。');
      const originals = device.soundTable.originals;
      if (kind === 'restore') {
        indices ||= Object.keys(originals).map(Number).filter(validIndex);
        if (!indices.length || indices.some(index => !validHex(originals[index]))) throw new Error('没有可用的原始表项，无法单独恢复（拔电池可恢复）。');
      }
      let map, plan;
      if (kind === 'apply') {
        map = this.memoryMap(device.soundTable.version).map;
        if (!map) {
          const scan = await this.scanMemory(device.soundTable.version);
          if (!scan.ok) return { ...scan, succeeded };
          map = scan.map;
        }
        plan = planAllocation(map, device.soundTable.entries, indices, payload.samples);
        if (!plan.ok) return { ...plan, succeeded };
      }
      const total = kind === 'apply' ? payload.samples : 32;
      for (const [position, index] of indices.entries()) {
        this.batchContext = { index, position: position + 1, count: indices.length, completedUnits: succeeded.length * total };
        this.emitProgress({ done: 0, total });
        let result;
        try {
          result = kind === 'apply' ? await this.applySlot({ ...payload, index, regionAddr: plan.allocations[position].start }) : await this.restoreId(index, originals[index]);
        } catch (error) { result = { ok: false, error: error.message || String(error) }; }
        if (kind === 'apply' && (result.ok || result.error === 'region not free')) {
          const allocation = plan.allocations[position];
          // A refusal means another entry's header sits there; either way the span is LumixTool-owned now.
          // ('data' would not help: since 730faad stale data is allocatable, so the next plan would pick it again.)
          map = markRange(map, allocation.start, allocation.end, 'lumixtool');
          if (!result.ok) result = { ...result, code: 'stale-map', rescan: true,
            error: `目标区域 ${result.address || allocation.address} 已被占用，内存扫描缓存可能已过期；本项未写入，请重新扫描内存后再试。` };
          // Record a successful device write even if saving the local cache fails.
          try { this.saveMemoryMap(map); }
          catch (error) {
            if (result.ok) succeeded.push(index);
            return { ok: false, error: `内存缓存保存失败：${error.message}`, failedIndex: index, succeeded, pending: indices.slice(position + 1) };
          }
        }
        if (!result.ok) return { ...result, failedIndex: index, succeeded, pending: indices.slice(position + 1) };
        succeeded.push(index);
        this.emitProgress({ done: total, total });
      }
      return { ok: true, succeeded };
    } catch (error) { return { ok: false, succeeded, error: error.message || String(error) }; }
    finally { this.batchContext = null; }
  }
}

module.exports = { Runtime, lineReader, parseResult };
