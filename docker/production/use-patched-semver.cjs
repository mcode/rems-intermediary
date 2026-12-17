const assert = require('node:assert/strict');
const { rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');

const expectedVersion = require('./package.json').overrides.snyk['global-agent'].semver;
const patchedManifest = require.resolve('semver/package.json');
assert.equal(require(patchedManifest).version, expectedVersion);

const snykRequire = createRequire(require.resolve('snyk/package.json'));
const agentManifest = snykRequire.resolve('global-agent/package.json');
const agentRequire = createRequire(agentManifest);

// npm extracts Snyk's bundled copy even when an override selects another version.
rmSync(path.join(path.dirname(agentManifest), 'node_modules', 'semver'), { recursive: true, force: true });
assert.equal(agentRequire.resolve('semver/package.json'), patchedManifest);
