'use strict';

const crypto = require('crypto');
const path = require('path');

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.jfif']);

function isImage(file) {
  return IMAGE_EXT.has(path.extname(file).toLowerCase());
}

function idFrom(str) {
  return crypto.createHash('sha1').update(str).digest('hex').slice(0, 16);
}

/** Natural sort so that page2, page10 are ordered correctly. */
function naturalCompare(a, b) {
  const ax = String(a).split(/(\d+)/);
  const bx = String(b).split(/(\d+)/);
  const n = Math.max(ax.length, bx.length);
  for (let i = 0; i < n; i++) {
    const A = ax[i], B = bx[i];
    if (A === undefined) return -1;
    if (B === undefined) return 1;
    if (A === B) continue;
    const na = /^\d+$/.test(A), nb = /^\d+$/.test(B);
    if (na && nb) {
      const d = Number(A) - Number(B);
      if (d) return d > 0 ? 1 : -1;
    } else {
      return A.toLowerCase() < B.toLowerCase() ? -1 : 1;
    }
  }
  return 0;
}

function uniq(arr) {
  return [...new Set(arr.filter(Boolean))];
}

function nowISO() {
  return new Date().toISOString();
}

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

/** Normalize a windows/unix path to an absolute path without trailing separators. */
function normalizePath(p) {
  if (!p || typeof p !== 'string') return '';
  let s = p.trim().replace(/^["']|["']$/g, '');
  s = path.resolve(s);
  if (path.parse(s).root === s) return s;
  return s.replace(/[\\/]+$/, '');
}

/** 软件安装目录：绝不能被当作漫画书库扫描，也不能被删除/移入回收站。 */
const APP_ROOT = path.resolve(__dirname, '..');

/** 判断 p 是否等于 root 或位于 root 之内（大小写不敏感，兼容 win/unix 分隔符）。 */
function isUnder(p, root) {
  if (!p || !root) return false;
  const norm = x => path.resolve(x).toLowerCase().replace(/[\\/]+$/, '');
  const a = norm(p), b = norm(root);
  return a === b || a.startsWith(b + path.sep) || a.startsWith(b + '/');
}
function isAppDir(p) { return isUnder(p, APP_ROOT); }

module.exports = { IMAGE_EXT, isImage, idFrom, naturalCompare, uniq, nowISO, sendJson, readBody, normalizePath, APP_ROOT, isUnder, isAppDir };
