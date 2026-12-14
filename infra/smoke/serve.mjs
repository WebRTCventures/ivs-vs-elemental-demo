// Serves the smoke-test pages on the loopback interface only: node infra/smoke/serve.mjs  (PORT, default 8080)
//   /          index.html: IVS Web Player SDK (path A)
//   /hls.html  hls.html:   hls.js (paths B and C)
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 8080);
const pages = {
  '/': new URL('./index.html', import.meta.url),
  '/hls.html': new URL('./hls.html', import.meta.url),
};

createServer(async (req, res) => {
  const page = pages[new URL(req.url ?? '/', 'http://x').pathname];
  if (req.method !== 'GET' || !page) {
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
    console.log(`IVS smoke page:    http://127.0.0.1:${port}/?url=<PlaybackUrl>`);
    console.log(`hls.js smoke page: http://127.0.0.1:${port}/hls.html?url=<LlPlaybackUrl>&mode=ll  (or ?url=<StdPlaybackUrl>)`);
    console.log('Ctrl-C to stop');
  });
