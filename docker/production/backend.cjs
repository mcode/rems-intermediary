const path = require('node:path');
const config = require('./dist/config.js').default;

// FHIR server core resolves service modules dynamically at startup.
config.fhirServerConfig.profiles.guidanceresponse.service = path.join(__dirname, 'dist/services/guidanceresponse.service.js');

require('./dist/main.js').default().catch(error => {
  console.error(error);
  process.exit(1);
});
