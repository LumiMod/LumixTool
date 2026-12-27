'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const config = Object.freeze(require('./src/luminol-sources.json'));

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SD_ZIP_RE = /^luminol-sd-.+\.zip$/i;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_ZIP_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_UNZIPPED = 16 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 128;
const REQUEST_TIMEOUT_MS = 25_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;

const ALLOWED_DOWNLOAD_HOSTS = {
  github: new Set([
    'api.github.com',
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
    'github-releases.githubusercontent.com',
  ]),
  gitee: new Set([
    'gitee.com',
    'foruda.gitee.com',
    'gitee.com:443',
  ]),
};

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function validateRepo(repo) {
  const value = typeof repo === 'string' ? repo.trim() : '';
  return REPO_RE.test(value) ? value : '';
}

function validateTag(tag) {
  const value = typeof tag === 'string' ? tag.trim() : '';
  if (!value || value.includes('..') || !TAG_RE.test(value)) return '';
  return value;
}

function resolveSourceConfig(sourceId, repoOverride) {
  const id = sourceId === 'gitee' ? 'gitee' : 'github';
  const base = config.sources?.[id];
  if (!base) throw Object.assign(new Error(`未知的发布源: ${sourceId}`), { code: 'LUMINOL_SOURCE' });
  const repo = validateRepo(repoOverride || base.repo);
  if (!repo) {
    throw Object.assign(
      new Error(id === 'gitee' ? '尚未配置 Gitee 仓库地址（owner/repo）。' : 'GitHub 仓库地址配置无效。'),
      { code: 'LUMINOL_NOT_CONFIGURED' },
    );
  }
  return { id, provider: base.provider, repo, apiBase: base.apiBase };
}

function isAllowedUrl(href, provider) {
  try {
    const url = new URL(href);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    const allowed = ALLOWED_DOWNLOAD_HOSTS[provider];
    if (!allowed) return false;
    if (allowed.has(host)) return true;
    if (provider === 'github' && host.endsWith('.githubusercontent.com')) return true;
    if (provider === 'gitee' && (host === 'gitee.com' || host.endsWith('.gitee.com'))) return true;
    return false;
  } catch {
    return false;
  }
}

async function fetchBufferWithRedirectCheck(url, provider, { fetchImpl = globalThis.fetch, maxBytes = MAX_ZIP_BYTES, timeoutMs = REQUEST_TIMEOUT_MS, accept = '*/*' } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw Object.assign(new Error('当前运行环境不支持网络请求。'), { code: 'LUMINOL_NETWORK' });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; hop < 6; hop++) {
      if (!isAllowedUrl(current, provider)) {
        throw Object.assign(new Error(`不允许访问的下载地址: ${current}`), { code: 'LUMINOL_SOURCE' });
      }
      const res = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        cache: 'no-store',
        headers: {
          Accept: accept,
          'User-Agent': 'LumixTool-Luminol-Updater/1.0',
        },
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers?.get?.('location');
        await res.body?.cancel?.().catch(() => {});
        if (!location) throw Object.assign(new Error('重定向缺少目标地址。'), { code: 'LUMINOL_NETWORK' });
        current = new URL(location, current).href;
        continue;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.code = res.status === 404 ? 'LUMINOL_NOT_FOUND' : res.status === 403 ? 'LUMINOL_RATE_LIMIT' : 'LUMINOL_NETWORK';
        err.status = res.status;
        throw err;
      }
      const arr = Buffer.from(await res.arrayBuffer());
      if (arr.length > maxBytes) {
        throw Object.assign(new Error('下载文件超出大小限制。'), { code: 'LUMINOL_VERIFY' });
      }
      return arr;
    }
    throw Object.assign(new Error('重定向次数过多。'), { code: 'LUMINOL_NETWORK' });
  } catch (error) {
    if (error?.code && String(error.code).startsWith('LUMINOL_')) throw error;
    const msg = error?.name === 'AbortError' ? '网络请求超时。' : (error?.message || String(error));
    throw Object.assign(new Error(msg), { code: 'LUMINOL_NETWORK' });
  } finally {
    clearTimeout(timer);
  }
}

function parseSha256Sums(text) {
  const map = new Map();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+[*]?(.+)$/);
    if (!match) continue;
    const filename = path.posix.basename(match[2].trim().replace(/\\/g, '/'));
    if (filename) map.set(filename.toLowerCase(), match[1].toLowerCase());
  }
  return map;
}

function parseModListTxt(text) {
  const active = [];
  const seen = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const cleaned = rawLine.replace(/#.*/, '').trim();
    if (!cleaned) continue;
    if (!/^[A-Za-z0-9_]{1,8}\.s5p$/i.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    active.push(cleaned);
  }
  return active;
}

function extractZipEntries(zipBuffer) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  if (buf.length < 22) throw Object.assign(new Error('ZIP 文件损坏（长度不足）。'), { code: 'LUMINOL_VERIFY' });

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const minOffset = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw Object.assign(new Error('无效的 ZIP 归档（未找到目录尾）。'), { code: 'LUMINOL_VERIFY' });

  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entryCount > MAX_ZIP_ENTRIES || cdOffset + cdSize > eocd) {
    throw Object.assign(new Error('ZIP 中央目录无效或文件数超限。'), { code: 'LUMINOL_VERIFY' });
  }

  const entries = new Map();
  let totalUnzipped = 0;
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw Object.assign(new Error('ZIP 中央目录条目损坏。'), { code: 'LUMINOL_VERIFY' });
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    const normName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normName || normName.endsWith('/')) continue;
    if (normName.includes('..')) {
      throw Object.assign(new Error(`ZIP 包含非法路径: ${rawName}`), { code: 'LUMINOL_VERIFY' });
    }
    if (uncompSize > MAX_ENTRY_BYTES || totalUnzipped + uncompSize > MAX_TOTAL_UNZIPPED) {
      throw Object.assign(new Error(`ZIP 解压体积超限: ${normName}`), { code: 'LUMINOL_VERIFY' });
    }

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw Object.assign(new Error(`ZIP 本地文件头损坏: ${normName}`), { code: 'LUMINOL_VERIFY' });
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) {
      throw Object.assign(new Error(`ZIP 条目数据越界: ${normName}`), { code: 'LUMINOL_VERIFY' });
    }

    const compressed = buf.subarray(dataStart, dataEnd);
    let content;
    if (method === 0) {
      content = Buffer.from(compressed);
    } else if (method === 8) {
      content = inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
    } else {
      throw Object.assign(new Error(`不支持的 ZIP 压缩算法 (${method}): ${normName}`), { code: 'LUMINOL_VERIFY' });
    }
    if (content.length !== uncompSize) {
      throw Object.assign(new Error(`ZIP 解压长度校验失败: ${normName}`), { code: 'LUMINOL_VERIFY' });
    }
    totalUnzipped += content.length;
    entries.set(normName, content);
  }
  return entries;
}

function normalizeAssets(provider, rawAssets) {
  const list = Array.isArray(rawAssets) ? rawAssets : [];
  let sdZipAsset = null;
  let manifestAsset = null;
  let sha256Asset = null;
  for (const item of list) {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const url = typeof item?.browser_download_url === 'string' ? item.browser_download_url.trim() : '';
    const size = Number(item?.size) || 0;
    if (!name || !url || !isAllowedUrl(url, provider)) continue;
    if (SD_ZIP_RE.test(name)) {
      sdZipAsset = { name, url, size };
    } else if (name.toLowerCase() === 'mod_manifest.json') {
      manifestAsset = { name, url, size };
    } else if (name.toLowerCase() === 'sha256sums.txt') {
      sha256Asset = { name, url, size };
    }
  }
  return { sdZipAsset, manifestAsset, sha256Asset };
}

function normalizeReleaseList(provider, rawList, repo) {
  const items = Array.isArray(rawList) ? rawList : [];
  const releases = [];
  for (const rel of items) {
    if (rel?.draft) continue;
    const tag = validateTag(rel?.tag_name);
    if (!tag) continue;
    const { sdZipAsset, manifestAsset, sha256Asset } = normalizeAssets(provider, rel?.assets);
    if (!sdZipAsset) continue;
    const htmlUrl = typeof rel?.html_url === 'string' && rel.html_url
      ? rel.html_url
      : provider === 'gitee'
        ? `https://gitee.com/${repo}/releases/tag/${encodeURIComponent(tag)}`
        : `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`;
    releases.push({
      tag,
      name: typeof rel?.name === 'string' && rel.name.trim() ? rel.name.trim() : `Luminol ${tag}`,
      publishedAt: rel?.published_at || rel?.created_at || '',
      prerelease: Boolean(rel?.prerelease),
      htmlUrl,
      sdZipAsset,
      manifestAsset,
      sha256Asset,
    });
  }
  return releases;
}

function resolveCandidateSources({ source = 'auto', repo = '', repos = null } = {}) {
  if (source === 'github' || source === 'gitee') {
    return [resolveSourceConfig(source, repo || repos?.[source] || '')];
  }
  const candidates = [];
  for (const id of ['github', 'gitee']) {
    const base = config.sources?.[id];
    if (!base) continue;
    const candidateRepo = validateRepo(repos?.[id] || (id === 'gitee' ? repo : '') || base.repo);
    if (candidateRepo) {
      candidates.push({ id, provider: base.provider, repo: candidateRepo, apiBase: base.apiBase });
    }
  }
  if (!candidates.length) {
    throw Object.assign(new Error('未配置可用的发布源仓库地址。'), { code: 'LUMINOL_NOT_CONFIGURED' });
  }
  return candidates;
}

async function listSingleSource(cfg, fetchImpl) {
  const startedAt = Date.now();
  try {
    const url = cfg.provider === 'gitee'
      ? `${cfg.apiBase}/repos/${cfg.repo}/releases?page=1&per_page=20&direction=desc`
      : `${cfg.apiBase}/repos/${cfg.repo}/releases?per_page=20`;
    const buf = await fetchBufferWithRedirectCheck(url, cfg.provider, {
      fetchImpl,
      maxBytes: MAX_JSON_BYTES,
      timeoutMs: REQUEST_TIMEOUT_MS,
      accept: cfg.provider === 'github' ? 'application/vnd.github+json' : 'application/json',
    });
    const parsed = JSON.parse(buf.toString('utf8'));
    const releases = normalizeReleaseList(cfg.provider, parsed, cfg.repo);
    return {
      ok: true,
      source: cfg.id,
      repo: cfg.repo,
      latencyMs: Math.max(1, Date.now() - startedAt),
      releases,
    };
  } catch (error) {
    return {
      ok: false,
      source: cfg.id,
      repo: cfg.repo,
      latencyMs: Math.max(1, Date.now() - startedAt),
      code: error?.code || 'LUMINOL_NETWORK',
      error: error?.message || String(error),
      releases: [],
    };
  }
}

function raceFirstHealthy(promises) {
  return new Promise(resolve => {
    let remaining = promises.length;
    let settled = false;
    let firstOkEmpty = null;
    let lastFailure = null;
    for (const p of promises) {
      Promise.resolve(p).then(res => {
        if (settled) return;
        if (res?.ok && Array.isArray(res.releases) && res.releases.length > 0) {
          settled = true;
          resolve(res);
          return;
        }
        if (res?.ok && !firstOkEmpty) firstOkEmpty = res;
        else if (!res?.ok) lastFailure = res;
        remaining--;
        if (remaining === 0 && !settled) {
          settled = true;
          resolve(firstOkEmpty || lastFailure || { ok: false, code: 'LUMINOL_NETWORK', error: '所有镜像源均不可用。' });
        }
      });
    }
  });
}

async function listLuminolReleases({ source = 'auto', repo: repoOverride = '', repos = null, fetchImpl = globalThis.fetch } = {}) {
  try {
    const candidates = resolveCandidateSources({ source, repo: repoOverride, repos });
    if (candidates.length === 1) {
      return await listSingleSource(candidates[0], fetchImpl);
    }
    const winner = await raceFirstHealthy(candidates.map(cfg => listSingleSource(cfg, fetchImpl)));
    return winner;
  } catch (error) {
    return {
      ok: false,
      code: error?.code || 'LUMINOL_NETWORK',
      error: error?.message || String(error),
    };
  }
}

function buildReleasePackage({ source, repo, tag, zipBuffer, manifestJson = null, verified = false, cached = false }) {
  const entries = extractZipEntries(zipBuffer);
  let coreBuf = null;
  let listTxt = '';
  const s5pEntries = new Map();

  for (const [entryPath, content] of entries.entries()) {
    const upper = entryPath.toUpperCase();
    if (upper === 'S5_DK.BIN') {
      coreBuf = content;
    } else if (upper === 'MODS/LIST.TXT') {
      listTxt = content.toString('utf8');
    } else if (/^MODS\/[A-Za-z0-9_]{1,8}\.S5P$/i.test(entryPath)) {
      const filename = path.posix.basename(entryPath);
      s5pEntries.set(filename.toLowerCase(), { filename, content });
    }
  }

  if (!coreBuf || !coreBuf.length) {
    throw Object.assign(new Error('Release 包内缺少 S5_DK.BIN。'), { code: 'LUMINOL_VERIFY' });
  }

  const activeFromList = parseModListTxt(listTxt);
  const activeSet = new Set(activeFromList.map(n => n.toLowerCase()));
  const manifestPlugins = new Map();
  if (manifestJson && Array.isArray(manifestJson.plugins)) {
    for (const p of manifestJson.plugins) {
      if (typeof p?.name === 'string') manifestPlugins.set(p.name.toLowerCase(), p);
    }
  }

  const fallbackCatalog = config.fallbackPluginCatalog || {};
  const plugins = [];
  for (const [key, { filename, content }] of s5pEntries.entries()) {
    const fromManifest = manifestPlugins.get(key) || {};
    const fromFallback = fallbackCatalog[key] || {};
    const sha256 = sha256Hex(content);
    if (typeof fromManifest.sha256 === 'string' && fromManifest.sha256 && fromManifest.sha256.toLowerCase() !== sha256) {
      throw Object.assign(new Error(`插件校验失败: ${filename}`), { code: 'LUMINOL_VERIFY' });
    }
    const defaultEnabled = activeSet.size > 0
      ? activeSet.has(key)
      : Boolean(fromManifest.default_enabled ?? fromFallback.default_enabled ?? false);
    const stem = filename.replace(/\.s5p$/i, '');
    plugins.push({
      name: filename,
      path: `MODS/${filename}`,
      size: content.length,
      sha256,
      base64: content.toString('base64'),
      title: fromManifest.title || fromFallback.title || stem,
      title_zh: fromManifest.title_zh || fromFallback.title_zh || fromManifest.title || stem,
      description: fromManifest.description || fromFallback.description || '',
      description_zh: fromManifest.description_zh || fromFallback.description_zh || fromManifest.description || '',
      tier: fromManifest.tier || fromFallback.tier || (defaultEnabled ? 'default' : 'optional'),
      default_enabled: defaultEnabled,
      order: Number.isFinite(fromManifest.order)
        ? fromManifest.order
        : Number.isFinite(fromFallback.order)
          ? fromFallback.order
          : 200,
      conflicts_with: Array.isArray(fromManifest.conflicts_with)
        ? fromManifest.conflicts_with
        : Array.isArray(fromFallback.conflicts_with)
          ? fromFallback.conflicts_with
          : [],
      requires_net_fw: Boolean(fromManifest.requires_net_fw ?? fromFallback.requires_net_fw ?? false),
    });
  }

  plugins.sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name));

  const coreSha = sha256Hex(coreBuf);
  if (typeof manifestJson?.sha256 === 'string' && manifestJson.sha256 && manifestJson.sha256.toLowerCase() !== coreSha) {
    throw Object.assign(new Error('S5_DK.BIN 与 mod_manifest.json 校验不一致。'), { code: 'LUMINOL_VERIFY' });
  }

  return {
    ok: true,
    source,
    repo,
    tag,
    cached,
    verified,
    core: {
      path: 'S5_DK.BIN',
      size: coreBuf.length,
      sha256: coreSha,
      base64: coreBuf.toString('base64'),
    },
    plugins,
    defaultEnabled: plugins.filter(p => p.default_enabled).map(p => p.name),
  };
}

async function writeAtomic(targetPath, buffer) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, buffer);
    await fs.rename(tmp, targetPath);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

async function fetchFromSingleSource({ cfg, tag, providedRelease = null, cacheDir = '', fetchImpl = globalThis.fetch, latencyMs = null }) {
  let rel = providedRelease;
  let measuredLatency = latencyMs;
  if (!rel?.sdZipAsset?.url) {
    const listed = await listSingleSource(cfg, fetchImpl);
    if (!listed.ok) return listed;
    measuredLatency = listed.latencyMs;
    rel = listed.releases.find(item => item.tag === tag);
    if (!rel) return { ok: false, source: cfg.id, code: 'LUMINOL_NOT_FOUND', error: `未找到版本 ${tag}。` };
  }

  const safeRepo = cfg.repo.replace(/[^A-Za-z0-9._-]+/g, '_');
  const relCacheDir = cacheDir ? path.join(cacheDir, 'luminol', `${cfg.id}-${safeRepo}`, tag) : '';
  const zipCachePath = relCacheDir ? path.join(relCacheDir, rel.sdZipAsset.name) : '';
  const manifestCachePath = relCacheDir ? path.join(relCacheDir, 'mod_manifest.json') : '';
  const sumsCachePath = relCacheDir ? path.join(relCacheDir, 'SHA256SUMS.txt') : '';

  let sumsMap = null;
  let sumsBuf = null;
  if (rel.sha256Asset?.url) {
    if (sumsCachePath) {
      sumsBuf = await fs.readFile(sumsCachePath).catch(() => null);
    }
    if (!sumsBuf) {
      sumsBuf = await fetchBufferWithRedirectCheck(rel.sha256Asset.url, cfg.provider, {
        fetchImpl,
        maxBytes: 256 * 1024,
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      if (sumsCachePath) await writeAtomic(sumsCachePath, sumsBuf).catch(() => {});
    }
    sumsMap = parseSha256Sums(sumsBuf.toString('utf8'));
  }

  const expectedZipSha = sumsMap?.get(rel.sdZipAsset.name.toLowerCase()) || '';
  let zipBuf = null;
  let cached = false;
  if (zipCachePath) {
    const diskZip = await fs.readFile(zipCachePath).catch(() => null);
    if (diskZip && (!expectedZipSha || sha256Hex(diskZip) === expectedZipSha)) {
      zipBuf = diskZip;
      cached = true;
    }
  }

  if (!zipBuf) {
    const dlStart = Date.now();
    zipBuf = await fetchBufferWithRedirectCheck(rel.sdZipAsset.url, cfg.provider, {
      fetchImpl,
      maxBytes: MAX_ZIP_BYTES,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    });
    if (measuredLatency == null) measuredLatency = Math.max(1, Date.now() - dlStart);
    if (expectedZipSha && sha256Hex(zipBuf) !== expectedZipSha) {
      throw Object.assign(new Error(`SHA-256 校验失败: ${rel.sdZipAsset.name}`), { code: 'LUMINOL_VERIFY' });
    }
    if (zipCachePath) await writeAtomic(zipCachePath, zipBuf).catch(() => {});
  }

  let manifestJson = null;
  if (rel.manifestAsset?.url) {
    const expectedManifestSha = sumsMap?.get(rel.manifestAsset.name.toLowerCase()) || '';
    let manifestBuf = null;
    if (manifestCachePath) {
      const diskManifest = await fs.readFile(manifestCachePath).catch(() => null);
      if (diskManifest && (!expectedManifestSha || sha256Hex(diskManifest) === expectedManifestSha)) {
        manifestBuf = diskManifest;
      }
    }
    if (!manifestBuf) {
      manifestBuf = await fetchBufferWithRedirectCheck(rel.manifestAsset.url, cfg.provider, {
        fetchImpl,
        maxBytes: MAX_JSON_BYTES,
        timeoutMs: REQUEST_TIMEOUT_MS,
      }).catch(() => null);
      if (manifestBuf) {
        if (expectedManifestSha && sha256Hex(manifestBuf) !== expectedManifestSha) {
          throw Object.assign(new Error('SHA-256 校验失败: mod_manifest.json'), { code: 'LUMINOL_VERIFY' });
        }
        if (manifestCachePath) await writeAtomic(manifestCachePath, manifestBuf).catch(() => {});
      }
    }
    if (manifestBuf) {
      try {
        manifestJson = JSON.parse(manifestBuf.toString('utf8'));
      } catch {
        manifestJson = null;
      }
    }
  }

  const pkg = buildReleasePackage({
    source: cfg.id,
    repo: cfg.repo,
    tag,
    zipBuffer: zipBuf,
    manifestJson,
    verified: Boolean(expectedZipSha),
    cached,
  });
  return measuredLatency != null ? { ...pkg, latencyMs: measuredLatency } : pkg;
}

async function fetchLuminolRelease({
  source = 'auto',
  repo: repoOverride = '',
  repos = null,
  tag: rawTag,
  release: providedRelease = null,
  cacheDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  try {
    const tag = validateTag(rawTag || providedRelease?.tag);
    if (!tag) throw Object.assign(new Error('版本号无效。'), { code: 'LUMINOL_SOURCE' });

    const candidates = resolveCandidateSources({ source, repo: repoOverride, repos });
    if (candidates.length === 1) {
      return await fetchFromSingleSource({
        cfg: candidates[0],
        tag,
        providedRelease: source !== 'auto' ? providedRelease : null,
        cacheDir,
        fetchImpl,
      });
    }

    // Concurrently probe all configured mirrors and order them by arrival (lowest latency first).
    const orderedReady = [];
    const probePromises = candidates.map(cfg => listSingleSource(cfg, fetchImpl).then(res => {
      if (res.ok) {
        const match = res.releases.find(item => item.tag === tag);
        if (match) orderedReady.push({ cfg, rel: match, latencyMs: res.latencyMs });
      }
      return { cfg, res };
    }));

    // Wait for the fastest mirror that actually has this tag, then try downloading from it;
    // if that download fails, fall back to the remaining mirrors in arrival order.
    const firstWinner = await new Promise(resolve => {
      let remaining = probePromises.length;
      let done = false;
      for (const p of probePromises) {
        p.then(({ cfg, res }) => {
          if (done) return;
          const match = res.ok ? res.releases.find(item => item.tag === tag) : null;
          if (match) {
            done = true;
            resolve({ cfg, rel: match, latencyMs: res.latencyMs });
            return;
          }
          remaining--;
          if (remaining === 0 && !done) {
            done = true;
            resolve(null);
          }
        });
      }
    });

    if (!firstWinner) {
      const settled = await Promise.all(probePromises);
      const firstErr = settled.find(s => !s.res.ok)?.res;
      return firstErr || { ok: false, code: 'LUMINOL_NOT_FOUND', error: `未找到版本 ${tag}。` };
    }

    let lastError = null;
    try {
      const res = await fetchFromSingleSource({
        cfg: firstWinner.cfg,
        tag,
        providedRelease: firstWinner.rel,
        cacheDir,
        fetchImpl,
        latencyMs: firstWinner.latencyMs,
      });
      if (res?.ok) return res;
      lastError = res;
    } catch (error) {
      lastError = { ok: false, code: error?.code || 'LUMINOL_NETWORK', error: error?.message || String(error) };
    }

    // Fallback: wait for the remaining mirrors and try them in lowest-latency order
    await Promise.all(probePromises);
    const fallbacks = orderedReady
      .filter(item => item.cfg.id !== firstWinner.cfg.id)
      .sort((a, b) => a.latencyMs - b.latencyMs);
    for (const fb of fallbacks) {
      try {
        const res = await fetchFromSingleSource({
          cfg: fb.cfg,
          tag,
          providedRelease: fb.rel,
          cacheDir,
          fetchImpl,
          latencyMs: fb.latencyMs,
        });
        if (res?.ok) return res;
        lastError = res;
      } catch (error) {
        lastError = { ok: false, code: error?.code || 'LUMINOL_NETWORK', error: error?.message || String(error) };
      }
    }
    return lastError || { ok: false, code: 'LUMINOL_NETWORK', error: '所有镜像源下载均失败。' };
  } catch (error) {
    return {
      ok: false,
      code: error?.code || 'LUMINOL_NETWORK',
      error: error?.message || String(error),
    };
  }
}

module.exports = {
  DEFAULT_SOURCES: config.sources,
  FALLBACK_PLUGIN_CATALOG: config.fallbackPluginCatalog,
  validateRepo,
  validateTag,
  parseSha256Sums,
  parseModListTxt,
  extractZipEntries,
  normalizeReleaseList,
  buildReleasePackage,
  listLuminolReleases,
  fetchLuminolRelease,
};
