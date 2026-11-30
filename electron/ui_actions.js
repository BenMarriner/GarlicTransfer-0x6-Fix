(function expose(root, build) {
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UiActions = api;
})(typeof window === 'object' ? window : globalThis, function build() {
  // Function UI Actions
  function create({ onError = () => {} } = {}) {
    const actions = new Map();
    return {
      register(name, handler) {
        if (!/^[a-z][a-z0-9-]*$/.test(name) || typeof handler !== 'function') throw new Error('Invalid UI action.');
        actions.set(name, handler);
      },
      has(name) { return actions.has(name); },
      async run(name, context = {}) {
        try {
          const action = actions.get(name);
          if (!action) throw new Error(`Unknown UI action: ${name}`);
          return await action(context);
        } catch (error) {
          onError(error);
          return null;
        }
      },
    };
  }
  return { create };
});
