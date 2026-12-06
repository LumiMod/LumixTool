const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { Runtime } = require('../runtime');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumixtool-opengate-'));
  const events = [];
  const runtime = new Runtime({
    configPath: path.join(directory, 'config.json'),
    legacyConfigPath: path.join(directory, 'old.json'),
    mock: true,
    onProgress: event => events.push(event),
  });
  return { runtime, events, directory };
}

test('open gate v1.7 RAM unlock, Cinema Mode, and Flash persistence lifecycle in mock runtime', async t => {
  const { runtime, events, directory } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const before = await runtime.status();
  assert.equal(before.unlock.supported, true);
  assert.equal(before.unlock.unlocked, false);
  assert.equal(before.unlock.totalAnchors, 47);
  assert.equal(before.unlock.totalPatches, 11);
  assert.equal(before.unlock.pb2State, 'stock');

  // RAM unlock with Cinema Mode
  const result = await runtime.setUnlock({ enable: true, cinema: true });
  assert.equal(result.ok, true);
  assert.equal(result.unlocked, true);
  assert.equal(result.cinemaMode, true);
  assert.ok(events.some(event => event.phase === 'unlock' && event.done === 23 && event.total === 23));

  const after = await runtime.status();
  assert.equal(after.unlock.unlocked, true);
  assert.equal(after.unlock.ramUnlocked, true);
  assert.equal(after.unlock.cinemaMode, true);
  assert.equal(after.unlock.unlockedWords, 11);
  assert.equal(after.unlock.cinemaWords, 12);

  // Restore RAM back to stock
  assert.equal((await runtime.setUnlock(false)).ok, true);
  const restored = await runtime.status();
  assert.equal(restored.unlock.unlocked, false);
  assert.equal(restored.unlock.cinemaMode, false);
  assert.equal(restored.unlock.stock, true);

  // Verify before stage must fail and leave pb2State unchanged
  const verifyBeforeStage = await runtime.verifyFlashUnlock({ action: 'install', cinema: true });
  assert.equal(verifyBeforeStage.ok, false);
  assert.equal(verifyBeforeStage.notTriggered, true);
  assert.equal((await runtime.status()).unlock.pb2State, 'stock');

  // Flash persistence stage -> verify (before trigger fails) -> simulate trigger -> verify succeeds
  const staged = await runtime.stageFlashUnlock({ action: 'install', cinema: true });
  assert.equal(staged.ok, true);
  assert.equal(staged.staged, true);
  assert.equal((await runtime.status()).unlock.flashStaged, true);

  const notTriggered = await runtime.verifyFlashUnlock({ action: 'install', cinema: true });
  assert.equal(notTriggered.ok, false);
  assert.equal(notTriggered.notTriggered, true);
  assert.equal((await runtime.status()).unlock.pb2State, 'stock');

  assert.equal(runtime.simulateFlashMenuTrigger(), true);
  const verified = await runtime.verifyFlashUnlock({ action: 'install', cinema: true });
  assert.equal(verified.ok, true);
  assert.equal(verified.verified, true);
  const perm = await runtime.status();
  assert.equal(perm.unlock.pb2State, 'installed_cinema');
  assert.equal(perm.unlock.permanentInstalled, true);
  assert.equal(perm.unlock.permanentCinema, true);
  assert.equal(perm.unlock.unlocked, true);
  assert.equal(perm.unlock.flashStaged, false);

  // Cancel flow clears staged state and subsequent verify must fail without changing pb2State
  await runtime.stageFlashUnlock({ action: 'uninstall', cinema: false });
  assert.equal((await runtime.cancelFlashUnlock()).ok, true);
  assert.equal((await runtime.status()).unlock.flashStaged, false);
  const afterCancelVerify = await runtime.verifyFlashUnlock({ action: 'uninstall', cinema: false });
  assert.equal(afterCancelVerify.ok, false);
  assert.equal(afterCancelVerify.notTriggered, true);
  assert.equal((await runtime.status()).unlock.pb2State, 'installed_cinema');
});

test('open gate refuses unverified mock firmware, bad arguments and non-Windows live mode', async t => {
  const { runtime, directory } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  runtime.configureMock({ scenario: 'unverified' });
  const refused = await runtime.setUnlock(true);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /仅支持初代 DC-S5/);
  const flashRefused = await runtime.stageFlashUnlock({ action: 'install', cinema: false });
  assert.equal(flashRefused.ok, false);
  const status = await runtime.status();
  assert.equal(status.unlock.supported, false);
  assert.equal(status.unlock.unlocked, false);

  runtime.configureMock({ scenario: 'connected' });
  assert.match((await runtime.setUnlock('yes')).error, /参数无效/);
  assert.match((await runtime.setUnlock(1)).error, /参数无效/);
  assert.match((await runtime.stageFlashUnlock({ action: 'bad' })).error, /参数无效/);

  const live = new Runtime({
    configPath: path.join(directory, 'live.json'),
    legacyConfigPath: path.join(directory, 'old.json'),
    platform: 'linux',
  });
  const platformRefused = await live.setUnlock(true);
  assert.equal(platformRefused.ok, false);
  assert.match(platformRefused.error, /Windows 或 macOS/);
});

test('desktop open gate renders mode chooser, Cinema Mode, RAM/Flash states, warnings, and progress', async () => {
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
    const { default: OpenGate } = await server.ssrLoadModule('/src/tools/OpenGate.jsx');
    const unlockInfo = extra => ({
      supported: true,
      firmware: 'MC801 2.9',
      unlocked: false,
      ramUnlocked: false,
      fullyUnlocked: false,
      stock: true,
      unlockedWords: 0,
      verifiedAnchors: 47,
      totalAnchors: 47,
      totalPatches: 11,
      cinemaMode: false,
      ramCinema: false,
      cinemaSupported: true,
      cinemaWords: 0,
      totalCinemaPatches: 12,
      pb2State: 'stock',
      pb2Supported: true,
      permanentInstalled: false,
      permanentCinema: false,
      flashStaged: false,
      ...extra,
    });
    const base = (unlock, extra = {}) => ({
      api: {},
      ready: true,
      locked: false,
      busy: null,
      progress: null,
      env: { python: 'python' },
      navigate() {},
      runOperation: async () => ({ ok: true }),
      device: { connected: true, body_version: '0x0290', unlock, ...extra },
    });
    const render = device => renderToStaticMarkup(React.createElement(OpenGate, { device }));

    // Locked: shows mode selector (RAM + Flash), Cinema Mode option, default RAM unlock button
    const lockedHtml = render(base(unlockInfo({})));
    assert.ok(lockedHtml.includes('id="modeRamCard"'));
    assert.ok(lockedHtml.includes('id="modeFlashCard"'));
    assert.ok(lockedHtml.includes('id="optCinemaMode"'));
    assert.ok(lockedHtml.includes('id="btnUnlockCamera"'));
    assert.ok(lockedHtml.includes('未解锁'));
    assert.ok(!lockedHtml.includes('id="btnPromptRestoreUnlock"'));

    // RAM Unlocked: shows restore button + switch-to-flash button
    const unlockedHtml = render(base(unlockInfo({
      unlocked: true,
      ramUnlocked: true,
      fullyUnlocked: true,
      stock: false,
      unlockedWords: 11,
    })));
    assert.ok(unlockedHtml.includes('id="btnPromptRestoreUnlock"'));
    assert.ok(unlockedHtml.includes('id="btnSwitchToFlash"'));
    assert.ok(unlockedHtml.includes('临时解锁已生效'));
    assert.ok(!unlockedHtml.includes('id="btnUnlockCamera"'));

    // Permanent Flash Installed: clean card with uninstall button (triggers modal) & Cinema Mode option button
    const permHtml = render(base(unlockInfo({
      unlocked: true,
      permanentInstalled: true,
      permanentCinema: true,
      cinemaMode: true,
      pb2State: 'installed_cinema',
      stock: false,
    })));
    assert.ok(permHtml.includes('id="btnUninstallFlash"'));
    assert.ok(permHtml.includes('id="btnChangePermOptions"'));
    assert.ok(!permHtml.includes('id="flashRiskModal"'));

    // Flash Staged: shows step 1 of 2 menu trigger prompt and cancel button;
    // when controlled pendingCommit is preserved across remount, Verify button stays visible
    const stagedHtml = render(base(unlockInfo({ flashStaged: true })));
    assert.ok(stagedHtml.includes('id="flashCommitAlert"'));
    assert.ok(stagedHtml.includes('id="btnCancelFlash"'));
    const controlledStagedHtml = renderToStaticMarkup(React.createElement(OpenGate, {
      mobile: true,
      deviceState: { connected: true, deviceSessionKey: 'usb:1:cam', unlock: unlockInfo({ flashStaged: true }) },
      pendingCommit: { action: 'install', cinema: true, sessionKey: 'usb:1:cam' },
      onPendingCommitChange() {},
    }));
    assert.ok(controlledStagedHtml.includes('id="btnVerifyFlash"'));
    assert.ok(controlledStagedHtml.includes('id="btnCancelFlash"'));

    // Unsupported firmware
    const unsupportedHtml = render(base({ supported: false, unlocked: false, error: '固件特征不匹配' }));
    assert.ok(unsupportedHtml.includes('当前固件不支持片门全开解锁'));
    assert.ok(unsupportedHtml.includes('固件特征不匹配'));

    // Disconnected
    const disconnectedHtml = render({ ...base({}), device: { connected: false } });
    assert.ok(disconnectedHtml.includes('id="openGateConnectBtn"'));

    // Busy progress
    const busyHtml = render({
      ...base(unlockInfo({})),
      locked: true,
      busy: { tool: 'open-gate' },
      progress: { phase: 'unlock', done: 10, total: 19 },
    });
    assert.ok(busyHtml.includes('53%'));
  } finally {
    await server.close();
  }
});
