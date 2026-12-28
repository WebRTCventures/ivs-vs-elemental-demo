// Serves the harness page on the loopback interface only.
//   /              index.html
//   /players.js    dist/players.js (esbuild bundle of src/players.ts)
//   /players.json  the player configuration (npm run config writes it)
// npm run serve  (PORT, default 8090). The measure script and the probe call startServer(0) instead.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HARNESS = new URL('../', import.meta.url);
export const DEFAULT_CONFIG = fileURLToPath(new URL('players.json', HARNESS));

export function startServer(port = 0, configPath = DEFAULT_CONFIG): Promise<{ url: string; close(): Promise<void> }> {
  const routes: Record<string, { file: string | URL; type: string }> = {
    '/': { file: new URL('index.html', HARNESS), type: 'text/html; charset=utf-8' },
    '/players.js': { file: new URL('dist/players.js', HARNESS), type: 'text/javascript; charset=utf-8' },
    '/players.json': { file: configPath, type: 'application/json' },
  };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (req.method === 'GET' && path === '/favicon.ico') {
      res.writeHead(204).end(); // no icon, and no 404 in the page console
      return;
    }
    const route = routes[path];
    if (req.method !== 'GET' || !route) {
      res.writeHead(404).end('not found\n');
      return;
    }
    try {
      const body = await readFile(route.file);
      res.writeHead(200, { 'content-type': route.type, 'cache-control': 'no-store' }).end(body);
    } catch {
      res.writeHead(404).end('not found\n'); // no bundle yet, or no players.json: the page says which
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${actual}/`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections(); // the browser's keep-alive sockets would hold close() open
          }),
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT ?? 8090);
  startServer(port).then(
    ({ url }) => console.log(`harness page: ${url}  (Ctrl-C to stop)`),
    (err: NodeJS.ErrnoException) => {
      console.error(`server: ${err.code === 'EADDRINUSE' ? `port ${port} is in use; try PORT=8091` : err.message}`);
      process.exit(1);
    },
  );
}
