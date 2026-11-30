const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadSkins, getSkinMascot, getSkinTheme, resolveSkinAsset } = require('../electron/skins.cjs');

const bundled = path.join(__dirname, '../electron/skins');
const id = 'ext-test-theme';

// Function Theme Fixture
function fixture(t, definition = {}) {
  const external = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-theme-')));
  t.after(() => fs.rmSync(external, { recursive: true, force: true }));
  const folder = path.join(external, 'test-theme');
  fs.mkdirSync(path.join(folder, 'assets'), { recursive: true });
  const metadata = { version: 2, name: 'Theme Test', baseLayout: 'classic', layout: 'layout.html', stylesheet: 'theme.css',
    brand: { name: 'EBT', logo: 'assets/logo.svg' }, ...definition };
  const write = (name, contents) => fs.writeFileSync(path.join(folder, name), contents);
  write('skin.json', JSON.stringify(metadata));
  write('layout.html', '<main><div data-ui-slot="pages"></div></main>');
  write('theme.css', '.sidebar { background: url("assets/background.png"); }');
  write('assets/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1H0z"/></svg>');
  write('assets/background.png', Buffer.from('89504e470d0a1a0a', 'hex'));
  return { external, folder, metadata, write, catalog: () => loadSkins(bundled, external), theme: () => getSkinTheme(bundled, external, id),
    asset: name => resolveSkinAsset(bundled, external, `garlic-skin://${id}/${name}`) };
}

test('version 1 skins keep their catalog fields and need no advanced assets', t => {
  const f = fixture(t, { version: 1, mascot: 'mascot.png' });
  f.write('mascot.png', Buffer.from('89504e470d0a1a0a', 'hex'));
  const skin = f.catalog().skins.find(skin => skin.id === id);
  assert.deepEqual(Object.keys(skin).sort(), ['colors', 'id', 'mascotRevision', 'mode', 'name']);
  assert.equal(f.theme().layout, '');
  assert.equal(f.theme().stylesheet, '');
  assert.throws(() => f.asset('theme.css'), /version 2/);
});

test('version 2 packages expose HTML, CSS, branding and relative image assets', t => {
  const f = fixture(t);
  const catalog = f.catalog();
  assert.deepEqual(catalog.warnings, []);
  const skin = catalog.skins.find(skin => skin.id === id);
  const theme = f.theme();
  assert.equal(skin.version, 2);
  assert.equal(skin.baseLayout, 'classic');
  assert.equal(skin.hasTheme, true);
  assert.equal(skin.themeRevision, theme.revision);
  assert.equal(theme.layout, '<main><div data-ui-slot="pages"></div></main>');
  assert.equal(theme.baseLayout, 'classic');
  assert.equal(theme.brandName, 'EBT');
  assert.deepEqual(theme.warnings, []);
  assert.match(theme.stylesheet, /^garlic-skin:\/\/ext-test-theme\/theme\.css\?v=[a-f0-9]+$/);
  assert.match(theme.logo, /^garlic-skin:\/\/ext-test-theme\/assets\/logo\.svg\?v=/);
  assert.equal(resolveSkinAsset(bundled, f.external, theme.stylesheet).mimeType, 'text/css; charset=utf-8');
  const background = new URL('assets/background.png', theme.stylesheet).href;
  assert.equal(resolveSkinAsset(bundled, f.external, background).mimeType, 'image/png');
  assert.match(resolveSkinAsset(bundled, f.external, theme.logo).data.toString(), /<svg/);
  f.write('assets/type.woff2', Buffer.from('wOF2-font-data'));
  assert.equal(f.asset('assets/type.woff2').mimeType, 'font/woff2');
});

test('version 2 can supply colors alone and defaults to the tree layout', t => {
  const f = fixture(t, { layout: undefined, stylesheet: undefined, brand: undefined, baseLayout: undefined });
  const theme = f.theme();
  assert.deepEqual(theme.warnings, []);
  assert.equal(theme.layout, '');
  assert.equal(theme.stylesheet, '');
  assert.equal(theme.logo, '');
  assert.equal(theme.baseLayout, 'tree');
  assert.equal(theme.brandName, 'Theme Test');
  assert.deepEqual(theme.pages, {});
});

test('MOD classification follows layout intent while color and branding skins stay regular', t => {
  const f = fixture(t);
  f.write('console.html', '<section>Console layout</section>');
  const plain = { version: 2, name: 'Theme Test', colors: { gold: '#987600' } };
  for (const [changes, expected] of [
    [{}, false],
    [{ brand: { name: 'Named Onion', logo: 'assets/logo.svg' } }, false],
    [{ pages: {} }, false],
    [{ layout: 'layout.html' }, true],
    [{ stylesheet: 'theme.css' }, true],
    [{ pages: { console: 'console.html' } }, true],
    [{ layout: 'missing.html' }, true],
    [{ stylesheet: 'missing.css' }, true],
    [{ pages: { console: 'missing.html' } }, true],
  ]) {
    f.write('skin.json', JSON.stringify({ ...plain, ...changes }));
    const skin = f.catalog().skins.find(skin => skin.id === id);
    assert.equal(skin.isMod, expected, JSON.stringify(changes));
  }
});

test('mascot loading skips layout files and theme revision scans', t => {
  const f = fixture(t, { mascot: 'mascot.png' });
  fs.copyFileSync(path.join(bundled, 'cmp/mascot.png'), path.join(f.folder, 'mascot.png'));
  const originalDirectory = fs.opendirSync, originalOpen = fs.openSync;
  let scanned = 0, templateReads = 0;
  t.mock.method(fs, 'opendirSync', function(...args) {
    scanned++;
    return originalDirectory.apply(this, args);
  });
  t.mock.method(fs, 'openSync', function(file, ...args) {
    if (file === path.join(f.folder, 'layout.html') || file === path.join(f.folder, 'theme.css')) templateReads++;
    return originalOpen.call(this, file, ...args);
  });
  const image = getSkinMascot(bundled, f.external, id);
  assert.deepEqual(image.warnings, []);
  assert.match(image.mascot, /^data:image\/png;base64,/);
  assert.equal(scanned, 0);
  assert.equal(templateReads, 0);
  fs.unlinkSync(path.join(f.folder, 'layout.html'));
  assert.deepEqual(getSkinMascot(bundled, f.external, id), image);
});

test('oversized theme directories fall back without losing their MOD classification', t => {
  const f = fixture(t);
  for (let index = 0; index < 4096; index++) f.write(`assets/unused-${index}.txt`, '');
  const result = f.catalog(), skin = result.skins.find(skin => skin.id === id);
  assert.equal(skin.isMod, true);
  assert.equal(skin.hasTheme, false);
  assert.match(result.warnings.join(' '), /too many files or folders/);
});

test('deep theme directories fall back to the chosen base layout', t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.folder, ...Array(17).fill('nested')), { recursive: true });
  const theme = f.theme();
  assert.equal(theme.baseLayout, 'classic');
  assert.equal(theme.layout, '');
  assert.match(theme.warnings.join(' '), /nested too deeply/);
});

test('archive directories retain the same revision checks when directory handles are unavailable', t => {
  const f = fixture(t), original = f.theme();
  t.mock.method(fs, 'opendirSync', () => { throw Object.assign(new Error('Archive directory'), { code: 'ENOTDIR' }); });
  const theme = f.theme();
  assert.deepEqual(theme.warnings, []);
  assert.equal(theme.revision, original.revision);
  f.write('assets/background.png', Buffer.from('changed archive asset'));
  assert.notEqual(f.theme().revision, theme.revision);
});

test('console page templates load through IPC and edits update the revision', t => {
  const f = fixture(t, { pages: { console: 'console.html' } });
  const html = '<section><div data-ui-slot="console-discovery"></div></section>';
  f.write('console.html', html);
  const initial = f.theme();
  assert.deepEqual(initial.pages, { console: html });
  assert.deepEqual(initial.warnings, []);
  assert.throws(() => f.asset('console.html'), /Unsupported/);
  f.write('console.html', `${html}<footer>Updated console</footer>`);
  const updated = f.theme();
  assert.match(updated.pages.console, /Updated console/);
  assert.notEqual(updated.revision, initial.revision);
});

test('invalid, escaping and oversized page templates retain the standard layout', t => {
  const f = fixture(t);
  for (const pages of [null, [], { settings: 'layout.html' }, { console: null }, { console: '../outside.html' }, { console: 'theme.css' }]) {
    f.write('skin.json', JSON.stringify({ ...f.metadata, pages }));
    const theme = f.theme();
    assert.deepEqual(theme.pages, {});
    assert.equal(theme.layout, '');
    assert.equal(theme.baseLayout, 'classic');
    assert.ok(theme.warnings.length);
    assert.ok(f.catalog().skins.find(skin => skin.id === id));
  }
  f.write('console.html', 'x'.repeat(1024 * 1024 + 1));
  f.write('skin.json', JSON.stringify({ ...f.metadata, pages: { console: 'console.html' } }));
  assert.deepEqual(f.theme().pages, {});
  assert.match(f.theme().warnings.join(' '), /too large/);
});

test('reload detects edits to layout, stylesheet and referenced image assets', t => {
  const f = fixture(t);
  const initial = f.theme();
  f.write('layout.html', '<main>Updated layout</main>');
  const layout = f.theme();
  assert.equal(layout.layout, '<main>Updated layout</main>');
  assert.notEqual(layout.revision, initial.revision);
  f.write('theme.css', 'body { color: #987654; }');
  const css = f.theme();
  assert.notEqual(css.revision, layout.revision);
  assert.equal(resolveSkinAsset(bundled, f.external, css.stylesheet).data.toString(), 'body { color: #987654; }');
  f.write('assets/background.png', Buffer.from('updated background'));
  const background = f.theme();
  assert.notEqual(background.revision, css.revision);
  fs.mkdirSync(path.join(f.folder, '.assets'));
  f.write('.assets/background.png', Buffer.from('hidden background'));
  assert.notEqual(f.theme().revision, background.revision);
});

test('invalid advanced definitions fall back while retaining the color skin', t => {
  const f = fixture(t);
  for (const change of [{ baseLayout: 'unknown' }, { baseLayout: null }, { layout: '../outside.html' }, { stylesheet: 'logic.js' }, { brand: { logo: '../secret.png' } }]) {
    f.write('skin.json', JSON.stringify({ ...f.metadata, ...change }));
    const catalog = f.catalog();
    const skin = catalog.skins.find(skin => skin.id === id);
    assert.ok(skin);
    assert.equal(skin.hasTheme, false);
    assert.ok(catalog.warnings.length);
    const theme = f.theme();
    assert.equal(theme.layout, '');
    assert.equal(theme.stylesheet, '');
    assert.ok(theme.warnings.length);
    assert.equal(theme.baseLayout, ['unknown', null].includes(change.baseLayout) ? 'tree' : 'classic');
    assert.equal(theme.brandName, 'Theme Test');
  }
});

test('asset requests reject escapes, linked paths and executable documents', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.external, 'secret.css'), 'private');
  f.write('logic.js', 'throw new Error("must not run");');
  assert.throws(() => f.asset('%2e%2e%2fsecret.css'), /relative filename/);
  assert.throws(() => f.asset('assets%5cbackground.png'), /relative filename/);
  assert.throws(() => f.asset('logic.js'), /Unsupported/);
  assert.throws(() => f.asset('layout.html'), /Unsupported/);
  const alias = path.join(f.folder, 'alias');
  fs.symlinkSync(f.external, alias, 'junction');
  assert.throws(() => f.asset('alias/secret.css'), /linked paths/);
  assert.deepEqual(f.theme().warnings, []);
  assert.throws(() => resolveSkinAsset(bundled, f.external, 'https://ext-test-theme/theme.css'), /Invalid theme asset URL/);
});

test('oversized theme files are rejected and missing assets produce a fallback warning', t => {
  const f = fixture(t);
  f.write('theme.css', 'x'.repeat(1024 * 1024 + 1));
  assert.equal(f.catalog().skins.find(skin => skin.id === id).hasTheme, false);
  assert.throws(() => f.asset('theme.css'), /too large/);
  fs.unlinkSync(path.join(f.folder, 'theme.css'));
  assert.ok(f.theme().warnings.length);
  assert.equal(f.theme().stylesheet, '');
});
