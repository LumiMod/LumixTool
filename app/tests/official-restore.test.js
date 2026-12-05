'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const { deflateRawSync, crc32 } = require('node:zlib');
const stock = require('../src/official-restore.json');
const { createOfficialRestore } = require('../official-restore');

const args = { modelId: 'dc-s5' };
const accept = licenseId => ({ ...args, accepted: true, licenseId });
const save = kind => ({ ...args, kind });
const success = { ok: true, cached: true };
const fail = code => ({ ok: false, code: 'RESTORE_' + code });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const data = Buffer.from('A synthetic compressed file.\n'.repeat(23_000));
const page = `
  <form action="https://example.org/search"><input name="query"></form>
  <iframe src="../../license_en.html"></iframe>
  <form name="form1" action="${new URL(stock.formUrl).pathname}" method="post">
    <input name='MODEL' value='${stock.archiveName}' type="hidden">
    <input type=submit name="submit" value="Accepted">
    <input type="button" value="Not Accepted">
  </form>`;
const agreement = '<head><title>Site menu</title></head><body>\n' +
  '<script>never run me</script><style>other</style><!-- hidden -->' +
  '<h1>End User License Agreement</h1><div>' +
  Array.from({ length: 17 }, (_, i) => `<p>Article ${i + 1} Heading<br>
    Example &quot;term&quot; &amp;  user&rsquo;s &#x63;opy &#49;.</p>`).join('') +
  '</div></body>';

function zip(payload = data, filename = stock.fileName) {
  const body = deflateRawSync(payload);
  const name = Buffer.from(filename);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(payload), 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  local.copy(central, 6, 4);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

async function setup(t, { fixture = zip(), pin = {}, real = false } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lumix-restore-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let make = createOfficialRestore;
  if (!real) {
    // Isolate fixture hashes from the production manifest and IPC.
    const spec = {
      ...stock, archiveBytes: fixture.length, archiveSha256: sha(fixture),
      fileBytes: data.length, fileSha256: sha(data), ...pin,
    };
    await fs.mkdir(path.join(root, 'src'));
    const specPath = path.join(root, 'src', 'official-restore.json');
    const modulePath = path.join(root, 'official-restore.js');
    await fs.writeFile(specPath, JSON.stringify(spec));
    await fs.copyFile(require.resolve('../official-restore'), modulePath);
    make = require(modulePath).createOfficialRestore;
    t.after(() => { delete require.cache[modulePath]; delete require.cache[specPath]; });
  }
  const cacheDir = path.join(root, 'cache');
  const outDir = path.join(root, 'out');
  await fs.mkdir(outDir);
  const cached = path.join(cacheDir, stock.fileName);
  const s = {
    page, agreement, fixture, cacheDir, outDir, cached, calls: [], dialogs: [],
    dest: name => path.join(outDir, name),
    respond: url => new Response(url === stock.licensePageUrl ? s.page :
      url === stock.licenseUrl ? s.agreement : s.fixture),
    newInstance: () => make({
      cacheDir,
      fetch: async (url, init) => { s.calls.push({ url, ...init }); return s.respond(url, init); },
      chooseTarget: async name => { s.dialogs.push(name); return s.dest(name); },
    }),
    populate: async () => {
      const reply = await s.api.get(args);
      assert.equal(reply.cached, false);
      return s.api.fetch(accept(reply.licenseId));
    },
    posts: () => s.calls.filter(c => c.method === 'POST'),
  };
  s.api = s.newInstance();
  return s;
}

test('only the stock DC-S5 is supported and consent is required before posting', async t => {
  const s = await setup(t);
  for (const method of Object.values(s.api)) {
    for (const input of [null, {}, { modelId: 'dc-s5d' }]) {
      assert.deepEqual(await method(input), fail('MODEL'));
    }
  }
  assert.deepEqual(await s.api.save(save('upd')), fail('CACHE'));
  assert.deepEqual(await s.api.fetch(accept('old')), fail('LICENSE'));
  assert.equal(s.dialogs.length + s.calls.length, 0);
  const first = await s.api.get({ ...args, url: 'https://example.org/' });
  assert.notEqual(first.licenseId, undefined);
  const expected = ['End User License Agreement', ...Array.from({ length: 17 }, (_, i) =>
    `Article ${i + 1} Heading\nExample "term" & user’s copy 1.`)].join('\n\n');
  assert.equal(first.licenseText, expected);
  assert.deepEqual(s.calls.map(c => c.url), [stock.licensePageUrl, stock.licenseUrl]);
  const second = await s.api.get(args);
  assert.notEqual(first.licenseId, second.licenseId);
  assert.deepEqual(await s.api.fetch(accept(first.licenseId)), fail('LICENSE'));
  for (const accepted of [false, null, 1, 'true']) {
    assert.deepEqual(await s.api.fetch({ ...accept(second.licenseId), accepted }), fail('LICENSE'));
  }
  assert.equal(s.posts().length, 0);
  assert.deepEqual(await s.api.fetch(accept(second.licenseId)), success);
  assert.deepEqual(await s.api.fetch(accept(second.licenseId)), fail('LICENSE'));
  assert.equal(s.posts().length, 1);
  const post = s.posts()[0];
  assert.equal(post.url, stock.formUrl);
  assert.equal(post.body, 'MODEL=S5___V29.zip&submit=Accepted');
  assert.equal(post.headers.Referer, stock.licensePageUrl);
  assert.ok(s.calls.every(c => c.redirect === 'manual' && c.credentials === 'omit'));
});

test('changed model, source, fields or incomplete agreement never cause a POST', async t => {
  const s = await setup(t);
  for (const bad of [
    page.replace(stock.archiveName, 'S5D__V29.zip'),
    page.replace('download_s.cgi', 'elsewhere.cgi'),
    page.replace('method="post"', 'method="get"'),
    page.replace('license_en.html', 'other.html'),
    page.replace('value="Accepted"', 'value="Continue"'),
    page.replace('type=submit', 'type=submit formaction="/other"'),
    page.replace('type="button"', 'type="hidden" name="MODEL"'),
    '<!--' + page + '-->', '<script>' + page + '</script>',
  ]) {
    s.page = bad;
    assert.deepEqual(await s.api.get(args), fail('SOURCE'));
  }
  s.page = page;
  for (const bad of ['blocked', agreement.replace('Article 12', 'Article 10'),
    agreement.slice(0, -7), agreement + 'a'.repeat(512 * 1024)]) {
    s.agreement = bad;
    assert.deepEqual(await s.api.get(args), fail('LICENSE'));
  }
  s.agreement = agreement;
  const consent = accept((await s.api.get(args)).licenseId);
  s.agreement = agreement.replace('Example', 'Amendment');
  assert.deepEqual(await s.api.fetch(consent), fail('LICENSE'));
  s.agreement = agreement;
  assert.deepEqual(await s.api.fetch(consent), fail('LICENSE'));
  const next = accept((await s.api.get(args)).licenseId);
  s.page = page.replace('download_s.cgi', 'elsewhere.cgi');
  assert.deepEqual(await s.api.fetch(next), fail('SOURCE'));
  assert.equal(s.posts().length, 0);
});

test('after acceptance redirects are followed as GET only on the permitted HTTPS origin', async t => {
  const s = await setup(t);
  const respond = s.respond;
  let location;
  s.respond = url => url === stock.formUrl
    ? new Response('', { status: 302, headers: { location } }) : respond(url);
  for (location of ['https://example.org/file', stock.formUrl.replace('https:', 'http:'),
    stock.formUrl.replace('.com/', '.com.example/'), stock.formUrl.replace('://', '://u@'),
    'file:///tmp/data', 'blob:' + stock.formUrl]) {
    assert.deepEqual(await s.populate(), fail('SOURCE'));
    assert.equal(s.calls.at(-1).url, stock.formUrl);
  }
  location = '/stock.zip';
  assert.deepEqual(await s.populate(), success);
  assert.equal(s.calls.at(-1).url, new URL(location, stock.formUrl).href);
  assert.equal(s.calls.at(-1).method, 'GET');
  assert.equal(s.calls.at(-1).body, undefined);
});

test('errors from downloads are structured, temporary files removed and consent consumed', async t => {
  const s = await setup(t);
  const respond = s.respond;
  for (const bad of [() => { throw Error('offline'); }, () => new Response('', { status: 404 }),
    () => new Response(new ReadableStream({ start(controller) { controller.error(Error('lost')); } }))]) {
    s.respond = url => url === stock.formUrl ? bad() : respond(url);
    const consent = accept((await s.api.get(args)).licenseId);
    assert.deepEqual(await s.api.fetch(consent), fail('NETWORK'));
    assert.deepEqual(await s.api.fetch(consent), fail('LICENSE'));
    assert.deepEqual(await fs.readdir(s.cacheDir), []);
  }
  s.respond = respond;
  for (const bad of [Buffer.alloc(s.fixture.length), s.fixture.subarray(0, -1),
    Buffer.concat([s.fixture, Buffer.from([0])])]) {
    s.fixture = bad;
    assert.deepEqual(await s.populate(), fail('SOURCE'));
    assert.deepEqual(await fs.readdir(s.cacheDir), []);
  }
});

test('the archive must contain a single stock member with the pinned image hash', async t => {
  const duplicate = zip();
  duplicate.writeUInt16LE(2, duplicate.length - 12);
  for (const fixture of [duplicate, zip(data, '../escape'), zip(data, 'S5D__V29.bin'), zip(data.subarray(1))]) {
    const s = await setup(t, { fixture });
    assert.deepEqual(await s.populate(), fail('SOURCE'));
    assert.deepEqual(await fs.readdir(s.cacheDir), []);
  }
  const s = await setup(t, { pin: { fileSha256: '00'.repeat(32) } });
  assert.deepEqual(await s.populate(), fail('VERIFY'));
  assert.deepEqual(await fs.readdir(s.cacheDir), []);
});

test('offline cache persists across instances and saves identical bytes under both fixed names', async t => {
  const s = await setup(t);
  assert.deepEqual(await s.populate(), success);
  assert.deepEqual(await fs.readdir(s.cacheDir), [stock.fileName]);
  s.calls.length = 0;
  const again = s.newInstance();
  assert.deepEqual(await again.get(args), success);
  for (const [kind, name] of [['bin', stock.fileName], ['upd', stock.recoveryName]]) {
    await fs.writeFile(s.dest(name), 'old');
    const result = await again.save({ ...save(kind), target: '/ignored', name: 'ignored' });
    assert.deepEqual(result, { ok: true, verified: true, name, bytes: data.length, sha256: sha(data) });
    assert.deepEqual(await fs.readFile(s.dest(name)), data);
  }
  assert.deepEqual(await again.save(save('unknown')), fail('TARGET'));
  assert.equal(s.calls.length, 0);
  assert.deepEqual(s.dialogs, [stock.fileName, stock.recoveryName]);
});

test('a corrupt cache is detected, rejected and replaced after fresh consent', async t => {
  const s = await setup(t);
  assert.deepEqual(await s.populate(), success);
  for (const damaged of [Buffer.alloc(data.length), Buffer.from('truncated')]) {
    await fs.writeFile(s.cached, damaged);
    assert.deepEqual(await s.api.save(save('bin')), fail('CACHE'));
    assert.deepEqual(await s.populate(), success);
    assert.deepEqual(await fs.readFile(s.cached), data);
  }
  assert.equal(s.dialogs.length, 0);
});

test('cancel, wrong output name, and cache changes during the picker preserve the existing target', async t => {
  const s = await setup(t);
  const name = stock.fileName;
  const target = s.dest(name);
  assert.deepEqual(await s.populate(), success);
  await fs.writeFile(target, 'preserve');
  s.dest = () => null;
  assert.deepEqual(await s.api.save(save('bin')), { canceled: true });
  s.dest = () => path.join(s.outDir, 'wrong');
  assert.deepEqual(await s.api.save(save('bin')), fail('TARGET'));
  s.dest = async () => { await fs.writeFile(s.cached, Buffer.alloc(data.length)); return target; };
  assert.deepEqual(await s.api.save(save('bin')), fail('CACHE'));
  assert.equal(await fs.readFile(target, 'utf8'), 'preserve');
  assert.deepEqual(await fs.readdir(s.outDir), [name]);
});

test('rename failure preserves the target and readback detects damage after replacement', async t => {
  const s = await setup(t);
  assert.deepEqual(await s.populate(), success);
  const target = s.dest(stock.fileName);
  await fs.writeFile(target, 'old');
  const rename = fs.rename;
  const stub = t.mock.method(fs, 'rename', async () => { throw Error('busy'); });
  assert.deepEqual(await s.api.save(save('bin')), fail('TARGET'));
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  stub.mock.mockImplementation(async (src, dst) => {
    await rename(src, dst);
    await fs.writeFile(dst, Buffer.alloc(data.length));
  });
  assert.deepEqual(await s.api.save(save('bin')), fail('VERIFY'));
  assert.deepEqual(await fs.readdir(s.outDir), [stock.fileName]);
});

test('serializes license, download and save operations', async t => {
  const s = await setup(t);
  const current = s.api.get(args);
  for (const method of Object.values(s.api)) assert.deepEqual(await method(args), fail('BUSY'));
  const consent = accept((await current).licenseId);
  const download = s.api.fetch(consent);
  assert.deepEqual(await s.api.fetch(consent), fail('BUSY'));
  assert.deepEqual(await download, success);
  const exportJob = s.api.save(save('upd'));
  assert.deepEqual(await s.api.save(save('bin')), fail('BUSY'));
  assert.equal((await exportJob).verified, true);
  assert.equal(s.posts().length, 1);
});

test('existing official archive, local file only', { skip: !process.env.LUMIX_TEST_STOCK_ZIP }, async t => {
  const s = await setup(t, { real: true });
  const respond = s.respond;
  s.respond = url => url === stock.formUrl ?
    new Response(Readable.toWeb(createReadStream(process.env.LUMIX_TEST_STOCK_ZIP))) : respond(url);
  assert.deepEqual(await s.populate(), success);
  for (const [kind, name] of [['bin', stock.fileName], ['upd', stock.recoveryName]]) {
    assert.deepEqual(await s.api.save(save(kind)), {
      ok: true, verified: true, name, bytes: stock.fileBytes, sha256: stock.fileSha256,
    });
    const hash = createHash('sha256');
    for await (const part of createReadStream(s.dest(name))) hash.update(part);
    assert.equal(hash.digest('hex'), stock.fileSha256);
  }
});
