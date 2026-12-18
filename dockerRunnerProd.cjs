const { createRequire } = require('node:module');
const path = require('node:path');

require('dotenv').config();

const backendPort = Number(process.env.PORT || 3003);
const frontendPort = Number(process.env.FRONTEND_PORT || 9080);

async function healthcheck() {
  await Promise.all([backendPort, frontendPort].map(async port => {
    const url = `http://localhost:${port}/`;
    const response = await fetch(url, { method: 'HEAD' });
    if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  }));
}

function fail(error) {
  console.error(error);
  process.exit(1);
}

function start() {
  const config = require('./dist/config.js').default;
  // FHIR Core loads the service dynamically, so production points it at the compiled file.
  config.fhirServerConfig.profiles.guidanceresponse.service =
    path.join(__dirname, 'dist/services/guidanceresponse.service.js');

  const requireFromFhir = createRequire(require.resolve('@projecttacoma/node-fhir-server-core/package.json'));
  const express = requireFromFhir('express');
  const ui = express();
  const frontend = path.join(__dirname, 'frontend/dist');
  const settings = Object.fromEntries(
    ['BACKEND_API_BASE', 'FRONTEND_VITE_AUTH', 'VITE_REALM', 'VITE_CLIENT']
      .map(name => [name, process.env[name]])
  );

  ui.disable('x-powered-by');
  ui.get('/runtime-config.js', (_request, response) => {
    response.set('Cache-Control', 'no-store').type('application/javascript')
      .send(`globalThis.REMS_INTERMEDIARY_CONFIG = ${JSON.stringify(settings)};\n`);
  });
  ui.use(express.static(frontend));
  ui.get(/.*/, (request, response, next) => {
    if (path.extname(request.path)) return next();
    return response.sendFile(path.join(frontend, 'index.html'));
  });
  ui.listen(frontendPort, '0.0.0.0').once('error', fail);

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => process.exit(0));
  }

  require('./dist/main.js').default().catch(fail);
}

if (process.argv[2] === 'healthcheck') {
  healthcheck().catch(fail);
} else {
  start();
}
