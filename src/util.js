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

/**
 * 双语作品名：有的标题把日文原名和中文译名用全角/半角竖线写在一起，
 * 如「陰キャのKカップちゃん｜陰角的K罩杯妹妹」「與陌生女子共處一室之畫集 #1~3｜見知らぬ女子高生…」。
 * 中文名当主标题，日文名当下一行副标题，两个名字都要能搜到。
 *
 * 判定依据是有无假名（平假名/片假名）：恰好一段含假名、另一段不含时才拆；
 * 两段都含或都不含假名、段数不对时原样返回，避免把普通标题拦腰劈开。
 * 只在读取时派生，不改磁盘里的 title，也不动文件夹名。
 * @returns {{title:string, altTitle:string}} title=中文主名，altTitle=日文原名（无双语时为空）
 */
function splitBilingualTitle(raw) {
  const s = String(raw ?? '').trim();
  const parts = s.split(/\s*[｜|]\s*/).map(x => x.trim()).filter(Boolean);
  if (parts.length !== 2) return { title: s, altTitle: '' };
  const kana = /[\u3040-\u30ff\u31f0-\u31ff]/;
  const jp = parts.filter(p => kana.test(p));
  const cn = parts.filter(p => !kana.test(p));
  if (jp.length !== 1 || cn.length !== 1) return { title: s, altTitle: '' };
  const title = cn[0], altTitle = jp[0];
  // 中文段不能是「本体_0319更新」这类备注，日文段也不能是单个假名碎片。
  if (title.length < 2 || altTitle.length < 2) return { title: s, altTitle: '' };
  return { title, altTitle };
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

module.exports = { IMAGE_EXT, isImage, idFrom, naturalCompare, uniq, splitBilingualTitle, nowISO, sendJson, readBody, normalizePath, APP_ROOT, isUnder, isAppDir };
