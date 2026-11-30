const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { create } = require('../electron/skin_appearance.js');
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Function Skin Testing
async function setup(t, getSkinMascot = async (id) => ({ mascot: `data:image/png;base64,${id}`, warnings: [] })) {
  const dom = new JSDOM('<div class="cmp-brand"><img alt="Onion"><span>Onion</span></div><select id="uiLayout"></select><p id="layoutStatus"></p><details id="skinWarnings"><summary id="skinWarningSummary"></summary><ul id="skinWarningList"></ul></details><button id="reloadSkins"></button><button id="openSkinsFolder"></button>');
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const bridge = {
    getSkins: async () => ({ skins: ['alpha', 'beta'].map((id) => ({ id, name: id, mode: 'dark', colors: {}, mascotRevision: '1' })), warnings: [] }),
    getSkinMascot,
    getSettings: async () => ({}), saveSettings: async () => {}, openSkinsFolder: async () => {},
  };
  const api = create(document, bridge, () => {});
  await api.reload('alpha'); await tick();
  return { api, bridge, document, dom, image: () => document.querySelector('.cmp-brand img'), warnings: () => document.getElementById('skinWarningList').textContent };
}

test('a PNG decode error displays bundled fallback and a separate warning', async (t) => {
  const app = await setup(t);
  const corrupt = app.image();
  corrupt.dispatchEvent(new app.dom.window.Event('error'));
  assert.notEqual(app.image(), corrupt);
  assert.equal(app.image().getAttribute('src'), 'skins/cmp/mascot.png');
  assert.ok(app.warnings().includes('alpha: mascot image could not display'));
  assert.equal(app.document.getElementById('skinWarnings').hidden, false);
  assert.equal(app.image().style.visibility, 'hidden');
  app.image().dispatchEvent(new app.dom.window.Event('load'));
  assert.equal(app.image().style.visibility, 'visible');
});

test('a failed bundled fallback stops retrying and hides the broken image', async (t) => {
  const app = await setup(t);
  app.image().dispatchEvent(new app.dom.window.Event('error'));
  const fallback = app.image();
  fallback.dispatchEvent(new app.dom.window.Event('error'));
  assert.equal(app.image(), fallback);
  assert.equal(fallback.getAttribute('src'), null);
  assert.equal(fallback.hidden, false);
  assert.equal(fallback.style.visibility, 'hidden');
  assert.ok(app.warnings().includes('Default mascot image could not display.'));
  const warning = app.warnings();
  fallback.dispatchEvent(new app.dom.window.Event('error'));
  assert.equal(app.image(), fallback);
  assert.equal(app.warnings(), warning);
});

test('stale decode errors cannot replace a newly selected mascot', async (t) => {
  const app = await setup(t);
  const old = app.image(), failOld = old.onerror;
  app.api.apply('beta'); await tick();
  const latest = app.image();
  failOld();
  assert.equal(app.image(), latest);
  assert.equal(latest.getAttribute('src'), 'data:image/png;base64,beta');
  assert.ok(!app.warnings().includes('could not display'));
});

test('classic cancels image failure callbacks and loads no new mascot', async (t) => {
  const calls = [];
  const app = await setup(t, async (id) => { calls.push(id); return { mascot: `data:image/png;base64,${id}`, warnings: [] }; });
  const old = app.image(), failOld = old.onerror;
  app.api.apply('classic');
  failOld();
  await app.api.reload('classic'); await tick();
  assert.deepEqual(calls, ['alpha']);
  assert.equal(app.image().getAttribute('src'), null);
  assert.ok(!app.warnings().includes('could not display'));
});

test('stale mascot requests cannot overwrite the latest selected image', async (t) => {
  const app = await setup(t);
  const requests = [];
  app.bridge.getSkinMascot = (id) => new Promise((resolve) => requests.push({ id, resolve }));
  app.api.apply('beta'); app.api.apply('alpha');
  requests[1].resolve({ mascot: 'data:image/png;base64,newest', warnings: [] }); await tick();
  requests[0].resolve({ mascot: 'data:image/png;base64,obsolete', warnings: ['Old failure'] }); await tick();
  assert.equal(app.image().getAttribute('src'), 'data:image/png;base64,newest');
  assert.ok(!app.warnings().includes('Old failure'));
});


test('mascot space stays reserved while pending and displays only after load', async (t) => {
  const app = await setup(t);
  const first = app.image();
  assert.equal(first.hidden, false);
  assert.equal(first.style.visibility, 'hidden');
  first.dispatchEvent(new app.dom.window.Event('load'));
  assert.equal(first.style.visibility, 'visible');
  await app.api.reload('alpha'); await tick();
  assert.equal(app.image(), first);
  assert.equal(first.style.visibility, 'visible');
  let finish;
  app.bridge.getSkinMascot = () => new Promise((resolve) => { finish = resolve; });
  app.api.apply('beta');
  assert.equal(app.image().hidden, false);
  assert.equal(app.image().style.visibility, 'hidden');
  finish({ mascot: 'data:image/png;base64,beta', warnings: [] }); await tick();
  const second = app.image();
  assert.equal(second.style.visibility, 'hidden');
  second.dispatchEvent(new app.dom.window.Event('load'));
  assert.equal(second.style.visibility, 'visible');
});

test('stale load events cannot reveal pending or Classic mascots', async (t) => {
  const app = await setup(t);
  const old = app.image(), loadedOld = old.onload;
  app.api.apply('beta'); await tick();
  loadedOld();
  assert.equal(app.image().style.visibility, 'hidden');
  const current = app.image(), loadedCurrent = current.onload;
  app.api.apply('classic'); loadedCurrent();
  assert.equal(current.style.visibility, 'hidden');
  assert.equal(current.getAttribute('src'), null);
});

// Function = Layout Skin Fixture
async function advanced(t) {
  const fs = require('node:fs'), path = require('node:path');
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../electron/index.html'), 'utf8'), { url: 'file:///app/electron/index.html' });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const layout = '<div class="custom-layout">' + ['brand', 'navigation', 'users', 'skins', 'footer', 'status', 'connection', 'pages', 'log']
    .map(name => `<div data-ui-slot="${name}"></div>`).join('') + '</div>';
  const bridge = {
    getSkins: async () => ({ skins: [
      { id: 'alpha', name: 'Alpha', mode: 'dark', colors: {} },
      { id: 'ext-ebt', name: 'EBT', version: 2, baseLayout: 'classic', mode: 'dark', colors: { primary: '#aa1122' } },
    ], warnings: [] }),
    getSkinMascot: async id => ({ mascot: `data:image/png;base64,${id}`, warnings: [] }),
    getSkinTheme: async () => ({ layout, stylesheet: 'garlic-skin://ext-ebt/theme.css?v=1', baseLayout: 'classic', brandName: 'EBT', logo: 'garlic-skin://ext-ebt/logo.svg?v=1', warnings: [] }),
    getSettings: async () => ({}), saveSettings: async () => {}, openSkinsFolder: async () => {},
  };
  const modes = [], api = create(document, bridge, value => modes.push(value));
  await api.reload('alpha'); await tick();
  return { dom, document, bridge, modes, api };
}

test('v2 applies the shared layout and branding, then a v1 skin restores the original structure', async t => {
  const f = await advanced(t);
  const title = f.document.title;
  const settings = f.document.getElementById('settingsPage');
  await f.api.apply('ext-ebt');
  assert.equal(f.modes.at(-1), false);
  assert.equal(f.document.querySelector('[data-ui-theme-host] #settingsPage'), settings);
  assert.equal(f.document.body.style.getPropertyValue('--primary'), '#aa1122');
  assert.equal(f.document.querySelector('.classic-brand strong').textContent, 'EBT');
  assert.equal(f.document.title, 'EBT');
  const logo = f.document.querySelector('.theme-brand-logo');
  assert.equal(logo.style.visibility, 'hidden');
  logo.dispatchEvent(new f.dom.window.Event('load'));
  assert.equal(logo.style.visibility, 'visible');
  await f.api.apply('alpha');
  assert.equal(f.modes.at(-1), true);
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), null);
  assert.equal(f.document.querySelector('.classic-brand').textContent, 'GarlicTransfer');
  assert.equal(f.document.title, title);
  assert.equal(f.document.querySelector('.main #settingsPage'), settings);
});

test('a stale layout response cannot replace a newly selected v1 skin', async t => {
  const f = await advanced(t);
  let finish;
  f.bridge.getSkinTheme = () => new Promise(resolve => { finish = resolve; });
  const pending = f.api.apply('ext-ebt');
  await f.api.apply('alpha');
  finish({ layout: '<script>throw new Error("old")</script>', baseLayout: 'classic' });
  await pending;
  assert.equal(f.document.body.dataset.skin, 'alpha');
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), null);
  assert.equal(f.modes.at(-1), true);
  assert.ok(!f.document.getElementById('skinWarningList').textContent.includes('script'));
});

test('an invalid v2 layout falls back with a warning while its appearance remains usable', async t => {
  const f = await advanced(t);
  f.bridge.getSkinTheme = async () => ({ layout: '<main>Missing components</main>', baseLayout: 'classic', warnings: [] });
  await f.api.apply('ext-ebt');
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), null);
  assert.equal(f.document.querySelector('body > .sidebar').hidden, false);
  assert.equal(f.document.getElementById('uiLayout').value, 'ext-ebt');
  assert.equal(f.document.body.style.getPropertyValue('--primary'), '#aa1122');
  assert.match(f.document.getElementById('skinWarningList').textContent, /Missing theme component/);
});

test('a failed logo hides its image and leaves the theme brand text available', async t => {
  const f = await advanced(t);
  await f.api.apply('ext-ebt');
  const logo = f.document.querySelector('.theme-brand-logo');
  logo.dispatchEvent(new f.dom.window.Event('error'));
  assert.equal(logo.hidden, true);
  assert.equal(logo.getAttribute('src'), null);
  assert.equal(f.document.querySelector('.classic-brand strong').textContent, 'EBT');
  assert.match(f.document.getElementById('skinWarningList').textContent, /theme logo could not display/);
});

test('a first layout selection retains a busy operation that started under a v1 skin', async t => {
  const f = await advanced(t);
  f.document.dispatchEvent(new f.dom.window.CustomEvent('garlic-ui-busy', { detail: { busy: true } }));
  await f.api.apply('ext-ebt');
  const decrypt = f.document.querySelector('#cryptoPage [data-ui-action="decrypt-save"]');
  assert.equal(decrypt.disabled, true);
  f.document.dispatchEvent(new f.dom.window.CustomEvent('garlic-ui-busy', { detail: { busy: false } }));
  assert.equal(decrypt.disabled, false);
});

test('an optional page template passes through skin loading and restores on v1 selection', async t => {
  const f = await advanced(t), theme = await f.bridge.getSkinTheme();
  const card = f.document.getElementById('consoleDiscoveryCard');
  const original = [...f.document.getElementById('consolePage').childNodes];
  f.bridge.getSkinTheme = async () => ({ ...theme, pages: { console: '<div class="discovery-columns"><main data-ui-slot="console-discovery"></main><aside data-ui-slot="console-pairing"></aside></div>' } });
  await f.api.apply('ext-ebt');
  assert.equal(f.document.querySelector('.discovery-columns #consoleDiscoveryCard'), card);
  await f.api.apply('alpha');
  assert.deepEqual([...f.document.getElementById('consolePage').childNodes], original);
});

test('design mods sort beneath a nonselectable MOD group without changing saved skin IDs', async t => {
  const f = await advanced(t), saved = [];
  const result = { skins: [
    { id: 'zulu', name: 'Zulu', mode: 'dark', colors: {} },
    { id: 'ext-zmod', name: 'Zulu Mod', version: 2, isMod: true, mode: 'dark', colors: {} },
    { id: 'palette', name: 'Palette', version: 2, isMod: false, mode: 'dark', colors: {} },
    { id: 'alpha', name: 'Alpha', mode: 'dark', colors: {} },
    { id: 'ext-ebt', name: 'EBT', version: 2, isMod: true, mode: 'dark', colors: {} },
  ], warnings: [] };
  f.bridge.getSkins = async () => result;
  f.bridge.getSettings = async () => ({ preserved: 42 });
  f.bridge.saveSettings = async settings => { saved.push(settings); };
  await f.api.reload('ext-ebt');
  const select = f.document.getElementById('uiLayout');
  assert.deepEqual([...select.children].map(node => node.tagName), ['OPTION', 'OPTION', 'OPTION', 'OPTION', 'OPTGROUP']);
  assert.deepEqual([...select.querySelectorAll(':scope > option')].map(option => option.textContent), ['Garlic Classic', 'Alpha', 'Palette', 'Zulu']);
  const mods = select.querySelector('optgroup');
  assert.equal(mods.label, '--MOD--');
  assert.deepEqual([...mods.children].map(option => option.textContent), ['EBT', 'Zulu Mod']);
  assert.equal([...select.options].some(option => option.value === '--MOD--'), false);
  assert.equal(select.value, 'ext-ebt');
  select.value = 'alpha'; select.dispatchEvent(new f.dom.window.Event('change'));
  await tick(); await tick();
  assert.deepEqual(saved, [{ preserved: 42, uiLayout: 'alpha' }]);
  await f.api.reload('ext-ebt');
  assert.equal(select.value, 'ext-ebt');
  f.bridge.getSkins = async () => ({ skins: result.skins.filter(skin => skin.isMod !== true), warnings: [] });
  await f.api.reload('alpha');
  assert.equal(select.querySelector('optgroup'), null);
  assert.equal(select.value, 'alpha');
});

test('unchanged MOD reload preserves the shell, logo and scroll, and failed assets retry', async t => {
  const f = await advanced(t), initial = { ...await f.bridge.getSkinTheme(), revision: 'first' };
  let theme = initial;
  f.bridge.getSkinTheme = async () => theme;
  await f.api.apply('ext-ebt');
  const host = f.document.querySelector('[data-ui-theme-host]');
  const pane = f.document.querySelector('.custom-layout'); pane.scrollTop = 123;
  const logo = f.document.querySelector('.theme-brand-logo');
  const mascot = f.document.querySelector('.cmp-brand img');
  const link = f.document.getElementById('skinThemeStylesheet');
  link.dispatchEvent(new f.dom.window.Event('load'));
  logo.dispatchEvent(new f.dom.window.Event('load'));
  mascot.dispatchEvent(new f.dom.window.Event('load'));
  await f.api.reload('ext-ebt');
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), host);
  assert.equal(f.document.querySelector('.custom-layout'), pane);
  assert.equal(pane.scrollTop, 123);
  assert.equal(f.document.querySelector('.theme-brand-logo'), logo);
  assert.equal(f.document.querySelector('.cmp-brand img'), mascot);
  assert.equal(logo.style.visibility, 'visible');
  assert.equal(mascot.style.visibility, 'visible');
  logo.dispatchEvent(new f.dom.window.Event('error'));
  await f.api.reload('ext-ebt');
  assert.equal(f.document.querySelector('[data-ui-theme-host]'), host, 'A logo retry need not remount working controls');
  assert.notEqual(f.document.querySelector('.theme-brand-logo'), logo);
  link.dispatchEvent(new f.dom.window.Event('error'));
  await f.api.reload('ext-ebt');
  assert.notEqual(f.document.getElementById('skinThemeStylesheet'), link);
  assert.ok(f.document.querySelector('[data-ui-theme-host]'));
  const current = f.document.querySelector('[data-ui-theme-host]');
  theme = { ...initial, revision: 'changed' };
  await f.api.reload('ext-ebt');
  assert.notEqual(f.document.querySelector('[data-ui-theme-host]'), current);
});
