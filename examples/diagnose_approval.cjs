// Approval-only probe. Credentials/options travel over stdin, never process arguments.
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startRemoteOracle, stopRemoteOracle } = require('../electron/remote_oracle.cjs');

const root = path.resolve(__dirname, '..');

function parseConfig(text) {
  const config = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^[;#]/.test(trimmed)) continue;
    const separator = trimmed.indexOf('=');
    if (separator > 0) config[trimmed.slice(0, separator).trim()] = trimmed.slice(separator + 1).trim();
  }
  return config;
}

function probeOptions(input, config, oracle) {
  // Deliberately select fields: never forward config credentials, arbitrary options,
  // skipPower, uploads, save paths, or worker logs to the Python process.
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError();
  return {
    clientHost: input.clientHost,
    accountId: input.accountId,
    approvalPrefixPath: input.approvalPrefixPath,
    output: input.output,
    hardware: input.hardware ?? Number(config.hardware || 0),
    interface: input.interface ?? config.interface ?? '',
    preferIpv6: input.preferIpv6 ?? (config.preferIpv6 === 'true'),
    consoleState: input.consoleState ?? 'unknown',
    menuState: input.menuState ?? 'unknown',
    oracleHost: oracle.host,
    oraclePort: oracle.port,
  };
}

async function runProbe(input, config, dependencies = {}) {
  const startOracle = dependencies.startRemoteOracle || startRemoteOracle;
  const stopOracle = dependencies.stopRemoteOracle || stopRemoteOracle;
  const spawnChild = dependencies.spawn || spawn;
  const write = dependencies.write || ((line) => process.stdout.write(line));
  let relay;
  let child;
  try {
    let oracle;
    if (config.useRemoteOracle !== 'false') {
      if (!config.workerKey) throw new TypeError();
      relay = await startOracle({
        serverUrl: config.serverUrl || 'https://garlicsaves.com',
        workerKey: config.workerKey,
        // Remote log/error messages and job IDs can contain identifying data.
        onLog: () => {},
      });
      oracle = { host: '127.0.0.1', port: relay.port };
    } else {
      if (!config.oracleHost) throw new TypeError();
      oracle = { host: config.oracleHost, port: Number(config.oraclePort || 9022) };
    }
    const options = probeOptions(input, config, oracle);
    const python = dependencies.python || process.env.DT_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    child = spawnChild(python, ['-m', 'poc.dt_diagnose', '-'], {
      cwd: root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    // The Python probe emits only allowlisted JSON. Do not forward tracebacks or
    // subprocess stderr; either can contain addresses, paths or credentials.
    child.stdout.on('data', (chunk) => write(chunk.toString()));
    let hadStderr = false;
    child.stderr.on('data', () => { hadStderr = true; });
    const completion = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code === 0 ? 0 : code === 1 ? 1 : 2));
      child.stdin.on('error', reject);
    });
    child.stdin.end(`${JSON.stringify(options)}\n`);
    const status = await completion;
    if (hadStderr) write(`${JSON.stringify({ type: 'diagnostic', event: 'backend_stderr_omitted' })}\n`);
    return status;
  } catch {
    // Avoid echoing configuration values, input, remote server errors or paths.
    write(`${JSON.stringify({ type: 'diagnostic', event: 'launcher_error' })}\n`);
    return 2;
  } finally {
    if (child && child.exitCode === null && !child.killed) child.kill();
    if (relay) stopOracle(relay);
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write('Usage: <options-json on stdin> | node examples/diagnose_approval.cjs [--config PATH]\n'
      + 'Uses existing config.ini oracle settings; sends one approval request and stops at its first response.\n'
      + 'No metadata, save transfers, power confirmation or reboot command.\n');
    return 0;
  }
  const inputError = (reason) => {
    process.stdout.write(`${JSON.stringify({ type: 'diagnostic', event: 'launcher_input_error', reason })}\n`);
    return 2;
  };
  if (args.length && (args.length !== 2 || args[0] !== '--config')) return inputError('invalid-arguments');
  let config;
  try {
    config = parseConfig(await fs.readFile(args[1] || path.join(root, 'config.ini'), 'utf8'));
  } catch (error) {
    return inputError(error.code === 'ENOENT' ? 'config-not-found' : 'config-unreadable');
  }
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 65536) return inputError('input-too-large');
  }
  let options;
  try {
    // Windows text pipelines can prepend a UTF-8 BOM.
    options = JSON.parse(input.replace(/^\uFEFF/, ''));
  } catch {
    return inputError('invalid-json');
  }
  return runProbe(options, config);
}

if (require.main === module) {
  // The shared relay can have an HTTP poll still pending after its socket is
  // closed. This standalone CLI is finished: flush output and exit instead of
  // keeping the process alive for that abandoned poll's timeout.
  main().then((status) => {
    process.stdout.write('', () => process.exit(status));
  }).catch(() => {
    process.stdout.write(`${JSON.stringify({ type: 'diagnostic', event: 'launcher_input_error' })}\n`,
      () => process.exit(2));
  });
}

module.exports = { parseConfig, probeOptions, runProbe };
