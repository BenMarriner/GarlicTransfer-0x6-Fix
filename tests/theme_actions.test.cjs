const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { create } = require('../electron/ui_actions.js');

const root = path.resolve(__dirname, '..');
const account = '0102030405060708';
const wait = () => new Promise(resolve => setTimeout(resolve, 10));

async function until(check, message) {
  const timeout = Date.now() + 5000;
  while (!check()) {
    assert.ok(Date.now() < timeout, message);
    await wait();
  }
}

// Function Test Theme Actions
async function app(t) {
  const errors = [], calls = { picked: 0, prepared: [], decrypted: [], encrypted: [], released: [], profiles: 0 };
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error.message));
  const info = {
    root: '/private/workspace', titleId: 'PPSA12345', gameName: 'Fixture game', accountId: account,
    files: [{ path: 'memory.dat', size: 4, protected: false }],
  };
  const result = { temporaryId: 'theme-workspace', workspace: info.root, archivePath: '/private/decrypted.zip', info };
  let loadProfiles = async () => ({ profiles: [] });
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'electron/index.html'), 'utf8'), {
    url: `file://${path.join(root, 'electron/index.html')}`, runScripts: 'dangerously', resources: 'usable', virtualConsole: console,
    beforeParse(window) {
      window.TextEncoder = TextEncoder;
      window.TextDecoder = TextDecoder;
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      window.saveTransfer.getSkins = async () => ({ skins: [], warnings: [] });
      window.saveTransfer.localProfiles = async () => { calls.profiles++; return loadProfiles(); };
      window.saveTransfer.localPcState = async () => ({ root: '/pc/Saves', active: true, warnings: [] });
      window.saveTransfer.localPcInventory = async () => ({ root: '/pc/Saves', users: [], entries: [], warnings: [] });
      window.saveTransfer.setLocalPcActive = async () => {};
      window.saveEditor.chooseInput = async () => { calls.picked++; return ['/encrypted/save.zip']; };
      window.saveEditor.chooseSaveZip = async () => { calls.picked++; return '/decrypted/save.zip'; };
      window.saveEditor.prepareExternalEncrypt = async input => { calls.prepared.push(input); return result; };
      window.saveEditor.run = async options => { calls.decrypted.push(options); return result; };
      window.saveEditor.encryptExternal = async options => {
        calls.encrypted.push(options);
        return { saveCount: 1, paths: ['/pc/Saves/PPSA12345/sdimg_save'] };
      };
      window.saveEditor.releaseTemporary = async id => { calls.released.push(id); return true; };
    },
  });
  t.after(() => dom.window.close());
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  await until(() => dom.window.GarlicUiActions?.has('encrypt-save'), 'Theme save actions did not initialize');
  await wait();
  return { window: dom.window, document: dom.window.document, errors, calls, info,
    setProfiles: callback => { loadProfiles = callback; } };
}

test('UI actions call their current handler directly and report rejected actions once', async () => {
  const errors = [], calls = [];
  const actions = create({ onError: error => errors.push(error.message) });
  actions.register('open-library', value => calls.push(value));
  assert.equal(actions.has('open-library'), true);
  await actions.run('open-library', { refresh: false });
  assert.deepEqual(calls, [{ refresh: false }]);
  actions.register('open-library', () => 'replacement');
  assert.equal(await actions.run('open-library'), 'replacement');
  assert.equal(await actions.run('unknown'), null);
  actions.register('fail', async () => { throw new Error('failed action'); });
  assert.equal(await actions.run('fail'), null);
  assert.deepEqual(errors, ['Unknown UI action: unknown', 'failed action']);
});

test('theme navigation updates the current page while preserving the console controls', async t => {
  const f = await app(t);
  const discovery = f.document.getElementById('consoleDiscoveryCard');
  const discoverButton = f.document.getElementById('discoverBtn');
  assert.equal(discoverButton.closest('#consoleDiscoveryCard'), discovery);
  assert.equal(f.document.body.dataset.uiPage, 'console');
  for (const page of ['crypto', 'download', 'upload', 'settings', 'console']) {
    await f.window.GarlicUiActions.run(`open-${page}`);
    assert.equal(f.document.body.dataset.uiPage, page);
    assert.equal(f.document.getElementById(`${page}Page`).hidden, false);
    assert.equal(f.document.querySelectorAll('.page:not([hidden])').length, 1);
  }
  assert.equal(f.document.getElementById('discoverBtn'), discoverButton);
  assert.deepEqual(f.errors, []);
});

test('theme Encrypt opens a decrypted save without a Library navigation refresh swallowing its click', async t => {
  const f = await app(t);
  f.setProfiles(() => new Promise(() => {}));
  assert.equal(f.document.getElementById('themeCryptoNav').hidden, true, 'Legacy skins must not expose the optional page');
  assert.equal(f.document.getElementById('cryptoPage').hidden, true);
  await f.window.GarlicUiActions.run('encrypt-save');
  assert.equal(f.calls.profiles, 0);
  assert.equal(f.calls.picked, 1);
  assert.deepEqual(f.calls.prepared, ['/decrypted/save.zip']);
  assert.equal(f.document.getElementById('libraryPage').hidden, false);
  assert.equal(f.document.getElementById('workspaceGameId').textContent, f.info.titleId);
  assert.deepEqual(f.calls.decrypted, []);
  assert.deepEqual(f.errors, []);
});

test('theme drop commands use the normal decrypt and external encrypt paths', async t => {
  const f = await app(t);
  await f.window.GarlicUiActions.run('decrypt-save', { path: '/dragged/encrypted.zip' });
  assert.equal(f.calls.picked, 0);
  assert.equal(f.calls.decrypted.length, 1);
  assert.deepEqual(Array.from(f.calls.decrypted[0].inputs), ['/dragged/encrypted.zip']);
  await f.window.GarlicUiActions.run('encrypt-save', { path: '/dragged/decrypted' });
  assert.deepEqual(f.calls.prepared, ['/dragged/decrypted']);
  assert.equal(f.calls.picked, 0);
  await f.window.GarlicUiActions.run('encrypt-current-save');
  assert.equal(f.calls.encrypted.length, 1);
  assert.equal(f.calls.encrypted[0].temporaryId, 'theme-workspace');
  assert.deepEqual(f.errors, []);
});

test('a busy Library refresh does not queue theme save actions', async t => {
  const f = await app(t);
  let resolveProfiles;
  f.setProfiles(() => new Promise(resolve => { resolveProfiles = resolve; }));
  const loading = f.window.GarlicUiActions.run('open-library');
  await until(() => Boolean(resolveProfiles), 'Library refresh did not start');
  assert.equal(await f.window.GarlicUiActions.run('encrypt-save'), null);
  assert.equal(f.calls.picked, 0);
  resolveProfiles({ profiles: [] });
  await loading;
  await wait();
  assert.equal(f.calls.picked, 0);
  await f.window.GarlicUiActions.run('encrypt-save');
  assert.equal(f.calls.picked, 1);
  assert.deepEqual(f.errors, []);
});

test('leaving a full layout theme restores the Library with the same decrypted workspace', async t => {
  const f = await app(t);
  await f.window.GarlicUiActions.run('encrypt-save');
  const profileReads = f.calls.profiles;
  const navigation = f.document.getElementById('themeCryptoNav');
  navigation.hidden = false;
  navigation.click();
  assert.equal(f.document.getElementById('cryptoPage').hidden, false);
  f.document.dispatchEvent(new f.window.CustomEvent('theme-layout-changed', { detail: { active: false } }));
  await wait();
  assert.equal(f.document.getElementById('libraryPage').hidden, false);
  assert.equal(f.document.getElementById('workspaceGameId').textContent, f.info.titleId);
  assert.equal(f.calls.profiles, profileReads);
  assert.deepEqual(f.calls.released, []);
  assert.deepEqual(f.errors, []);
});
