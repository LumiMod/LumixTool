const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { Runtime } = require('../runtime');

test('detectCameraLuminolStatus classifies stock V2.9, already-Luminol variants, PTP, and unsupported', async () => {
  const { createServer } = await import('vite');
  const server = await createServer({ root: path.resolve(__dirname, '..'), server: { middlewareMode: true, hmr: false } });
  try {
    const { detectCameraLuminolStatus } = await server.ssrLoadModule('/src/tools/firmware/luminolRelease.mjs');

    assert.equal(detectCameraLuminolStatus(null).status, 'disconnected');
    assert.equal(detectCameraLuminolStatus({ connected: false, mode: 'ptp' }).status, 'ptp');

    const stock = detectCameraLuminolStatus({ connected: true, body_version: '0x0290', verified: true });
    assert.equal(stock.status, 'ready');
    assert.equal(stock.canProceed, true);

    const baseInstalled = detectCameraLuminolStatus({ connected: true, body_version: '0x0200' });
    assert.equal(baseInstalled.status, 'already_luminol');
    assert.equal(baseInstalled.kind, 'base_firmware');
    assert.equal(baseInstalled.canProceed, false);

    const pb2Installed = detectCameraLuminolStatus({
      connected: true,
      body_version: '0x0290',
      unlock: { permanentLuminol: true, pb2State: 'installed_luminol' },
    });
    assert.equal(pb2Installed.status, 'already_luminol');
    assert.equal(pb2Installed.kind, 'postboot2');
    assert.equal(pb2Installed.canProceed, false);

    const ramActive = detectCameraLuminolStatus({
      connected: true,
      body_version: '0x0290',
      unlock: { ramLuminolState: 'active' },
    });
    assert.equal(ramActive.status, 'already_luminol');
    assert.equal(ramActive.kind, 'ram_active');

    const unsupported = detectCameraLuminolStatus({ connected: true, body_version: '0x0280', verified: false });
    assert.equal(unsupported.status, 'unsupported');
    assert.equal(unsupported.canProceed, false);
  } finally {
    await server.close();
  }
});

test('buildModsListTxt and loadLuminolSdFiles bundle S5_DK.BIN, custom LIST.TXT, and selected plugins', async () => {
  const root = path.resolve(__dirname, '..');
  const { createServer } = await import('vite');
  const server = await createServer({ root, server: { middlewareMode: true, hmr: false } });
  try {
    const {
      BUNDLED_LUMINOL_RELEASE,
      buildModsListTxt,
      loadLuminolSdFiles,
      resolveLuminolRelease,
    } = await server.ssrLoadModule('/src/tools/firmware/luminolRelease.mjs');

    const listTxt = buildModsListTxt(BUNDLED_LUMINOL_RELEASE, ['lut17', 'wfm']);
    assert.match(listTxt, /^lut17\.s5p$/m);
    assert.match(listTxt, /^wfm\.s5p$/m);
    assert.match(listTxt, /^# v_patch\.s5p$/m);

    const fakeFetch = async url => new Response(await readFile(path.join(root, 'public', url)));
    const pkg = await loadLuminolSdFiles(BUNDLED_LUMINOL_RELEASE, ['lut17', 'v_patch', 'sfx'], fakeFetch);
    assert.deepEqual(
      pkg.files.map(f => f.path),
      ['S5_DK.BIN', 'MODS/LIST.TXT', 'MODS/lut17.s5p', 'MODS/v_patch.s5p', 'MODS/sfx.s5p'],
    );
    assert.equal(pkg.pluginCount, 3);
    assert.ok(pkg.bytes > 60000);

    // Remote manifest resolver falls back cleanly to bundled when remote fails or is null
    const bundled = await resolveLuminolRelease({ bundledManifest: BUNDLED_LUMINOL_RELEASE });
    assert.equal(bundled.source, 'bundled');
    const fallback = await resolveLuminolRelease({
      bundledManifest: BUNDLED_LUMINOL_RELEASE,
      remoteUrl: 'https://example.invalid/luminol-release.json',
      fetchImpl: async () => { throw new Error('offline'); },
    });
    assert.equal(fallback.source, 'bundled');
    assert.equal(fallback.remoteError, 'offline');
  } finally {
    await server.close();
  }
});

test('runtime.installLuminolToSd emits all 4 progress phases in mock mode and blocks MC801e.upd on disk', async () => {
  const phases = [];
  const mockRuntime = new Runtime({
    configPath: path.join(os.tmpdir(), `lumix-mock-${Date.now()}.json`),
    mock: true,
    onProgress: p => phases.push(p.phase),
  });
  const res = await mockRuntime.installLuminolToSd({
    variant: 'net',
    files: [
      { rel: 'S5_DK.BIN', buffer: Buffer.from('S5DK') },
      { rel: 'MODS/LIST.TXT', buffer: Buffer.from('lut17.s5p\n') },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.variant, 'net');
  assert.equal(res.firmwareName, 'S5___V30.BIN');
  for (const expectedPhase of ['luminol-sd-safety', 'luminol-sd-copy-fw', 'luminol-sd-verify-fw', 'luminol-sd-copy-mods']) {
    assert.ok(phases.includes(expectedPhase), `missing phase ${expectedPhase}`);
  }

  // Live mode hard red-line: reject SD directory containing MC801e.upd
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumix-mc801e-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'MC801e.upd'), 'danger');
    const liveRuntime = new Runtime({
      configPath: path.join(tmpDir, 'config.json'),
      mock: false,
    });
    const blocked = await liveRuntime.installLuminolToSd({
      sourcePath: path.join(tmpDir, 'dummy.bin'),
      destDir: tmpDir,
      files: [],
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'MC801E_CONFLICT');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LuminolInstallWizard i18n keys and all visual guide screens render cleanly across zh/en/ja', async () => {
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { createServer } = await import('vite');
  const server = await createServer({ root: path.resolve(__dirname, '..'), server: { middlewareMode: true, hmr: false } });
  try {
    const { I18nProvider, MESSAGES } = await server.ssrLoadModule('/src/i18n.jsx');
    const {
      ArtFirmwareCompare,
      ArtSdCardLayout,
      ArtServiceMode,
    } = await server.ssrLoadModule('/src/tools/firmware/LuminolGuideArt.jsx');
    const {
      FlashMenuScreen,
      LuminolMenuScreen,
    } = await server.ssrLoadModule('/src/components/wizard/LuminolMenuScreens.jsx');
    const { overallCopyPercent } = await server.ssrLoadModule('/src/tools/firmware/LuminolInstallWizard.jsx');

    const zhKeys = Object.keys(MESSAGES.zh).filter(k => k.startsWith('lumWiz.'));
    assert.ok(zhKeys.length >= 90, `expected >= 90 lumWiz keys, got ${zhKeys.length}`);
    for (const lang of ['en', 'ja']) {
      for (const key of zhKeys) {
        assert.ok(MESSAGES[lang][key], `missing ${lang} translation for ${key}`);
      }
    }

    // Verify progress weighting for full install vs plugins-only
    assert.equal(overallCopyPercent('luminol-sd-safety', 1, 1, false, false), 10);
    assert.equal(overallCopyPercent('luminol-sd-copy-fw', 1, 2, false, false), 33);
    assert.equal(overallCopyPercent('luminol-sd-verify-fw', 1, 1, false, false), 85);
    assert.equal(overallCopyPercent('luminol-sd-copy-mods', 1, 2, false, true), 50);
    assert.equal(overallCopyPercent('luminol-sd-copy-mods', 1, 1, true, false), 100);

    // Render all visual guide components in zh / en / ja and assert no raw key leaks
    for (const lang of ['zh', 'en', 'ja']) {
      const html = renderToStaticMarkup(createElement(
        I18nProvider,
        { initialLang: lang },
        createElement('div', null,
          createElement(ArtServiceMode, { connected: false }),
          createElement(ArtServiceMode, { connected: true }),
          createElement(ArtFirmwareCompare, { selected: 'base' }),
          createElement(ArtFirmwareCompare, { selected: 'net' }),
          createElement(ArtSdCardLayout, { skipFirmware: false, pluginCount: 2 }),
          createElement(FlashMenuScreen, { index: 0 }),
          createElement(FlashMenuScreen, { index: 1 }),
          createElement(LuminolMenuScreen, { index: 0 }),
          createElement(LuminolMenuScreen, { index: 1 }),
        ),
      ));
      assert.ok(!html.includes('lumWiz.'), `untranslated lumWiz key leaked in ${lang}`);
      assert.ok(html.includes('S5___V30.BIN'));
      assert.ok(html.includes('Luminol'));
    }
  } finally {
    await server.close();
  }
});

test('runtime.installLuminolToSd supports skipFirmware plugins-only mode', async () => {
  const phases = [];
  const mockRuntime = new Runtime({
    configPath: path.join(os.tmpdir(), `lumix-mock-po-${Date.now()}.json`),
    mock: true,
    onProgress: p => phases.push(p.phase),
  });
  const res = await mockRuntime.installLuminolToSd({
    skipFirmware: true,
    files: [
      { rel: 'S5_DK.BIN', buffer: Buffer.from('S5DK') },
      { rel: 'MODS/LIST.TXT', buffer: Buffer.from('lut17.s5p\n') },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.skipFirmware, true);
  assert.equal(res.firmwareName, null);
  assert.ok(phases.every(p => p === 'luminol-sd-copy-mods'));
});
