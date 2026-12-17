const backendProtocol = process.env.USE_HTTPS === 'true' ? 'https' : 'http';
const endpoints = [
  `http://127.0.0.1:${process.env.FRONTEND_PORT || 9080}/`,
  `${backendProtocol}://127.0.0.1:${process.env.PORT || 3003}/cds-services`,
];

Promise.all(endpoints.map(async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
})).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
