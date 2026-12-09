const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const colors = require('../src/palette.json');
const adapter = import('../src/theme.mjs');
const gray = /^#([\da-f]{2})\1\1$/i;
const root = path.resolve(__dirname, '../src');

// These illustrations reproduce the camera LCD. Keep the exception inside the
// illustration so the surrounding controls still follow the app palette.
const cameraScreens = new Map([
  ['components/wizard/UsbMenuScreen.jsx', ['#7096ff', '#ffdf2e']],
  ['components/wizard/CameraMenuScreen.jsx', ['#ff3745', '#ffe52d']],
  ['components/wizard/LuminolMenuScreens.jsx', ['#7096ff', '#ffdf2e']],
  ['components/wizard/camera-menu.css', ['#ffdf2e', '#fff4a0']],
  ['tools/lut/LutMenuPreview.css', ['#a9c9ff', '#a59aff', '#ffda49']],
]);

test('illustrated camera menus retain their LCD colors independently of the app palette', () => {
  for (const [file, swatches] of cameraScreens) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, /var\(\s*--ui-/i, file + ' inherits an app theme color');
    for (const color of swatches) assert.ok(source.toLowerCase().includes(color), file + ' missing ' + color);
  }
});

// For neutral RGB the relative luminance is the linear value of any channel.
function luminance(hex) {
  const channel = parseInt(hex.slice(1, 3), 16) / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}
function contrast(a, b) {
  const ratio = (luminance(a) + 0.05) / (luminance(b) + 0.05);
  return Math.max(ratio, 1 / ratio);
}

test('palette has matching neutral roles and legible text in both modes', () => {
  assert.deepEqual(Object.keys(colors.light).sort(), Object.keys(colors.dark).sort());
  for (const [mode, group] of Object.entries(colors)) {
    for (const [key, value] of Object.entries(group)) assert.match(value, gray, mode + '.' + key);
    if (mode === 'fixed') continue;
    const check = (fg, bg, min) => assert.ok(contrast(group[fg], group[bg]) >= min,
      mode + ' ' + fg + ' on ' + bg + ' requires ' + min + ':1');
    for (const bg of ['bg', 'surface', 'raised', 'fill', 'hover', 'selected']) {
      for (const fg of ['text', 'muted', 'accent']) check(fg, bg, 4.5);
      check('focus', bg, 3);
    }
    for (const bg of ['accent', 'accent-hover', 'accent-active']) check('on-accent', bg, 4.5);
  }
});

test('document styles expose palette variables globally with dark mode only on desktop', async () => {
  const { themeStyles, palette } = await adapter;
  const mobile = themeStyles(true);
  const desktop = themeStyles(false);
  assert.match(mobile, /:root\{color-scheme:light/);
  assert.doesNotMatch(mobile, /prefers-color-scheme:dark/);
  assert.match(desktop, /prefers-color-scheme:dark\)\{:root\{color-scheme:dark/);
  for (const [mode, p] of Object.entries(palette)) {
    for (const [key, value] of Object.entries(p)) {
      const rule = '--ui-' + key + ':' + value + ';';
      assert.ok(desktop.includes(rule), rule);
      if (mode === 'light') assert.ok(mobile.includes(rule), rule);
    }
  }
});

test('Ant Design derives neutral presets and matching action and status colors', async () => {
  const theme = require('antd/lib/theme').default;
  const { antTheme } = await adapter;
  for (const [mode, algorithm] of [['light', theme.defaultAlgorithm], ['dark', theme.darkAlgorithm]]) {
    const t = theme.getDesignToken(antTheme(mode, algorithm));
    for (const [key, value] of Object.entries(t)) {
      if (typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)) assert.match(value, gray, key);
    }
    assert.equal(t.colorPrimary, colors[mode].accent);
    assert.equal(t.colorPrimaryHover, colors[mode]['accent-hover']);
    assert.equal(t.colorBgElevated, colors[mode].raised);
    for (const name of ['Primary', 'Info', 'Success', 'Warning', 'Error']) {
      assert.ok(contrast(t['color' + name], t.colorTextLightSolid) >= 4.5, name);
    }
    assert.ok(contrast(t.colorBgSpotlight, t.colorTextLightSolid) >= 4.5);
  }
});

test('app controls outside camera illustrations reference defined palette roles without local colors', async () => {
  const { palette } = await adapter;
  for (const file of fs.readdirSync(root, { recursive: true })) {
    if (!/\.(css|jsx)$/.test(file)) continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, /--ui-[\w-]+\s*:/, file + ' redefines a global role');
    if (cameraScreens.has(file.split(path.sep).join('/'))) continue;
    for (const [, key] of source.matchAll(/var\(\s*--ui-([\w-]+)/g)) {
      assert.ok(key in palette.light && key in palette.dark, file + ' unknown --ui-' + key);
    }
    const literal = source.match(/(?:[:\s('"=,])#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b|\b(?:rgb|hsl)a?\(\s*[\d.]/i);
    assert.ok(!literal, file + ' uses ' + literal?.[0] + ' outside palette.json');
  }
});
