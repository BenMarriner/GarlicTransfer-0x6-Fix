const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { create } = require('../electron/theme_layout.js');
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  const dom = new JSDOM(`<!doctype html><head></head><body>
    <aside class="sidebar"><div class="brand">brand</div><nav class="nav"><button id="cmpCryptoNav">Old shortcut</button><button id="themeCryptoNav" data-layout-theme-only hidden>Encrypt</button></nav>
    <div id="cmpUserPanel"></div><div id="sidebarSkinPanel"><input id="retainedInput" value="draft"></div><footer class="sidebar-footer"></footer></aside>
    <div class="main"><div class="status-bar"></div><div id="cmpConnection"></div><div class="page-scroll"><section id="cryptoPage" class="page" data-layout-theme-only hidden><button data-ui-action="decrypt-save" data-ui-drop>Decrypt</button></section></div><div id="logDock"></div></div>
    <dialog id="fileEditorDialog"><textarea id="draft">edited bytes</textarea></dialog></body>`, { url: 'file:///app/electron/index.html' });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const calls = [], warnings = [], states = [];
  document.addEventListener('theme-layout-changed', event => states.push(event.detail.active));
  const api = create(document, { onAction: (...args) => calls.push(args), onWarning: value => warnings.push(value) });
  const html = `<main class="alternate"><header><div data-ui-slot="brand"></div><div data-ui-slot="navigation"></div></header><aside><div data-ui-slot="users"></div><div data-ui-slot="skins"></div><div data-ui-slot="footer"></div></aside><section><div data-ui-slot="status"></div><div data-ui-slot="connection"></div><div data-ui-slot="pages"></div><div data-ui-slot="log"></div></section><button data-ui-action="open-library">Library</button><button data-ui-action="encrypt-save" data-ui-drop>Encrypt</button><button disabled data-ui-action="encrypt-save">Unavailable</button></main>`;
  const theme = { id: 'ext-test', layout: html, stylesheet: 'garlic-skin://ext-test/theme.css?v=1' };
  return { dom, document, api, theme, calls, warnings, states };
}

test('layout changes reuse controls and restore the exact original nodes, drafts and listeners', t => {
  const f = fixture(t);
  const input = f.document.getElementById('retainedInput'), editor = f.document.getElementById('fileEditorDialog');
  let clicks = 0;
  input.addEventListener('click', () => clicks++);
  input.value = 'unsaved value'; input.focus();
  f.api.apply(f.theme);
  assert.equal(f.document.querySelector('body > .sidebar').hidden, true);
  assert.equal(f.document.querySelector('[data-ui-slot="skins"] #retainedInput'), input);
  assert.equal(f.document.activeElement, input);
  assert.equal(f.document.getElementById('fileEditorDialog'), editor);
  assert.equal(editor.parentElement, f.document.body);
  input.click();
  assert.equal(clicks, 1);
  assert.equal(f.document.getElementById('cmpCryptoNav').hidden, true);
  assert.equal(f.document.getElementById('themeCryptoNav').hidden, false);
  assert.equal(f.document.getElementById('cryptoPage').hidden, true);
  f.api.reset();
  assert.equal(f.document.querySelector('body > .sidebar').hidden, false);
  assert.equal(f.document.querySelector('.sidebar > #sidebarSkinPanel > input'), input);
  assert.equal(input.value, 'unsaved value');
  assert.equal(f.document.getElementById('draft').value, 'edited bytes');
  assert.equal(f.document.getElementById('cmpCryptoNav').hidden, false);
  assert.equal(f.document.getElementById('themeCryptoNav').hidden, true);
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), null);
  assert.equal(f.document.getElementById('skinThemeStylesheet'), null);
  assert.deepEqual(f.states, [true, false]);
});

test('theme actions and file drops use shared commands and honor busy controls', async t => {
  const f = fixture(t);
  f.api.apply(f.theme);
  const button = f.document.querySelector('[data-ui-theme-host] [data-ui-action="encrypt-save"]');
  button.click(); await tick();
  assert.deepEqual(f.calls, [['encrypt-save', {}]]);
  const drop = new f.dom.window.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [{ path: '/pc/decrypted.zip' }] } });
  button.dispatchEvent(drop); await tick();
  assert.deepEqual(f.calls[1], ['encrypt-save', { path: '/pc/decrypted.zip' }]);
  f.api.setBusy(true);
  assert.equal(button.disabled, true);
  assert.equal(f.document.querySelector('[data-ui-action="open-library"]').disabled, false);
  button.click(); await tick();
  assert.equal(f.calls.length, 2);
  f.api.setBusy(false);
  assert.equal(button.disabled, false);
  assert.equal(f.document.querySelector('button[disabled]').textContent, 'Unavailable');
});

test('invalid templates leave current controls intact and reject executable markup or duplicate slots', t => {
  const f = fixture(t);
  const input = f.document.getElementById('retainedInput');
  for (const fragment of ['<script>alert(1)</script>', '<iframe src="https://example.com"></iframe>', '<div onclick="alert(1)"></div>', '<div id="retainedInput"></div>', '<div id="skinThemeStylesheet"></div>', '<img src="javascript:alert(1)">']) {
    assert.throws(() => f.api.apply({ ...f.theme, layout: f.theme.layout + fragment }), /Unsupported|Duplicate|images/);
    assert.equal(input.closest('.sidebar')?.tagName, 'ASIDE');
  }
  assert.throws(() => f.api.apply({ ...f.theme, layout: f.theme.layout.replace('data-ui-slot="log"', 'data-ui-slot="pages"') }), /repeated/);
  assert.throws(() => f.api.apply({ ...f.theme, layout: f.theme.layout.replace('<div data-ui-slot="log"></div>', '') }), /Missing/);
  assert.throws(() => f.api.apply({ ...f.theme, stylesheet: 'https://example.com/theme.css' }), /selected theme/);
});

test('a failed stylesheet restores the default layout once and ignores stale callbacks', t => {
  const f = fixture(t);
  f.api.apply(f.theme);
  const stale = f.document.getElementById('skinThemeStylesheet').onerror;
  f.api.apply({ ...f.theme, layout: f.theme.layout.replace('alternate', 'replacement') });
  stale();
  assert.ok(f.document.querySelector('.replacement'));
  f.document.getElementById('skinThemeStylesheet').dispatchEvent(new f.dom.window.Event('error'));
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), null);
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /stylesheet/);
  assert.deepEqual(f.states, [true, true, false]);
});

test('CSS-only themes preserve the original structure and core themed pages', t => {
  const f = fixture(t), sidebar = f.document.querySelector('body > .sidebar');
  f.api.apply({ ...f.theme, layout: '' });
  assert.equal(sidebar.hidden, false);
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), null);
  assert.equal(f.document.getElementById('themeCryptoNav').hidden, false);
  assert.equal(f.document.getElementById('cryptoPage').hidden, true);
  f.api.reset();
  assert.equal(sidebar.hidden, false);
});

test('unchanged healthy revisions retain the theme shell and stylesheet while changed or failed revisions reload', t => {
  const f = fixture(t), theme = { ...f.theme, revision: 'first' };
  f.api.apply(theme);
  const host = f.document.querySelector('[data-ui-theme-host]');
  const link = f.document.getElementById('skinThemeStylesheet');
  host.scrollTop = 90;
  assert.equal(f.api.isCurrent(theme), false, 'Pending styles must not be treated as loaded');
  link.dispatchEvent(new f.dom.window.Event('load'));
  assert.equal(f.api.isCurrent(theme), true);
  assert.equal(f.api.apply({ ...theme }), true);
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), host);
  assert.equal(f.document.getElementById('skinThemeStylesheet'), link);
  assert.equal(host.scrollTop, 90);
  assert.deepEqual(f.states, [true]);
  f.api.apply({ ...theme, revision: 'second' });
  assert.notEqual(f.document.querySelector('[data-ui-theme-host]'), host);
  const failed = f.document.getElementById('skinThemeStylesheet');
  failed.dispatchEvent(new f.dom.window.Event('error'));
  assert.equal(f.api.isCurrent({ ...theme, revision: 'second' }), false);
  f.api.apply({ ...theme, revision: 'second' });
  assert.notEqual(f.document.getElementById('skinThemeStylesheet'), failed);
  assert.ok(f.document.querySelector('[data-ui-theme-host]'));
});

// Function = Console Fixture
function consoleFixture(t) {
  const f = fixture(t), page = f.document.createElement('section');
  page.id = 'consolePage'; page.className = 'page';
  page.innerHTML = '<!-- Original heading --><div class="page-header"><h2>Locate PS5</h2></div>\n<div id="consoleDiscoveryCard"><input id="consoleAddress" value="192.168.0.1"></div>\n<div id="pairingCard"><button id="pairConsole">Pair</button><input id="rememberConsole" type="checkbox"></div><!-- Original footer -->';
  f.document.querySelector('.page-scroll').prepend(page);
  const children = [...page.childNodes];
  const layout = '<div id="consoleDashboard"><header data-ui-slot="console-heading"></header><div class="columns"><section data-ui-slot="console-discovery"></section><aside data-ui-slot="console-pairing"></aside></div></div>';
  return { ...f, page, children, layout };
}

test('page templates reuse live discovery and pairing controls and restore exact page children', t => {
  const f = consoleFixture(t), address = f.document.getElementById('consoleAddress');
  const pairing = f.document.getElementById('pairConsole'), remember = f.document.getElementById('rememberConsole');
  let clicks = 0; pairing.addEventListener('click', () => clicks++);
  address.value = '192.168.0.42'; remember.checked = true; address.focus();
  f.api.apply({ ...f.theme, pages: { console: f.layout } });
  assert.equal(f.document.querySelector('[data-ui-slot="console-discovery"] #consoleAddress'), address);
  assert.equal(f.document.querySelector('[data-ui-slot="console-pairing"] #pairConsole'), pairing);
  assert.equal(f.document.activeElement, address);
  assert.equal(f.document.querySelector('#consolePage'), f.page);
  pairing.click(); assert.equal(clicks, 1);
  f.api.apply({ ...f.theme, pages: { console: f.layout.replace('columns', 'new-columns') } });
  assert.equal(f.document.querySelectorAll('#consoleDashboard').length, 1);
  assert.equal(address.value, '192.168.0.42'); assert.equal(remember.checked, true);
  f.api.reset();
  assert.deepEqual([...f.page.childNodes], f.children);
  assert.equal(address.value, '192.168.0.42'); assert.equal(remember.checked, true);
  assert.equal(pairing.parentElement.id, 'pairingCard');
});

test('an omitted page heading returns when switching to a theme without a page layout', t => {
  const f = consoleFixture(t), heading = f.page.querySelector('.page-header');
  f.api.apply({ ...f.theme, pages: { console: f.layout.replace('<header data-ui-slot="console-heading"></header>', '') } });
  assert.equal(heading.isConnected, false);
  assert.ok(f.document.querySelector('#consoleDashboard'));
  f.api.apply(f.theme);
  assert.deepEqual([...f.page.childNodes], f.children);
  assert.equal(heading.isConnected, true);
  assert.equal(f.document.querySelector('[data-ui-page-host]'), null);
});

test('page templates validate all slots, IDs and markup before changing the active layout', t => {
  const f = consoleFixture(t);
  f.api.apply({ ...f.theme, pages: { console: f.layout } });
  const host = f.document.querySelector('[data-ui-theme-host]'), dashboard = f.document.getElementById('consoleDashboard');
  const invalid = [
    { console: f.layout.replace('<aside data-ui-slot="console-pairing"></aside>', '') },
    { console: f.layout + '<div data-ui-slot="console-pairing"></div>' },
    { console: f.layout + '<button onclick="bad()">Click</button>' },
    { console: f.layout + '<div id="consoleAddress"></div>' },
    { settings: f.layout },
  ];
  for (const pages of invalid) {
    assert.throws(() => f.api.apply({ ...f.theme, pages }), /Missing|repeated|Unsupported|Duplicate/);
    assert.equal(f.document.querySelector('[data-ui-theme-host]'), host);
    assert.equal(f.document.getElementById('consoleDashboard'), dashboard);
  }
  assert.throws(() => f.api.apply({ ...f.theme, layout: f.theme.layout + '<div id="consoleDashboard"></div>', pages: { console: f.layout } }), /Duplicate/);
});

test('page-only custom actions use shared commands without an outer layout', async t => {
  const f = consoleFixture(t);
  f.api.apply({ ...f.theme, layout: '', pages: { console: f.layout + '<button data-ui-action="open-library">Open saves</button>' } });
  f.document.querySelector('#consolePage [data-ui-action="open-library"]').click(); await tick();
  assert.deepEqual(f.calls, [['open-library', {}]]);
  f.document.getElementById('skinThemeStylesheet').dispatchEvent(new f.dom.window.Event('error'));
  assert.deepEqual([...f.page.childNodes], f.children);
  assert.equal(f.document.querySelector('[data-ui-page-host]'), null);
});
