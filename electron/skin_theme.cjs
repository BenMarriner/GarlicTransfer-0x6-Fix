const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const textLimit = 1024 * 1024;
const imageLimit = 4 * 1024 * 1024;
const fontLimit = 8 * 1024 * 1024;
const formats = new Map([
  ['.css', ['text/css; charset=utf-8', textLimit]],
  ['.png', ['image/png', imageLimit]],
  ['.svg', ['image/svg+xml', imageLimit]],
  ['.jpg', ['image/jpeg', imageLimit]],
  ['.jpeg', ['image/jpeg', imageLimit]],
  ['.webp', ['image/webp', imageLimit]],
  ['.gif', ['image/gif', imageLimit]],
  ['.avif', ['image/avif', imageLimit]],
  ['.woff', ['font/woff', fontLimit]],
  ['.woff2', ['font/woff2', fontLimit]],
  ['.ttf', ['font/ttf', fontLimit]],
  ['.otf', ['font/otf', fontLimit]],
]);
const files = new Map();
let cachedBytes = 0;

// Function Theme Path
function relativeParts(name) {
  if (typeof name !== 'string' || !name || name.includes('\\') || path.posix.isAbsolute(name)) {
    throw new Error('Use a relative filename inside the theme folder');
  }
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part))) {
    throw new Error('Use a relative filename inside the theme folder');
  }
  return parts;
}

// Function Theme File
function fileInfo(folder, name, limit) {
  const parts = relativeParts(name);
  const root = fs.realpathSync(folder);
  let file = root;
  let stat;
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) {
      throw new Error('Theme assets must be regular files without linked paths');
    }
  }
  if (stat.size > limit) throw new Error(`Theme asset is too large: ${name}`);
  return { file, stat, signature: [file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('|') };
}

// Function Theme Reading
function readFile(info) {
  const cached = files.get(info.file);
  if (cached?.signature === info.signature) return cached.data;
  const fd = fs.openSync(info.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let data;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size !== info.stat.size || stat.dev !== info.stat.dev || stat.ino !== info.stat.ino) {
      throw new Error('The theme asset changed while loading; reload the skin');
    }
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = fs.readSync(fd, buffer, length, buffer.length - length, length);
      if (!read) break;
      length += read;
    }
    const after = fs.fstatSync(fd);
    if (length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
      throw new Error('The theme asset changed while loading; reload the skin');
    }
    data = buffer.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
  cachedBytes -= files.get(info.file)?.data.length || 0;
  files.delete(info.file);
  files.set(info.file, { signature: info.signature, data });
  cachedBytes += data.length;
  while (files.size > 64 || cachedBytes > 32 * 1024 * 1024) {
    const oldest = files.keys().next().value;
    cachedBytes -= files.get(oldest).data.length;
    files.delete(oldest);
  }
  return data;
}

// Function Theme Revision
function revision(folder, definition) {
  const hash = createHash('sha256').update(JSON.stringify(definition));
  let visited = 0;
  function visit(directory, depth = 0) {
    if (depth > 16) throw new Error('Theme folders are nested too deeply');
    let entries = [], handle;
    try { handle = fs.opendirSync(directory); }
    catch (error) {
      if (error.code !== 'ENOTDIR') throw error;
      // ASAR directory fallback.
      entries = fs.readdirSync(directory, { withFileTypes: true });
      if ((visited += entries.length) > 4096) throw new Error('Theme folder has too many files or folders');
    }
    if (handle) {
      try {
        for (let entry; (entry = handle.readSync());) {
          if (++visited > 4096) throw new Error('Theme folder has too many files or folders');
          entries.push(entry);
        }
      } finally { handle.closeSync(); }
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const file = path.join(directory, entry.name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) visit(file, depth + 1);
      else if (stat.isFile() && (formats.has(path.extname(entry.name).toLowerCase()) || /\.html?$/i.test(entry.name))) {
        hash.update([path.relative(folder, file), stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('|'));
      }
    }
  }
  visit(folder);
  return hash.digest('hex').slice(0, 24);
}

// Function Theme URL
function assetUrl(id, name, signature) {
  return `garlic-skin://${id}/${relativeParts(name).map(encodeURIComponent).join('/')}?v=${signature}`;
}

// Function Theme Definition
function readTheme(folder, id, raw, name) {
  const baseLayout = raw.baseLayout === undefined ? 'tree' : raw.baseLayout;
  if (!['classic', 'tree'].includes(baseLayout)) throw new Error('Base layout must be classic or tree');
  const text = (filename, extension) => {
    if (filename === undefined) return '';
    if (typeof filename !== 'string' || !extension.test(filename)) throw new Error('Theme layout must be HTML and stylesheet must be CSS');
    return readFile(fileInfo(folder, filename, textLimit)).toString('utf8');
  };
  const layout = text(raw.layout, /\.html?$/i);
  text(raw.stylesheet, /\.css$/i);
  if (raw.pages !== undefined && (!raw.pages || typeof raw.pages !== 'object' || Array.isArray(raw.pages))) {
    throw new Error('Theme pages must be an object');
  }
  const pages = {};
  for (const [page, filename] of Object.entries(raw.pages || {})) {
    if (page !== 'console') throw new Error(`Unsupported theme page: ${page}`);
    pages[page] = text(filename, /\.html?$/i);
  }
  if (raw.brand !== undefined && (!raw.brand || typeof raw.brand !== 'object' || Array.isArray(raw.brand))) {
    throw new Error('Theme brand must be an object');
  }
  const brandName = raw.brand?.name === undefined ? name : raw.brand.name;
  if (typeof brandName !== 'string' || !brandName.trim() || brandName.trim().length > 40) {
    throw new Error('Theme brand name must contain 1 to 40 characters');
  }
  const logoName = raw.brand?.logo;
  if (logoName !== undefined) {
    const format = typeof logoName === 'string' && formats.get(path.extname(logoName).toLowerCase());
    if (!format || !format[0].startsWith('image/')) throw new Error('Theme logo must be an image');
    fileInfo(folder, logoName, format[1]);
  }
  const signature = revision(folder, raw);
  return {
    layout,
    pages,
    stylesheet: raw.stylesheet ? assetUrl(id, raw.stylesheet, signature) : '',
    baseLayout,
    brandName: brandName.trim(),
    logo: logoName ? assetUrl(id, logoName, signature) : '',
    revision: signature,
  };
}

// Function Theme Asset
function readThemeAsset(folder, id, url) {
  const selected = new URL(url);
  if (selected.protocol !== 'garlic-skin:' || selected.hostname !== id || selected.username || selected.password || selected.port) {
    throw new Error('Invalid theme asset URL');
  }
  const name = decodeURIComponent(selected.pathname.slice(1));
  const format = formats.get(path.extname(name).toLowerCase());
  if (!format) throw new Error('Unsupported theme asset type');
  const info = fileInfo(folder, name, format[1]);
  return { data: readFile(info), mimeType: format[0] };
}

module.exports = { readTheme, readThemeAsset };
