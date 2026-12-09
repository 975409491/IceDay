'use strict';

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { scanRoot, browseFolders, collectPages, parseFolderName } = require('./scanner');
const { comicFromEntry, applyMetadata, enrich, fetchOnline, parse18ComicHtml, parseMetadataHtml, isSiteName, guessAlbumId } = require('./metadata');
const { sendJson, readBody, normalizePath, uniq, nowISO, idFrom, isImage, naturalCompare, APP_ROOT, isAppDir, isUnder } = require('./util');
const { recycleIds, listRecycle, restoreIds, purgeIds, DELETE_DIR } = require('./recycle');
const { sameWork, findDuplicates, moveDuplicates, listDuplicates, restoreDuplicates, deleteDuplicates, replaceKeeper, ensureFolder, adoptOrphans, compareDuplicate, healDuplicates, duplicateStatus, DUPLICATES_DIR } = require('./duplicates');
const { FAILED_DIR, LIST_FILE: FAILED_LIST_FILE, inFailedDir, ensureFolder: ensureFailedFolder, writeFailureList, markFailed, restoreFailed, listFailed, failedStatus } = require('./failed');
const { HABITS, HABIT_IDS } = require('./habits');
const { recommend } = require('./recommend');
const { thumbUrl, thumbPath, queueThumbs, makeThumb } = require('./thumbs');
const { applyProxy, detectSystemProxy, detectProxyAuto, normalize: normalizeProxy, probe: probeProxy } = require('./proxy');

const previewRoots = new Set();
const DUP_DIR = path.join(APP_ROOT, 'duplicates');
const DEL_DIR = path.join(APP_ROOT, 'delete');

/** 软件安装目录内的程序/缓存目录绝不是漫画；duplicates/ 与 delete/ 里才是真作品。 */
function isReservedAppPath(p) {
  return isAppDir(p) && !isUnder(p, DUP_DIR) && !isUnder(p, DEL_DIR) && !isUnder(p, FAILED_DIR);
}

/**
 * 启动自愈：历史版本可能把软件根目录登记为书库，从而把 data/、public/、
 * duplicates/ 等程序目录当成漫画收录（全选删除会移走程序文件，非常危险）。
 * 这里移除这类书库与记录，只动数据、绝不动磁盘文件。
 */
function sanitizeAppRoot() {
  let changed = false;
  const badFolders = store.folders.filter(f => !f.isDuplicates && !f.isFailed && isReservedAppPath(f.path));
  if (badFolders.length) {
    store.data.folders = store.folders.filter(f => !badFolders.includes(f));
    changed = true;
  }
  // 位于软件目录内的记录只可能是误判（程序目录被当漫画）；检视库真作品与
  // 回收站失联记录保留。注意 path 恰好等于 duplicates/ 的那条也要清掉。
  const badComics = store.comics.filter(c => {
    if (c.inDuplicates || c.inFailed || c.lost) return false;
    const p = c.path || c.folderRoot || '';
    return isAppDir(p) && !isUnder(p, DEL_DIR);
  });
  if (badComics.length) {
    const ids = new Set(badComics.map(c => c.id));
    store.data.comics = store.comics.filter(c => !ids.has(c.id));
    changed = true;
  }
  // 失联但磁盘上已不存在、且没有任何用户数据的记录：直接移除，让"消失的作品"真正消失。
  // 否则这些隐藏记录仍会被算进书库徽标/总数（例如已清空的 cangku 仍显示 8 部）。
  // 有评分/书评/收藏/进度/书签的仍保留，可在设置页手动清理，避免误丢用户数据。
  const bookmarked = new Set(store.bookmarks.map(b => String(b.comicId)));
  // 有 recycledPath 的是真回收站条目（实体文件夹仍在 delete/），绝不能当失联记录清掉。
  const orphanIds = new Set(store.comics.filter(c => c.lost && !c.inDuplicates && !c.recycledPath && (!c.path || !fs.existsSync(c.path)))
    .filter(c => !c.rating && !(c.reviews || []).length && !c.favorite && !c.progress && !bookmarked.has(String(c.id)))
    .map(c => c.id));
  if (orphanIds.size) {
    store.data.comics = store.comics.filter(c => !orphanIds.has(c.id));
    changed = true;
  }
  if (changed) { store.save(); console.log(`[自愈] 已移除 ${badFolders.length} 个程序目录书库、${badComics.length} 条误判漫画记录、清理 ${orphanIds.size} 条无数据的失联记录`); }
}

// 启动时先自愈，再确保检视库已注册为书库，并认领 duplicates/ 里尚无记录的旧文件夹。
try { sanitizeAppRoot(); ensureFolder(); ensureFailedFolder(); adoptOrphans(); } catch (e) { console.error('检视库初始化失败', e.message); }

// 进程退出前把节流中的进度写入磁盘，避免丢失最近的阅读位置。
process.on('exit', () => { try { store.flushSave(); } catch (_) {} });

// 缩略图改为「按需生成」：列表请求 /thumb 时实时生成并缓存。
// 不再启动时排队全库 2500+ 张同步解码大图——那会持续阻塞服务进程，是加载卡顿的主因。

/**
 * bootstrap 派生数据缓存：facets / 书库计数 / 收藏夹计数 / 书签快照只在数据版本变化时重算。
 * 磁盘实时项（书库是否存在、回收站数量、缺失书库数）每次请求重新读取，保证刷新后立刻反映。
 */
let bootCache = { rev: -1, payload: null };
function bootstrapPayload() {
  const rev = store.revision;
  if (!bootCache.payload || bootCache.rev !== rev) {
    bootCache = {
      rev,
      payload: {
        folders: store.folders.map(f => ({
          ...f,
          name: f.name || path.basename(f.path),
          level: f.level || 2,
          count: store.comics.filter(c => !c.lost && inFolder(c, f.path)).length
        })),
        collections: collectionsPayload(),
        shelfTags: store.shelfTags,
        facets: store.facets(),
        user: store.data.user,
        settings: store.settings,
        readerThemes: store.data.readerThemes,
        bookmarks: bookmarksPayload(),
        readerHabits: HABITS
      }
    };
  }
  const p = bootCache.payload;
  return {
    ...p,
    folders: p.folders.map(f => ({ ...f, exists: fs.existsSync(f.path) })),
    stats: { ...store.stats(DELETE_DIR), recycleCount: listRecycle().count,
      failedCount: store.comics.filter(c => c.inFailed).length,
      missingFolders: p.folders.filter(f => !fs.existsSync(f.path)).length }
  };
}

/** 批量抓取：只处理有禁漫号、且尚未从禁漫天堂抓取过的作品。 */
const batchFetch = { running: false, total: 0, done: 0, updated: 0, failed: 0, markedFailed: 0, errors: [], startedAt: '', startedMs: 0, aborted: '', canceled: false, cancelRequested: false, scope: 'pending', current: '', recent: [] };
function batchPending() {
  // 失联作品的文件夹已不存在；已归到失败栏的等用户处理完再说，不必重复抓。
  return store.comics.filter(c => !c.lost && !c.inFailed && c.code && !c.metaFetchedAt && c.metaSource !== 'online');
}
/** 失败库里可重抓的作品：含被软件错误（站点地址失效等）误标的，只要有禁漫号就能重抓。 */
function batchFailedTargets() {
  return store.comics.filter(c => c.inFailed && !c.lost && c.code);
}
function batchStatus() {
  // 实时速度/预计剩余：让用户看清「在动、还要多久」，不再只看到停滞的数字。
  const elapsedMs = batchFetch.running && batchFetch.startedMs ? Date.now() - batchFetch.startedMs : 0;
  const speed = elapsedMs > 2000 && batchFetch.done ? batchFetch.done / (elapsedMs / 1000) : 0;
  const remaining = speed > 0 && batchFetch.total > batchFetch.done
    ? Math.ceil((batchFetch.total - batchFetch.done) / speed) : 0;
  return {
    running: batchFetch.running, total: batchFetch.total, done: batchFetch.done,
    updated: batchFetch.updated, failed: batchFetch.failed,
    markedFailed: batchFetch.markedFailed,
    errors: batchFetch.errors.slice(-5), startedAt: batchFetch.startedAt,
    aborted: batchFetch.aborted || '', canceled: batchFetch.canceled,
    scope: batchFetch.scope || 'pending',
    current: batchFetch.current || '', recent: batchFetch.recent.slice(-6),
    elapsedMs, speed: Number(speed.toFixed(2)), etaSec: remaining,
    pending: batchPending().length, failedPending: batchFailedTargets().length, listFile: FAILED_LIST_FILE,
    // 左栏徽标读的是启动时的 boot 快照，抓取中失败数会变；随进度一起回传，前端实时同步。
    failedCount: store.comics.filter(c => c.inFailed).length
  };
}
function startBatch(targets, scope = 'pending') {
  Object.assign(batchFetch, { running: true, total: targets.length, done: 0, updated: 0, failed: 0, markedFailed: 0, errors: [], startedAt: nowISO(), startedMs: Date.now(), aborted: '', canceled: false, cancelRequested: false, scope, current: '', recent: [] });
  runBatchFetch(targets).catch(e => {
    batchFetch.running = false;
    batchFetch.errors.push({ error: e.message || '批量抓取异常' });
  });
  return { started: true, total: targets.length, scope };
}
/** 只重抓失败库里指定的作品（缺省为全部）：先清标记，再抓这一批，不掺入全库待抓取件。 */
function startFailedRetry(ids) {
  const allFailed = batchFailedTargets();
  const want = new Set((Array.isArray(ids) && ids.length ? ids : allFailed.map(c => c.id)).map(String));
  const targets = allFailed.filter(c => want.has(String(c.id)));
  if (!targets.length) return { started: false, total: 0, scope: 'failed', message: '失败库里没有可重抓的作品' };
  const r = restoreFailed(targets.map(c => c.id));
  return { ...startBatch(targets, 'failed'), restored: r.restored.length };
}

async function runBatchFetch(targets) {
  let consecutiveNotFound = 0;  // 连续「搜不到禁漫号」计数：站点坏掉时整批都会这样
  const markedThisRun = [];      // 本次已归入失败栏的 id，站点级失败时整批撤销
  let lastSaveAt = Date.now();
  // 3MB 的 library.json 每部全量重写是主要卡顿源；改为按时间合并落盘，结束/中止时兜底强写。
  const flush = force => {
    if (force || Date.now() - lastSaveAt >= 1500) { store.save(); lastSaveAt = Date.now(); }
  };
  const finish = () => { batchFetch.current = ''; batchFetch.running = false; flush(true); };
  for (const c of targets) {
    // 每部之间检查一次取消请求：不打断正在进行的单个请求，但不会再抓下一部。
    if (batchFetch.cancelRequested) {
      batchFetch.canceled = true;
      batchFetch.aborted = '已手动取消';
      finish();
      return;
    }
    const label = c.title || c.folderName || c.code;
    batchFetch.current = `${label}（${c.code}）`;
    const startedMs = Date.now();
    try {
      const remote = await fetchOnline(c.code, store.settings, { strict: true, force: true });
      if (!remote) throw new Error('未解析到作品信息');
      applyMetadata(c, remote, 'online', { replaceLists: true });
      c.metaFetchedAt = nowISO(); // 标记为已抓取，批量抓取据此跳过，手工编辑来源后也不重复抓
      if (remote.publishDate) c.publishDate = remote.publishDate;
      if (remote.code) c.code = remote.code;
      batchFetch.updated++;
      consecutiveNotFound = 0;    // 有一部成功，说明站点是通的
      batchFetch.recent.push({ ok: true, title: label, code: c.code, ms: Date.now() - startedMs, detail: remote.title || '已抓到字段' });
    } catch (e) {
      batchFetch.failed++;
      const err = e.message || '抓取失败';
      batchFetch.errors.push({ id: c.id, title: c.title || c.folderName, code: c.code, error: err });
      batchFetch.recent.push({ ok: false, title: label, code: c.code, ms: Date.now() - startedMs, detail: err });
      const siteLevel = !!e.siteFailure || /HTTP 403|请求超时|被拦截|站点暂不可达|Cloudflare|触发了验证/i.test(err);
      const notFound = /搜不到禁漫号|没有禁漫号.*详情页/i.test(err);
      // 连续 5 部都「搜不到禁漫号」= 站点失效/页面改版，概率远大于 5 部作品同时下架：
      // 立即停止整批，撤销本次误标（作品回到待抓取列表），别把整批都塞进失败库。
      if (siteLevel || (notFound && ++consecutiveNotFound >= 5)) {
        if (markedThisRun.length) {
          try { restoreFailed(markedThisRun); } catch (undoErr) { console.error('撤销误标失败', undoErr.message); }
          batchFetch.markedFailed = 0;
        }
        batchFetch.aborted = siteLevel ? err
          : `连续 ${consecutiveNotFound} 部都提示「站点上搜不到禁漫号」，判断为站点地址失效或页面结构改版，已停止。请在「设置 → 站点地址」换成浏览器能打开的域名后重试（本次失败的作品已留在待抓取列表，未归入失败库）。`;
        finish();
        return;
      }
      if (!notFound) consecutiveNotFound = 0;
      // 单部确实找不到：只打标记归到左栏「抓取失败库」，文件夹留在原书库；名单同步重写。
      try {
        const r = markFailed([c.id], err);
        batchFetch.markedFailed += r.marked.length;
        markedThisRun.push(c.id);
      } catch (markErr) { console.error('归类失败件失败', markErr.message); }
    }
    batchFetch.done++;
    if (batchFetch.recent.length > 12) batchFetch.recent = batchFetch.recent.slice(-12);
    flush(); // 合并落盘：中途退出最多丢 1.5 秒内的进度，结束时会强写一次
  }
  finish();
}

/** 禁漫天堂页面用专用选择器，其他页面走通用解析。 */
function parseMetadataAny(html, code) {
  return /album_photo_cover|data-type\s*=\s*["'](?:tags?|author|actor|works?)["']|id=["'](?:book-name|intro-block)["']/i.test(html || '')
    ? parse18ComicHtml(html, code) : parseMetadataHtml(html, code);
}

/* ---------------- 剪贴板导入：不依赖联网的可靠抓取通道 ---------------- */
/**
 * 直接读系统剪贴板。后端服务跑在 Electron 主进程里（desktop/main.js 直接 require server.js），
 * 所以用主进程的 clipboard 读，不需要渲染进程权限、不需要 IPC、也不弹授权框。
 * 纯 Node（命令行/测试）读不到时返回空，由前端把 HTML 放进请求体传进来。
 */
function readClipboardHtml() {
  try {
    if (!process.versions.electron) return '';
    const { clipboard } = require('electron');
    const rich = clipboard.readHTML ? String(clipboard.readHTML() || '') : '';
    if (rich && rich.length > 200) return rich;
    const txt = clipboard.readText ? String(clipboard.readText() || '') : '';
    if (txt && /<html|<div|data-type=|album_photo_cover|<a\b/i.test(txt)) return txt;
  } catch (_) { /* 非 Electron 或剪贴板不可用 */ }
  return '';
}

const CLIP_CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|Attention Required|403 Forbidden|Verifying you are human|正在验证|安全检查/i;
const normCode = s => String(s || '').trim().replace(/^JM/i, '').replace(/^0+/, '');

/** 给前端展示「这次到底抓到了什么」的字段摘要。 */
function clipMetaBrief(meta) {
  return {
    title: meta.title || '', albumId: meta.albumId || meta.code || '',
    tags: meta.tags || [], authors: meta.authors || [], characters: meta.characters || [], works: meta.works || [],
    description: String(meta.description || '').slice(0, 400),
    publishDate: meta.publishDate || '', uploader: meta.uploader || ''
  };
}

/**
 * 把剪贴板里的作品页 HTML 解析成元数据，自动认出是哪部作品并写回本地库。
 * 匹配顺序：指定作品（详情页）→ 禁漫号 → 标题精确匹配；全程做同号校验防串名。
 */
function importFromClipboard(body) {
  const html = String(body.html || readClipboardHtml() || '').trim();
  if (!html) return { ok: false, reason: 'empty', error: '剪贴板里没有页面内容：请先在浏览器打开作品详情页，按 Ctrl+A 后 Ctrl+C 复制整页，再切回软件按快捷键' };
  if (html.length < 300) return { ok: false, reason: 'too_short', error: '剪贴板内容太短，不像作品页面（请复制整页，而不是只选中一小段文字）' };
  if (CLIP_CHALLENGE_RE.test(html.slice(0, 6000))) {
    return { ok: false, reason: 'challenge', error: '剪贴板里是 Cloudflare 验证页，请在浏览器里等作品内容真正加载出来后再复制' };
  }

  const albumId = guessAlbumId(html);
  let meta;
  try { meta = parseMetadataAny(html, albumId); }
  catch (e) {
    // 剪贴板可能只是页面片段（没有封面 / 详情页结构标记），严格校验会误判。
    // 只要页面里带禁漫的 data-type 区块，就宽松解析一次；同号校验在下面照常做，不放水。
    try {
      meta = /data-type\s*=\s*["'](?:tags?|author|actor|works?)["']|album_photo_cover/i.test(html)
        ? parse18ComicHtml(html, albumId, { lenient: true }) : null;
    } catch (_) { meta = null; }
    if (!meta) return { ok: false, reason: 'parse', error: '解析页面失败：' + (e.message || '页面结构无法识别') };
  }
  if (!meta.title && !(meta.tags || []).length && !(meta.characters || []).length) {
    return { ok: false, reason: 'no_fields', error: '这个页面里没解析出作品信息（可能是列表页/登录页），请复制作品详情页本身', meta: clipMetaBrief(meta) };
  }

  let comic = null, matchedBy = '';
  const targetId = String(body.targetId || '');
  if (targetId) {
    const t = store.comic(targetId);
    if (!t) return { ok: false, reason: 'target_missing', error: '指定的作品不存在' };
    const tcode = normCode(t.code);
    if (albumId && tcode && tcode !== albumId) {
      return { ok: false, reason: 'mismatch', error: `页面是禁漫号 ${albumId} 的作品，但当前作品是 ${tcode}，为避免串名已停止导入。请复制与当前作品一致的页面`, albumId, targetCode: tcode, meta: clipMetaBrief(meta) };
    }
    comic = t; matchedBy = albumId ? '当前作品（同号已核对）' : '当前作品';
  }
  if (!comic && albumId) {
    const hits = store.comics.filter(c => !c.lost && !c.inDuplicates && normCode(c.code) === albumId);
    if (hits.length === 1) { comic = hits[0]; matchedBy = '禁漫号'; }
    else if (hits.length > 1) {
      return { ok: false, reason: 'ambiguous', error: `库里有 ${hits.length} 部作品的禁漫号都是 ${albumId}，请打开对应作品的详情页再导入`, albumId, meta: clipMetaBrief(meta) };
    }
  }
  if (!comic && meta.title) {
    const flat = s => String(s || '').replace(/\s+/g, '').toLowerCase();
    const hits = store.comics.filter(c => !c.lost && !c.inDuplicates && flat(c.title) === flat(meta.title));
    if (hits.length === 1) { comic = hits[0]; matchedBy = '标题'; }
  }
  if (!comic) {
    return { ok: false, reason: 'no_match', albumId, meta: clipMetaBrief(meta),
      error: `库里没有找到这部作品${albumId ? '（禁漫号 ' + albumId + '）' : ''}${meta.title ? '「' + meta.title + '」' : ''}。请先打开对应作品的详情页再导入，或确认复制的是该作品的页面` };
  }
  const ccode = normCode(comic.code);
  if (albumId && ccode && ccode !== albumId) {
    return { ok: false, reason: 'mismatch', error: `页面是禁漫号 ${albumId}，库里这部是 ${ccode}，为避免串名已停止导入`, albumId, targetCode: ccode, meta: clipMetaBrief(meta) };
  }

  // 之前被误判进失败库的，导入成功即移出（虚拟分类，文件从未移动）。
  const clearedFailed = !!comic.inFailed;
  if (clearedFailed) restoreFailed([comic.id]);
  applyMetadata(comic, meta, 'html', { replaceLists: true });
  if (meta.publishDate) comic.publishDate = meta.publishDate;
  comic.metaFetchedAt = nowISO(); // 之后批量抓取会跳过这部，不再重复联网
  store.upsertComic(comic);
  store.save();

  return {
    ok: true, matchedBy, albumId, clearedFailed,
    comic: publicComic(comic, true), meta: clipMetaBrief(meta),
    counts: { tags: (meta.tags || []).length, authors: (meta.authors || []).length,
      characters: (meta.characters || []).length, works: (meta.works || []).length }
  };
}

/** 整行对齐的页区间：每页只取完整的行，尾部不足一行的余数单独送到下一页。 */
function alignedRanges(total, cols, limit) {
  const rows = Math.max(1, Math.floor(limit / cols)), out = [];
  let off = 0;
  while (off < total) {
    const remain = total - off;
    const take = remain < cols ? remain : Math.min(rows, Math.floor(remain / cols)) * cols;
    out.push([off, off + take]); off += take;
  }
  return out.length ? out : [[0, 0]];
}

/** 作品是否属于某个书库根目录。 */
function collectionsPayload() {
  return store.collections.map(c => ({ ...c, count: store.comics.filter(x => !x.lost && x.favorite && (x.collectionId || 'default') === c.id).length }));
}

function inFolder(c, root) {
  const p = (c.folderRoot || path.dirname(c.path || '') || '').toLowerCase();
  const r = root.toLowerCase();
  return p === r || p.startsWith(r + path.sep) || (c.path || '').toLowerCase().startsWith(r + path.sep);
}

/* ---------------- 书库导航：层级 / 显示名 / 属性 / 位置 ---------------- */
function folderEntry(p) {
  const key = String(p || '').toLowerCase();
  return store.folders.find(f => f.path.toLowerCase() === key) || null;
}

/** 迭代统计文件夹占用空间（不跟随符号链接，文件过多时提前返回并标注）。 */
function folderStats(root) {
  const out = { bytes: 0, files: 0, dirs: 0, truncated: false, error: '' };
  const stack = [root];
  let scanned = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (e) { out.error = out.error || e.message; continue; }
    for (const en of entries) {
      if (++scanned > 300000) { out.truncated = true; return out; }
      const fp = path.join(dir, en.name);
      if (en.isSymbolicLink()) continue;
      if (en.isDirectory()) {
        out.dirs++;
        stack.push(fp);
      } else if (en.isFile()) {
        out.files++;
        try { out.bytes += fs.statSync(fp).size; } catch (_) { /* 权限问题跳过 */ }
      }
    }
  }
  return out;
}

function moveFolderOnDisk(src, dest) {
  try { fs.renameSync(src, dest); }
  catch (e) {
    if (!['EXDEV', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

function uniqueFolderDest(base) {
  let dest = base, i = 2;
  while (fs.existsSync(dest)) { dest = base + ' (' + i + ')'; i++; }
  return dest;
}

function publicComic(c, withPages = false) {
  const o = Object.assign({}, c);
  delete o.pages;
  o.lost = !!c.lost;
  // 一律走 /thumb：有缓存直接读 220px jpg，没有则按需实时生成（首次一张，之后永久缓存）。
  // 避免列表同屏近百张时直接解码原始大图。
  o.coverUrl = (!c.lost && c.cover) ? '/thumb?id=' + encodeURIComponent(c.id) : '';
  if (withPages) o.pageUrls = c.lost ? [] : (collectPages(c.path).pages || []).map(fileUrl);
  return o;
}

function fileUrl(abs) {
  return abs ? '/media?p=' + encodeURIComponent(abs) : '';
}

/** 文件夹名安全清洗：去掉 Windows 非法字符、控制字符、首尾空格与点，防止路径穿越。 */
function sanitizeFolderName(s) {
  return String(s ?? '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 180).trim();
}

/**
 * 比对弹窗里「编辑作品信息」：把改动真正落到磁盘文件夹名上。
 *  - 只改同目录下的文件夹名，保留 comic.id（避免书签/duplicateOf 等引用断裂）；
 *  - 以 parseFolderName(新名) 的结果回填 title/code，保证刷新后解析一致，
 *    既不会被改回旧名，也不会因 id 变化被误判失联或重复新建；
 *  - 同步 originalPath 的 basename，让检视库还原/回收站还原仍用新名字。
 */
function editComicInfo(c, body) {
  if (!c || c.lost || c.recycledPath) throw new Error('该作品已失联或已在回收站，无法编辑');
  const oldPath = c.path;
  if (!oldPath || !fs.existsSync(oldPath) || !fs.statSync(oldPath).isDirectory()) throw new Error('该作品的文件夹不存在，无法重命名');
  if (isReservedAppPath(oldPath)) throw new Error('这是软件程序目录，不能修改');

  // 防呆：从比对弹窗发起时，只允许编辑本次比对的正主或移出件。
  const dup = body.dupId ? store.comic(String(body.dupId)) : null;
  if (dup && dup.inDuplicates && c.id !== dup.id && c.id !== dup.duplicateOf) {
    throw new Error('只能编辑本次比对的正主或移出件');
  }

  const folderName = sanitizeFolderName(body.folderName);
  if (!folderName) throw new Error('文件夹名不能为空');
  const parent = path.dirname(oldPath);
  const dest = path.join(parent, folderName);
  const renamed = path.resolve(dest).toLowerCase() !== path.resolve(oldPath).toLowerCase();
  if (renamed && fs.existsSync(dest)) throw new Error('目标文件夹名已存在，请换一个（同名会冲突）');

  // 抓取来的元数据（可选）：补齐标签/作者/简介等，但不覆盖用户确认的作品名。
  // 空数组一律不传，避免把用户已有的标签/作者清掉（replaceLists 会整体替换）。
  if (body.meta && typeof body.meta === 'object') {
    const meta = { description: String(body.meta.description || ''), uploader: String(body.meta.uploader || '') };
    for (const k of ['tags', 'authors', 'characters', 'works']) {
      if (Array.isArray(body.meta[k]) && body.meta[k].length) meta[k] = body.meta[k].map(String);
    }
    applyMetadata(c, meta, 'online', { replaceLists: true });
    c.metaFetchedAt = nowISO();
    if (body.meta.publishDate) c.publishDate = String(body.meta.publishDate);
  }

  if (renamed) {
    try { fs.renameSync(oldPath, dest); }
    catch (e) { throw new Error('重命名文件夹失败：' + (e.message || '文件被占用或无权限')); }
    const { pages, chapters } = collectPages(dest);
    c.path = dest; c.folderPath = dest; c.folderName = folderName;
    if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    if (c.originalPath) c.originalPath = path.join(path.dirname(c.originalPath), folderName);
  }

  // 以文件夹名为准：作品名/禁漫号与磁盘保持一致，刷新后不会被解析结果覆盖。
  const parsed = parseFolderName(folderName);
  c.title = parsed.title || String(body.title || c.title || '').trim() || c.title;
  c.code = parsed.code || String(body.code || c.code || '').trim();
  c.metaSource = 'manual'; c.metaUpdatedAt = nowISO();
  store.save();
  return { comic: publicComic(c), renamed, folderName, title: c.title, code: c.code };
}

function matchQuery(c, q) {
  if (!q) return true;
  const hay = [c.title, c.folderName, c.code, c.description, c.uploader,
    ...(c.tags || []), ...(c.authors || []), ...(c.characters || []), ...(c.works || [])].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

function sortComics(list, sort) {
  const a = [...list];
  switch (sort) {
    case 'title': return a.sort((x, y) => x.title.localeCompare(y.title, 'zh'));
    case 'rating': return a.sort((x, y) => (y.rating || 0) - (x.rating || 0) || y.addedAt.localeCompare(x.addedAt));
    case 'pages': return a.sort((x, y) => y.pageCount - x.pageCount);
    case 'views': return a.sort((x, y) => (y.views || 0) - (x.views || 0));
    case 'random': return a.sort(() => Math.random() - 0.5);
    case 'oldest': return a.sort((x, y) => x.addedAt.localeCompare(y.addedAt));
    default: return a.sort((x, y) => y.addedAt.localeCompare(x.addedAt));
  }
}

/** 列表过滤+排序结果按「数据版本 + 过滤条件」缓存，翻页不再对 2500+ 条重排。
 *  分页参数不进 key：这里返回的是全量有序结果，切片在调用处做。 */
let queryCache = { rev: -1, key: '', list: null };
function queryKey(params) {
  return ['q', 'tag', 'tagField', 'author', 'favorite', 'collection', 'folder', 'tagMode', 'sort']
    .map(k => k + '=' + (params.get(k) || '')).join('&');
}
/** tagField 白名单：只允许按作品自身的元数据字段过滤，避免任意字段被拼进来。 */
const TAG_FIELD_KEYS = { tags: 'tags', characters: 'characters', works: 'works', authors: 'authors', shelfTags: 'shelfTags' };
function queryComics(params) {
  const sort = params.get('sort') || 'added';
  const key = queryKey(params);
  if (sort !== 'random' && queryCache.list && queryCache.rev === store.revision && queryCache.key === key) {
    return queryCache.list;
  }
  // 失联作品默认隐藏（文件夹已从磁盘消失，等待恢复或清理）；回收站/书签视图各自单独取，不受影响。
  let list = store.comics.filter(c => !c.lost);
  const q = params.get('q') || '';
  const tag = params.get('tag') || '';
  const author = params.get('author') || '';
  const fav = params.get('favorite');
  const collection = params.get('collection') || '';
  const folder = params.get('folder') || '';
  const tagMode = params.get('tagMode') || 'comic';
  const tagField = params.get('tagField') || '';
  if (q) list = list.filter(c => matchQuery(c, q));
  if (collection) list = list.filter(c => c.favorite && (c.collectionId || 'default') === collection);
  if (folder) list = list.filter(c => inFolder(c, folder));
  if (tag) {
    // 默认按分类标签；tagField 指定时查对应字段（登场人物 / 作品 / 作者 / 书架标签）。
    // tagMode=shelf 是旧入口，保持兼容。
    const fieldKey = TAG_FIELD_KEYS[tagField] || (tagMode === 'shelf' ? 'shelfTags' : 'tags');
    const needle = tag.toLowerCase();
    list = list.filter(c => (c[fieldKey] || []).some(t => String(t).toLowerCase() === needle));
  }
  if (author) list = list.filter(c => (c.authors || []).some(a => a.toLowerCase() === author.toLowerCase()));
  if (fav === 'true' || fav === '1') list = list.filter(c => c.favorite);
  const out = sortComics(list, sort);
  if (sort !== 'random') queryCache = { rev: store.revision, key, list: out };
  return out;
}

/** 书签列表：按添加时间倒序，附带作品快照用于书签栏展示（失联/无记录也能显示）。 */
function bookmarksPayload() {
  return [...store.bookmarks].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).map(b => {
    const c = store.comic(b.comicId);
    return { ...b, comic: c ? { id: c.id, title: c.title, coverUrl: publicComic(c).coverUrl, pageCount: c.pageCount, lost: !!c.lost } : null };
  });
}

function previewEntry(e, batchConflict) {
  const conflict = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || sameWork(e, c)));
  return {
    id: e.id, title: e.title, code: e.code, folderName: e.folderName,
    pageCount: e.pageCount, coverUrl: fileUrl(e.cover), bracketTags: e.bracketTags,
    conflict: conflict ? { id: conflict.id, title: conflict.title, folderName: conflict.folderName, inBatch: !!batchConflict } : null
  };
}

async function handle(req, res, u) {
  const p = u.pathname;
  const method = req.method.toUpperCase();
  const body = method === 'POST' || method === 'PATCH' || method === 'PUT' ? await readBody(req) : {};

  if (p === '/api/bootstrap' && method === 'GET') {
    return sendJson(res, 200, bootstrapPayload());
  }

  // 关闭阅读器时调用：把节流中的进度立即落盘。
  if (p === '/api/flush' && method === 'POST') {
    const wasDirty = store._dirty;
    store.flushSave();
    return sendJson(res, 200, { flushed: !!wasDirty });
  }

  if (p === '/api/reader-themes' && method === 'GET') {
    return sendJson(res, 200, { themes: store.data.readerThemes });
  }
  if (p === '/api/reader-themes' && method === 'POST') {
    const name = String(body.name || '').trim();
    const color = String(body.color || '').trim();
    if (!name) return sendJson(res, 400, { error: '方案名称不能为空' });
    if (!/^#[0-9a-f]{6}$/i.test(color)) return sendJson(res, 400, { error: '颜色格式不正确' });
    let t = store.data.readerThemes.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (t) t.color = color;
    else {
      t = { id: idFrom('reader-theme:' + name + ':' + nowISO() + Math.random()), name, color, createdAt: nowISO() };
      store.data.readerThemes.push(t);
    }
    store.save();
    return sendJson(res, 200, { themes: store.data.readerThemes, theme: t });
  }
  if (p === '/api/reader-themes' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    const before = store.data.readerThemes.length;
    store.data.readerThemes = store.data.readerThemes.filter(x => x.id !== id);
    if (store.settings.readerThemeId === id) store.settings.readerThemeId = '';
    if (store.data.readerThemes.length !== before) store.save();
    return sendJson(res, 200, { themes: store.data.readerThemes });
  }
  if (p === '/api/reader-themes/apply' && method === 'POST') {
    const t = store.data.readerThemes.find(x => x.id === String(body.id || ''));
    if (!t) return sendJson(res, 404, { error: '方案不存在' });
    Object.assign(store.settings, { readerBg: t.color, readerBgEnabled: true, readerThemeId: t.id });
    store.save();
    return sendJson(res, 200, { settings: store.settings, themes: store.data.readerThemes });
  }

  if (p === '/api/comics' && method === 'GET') {
    const list = queryComics(u.searchParams);
    const total = list.length;
    // 不传 page 时保持原来的全量返回；传 page 时按 limit 切片，页码自动钳制到有效范围
    const rawPage = u.searchParams.get('page');
    if (rawPage === null) return sendJson(res, 200, { total, items: list.map(c => publicComic(c)) });
    const limit = Math.max(1, Math.min(500, Number(u.searchParams.get('limit')) || 100));
    const rawCols = u.searchParams.get('cols');
    const cols = rawCols === null ? 0 : Math.max(1, Math.min(limit, Number(rawCols) || 0));
    const ranges = cols ? alignedRanges(total, cols, limit) : null;
    const pages = ranges ? ranges.length : Math.max(1, Math.ceil(total / limit));
    const nPage = Number(rawPage);
    const page = Math.max(1, Math.min(Number.isFinite(nPage) ? Math.floor(nPage) || 1 : 1, pages));
    const [from, to] = ranges ? ranges[page - 1] : [(page - 1) * limit, page * limit];
    const pageItems = list.slice(from, to);
    // 当前页作品优先生成缩略图（下一帧起即命中缩略图），不阻塞本次响应。
    queueThumbs(pageItems.filter(c => !c.lost), true);
    return sendJson(res, 200, {
      total, page, pages, limit,
      items: pageItems.map(c => publicComic(c))
    });
  }

  if (p === '/api/home' && method === 'GET') {
    const all = store.comics.filter(c => !c.lost);
    const take = Math.max(2, Math.min(12, Number(store.settings.perRow) || 8));
    return sendJson(res, 200, {
      // 高分榜只认「已发表书评」的评分：只点星星没发表书评、或书评被删掉，都不该继续留在榜上。
      topRated: sortComics(all.filter(c => c.rating > 0 && (c.reviews || []).length > 0), 'rating').slice(0, take).map(c => publicComic(c)),
      newlyAdded: sortComics(all, 'added').slice(0, take).map(c => publicComic(c)),
      favorites: sortComics(all.filter(c => c.favorite), 'added').slice(0, take).map(c => publicComic(c)),
      random: (() => {
        const pool = (u.searchParams.get('pool') || '').split(',').filter(Boolean);
        const picked = pool.length ? pool.map(id => store.comic(id)).filter(c => c && !c.lost) : sortComics(all, 'random').slice(0, 12);
        return picked.slice(0, 12).map(c => publicComic(c));
      })()
    });
  }

  if (p === '/api/profile' && method === 'GET') {
    const all = store.comics.filter(c => !c.lost);
    const reviews = [];
    // 书评是用户数据，失联作品的也保留展示；但数字统计一律按可见作品计算。
    for (const c of store.comics) for (const r of c.reviews || []) reviews.push({ ...r, comic: publicComic(c) });
    reviews.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return sendJson(res, 200, {
      user: store.data.user,
      favorites: sortComics(all.filter(c => c.favorite), 'added').map(c => publicComic(c)),
      reviews,
      stats: {
        comics: all.length,
        favorites: all.filter(c => c.favorite).length,
        reviews: reviews.length,
        avgRating: (() => { const r = all.filter(c => c.rating > 0 && (c.reviews || []).length); return r.length ? +(r.reduce((s, c) => s + c.rating, 0) / r.length).toFixed(1) : 0; })()
      }
    });
  }

  if (p === '/api/comics/move' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const col = store.collection(String(body.collectionId || ''));
    if (!col) return sendJson(res, 400, { error: '目标收藏夹不存在' });
    const titles = [], failed = [];
    for (const id of ids) {
      const c = store.comic(id);
      if (!c || !c.favorite || c.lost) { failed.push({ id, title: c?.title || '', error: '作品未收藏或已失联' }); continue; }
      c.collectionId = col.id; titles.push(c.title);
    }
    if (titles.length) store.save();
    return sendJson(res, 200, { moved: titles.length, titles, failed, collectionId: col.id });
  }

  const rec = p.match(/^\/api\/comics\/([^/]+)\/recommendations$/);
  if (rec && method === 'GET') {
    const c = store.comic(decodeURIComponent(rec[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const matches = recommend(c, store.comics);
    const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit')) || 100));
    return sendJson(res, 200, {
      total: matches.length,
      items: matches.slice(0, limit).map(m => ({
        ...publicComic(m.comic), sharedCount: m.sharedCount, sharedTags: m.sharedTags,
        similarity: Number(m.similarity.toFixed(4))
      }))
    });
  }

  const detail = p.match(/^\/api\/comics\/([^/]+)$/);
  if (detail && method === 'GET') {
    const c = store.comic(decodeURIComponent(detail[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    return sendJson(res, 200, publicComic(c, true));
  }

  if (detail && method === 'DELETE') {
    const c = store.comic(decodeURIComponent(detail[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const removed = store.removeComic(c.id);
    return sendJson(res, 200, { removed, title: c.title });
  }

  if (p === '/api/comics/batch-delete' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const titles = ids.map(id => store.comic(id)).filter(Boolean).map(c => c.title);
    const removed = store.removeComics(ids);
    return sendJson(res, 200, { removed, titles });
  }

  if (p === '/api/comics/unfavorite' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const titles = [];
    for (const id of ids) {
      const c = store.comic(id);
      if (c && c.favorite) { c.favorite = false; delete c.collectionId; titles.push(c.title); }
    }
    if (titles.length) store.save();
    return sendJson(res, 200, { unfavorited: titles.length, titles });
  }

  if (p === '/api/comics/recycle' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    return sendJson(res, 200, recycleIds(ids));
  }

  if (p === '/api/bookmarks' && method === 'GET') {
    return sendJson(res, 200, { items: bookmarksPayload() });
  }
  if (p === '/api/bookmarks' && method === 'POST') {
    const reason = String(body.reason ?? '').trim().slice(0, 500);
    // 带 id 只改原因；否则按「作品 + 页码」新增或覆盖，保证同一页只有一个书签
    if (body.id) {
      const b = store.bookmarks.find(x => x.id === String(body.id));
      if (!b) return sendJson(res, 404, { error: '书签不存在' });
      b.reason = reason; b.updatedAt = nowISO();
      store.save();
      return sendJson(res, 200, { items: bookmarksPayload(), bookmark: b });
    }
    const comicId = String(body.comicId || ''), page = Number(body.page);
    const c = store.comic(comicId);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    if (c.lost) return sendJson(res, 400, { error: '失联作品无法添加书签' });
    if (!Number.isInteger(page) || page < 0 || page >= c.pageCount) return sendJson(res, 400, { error: '页码超出范围' });
    let b = store.bookmarks.find(x => x.comicId === comicId && x.page === page);
    if (b) { b.reason = reason; b.updatedAt = nowISO(); }
    else {
      b = { id: idFrom('bookmark:' + comicId + ':' + page), comicId, page, reason, createdAt: nowISO() };
      store.bookmarks.push(b);
    }
    store.save();
    return sendJson(res, 200, { items: bookmarksPayload(), bookmark: b });
  }
  if (p === '/api/bookmarks' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    const before = store.bookmarks.length;
    store.data.bookmarks = store.bookmarks.filter(x => x.id !== id);
    if (store.bookmarks.length !== before) store.save();
    return sendJson(res, 200, { items: bookmarksPayload(), removed: before - store.bookmarks.length });
  }

  if (p === '/api/recycle' && method === 'GET') {
    return sendJson(res, 200, listRecycle());
  }
  if (p === '/api/recycle/restore' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    return sendJson(res, 200, restoreIds(ids));
  }
  if (p === '/api/recycle/purge' && method === 'POST') {
    const ids = Array.isArray(body.ids) && body.ids.length ? body.ids.map(String) : null;
    return sendJson(res, 200, purgeIds(ids));
  }

  const action = p.match(/^\/api\/comics\/([^/]+)\/(rate|review|favorite|like|meta|progress|refresh|shelfTag|habit|fetch-metadata)$/);
  if (action && method === 'POST') {
    const c = store.comic(decodeURIComponent(action[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const what = action[2];
    // 阅读进度：翻页时高频触发。只改内存 + 节流写盘，且跳过 collectPages（不扫描几百页目录），
    // 避免每翻一页就同步写 3.1MB 并遍历磁盘——这是书库大时阅读卡顿的主因。
    if (what === 'progress') {
      c.progress = Math.max(0, Number(body.page) || 0);
      c.lastRead = nowISO();
      store.saveSoon();
      return sendJson(res, 200, { ok: true, progress: c.progress });
    }
    if (what === 'rate') {
      c.rating = Math.max(0, Math.min(5, Number(body.score) || 0));
    } else if (what === 'review') {
      const text = String(body.text || '').trim();
      if (!text) return sendJson(res, 400, { error: '书评不能为空' });
      c.reviews = c.reviews || [];
      c.reviews.unshift({ id: idFrom(nowISO() + Math.random()), text, score: Number(body.score) || c.rating || 0, createdAt: nowISO() });
      if (body.score) c.rating = Math.max(0, Math.min(5, Number(body.score)));
    } else if (what === 'favorite') {
      const on = body.value === undefined ? !c.favorite : !!body.value;
      if (on && c.lost) return sendJson(res, 400, { error: '失联作品无法收藏' });
      c.favorite = on;
      if (on) {
        const want = String(body.collectionId || c.collectionId || 'default');
        c.collectionId = store.collection(want) ? want : 'default';
      } else delete c.collectionId;
    } else if (what === 'like') {
      c.liked = body.value === undefined ? !c.liked : !!body.value;
    } else if (what === 'meta') {
      for (const k of ['title', 'code', 'description', 'uploader']) if (k in body) c[k] = String(body[k] || '');
      for (const k of ['tags', 'authors', 'characters', 'works']) if (Array.isArray(body[k])) c[k] = uniq(body[k].map(String));
      c.metaSource = 'manual'; c.metaUpdatedAt = nowISO();
    } else if (what === 'refresh') {
      const { pages, chapters } = collectPages(c.path);
      if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    } else if (what === 'fetch-metadata') {
      if (!c.code) return sendJson(res, 400, { error: '请先填写禁漫号' });
      let remote;
      try {
        remote = await fetchOnline(c.code, store.settings, { strict: true, force: true, retry: true });
      } catch (e) {
        return sendJson(res, 400, { error: '抓取失败：' + (e.message || '网络不可达或被网站拦截') });
      }
      if (!remote) return sendJson(res, 400, { error: '抓取失败：未解析到作品信息' });
      // 明确点击抓取时，用网站的分类标签/作者/人物覆盖旧的文件夹伪标签。
      applyMetadata(c, remote, 'online', { replaceLists: true });
      c.metaFetchedAt = nowISO(); // 标记为已抓取，批量抓取据此跳过，手工编辑来源后也不重复抓
      if (remote.publishDate) c.publishDate = remote.publishDate;
      if (remote.code) c.code = remote.code;
    } else if (what === 'habit') {
      const id = String(body.habitId || '').trim();
      if (id && !HABIT_IDS.has(id)) return sendJson(res, 400, { error: '未知的阅读习惯' });
      if (id) c.habitId = id; else delete c.habitId;
    } else if (what === 'shelfTag') {
      c.shelfTags = c.shelfTags || [];
      const t = String(body.tag || '').trim();
      if (!t) return sendJson(res, 400, { error: '标签不能为空' });
      c.shelfTags = body.remove ? c.shelfTags.filter(x => x !== t) : uniq([...c.shelfTags, t]);
    }
    store.upsertComic(c);
    return sendJson(res, 200, publicComic(c, true));
  }

  const delReview = p.match(/^\/api\/comics\/([^/]+)\/review\/([^/]+)$/);
  if (delReview && method === 'DELETE') {
    const c = store.comic(decodeURIComponent(delReview[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    c.reviews = (c.reviews || []).filter(r => r.id !== delReview[2]);
    // 评分依附于已发表的书评：删掉最后一条书评就把分数清零，
    // 否则作品会顶着旧分数继续出现在首页「推荐高分作品」里。
    c.rating = c.reviews.length ? Math.max(0, ...c.reviews.map(r => Number(r.score) || 0)) : 0;
    store.upsertComic(c);
    return sendJson(res, 200, publicComic(c, true));
  }

  if (p === '/api/fs/browse' && method === 'POST') {
    return sendJson(res, 200, browseFolders(body.path));
  }

  if ((p === '/api/fs/pick-folder' || p === '/api/fs/pick-file') && method === 'POST') {
    const r = await pickDialog(p === '/api/fs/pick-folder' ? 'folder' : 'file');
    if (r.error) return sendJson(res, 400, { error: r.error });
    return sendJson(res, 200, r);
  }

  if (p === '/api/library/preview' && method === 'POST') {
    const root = normalizePath(body.path);
    const { entries, errors } = scanRoot(root);
    if (root) previewRoots.add(root.toLowerCase());
    const seen = [];
    const items = entries.map(e => {
      const prev = seen.find(x => sameWork(e, x));
      if (!prev) seen.push({ id: e.id, title: e.title, code: e.code, folderName: e.folderName });
      return previewEntry(e, prev ? { ...prev, inBatch: true } : null);
    });
    return sendJson(res, 200, {
      root, errors, entries: items,
      conflictCount: items.filter(x => x.conflict).length
    });
  }

  if (p === '/api/library/add' && method === 'POST') {
    const root = normalizePath(body.path);
    const { entries, errors } = scanRoot(root);
    if (errors.length) return sendJson(res, 400, { error: errors.join('; ') });
    const skipDuplicates = body.skipDuplicates !== false;
    const added = [], skipped = [];
    const addedEntries = [];
    const settings = { ...store.settings, onlineMetadata: !!body.onlineMetadata || store.settings.onlineMetadata };
    for (const e of entries) {
      const batchHit = addedEntries.find(x => sameWork(e, x));
      const batchConflict = batchHit ? { id: '', title: batchHit.title, folderName: batchHit.folderName } : null;
      // 从回收站还原的文件夹：恢复原来的失联记录，保留评分/书评等数据
      const lost = store.comics.find(c => c.lost && (c.id === e.id || sameWork(e, c)));
      if (lost) {
        const fresh = comicFromEntry(e);
        Object.assign(lost, {
          path: fresh.path, folderPath: fresh.path, folderName: fresh.folderName,
          cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: root
        });
        delete lost.lost; delete lost.recycledPath; delete lost.recycledAt;
        store.save();
        addedEntries.push(e);
        added.push(previewEntry(e));
        continue;
      }
      const existing = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || sameWork(e, c)));
      if (existing) {
        if (skipDuplicates || !body.overwrite) { skipped.push(previewEntry(e, batchConflict)); continue; }
      }
      let comic = comicFromEntry(e);
      if (body.html) {
        const meta = parseMetadataAny(body.html, comic.code);
        applyMetadata(comic, meta, 'html', { replaceLists: true });
        if (meta.publishDate) comic.publishDate = meta.publishDate;
      }
      await enrich(comic, { settings });
      comic.folderRoot = root;
      const item = previewEntry(e);
      store.upsertComic(comic);
      addedEntries.push(e);
      added.push(item);
    }
    store.addFolder(root);
    queueThumbs(store.comics.filter(c => !c.lost && c.cover && (c.folderRoot || '').toLowerCase() === root.toLowerCase()), true);
    return sendJson(res, 200, { added: added.length, skipped: skipped.length, entries: added, conflicts: skipped, root });
  }

  /** 刷新书库：重新扫描已添加的根目录，发现新作品并同步已有作品的磁盘派生信息。 */
  if (p === '/api/library/refresh' && method === 'POST') {
    const settings = { ...store.settings };
    const result = { scanned: 0, added: 0, updated: 0, restored: 0, lost: 0, skipped: 0, unchanged: 0, errors: [] };
    let changed = false;

    // 预建索引：把"每部作品遍历全库"降为 O(1)/O(命中数) 查找，这是刷新卡顿的主因。
    const byId = new Map(), lostById = new Map(), byKey = new Map();
    const keyOf = c => {
      const keys = [];
      const t = String(c.title || '').trim().toLowerCase();
      const code = String(c.code || '').trim().toUpperCase();
      if (t) keys.push('T:' + t);
      if (code) keys.push('C:' + code);
      return keys;
    };
    const indexComic = c => {
      byId.set(c.id, c);
      if (c.lost) { lostById.set(c.id, c); return; }
      for (const k of keyOf(c)) {
        let arr = byKey.get(k);
        if (!arr) byKey.set(k, arr = []);
        if (!arr.includes(c)) arr.push(c);
      }
    };
    for (const c of store.comics) indexComic(c);
    // 按"名称或禁漫号"找非失联作品（与 sameWork 语义一致，只查索引命中的少数候选）。
    const findByWork = e => {
      const seen = new Set();
      for (const k of keyOf(e)) for (const c of (byKey.get(k) || [])) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        if (sameWork(e, c)) return c;
      }
      return null;
    };
    const findLostByWork = e => {
      const direct = lostById.get(e.id);
      if (direct) return direct;
      for (const c of store.comics) if (c.lost && sameWork(e, c)) return c; // 失联数量通常很小
      return null;
    };

    const successRoots = []; // 本次成功扫描的库根（小写），失联检测只针对这些库
    const seenIds = new Set(); // 本次磁盘上实际见到的作品 id
    const seenEntries = []; // 本次所有 entry，用于 id 变化时按名称/禁漫号兜底，避免误判失联

    for (const f of store.folders) {
      if (f.isDuplicates || f.isFailed) continue; // 检视库/失败库由自身逻辑管理，不参与普通书库刷新
      const root = f.path;
      const { entries, errors } = scanRoot(root);
      if (errors.length) { result.errors.push(...errors); continue; } // 整库失败：跳过该库，避免误判整库失联
      successRoots.push(root.toLowerCase());
      const addedEntries = []; // 同一批扫描里的重复作品只收一部
      for (const e of entries) {
        result.scanned++;
        seenIds.add(e.id);
        seenEntries.push(e);
        if (addedEntries.some(x => sameWork(e, x))) { result.skipped++; continue; }

        // 直接用对象引用改字段，循环结束统一落盘；不再逐条 upsert（每条都会全量写 3.1MB）。
        const byIdHit = byId.get(e.id);
        if (byIdHit) {
          const disk = { path: e.path, folderPath: e.path, folderName: e.folderName, cover: e.cover, pageCount: e.pageCount, chapters: e.chapters, folderRoot: root };
          // 标题/禁漫号以文件夹名为准重新解析（用户手工或在线抓取改过的保留）。
          if (!byIdHit.metaSource || byIdHit.metaSource === 'local') {
            disk.title = e.title;
            disk.code = e.code || '';
          }
          if (Object.keys(disk).some(k => JSON.stringify(byIdHit[k]) !== JSON.stringify(disk[k]))) {
            Object.assign(byIdHit, disk); result.updated++; changed = true;
          } else result.unchanged++;
          continue;
        }

        // 文件夹重新出现：恢复失联记录（同名/同号也认），保留评分、书评、收藏、进度
        const lost = findLostByWork(e);
        if (lost) {
          const fresh = comicFromEntry(e);
          Object.assign(lost, {
            path: fresh.path, folderPath: fresh.path, folderName: fresh.folderName,
            cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: root
          });
          delete lost.lost; delete lost.recycledPath; delete lost.recycledAt; delete lost.lostAt;
          lostById.delete(lost.id); indexComic(lost);
          addedEntries.push(e); result.restored++; changed = true;
          continue;
        }

        // 不同路径但名称/禁漫号相同：按现有规则视为重复，不覆盖已有记录
        if (findByWork(e)) { result.skipped++; continue; }

        const comic = comicFromEntry(e);
        await enrich(comic, { settings });
        comic.folderRoot = root;
        store.comics.push(comic); indexComic(comic);
        addedEntries.push(e); result.added++; changed = true;
      }
    }

    // 失联检测：本次成功扫描的书库里，库中有记录但磁盘没见到的作品 → 标记失联（保留数据，隐藏，回来可自动恢复）。
    for (const c of store.comics) {
      if (c.lost || c.inDuplicates || c.inFailed) continue;
      const fr = String(c.folderRoot || '').toLowerCase();
      if (!fr || !successRoots.includes(fr)) continue; // 不属于本次成功扫描的库，跳过
      if (seenIds.has(c.id)) continue;
      // id 因文件夹改名/移动而变化时，按名称或禁漫号兜底认领，避免真身被误标失联
      if (seenEntries.some(e => sameWork(e, c))) continue;
      c.lost = true; c.lostAt = nowISO(); result.lost++; changed = true;
    }

    // 刷新时一并自愈检视库：修裂图封面、把失去正主的孤儿转正、清理已消失的失联记录。
    try {
      const heal = healDuplicates();
      result.healedCovers = heal.repairedCovers;
      result.promoted = heal.promoted;
      result.droppedLost = heal.droppedLost;
      if (heal.repairedCovers || heal.promoted || heal.droppedLost) changed = true;
    } catch (e) { result.errors.push('检视库自愈失败：' + e.message); }

    if (changed) store.save(); // 整批只写一次盘
    // 封面统一走 /thumb 按需生成（列表分页已对当前页优先生成），
    // 不再因刷新就把全库 2500+ 部排进高优队列，避免刷完仍持续吃磁盘 I/O 造成卡顿。
    return sendJson(res, 200, result);
  }

  /** 重复作品：扫描清单 + 已移入 duplicates/ 的文件夹。 */
  if (p === '/api/duplicates' && method === 'GET') {
    const found = findDuplicates(), stored = listDuplicates();
    return sendJson(res, 200, {
      pending: found.items, pendingCount: found.count,
      items: stored.items, count: stored.count, duplicatesDir: DUPLICATES_DIR
    });
  }

  /** 设置页状态计数：纯内存，不触发扫描（点击「检测并处理」才扫全盘）。 */
  if (p === '/api/duplicates/status' && method === 'GET') {
    return sendJson(res, 200, duplicateStatus());
  }

  /** 重复作品轻量清单：只读内存里的检视库记录，不扫描磁盘（供比对弹窗秒开）。 */
  if (p === '/api/duplicates/list' && method === 'GET') {
    return sendJson(res, 200, listDuplicates());
  }

  /** 单个重复件的并排比对：两个真实文件夹的体积/页数/封面事实。 */
  if (p === '/api/duplicates/compare' && method === 'GET') {
    const d = compareDuplicate(u.searchParams.get('id') || '');
    return d ? sendJson(res, 200, d) : sendJson(res, 404, { error: '未找到该重复件' });
  }

  /** 按禁漫号快捷抓取正确作品名：纯查询不写库，返回给比对弹窗填入表单供确认。 */
  if (p === '/api/duplicates/fetch' && method === 'POST') {
    const code = String(body.code || '').trim();
    const html = String(body.html || '');
    if (!code && !html) return sendJson(res, 400, { error: '请先填写禁漫号，或粘贴作品页 HTML' });
    let remote;
    try {
      // 粘贴的页面 HTML 完全离线解析，不受站点 403 / 反爬影响。
      remote = html
        ? parseMetadataAny(html, code)
        : await fetchOnline(code, store.settings, { strict: true, force: true, retry: true });
    } catch (e) {
      return sendJson(res, 400, { error: (html ? '解析粘贴的页面失败：' : '抓取失败：') + (e.message || '网络不可达或被网站拦截') });
    }
    if (!remote || !remote.title || isSiteName(remote.title)) return sendJson(res, 400, {
      error: remote && remote.title
        ? '只抓到了站点名（' + remote.title + '），说明该地址返回的不是作品详情页；请在设置里更换站点地址，或用「粘贴页面 HTML」'
        : (html ? '粘贴的内容里没找到作品名（可能是登录页 / 验证页），请复制作品详情页的源代码' : '未抓到作品名，请检查禁漫号或网络')
    });
    return sendJson(res, 200, {
      title: remote.title, code: remote.code || code,
      tags: remote.tags || [], authors: remote.authors || [], characters: remote.characters || [], works: remote.works || [],
      description: remote.description || '', uploader: remote.uploader || '', publishDate: remote.publishDate || ''
    });
  }

  /** 编辑正主或移出件的信息，并把改动作用到磁盘文件夹名上。 */
  if (p === '/api/duplicates/edit' && method === 'POST') {
    const c = store.comic(String(body.id || ''));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    try {
      return sendJson(res, 200, editComicInfo(c, body));
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  /** 手动触发检视库自愈（修裂图、孤儿转正、清理失联）。 */
  if (p === '/api/duplicates/heal' && method === 'POST') {
    const r = healDuplicates();
    if (r.repairedCovers || r.promoted || r.droppedLost) store.save();
    return sendJson(res, 200, r);
  }

  /** 确认重复：把重复件移入回收站并清除检视标记。 */
  if (p === '/api/duplicates/delete' && method === 'POST') {
    return sendJson(res, 200, deleteDuplicates(body.ids));
  }

  /** 把勾选的重复文件夹移入检视库供比对。 */
  if (p === '/api/duplicates/move' && method === 'POST') {
    return sendJson(res, 200, moveDuplicates(body.ids));
  }

  /** 误判纠正：把检视库里的作品移回原书库。 */
  if (p === '/api/duplicates/restore' && method === 'POST') {
    return sendJson(res, 200, restoreDuplicates(body.ids));
  }

  /** 反向替换：正主进回收站，检视库这份接管它在书库的位置（保留评分/书评/进度/书签）。 */
  if (p === '/api/duplicates/replace' && method === 'POST') {
    try {
      return sendJson(res, 200, replaceKeeper(body.id || ''));
    } catch (e) {
      return sendJson(res, e.status || 400, { error: e.message || '替换失败' });
    }
  }

  /** 在项目根目录下打开 duplicates/ 文件夹（仅桌面客户端可用）。 */
  if (p === '/api/duplicates/open' && method === 'POST') {
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      fs.mkdirSync(DUPLICATES_DIR, { recursive: true });
      await el.shell.openPath(DUPLICATES_DIR);
      return sendJson(res, 200, { ok: true, path: DUPLICATES_DIR });
    } catch (e) {
      return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') });
    }
  }

  /* ---------- 批量抓取失败件 ---------- */
  if (p === '/api/failed/list' && method === 'GET') return sendJson(res, 200, listFailed());
  if (p === '/api/failed/status' && method === 'GET') return sendJson(res, 200, failedStatus());
  if (p === '/api/failed/restore' && method === 'POST') return sendJson(res, 200, restoreFailed(body.ids));
  if (p === '/api/failed/open' && method === 'POST') {
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件' });
      const file = writeFailureList();
      if (el.shell.showItemInFolder) el.shell.showItemInFolder(file);
      else await el.shell.openPath(path.dirname(file));
      return sendJson(res, 200, { ok: true, path: path.dirname(file), listFile: FAILED_LIST_FILE });
    } catch (e) { return sendJson(res, 400, { error: '打开名单位置失败：' + (e.message || '') }); }
  }
  if (p === '/api/failed/open-list' && method === 'POST') {
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件' });
      const file = writeFailureList();
      await el.shell.openPath(file);
      return sendJson(res, 200, { ok: true, path: file });
    } catch (e) { return sendJson(res, 400, { error: '打开失败名单失败：' + (e.message || '') }); }
  }

  /** 左侧导航拖拽：重排顺序 + 改变层级（1 一级 / 2 本地库下二级）。 */
  if (p === '/api/library/reorder' && method === 'POST') {
    let ok;
    if (Array.isArray(body.items)) {
      ok = store.setFolderTree(body.items.map(x => ({ path: x && x.path, level: x && x.level })));
    } else {
      ok = store.reorderFolders(Array.isArray(body.paths) ? body.paths.map(String) : []);
    }
    if (!ok) return sendJson(res, 400, { error: '书库顺序无效（与当前书库不一致），请刷新后重试' });
    return sendJson(res, 200, { ok: true,
      folders: store.folders.map(f => f.path),
      tree: store.folders.map(f => ({ path: f.path, level: f.level || 2 })) });
  }

  /** 只改导航显示名，不触碰磁盘文件夹真实名称。 */
  if (p === '/api/library/rename' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const f = store.renameFolderDisplay(root, body.name);
      return sendJson(res, 200, { ok: true, path: f.path, name: f.name });
    } catch (e) { return sendJson(res, 400, { error: e.message || '重命名失败' }); }
  }

  /** 右键菜单：提升为一级 / 收回二级。 */
  if (p === '/api/library/level' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const f = store.setFolderLevel(root, body.level);
      return sendJson(res, 200, { ok: true, path: f.path, level: f.level || 2 });
    } catch (e) { return sendJson(res, 400, { error: e.message || '层级调整失败' }); }
  }

  /** 右键菜单：书库属性（占用空间、真实文件夹名、作品数、当前层级）。 */
  if (p === '/api/library/info' && method === 'POST') {
    const root = normalizePath(body.path);
    const f = folderEntry(root);
    if (!f) return sendJson(res, 404, { error: '书库不存在' });
    const exists = fs.existsSync(root);
    const stats = exists ? folderStats(root) : { bytes: 0, files: 0, dirs: 0, truncated: false, error: '' };
    return sendJson(res, 200, {
      path: root,
      name: f.name || path.basename(root),
      realName: path.basename(root),
      level: f.level || 2,
      isDuplicates: !!f.isDuplicates,
      exists,
      comics: store.comics.filter(c => !c.lost && inFolder(c, root)).length,
      ...stats
    });
  }

  /** 右键菜单：在系统文件管理器中定位书库文件夹。 */
  if (p === '/api/library/reveal' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      await el.shell.showItemInFolder(root);
      return sendJson(res, 200, { ok: true, path: root });
    } catch (e) { return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') }); }
  }

  /** 右键菜单：把书库文件夹整体移动到其他位置，并同步所有作品路径。 */
  if (p === '/api/library/move' && method === 'POST') {
    const src = normalizePath(body.path);
    const parent = normalizePath(body.parent);
    const f = folderEntry(src);
    if (!f) return sendJson(res, 404, { error: '书库不存在' });
    if (f.isDuplicates) return sendJson(res, 400, { error: '重复检视库由程序管理，不能整体移动' });
    if (!parent || !fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
      return sendJson(res, 400, { error: '目标文件夹不存在' });
    }
    if (isUnder(parent, src)) return sendJson(res, 400, { error: '不能移动到书库自身内部' });
    if (isAppDir(parent)) return sendJson(res, 400, { error: '不能移动到程序目录内' });
    if (!fs.existsSync(src)) return sendJson(res, 400, { error: '原书库文件夹已不存在' });
    const dest = uniqueFolderDest(path.join(parent, path.basename(src)));
    if (dest.toLowerCase() === src.toLowerCase()) return sendJson(res, 200, { ok: true, path: src, moved: 0 });
    try {
      moveFolderOnDisk(src, dest);
      try {
        const r = store.relocateFolder(src, dest);
        return sendJson(res, 200, { ok: true, path: dest, moved: r.comics });
      } catch (e) {
        // 数据更新失败时把文件夹搬回去，避免只剩一半状态
        try { moveFolderOnDisk(dest, src); } catch (_) { /* 尽力回滚 */ }
        throw e;
      }
    } catch (e) { return sendJson(res, 400, { error: '移动失败：' + (e.message || '') }); }
  }

  if (p === '/api/library/remove' && method === 'POST') {
    const root = normalizePath(body.path);
    const before = store.comics.length;
    store.data.comics = store.comics.filter(c => !(c.folderRoot || '').toLowerCase().startsWith(root.toLowerCase()));
    store.data.folders = store.folders.filter(f => f.path.toLowerCase() !== root.toLowerCase());
    store.save();
    return sendJson(res, 200, { removed: before - store.comics.length });
  }

  /** 书库文件夹已从磁盘消失时，允许一键移除这些书库及其记录（不碰磁盘）。 */
  if (p === '/api/library/remove-missing' && method === 'POST') {
    const missing = store.folders.filter(f => !fs.existsSync(f.path));
    if (!missing.length) return sendJson(res, 200, { removed: 0, folders: [] });
    const paths = missing.map(f => f.path.toLowerCase());
    const before = store.comics.length;
    store.data.comics = store.comics.filter(c => !paths.some(r => (c.folderRoot || '').toLowerCase().startsWith(r)));
    store.data.folders = store.folders.filter(f => !paths.includes(f.path.toLowerCase()));
    store.save();
    return sendJson(res, 200, { removed: before - store.comics.length, folders: missing.map(f => f.path) });
  }

  /** 失联作品（本地文件夹已不存在）直接移除记录，不尝试移入回收站。 */
  if (p === '/api/comics/purge-lost' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const set = new Set(ids);
    // all=true 时清理全部失联记录（用于设置页一键清理）；否则只清理传入的 id。
    // 只处理「文件夹从书库消失」的失联记录；有 recycledPath 的是真回收站条目，由回收站自己清空。
    const targets = store.comics.filter(c => c.lost && !c.recycledPath && (body.all === true || set.has(c.id))).map(c => c.id);
    return sendJson(res, 200, { removed: store.removeComics(targets) });
  }

  if (p === '/api/collections' && method === 'POST') {
    try { store.addCollection(body.name); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 200, { collections: collectionsPayload() });
  }
  if (p === '/api/collections/rename' && method === 'POST') {
    try { store.renameCollection(String(body.id || ''), body.name); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 200, { collections: collectionsPayload() });
  }
  if (p === '/api/collections' && method === 'DELETE') {
    try { return sendJson(res, 200, { movedBack: store.removeCollection(String(u.searchParams.get('id') || '')), collections: collectionsPayload() }); }
    catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  if (p === '/api/shelf-tags' && method === 'POST') {
    const t = String(body.tag || '').trim();
    if (!t) return sendJson(res, 400, { error: '标签不能为空' });
    store.addShelfTag(t);
    return sendJson(res, 200, { shelfTags: store.shelfTags });
  }
  if (p === '/api/shelf-tags' && method === 'DELETE') {
    store.removeShelfTag(String(u.searchParams.get('tag') || ''));
    return sendJson(res, 200, { shelfTags: store.shelfTags });
  }

  // 网络代理：查看/应用设置。应用后立刻对 Chromium 网络栈生效，无需重启。
  if (p === '/api/proxy/status' && method === 'GET') {
    return sendJson(res, 200, { proxy: store.settings.proxy || '', system: await detectProxyAuto() });
  }
  if (p === '/api/proxy/apply' && method === 'POST') {
    const value = 'proxy' in body ? String(body.proxy || '').trim() : (store.settings.proxy || '');
    if (value && value !== 'off' && value !== 'auto' && value !== 'system') {
      const n = normalizeProxy(value);
      if (!/^https?:\/\/[^/:]+:\d+$/.test(n)) return sendJson(res, 400, { error: '代理地址格式应为 http://127.0.0.1:10810' });
    }
    const applied = await applyProxy(value).catch(e => { throw new Error('应用代理失败：' + e.message); });
    store.settings.proxy = value;
    store.save();
    return sendJson(res, 200, { proxy: value, applied, system: detectSystemProxy() });
  }
  if (p === '/api/proxy/test' && method === 'POST') {
    const url = String(body.url || 'https://www.baidu.com');
    const r = await probeProxy(url, Number(body.timeout) || 12000);
    return sendJson(res, 200, r);
  }

  if (p === '/api/settings' && method === 'POST') {
    if ('defaultHabitId' in body && !HABIT_IDS.has(String(body.defaultHabitId))) return sendJson(res, 400, { error: '未知的阅读习惯' });
    if ('autoReadInterval' in body) {
      const n = Number(body.autoReadInterval);
      if (!Number.isFinite(n) || n < 1 || n > 60) return sendJson(res, 400, { error: '翻页间隔需为 1–60 秒' });
      body.autoReadInterval = Math.round(n);
    }
    // 通用快捷键面板：所有 hotkey* 字段统一按 e.code 组合校验，避免写入非法/危险值。
    for (const k of Object.keys(body)) {
      if (k !== 'autoReadHotkey' && !/^hotkey[A-Za-z0-9]+$/.test(k)) continue;
      const h = String(body[k] ?? '');
      if (h.length > 64 || !/^[A-Za-z0-9+]*$/.test(h)) return sendJson(res, 400, { error: '快捷键格式无效' });
      body[k] = h;
    }
    Object.assign(store.settings, body);
    store.save();
    return sendJson(res, 200, { settings: store.settings });
  }
  if (p === '/api/user' && method === 'POST') {
    Object.assign(store.data.user, body);
    store.save();
    return sendJson(res, 200, { user: store.data.user });
  }

  if (p === '/api/metadata/batch-status' && method === 'GET') {
    return sendJson(res, 200, batchStatus());
  }

  if (p === '/api/metadata/batch-fetch' && method === 'POST') {
    if (batchFetch.running) return sendJson(res, 409, { error: '批量抓取正在进行中' });
    // scope=failed：只抓失败库里的作品（含软件错误误标的），先清标记再抓这一批，不掺入全库待抓取件。
    if (body.scope === 'failed') return sendJson(res, 200, startFailedRetry(body.ids));
    const targets = batchPending();
    if (!targets.length) return sendJson(res, 200, { started: false, total: 0, scope: 'pending', message: '没有需要抓取的作品（已抓取过的自动跳过）' });
    return sendJson(res, 200, startBatch(targets));
  }

  // 失败栏一键重抓：只抓失败库里的作品，先清掉 inFailed 标记再重抓这一批。
  // 换好站点地址后点它即可，不必先手动「全部移出失败栏」再回设置页。
  if (p === '/api/failed/retry' && method === 'POST') {
    if (batchFetch.running) return sendJson(res, 409, { error: '批量抓取正在进行中，请稍候' });
    return sendJson(res, 200, startFailedRetry(body.ids));
  }

  if (p === '/api/metadata/batch-cancel' && method === 'POST') {
    if (!batchFetch.running) return sendJson(res, 200, { canceled: false, message: '当前没有正在进行的批量抓取' });
    batchFetch.cancelRequested = true;
    return sendJson(res, 200, { canceled: true, message: '已请求取消，当前这一部抓完后即停止' });
  }

  // 剪贴板导入：浏览器复制页面 → 软件自动认出作品并写回，不经过网络，不受 Cloudflare 影响。
  if (p === '/api/metadata/clipboard' && method === 'POST') {
    return sendJson(res, 200, importFromClipboard(body));
  }

  if (p === '/api/metadata/import' && method === 'POST') {
    const c = store.comic(body.id);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const meta = parseMetadataAny(body.html, c.code);
    applyMetadata(c, meta, 'html', { replaceLists: true });
    if (meta.publishDate) c.publishDate = meta.publishDate;
    store.upsertComic(c);
    return sendJson(res, 200, publicComic(c, true));
  }

  return sendJson(res, 404, { error: '未找到接口：' + p });
}

/** 使用 Electron 的系统原生文件/文件夹选择对话框（仅在桌面客户端中可用）。 */
async function pickDialog(kind) {
  let el;
  try { el = require('electron'); } catch (_) { return { error: '系统文件夹选择器仅在桌面客户端可用' }; }
  if (!el.dialog) return { error: '系统文件夹选择器仅在桌面客户端可用' };
  const opts = kind === 'folder'
    ? { title: '选择本地书库文件夹', buttonLabel: '选择文件夹', properties: ['openDirectory'] }
    : {
        title: '打开本地文件', buttonLabel: '打开', properties: ['openFile'],
        filters: [{ name: '漫画文件', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'cbz', 'cbr', 'cb7', 'epub', 'zip'] }, { name: '所有文件', extensions: ['*'] }]
      };
  const win = el.BrowserWindow?.getAllWindows?.()[0];
  const r = win ? await el.dialog.showOpenDialog(win, opts) : await el.dialog.showOpenDialog(opts);
  if (r.canceled || !r.filePaths?.length) return { canceled: true, path: '' };
  return { canceled: false, path: r.filePaths[0], dir: path.dirname(r.filePaths[0]) };
}

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.jfif': 'image/jpeg'
};

/** 允许访问的根目录缓存：作品路径都在书库根下，按数据版本重建一次即可，
 *  避免每张图片请求都对 2500+ 条作品做 path.relative。 */
let allowCache = { rev: -1, previewSize: -1, roots: [] };
function allowedRoots() {
  const previewSize = previewRoots.size;
  if (allowCache.rev === store.revision && allowCache.previewSize === previewSize) return allowCache.roots;
  const base = [];
  for (const f of store.folders) if (f.path) base.push(f.path.toLowerCase());
  for (const r of previewRoots) base.push(String(r).toLowerCase());
  const under = (p, r) => p === r || p.startsWith(r + path.sep) || p.startsWith(r + '/');
  const set = new Set(base);
  // 个别作品可能由「打开文件」直接加入、不在书库根下，单独补上（绝大多数都命中 base，跳过）
  for (const c of store.comics) {
    if (!c.path) continue;
    const p = c.path.toLowerCase();
    if (!base.some(r => under(p, r))) set.add(p);
  }
  const roots = [...set];
  allowCache = { rev: store.revision, previewSize, roots };
  return roots;
}
function isAllowed(abs) {
  const lower = abs.toLowerCase();
  return allowedRoots().some(r => lower === r || lower.startsWith(r + path.sep) || lower.startsWith(r + '/'));
}

function serveMedia(res, u) {
  const abs = normalizePath(u.searchParams.get('p') || '');
  if (!abs || !isImage(abs) || !isAllowed(abs) || !fs.existsSync(abs)) {
    res.writeHead(404); return res.end('Not found');
  }
  const stat = fs.statSync(abs);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'public, max-age=3600'
  });
  fs.createReadStream(abs).pipe(res);
}

/** 缩略图：有缓存直接读；没有则按需实时生成一张；纯 Node 无 nativeImage 时回退原图。 */
function serveThumb(res, u) {
  const id = String(u.searchParams.get('id') || '');
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) { res.writeHead(404); return res.end('Not found'); }
  const fp = thumbPath(id);
  if (!fs.existsSync(fp)) {
    const c = store.comic(id);
    if (c && !c.lost && c.cover && fs.existsSync(c.cover)) {
      try { makeThumb(c); } catch (_) {}
    }
    // 生成失败（例如浏览器模式无 Electron nativeImage）：直接回退原图，保证封面不裂
    if (!fs.existsSync(fp)) {
      const c = store.comic(id);
      if (c && c.cover && fs.existsSync(c.cover) && isImage(c.cover) && isAllowed(c.cover)) {
        const abs = c.cover;
        const st = fs.statSync(abs);
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
          'Content-Length': st.size,
          'Cache-Control': 'public, max-age=3600'
        });
        return fs.createReadStream(abs).pipe(res);
      }
      res.writeHead(404); return res.end('Not found');
    }
  }
  const stat = fs.statSync(fp);
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Content-Length': stat.size,
    'Cache-Control': 'public, max-age=86400'
  });
  fs.createReadStream(fp).pipe(res);
}

module.exports = { handle, serveMedia, serveThumb };
