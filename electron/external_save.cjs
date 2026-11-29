const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { planWorkspaceSaves, scanWorkspace } = require('./workspace_saves.cjs');

// Function = Check decrypted saves
async function inspectExternalWorkspace(workspace, signal, existingScan) {
  signal?.throwIfAborted();
  const scan = existingScan || await scanWorkspace(workspace);
  if (scan.root !== path.resolve(workspace)) throw new Error('The workspace scan belongs to another folder.');
  if (scan.error) throw scan.error;
  const files = new Map(scan.files.map(file => [file.filename, file.size]));
  const roots = new Set();
  for (const filename of files.keys()) {
    const name = path.basename(filename).toLowerCase();
    const parent = path.dirname(filename);
    if (name === 'chives.json') roots.add(parent);
    if (name === 'keystone' && path.basename(parent).toLowerCase() === 'sce_sys') roots.add(path.dirname(parent));
  }
  // A single save may contain another param.sfo as ordinary game data.
  const [single] = roots;
  if (roots.size === 1 && scan.candidates.some(item => item.root === single) &&
      scan.candidates.every(item => item.root === single || item.root.startsWith(single + path.sep))) {
    scan.candidates = scan.candidates.filter(item => item.root === single);
  }
  for (const item of scan.candidates) roots.add(item.root);
  for (const root of roots) {
    const missing = ['sce_sys/param.sfo', 'sce_sys/keystone', 'chives.json']
      .filter(name => !files.get(path.join(root, name)));
    if (missing.length) throw new Error(`${path.basename(root)} needs ${missing.join(', ')}.`);
  }
  const saves = await planWorkspaceSaves(workspace, scan, true);
  signal?.throwIfAborted();
  return { workspace: saves.length === 1 ? saves[0].root : scan.root, saves, scan };
}

// Function = Copy save folder
async function copyInputFolder(folder, destination, signal) {
  const relative = path.relative(folder, destination);
  if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    throw new Error('The selected folder contains the temporary workspace. Choose the individual save folder.');
  }
  let fileCount = 0;
  await fs.cp(folder, destination, {
    recursive: true, force: false, errorOnExist: true, mode: constants.COPYFILE_FICLONE,
    async filter(filename) {
      signal?.throwIfAborted();
      const entry = await fs.lstat(filename);
      if (entry.isDirectory()) return true;
      if (!entry.isFile() || entry.nlink !== 1) throw new Error(`Save links and special files are not supported: ${filename}`);
      fileCount++;
      return true;
    },
  });
  if (!fileCount) throw new Error('The selected save folder is empty.');
}

// Function = Prepare decrypted save
async function prepareDecryptedSave(selectedPath, { scratch, zip, signal }) {
  if (typeof selectedPath !== 'string' || !path.isAbsolute(selectedPath)) throw new Error('Choose a save folder or ZIP.');
  signal?.throwIfAborted();
  const source = path.resolve(selectedPath);
  const stat = await fs.lstat(source);
  if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Choose a regular save file or folder without links.');
  if (stat.isFile() && path.extname(source).toLowerCase() !== '.zip') throw new Error('Choose a decrypted save folder or ZIP.');

  const privateRoot = await fs.realpath(scratch);
  const name = stat.isDirectory() ? path.basename(source) : path.parse(source).name;
  const input = path.join(privateRoot, 'input', (!name || name === '.' || name === '..') ? 'save' : name);
  if (stat.isDirectory()) {
    await copyInputFolder(await fs.realpath(source), input, signal);
  } else {
    await zip('extract', source, input, '--portable');
  }
  return inspectExternalWorkspace(input, signal);
}

module.exports = { inspectExternalWorkspace, prepareDecryptedSave };
