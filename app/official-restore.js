'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { createInflateRaw } = require('node:zlib');
const manifest = Object.freeze(require('./src/official-restore.json'));

const ORIGIN = 'https://av.jpn.support.panasonic.com';
const BLOCK = 256 * 1024;
const MAX_HTML = 512 * 1024;
const LICENSE = 'RESTORE_LICENSE';
const NETWORK = 'RESTORE_NETWORK';
const SOURCE = 'RESTORE_SOURCE';
const CACHE = 'RESTORE_CACHE';
const TARGET = 'RESTORE_TARGET';
const VERIFY = 'RESTORE_VERIFY';
const archive = { bytes: manifest.archiveBytes, sha256: manifest.archiveSha256 };
const image = { bytes: manifest.fileBytes, sha256: manifest.fileSha256 };

class RestoreError extends Error {}
function check(condition, code) {
  if (!condition) throw new RestoreError(code);
}
async function guard(code, task) {
  try {
    return await task();
  } catch (error) {
    if (error instanceof RestoreError) throw error;
    throw new RestoreError(code);
  }
}

function official(href, base) {
  check(typeof href === 'string' && href.trim(), SOURCE);
  let url;
  try { url = new URL(href, base); } catch { throw new RestoreError(SOURCE); }
  check(url.protocol === 'https:' && url.origin === ORIGIN &&
    !url.username && !url.password && !url.hash, SOURCE);
  return url.href;
}

// Only the POST to the form from the displayed license may transmit acceptance.
async function readResponse(request, initial, receive, post = false) {
  return guard(NETWORK, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), post ? 600_000 : 30_000);
    try {
      let url = official(initial);
      let method = post ? 'POST' : 'GET';
      for (let hop = 0; hop < 6; hop++) {
        const options = {
          method, redirect: 'manual', signal: controller.signal,
          cache: 'no-store', credentials: 'omit',
        };
        if (method === 'POST') {
          options.headers = {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: manifest.licensePageUrl, Origin: ORIGIN,
          };
          options.body = new URLSearchParams({ MODEL: manifest.archiveName, submit: 'Accepted' }).toString();
        }
        const res = await request(url, options);
        check(!res.redirected && (!res.url || res.url === url), SOURCE);
        if ([301, 302, 303, 307, 308].includes(res.status)) {
          await res.body?.cancel();
          check(post && (method === 'GET' || res.status <= 303), SOURCE);
          url = official(res.headers.get('location'), url);
          method = 'GET';
          continue;
        }
        check(res.status === 200 && res.body, NETWORK);
        return await receive(res);
      }
      throw new RestoreError(SOURCE);
    } finally {
      controller.abort();
      clearTimeout(timeout);
    }
  });
}

async function html(res) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of res.body) {
    bytes += chunk.byteLength;
    check(bytes <= MAX_HTML, LICENSE);
    chunks.push(chunk);
  }
  return guard(LICENSE, () => new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ''));
}

function attr(text, name) {
  const match = text.match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return match && (match[1] ?? match[2] ?? match[3]);
}

function validatePage(page) {
  check(!/<base\b/i.test(page), SOURCE);
  const frames = [...page.matchAll(/<iframe\b([^>]*)>/gi)];
  check(frames.length === 1 &&
    official(attr(frames[0][1], 'src'), manifest.licensePageUrl) === manifest.licenseUrl, SOURCE);
  const forms = [...page.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi)]
    .filter(([, tag]) => attr(tag, 'method')?.toLowerCase() === 'post');
  check(forms.length === 1 &&
    official(attr(forms[0][1], 'action'), manifest.licensePageUrl) === manifest.formUrl, SOURCE);
  const inputs = [...forms[0][2].matchAll(/<input\b([^>]*)>/gi)]
    .map(m => m[1]).filter(tag => attr(tag, 'name'));
  const field = (type, name, value) => inputs.some(tag =>
    attr(tag, 'type')?.toLowerCase() === type && attr(tag, 'name') === name &&
    attr(tag, 'value') === value && !/\s(?:formaction|formmethod|disabled)\b/i.test(tag));
  check(inputs.length === 2 && field('hidden', 'MODEL', manifest.archiveName) &&
    field('submit', 'submit', 'Accepted'), SOURCE);
}

function parseLicense(page) {
  // The live English document uses a single title and paragraphs with line breaks.
  const body = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(page)?.[1];
  check(body, LICENSE);
  const entities = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—',
  };
  const text = body.replace(/\s+/gu, ' ')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li)\s*>/gi, '\n\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, (_, code) => {
      if (code[0] === '#') {
        const value = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
        check(value > 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff), LICENSE);
        return String.fromCodePoint(value);
      }
      check(Object.hasOwn(entities, code), LICENSE);
      return entities[code];
    }).replace(/ +/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const sections = [...text.matchAll(/^Article\s+(\d+)\b/gm)];
  check(text.startsWith('End User License Agreement\n') && sections.length >= 17 &&
    sections.every((article, i) => Number(article[1]) === i + 1), LICENSE);
  return text;
}

async function* chunks(file, start, size, error) {
  let offset = start;
  while (offset < start + size) {
    const buffer = Buffer.allocUnsafe(Math.min(BLOCK, start + size - offset));
    const { bytesRead } = await guard(error, () => file.read(buffer, 0, buffer.length, offset));
    check(bytesRead, error);
    offset += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

async function copyChecked(input, expected, mismatch, output, ioError) {
  let count = 0;
  const hash = createHash('sha256');
  for await (const chunk of input) {
    count += chunk.byteLength;
    check(count <= expected.bytes, mismatch);
    hash.update(chunk);
    if (output) await guard(ioError, () => output.writeFile(chunk));
  }
  check(count === expected.bytes && hash.digest('hex') === expected.sha256, mismatch);
}

async function verify(file, expected) {
  const stat = await file.stat();
  check(stat.isFile() && stat.size === expected.bytes, VERIFY);
  await copyChecked(chunks(file, 0, expected.bytes, VERIFY), expected, VERIFY);
  check((await file.stat()).size === expected.bytes, VERIFY);
}
async function withFile(name, task) {
  const file = await fs.open(name, 'r');
  try { return await task(file); } finally { await file.close(); }
}

// Parse only the single-entry Deflate format of the SHA-256-pinned archive.
// ZIP names are validated as bytes and never used to build output paths.
async function unpack(zip, target) {
  const read = async (offset, length) => {
    check(offset >= 0 && offset + length <= archive.bytes, SOURCE);
    const parts = [];
    for await (const part of chunks(zip, offset, length, CACHE)) parts.push(part);
    return Buffer.concat(parts);
  };
  const end = await read(archive.bytes - 22, 22);
  const directory = end.readUInt32LE(16);
  check(end.readUInt32LE() === 0x06054b50 && end.readUInt32LE(4) === 0 &&
    end.readUInt16LE(8) === 1 && end.readUInt16LE(10) === 1 && end.readUInt16LE(20) === 0 &&
    directory + end.readUInt32LE(12) === archive.bytes - 22, SOURCE);
  const filename = Buffer.from(manifest.fileName);
  const central = await read(directory, 46 + filename.length);
  const local = await read(0, 30 + filename.length);
  const size = central.readUInt32LE(20);
  const start = local.length + local.readUInt16LE(28);
  check(central.readUInt32LE() === 0x02014b50 && local.readUInt32LE() === 0x04034b50 &&
    central.readUInt32LE(42) === 0 && central.readUInt16LE(34) === 0 &&
    central.readUInt16LE(8) === 0 && central.readUInt16LE(10) === 8 &&
    central.subarray(8, 30).equals(local.subarray(6, 28)) &&
    central.readUInt32LE(24) === image.bytes && central.readUInt16LE(28) === filename.length &&
    central.subarray(46).equals(filename) && local.subarray(30).equals(filename) &&
    central.length + central.readUInt16LE(30) + central.readUInt16LE(32) === end.readUInt32LE(12) &&
    size > 0 && start + size === directory, SOURCE);
  await guard(SOURCE, () => pipeline(chunks(zip, start, size, CACHE),
    createInflateRaw({ chunkSize: BLOCK }),
    input => copyChecked(input, image, VERIFY, target, CACHE)));
}

async function temporary(dir, work, publish) {
  const name = path.join(dir, '.lumix-' + randomUUID() + '.tmp');
  const file = await fs.open(name, 'wx+', 0o600);
  let renamed = false;
  try {
    try {
      await work(file);
      if (publish) {
        await file.sync();
        await verify(file, image);
      }
    } finally { await file.close(); }
    if (publish) {
      await fs.rename(name, publish);
      renamed = true;
      await guard(VERIFY, () => withFile(publish, f => verify(f, image)));
    }
  } finally {
    if (!renamed) await fs.unlink(name);
  }
}

function createOfficialRestore({ cacheDir, fetch: request = globalThis.fetch, chooseTarget }) {
  const cached = path.join(cacheDir, manifest.fileName);
  let active = false;
  let consent;
  const run = task => async args => {
    if (args?.modelId !== manifest.modelId) return { ok: false, code: 'RESTORE_MODEL' };
    if (active) return { ok: false, code: 'RESTORE_BUSY' };
    active = true;
    try { return await task(args); } catch (error) {
      return { ok: false, code: error instanceof RestoreError ? error.message : CACHE };
    } finally { active = false; }
  };

  async function license() {
    validatePage(await readResponse(request, manifest.licensePageUrl, html));
    return parseLicense(await readResponse(request, manifest.licenseUrl, html));
  }
  async function cacheValid() {
    try {
      const info = await fs.lstat(cached);
      check(info.isFile(), CACHE);
      if (info.size !== image.bytes) return false;
      await withFile(cached, f => verify(f, image));
      return true;
    } catch (error) {
      if (error.code === 'ENOENT' || (error instanceof RestoreError && error.message === VERIFY)) return false;
      throw error;
    }
  }

  return {
    get: run(async () => {
      consent = null;
      if (await cacheValid()) return { ok: true, cached: true };
      const licenseText = await license();
      const licenseId = randomUUID();
      consent = { licenseText, licenseId };
      return { ok: true, cached: false, licenseText, licenseId };
    }),
    fetch: run(async ({ licenseId, accepted }) => {
      check(consent && accepted === true && licenseId === consent.licenseId, LICENSE);
      const displayed = consent.licenseText;
      consent = null;
      check(await license() === displayed, LICENSE);
      await fs.mkdir(cacheDir, { recursive: true });
      await temporary(cacheDir, async zip => {
        await readResponse(request, manifest.formUrl, res =>
          copyChecked(res.body, archive, SOURCE, zip, CACHE), true);
        await verify(zip, archive);
        await temporary(cacheDir, file => unpack(zip, file), cached);
      });
      return { ok: true, cached: true };
    }),
    save: run(async ({ kind }) => {
      check(kind === 'bin' || kind === 'upd', TARGET);
      check(await cacheValid(), CACHE);
      const name = kind === 'bin' ? manifest.fileName : manifest.recoveryName;
      const dest = await guard(TARGET, () => chooseTarget(name));
      if (dest === null) return { canceled: true };
      check(typeof dest === 'string' && path.isAbsolute(dest) && path.basename(dest) === name, TARGET);
      await guard(TARGET, () => temporary(path.dirname(dest), output =>
        guard(CACHE, () => withFile(cached, async input => {
          check((await input.stat()).size === image.bytes, CACHE);
          await copyChecked(chunks(input, 0, image.bytes, CACHE), image, CACHE, output, TARGET);
        })), dest));
      return { ok: true, verified: true, name, ...image };
    }),
  };
}

module.exports = { createOfficialRestore };
