// Development-only static prototype: never starts the bot or touches its data.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('../../public/', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures.js', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (req.method !== 'GET' || pathname.startsWith('/api/')) {
    res.writeHead(405).end('Prototype has no backend'); return;
  }
  const file = pathname === '/ui-stress-fixtures.js' ? fixture : path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (file !== fixture && !file.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    let body = await readFile(file);
    if (pathname === '/') body = body.toString().replace('<script src="/dashboard-auth-core.js">', '<script src="/ui-stress-fixtures.js"></script><script src="/dashboard-auth-core.js">');
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(43719, '127.0.0.1', () => console.log('UI stress prototype http://127.0.0.1:43719/?data=worst'));
