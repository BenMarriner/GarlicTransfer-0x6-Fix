const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LocalPcStore } = require('../electron/local_pc.cjs');

const owner = '00000000000000af';
const other = '00000000000000ba';

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-import-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const saves = path.join(root, 'Saves');
  await fs.mkdir(saves);
  const store = new LocalPcStore({ stateFile: path.join(root, 'state.json'), backupRoot: path.join(root, 'backups'), stagingRoot: path.join(root, 'stage') });
  const source = path.join(root, 'result');
  await fs.writeFile(source, 'encrypted');
  const file = { source, titleId: 'PPSA12345', accountId: owner, filename: 'sdimg_Slot1' };
  return { root, store, saves, file };
}

test('a fresh Local PC root imports encrypted results by effective account and title', async t => {
  const { root, saves, file, store } = await fixture(t);
  await store.setRoot(root);
  const files = [file, { ...file, accountId: other, titleId: 'PPSA55555' }];
  const expected = files.map(item => path.join(saves, item.accountId, item.titleId, item.filename));
  assert.deepEqual(await store.importEncrypted(root, files), expected);
  assert.deepEqual(await Promise.all(expected.map(p => fs.readFile(p, 'utf8'))), ['encrypted', 'encrypted']);
  assert.deepEqual((await store.inventory()).users.map(u => u.id), [owner, other]);
  assert.equal(await fs.readFile(file.source, 'utf8'), 'encrypted');
});

test('a flat library retains its existing title layout and case', async t => {
  const { saves, file, store } = await fixture(t);
  const folder = path.join(saves, file.titleId.toLowerCase());
  await fs.mkdir(folder);
  await store.setRoot(saves);
  assert.deepEqual(await store.importEncrypted(saves, [file]), [path.join(folder, file.filename)]);
  await assert.rejects(store.importEncrypted(saves, [{ ...file, filename: file.filename.toUpperCase() }]), /already exists/);
  assert.deepEqual(await fs.readdir(folder), [file.filename]);
});

test('single title and account roots reject incompatible destinations', async t => {
  const { saves, file, store } = await fixture(t);
  const account = path.join(saves, owner), title = path.join(account, file.titleId);
  await fs.mkdir(title, { recursive: true });
  for (const selected of [account, title]) {
    await store.setRoot(selected);
    await assert.rejects(store.importEncrypted(selected, [{ ...file, accountId: other }]), /target account/);
  }
  await assert.rejects(store.importEncrypted(title, [{ ...file, titleId: 'PPSA55555' }]), /target game/);
  assert.deepEqual(await store.importEncrypted(title, [file]), [path.join(title, file.filename)]);
});

test('a conflicting output undoes its batch and retains files from a competing writer', async t => {
  const { saves, file, store } = await fixture(t);
  const slot2 = { ...file, filename: 'sdimg_Slot2' };
  await store.setRoot(saves);
  const original = fs.link;
  t.mock.method(fs, 'link', async (from, to) => {
    if (path.basename(to) === slot2.filename) {
      await fs.writeFile(to, 'other writer', { flag: 'wx' });
      throw Object.assign(new Error('already exists'), { code: 'EEXIST' });
    }
    return original(from, to);
  });
  await assert.rejects(store.importEncrypted(saves, [file, slot2]), /already exists/);
  const folder = path.join(saves, owner, file.titleId);
  assert.deepEqual(await fs.readdir(folder), [slot2.filename]);
  assert.equal(await fs.readFile(path.join(folder, slot2.filename), 'utf8'), 'other writer');
  assert.deepEqual(await fs.readdir(saves), [owner]);
});

test('unsupported hard links can import by exclusive copy', async t => {
  const { saves, file, store } = await fixture(t);
  await store.setRoot(saves);
  t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }); });
  const [destination] = await store.importEncrypted(saves, [file]);
  assert.equal(await fs.readFile(destination, 'utf8'), 'encrypted');
});

test('a stale root, cancelled operation or case-conflicting batch never publishes files', async t => {
  const { root, saves, file, store } = await fixture(t);
  await store.setRoot(saves);
  await assert.rejects(store.importEncrypted(root, [file]), /folder changed/);
  await assert.rejects(store.importEncrypted(saves, [file], AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(store.importEncrypted(saves, [file, { ...file, filename: file.filename.toLowerCase() }]), /already exists/);
  assert.deepEqual(await fs.readdir(saves), []);
});

test('a cancelled commit preserves a file replaced by another writer', async t => {
  const { saves, file, store } = await fixture(t);
  await store.setRoot(saves);
  const controller = new AbortController();
  const original = fs.link;
  t.mock.method(fs, 'link', async (from, to) => {
    await original(from, to);
    await fs.unlink(to);
    await fs.writeFile(to, 'external replacement', { flag: 'wx' });
    controller.abort();
  });
  await assert.rejects(store.importEncrypted(saves, [file], controller.signal), { name: 'AbortError' });
  const folder = path.join(saves, owner, file.titleId);
  assert.deepEqual(await fs.readdir(folder), [file.filename]);
  assert.equal(await fs.readFile(path.join(folder, file.filename), 'utf8'), 'external replacement');
});

test('preflight rejects existing saves and their companion names without creating output folders', async t => {
  const { saves, file, store } = await fixture(t);
  const folder = path.join(saves, owner, file.titleId);
  await fs.mkdir(folder, { recursive: true });
  await store.setRoot(saves);
  for (const [existing, incoming] of [
    ['SDIMG_SLOT1', 'sdimg_Slot1'],
    ['SDIMG_SLOT1.BIN', 'sdimg_Slot1'],
    ['sdimg_Slot1', 'SDIMG_SLOT1.BIN'],
  ]) {
    const destination = path.join(folder, existing);
    await fs.writeFile(destination, 'existing save');
    await assert.rejects(store.checkImportFolder(saves, [{ ...file, filename: incoming }]), /already exists/);
    assert.equal(await fs.readFile(destination, 'utf8'), 'existing save');
    assert.deepEqual(await fs.readdir(folder), [existing]);
    await fs.unlink(destination);
  }
  assert.deepEqual(await fs.readdir(saves), [owner]);
});

test('preflight blocks companion-name conflicts inside a batch in either order', async t => {
  const { saves, file, store } = await fixture(t);
  await store.setRoot(saves);
  for (const names of [['sdimg_Slot1', 'SDIMG_SLOT1.BIN'], ['SDIMG_SLOT1.BIN', 'sdimg_Slot1']]) {
    const files = names.map(filename => ({ ...file, filename }));
    await assert.rejects(store.checkImportFolder(saves, files), /already exists/);
    await assert.rejects(store.importEncrypted(saves, files), /already exists/);
    assert.deepEqual(await fs.readdir(saves), []);
  }
});

test('publication rechecks companion conflicts that appear after successful preflight', async t => {
  const { saves, file, store } = await fixture(t);
  await store.setRoot(saves);
  assert.equal(await store.checkImportFolder(saves, [file]), null);
  const folder = path.join(saves, owner, file.titleId);
  await fs.mkdir(folder, { recursive: true });
  const companion = path.join(folder, file.filename + '.bin');
  await fs.writeFile(companion, 'competing save');
  await assert.rejects(store.importEncrypted(saves, [file]), /already exists/);
  assert.deepEqual(await fs.readdir(folder), [path.basename(companion)]);
  assert.equal(await fs.readFile(companion, 'utf8'), 'competing save');
});

test('a batch scans each existing destination once per preflight and publication', async t => {
  const { saves, file, store } = await fixture(t);
  const folder = path.join(saves, owner, file.titleId);
  await fs.mkdir(folder, { recursive: true });
  await store.setRoot(saves);
  let destinationReads = 0;
  const readDirectory = fs.readdir;
  t.mock.method(fs, 'readdir', async (selected, ...options) => {
    if (selected === folder) destinationReads++;
    return readDirectory(selected, ...options);
  });
  const files = Array.from({ length: 25 }, (_, index) => ({ ...file, filename: `sdimg_Slot${index}` }));
  assert.equal(await store.checkImportFolder(saves, files), null);
  assert.equal(destinationReads, 1);
  destinationReads = 0;
  assert.equal((await store.importEncrypted(saves, files)).length, files.length);
  assert.equal(destinationReads, 1);
});
