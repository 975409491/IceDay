'use strict';

/*
 * 封面缩略图：把大尺寸封面（含 webp）缩小成 220px 宽的 jpg 缓存到 data/thumbs/。
 * 列表只加载缩略图，避免同屏近百张大图同时解码造成卡顿。
 * 在 Electron 主进程用 nativeImage 生成；纯 node 环境下优雅降级（不生成，仍用原图）。
 */
const fs = require('fs');
const path = require('path');

const THUMBS_DIR = path.join(__dirname, '..', 'data', 'thumbs');
const THUMB_WIDTH = 220;

let nativeImage = null;
function getNativeImage() {
  if (nativeImage) return nativeImage;
  try {
    const e = require('electron');
    if (e && e.nativeImage && typeof e.nativeImage.createFromPath === 'function') nativeImage = e.nativeImage;
  } catch (_) { /* 纯 node 环境：不支持生成，保持原图 */ }
  return nativeImage;
}

function ensureDir() { try { fs.mkdirSync(THUMBS_DIR, { recursive: true }); } catch (_) {} }

/** 作品 id 是安全 hex，仍做一次白名单过滤避免路径穿越。 */
function thumbPath(id) {
  return path.join(THUMBS_DIR, String(id).replace(/[^a-zA-Z0-9_-]/g, '_') + '.jpg');
}

function hasThumb(id) {
  if (!id) return false;
  try { return fs.existsSync(thumbPath(id)); } catch (_) { return false; }
}

/** 列表封面地址：已有缩略图则走 /thumb，否则回退原图。 */
function thumbUrl(id) {
  return hasThumb(id) ? '/thumb?id=' + encodeURIComponent(id) : '';
}

/** 同步生成单张缩略图（在后台分批任务里调用）。成功返回 true。 */
function makeThumb(comic) {
  if (!comic || !comic.id || !comic.cover || !comic.path) return false;
  const ni = getNativeImage();
  if (!ni) return false;
  const dst = thumbPath(comic.id);
  try {
    if (fs.existsSync(dst)) return true;
    if (!fs.existsSync(comic.cover)) return false;
    ensureDir();
    const img = ni.createFromPath(comic.cover);
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) return false;
    const small = img.resize({ width: THUMB_WIDTH });
    const buf = typeof small.toJPEG === 'function' ? small.toJPEG(74) : null;
    if (!buf || !buf.length) return false;
    fs.writeFileSync(dst, buf);
    return true;
  } catch (_) { return false; }
}

/* 后台生成队列：小批量 + 定时器让出主线程，避免生成时阻塞界面。
 * 浏览到的作品进高优队列插队先生成，其余启动后逐步补齐。 */
const pending = new Map();
const priority = new Map();
let timer = null;

function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const batch = [];
    for (const [id, c] of priority) {
      if (batch.length >= 3) break;
      priority.delete(id); batch.push(c);
    }
    for (const [id, c] of pending) {
      if (batch.length >= 3) break;
      pending.delete(id); batch.push(c);
    }
    for (const c of batch) makeThumb(c);
    if (priority.size || pending.size) schedule();
  }, 25);
  if (timer.unref) timer.unref();
}

function queueThumbs(comics, urgent = false) {
  const q = urgent ? priority : pending;
  for (const c of comics || []) {
    if (!c || !c.id || !c.cover || hasThumb(c.id)) continue;
    q.set(c.id, c);
  }
  if (q.size) schedule();
}

module.exports = { THUMBS_DIR, thumbPath, hasThumb, thumbUrl, makeThumb, queueThumbs };
