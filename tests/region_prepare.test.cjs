const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { validateReplacementKeystone, readRegionKeystone, prepareRegionWorkspace } = require('../electron/region_prepare.cjs');
const { scanWorkspace } = require('../electron/workspace_saves.cjs');

const account = '0102030405060708';
const key = Buffer.alloc(1024, 0xa5);

// Function = Build SFO
function makeSfo(title, extra = []) {
  const fields = [['TITLE_ID', Buffer.from(title + '\0'), 0x0204],
    ['ACCOUNT_ID', Buffer.from(account, 'hex'), 0x0004], ...extra];
  const keys = Buffer.from(fields.map(([name]) => name + '\0').join(''));
  const keyOffset = 20 + fields.length * 16;
  const dataOffset = (keyOffset + keys.length + 3) & ~3;
  const capacities = fields.map(([, value]) => (value.length + 3) & ~3);
  const bytes = Buffer.alloc(dataOffset + capacities.reduce((total, size) => total + size, 0));
  bytes.write('\0PSF', 0, 'binary');
  bytes.writeUInt32LE(0x101, 4);
  bytes.writeUInt32LE(keyOffset, 8);
  bytes.writeUInt32LE(dataOffset, 12);
  bytes.writeUInt32LE(fields.length, 16);
  keys.copy(bytes, keyOffset);
  let keyStart = 0, valueStart = 0;
  for (const [index, [name, value, format]] of fields.entries()) {
    const entry = 20 + index * 16;
    bytes.writeUInt16LE(keyStart, entry);
    bytes.writeUInt16LE(format, entry + 2);
    bytes.writeUInt32LE(value.length, entry + 4);
    bytes.writeUInt32LE(capacities[index], entry + 8);
    bytes.writeUInt32LE(valueStart, entry + 12);
    value.copy(bytes, dataOffset + valueStart);
    keyStart += name.length + 1;
    valueStart += capacities[index];
  }
  return bytes;
}

// Function = Build Save
async function makeSave(root, title = 'PPSA12345', extra = []) {
  await fs.mkdir(path.join(root, 'sce_sys'), { recursive: true });
  const sfo = makeSfo(title, extra);
  const metadata = { schema_version: 1, platform: 'PS5', title_id: title,
    encrypted_name: 'sdimg_' + path.basename(root), original_image_size_bytes: 524288,
    pfs: { version: 2, block_size_bytes: 65536, block_count: 8 },
    ownership: [{ path: 'game.dat', uid: 1, gid: 2, mode: 0o600 }] };
  await fs.writeFile(path.join(root, 'sce_sys/param.sfo'), sfo);
  await fs.writeFile(path.join(root, 'sce_sys/keystone'), key);
  await fs.writeFile(path.join(root, 'game.dat'), 'untouched game data');
  await fs.writeFile(path.join(root, 'chives.json'), JSON.stringify(metadata));
  for (const name of ['PS5IMAGE', 'PS5KEY', 'PS5PARAM', 'PS5PARAM_SIZE']) await fs.writeFile(path.join(root, name), 'original ' + name);
  return { sfo, metadata };
}

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-region-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, source: path.join(root, 'source'), destination: path.join(root, 'prepared') };
}

test('keystone selection accepts 96 and 1024 canonical bytes and closes the selected file', async t => {
  const { root } = await fixture(t);
  const selected = path.join(root, 'keystone');
  for (const size of [96, 1024]) {
    const bytes = Buffer.alloc(size, 0xa5);
    await fs.writeFile(selected, bytes);
    assert.deepEqual(await readRegionKeystone(selected), { name: 'keystone', data: bytes.toString('base64') });
    assert.deepEqual(validateReplacementKeystone(bytes.toString('base64')), bytes);
  }
  assert.equal(validateReplacementKeystone(undefined), null);
  assert.equal(validateReplacementKeystone(''), null);
  for (const input of [null, '!', key.toString('base64') + '\n', Buffer.alloc(95).toString('base64'), Buffer.alloc(97).toString('base64'), Buffer.alloc(1023).toString('base64'), Buffer.alloc(1025).toString('base64')]) {
    assert.throws(() => validateReplacementKeystone(input), /exactly 96 or 1024 bytes/);
  }
  await fs.writeFile(selected, Buffer.alloc(97));
  await assert.rejects(readRegionKeystone(selected), /exactly 96 or 1024 bytes/);
  await fs.writeFile(selected, key);
  await fs.link(selected, path.join(root, 'alias'));
  await assert.rejects(readRegionKeystone(selected), /regular PS5 keystone/);
});

test('PPSA preparation patches all valid SFO values and nested SFOs in a private copy', async t => {
  const { source, destination } = await fixture(t);
  const extra = [['CONTENT_ID', Buffer.from('EP0000-PPSA12345_00-PPSA12345_00\0'), 0x0204],
    ['PATH', Buffer.from('PPSA12345-save\0'), 0x0204],
    ['BOUNDARY', Buffer.from('XPPSA12345 PPSA123456\0'), 0x0204]];
  const { sfo, metadata } = await makeSave(source, 'PPSA12345', extra);
  const nested = path.join(source, 'payload/sce_sys');
  await fs.mkdir(nested, { recursive: true });
  const nestedSfo = makeSfo('PPSA77777');
  await fs.writeFile(path.join(nested, 'param.sfo'), nestedSfo);
  const selected = await prepareRegionWorkspace(source, destination, { targetTitleId: 'PPSA54321' });
  assert.equal(selected, destination);
  const expected = Buffer.from(sfo);
  const headerTitle = sfo.indexOf(Buffer.from('PPSA12345'));
  const contents = sfo.indexOf(Buffer.from('EP0000-'));
  for (const offset of [headerTitle, contents + 7, contents + 20, sfo.indexOf(Buffer.from('PPSA12345-save'))]) {
    expected.write('PPSA54321', offset, 9, 'ascii');
  }
  assert.deepEqual(await fs.readFile(path.join(destination, 'sce_sys/param.sfo')), expected);
  const patchedNested = Buffer.from(nestedSfo);
  patchedNested.write('PPSA54321', nestedSfo.indexOf(Buffer.from('PPSA77777')), 9, 'ascii');
  assert.deepEqual(await fs.readFile(path.join(destination, 'payload/sce_sys/param.sfo')), patchedNested);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(destination, 'chives.json'), 'utf8')), { ...metadata, title_id: 'PPSA54321' });
  assert.deepEqual(await fs.readFile(path.join(destination, 'sce_sys/keystone')), key);
  assert.deepEqual(await fs.readFile(path.join(source, 'sce_sys/param.sfo')), sfo);
  assert.deepEqual(await fs.readFile(path.join(nested, 'param.sfo')), nestedSfo);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(source, 'chives.json'), 'utf8')), metadata);
  assert.equal(await fs.readFile(path.join(destination, 'game.dat'), 'utf8'), 'untouched game data');
  await assert.rejects(fs.access(path.join(destination, 'PS5IMAGE')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(source, 'PS5IMAGE'), 'utf8'), 'original PS5IMAGE');
});

test('one replacement keystone is staged for every batch save while its source is preserved', async t => {
  const { source, destination } = await fixture(t);
  await makeSave(path.join(source, 'first'), 'PPSA10001');
  await makeSave(path.join(source, 'second'), 'PPSA10002');
  const replacement = Buffer.alloc(1024, 0x5c);
  await prepareRegionWorkspace(source, destination, { targetTitleId: 'PPSA90000', replacementKeystone: replacement.toString('base64') });
  for (const name of ['first', 'second']) {
    assert.deepEqual(await fs.readFile(path.join(destination, name, 'sce_sys/keystone')), replacement);
    assert.deepEqual(await fs.readFile(path.join(source, name, 'sce_sys/keystone')), key);
    assert.equal(JSON.parse(await fs.readFile(path.join(destination, name, 'chives.json'), 'utf8')).title_id, 'PPSA90000');
    await assert.rejects(fs.access(path.join(destination, name, 'PS5PARAM')), { code: 'ENOENT' });
  }
});

test('keystone-only preparation preserves the SFO and metadata bytes', async t => {
  const { source, destination } = await fixture(t);
  const { sfo } = await makeSave(source);
  const metadata = await fs.readFile(path.join(source, 'chives.json'));
  await prepareRegionWorkspace(source, destination, { replacementKeystone: Buffer.alloc(96, 3).toString('base64') });
  assert.deepEqual(await fs.readFile(path.join(destination, 'sce_sys/param.sfo')), sfo);
  assert.deepEqual(await fs.readFile(path.join(destination, 'sce_sys/keystone')), Buffer.alloc(96, 3));
  assert.deepEqual(await fs.readFile(path.join(destination, 'chives.json')), metadata);
  assert.deepEqual(await fs.readFile(path.join(source, 'sce_sys/keystone')), key);
});

test('mixed PPSA references fail without publishing a partial copy or changing the source', async t => {
  const { source, destination } = await fixture(t);
  const { sfo } = await makeSave(source, 'PPSA12345', [['CONTENT_ID', Buffer.from('EP0000-PPSA99999_00\0'), 0x0204]]);
  await assert.rejects(prepareRegionWorkspace(source, destination, { targetTitleId: 'PPSA54321' }), /Cannot validate/);
  await assert.rejects(fs.access(destination), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(path.join(source, 'sce_sys/param.sfo')), sfo);
});

test('preparation refuses overlap, existing destinations and cancellation', async t => {
  const { source, destination } = await fixture(t);
  await makeSave(source);
  await assert.rejects(prepareRegionWorkspace(source, path.join(source, 'prepared'), { targetTitleId: 'PPSA54321' }), /outside/);
  await fs.mkdir(destination);
  await fs.writeFile(path.join(destination, 'keep'), 'already here');
  await assert.rejects(prepareRegionWorkspace(source, destination), { code: 'EEXIST' });
  assert.equal(await fs.readFile(path.join(destination, 'keep'), 'utf8'), 'already here');
  await assert.rejects(prepareRegionWorkspace(source, path.join(path.dirname(source), 'cancelled'), { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

for (const batch of [false, true]) {
  test(`${batch ? 'batch' : 'single'} preparation skips original images and scans each prepared directory once`, async t => {
    const { source, destination } = await fixture(t);
    const roots = batch ? [path.join(source, 'first'), path.join(source, 'second')] : [source];
    for (const [index, root] of roots.entries()) {
      await makeSave(root, index ? 'PPSA10002' : 'PPSA10001');
      await fs.mkdir(path.join(root, 'payload'));
      await fs.writeFile(path.join(root, 'payload', 'memory.dat'), 'game payload');
    }
    const sourceScan = await scanWorkspace(source);
    const copied = [], reads = new Map();
    const copy = fs.cp, readdir = fs.readdir;
    t.mock.method(fs, 'cp', (from, to, options) => copy(from, to, {
      ...options,
      async filter(filename, target) {
        const accepted = await options.filter(filename, target);
        if (accepted && (await fs.lstat(filename)).isFile()) copied.push(filename);
        return accepted;
      },
    }));
    t.mock.method(fs, 'readdir', async (folder, ...args) => {
      reads.set(folder, (reads.get(folder) || 0) + 1);
      return readdir(folder, ...args);
    });
    await prepareRegionWorkspace(source, destination, { targetTitleId: 'PPSA90000', sourceScan });
    assert.equal(reads.get(source), 1, 'The supplied source scan should be reused before the copy');
    assert.equal(reads.get(destination), 1);
    for (const root of roots) {
      const prepared = path.join(destination, path.relative(source, root));
      assert.equal(reads.get(path.join(prepared, 'sce_sys')), 1);
      assert.equal(reads.get(path.join(prepared, 'payload')), 1);
      for (const name of ['PS5IMAGE', 'PS5KEY', 'PS5PARAM', 'PS5PARAM_SIZE']) {
        assert.equal(copied.includes(path.join(root, name)), false, `${name} should never be copied`);
        assert.equal(await fs.readFile(path.join(root, name), 'utf8'), 'original ' + name);
        await assert.rejects(fs.access(path.join(prepared, name)), { code: 'ENOENT' });
      }
      assert.equal(await fs.readFile(path.join(prepared, 'payload', 'memory.dat'), 'utf8'), 'game payload');
    }
  });
}

test('region preparation rejects a scan from another workspace and validates the copied metadata again', async t => {
  const { root, source, destination } = await fixture(t);
  await makeSave(source);
  const other = path.join(root, 'other');
  await makeSave(other);
  await assert.rejects(prepareRegionWorkspace(source, destination, { sourceScan: await scanWorkspace(other) }), /scan belongs to another folder/);
  await assert.rejects(fs.access(destination), { code: 'ENOENT' });
  const sourceScan = await scanWorkspace(source), copy = fs.cp;
  t.mock.method(fs, 'cp', async (from, to, options) => {
    await copy(from, to, options);
    if (path.basename(to) === 'chives.json') await fs.writeFile(to, '{}');
  });
  await assert.rejects(prepareRegionWorkspace(source, destination, { sourceScan }), /chives\.json/);
  await assert.rejects(fs.access(destination), { code: 'ENOENT' });
  assert.equal(JSON.parse(await fs.readFile(path.join(source, 'chives.json'), 'utf8')).schema_version, 1);
});

test('region preparation reuses a scan through a parent alias', async t => {
  const { root, source, destination } = await fixture(t);
  await makeSave(source);
  const alias = path.join(root, 'alias');
  await fs.symlink(root, alias, 'junction');
  const workspace = path.join(alias, 'source');
  await prepareRegionWorkspace(workspace, destination, { targetTitleId: 'PPSA90000', sourceScan: await scanWorkspace(workspace) });
  assert.equal(JSON.parse(await fs.readFile(path.join(destination, 'chives.json'), 'utf8')).title_id, 'PPSA90000');
  await assert.rejects(fs.access(path.join(destination, 'PS5IMAGE')), { code: 'ENOENT' });
});

test('nested original-container filenames remain rejected without removing source files', async t => {
  const { source, destination } = await fixture(t);
  await makeSave(source);
  const nested = path.join(source, 'payload');
  await fs.mkdir(nested);
  const filename = path.join(nested, 'PS5IMAGE');
  await fs.writeFile(filename, 'nested payload');
  await assert.rejects(prepareRegionWorkspace(source, destination, { targetTitleId: 'PPSA90000' }), /separate metadata/);
  await assert.rejects(fs.access(destination), { code: 'ENOENT' });
  assert.equal(await fs.readFile(filename, 'utf8'), 'nested payload');
});
