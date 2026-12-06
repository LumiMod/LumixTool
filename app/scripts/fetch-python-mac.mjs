// Downloads Astral python-build-standalone for macOS release builds and
// unpacks it to vendor/python-mac-<arch> (bundled as resources/python).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '3.13.18';
const RELEASE = '20261201';
const ASSETS = {
  arm64: {
    file: `cpython-${VERSION}+${RELEASE}-aarch64-apple-darwin-install_only_stripped.tar.gz`,
    url: `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE}/cpython-${VERSION}%2B${RELEASE}-aarch64-apple-darwin-install_only_stripped.tar.gz`,
    sha256: '268742d897c489ab565f7d6d00079ddf27cf5960abae4901dfb9abe51a774474',
  },
  x64: {
    file: `cpython-${VERSION}+${RELEASE}-x86_64-apple-darwin-install_only_stripped.tar.gz`,
    url: `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE}/cpython-${VERSION}%2B${RELEASE}-x86_64-apple-darwin-install_only_stripped.tar.gz`,
    sha256: 'da5273ffab2c8ea9dcade58c3f9fbf9df8cc43c7838b7d1e65b0a00b8c2e4e06',
  },
};

function parseArch(argv) {
  const idx = argv.indexOf('--arch');
  const raw = idx >= 0 ? argv[idx + 1] : (process.arch === 'arm64' ? 'arm64' : 'x64');
  if (!Object.hasOwn(ASSETS, raw)) {
    throw new Error(`Unsupported macOS architecture "${raw}". Expected arm64 or x64.`);
  }
  return raw;
}

const arch = parseArch(process.argv.slice(2));
const asset = ASSETS[arch];
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cache = join(root, 'vendor', 'cache', asset.file);
const target = join(root, 'vendor', `python-mac-${arch}`);
const marker = `.version-${VERSION}-${RELEASE}`;
const sha = buf => createHash('sha256').update(buf).digest('hex');

if (existsSync(join(target, 'bin', 'python3')) && existsSync(join(target, marker))) {
  console.log(`macOS Python ${VERSION} (${arch}) already prepared`);
  process.exit(0);
}

let archive = existsSync(cache) ? readFileSync(cache) : null;
if (!archive || sha(archive) !== asset.sha256) {
  console.log(`Downloading ${asset.url}`);
  const response = await fetch(asset.url);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  archive = Buffer.from(await response.arrayBuffer());
  mkdirSync(dirname(cache), { recursive: true });
  writeFileSync(cache, archive);
}
if (sha(archive) !== asset.sha256) {
  throw new Error(`Python archive SHA-256 mismatch for ${asset.file}`);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
execFileSync('tar', ['-xzf', cache, '--strip-components=1', '-C', target]);
writeFileSync(join(target, marker), '');
console.log(`macOS Python ${VERSION} (${arch}) unpacked to ${target}`);
