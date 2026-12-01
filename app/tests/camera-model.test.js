const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

test('camera model registry and home switchers render cleanly on both desktop (exe) and mobile (app)', async () => {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: path.resolve(__dirname, '..'),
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

  const store = new Map();
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };

  try {
    const modelsMod = await server.ssrLoadModule('/src/cameraModels.jsx');
    assert.equal(modelsMod.DEFAULT_CAMERA_MODEL_ID, 'dc-s5');
    assert.deepEqual(modelsMod.CAMERA_MODELS.map(item => item.id), ['dc-s5']);
    assert.equal(modelsMod.getCameraModel('dc-s5').displayName, 'LUMIX DC-S5');
    assert.equal(modelsMod.getCameraModel('unknown-model').id, 'dc-s5');

    assert.equal(modelsMod.getStoredCameraModelId(), null);
    modelsMod.saveCameraModelId('dc-s5');
    assert.equal(modelsMod.getStoredCameraModelId(), 'dc-s5');
    modelsMod.saveCameraModelId('unsupported-camera');
    assert.equal(modelsMod.getStoredCameraModelId(), 'dc-s5');

    // Desktop (exe) home turns the existing LUMIX DC-S5 header card into the model switcher
    const { default: DesktopApp } = await server.ssrLoadModule('/src/App.jsx');
    const desktopZh = renderToStaticMarkup(React.createElement(DesktopApp, { initialLang: 'zh' }));
    assert.match(desktopZh, /id="cameraModelSwitcher"/);
    assert.match(desktopZh, /aria-label="切换相机机型"/);
    assert.match(desktopZh, /id="deviceModel"[^>]*>(?:<strong>)?LUMIX DC-S5</);
    assert.ok(!desktopZh.includes('id="cameraModelSelect"'));

    const desktopEn = renderToStaticMarkup(React.createElement(DesktopApp, { initialLang: 'en' }));
    assert.match(desktopEn, /id="cameraModelSwitcher"/);
    assert.match(desktopEn, /aria-label="Switch camera model"/);
    assert.match(desktopEn, /LUMIX DC-S5/);

    const desktopJa = renderToStaticMarkup(React.createElement(DesktopApp, { initialLang: 'ja' }));
    assert.match(desktopJa, /id="cameraModelSwitcher"/);
    assert.match(desktopJa, /aria-label="カメラ機種を切替"/);

    // Mobile (app) home reuses the LUMIX DC-S5 tag on the existing hero card as the model switcher
    const { default: MobileApp } = await server.ssrLoadModule('/src/MobileApp.jsx');
    const mobileZh = renderToStaticMarkup(React.createElement(MobileApp, { initialLang: 'zh' }));
    assert.match(mobileZh, /id="tool-camera"/);
    assert.match(mobileZh, /id="btnCameraModelSwitcher"/);
    assert.match(mobileZh, /aria-label="切换相机机型"/);
    assert.match(mobileZh, /LUMIX DC-S5/);
    assert.ok(!mobileZh.includes('class="model-bar"'));
    assert.ok(!mobileZh.includes('id="cameraModelSheet"'));

    const mobileEn = renderToStaticMarkup(React.createElement(MobileApp, { initialLang: 'en' }));
    assert.match(mobileEn, /aria-label="Switch camera model"/);
    assert.match(mobileEn, /LUMIX DC-S5/);

    const mobileJa = renderToStaticMarkup(React.createElement(MobileApp, { initialLang: 'ja' }));
    assert.match(mobileJa, /aria-label="カメラ機種を切替"/);
    assert.match(mobileJa, /LUMIX DC-S5/);

    // CameraModelSheet renders S5 option and S5-only note when open
    const { default: CameraModelSheet } = await server.ssrLoadModule('/src/components/CameraModelSheet.jsx');
    const { I18nProvider } = await server.ssrLoadModule('/src/i18n.jsx');
    const sheetZh = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { initialLang: 'zh' },
        React.createElement(
          modelsMod.CameraModelProvider,
          null,
          React.createElement(CameraModelSheet, { open: true, onClose() {} }),
        ),
      ),
    );
    assert.match(sheetZh, /id="cameraModelSheet"/);
    assert.match(sheetZh, /tabindex="-1"/);
    assert.match(sheetZh, /data-camera-model="dc-s5"/);
    assert.match(sheetZh, /aria-checked="true"/);
    assert.match(sheetZh, /选择相机机型/);
    assert.match(sheetZh, /当前仅支持 LUMIX DC-S5/);

    const mobileCss = fs.readFileSync(path.resolve(__dirname, '../src/mobile.css'), 'utf8');
    const sheetAnimPos = mobileCss.indexOf('.model-sheet {');
    const reducedMotionPos = mobileCss.lastIndexOf('@media (prefers-reduced-motion: reduce)');
    assert.ok(sheetAnimPos !== -1 && reducedMotionPos > sheetAnimPos, 'reduced-motion rule must follow .model-sheet animation');
  } finally {
    delete globalThis.localStorage;
    delete globalThis.window;
    await server.close();
  }
});
