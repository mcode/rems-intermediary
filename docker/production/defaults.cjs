const { readFileSync, writeFileSync } = require('node:fs');

// Runtime environment variables override these non-credential defaults.
const settings = new Set([
  'AUTH_SERVER_URI', 'HTTPS_CERT_PATH', 'HTTPS_KEY_PATH', 'LOGGING_LEVEL', 'MONGO_DB_NAME',
  'PORT', 'SMART_ENDPOINT', 'USE_HTTPS', 'WHITELIST', 'VITE_REALM', 'VITE_AUTH',
  'FRONTEND_VITE_AUTH', 'VITE_CLIENT', 'VITE_SCOPE_ID', 'REMS_ADMIN_HOOK_PATH',
  'REMS_ADMIN_FHIR_PATH', 'REMS_ADMIN_NCPDP_PATH', 'FRONTEND_PORT', 'BACKEND_API_BASE',
  'EHR_URL', 'EHR_BASE_URL', 'DIRECTORY_SERVICE_URL', 'DIRECTORY_API_PATH',
  'DIRECTORY_SPL_PATH', 'SPL_ZIP_FILE_NAME', 'NCPDP_SCRIPT_FORWARD_URL', 'PPA_PHARMACY_ENDPOINTS',
]);

const defaults = readFileSync('.env', 'utf8').split(/\r?\n/)
  .filter(line => settings.has(line.match(/^\s*(\w+)\s*=/)?.[1]));
writeFileSync('production.env', [...defaults, 'MONGO_URL=mongodb://localhost:27017', ''].join('\n'));
