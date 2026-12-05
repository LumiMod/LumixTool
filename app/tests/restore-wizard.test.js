const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const firmware = require('../src/official-restore.json');

const flow = import('../src/tools/restore/restoreFlow.mjs');
const idle = { phase: 'idle' };
const ready = { phase: 'ready' };
const cached = { ok: true, cached: true };
const agreement = { licenseId: 'license-id', licenseText: 'License\n\nComplete text.' };
const license = { phase: 'license', ...agreement };
const offered = { ok: true, cached: false, ...agreement };
const names = { bin: 'S5___V29.bin', upd: 'MC801.upd' };
const receipt = kind => ({
  ok: true, verified: true, name: names[kind], bytes: firmware.fileBytes, sha256: firmware.fileSha256,
});

function mockBridge() {
  const calls = [];
  return {
    calls,
    async onGetOfficialRestore(args) { calls.push(['get', args]); return offered; },
    async onFetchOfficialRestore(args) { calls.push(['fetch', args]); return cached; },
    async onSaveOfficialRestore(args) { calls.push(['save', args]); return receipt(args.kind); },
  };
}

test('no request is issued before the user asks for firmware, accepts the license or chooses an output', async () => {
  const { startRestoreRequest } = await flow;
  const bridge = mockBridge();
  const start = (state, action) => startRestoreRequest(state, action, 'dc-s5', bridge);
  assert.equal(start(idle, 'accept'), null);
  const first = start(idle, 'get');
  assert.deepEqual(bridge.calls, []);
  assert.deepEqual(first.pending, { phase: 'checking' });
  const review = await first.run();
  assert.deepEqual(review, license);
  const calls = [['get', { modelId: 'dc-s5' }]];
  assert.deepEqual(bridge.calls, calls);
  assert.equal(start(review, 'decline'), null);
  assert.equal(start(review, 'bin'), null);
  assert.deepEqual(bridge.calls, calls);
  const authorized = start(review, 'accept');
  assert.deepEqual(authorized.pending, { phase: 'fetching' });
  assert.deepEqual(await authorized.run(), ready);
  calls.push(['fetch', { modelId: 'dc-s5', licenseId: 'license-id', accepted: true }]);
  assert.deepEqual(bridge.calls, calls);
});

test('a verified local copy skips the license and download and saves only the chosen name', async () => {
  const { startRestoreRequest, restoreFileNames } = await flow;
  assert.deepEqual(restoreFileNames, names);
  for (const kind of Object.keys(names)) {
    const bridge = mockBridge();
    bridge.onGetOfficialRestore = async args => { bridge.calls.push(['get', args]); return cached; };
    const local = await startRestoreRequest(idle, 'get', 'dc-s5', bridge).run();
    assert.deepEqual(local, ready);
    const write = startRestoreRequest(local, kind, 'dc-s5', bridge);
    assert.deepEqual(write.pending, { phase: 'saving', kind });
    assert.deepEqual(await write.run(), { phase: 'saved', kind });
    assert.deepEqual(bridge.calls, [['get', { modelId: 'dc-s5' }], ['save', { modelId: 'dc-s5', kind }]]);
  }
});

test('unsupported models, unexpected output names and pending operations cannot start a request', async () => {
  const { startRestoreRequest } = await flow;
  const bridge = mockBridge();
  for (const [state, action] of [[idle, 'get'], [license, 'accept'], [ready, 'upd']]) {
    assert.equal(startRestoreRequest(state, action, 'other', bridge), null);
  }
  for (const phase of ['checking', 'fetching', 'saving', 'saved']) {
    for (const action of ['get', 'accept', 'bin', 'upd']) {
      assert.equal(startRestoreRequest({ phase }, action, 'dc-s5', bridge), null);
    }
  }
  assert.equal(startRestoreRequest(ready, 'other', 'dc-s5', bridge), null);
  assert.equal(startRestoreRequest(idle, 'upd', 'dc-s5', bridge), null);
  assert.deepEqual(bridge.calls, []);
});

test('a malformed license or unconfirmed cache cannot advance to saving', async () => {
  const { startRestoreRequest } = await flow;
  for (const patch of [{ cached: undefined }, { cached: 1 }, { licenseText: '  \n' }, { licenseText: ['license'] }, { licenseId: '' }, { licenseId: null }]) {
    const bridge = { onGetOfficialRestore: () => ({ ...offered, ...patch }) };
    const result = await startRestoreRequest(idle, 'get', 'dc-s5', bridge).run();
    assert.deepEqual(result, { phase: 'idle', error: 'RESTORE_LICENSE' });
    assert.equal(startRestoreRequest(result, 'accept', 'dc-s5', bridge), null);
  }
  for (const patch of [{ cached: 1 }, { cached: false }, { cached: undefined }, { ok: 1 }, { ok: false }]) {
    const bridge = { onFetchOfficialRestore: () => ({ ...cached, ...patch }) };
    const result = await startRestoreRequest(license, 'accept', 'dc-s5', bridge).run();
    assert.equal(result.phase, 'idle');
    assert.ok(result.error);
  }
});

test('each saved output requires the exact requested name, verified flag, byte count and SHA-256', async () => {
  const { startRestoreRequest } = await flow;
  for (const kind of Object.keys(names)) {
    for (const patch of [
      { verified: undefined }, { verified: 'true' }, { verified: false },
      { name: names[kind === 'bin' ? 'upd' : 'bin'] }, { name: names[kind] + '.bak' },
      { bytes: undefined }, { bytes: firmware.fileBytes - 1 }, { bytes: String(firmware.fileBytes) },
      { sha256: undefined }, { sha256: '0'.repeat(64) }, { sha256: firmware.fileSha256.slice(0, 16) },
    ]) {
      const bridge = { onSaveOfficialRestore: () => ({ ...receipt(kind), ...patch }) };
      const result = await startRestoreRequest(ready, kind, 'dc-s5', bridge).run();
      assert.deepEqual(result, { phase: 'idle', error: 'RESTORE_VERIFY' });
    }
  }
});

test('cancel or a target failure lets the user choose again, while a cache failure restarts acquisition', async () => {
  const { startRestoreRequest } = await flow;
  const attempt = reply => startRestoreRequest(ready, 'upd', 'dc-s5', { onSaveOfficialRestore: reply }).run();
  assert.deepEqual(await attempt(() => ({ ...receipt('upd'), canceled: true })), ready);
  for (const code of ['RESTORE_TARGET', 'RESTORE_BUSY']) {
    assert.deepEqual(await attempt(() => ({ ok: false, code })), { phase: 'ready', error: code });
  }
  assert.deepEqual(await attempt(() => ({ ok: false, code: 'RESTORE_CACHE' })), { phase: 'idle', error: 'RESTORE_CACHE' });
  assert.deepEqual(await attempt(() => { throw new Error('internal detail'); }), { phase: 'idle', error: 'UNKNOWN' });
  assert.deepEqual(await attempt(() => ({ code: 'unrecognized', error: 'internal detail' })), { phase: 'idle', error: 'UNKNOWN' });
  assert.deepEqual(await attempt(() => null), { phase: 'idle', error: 'UNKNOWN' });
});

test('all consent, status and restore error messages are localized in zh, en and ja', async t => {
  const { restoreErrors } = await flow;
  const { createServer } = await import('vite');
  const server = await createServer({
    root: path.resolve(__dirname, '..'), configFile: false, server: { middlewareMode: true, hmr: false },
  });
  t.after(() => server.close());
  const { translate } = await server.ssrLoadModule('/src/i18n.jsx');
  const strings = [
    'sourceNote', 'fileNote', 'get', 'offlineReady', 'license', 'accept', 'decline',
    'checking', 'fetching', 'closeHint', 'chooseOutput', 'saving', 'keepConnected',
    'saved', 'eject', 'manualReady', ...[...restoreErrors, 'UNKNOWN'].map(code => 'error.' + code),
  ];
  for (const message of strings) {
    const key = 'wiz.r1.' + message;
    const translations = ['zh', 'en', 'ja'].map(lang => translate(lang, key, { ...names, size: 88, name: names.upd }));
    assert.equal(new Set(translations).size, 3, key);
    for (const text of translations) {
      assert.ok(text.length > 0 && text !== key && !text.includes('{'), key);
      if (message === 'fileNote') assert.ok(text.includes(names.bin) && text.includes(names.upd));
      if (message === 'sourceNote') assert.ok(text.includes('88 MB'));
    }
  }
});
