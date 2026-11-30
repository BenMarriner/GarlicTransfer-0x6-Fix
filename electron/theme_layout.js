(function expose(root, build) {
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ThemeLayout = api;
})(typeof window === 'object' ? window : globalThis, function build() {
  const slots = {
    brand: '.sidebar > .brand', navigation: '.sidebar > .nav', users: '#cmpUserPanel',
    skins: '#sidebarSkinPanel', footer: '.sidebar > .sidebar-footer',
    status: '.main > .status-bar', connection: '#cmpConnection',
    pages: '.main > .page-scroll', log: '#logDock',
  };
  const pageSlots = {
    console: {
      selector: '#consolePage',
      slots: { 'console-heading': ':scope > .page-header', 'console-discovery': '#consoleDiscoveryCard', 'console-pairing': '#pairingCard' },
      required: ['console-discovery', 'console-pairing'],
    },
  };
  const tags = new Set(['DIV', 'ASIDE', 'MAIN', 'HEADER', 'FOOTER', 'NAV', 'SECTION', 'ARTICLE',
    'SPAN', 'P', 'SMALL', 'STRONG', 'EM', 'B', 'I', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'UL', 'OL', 'LI', 'HR', 'BUTTON', 'IMG']);
  const attributes = new Set(['class', 'id', 'title', 'role', 'hidden', 'tabindex', 'type', 'disabled',
    'data-ui-slot', 'data-ui-action', 'data-ui-drop', 'src', 'alt', 'width', 'height']);

  // Function = Theme Layout
  function create(document, { onAction = () => {}, onWarning = () => {} } = {}) {
    const view = document.defaultView;
    const roots = [document.querySelector('body > .sidebar'), document.querySelector('body > .main')];
    const components = new Map();
    const pageComponents = new Map();
    const initialDisabled = new WeakMap();
    const cryptoShortcut = document.getElementById('cmpCryptoNav');
    const shortcutHidden = cryptoShortcut?.hidden;
    let host = null, stylesheet = null, revision = 0, busy = false, active = false;
    let appliedKey = '', stylesheetReady = false;
    let themeNodes = new Set();

    // Function = Layout Components
    function capture() {
      if (components.size) return;
      if (roots.some(root => !root)) throw new Error('The application layout is unavailable.');
      for (const [name, selector] of Object.entries(slots)) {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`The application component is unavailable: ${name}`);
        components.set(name, { element, marker: document.createComment(`Theme component ${name}`) });
      }
      for (const { element, marker } of components.values()) element.before(marker);
    }

    // Function = Page Components
    function capturePage(name) {
      const definition = pageSlots[name];
      if (!definition) throw new Error(`Unsupported theme page: ${name}`);
      if (!pageComponents.has(name)) {
        const element = document.querySelector(definition.selector);
        if (!element) throw new Error(`The application page is unavailable: ${name}`);
        const parts = new Map(Object.entries(definition.slots).map(([key, selector]) => [key, element.querySelector(selector)]));
        for (const key of definition.required) {
          if (!parts.get(key)) throw new Error(`The application component is unavailable: ${key}`);
        }
        pageComponents.set(name, { element, parts, children: [...element.childNodes], mount: null });
      }
      return pageComponents.get(name);
    }

    // Function = Theme Assets
    function assetUrl(value, id) {
      const url = new view.URL(value, `garlic-skin://${id}/`);
      if (url.protocol !== 'garlic-skin:' || url.hostname !== id || url.username || url.password) {
        throw new Error('Theme images must belong to the selected theme.');
      }
      return url.href;
    }

    // Function = Layout Validation
    function template(html, id, allowed, required, ids) {
      if (typeof html !== 'string') throw new Error('Theme layouts must contain HTML text.');
      const fragment = document.createElement('template');
      fragment.innerHTML = html;
      const found = new Set();
      for (const element of fragment.content.querySelectorAll('*')) {
        if (!tags.has(element.tagName)) throw new Error(`Unsupported theme element: ${element.tagName.toLowerCase()}`);
        for (const attribute of element.attributes) {
          if (!attributes.has(attribute.name) && !attribute.name.startsWith('aria-')) {
            throw new Error(`Unsupported theme attribute: ${attribute.name}`);
          }
        }
        if (element.id) {
          const existing = document.getElementById(element.id);
          if (element.id === 'skinThemeStylesheet' || ids.has(element.id) || (existing && !themeNodes.has(existing))) {
            throw new Error(`Duplicate theme element ID: ${element.id}`);
          }
          ids.add(element.id);
        }
        if (element.hasAttribute('src')) {
          if (element.tagName !== 'IMG') throw new Error('Only theme images can have a source.');
          element.src = assetUrl(element.getAttribute('src'), id);
        }
        if (element.tagName === 'BUTTON') element.type = 'button';
        if (element.hasAttribute('data-ui-slot')) {
          const name = element.getAttribute('data-ui-slot');
          if (!allowed.has(name) || found.has(name)) throw new Error(`Invalid or repeated theme component: ${name}`);
          if (element.children.length || element.textContent.trim()) throw new Error(`Theme component placeholders must be empty: ${name}`);
          found.add(name);
        }
      }
      for (const name of required) if (!found.has(name)) throw new Error(`Missing theme component: ${name}`);
      return fragment.content;
    }

    // Function = Layout Actions
    function controlsBusy() {
      for (const button of document.querySelectorAll('[data-ui-action]')) {
        const action = button.getAttribute('data-ui-action');
        const navigation = action.startsWith('open-') || action === 'view-log';
        if (!initialDisabled.has(button)) initialDisabled.set(button, button.hasAttribute('disabled'));
        button.disabled = initialDisabled.get(button) || (busy && !navigation);
      }
    }
    function perform(button, context = {}) {
      const action = button.getAttribute('data-ui-action');
      if (button.disabled || !action) return;
      Promise.resolve().then(() => onAction(action, context)).catch(error => onWarning(error.message));
    }
    function themed(button) {
      return host?.contains(button) || [...pageComponents.values()].some(page => page.mount?.contains(button))
        || button.closest('[data-layout-theme-only]');
    }
    document.addEventListener('click', event => {
      const button = event.target.closest?.('[data-ui-action]');
      if (!button || !themed(button)) return;
      event.preventDefault();
      perform(button);
    });
    document.addEventListener('dragover', event => {
      const button = event.target.closest?.('[data-ui-action][data-ui-drop]');
      if (!button || !active || !themed(button)) return;
      if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
      event.preventDefault(); event.stopPropagation();
      event.dataTransfer.dropEffect = button.disabled ? 'none' : 'copy';
    });
    document.addEventListener('drop', event => {
      const button = event.target.closest?.('[data-ui-action][data-ui-drop]');
      if (!button || !active || !themed(button)) return;
      event.preventDefault(); event.stopPropagation();
      const files = Array.from(event.dataTransfer?.files || []);
      if (files.length !== 1 || typeof files[0].path !== 'string' || !files[0].path.trim()) {
        onWarning('Drop one local save folder or file from your file manager.'); return;
      }
      perform(button, { path: files[0].path });
    });
    document.addEventListener('garlic-ui-busy', event => {
      busy = Boolean(event.detail?.busy); controlsBusy();
    });

    // Function = Restore Layout
    function restore(keepOptional = false) {
      appliedKey = ''; stylesheetReady = false;
      if (stylesheet) {
        stylesheet.onload = null; stylesheet.onerror = null; stylesheet.remove(); stylesheet = null;
      }
      for (const page of pageComponents.values()) {
        if (page.mount) page.element.replaceChildren(...page.children);
        page.mount = null;
      }
      for (const { element, marker } of components.values()) {
        if (marker.parentNode) marker.after(element);
      }
      for (const root of roots) if (root) root.hidden = false;
      host?.remove(); host = null;
      themeNodes.clear();
      delete document.body.dataset.themeLayout;
      if (cryptoShortcut) cryptoShortcut.hidden = shortcutHidden;
      if (!keepOptional) for (const element of document.querySelectorAll('[data-layout-theme-only]')) element.hidden = true;
    }
    function changed() {
      document.dispatchEvent(new view.CustomEvent('theme-layout-changed', { detail: { active } }));
    }
    function reset() {
      const focused = document.activeElement;
      revision++;
      restore(); active = false; changed();
      if (focused?.isConnected && !focused.closest('[hidden]')) focused.focus({ preventScroll: true });
    }

    // Function = Current Layout
    function themeKey(theme) {
      return typeof theme.revision === 'string' && theme.revision
        ? JSON.stringify([theme.id, theme.revision, theme.layout || '', theme.pages || {}, theme.stylesheet || '']) : '';
    }
    function isCurrent(theme) {
      const key = themeKey(theme);
      return Boolean(active && key && key === appliedKey && stylesheetReady
        && (!host || host.isConnected) && (!stylesheet || stylesheet.isConnected));
    }

    // Function = Apply Layout
    function apply(theme) {
      if (isCurrent(theme)) return true;
      capture();
      const ids = new Set();
      const content = theme.layout ? template(theme.layout, theme.id, components, components.keys(), ids) : null;
      const pages = [];
      if (theme.pages && (typeof theme.pages !== 'object' || Array.isArray(theme.pages))) throw new Error('Theme pages must be an object.');
      for (const [name, html] of Object.entries(theme.pages || {})) {
        const page = capturePage(name), definition = pageSlots[name];
        const fragment = template(html, theme.id, page.parts, definition.required, ids);
        for (const placeholder of fragment.querySelectorAll('[data-ui-slot]')) {
          if (!page.parts.get(placeholder.getAttribute('data-ui-slot'))) throw new Error('The application page heading is unavailable.');
        }
        pages.push({ name, page, fragment });
      }
      const source = theme.stylesheet ? assetUrl(theme.stylesheet, theme.id) : '';
      const current = ++revision, focused = document.activeElement;
      restore(true);
      themeNodes = new Set([...(content?.querySelectorAll('*') || []), ...pages.flatMap(page => [...page.fragment.querySelectorAll('*')])]);
      if (content) {
        host = document.createElement('div'); host.setAttribute('data-ui-theme-host', '');
        host.style.cssText = 'display:flex;flex:1;min-width:0;min-height:0;width:100%;height:100vh;';
        host.append(content);
        for (const placeholder of host.querySelectorAll('[data-ui-slot]')) {
          placeholder.append(components.get(placeholder.getAttribute('data-ui-slot')).element);
        }
        for (const root of roots) root.hidden = true;
        document.body.prepend(host);
      }
      for (const { name, page, fragment } of pages) {
        const mount = document.createElement('div'); mount.dataset.uiPageHost = name; mount.append(fragment);
        for (const placeholder of mount.querySelectorAll('[data-ui-slot]')) {
          placeholder.append(page.parts.get(placeholder.getAttribute('data-ui-slot')));
        }
        page.element.replaceChildren(mount); page.mount = mount;
      }
      document.body.dataset.themeLayout = theme.id;
      for (const element of document.querySelectorAll('[data-layout-theme-only]')) {
        if (!element.classList.contains('page')) element.hidden = false;
      }
      if (cryptoShortcut) cryptoShortcut.hidden = true;
      active = true; controlsBusy(); changed();
      appliedKey = themeKey(theme); stylesheetReady = !source;
      if (focused?.isConnected && !focused.closest('[hidden]')) focused.focus({ preventScroll: true });
      if (source) {
        const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = source;
        link.id = 'skinThemeStylesheet'; stylesheet = link;
        link.onload = () => {
          if (current === revision && stylesheet === link) stylesheetReady = true;
        };
        link.onerror = () => {
          if (current !== revision || stylesheet !== link) return;
          reset(); onWarning('The theme stylesheet could not load. The default layout is displayed.');
        };
        document.head.append(link);
      }
      return true;
    }
    return { apply, reset, isCurrent, setBusy(value) { busy = Boolean(value); controlsBusy(); } };
  }
  return { create };
});
