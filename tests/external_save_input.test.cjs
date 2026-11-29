const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runZip } = require('../electron/save_editor.cjs');
const { prepareDecryptedSave, inspectExternalWorkspace } = require('../electron/external_save.cjs');
const { makeSfo } = require('./fixtures/sfo.cjs');

const repo = path.resolve(__dirname, '..');
const zip = (...args) => runZip(process.platform === 'win32' ? 'python' : 'python3', repo, repo, ...args);
const account = '0102030405060708';

async function fixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-external-input-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const scratch = path.join(base, 'temp');
  await fs.mkdir(scratch);
  return { base, scratch, zip };
}

async function save(root, title = 'PPSA38500', owner = account) {
  await fs.mkdir(path.join(root, 'sce_sys'), { recursive: true });
  await fs.writeFile(path.join(root, 'sce_sys', 'param.sfo'), makeSfo(owner, title));
  await fs.writeFile(path.join(root, 'sce_sys', 'keystone'), 'key');
  await fs.writeFile(path.join(root, 'game.dat'), 'original');
  await fs.writeFile(path.join(root, 'chives.json'), JSON.stringify({
    schema_version: 1, platform: 'PS5', original_image_size_bytes: 131072,
    pfs: { version: 2, block_size_bytes: 65536, block_count: 2 },
  }));
}

test('folder import unwraps a single slot and edits a private copy', async t => {
  const ctx = await fixture(t);
  const wrapper = path.join(ctx.base, 'Wrong Name'), slot = path.join(wrapper, 'sdimg_save');
  await save(slot);
  const nested = path.join(slot, 'payload', 'sce_sys');
  await fs.mkdir(nested, { recursive: true });
  await fs.writeFile(path.join(nested, 'param.sfo'), 'game file');
  const result = await prepareDecryptedSave(wrapper, ctx);
  assert.equal(result.saves[0].accountId, account);
  assert.equal(result.saves[0].titleId, 'PPSA38500');
  assert.equal(result.saves[0].encryptedName, 'sdimg_save');
  await fs.writeFile(path.join(result.workspace, 'game.dat'), 'edited');
  assert.equal(await fs.readFile(path.join(slot, 'game.dat'), 'utf8'), 'original');
  assert.equal((await inspectExternalWorkspace(result.workspace)).saves[0].encryptedName, 'sdimg_save');
});

test('ZIP import preserves each slot and its SFO owner and title', async t => {
  const ctx = await fixture(t);
  const root = path.join(ctx.base, 'bundle');
  await save(path.join(root, 'sdimg_A'));
  await save(path.join(root, 'sdimg_B'), 'PPSA11111', '8877665544332211');
  const archive = path.join(ctx.base, 'outer.zip');
  await zip('pack', root, archive);
  const result = await prepareDecryptedSave(archive, ctx);
  assert.deepEqual(result.saves.map(item => [item.encryptedName, item.titleId, item.accountId]), [
    ['sdimg_A', 'PPSA38500', account], ['sdimg_B', 'PPSA11111', '8877665544332211'],
  ]);
  for (const required of ['sce_sys/param.sfo', 'sce_sys/keystone', 'chives.json']) {
    const item = path.join(result.saves[1].root, required);
    const bytes = await fs.readFile(item);
    await fs.unlink(item);
    await assert.rejects(inspectExternalWorkspace(result.workspace), error => error.message.includes(required));
    await fs.writeFile(item, bytes);
  }
});

test('Encrypt Your Save rejects a regular file other than a decrypted ZIP', async t => {
  const ctx = await fixture(t);
  const item = path.join(ctx.base, 'memory.dat');
  await fs.writeFile(item, 'game data');
  await assert.rejects(prepareDecryptedSave(item, ctx), /decrypted save folder or ZIP/);
  assert.deepEqual(await fs.readdir(ctx.scratch), []);
});

test('external imports reject linked files and never copies its temp folder into itself', async t => {
  const ctx = await fixture(t);
  const folder = path.join(ctx.base, 'save');
  await save(folder);
  await fs.link(path.join(folder, 'game.dat'), path.join(folder, 'alias.dat'));
  await assert.rejects(prepareDecryptedSave(folder, ctx), /links/);
  await assert.rejects(prepareDecryptedSave(ctx.base, ctx), /contains the temporary workspace/);
});


test('single-save imports reject incomplete or unsupported chives metadata', async t => {
  const ctx = await fixture(t);
  const folder = path.join(ctx.base, 'sdimg_save');
  await save(folder);
  const filename = path.join(folder, 'chives.json');
  const original = await fs.readFile(filename, 'utf8');
  const valid = JSON.parse(original);
  const variants = [{}, { ...valid, schema_version: 2 }, { ...valid, platform: 'PS4' },
    { ...valid, original_image_size_bytes: 0 }, { ...valid, pfs: { ...valid.pfs, block_count: 1 } }];
  for (const metadata of variants) {
    const bytes = JSON.stringify(metadata);
    await fs.writeFile(filename, bytes);
    await assert.rejects(inspectExternalWorkspace(folder), /chives\.json/);
    assert.equal(await fs.readFile(filename, 'utf8'), bytes);
  }
  await fs.writeFile(filename, original);
  assert.equal((await inspectExternalWorkspace(folder)).saves[0].titleId, 'PPSA38500');
});
