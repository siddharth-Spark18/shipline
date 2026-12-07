// The fixture's dev server (config.yml commands.dev, run from the Preview tab by scripts/a11y.mjs): prints its URL like a
// real dev tool and serves one small page on $PORT.
import http from 'node:http';

const port = Number(process.env.PORT) || 0;
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end('<!doctype html><html lang="en"><head><title>Fixture app</title></head><body><main><h1>Fixture app</h1><p>Hello from the dev server.</p></main></body></html>');
});
server.listen(port, '127.0.0.1', () => {
  console.log(`  VITE ready\n\n  Local:   http://localhost:${server.address().port}/`);
});
