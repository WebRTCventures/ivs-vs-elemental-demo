// Serves index.html on the loopback interface only: node infra/smoke/serve.mjs  (PORT, default 8080)
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 8080);
const page = new URL('./index.html', import.meta.url);

createServer(async (req, res) => {
  if (req.method !== 'GET' || new URL(req.url ?? '/', 'http://x').pathname !== '/') {
    res.writeHead(404).end('not found\n');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await readFile(page));
})
  .on('error', (err) => {
    console.error(`serve.mjs: ${err.code === 'EADDRINUSE' ? `port ${port} is in use; try PORT=8081` : err.message}`);
    process.exit(1);
  })
  .listen(port, '127.0.0.1', () => {
    console.log(`Smoke page: http://127.0.0.1:${port}/?url=<PlaybackUrl>   (Ctrl-C to stop)`);
  });
