const test = require('node:test');
const assert = require('node:assert/strict');
const { registerSkinScheme, registerSkinHandler } = require('../electron/skin_protocol.cjs');

test('skin assets use a standard scheme with explicit content-policy enforcement', () => {
  let schemes;
  registerSkinScheme({ registerSchemesAsPrivileged: value => { schemes = value; } });
  assert.equal(schemes[0].scheme, 'garlic-skin');
  assert.equal(schemes[0].privileges.standard, true);
  assert.equal(schemes[0].privileges.bypassCSP, undefined);
});

test('the skin handler serves checked assets and supports font CORS and HEAD requests', async () => {
  let handler;
  const urls = [];
  registerSkinHandler({ handle: (scheme, value) => {
    assert.equal(scheme, 'garlic-skin');
    handler = value;
  } }, url => { urls.push(url); return { data: Buffer.from('body { color: red; }'), mimeType: 'text/css' }; });
  const url = 'garlic-skin://ext-ebt/theme.css';
  const response = handler({ method: 'GET', url });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/css');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(await response.text(), 'body { color: red; }');
  assert.equal(await handler({ method: 'HEAD', url }).text(), '');
  assert.deepEqual(urls, [url, url]);
  assert.equal(handler({ method: 'POST', url }).status, 405);
  assert.equal(urls.length, 2);
});

test('invalid skin assets return a bounded error without exposing file-system paths', async () => {
  let handler;
  registerSkinHandler({ handle: (_scheme, value) => { handler = value; } }, () => {
    throw new Error('private folder path');
  });
  const response = handler({ method: 'GET', url: 'garlic-skin://ext-ebt/../private' });
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'Skin asset unavailable');
  assert.equal(await handler({ method: 'HEAD', url: 'garlic-skin://ext-ebt/missing.css' }).text(), '');
});
