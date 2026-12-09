const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

test('mobileApi encodes PCM, scans uncached memory, allocates slots, and renders clean MobileApp & OpenGate', async () => {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: path.resolve(__dirname, '..'),
    mode: 'android',
    plugins: [{
      name: 'ssr-stub-css',
      enforce: 'pre',
      resolveId(id) {
        if (id.endsWith('.css')) return '\0stub-css';
      },
      load(id) {
        if (id === '\0stub-css') return 'export default "";';
      },
    }],
  });
  try {
    const { mockMemoryMap } = await server.ssrLoadModule('/memory.mjs');
    const calls = [];
    let savedMap = null;
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
      LumixAndroid: {
        invoke(requestId, method, payloadJson) {
          const args = JSON.parse(payloadJson);
          calls.push({ method, args });
          if (method === 'scanMemory') {
            globalThis.window.__lumixResolve(requestId, {
              ok: true,
              map: { ...mockMemoryMap(), scannedAt: '2026-11-24T00:00:00Z', bodyVersion: '0x0290' },
            });
          } else if (method === 'applySlots') {
            globalThis.window.__lumixResolve(requestId, { ok: true, succeeded: args.allocations.map(a => a.index) });
          } else if (method === 'saveMemoryMap') {
            savedMap = args.map;
            globalThis.window.__lumixResolve(requestId, { ok: true });
          } else {
            globalThis.window.__lumixResolve(requestId, { ok: true, connected: false, mode: 'none' });
          }
        },
      },
    };

    const mobileApi = await server.ssrLoadModule('/src/mobileApi.js');

    const raw = new Uint8Array(90000);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 13) & 0xff;
    const b64 = mobileApi.arrayBufferToBase64(raw.buffer);
    assert.deepEqual(new Uint8Array(Buffer.from(b64, 'base64')), raw);

    const res = await mobileApi.applySoundBatch({
      indices: [1, 2],
      pcm: new Uint8Array(2000).buffer,
      samples: 1000,
      version: '0x0290',
      currentMap: null,
      entries: [],
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.succeeded, [1, 2]);
    assert.deepEqual(calls.map(c => c.method), ['scanMemory', 'applySlots', 'saveMemoryMap']);
    assert.equal(calls[1].args.allocations[0].address, '0x8F000000');
    assert.equal(calls[1].args.allocations[1].address, '0x8F001000');
    assert.equal(savedMap.runs[0].kind, 'lumixtool');

    const { default: OpenGate } = await server.ssrLoadModule('/src/tools/OpenGate.jsx');
    const desktopHtml = renderToStaticMarkup(React.createElement(OpenGate, { mobile: false }));
    assert.match(desktopHtml, /6K 片门全开/);
    assert.match(desktopHtml, /5952 × 3968/);

    const mobileArmedHtml = renderToStaticMarkup(React.createElement(OpenGate, {
      mobile: true,
      deviceState: {
        connected: true,
        body_version: '0x0290',
        unlock: { supported: true, unlocked: true, ramUnlocked: true, firmware: 'MC801 2.9' },
      },
    }));
    assert.match(mobileArmedHtml, /临时解锁已生效/);
    assert.match(mobileArmedHtml, /恢复原厂默认/);

    const mobileReadyHtml = renderToStaticMarkup(React.createElement(OpenGate, {
      mobile: true,
      deviceState: {
        connected: true,
        body_version: '0x0290',
        unlock: { supported: true, unlocked: false, ramUnlocked: false, pb2State: 'stock', pb2Supported: true, firmware: 'MC801 2.9' },
      },
    }));
    assert.match(mobileReadyHtml, /id="modeRamCard"/);
    assert.match(mobileReadyHtml, /id="modeFlashCard"/);
    assert.match(mobileReadyHtml, /id="optCinemaMode"/);

    const mobilePermHtml = renderToStaticMarkup(React.createElement(OpenGate, {
      mobile: true,
      deviceState: {
        connected: true,
        body_version: '0x0290',
        unlock: { supported: true, unlocked: true, permanentInstalled: true, permanentCinema: true, pb2State: 'installed_cinema', firmware: 'MC801 2.9' },
      },
    }));
    assert.match(mobilePermHtml, /id="btnUninstallFlash"/);
    assert.match(mobilePermHtml, /id="btnChangePermOptions"/);
    assert.ok(!mobilePermHtml.includes('id="flashRiskModal"'));

    const { default: MobileApp } = await server.ssrLoadModule('/src/MobileApp.jsx');
    const homeHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.match(homeHtml, /片门全开解锁/);
    assert.match(homeHtml, /相机音效替换/);
    assert.match(homeHtml, /一键安装 Luminol/);
    assert.match(homeHtml, /id="tool-firmware"/);
    assert.match(homeHtml, /机身校准备份/);
    assert.match(homeHtml, /id="tool-memory"/);
    assert.match(homeHtml, /前往 GitHub 点亮 Star/);
    assert.match(homeHtml, /id="btnSupportAuthor"/);

    const openRes = await mobileApi.openExternal();
    assert.equal(openRes.ok, true);
    assert.deepEqual(calls.at(-1), {
      method: 'openExternal',
      args: { url: 'https://github.com/USER-HFC/Lumix_Tool' },
    });

    const { default: Settings } = await server.ssrLoadModule('/src/components/Settings.jsx');
    const settingsHtml = renderToStaticMarkup(React.createElement(Settings, { device: { env: {}, locked: false, api: {} } }));
    assert.match(settingsHtml, /给作者赞赏/);
    assert.match(settingsHtml, /id="btnSettingsStar"/);
    assert.match(settingsHtml, /暂未开发/);
    assert.match(settingsHtml, /简体中文/);
    assert.match(settingsHtml, /English/);
    assert.match(settingsHtml, /日本語/);
    assert.doesNotMatch(settingsHtml, /关于 LumixTool<\/div><div class="ant-card-extra"><span[^>]*>v/);

    assert.match(homeHtml, /id="headerDevicePill"[\s\S]*id="headerSettingsBtn"/);

    globalThis.history = { state: { tool: 'camera' } };
    const cameraHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.match(cameraHtml, /guide-ring/);
    assert.match(cameraHtml, /回放 ▶/);
    assert.match(cameraHtml, /AF-ON/);

    globalThis.history = { state: { tool: 'audio' } };
    const audioHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.match(audioHtml, /常用音效/);
    assert.match(audioHtml, /对焦提示音/);
    assert.match(audioHtml, /电子快门·单张/);
    assert.match(audioHtml, /自拍倒计时/);

    globalThis.history = { state: { tool: 'firmware' } };
    const mobileFwHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.match(mobileFwHtml, /id="fwSafeCheckCard"/);
    assert.match(mobileFwHtml, /id="btnPickFirmware"/);
    assert.match(mobileFwHtml, /id="fwBypassCard"/);
    assert.match(mobileFwHtml, /id="fwConnectBtn"/);

    globalThis.history = { state: { tool: 'memory' } };
    const mobileMemHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.match(mobileMemHtml, /id="calibrationDumpCard"/);
    assert.match(mobileMemHtml, /id="memConnectBtn"/);
    assert.match(mobileMemHtml, /id="btnToggleAdvancedMem"/);

    const { default: FirmwareUpdate } = await server.ssrLoadModule('/src/tools/firmware/FirmwareUpdate.jsx');
    const fwReadyHtml = renderToStaticMarkup(React.createElement(FirmwareUpdate, {
      mobile: true,
      deviceState: {
        connected: true,
        body_version: '0x0290',
        updateBypass: {
          supported: true,
          readyToFlash: true,
          verifyBypassed: true,
          switchOn: true,
          menuUnlocked: true,
          canRestore: true,
          blockingGates: [],
          safetyBlockingGates: [],
          blockingGateDetails: [],
          switchRaw: '0x0001',
          codeRaw: '0xD021',
          menuCodeRaw: '0x2102',
        },
      },
    }));
    assert.match(fwReadyHtml, /已就绪，现在可以拔线刷机/);
    assert.match(fwReadyHtml, /id="btnRestoreFirmwareUpdate"/);

    // Safe firmware shows "Copy to SD Card" button; unsafe firmware hides it
    const fwSafeCopyHtml = renderToStaticMarkup(React.createElement(FirmwareUpdate, {
      mobile: true,
      onCopyFirmwareToSd: () => {},
      initialVerifyResult: {
        ok: true,
        safe: true,
        strict: false,
        elapsedMs: 1200,
        file: { path: 'content://mock/S5___V30.bin', name: 'S5___V30.bin', size: 90238464, sha256: 'a'.repeat(64) },
        summary: { model: 'MC801', versionText: 'V3.0', stockCount: 47, totalComponents: 48, protectedRegionsOk: 47, protectedRegionsTotal: 47, modifiedComponents: [], failCount: 0, warnCount: 0, passCount: 18, isStockV29: false },
        stages: [],
        failures: [],
        warnings: [],
      },
    }));
    assert.match(fwSafeCopyHtml, /id="btnCopyFirmwareToSd"/);
    assert.match(fwSafeCopyHtml, /拷贝到存储卡/);

    const fwUnsafeCopyHtml = renderToStaticMarkup(React.createElement(FirmwareUpdate, {
      mobile: true,
      onCopyFirmwareToSd: () => {},
      initialVerifyResult: {
        ok: true,
        safe: false,
        strict: false,
        elapsedMs: 500,
        file: { path: 'content://mock/bad.bin', name: 'bad.bin', size: 90238464, sha256: 'b'.repeat(64) },
        summary: { model: 'MC801', versionText: 'V3.0', stockCount: 46, totalComponents: 48, protectedRegionsOk: 46, protectedRegionsTotal: 47, modifiedComponents: [], failCount: 2, warnCount: 0, passCount: 10, isStockV29: false },
        stages: [],
        failures: ['bad'],
        warnings: [],
      },
    }));
    assert.doesNotMatch(fwUnsafeCopyHtml, /id="btnCopyFirmwareToSd"/);

    const fwBlockedHtml = renderToStaticMarkup(React.createElement(FirmwareUpdate, {
      mobile: true,
      deviceState: {
        connected: true,
        body_version: '0x0290',
        updateBypass: {
          supported: true,
          readyToFlash: false,
          verifyBypassed: false,
          switchOn: false,
          menuUnlocked: false,
          canRestore: false,
          blockingGates: ['无线/网络标志 (0x88CC1C80=0x1)'],
          safetyBlockingGates: ['无线/网络标志 (0x88CC1C80=0x1)'],
          blockingGateDetails: [{ id: 'gate4', kind: 'safety', addr: '0x88CC1C80', value: '0x1' }],
        },
      },
    }));
    assert.match(fwBlockedHtml, /id="fwSafetyGateAlert"/);
    assert.match(fwBlockedHtml, /id="btnUnlockFirmwareUpdate"[^>]*disabled/);

    const { default: Memory } = await server.ssrLoadModule('/src/tools/memory/Memory.jsx');
    const memUnverifiedHtml = renderToStaticMarkup(React.createElement(Memory, {
      mobile: true,
      deviceState: {
        connected: true,
        verified: false,
        body_version: '0x0280',
        soundTable: { ok: false, entries: [] },
      },
    }));
    assert.match(memUnverifiedHtml, /id="calUnsupportedAlert"/);
    assert.match(memUnverifiedHtml, /id="btnDumpCalibration"[^>]*disabled/);

    globalThis.history = { state: { tool: 'settings' } };
    const mobileSettingsHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.match(mobileSettingsHtml, /暂未开发/);
    assert.match(mobileSettingsHtml, /id="btnMobileSettingsStar"/);
    assert.match(mobileSettingsHtml, /简体中文/);
    assert.match(mobileSettingsHtml, /English/);
    assert.match(mobileSettingsHtml, /日本語/);
    assert.match(mobileSettingsHtml, /<strong>关于 LumixTool<\/strong><\/div>/);

    globalThis.history = { state: { tool: 'lut' } };
    const lutHomeHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.doesNotMatch(lutHomeHtml, /lut-beta/);
    assert.doesNotMatch(lutHomeHtml, />Beta</);
    assert.doesNotMatch(lutHomeHtml, /尚未经/);

    globalThis.history = { state: { tool: 'lut', lutView: { page: 'transfer' } } };
    const lutTransferHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.doesNotMatch(lutTransferHtml, />Beta</);
    assert.doesNotMatch(lutTransferHtml, /尚未经/);
    assert.doesNotMatch(lutTransferHtml, /真机验证/);

    globalThis.history = { state: { tool: 'lut', lutView: { page: 'guide', route: 'camera' } } };
    const lutGuideHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.doesNotMatch(lutGuideHtml, /Beta/);
    assert.doesNotMatch(lutGuideHtml, /尚未经/);
    assert.doesNotMatch(lutGuideHtml, /实机验证/);

    globalThis.history = { state: { tool: 'settings' } };

    const enHomeHtml = renderToStaticMarkup(React.createElement(MobileApp, { initialLang: 'en' }));
    assert.match(enHomeHtml, /OTA Updates/);
    assert.match(enHomeHtml, /Coming soon/);

    const jaHomeHtml = renderToStaticMarkup(React.createElement(MobileApp, { initialLang: 'ja' }));
    assert.match(jaHomeHtml, /OTA アップデート/);
    assert.match(jaHomeHtml, /未開発/);

    // First-launch LanguagePicker appears when localStorage has no saved language
    globalThis.localStorage = { getItem: () => null, setItem() {} };
    const firstLaunchHtml = renderToStaticMarkup(React.createElement(MobileApp));
    assert.match(firstLaunchHtml, /id="langPickerTitle"/);
    assert.match(firstLaunchHtml, /data-lang="zh"/);
    assert.match(firstLaunchHtml, /data-lang="en"/);
    assert.match(firstLaunchHtml, /data-lang="ja"/);
    delete globalThis.localStorage;
    delete globalThis.history;
  } finally {
    delete globalThis.window;
    await server.close();
  }
});
