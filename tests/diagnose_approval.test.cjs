const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseConfig, probeOptions, runProbe } = require('../examples/diagnose_approval.cjs');

test('oracle config accepts whitespace and equals signs inside credential values', () => {
  assert.deepEqual(parseConfig('; comment\n workerKey = private=value \n useRemoteOracle = false\n'),
    { workerKey: 'private=value', useRemoteOracle: 'false' });
});

test('probe input selects fields and preserves 64-bit decimal identity as a string', () => {
  const options = probeOptions({ clientHost: '192.0.2.1', accountId: '72623859790382856',
    workerKey: 'input-secret', skipPower: true, entryIds: [1] },
  { workerKey: 'config-secret', preferIpv6: 'true' }, { host: '127.0.0.1', port: 1234 });
  assert.equal(options.accountId, '72623859790382856');
  assert.equal(options.preferIpv6, true);
  assert.equal(options.oraclePort, 1234);
  for (const field of ['workerKey', 'skipPower', 'entryIds']) assert.equal(field in options, false);
  assert.deepEqual(parseConfig('; settings\nworkerKey=private=value\n# comment\nhardware=3\n'),
    { workerKey: 'private=value', hardware: '3' });
});

test('volunteer probe hides worker messages and stderr, uses stdin, and closes relay', async () => {
  const relay = { port: 4321 };
  const logs = [];
  let payload = '';
  let stopped;
  let killed = false;
  const status = await runProbe({ clientHost: '192.0.2.1', accountId: '72623859790382856' },
    { useRemoteOracle: 'true', workerKey: 'worker-secret' }, {
      write: (text) => logs.push(text),
      startRemoteOracle: async (options) => {
        assert.equal(options.workerKey, 'worker-secret');
        options.onLog('remote-secret job-token account-id');
        return relay;
      },
      stopRemoteOracle: (value) => { stopped = value; },
      spawn: (executable, args, options) => {
        assert.deepEqual(args, ['-m', 'poc.dt_diagnose', '-']);
        assert.equal(options.windowsHide, true);
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        child.exitCode = null;
        child.kill = () => { killed = true; };
        child.stdin.on('data', (chunk) => { payload += chunk; });
        child.stdin.on('finish', () => {
          child.stdout.write('{"type":"diagnostic","event":"result","result":6}\n');
          child.stderr.write('traceback private/address/account-id');
          child.exitCode = 1;
          child.emit('close', 1);
        });
        return child;
      },
    });
  assert.equal(status, 1);
  assert.equal(stopped, relay);
  assert.equal(killed, false);
  assert.equal(JSON.parse(payload).accountId, '72623859790382856');
  assert.equal(JSON.parse(payload).oraclePort, 4321);
  assert.equal(payload.includes('worker-secret'), false);
  for (const secret of ['remote-secret', 'job-token', 'private/address', 'worker-secret', '72623859790382856']) {
    assert.equal(logs.join('').includes(secret), false, secret);
  }
});

test('launcher errors never echo remote or process errors and still close relay', async () => {
  const logs = [];
  let stopped = false;
  assert.equal(await runProbe({}, { workerKey: 'secret' }, {
    write: (text) => logs.push(text), startRemoteOracle: async () => ({ port: 1 }),
    stopRemoteOracle: () => { stopped = true; },
    spawn: () => { throw new Error('private key and account'); },
  }), 2);
  assert.equal(stopped, true);
  assert.equal(logs.join(''), '{"type":"diagnostic","event":"launcher_error"}\n');
});

test('CLI identifies a missing config without exposing the path or input', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-probe-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [
    path.join(__dirname, '../examples/diagnose_approval.cjs'), '--config',
    path.join(folder, 'private-config.ini'),
  ], { input: '{"accountId":"private-account"}', encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.equal(result.status, 2);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    type: 'diagnostic', event: 'launcher_input_error', reason: 'config-not-found',
  });
});

test('CLI distinguishes malformed JSON and accepts a Windows pipeline BOM without network access', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-probe-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const config = path.join(folder, 'config.ini');
  // Missing authorization stops runProbe before a relay or child can start.
  fs.writeFileSync(config, 'useRemoteOracle=true\nworkerKey=\n');
  const invoke = (input) => spawnSync(process.execPath, [
    path.join(__dirname, '../examples/diagnose_approval.cjs'), '--config', config,
  ], { input, encoding: 'utf8', timeout: 5000, windowsHide: true });
  const invalid = invoke('private-invalid-json');
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stderr, '');
  assert.deepEqual(JSON.parse(invalid.stdout), {
    type: 'diagnostic', event: 'launcher_input_error', reason: 'invalid-json',
  });
  const bom = invoke('\uFEFF{}');
  assert.equal(bom.status, 2);
  assert.equal(bom.stderr, '');
  assert.deepEqual(JSON.parse(bom.stdout), { type: 'diagnostic', event: 'launcher_error' });
});
