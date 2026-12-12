'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { handle, serveMedia, serveThumb } = require('./src/api');
const { sendJson } = require('./src/util');

const PORT = Number(process.env.PORT) || 17820;
const PUBLIC = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png'
};

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end('Not found');
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache'
  });
  res.end(body);
}

function start(port = PORT) {
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://localhost');
      if (u.pathname.startsWith('/api/')) return await handle(req, res, u);
      if (u.pathname === '/media') return serveMedia(res, u);
      if (u.pathname === '/thumb') return serveThumb(res, u);
      if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
      return serveStatic(res, u.pathname);
    } catch (e) {
      console.error(e);
      return sendJson(res, 500, { error: e.message || '服务器内部错误' });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      console.log(`IceDay v0.33 已启动: http://127.0.0.1:${actual}`);
      resolve({ port: actual, server });
    });
  });
}

if (require.main === module) start().catch(e => { console.error(e); process.exit(1); });
module.exports = { start };
