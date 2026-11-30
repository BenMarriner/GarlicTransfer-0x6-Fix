// Function = Register Skin Scheme
function registerSkinScheme(protocol) {
  protocol?.registerSchemesAsPrivileged([{
    scheme: 'garlic-skin',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  }]);
}

// Function = Serve Skin Assets
function registerSkinHandler(protocol, readAsset) {
  protocol?.handle('garlic-skin', request => {
    const headers = {
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src garlic-skin: data:",
    };
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response('Method unavailable', { status: 405, headers });
    }
    try {
      const { data, mimeType } = readAsset(request.url);
      return new Response(request.method === 'HEAD' ? null : data, {
        headers: { ...headers, 'Content-Type': mimeType },
      });
    } catch {
      return new Response(request.method === 'HEAD' ? null : 'Skin asset unavailable', { status: 404, headers });
    }
  });
}

module.exports = { registerSkinScheme, registerSkinHandler };
