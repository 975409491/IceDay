'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { handle, serveMedia, serveThumb } = require('./src/api');
const { sendJson, isUnder } = require('./src/util');

/* 服务只监听 127.0.0.1，但浏览器里任意网页都能向本机端口发请求（CSRF / DNS rebinding），
 * 而本服务能删除、移动磁盘上的漫画文件夹。这里统一拦住：
 * Host 必须是本机回环（防恶意域名 rebinding 到 127.0.0.1）；
 * 带 Origin / Sec-Fetch-Site 的浏览器请求必须是同源（或用户直接打开），null / 跨站一律拒绝。
 * 桌面端与浏览器模式都是 http://127.0.0.1:port 同源访问，主进程 Node fetch 不带这些头，均不受影响。 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
function hostOf(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('[')) { const i = s.indexOf(']'); return i < 0 ? s : s.slice(0, i + 1); }
  return s.split(':')[0];
}
function isLocalRequest(req) {
  if (!LOCAL_HOSTS.has(hostOf(req.headers.host))) return false;
  const origin = req.headers.origin;
  if (origin) {
    if (origin === 'null') return false;
    try { if (!LOCAL_HOSTS.has(new URL(origin).hostname.toLowerCase())) return false; } catch (_) { return false; }
  }
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site && !['same-origin', 'none'].includes(site)) return false;
  return true;
}

const PORT = Number(process.env.PORT) || 17820;
const PUBLIC = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png'
};

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  try { rel = decodeURIComponent(rel); } catch (_) { res.writeHead(400); return res.end('Bad request'); }
  const file = path.join(PUBLIC, rel);
  // 必须用「位于 public 之内」判断，不能用 startsWith：/..%2fpublic-secret 之类会拼出同前缀的兄弟目录。
  if (!isUnder(file, PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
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
      if (!isLocalRequest(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Forbidden'); }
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
      console.log(`IceDay v0.35 已启动: http://127.0.0.1:${actual}`);
      resolve({ port: actual, server });
    });
  });
}

if (require.main === module) start().catch(e => { console.error(e); process.exit(1); });
module.exports = { start };
