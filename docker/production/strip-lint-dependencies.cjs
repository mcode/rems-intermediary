const { rmSync } = require('node:fs');
const path = require('node:path');

// FHIR server core declares its lint tooling and an unused glob as production dependencies.
// Removing rimraf also removes the second glob copy nested under it.
const lintPaths = [
  '.bin/eslint',
  '.bin/rimraf',
  '@projecttacoma/node-fhir-server-core/node_modules/glob',
  'eslint',
  'file-entry-cache',
  'flat-cache',
  'flatted',
  'json-buffer',
  'keyv',
  'rimraf',
];

for (const entry of lintPaths) {
  rmSync(path.join(__dirname, 'node_modules', entry), { recursive: true, force: true });
}
