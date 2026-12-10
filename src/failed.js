'use strict';

/**
 * 批量抓取失败件管理（虚拟分类，不移动文件）。
 * 抓取失败的作品只打上 inFailed 标记，归到左侧「抓取失败库」这一栏；
 * 文件夹仍留在它原来的书库位置，评分/书评/进度/封面一概不动。
 * 另落盘一份可查看的失败名单（data/抓取失败名单.txt）。
 * 旧版本曾把失败件物理移入 failed/，这里保留兼容：还原时会把它们搬回原书库。
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { nowISO, isUnder } = require('./util');
const { collectPages } = require('./scanner');

const FAILED_DIR = path.join(__dirname, '..', 'failed'); // 旧版本物理失败目录，仅用于兼容还原
const LIST_FILE = path.join(__dirname, '..', 'data', '抓取失败名单.txt');
const FOLDER_NAME = '抓取失败库';

function inFailedDir(p) {
  return !!p && isUnder(p, FAILED_DIR);
}

/**
 * 旧版本把失败件物理移进了 failed/。这里把它们搬回原书库原位置，
 * 但保留 inFailed 标记——它们仍归在左栏「抓取失败库」里，只是文件回到原处。
 * 幂等：搬完后路径不再落在 failed/，下次启动不会重复处理。
 */
function relocateLegacyFailed() {
  let back = 0;
  for (const c of store.comics.filter(x => x.inFailed && inFailedDir(x.path))) {
    try {
      const src = c.path;
      if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) continue;
      const orig = c.failedOriginalPath || '';
      const parent = (orig && fs.existsSync(path.dirname(orig))) ? path.dirname(orig)
        : (c.failedOriginalRoot && fs.existsSync(c.failedOriginalRoot) ? c.failedOriginalRoot : '');
      if (!parent) continue;
      const dest = uniqueDest(path.join(parent, path.basename(orig || src)));
      moveFolder(src, dest);
      const fresh = collectPages(dest);
      c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest); c.folderRoot = parent;
      if (fresh.pages.length) { c.cover = fresh.pages[0]; c.pageCount = fresh.pages.length; c.chapters = fresh.chapters; }
      back++;
    } catch (e) { console.error('旧失败件搬回原位失败', c.id, e.message); }
  }
  if (back) store.save();
  return back;
}

/** 启动初始化：失败库是虚拟分类，不再登记为实体书库；只保证名单文件存在。 */
function ensureFolder() {
  // 清掉旧版本写进去的 failed/ 书库条目（作品文件夹本身不动）。
  const before = store.data.folders.length;
  store.data.folders = store.data.folders.filter(f => !f.isFailed);
  if (store.data.folders.length !== before) store.save();
  relocateLegacyFailed();
  // 启动即保证名单文件存在（用户删掉后重启也会重建）。
  writeFailureList();
}

function uniqueDest(base) {
  let dest = base, i = 2;
  while (fs.existsSync(dest)) { dest = base + ' (' + i + ')'; i++; }
  return dest;
}
function moveFolder(src, dest) {
  try { fs.renameSync(src, dest); }
  catch (e) {
    if (!['EXDEV', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/** 生成人类可读的失败名单（每次失败/还原后重写，始终反映当前失败库）。 */
function writeFailureList() {
  fs.mkdirSync(path.dirname(LIST_FILE), { recursive: true });
  const items = store.comics.filter(c => c.inFailed);
  const lines = [
    'IceDay 批量抓取失败名单',
    '========================',
    '生成时间：' + nowISO(),
    '失败作品共 ' + items.length + ' 部（文件仍在原书库，未移动）。',
    '可在软件左侧「' + FOLDER_NAME + '」里查看、重试，或点「移出失败栏」。',
    ''
  ];
  items.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.title || c.folderName || '(未命名)'}`);
    lines.push('   禁漫号  ：' + (c.code || '—'));
    lines.push('   失败原因：' + (c.failedReason || '未知'));
    lines.push('   失败时间：' + (c.failedAt || '—'));
    lines.push('   所在位置：' + (c.path || '—'));
    lines.push('   文件夹  ：' + (c.folderName || path.basename(c.path || '') || '—'));
    lines.push('');
  });
  fs.writeFileSync(LIST_FILE, lines.join('\n'), 'utf8');
  return LIST_FILE;
}

/** 批量抓取失败后调用：只打标记归到虚拟失败栏，文件夹留在原处。
 *  opts.deferred = true 时不立刻落盘/重写名单 —— 批量抓取一部一部失败，逐部写 3MB 的
 *  library.json 会明显拖慢进度；交给调用方在 flush / 收尾时统一写一次。 */
function markFailed(ids, reason, opts = {}) {
  const wanted = new Set((ids || []).map(String));
  const marked = [], failed = [];
  for (const c of store.comics.filter(x => wanted.has(String(x.id)))) {
    try {
      c.inFailed = true;
      c.failedReason = String(reason || '抓取失败');
      c.failedAt = nowISO();
      c.failedOriginalPath = c.path || '';
      c.failedOriginalRoot = c.folderRoot || path.dirname(c.path || '');
      marked.push({ id: c.id, title: c.title, code: c.code, path: c.path, reason: c.failedReason });
    } catch (e) {
      failed.push({ id: c.id, title: c.title, error: e.message });
    }
  }
  if (marked.length && !opts.deferred) { store.save(); writeFailureList(); }
  return { marked, failed, listFile: LIST_FILE };
}

/** 还原落点：优先原书库根（子目录还在就放回子目录），否则退回第一个普通书库。 */
function restoreParentFor(c) {
  const roots = store.folders.filter(f => !f.isDuplicates && !f.isFailed && !isUnder(f.path, FAILED_DIR) && fs.existsSync(f.path)).map(f => f.path);
  const orig = c.failedOriginalPath || '';
  const origParent = orig ? path.dirname(orig) : '';
  if (origParent && fs.existsSync(origParent) && roots.some(r => isUnder(origParent, r))) return origParent;
  const savedRoot = c.failedOriginalRoot || '';
  if (savedRoot && fs.existsSync(savedRoot) && roots.some(r => isUnder(savedRoot, r))) return savedRoot;
  return roots[0] || '';
}

/** 把失败件放回原书库（保留评分/书评/进度/封面），并从名单里移除。 */
function restoreFailed(ids) {
  const wanted = new Set((ids || []).map(String));
  const restored = [], failed = [];
  for (const c of store.comics.filter(x => x.inFailed && wanted.has(String(x.id)))) {
    try {
      const src = c.path;
      // 新版只是打了标记：文件从来没动过，这里只清标记。
      // 旧版曾物理移进 failed/：仍按原位置搬回，兼容历史数据。
      if (src && inFailedDir(src)) {
        if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error('失败库里的文件夹已不存在');
        const parent = restoreParentFor(c);
        if (!parent) throw new Error('原书库已不存在，请先重新添加书库');
        const dest = uniqueDest(path.join(parent, path.basename(c.failedOriginalPath || src)));
        moveFolder(src, dest);
        const fresh = collectPages(dest);
        c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest); c.folderRoot = parent;
        if (fresh.pages.length) { c.cover = fresh.pages[0]; c.pageCount = fresh.pages.length; c.chapters = fresh.chapters; }
      }
      delete c.inFailed; delete c.failedReason; delete c.failedAt;
      delete c.failedOriginalPath; delete c.failedOriginalRoot;
      restored.push({ id: c.id, title: c.title, path: c.path || '', root: c.folderRoot || '' });
    } catch (e) {
      failed.push({ id: c.id, title: c.title, error: e.message });
    }
  }
  if (restored.length) { store.save(); writeFailureList(); }
  return { restored, failed, listFile: LIST_FILE };
}

function listFailed() {
  const items = store.comics.filter(c => c.inFailed).map(c => ({
    id: c.id, title: c.title || c.folderName || '', code: c.code || '', folderName: c.folderName || '',
    path: c.path || '', folderRoot: c.folderRoot || '', pageCount: c.pageCount || 0,
    coverUrl: c.cover ? '/thumb?id=' + encodeURIComponent(c.id) : '',
    reason: c.failedReason || '抓取失败', failedAt: c.failedAt || '',
    originalPath: c.failedOriginalPath || ''
  }));
  items.sort((a, b) => String(b.failedAt).localeCompare(String(a.failedAt)));
  return { items, count: items.length, listFile: LIST_FILE };
}

function failedStatus() {
  return { count: store.comics.filter(c => c.inFailed).length, listFile: LIST_FILE };
}

module.exports = { FAILED_DIR, LIST_FILE, FOLDER_NAME, inFailedDir, ensureFolder, writeFailureList, markFailed, restoreFailed, listFailed, failedStatus };
