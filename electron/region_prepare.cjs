const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { inspectExternalWorkspace } = require('./external_save.cjs');

const KEYSTONE_SIZES = [96, 1024];
const MAX_KEYSTONE_BYTES = 1024;
const ORIGINAL_FILES = ['PS5IMAGE', 'PS5PARAM', 'PS5KEY', 'PS5PARAM_SIZE'];

// Function = Check Keystone
function validateReplacementKeystone(value) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_KEYSTONE_BYTES / 3) * 4) {
    throw new Error('Choose a PS5 keystone file containing exactly 96 or 1024 bytes.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (!KEYSTONE_SIZES.includes(bytes.length) || bytes.toString('base64') !== value) {
    throw new Error('Choose a PS5 keystone file containing exactly 96 or 1024 bytes.');
  }
  return bytes;
}

// Function = Read Keystone
async function readRegionKeystone(filename) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new Error('Choose a local PS5 keystone file.');
  const before = await fs.lstat(filename);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || !KEYSTONE_SIZES.includes(before.size)) {
    throw new Error('Choose a regular PS5 keystone file containing exactly 96 or 1024 bytes.');
  }
  const file = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const details = await file.stat();
    if (!details.isFile() || details.nlink !== 1 || details.dev !== before.dev || details.ino !== before.ino || details.size !== before.size) {
      throw new Error('The keystone file changed. Choose it again.');
    }
    const bytes = Buffer.alloc(MAX_KEYSTONE_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const result = await file.read(bytes, length, bytes.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length !== details.size || (await file.stat()).size !== details.size) {
      throw new Error('The keystone file changed. Choose it again.');
    }
    return { name: path.basename(filename), data: bytes.subarray(0, length).toString('base64') };
  } finally {
    await file.close();
  }
}

// Function = Patch PPSA
function patchSfoTitle(original, target) {
  const invalid = () => { throw new Error('Cannot validate and update the PPSA fields in param.sfo.'); };
  const size = original.length;
  if (size < 20 || size > 0x8000 || !original.subarray(0, 4).equals(Buffer.from('\0PSF')) || original.readUInt32LE(4) !== 0x101) invalid();
  const keys = original.readUInt32LE(8);
  const data = original.readUInt32LE(12);
  const count = original.readUInt32LE(16);
  if (!count || count > (size - 20) / 16 || keys < 20 + count * 16 || keys >= data || data > size) invalid();
  const fields = [];
  let source = '';
  for (let index = 0; index < count; index++) {
    const entry = 20 + index * 16;
    const relative = original.readUInt16LE(entry);
    const length = original.readUInt32LE(entry + 4);
    const capacity = original.readUInt32LE(entry + 8);
    const offset = original.readUInt32LE(entry + 12);
    if (relative >= data - keys || length > capacity || offset > size - data || capacity > size - data - offset) invalid();
    const keyStart = keys + relative;
    const keyEnd = original.indexOf(0, keyStart);
    if (keyEnd <= keyStart || keyEnd >= data) invalid();
    const key = original.subarray(keyStart, keyEnd);
    if (key.some(byte => byte < 32 || byte > 126)) invalid();
    if (fields.some(field => capacity && field.capacity && offset < field.offset + field.capacity && field.offset < offset + capacity)) invalid();
    if (key.toString('ascii') === 'TITLE_ID') {
      if (source || original.readUInt16LE(entry + 2) !== 0x0204 || (length !== 9 && !(length === 10 && original[data + offset + 9] === 0))) invalid();
      source = original.toString('latin1', data + offset, data + offset + 9);
      if (!/^PPSA[0-9]{5}$/.test(source)) invalid();
    }
    fields.push({ offset, length, capacity });
  }
  if (!source) invalid();
  const positions = [];
  const word = byte => (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122);
  for (const field of fields) {
    const start = data + field.offset;
    for (let at = 0; at + 9 <= field.length; at++) {
      const offset = start + at;
      if (original.toString('latin1', offset, offset + 4) !== 'PPSA'
          || (at && word(original[offset - 1])) || (at + 9 < field.length && word(original[offset + 9]))) continue;
      const title = original.toString('latin1', offset, offset + 9);
      if (!/^PPSA[0-9]{5}$/.test(title)) continue;
      if (title !== source) invalid();
      positions.push(offset);
      at += 8;
    }
  }
  const patched = Buffer.from(original);
  for (const position of positions) patched.write(target, position, 9, 'ascii');
  return patched;
}

// Function = Prepare Region Files
async function prepareRegionWorkspace(workspace, destination, { targetTitleId = '', replacementKeystone, signal, sourceScan } = {}) {
  if (typeof targetTitleId !== 'string' || (targetTitleId && !/^PPSA[0-9]{5}$/.test(targetTitleId))) {
    throw new Error('Enter the target PPSA as PPSA followed by five digits.');
  }
  const keystone = validateReplacementKeystone(replacementKeystone);
  signal?.throwIfAborted();
  const source = await fs.realpath(workspace);
  if (!(await fs.lstat(workspace)).isDirectory()) throw new Error('Choose a decrypted save folder without links.');
  const parent = await fs.realpath(path.dirname(destination));
  const prepared = path.join(parent, path.basename(destination));
  const relative = path.relative(source, prepared);
  if (relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
    throw new Error('Prepare the region copy outside the original save folder.');
  }
  const inspected = await inspectExternalWorkspace(workspace, signal, sourceScan);
  const omitted = new Set(inspected.saves.flatMap(save => ORIGINAL_FILES.map(name =>
    path.join(source, path.relative(inspected.scan.root, save.root), name))));
  await fs.mkdir(prepared, { mode: 0o700 });
  try {
    for (const name of await fs.readdir(source)) {
      await fs.cp(path.join(source, name), path.join(prepared, name), {
        recursive: true, force: false, errorOnExist: true, mode: constants.COPYFILE_FICLONE,
        async filter(filename) {
          signal?.throwIfAborted();
          if (omitted.has(filename)) return false;
          const entry = await fs.lstat(filename);
          if (!entry.isDirectory() && (!entry.isFile() || entry.nlink !== 1)) throw new Error('Save links and special files are not supported.');
          return true;
        },
      });
    }
    const { saves, scan } = await inspectExternalWorkspace(prepared, signal);
    for (const save of saves) {
      signal?.throwIfAborted();
      if (targetTitleId) {
        const prefix = save.root + path.sep;
        const sfoFiles = scan.files.filter(file => file.filename.startsWith(prefix) && path.basename(file.filename).toLowerCase() === 'param.sfo');
        for (const file of sfoFiles) {
          signal?.throwIfAborted();
          if (file.size > 0x8000) throw new Error('Cannot validate and update the PPSA fields in param.sfo.');
          const bytes = await fs.readFile(file.filename);
          const patched = patchSfoTitle(bytes, targetTitleId);
          if (!patched.equals(bytes)) await fs.writeFile(file.filename, patched);
        }
        const metadataPath = path.join(save.root, 'chives.json');
        const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
        metadata.title_id = targetTitleId;
        await fs.writeFile(metadataPath, JSON.stringify(metadata) + '\n');
      }
      if (keystone) await fs.writeFile(path.join(save.root, 'sce_sys', 'keystone'), keystone);
      for (const name of ORIGINAL_FILES) await fs.rm(path.join(save.root, name), { force: true });
    }
    signal?.throwIfAborted();
    return prepared;
  } catch (error) {
    await fs.rm(prepared, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

module.exports = { validateReplacementKeystone, readRegionKeystone, prepareRegionWorkspace };
