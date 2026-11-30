/* Shared skin settings and presentation. */
(function expose(root, build) {
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SkinAppearance = api;
})(typeof window === 'object' ? window : globalThis, function build() {
  const { t: uiText } = typeof module === 'object' && module.exports ? require('./i18n.js') : globalThis.GarlicI18n;
  const layouts = typeof module === 'object' && module.exports ? require('./theme_layout.js') : globalThis.ThemeLayout;
  // Function Skin Controls
  function create(document, bridge, onApply) {
    const byId = (id) => document.getElementById(id);
    const select = byId('uiLayout'), status = byId('layoutStatus');
    const brand = document.querySelector('.cmp-brand');
    const classicBrand = document.querySelector('.classic-brand');
    const originalClassic = classicBrand?.cloneNode(true);
    const originalTitle = document.title;
    let image = brand.querySelector('img');
    image.style.visibility = 'hidden';
    const warningBox = byId('skinWarnings'), warningList = byId('skinWarningList');
    const compare = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
    let catalog = [], appliedColors = [], request = 0, choice = 0, saves = Promise.resolve();
    let artworkRequest = 0, artworkKey = '', catalogWarnings = [];
    const artworkWarnings = new Map(), themeWarnings = new Map();
    let themeRequest = 0, brandingKey = '';
    const layout = layouts?.create(document, {
      onAction: (action, context) => document.defaultView.GarlicUiActions?.run(action, context),
      onWarning: message => { themeWarnings.set(select.value, [message]); showWarnings(); },
    });

    // Function Skin Warnings
    function showWarnings() {
      const warnings = [...new Set([...catalogWarnings, ...[...artworkWarnings.values()].flat(), ...[...themeWarnings.values()].flat()])];
      warningList.replaceChildren(...warnings.map((message) => {
        const item = document.createElement('li'); item.textContent = message; return item;
      }));
      warningBox.hidden = !warnings.length;
      byId('skinWarningSummary').textContent = uiText`Skin warnings (${warnings.length})`;
    }

    // Function Mascot Display
    function displayMascot(skin, current, source, warnings, fallback = false) {
      if (current !== artworkRequest) return;
      const candidate = image.cloneNode(false);
      candidate.removeAttribute('src'); candidate.hidden = false;
      candidate.style.visibility = 'hidden';
      candidate.onload = () => {
        if (current === artworkRequest && image === candidate) candidate.style.visibility = 'visible';
      };
      candidate.onerror = () => {
        if (current !== artworkRequest || image !== candidate) return;
        brandingKey = '';
        if (!fallback) {
          const messages = [...warnings, `${skin.name}: mascot image could not display; using default mascot.`];
          displayMascot(skin, current, 'skins/cmp/mascot.png', messages, true);
        } else {
          candidate.onerror = null; candidate.onload = null; candidate.removeAttribute('src');
          candidate.style.visibility = 'hidden';
          artworkWarnings.set(skin.id, [...warnings, 'Default mascot image could not display.']); showWarnings();
        }
      };
      image.replaceWith(candidate); image = candidate;
      artworkWarnings.set(skin.id, warnings); showWarnings();
      candidate.src = source;
    }

    // Function Mascot Loading
    function loadMascot(skin) {
      if (!skin) {
        artworkRequest++; artworkKey = ''; image.onerror = null; image.onload = null;
        image.style.visibility = 'hidden'; image.hidden = false; image.removeAttribute('src'); return;
      }
      const key = `${skin.id}:${skin.mascotRevision || ''}`;
      if (key === artworkKey) return;
      image.onerror = null; image.onload = null; image.style.visibility = 'hidden';
      image.hidden = false; image.removeAttribute('src');
      artworkKey = key;
      const current = ++artworkRequest;
      bridge.getSkinMascot(skin.id).then((result) => {
        if (current !== artworkRequest) return;
        const fallback = !result.mascot;
        displayMascot(skin, current, result.mascot || 'skins/cmp/mascot.png', result.warnings || [], fallback);
      }).catch((error) => {
        if (current !== artworkRequest) return;
        artworkKey = '';
        displayMascot(skin, current, 'skins/cmp/mascot.png', [`${skin.name}: could not load mascot: ${error.message}`], true);
      });
    }

    // Function = Theme Branding
    function branding(skin, theme) {
      const key = theme?.revision ? JSON.stringify([skin?.id, theme.revision, theme.brandName, theme.logo]) : '';
      if (key && key === brandingKey) return;
      brandingKey = key;
      const name = theme?.brandName || skin?.name || 'Spicy Garlic';
      document.title = theme?.brandName || originalTitle;
      image.alt = theme?.logo ? `${name} logo` : `${name} mascot`;
      const title = brand.querySelector('span'); title.textContent = name;
      const subtitle = document.createElement('small'); subtitle.textContent = 'GarlicTransfer'; title.appendChild(subtitle);
      if (classicBrand && originalClassic) {
        classicBrand.replaceChildren(...Array.from(originalClassic.childNodes, node => node.cloneNode(true)));
        if (theme?.brandName || theme?.logo) {
          classicBrand.replaceChildren();
          if (theme.logo) {
            const logo = document.createElement('img');
            logo.className = 'theme-brand-logo'; logo.alt = `${name} logo`;
            logo.style.visibility = 'hidden';
            logo.onload = () => { if (logo.isConnected) logo.style.visibility = 'visible'; };
            logo.onerror = () => {
              if (!logo.isConnected) return;
              brandingKey = '';
              logo.onload = null; logo.onerror = null; logo.hidden = true; logo.removeAttribute('src');
              themeWarnings.set(skin.id, [`${name}: theme logo could not display.`]); showWarnings();
            };
            logo.src = theme.logo; classicBrand.appendChild(logo);
          }
          const text = document.createElement('strong'); text.textContent = name; classicBrand.appendChild(text);
        }
      }
      if (skin && theme?.logo) {
        const current = ++artworkRequest;
        artworkKey = `theme:${skin.id}:${skin.themeRevision || ''}`;
        displayMascot(skin, current, theme.logo, [], false);
      } else loadMascot(skin);
    }

    // Function = Theme Loading
    async function applyTheme(skin, current) {
      if (skin?.version !== 2) {
        layout?.reset(); branding(skin); onApply(Boolean(skin)); return true;
      }
      try {
        if (!layout || typeof bridge.getSkinTheme !== 'function') throw new Error('Layout themes are unavailable. Restart GarlicTransfer.');
        const theme = await bridge.getSkinTheme(skin.id);
        if (current !== themeRequest) return false;
        layout.apply({ ...theme, id: skin.id });
        themeWarnings.set(skin.id, theme.warnings || []);
        branding(skin, theme);
        onApply(theme.baseLayout === 'tree');
      } catch (error) {
        if (current !== themeRequest) return false;
        layout?.reset(); branding(skin); onApply(skin.baseLayout !== 'classic');
        themeWarnings.set(skin.id, [`${skin.name}: ${error.message}`]);
      }
      showWarnings();
      return true;
    }

    // Function Skin Colors
    function apply(id) {
      const skin = catalog.find((item) => item.id === id);
      const current = ++themeRequest;
      select.value = skin?.id || 'classic';
      document.body.dataset.skin = skin?.id || 'classic';
      for (const key of appliedColors) document.body.style.removeProperty(`--${key}`);
      appliedColors = Object.keys(skin?.colors || {});
      for (const key of appliedColors) document.body.style.setProperty(`--${key}`, skin.colors[key]);
      document.body.style.setProperty('--skin-scheme', skin?.mode || 'dark');
      themeWarnings.delete(skin?.id);
      return applyTheme(skin, current);
    }

    // Function Skin Loading
    async function reload(selected = select.value) {
      const current = ++request, selectedAtStart = choice;
      try {
        const result = await bridge.getSkins();
        if (current !== request) return;
        if (choice !== selectedAtStart) selected = select.value;
        catalog = [...result.skins].sort((a, b) => compare.compare(a.name, b.name) || compare.compare(a.id, b.id));
        catalogWarnings = result.warnings || [];
        for (const cache of [artworkWarnings, themeWarnings]) {
          for (const id of cache.keys()) if (!catalog.some((skin) => skin.id === id)) cache.delete(id);
        }
        showWarnings();
        const option = (name, value) => {
          const item = document.createElement('option'); item.textContent = name; item.value = value; return item;
        };
        // Function = Skin Groups
        const regular = catalog.filter(skin => skin.isMod !== true);
        const mods = catalog.filter(skin => skin.isMod === true);
        const groups = [option(uiText('Garlic Classic'), 'classic'), ...regular.map(skin => option(skin.name, skin.id))];
        if (mods.length) {
          const group = document.createElement('optgroup'); group.label = '--MOD--';
          group.append(...mods.map(skin => option(skin.name, skin.id))); groups.push(group);
        }
        select.replaceChildren(...groups);
        select.value = catalog.some((skin) => skin.id === selected) ? selected : 'classic';
        if (!await apply(select.value) || current !== request) return;
        const missing = selected && selected !== select.value ? uiText('Selected skin unavailable; showing Garlic Classic. ') : '';
        status.textContent = missing + uiText`${catalog.length} skins loaded. Choose a skin to save it.`;
      } catch (error) {
        if (current === request) status.textContent = uiText`Could not load skins: ${error.message}`;
      }
    }

    // Function Skin Saving
    select.addEventListener('change', () => {
      const id = select.value, revision = ++choice;
      apply(id);
      saves = saves.then(async () => {
        const settings = await bridge.getSettings();
        await bridge.saveSettings({ ...settings, uiLayout: id });
        if (revision === choice) status.textContent = uiText('Skin saved.');
      }).catch((error) => {
        if (revision === choice) status.textContent = uiText`Skin changed but could not be saved: ${error.message}`;
      });
    });
    byId('reloadSkins').addEventListener('click', () => reload());
    byId('openSkinsFolder').addEventListener('click', async () => {
      try { await bridge.openSkinsFolder(); }
      catch (error) { status.textContent = uiText`Could not open skins folder: ${error.message}`; }
    });
    return { apply, reload };
  }
  return { create };
});
