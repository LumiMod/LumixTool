import bundledRelease from '../../luminol-release.json';

export const BUNDLED_LUMINOL_RELEASE = bundledRelease;

export function getDefaultEnabledPlugins(manifest = BUNDLED_LUMINOL_RELEASE, variant = 'base') {
  const supportsNet = variant === 'net';
  return (manifest?.plugins || [])
    .filter(p => p.bundled && p.defaultEnabled && (!p.requiresNet || supportsNet))
    .map(p => p.id);
}

export function getSelectablePlugins(manifest = BUNDLED_LUMINOL_RELEASE, variant = 'base') {
  const supportsNet = variant === 'net';
  return (manifest?.plugins || []).map(plugin => {
    let selectable = true;
    let disabledReason = null;
    if (!plugin.bundled) {
      selectable = false;
      disabledReason = 'not_bundled';
    } else if (plugin.requiresNet && !supportsNet) {
      selectable = false;
      disabledReason = 'requires_net';
    }
    return {
      ...plugin,
      selectable,
      disabledReason,
    };
  });
}

/**
 * Step 1: Determine whether the connected camera is already running Luminol.
 * Returns { status, kind, bodyVersion, canProceed } where:
 *   - 'disconnected': no service-mode camera connected
 *   - 'ptp': connected in PTP mode instead of service mode
 *   - 'already_luminol': camera already has Luminol (flashed base/net Ver 2.0, postboot2, or RAM)
 *   - 'unsupported': not DC-S5 official V2.9 (0x0290)
 *   - 'ready': stock DC-S5 V2.9, safe to proceed to Step 2
 */
export function detectCameraLuminolStatus(device) {
  if (!device) {
    return { status: 'disconnected', kind: null, bodyVersion: null, canProceed: false };
  }
  if (!device.connected && device.mode === 'ptp') {
    return { status: 'ptp', kind: null, bodyVersion: null, canProceed: false };
  }
  if (!device.connected || device.error || device.mode === 'ptp') {
    return { status: 'disconnected', kind: null, bodyVersion: null, canProceed: false };
  }

  const bodyVersion = typeof device.body_version === 'string' ? device.body_version.toUpperCase() : '';
  const unlock = device.unlock || {};
  const bypass = device.updateBypass || {};

  // 1. Flashed Luminol base/net firmware reports body_version 0x0200 (Ver.2.0)
  if (bodyVersion === '0X0200' || device.luminol?.installed === true) {
    return {
      status: 'already_luminol',
      kind: 'base_firmware',
      bodyVersion: device.body_version || '0x0200',
      canProceed: false,
    };
  }

  // 2. Permanent postboot2 Luminol installation
  if (unlock.permanentLuminol === true || unlock.pb2State === 'installed_luminol') {
    return {
      status: 'already_luminol',
      kind: 'postboot2',
      bodyVersion: device.body_version || '0x0290',
      canProceed: false,
    };
  }

  // 3. Volatile RAM Luminol active or staged
  const ramState = unlock.ramLuminolState || (unlock.ramLuminol ? 'staged' : 'stock');
  if (ramState === 'active' || ramState === 'staged') {
    return {
      status: 'already_luminol',
      kind: ramState === 'active' ? 'ram_active' : 'ram_staged',
      bodyVersion: device.body_version || '0x0290',
      canProceed: false,
    };
  }

  // 4. Stock DC-S5 V2.9 (0x0290) verification
  const isV29 = bodyVersion === '0X0290' || bypass.supported === true || device.verified === true;
  if (!isV29) {
    return {
      status: 'unsupported',
      kind: null,
      bodyVersion: device.body_version || '',
      canProceed: false,
    };
  }

  return {
    status: 'ready',
    kind: 'stock_v29',
    bodyVersion: device.body_version || '0x0290',
    canProceed: true,
  };
}

/**
 * Generates strict FAT32 8.3 A:\MODS\LIST.TXT matching Luminol's explicit startup order.
 */
export function buildModsListTxt(manifest = BUNDLED_LUMINOL_RELEASE, enabledIds = []) {
  const enabledSet = new Set(Array.isArray(enabledIds) ? enabledIds : []);
  const lines = [
    '# Lumix DC-S5 Explicit Mod Startup & Chained Hook Order (FAT32 8.3)',
    '# ONLY plugins explicitly listed below are loaded (top -> bottom = 1st -> last in hook chain)',
  ];
  for (const plugin of manifest?.plugins || []) {
    if (!plugin.bundled) continue;
    if (enabledSet.has(plugin.id)) {
      lines.push(plugin.file);
    } else {
      lines.push(`# ${plugin.file}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
  }
  return btoa(binary);
}

/**
 * Loads S5_DK.BIN, generated MODS/LIST.TXT, and the selected MODS/*.s5p files
 * into base64 payloads ready for SD card writing & byte-for-byte verification.
 */
export async function loadLuminolSdFiles(
  manifest = BUNDLED_LUMINOL_RELEASE,
  enabledIds = [],
  fetchImpl = globalThis.fetch,
) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is unavailable');
  }
  const enabledSet = new Set(Array.isArray(enabledIds) ? enabledIds : []);
  const files = [];
  let bytes = 0;

  // 1. Core runtime S5_DK.BIN
  const core = manifest?.core;
  if (!core?.path || !core?.url) throw new Error('Invalid Luminol release manifest: missing core');
  const coreRes = await fetchImpl(core.url, { cache: 'no-store' });
  if (!coreRes.ok) throw new Error(`${core.path}: HTTP ${coreRes.status}`);
  const coreBuf = new Uint8Array(await coreRes.arrayBuffer());
  if (!coreBuf.length) throw new Error(`${core.path} (0 B)`);
  bytes += coreBuf.length;
  files.push({ path: core.path, base64: bytesToBase64(coreBuf) });

  // 2. Generated MODS/LIST.TXT
  const listTxt = buildModsListTxt(manifest, enabledIds);
  const listBuf = new TextEncoder().encode(listTxt);
  bytes += listBuf.length;
  files.push({ path: 'MODS/LIST.TXT', base64: bytesToBase64(listBuf) });

  // 3. Selected bundled plugins (MODS/*.s5p)
  const selectedPlugins = (manifest?.plugins || []).filter(p => p.bundled && enabledSet.has(p.id));
  for (const plugin of selectedPlugins) {
    const res = await fetchImpl(plugin.url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`MODS/${plugin.file}: HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (!buf.length) throw new Error(`MODS/${plugin.file} (0 B)`);
    bytes += buf.length;
    files.push({ path: `MODS/${plugin.file}`, base64: bytesToBase64(buf) });
  }

  return {
    files,
    bytes,
    pluginCount: selectedPlugins.length,
    enabledPlugins: selectedPlugins.map(p => p.id),
  };
}

/**
 * Future-ready release manifest resolver.
 * Currently returns the bundled release; when distribution.remoteManifestUrl is
 * configured on a future release server, it fetches & validates the remote manifest
 * and falls back cleanly to the bundled release on error.
 */
export async function resolveLuminolRelease({
  bundledManifest = BUNDLED_LUMINOL_RELEASE,
  remoteUrl = bundledManifest?.distribution?.remoteManifestUrl || null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!remoteUrl || typeof fetchImpl !== 'function') {
    return { manifest: bundledManifest, source: 'bundled' };
  }
  try {
    const res = await fetchImpl(remoteUrl, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = await res.json();
    if (!remote || remote.schemaVersion !== 1 || !remote.core?.path || !Array.isArray(remote.plugins)) {
      throw new Error('Invalid remote Luminol release manifest');
    }
    return { manifest: remote, source: 'remote' };
  } catch (error) {
    if (bundledManifest?.distribution?.fallbackToBundled !== false) {
      return { manifest: bundledManifest, source: 'bundled', remoteError: error?.message || String(error) };
    }
    throw error;
  }
}
