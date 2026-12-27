'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { deflateRawSync } = require('node:zlib');

const {
  parseSha256Sums,
  parseModListTxt,
  extractZipEntries,
  normalizeReleaseList,
  listLuminolReleases,
  fetchLuminolRelease,
} = require('../luminol-releases');

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
    }
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function makeZip(entries, { compress = true } = {}) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const [name, raw] of entries) {
    const content = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const method = compress ? 8 : 0;
    const payload = compress ? deflateRawSync(content) : content;
    const sum = crc32(content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(sum, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(content.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeResponse(body, { status = 200, headers = {} } = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: key => headers[key.toLowerCase()] ?? null,
    },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    body: { cancel: async () => {} },
  };
}

test('parseSha256Sums and parseModListTxt parse valid entries and ignore comments', () => {
  const h1 = 'a'.repeat(64);
  const h2 = 'b'.repeat(64);
  const sums = parseSha256Sums(`# comment\n${h1}  luminol-sd-v1.0.0.zip\n${h2} *./mod_manifest.json\n`);
  assert.equal(sums.get('luminol-sd-v1.0.0.zip'), h1);
  assert.equal(sums.get('mod_manifest.json'), h2);

  const mods = parseModListTxt('# header\nlut17.s5p\n# wfm.s5p\nv_patch.s5p # inline comment\nlut17.s5p\n');
  assert.deepEqual(mods, ['lut17.s5p', 'v_patch.s5p']);
});

test('extractZipEntries supports deflate & stored entries and rejects zip-slip', () => {
  const zip = makeZip([
    ['S5_DK.BIN', Buffer.from([1, 2, 3, 4])],
    ['MODS/lut17.s5p', Buffer.from('LUT17')],
  ], { compress: true });
  const entries = extractZipEntries(zip);
  assert.deepEqual(entries.get('S5_DK.BIN'), Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(entries.get('MODS/lut17.s5p'), Buffer.from('LUT17'));

  const stored = makeZip([['S5_DK.BIN', Buffer.from('CORE')]], { compress: false });
  assert.deepEqual(extractZipEntries(stored).get('S5_DK.BIN'), Buffer.from('CORE'));

  const bad = makeZip([['../evil.bin', Buffer.from('x')]]);
  assert.throws(() => extractZipEntries(bad), /非法路径/);
});

test('normalizeReleaseList filters drafts and missing SD zip assets for GitHub and Gitee', () => {
  const raw = [
    {
      tag_name: 'v1.2.0',
      name: 'Luminol v1.2.0',
      draft: false,
      prerelease: false,
      published_at: '2026-12-01T00:00:00Z',
      assets: [
        { name: 'luminol-sd-v1.2.0.zip', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v1.2.0/luminol-sd-v1.2.0.zip', size: 1234 },
        { name: 'mod_manifest.json', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v1.2.0/mod_manifest.json', size: 500 },
        { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v1.2.0/SHA256SUMS.txt', size: 120 },
      ],
    },
    {
      tag_name: 'v1.1.0-draft',
      draft: true,
      assets: [{ name: 'luminol-sd-v1.1.0-draft.zip', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v1.1.0/luminol-sd-v1.1.0.zip' }],
    },
    {
      tag_name: 'v1.0.0',
      draft: false,
      assets: [{ name: 'other.bin', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v1.0.0/other.bin' }],
    },
  ];
  const gh = normalizeReleaseList('github', raw, 'LumiMod/Luminol');
  assert.equal(gh.length, 1);
  assert.equal(gh[0].tag, 'v1.2.0');
  assert.equal(gh[0].sdZipAsset.name, 'luminol-sd-v1.2.0.zip');
  assert.equal(gh[0].manifestAsset.name, 'mod_manifest.json');
  assert.equal(gh[0].sha256Asset.name, 'SHA256SUMS.txt');

  const gitee = normalizeReleaseList('gitee', [{
    tag_name: 'v1.2.0',
    name: 'Luminol v1.2.0',
    created_at: '2026-12-02T00:00:00+08:00',
    assets: [
      { name: 'luminol-sd-v1.2.0.zip', browser_download_url: 'https://gitee.com/demo/Luminol/releases/download/v1.2.0/luminol-sd-v1.2.0.zip', size: 1234 },
    ],
  }], 'demo/Luminol');
  assert.equal(gitee.length, 1);
  assert.equal(gitee[0].htmlUrl, 'https://gitee.com/demo/Luminol/releases/tag/v1.2.0');
});

test('fetchLuminolRelease verifies SHA-256, extracts plugins, caches on disk, and rejects tampering', async () => {
  const coreBuf = Buffer.from('S5DK-CORE-BINARY');
  const lutBuf = Buffer.from('S5P3-LUT17');
  const hdrBuf = Buffer.from('S5P3-HDRGM');
  const spkBuf = Buffer.from('S5P3-SPKTR');
  const zipBuf = makeZip([
    ['S5_DK.BIN', coreBuf],
    ['MODS/LIST.TXT', 'lut17.s5p\n# hdrgm.s5p\n# spktr.s5p\n'],
    ['MODS/lut17.s5p', lutBuf],
    ['MODS/hdrgm.s5p', hdrBuf],
    ['MODS/spktr.s5p', spkBuf],
  ]);
  const manifestBuf = Buffer.from(JSON.stringify({
    schema_version: 2,
    sha256: sha256(coreBuf),
    plugins: [
      { name: 'lut17.s5p', sha256: sha256(lutBuf), order: 20, default_enabled: true, conflicts_with: ['spktr.s5p'] },
      { name: 'hdrgm.s5p', sha256: sha256(hdrBuf), order: 10, default_enabled: false },
      { name: 'spktr.s5p', sha256: sha256(spkBuf), order: 140, tier: 'beta', conflicts_with: ['lut17.s5p'] },
    ],
  }));
  const sumsBuf = Buffer.from(
    `${sha256(zipBuf)}  luminol-sd-v1.2.0.zip\n${sha256(manifestBuf)}  mod_manifest.json\n`,
  );

  const releasePayload = [{
    tag_name: 'v1.2.0',
    name: 'Luminol v1.2.0',
    published_at: '2026-12-01T00:00:00Z',
    assets: [
      { name: 'luminol-sd-v1.2.0.zip', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v1.2.0/luminol-sd-v1.2.0.zip', size: zipBuf.length },
      { name: 'mod_manifest.json', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v1.2.0/mod_manifest.json', size: manifestBuf.length },
      { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v1.2.0/SHA256SUMS.txt', size: sumsBuf.length },
    ],
  }];

  let downloadCount = 0;
  const mockFetch = async url => {
    if (url.includes('/releases?')) return makeResponse(JSON.stringify(releasePayload));
    if (url.endsWith('SHA256SUMS.txt')) return makeResponse(sumsBuf);
    if (url.endsWith('mod_manifest.json')) return makeResponse(manifestBuf);
    if (url.endsWith('luminol-sd-v1.2.0.zip')) {
      downloadCount++;
      return makeResponse(zipBuf);
    }
    return makeResponse('not found', { status: 404 });
  };

  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumix-rel-test-'));
  try {
    const listed = await listLuminolReleases({ source: 'github', fetchImpl: mockFetch });
    assert.equal(listed.ok, true);
    assert.equal(listed.releases.length, 1);

    const first = await fetchLuminolRelease({
      source: 'github',
      tag: 'v1.2.0',
      release: listed.releases[0],
      cacheDir,
      fetchImpl: mockFetch,
    });
    assert.equal(first.ok, true);
    assert.equal(first.verified, true);
    assert.equal(first.cached, false);
    assert.equal(downloadCount, 1);
    assert.deepEqual(first.plugins.map(p => p.name), ['hdrgm.s5p', 'lut17.s5p', 'spktr.s5p']);
    assert.deepEqual(first.defaultEnabled, ['lut17.s5p']);

    // Second fetch should hit disk cache without re-downloading ZIP
    const second = await fetchLuminolRelease({
      source: 'github',
      tag: 'v1.2.0',
      release: listed.releases[0],
      cacheDir,
      fetchImpl: mockFetch,
    });
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(downloadCount, 1);

    // Tampered ZIP must fail SHA-256 verification
    const tamperedFetch = async url => {
      if (url.endsWith('SHA256SUMS.txt')) return makeResponse(sumsBuf);
      if (url.endsWith('luminol-sd-v1.2.0.zip')) return makeResponse(Buffer.from('CORRUPTED'));
      return makeResponse('not found', { status: 404 });
    };
    const bad = await fetchLuminolRelease({
      source: 'github',
      tag: 'v1.2.0',
      release: listed.releases[0],
      fetchImpl: tamperedFetch,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'LUMINOL_VERIFY');
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true });
  }
});

test('luminolPackage handles plugin conflict resolution and hook-chain ordering', async () => {
  const pkg = await import('../src/tools/sdext/luminolPackage.js');
  const plugins = [
    pkg.enrichPlugin({ name: 'lut17.s5p' }),
    pkg.enrichPlugin({ name: 'hdrgm.s5p' }),
    pkg.enrichPlugin({ name: 'spktr.s5p' }),
    pkg.enrichPlugin({ name: 'v_patch.s5p' }),
  ];

  // Enabling spktr.s5p should automatically disable lut17.s5p
  const toggled = pkg.resolvePluginToggle(['lut17.s5p', 'v_patch.s5p'], 'spktr.s5p', plugins);
  assert.deepEqual(toggled.deactivated, ['lut17.s5p']);
  assert.deepEqual(toggled.nextSelected, ['v_patch.s5p', 'spktr.s5p']);

  // hdrgm.s5p must be ordered before lut17.s5p in MODS/LIST.TXT
  const listTxt = pkg.buildModListTxt(['v_patch.s5p', 'lut17.s5p', 'hdrgm.s5p'], plugins, { tag: 'v1.2.0', source: 'github' });
  const lines = listTxt.trim().split('\n').filter(l => !l.startsWith('#'));
  assert.deepEqual(lines, ['hdrgm.s5p', 'lut17.s5p', 'v_patch.s5p']);
});

test('auto mode concurrently races GitHub and Gitee, picks the lower-latency mirror, and falls back on download failure', async () => {
  const coreBuf = Buffer.from('S5DK-AUTO-CORE');
  const lutBuf = Buffer.from('S5P3-AUTO-LUT');
  const zipBuf = makeZip([
    ['S5_DK.BIN', coreBuf],
    ['MODS/LIST.TXT', 'lut17.s5p\n'],
    ['MODS/lut17.s5p', lutBuf],
  ]);
  const sumsBuf = Buffer.from(`${sha256(zipBuf)}  luminol-sd-v2.0.0.zip\n`);
  const delay = ms => new Promise(r => setTimeout(r, ms));

  const ghReleases = [{
    tag_name: 'v2.0.0',
    published_at: '2026-12-20T00:00:00Z',
    assets: [
      { name: 'luminol-sd-v2.0.0.zip', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v2.0.0/luminol-sd-v2.0.0.zip', size: zipBuf.length },
      { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/LumiMod/Luminol/releases/download/v2.0.0/SHA256SUMS.txt', size: sumsBuf.length },
    ],
  }];
  const giteeReleases = [{
    tag_name: 'v2.0.0',
    created_at: '2026-12-20T00:00:00+08:00',
    assets: [
      { name: 'luminol-sd-v2.0.0.zip', browser_download_url: 'https://gitee.com/mirror/Luminol/releases/download/v2.0.0/luminol-sd-v2.0.0.zip', size: zipBuf.length },
      { name: 'SHA256SUMS.txt', browser_download_url: 'https://gitee.com/mirror/Luminol/releases/download/v2.0.0/SHA256SUMS.txt', size: sumsBuf.length },
    ],
  }];

  const repos = { github: 'LumiMod/Luminol', gitee: 'mirror/Luminol' };

  // Case 1: Gitee is faster (10ms vs 120ms) -> picks Gitee
  const giteeFasterFetch = async url => {
    const isGitee = url.includes('gitee.com');
    await delay(isGitee ? 10 : 120);
    if (url.includes('/releases?')) return makeResponse(JSON.stringify(isGitee ? giteeReleases : ghReleases));
    if (url.endsWith('SHA256SUMS.txt')) return makeResponse(sumsBuf);
    if (url.endsWith('.zip')) return makeResponse(zipBuf);
    return makeResponse('not found', { status: 404 });
  };
  const listedGitee = await listLuminolReleases({ source: 'auto', repos, fetchImpl: giteeFasterFetch });
  assert.equal(listedGitee.ok, true);
  assert.equal(listedGitee.source, 'gitee');

  const fetchedGitee = await fetchLuminolRelease({ source: 'auto', repos, tag: 'v2.0.0', fetchImpl: giteeFasterFetch });
  assert.equal(fetchedGitee.ok, true);
  assert.equal(fetchedGitee.source, 'gitee');
  assert.equal(fetchedGitee.verified, true);

  // Case 2: GitHub is faster (10ms vs 120ms) -> picks GitHub
  const githubFasterFetch = async url => {
    const isGitee = url.includes('gitee.com');
    await delay(isGitee ? 120 : 10);
    if (url.includes('/releases?')) return makeResponse(JSON.stringify(isGitee ? giteeReleases : ghReleases));
    if (url.endsWith('SHA256SUMS.txt')) return makeResponse(sumsBuf);
    if (url.endsWith('.zip')) return makeResponse(zipBuf);
    return makeResponse('not found', { status: 404 });
  };
  const fetchedGh = await fetchLuminolRelease({ source: 'auto', repos, tag: 'v2.0.0', fetchImpl: githubFasterFetch });
  assert.equal(fetchedGh.ok, true);
  assert.equal(fetchedGh.source, 'github');

  // Case 3: Faster mirror (Gitee) fails ZIP download -> automatically falls back to GitHub
  const giteeBrokenZipFetch = async url => {
    const isGitee = url.includes('gitee.com');
    await delay(isGitee ? 10 : 60);
    if (url.includes('/releases?')) return makeResponse(JSON.stringify(isGitee ? giteeReleases : ghReleases));
    if (url.endsWith('SHA256SUMS.txt')) return makeResponse(sumsBuf);
    if (url.endsWith('.zip')) {
      return isGitee ? makeResponse('bad gateway', { status: 502 }) : makeResponse(zipBuf);
    }
    return makeResponse('not found', { status: 404 });
  };
  const fallbackRes = await fetchLuminolRelease({ source: 'auto', repos, tag: 'v2.0.0', fetchImpl: giteeBrokenZipFetch });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.source, 'github');
});
