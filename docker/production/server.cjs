const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const path = require('node:path');

const requireFromFhirServer = createRequire(require.resolve('@projecttacoma/node-fhir-server-core/package.json'));
const express = requireFromFhirServer('express');
const frontendPort = Number(process.env.FRONTEND_PORT || 9080);
const settings = Object.fromEntries([
  'BACKEND_API_BASE', 'FRONTEND_VITE_AUTH', 'VITE_REALM', 'VITE_CLIENT',
].map(key => [key, process.env[key]]));

const app = express();
app.disable('x-powered-by');
app.get('/runtime-config.js', (_request, response) => {
  response.set('Cache-Control', 'no-store').type('application/javascript')
    .send(`globalThis.REMS_INTERMEDIARY_CONFIG = ${JSON.stringify(settings)};\n`);
});
app.use(express.static(path.join(__dirname, 'frontend/dist')));

const server = app.listen(frontendPort, '0.0.0.0', () => {
  console.log(`REMS Intermediary frontend listening on port ${frontendPort}`);
});
const backend = spawn(process.execPath, [path.join(__dirname, 'backend.cjs')], { stdio: 'inherit' });

let stopping = false;
function stop(signal) {
  stopping = true;
  server.close();
  backend.kill(signal);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => stop(signal));
}
server.on('error', error => {
  console.error(error);
  process.exitCode = 1;
  stop('SIGTERM');
});
backend.on('error', error => {
  console.error(error);
  process.exitCode = 1;
  server.close();
});
backend.on('exit', code => {
  if (!stopping) {
    process.exitCode = code || 1;
    server.close();
  }
});
