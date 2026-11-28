const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { pairingPrefixPath } = require('../electron/pairing_store.cjs');

const filename = path.join(__dirname, '../electron/main.cjs');
const actualRequire = createRequire(filename);
const identity = { hostId: 'AABBCCDDEEFF', systemVersion: '14220000' };
const tick = () => new Promise(resolve => setImmediate(resolve));

function putPairing(root) {
  const file = pairingPrefixPath(root, identity);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(32, 7));
  return file;
}

function fixture(t, initialSettings = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-persistence-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let settings = { uiLanguage: 'en', ...initialSettings };
  function launch() {
    const app = new EventEmitter(), routes = new Map(), children = [];
    app.getPath = () => root;
    app.getPreferredSystemLanguages = () => ['en-US'];
    app.whenReady = () => ({ then() {} });
    class Store {}
    const context = vm.createContext({ __dirname: path.dirname(filename), process, console, Buffer, setTimeout, clearTimeout,
      require(name) {
        if (name === 'electron') return { app, ipcMain: { handle: (name, handler) => routes.set(name, handler) }, dialog: {}, shell: {} };
        if (name === 'node:child_process') return { spawn(command, args, options) {
          const child = new EventEmitter();
          Object.assign(child, { command, args, options, input: '', exitCode: null, stdout: new EventEmitter(), stderr: new EventEmitter() });
          child.stdin = { writable: true, write: value => { child.input += value; }, end: value => { child.input += value || ''; } };
          child.kill = () => { child.exitCode = 0; };
          children.push(child);
          return child;
        } };
        if (name === './config.cjs') return { loadSettings: () => ({ ...settings }), saveSettings: value => { settings = { ...value }; } };
        if (name === './local_pc.cjs') return { LocalPcStore: Store };
        if (name === './account_store.cjs') return { AccountStore: Store };
        if (name === './local_helper.cjs') return { LocalHelper: class { async ensureTransfer() {} stop() {} } };
        if (name === './paths.cjs') return { resourceRoot: root, localWorkerElf: '', workDir: root, pythonBin: () => 'fixture-python' };
        if (name === './titles.cjs') return { titleName: title => title };
        return actualRequire(name);
      } });
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    const options = { ...identity, clientHost: '192.0.2.42', useRemoteOracle: false, oracleHost: '192.0.2.43', output: root };
    const call = (route, value) => routes.get(route)({}, value);
    const quit = () => app.emit('will-quit');
    return { context, children, options, call, quit };
  }
  return { root, launch };
}

async function completePairing(session) {
  session.context.startPairing({ ...session.options });
  await tick();
  assert.equal(session.children[0].args.some(arg => arg.includes('poc.dt_pair')), true);
  const file = JSON.parse(session.children[0].input).prefixPath;
  fs.writeFileSync(file, Buffer.alloc(32, 7));
  session.children[0].stdout.emit('data', Buffer.from('{"type":"paired"}\n'));
  session.children[0].emit('close', 0);
  assert.equal(session.call('transfer:pair-status', identity), true);
  assert.equal(session.call('transfer:pair-info', identity).status, 'paired');
  assert.equal(session.call('transfer:pair-infos', [identity])[0].status, 'paired');
  return file;
}

test('default pairing survives quitting and a new launch browses without pairing again', async t => {
  const f = fixture(t);
  const first = f.launch();
  const file = await completePairing(first);
  assert.equal(file, pairingPrefixPath(f.root, identity), 'Use the same persistent location as v0.4.4');
  first.quit();
  assert.equal(fs.statSync(file).size, 32);

  const second = f.launch();
  assert.equal(second.call('transfer:pair-status', identity), true);
  second.context.startDownload({ ...second.options, approvalPrefixPath: 'renderer-selected-file', rememberPairing: false });
  await tick();
  assert.equal(second.children.length, 1);
  assert.equal(second.children[0].args.includes('poc.dt_backend'), true);
  assert.equal(JSON.parse(second.children[0].input).approvalPrefixPath, file);
  second.quit();
  assert.equal(fs.existsSync(file), true);
});

test('disabled remembering uses a fresh session and cleans only temporary pairing on quit', async t => {
  const f = fixture(t, { rememberPairing: false });
  const saved = putPairing(f.root);
  const first = f.launch();
  assert.equal(first.call('transfer:pair-status', identity), false, 'Ignore persistent records while disabled');
  const temporary = await completePairing(first);
  assert.notEqual(temporary, saved);
  first.quit();
  assert.equal(fs.existsSync(temporary), false);
  assert.equal(fs.statSync(saved).size, 32);

  const second = f.launch();
  assert.equal(second.call('transfer:pair-status', identity), false);
  const next = await completePairing(second);
  assert.notEqual(next, temporary);
  second.quit();
});

test('saved preference changes apply on restart and preserve earlier persistent pairings', t => {
  const f = fixture(t);
  const saved = putPairing(f.root);
  const first = f.launch();
  first.call('settings:set', { rememberPairing: false, uiLanguage: 'en' });
  assert.equal(first.call('transfer:pair-status', identity), true, 'Keep the running session on its original storage');
  first.quit();

  const second = f.launch();
  second.call('settings:set', { rememberPairing: true, uiLanguage: 'en' });
  assert.equal(second.call('transfer:pair-status', identity), false);
  second.quit();
  assert.equal(fs.existsSync(saved), true);

  const third = f.launch();
  assert.equal(third.call('transfer:pair-status', identity), true);
  third.quit();
});

test('a saved pairing cannot skip pairing for a different console or firmware', async t => {
  const f = fixture(t);
  putPairing(f.root);
  for (const change of [{ hostId: '000000000001' }, { systemVersion: '14230000' }]) {
    const session = f.launch();
    session.context.startDownload({ ...session.options, ...change });
    await tick();
    assert.equal(session.children.length, 1);
    assert.equal(session.children[0].args.some(arg => arg.includes('poc.dt_pair')), true);
    session.quit();
  }
});
