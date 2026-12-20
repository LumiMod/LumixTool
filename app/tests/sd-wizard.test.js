const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFile } = require('node:fs/promises');

test('persistent install orders card preparation, safe ejection, battery removal and first use', async () => {
  const { createServer } = await import('vite');
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const server = await createServer({ root: path.resolve(__dirname, '..'), server: { middlewareMode: true, hmr: false } });
  try {
    const { BodyVerificationStep, BatteryStep, verifiedPage } = await server.ssrLoadModule('/src/tools/sdext/SdExtensionWizard.jsx');
    const { MESSAGES } = await server.ssrLoadModule('/src/i18n.jsx');
    const pages = (mode, sdResult, persistent = true) => [4, 5, 6].map(step => verifiedPage({ step, mode, sdResult, persistent }));
    for (const method of ['reader', 'pcstorage']) {
      for (const action of ['copy', 'verify']) {
        assert.deepEqual(pages('install', { action, method }), ['eject', 'battery', 'firstUse']);
        assert.deepEqual(pages('install', { action, method }, false), [null, null, null]);
      }
    }
    for (const result of [undefined, { action: 'previous' }]) {
      assert.deepEqual(pages('install', result), ['prepare', 'battery', 'firstUse']);
      assert.deepEqual(pages('uninstall', result), ['battery', 'restore', null]);
    }
    for (const lang of ['zh', 'en', 'ja']) {
      const t = key => { assert.ok(MESSAGES[lang][key], lang + ' ' + key); return MESSAGES[lang][key]; };
      const text = name => t('wiz.s3.' + name);
      const render = props => renderToStaticMarkup(createElement(BodyVerificationStep, { t, connected: true, ...props }));
      const battery = props => renderToStaticMarkup(createElement(BatteryStep, { t, ...props }));
      for (const key of ['ejectWait', 'ejected']) assert.ok(text(key));
      const previous = battery({ mode: 'install', previous: true });
      assert.ok(previous.includes(text('ejectIfMounted')));
      assert.ok(previous.includes(text('insertCard')));
      const deferred = battery({ mode: 'install', deferred: true });
      assert.ok(deferred.includes(text('ejectIfMounted')));
      assert.ok(!deferred.includes(text('insertCard')));
      assert.ok(battery({ mode: 'install', reader: true }).includes(text('insertCard')));
      for (const mode of ['install', 'uninstall']) {
        const guide = render({ mode });
        assert.equal(guide.includes(text('restartWarning')), mode === 'uninstall');
        assert.equal(guide.includes(text('wait')), mode === 'uninstall');
        assert.ok(!guide.includes(text('batteryTitle')));
        const done = battery({ mode });
        assert.match(text('batteryTitle'), /5/);
        assert.ok(done.includes(text('batteryTitle') + '</h2>'));
        assert.ok(done.includes(['disconnect', 'removeBattery', 'reinsert'].map(name => '<li>' + text(name) + '</li>').join('')));
        assert.ok(done.includes(text('restarted')));
        assert.ok(!done.includes(text('restartWarning')));
        for (const props of [{ connected: false }, { error: 'USB' }, { result: { ok: true } }, { result: { ok: false, verified: true } }]) {
          const unresolved = render({ mode, ...props });
          for (const name of ['unconfirmed', 'reconnect', 'verify', 'leaveUnconfirmed']) assert.ok(unresolved.includes(text(name)));
          for (const name of ['batteryTitle', 'restarted', 'verifiedTitle']) assert.ok(!unresolved.includes(text(name)));
        }
      }
    }
  } finally {
    await server.close();
  }
});

test('SD wizard distinguishes writing from read-only checks against the bundled package', async t => {
  const root = path.resolve(__dirname, '..');
  const { createServer } = await import('vite');
  const server = await createServer({ root, server: { middlewareMode: true, hmr: false } });
  try {
    const { runCardAction, sanitizeSdLutFilename, buildLutListTxt } = await server.ssrLoadModule('/src/tools/sdext/SdExtensionWizard.jsx');
    const { translate, MESSAGES } = await server.ssrLoadModule('/src/i18n.jsx');
    t.mock.method(globalThis, 'fetch', async url => new Response(await readFile(path.join(root, 'public', url))));
    const success = (files, verifiedOnly) => ({
      ok: true, files: files.length, verifiedOnly,
      bytes: files.reduce((sum, file) => sum + Buffer.byteLength(file.base64, 'base64'), 0),
    });
    let writes = 0;
    const callbacks = {
      t: key => key,
      onCopySd: async (files, method) => {
        writes++;
        assert.equal(method, 'pcstorage');
        return { ...success(files, false), files: files.map(file => file.path) };
      },
      onVerifySd: async (files, method) => {
        assert.equal(method, 'reader');
        assert.equal(files[0].path, 'S5_DK.BIN');
        assert.equal(files[1].path, 'MODS/LIST.TXT');
        return success(files, true);
      },
    };
    const check = (onVerifySd = callbacks.onVerifySd, opts = {}) => runCardAction('verify', 'reader', { ...callbacks, onVerifySd, ...opts });
    assert.deepEqual(await check(), { action: 'verify', count: 7, method: 'reader' });
    assert.equal(await check(() => ({ ok: true, canceled: true })), null);
    await assert.rejects(check(null), /wiz.failed/);
    for (const incomplete of [{ verifiedOnly: undefined }, { verifiedOnly: false }, { bytes: 0 }, { files: 6 }]) {
      await assert.rejects(check(files => ({ ...success(files, true), ...incomplete })), /wiz.card.checkFailed/);
    }
    await assert.rejects(check(() => ({ ok: false, code: 'SD_VERIFY', path: 'MODS/LIST.TXT' })),
      /MODS\/LIST\.TXT.*wiz.card.checkFailed/);
    assert.equal(writes, 0, 'checking never invokes the writer, even on failure');
    const copy = (onCopySd, opts = {}) => runCardAction('copy', 'pcstorage', { ...callbacks, onCopySd, ...opts });
    assert.deepEqual(await copy(callbacks.onCopySd), { action: 'copy', count: 7, method: 'pcstorage' });
    await assert.rejects(copy(files => success(files, undefined)), /wiz.card.checkFailed/);
    for (const [code, key] of [['SD_SYNC', 'wiz.card.syncFailed'], ['SD_WRITE', 'wiz.s5.copyFailed']]) {
      await assert.rejects(copy(() => ({ ok: false, code, path: 'S5_DK.BIN' })),
        { message: 'S5_DK.BIN · ' + key });
    }

    // Verify bundled LUTs + extra local LUT + LUT/LIST.TXT config generation and lutOnly mode
    let capturedFiles = [];
    const captureCopy = async (files, method) => {
      capturedFiles = files;
      return { ...success(files, false), files: files.map(f => f.path) };
    };
    const extraBytes = new TextEncoder().encode('LUT_3D_SIZE 2\n0 0 0\n');
    const withExtra = await copy(captureCopy, {
      extraLuts: [{ name: 'MY_FILM.CUBE', bytes: extraBytes }],
    });
    assert.deepEqual(withExtra, { action: 'copy', count: 8, method: 'pcstorage' });
    assert.ok(capturedFiles.some(f => f.path === 'MODS/lut17.s5p'));
    assert.ok(capturedFiles.some(f => f.path === 'MODS/v_patch.s5p'));
    assert.ok(!capturedFiles.some(f => f.path === 'MODS/wfm.s5p'));
    const modListEntry = capturedFiles.find(f => f.path === 'MODS/LIST.TXT');
    assert.ok(modListEntry, 'MODS/LIST.TXT must be generated');
    const modListText = Buffer.from(modListEntry.base64, 'base64').toString('utf8');
    assert.ok(modListText.includes('lut17.s5p\nv_patch.s5p\n'));
    assert.ok(capturedFiles.some(f => f.path === 'LUT/CINEWARM.VLT'));
    assert.ok(capturedFiles.some(f => f.path === 'LUT/BW_HC.VLT'));
    assert.ok(capturedFiles.some(f => f.path === 'LUT/MY_FILM.CUBE'));
    const listEntry = capturedFiles.find(f => f.path === 'LUT/LIST.TXT');
    assert.ok(listEntry, 'LUT/LIST.TXT must be generated');
    const listText = Buffer.from(listEntry.base64, 'base64').toString('utf8');
    assert.ok(listText.includes('CINEWARM.VLT\nBW_HC.VLT\nMY_FILM.CUBE\n'));

    const lutOnlyRes = await copy(captureCopy, {
      lutOnly: true,
      extraLuts: [{ name: 'MY_FILM.CUBE', bytes: extraBytes }],
    });
    assert.deepEqual(lutOnlyRes, { action: 'copy', count: 4, method: 'pcstorage' });
    assert.deepEqual(
      capturedFiles.map(f => f.path),
      ['LUT/CINEWARM.VLT', 'LUT/BW_HC.VLT', 'LUT/MY_FILM.CUBE', 'LUT/LIST.TXT'],
    );

    // Sanitizer & LUT manifest helper checks
    const used = new Set(['cinewarm.vlt']);
    assert.equal(sanitizeSdLutFilename('富士 胶片.cube', used), 'LUT.CUBE');
    assert.equal(sanitizeSdLutFilename('CON.cube', used), 'LUT.CUBE');
    assert.equal(sanitizeSdLutFilename('cinewarm.vlt', used), 'CINEWARM_2.VLT');
    assert.equal(sanitizeSdLutFilename('readme.txt', used), null);
    assert.ok(buildLutListTxt(['A.VLT', 'a.vlt', 'B.CUBE']).endsWith('A.VLT\nB.CUBE\n'));

    for (const lang of ['zh', 'en', 'ja']) {
      for (const key of ['written', 'checked', 'previous']) {
        assert.ok(translate(lang, 'wiz.card.' + key, { count: 15 }).includes('15'));
      }
      for (const key of [
        'ejectCamera', 'ejectCard', 'androidEject', 'pcStep4', 'readerStep3', 'checkOnly', 'recheck', 'syncFailed',
        'writeLuts', 'copyLutsOnly', 'lutOnlyTitle', 'scopeAll', 'scopeLut', 'lutTitle', 'lutHint', 'lutBuiltIn', 'lutAdd',
      ]) {
        assert.ok(MESSAGES[lang]['wiz.card.' + key], lang + ' ' + key);
      }
    }
  } finally {
    await server.close();
  }
});
