'use strict';

/** 重复作品检视库：把 duplicates/ 当作一个真正的书库。
 *  - 重复件文件夹物理移动到 duplicates/，作品记录保留并标记 inDuplicates / duplicateOf（指向正主）。
 *  - 正主仍在原书库，只在记录上软引用，不复制图片、不占额外空间。
 *  - 检视库视图把正主与重复件并排展示，供人工比对；误判可一键移回原书库。 */

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { scanRoot, collectPages, parseFolderName } = require('./scanner');
const { comicFromEntry } = require('./metadata');
const { nowISO, idFrom, naturalCompare, isAppDir, isUnder } = require('./util');

const DUPLICATES_DIR = path.join(__dirname, '..', 'duplicates');
const DEL_DIR = path.join(__dirname, '..', 'delete');
const FOLDER_NAME = '重复检视库';
const FAILED_DIR = path.join(__dirname, '..', 'failed');

/** 软件程序目录里的东西绝不是漫画，判重/移动时一律排除（防误删）。 */
function isReservedAppPath(p) {
  return isAppDir(p) && !isUnder(p, DUPLICATES_DIR) && !isUnder(p, DEL_DIR) && !isUnder(p, FAILED_DIR);
}

function underRoot(src, root) {
  return src.toLowerCase().startsWith(root.toLowerCase() + path.sep);
}
function inRoot(p, root) {
  return p.toLowerCase() === root.toLowerCase() || underRoot(p, root);
}
function inDuplicatesDir(p) {
  return !!p && inRoot(p, DUPLICATES_DIR);
}

function uniqueDest(base) {
  let dest = base, i = 2;
  while (fs.existsSync(dest)) { dest = base + ' (' + i + ')'; i++; }
  return dest;
}

function moveFolder(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if (!['EXDEV', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/** p 属于哪个已添加书库（取最深的那个，兼容书库互为子目录的情况）。 */
function rootOfPath(p, roots) {
  if (!p) return '';
  const hits = roots.filter(r => inRoot(p, r)).sort((a, b) => b.length - a.length);
  return hits[0] || '';
}
function comicsInRoot(root) {
  return store.comics.filter(c => !c.lost && !c.inDuplicates &&
    (c.folderRoot || '').toLowerCase() === String(root).toLowerCase()).length;
}

/**
 * 还原时的落点父目录。**不能**直接退回「第一个书库 / 书最多的书库」——
 * 那会把 manga 里的作品丢进 cangku。顺序：
 *   1) 原路径的父目录（子目录还在，最精确）
 *   2) 原路径所属书库根（子目录被删了也要回到同一个库）
 *   3) 记录里存过的原书库根（originalRoot，移动时就写下）
 *   4) 同一部作品的正主所在书库（同一个作品用户通常放在同一个库）
 *   5) 记录自己的 folderRoot（若它本来就是普通书库）
 *   6) 兜底：作品最多的书库
 */
function restoreParentFor(c, roots) {
  const usable = roots.filter(r => r && fs.existsSync(r));
  const origParent = c.originalPath ? path.dirname(c.originalPath) : '';
  if (origParent && usable.some(r => inRoot(origParent, r)) && fs.existsSync(origParent)) return origParent;
  const byOrig = rootOfPath(c.originalPath, usable);
  if (byOrig) return byOrig;
  const bySaved = rootOfPath(c.originalRoot, usable);
  if (bySaved) return bySaved;
  const keeper = store.comic(c.duplicateOf);
  const byKeeper = keeper ? rootOfPath(keeper.folderRoot || keeper.path, usable) : '';
  if (byKeeper) return byKeeper;
  const bySelf = rootOfPath(c.folderRoot, usable);
  if (bySelf) return bySelf;
  return [...usable].sort((a, b) => comicsInRoot(b) - comicsInRoot(a))[0] || '';
}

const normTitle = t => String(t || '').trim().toLowerCase();
const normCode = c => String(c || '').trim().toUpperCase();

/** 全角数字转半角 + 统一空白，供分册解析使用。 */
const normSeq = s => String(s || '').trim().toLowerCase()
  .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
  .replace(/[\s　]+/g, ' ');
const SEQ_UNIT = '(?:話|话|巻|卷|章|部|集|篇|回)';
const SEQ_NUM = '(?:[0-9]{1,3}|[一二三四五六七八九十百]+)';

/**
 * 解析标题尾部的「明确分册序号」，返回 { base, seq }；不是明确分册则返回 null。
 * 支持的写法：作品名 1 / 作品名1 / 作品名 二 / 作品名二 / 作品名第二部 / 第2卷 …
 * 只认结尾的序号，且剥离后的前缀至少 2 字，避免把「R18」这类误当分册。
 */
function sequelInfo(title) {
  const t = normSeq(title);
  if (!t) return null;
  let m = t.match(new RegExp('(?:[\\s·・\\-–—_]+|第)(' + SEQ_NUM + ')\\s*' + SEQ_UNIT + '?\\s*$'));
  if (!m) m = t.match(new RegExp('(' + SEQ_NUM + ')\\s*' + SEQ_UNIT + '?\\s*$'));
  if (!m) return null;
  const base = t.slice(0, m.index).replace(/[\s·・\-–—_第]+$/g, '').trim();
  if (base.length < 2) return null;
  return { base, seq: m[1] };
}

/** 两部标题是否为「同一前缀 + 不同明确分册」（第一部/第二部、1/2、一/二 …）。 */
function isSequelPair(a, b) {
  const sa = sequelInfo(a), sb = sequelInfo(b);
  return !!sa && !!sb && sa.base === sb.base && sa.seq !== sb.seq;
}

/** 两份条目是否重复：名称相同或禁漫号相同（禁漫号须非空）。
 *  例外：标题呈明确分册关系（同前缀 + 1/2 或 一/二 等不同序号）时不算重复，
 *  它们属于同一部合集的不同分册。前缀相同但后缀不清晰的情况仍判重，留给用户比对。 */
function sameWork(a, b) {
  if (isSequelPair(a.title, b.title)) return '';
  const ta = normTitle(a.title), tb = normTitle(b.title);
  const ca = normCode(a.code);
  const titleSame = !!ta && ta === tb;
  const codeSame = !!ca && ca === normCode(b.code);
  if (!titleSame && !codeSame) return '';
  return titleSame && codeSame ? '名称与禁漫号均相同' : (titleSame ? '名称相同' : '禁漫号相同');
}

/** 在库里找某份扫描条目的正主：非检视库、非失联、名称/禁漫号相同，取最早入库者。
 *  按标题/禁漫号建索引，只查命中的少数候选，避免每个文件夹都遍历全库（O(N²)）。 */
function buildKeeperIndex() {
  const idx = new Map();
  const add = (key, c) => {
    if (!key) return;
    let arr = idx.get(key);
    if (!arr) idx.set(key, arr = []);
    arr.push(c);
  };
  for (const c of store.comics) {
    // duplicateHandled：用户已经处理过的重复件（还原/确认重复/改用它），不再反复拿来判重。
    if (c.lost || c.inDuplicates || c.duplicateHandled || !c.path || inDuplicatesDir(c.path)) continue;
    add('T:' + normTitle(c.title), c);
    if (normCode(c.code)) add('C:' + normCode(c.code), c);
  }
  return idx;
}
function findKeeper(entry, excludeId, idx) {
  if (!idx) return findKeeperSlow(entry, excludeId);
  const seen = new Set();
  const hits = [];
  for (const key of ['T:' + normTitle(entry.title), 'C:' + normCode(entry.code)]) {
    if (key.endsWith(':') || key === 'C:') continue;
    for (const c of (idx.get(key) || [])) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (c.id !== excludeId && sameWork(entry, c)) hits.push(c);
    }
  }
  hits.sort((a, b) => String(a.addedAt || '').localeCompare(String(b.addedAt || '')));
  return hits[0] || null;
}
function findKeeperSlow(entry, excludeId) {
  const hits = store.comics.filter(c => !c.lost && !c.inDuplicates && !c.duplicateHandled && c.id !== excludeId &&
    c.path && !inDuplicatesDir(c.path) && sameWork(entry, c));
  hits.sort((a, b) => String(a.addedAt || '').localeCompare(String(b.addedAt || '')));
  return hits[0] || null;
}

/**
 * 轻量扫描：只列书库一级文件夹名并解析标题/禁漫号，不进入每个文件夹数图片。
 * 判重只需要名称与禁漫号；旧版 scanRoot 会对 2500 个文件夹逐个 readdirSync，
 * 这是设置页「检测重复」与刷新状态卡顿的主要来源。
 */
function scanFolderNames(root) {
  const out = [];
  let names;
  try {
    names = fs.readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name);
  } catch (_) { return out; }
  for (const name of names) {
    const full = path.join(root, name);
    if (isReservedAppPath(full)) continue;
    const meta = parseFolderName(name);
    out.push({
      id: idFrom(full.toLowerCase()), path: full, folderName: name,
      title: meta.title, code: meta.code, pageCount: 0, cover: ''
    });
  }
  return out;
}

/** 结果缓存：书库目录清单与作品版本号都不变时直接复用，避免每次进设置页都全盘扫描。 */
let dupScanCache = { key: '', value: null, pendingCount: 0 };
/** 纯内存状态：设置页显示计数用，绝不触发磁盘扫描（点击「检测并处理」才扫）。 */
function duplicateStatus() {
  return {
    pendingCount: dupScanCache.value ? dupScanCache.value.count : dupScanCache.pendingCount,
    count: listDuplicates().count,
    scanned: !!dupScanCache.value
  };
}
function dupScanKey(roots) {
  const parts = [String(store.revision)];
  for (const r of roots) {
    try { parts.push(r + ':' + fs.readdirSync(r).length + ':' + Math.floor(fs.statSync(r).mtimeMs)); }
    catch (_) { parts.push(r + ':missing'); }
  }
  return parts.join('|');
}

/** 扫描所有书库（排除检视库），返回「正主之外」的重复文件夹清单（不改动文件）。 */
function findDuplicates() {
  const roots = store.folders.filter(f => !f.isDuplicates && !f.isFailed && !isReservedAppPath(f.path)).map(f => f.path);
  const key = dupScanKey(roots);
  if (dupScanCache.value && dupScanCache.key === key) return dupScanCache.value;
  const items = [];
  const seenIdx = new Map(); // 本次扫描里视为正主的条目，按标题/禁漫号索引，避免两两比较
  const byPath = new Map();
  const keeperIdx = buildKeeperIndex();
  // 注意：这里必须保留 duplicateHandled 的记录——下面靠 own.duplicateHandled
  // 把「比对过、已移回书库」的那份跳过。若在此排除，own 会是 undefined，那句
  // 判断就永远失效，用户会被反复要求判定同一批作品。
  for (const c of store.comics) if (c.path && !c.lost && !c.inDuplicates) byPath.set(c.path.toLowerCase(), c);
  const keysOf = o => {
    const out = [];
    const t = normTitle(o.title), c = normCode(o.code);
    if (t) out.push('T:' + t);
    if (c) out.push('C:' + c);
    return out;
  };
  const addSeen = s => { for (const k of keysOf(s)) { let a = seenIdx.get(k); if (!a) seenIdx.set(k, a = []); a.push(s); } };
  const findSeen = e => {
    const visited = new Set();
    for (const k of keysOf(e)) for (const s of (seenIdx.get(k) || [])) {
      if (visited.has(s.path)) continue;
      visited.add(s.path);
      if (s.path.toLowerCase() === e.path.toLowerCase()) continue;
      const r = sameWork(e, s);
      if (r) return { match: s, reason: r };
    }
    return null;
  };

  for (const root of roots) {
    if (!root || !fs.existsSync(root)) continue;
    const entries = scanFolderNames(root);
    for (const e of entries) {
      if (!e.path || inDuplicatesDir(e.path)) continue;
      const own = byPath.get(e.path.toLowerCase());
      // 已经处理过的那份即使还在书库里，也不再列出来让用户重复处理。
      if (own && own.duplicateHandled) continue;
      const keeper = findKeeper(e, null, keeperIdx);
      let match = null, reason = '';
      if (keeper) {
        // 这份自己已入库且不晚于正主，则它是正主，不列为重复
        if (own && String(own.addedAt || '') <= String(keeper.addedAt || '')) continue;
        match = keeper; reason = sameWork(e, keeper) || '名称或禁漫号相同';
      } else {
        const hit = findSeen(e);
        if (hit) { match = hit.match; reason = hit.reason; }
      }
      if (match) {
        items.push({
          id: e.id, title: e.title, code: e.code || '', folderName: e.folderName,
          path: e.path, pageCount: e.pageCount || 0, reason,
          matchTitle: match.title || '', matchPath: match.path || '', matchCode: match.code || '',
          keeperId: match.id || '', hasRecord: !!own, recordId: own ? own.id : ''
        });
      } else {
        addSeen({ id: e.id, title: e.title, code: e.code || '', path: e.path, addedAt: own ? own.addedAt : '' });
      }
    }
  }
  items.sort((a, b) => naturalCompare(a.title, b.title) || String(a.path || '').localeCompare(String(b.path || '')));
  const value = { items, count: items.length };
  dupScanCache = { key, value, pendingCount: items.length };
  return value;
}

/** 确保检视库已注册为书库（左栏可见、封面可加载）。 */
function ensureFolder() {
  if (!store.folders.some(f => f.isDuplicates)) {
    fs.mkdirSync(DUPLICATES_DIR, { recursive: true });
    store.data.folders.push({ path: DUPLICATES_DIR, name: FOLDER_NAME, isDuplicates: true, addedAt: nowISO() });
    store.save();
  }
}

/** 认领 duplicates/ 里尚无作品记录的文件夹（兼容旧版：记录曾被删除）。 */
function adoptOrphans() {
  ensureFolder();
  fs.mkdirSync(DUPLICATES_DIR, { recursive: true });
  const owned = new Set(store.comics.filter(c => c.inDuplicates && c.path).map(c => c.path.toLowerCase()));
  let dirs = [];
  try { dirs = fs.readdirSync(DUPLICATES_DIR, { withFileTypes: true }); } catch (_) {}
  let added = 0;
  for (const e of dirs) {
    if (e.name.startsWith('.') || !e.isDirectory()) continue;
    const full = path.join(DUPLICATES_DIR, e.name);
    if (owned.has(full.toLowerCase())) continue;
    const { pages, chapters } = collectPages(full);
    if (!pages.length) continue;
    const meta = parseFolderName(e.name);
    const rec = comicFromEntry({
      id: idFrom(full.toLowerCase()), path: full, folderName: e.name,
      title: meta.title, code: meta.code, pageCount: pages.length, cover: pages[0], chapters
    });
    const keeper = findKeeper(rec);
    rec.folderRoot = DUPLICATES_DIR;
    rec.inDuplicates = true;
    rec.duplicateOf = keeper ? keeper.id : '';
    rec.duplicateReason = keeper ? (sameWork(rec, keeper) || '名称或禁漫号相同') : '待比对';
    rec.duplicateAt = nowISO();
    rec.originalPath = '';
    store.upsertComic(rec);
    added++;
  }
  return added;
}

/** 把勾选的重复文件夹移入检视库并保留记录。 */
function moveDuplicates(ids) {
  ensureFolder();
  fs.mkdirSync(DUPLICATES_DIR, { recursive: true });
  const wanted = new Set((ids || []).map(String));
  const available = findDuplicates().items.filter(x => wanted.has(String(x.id)));
  const roots = store.folders.filter(f => !f.isDuplicates && !f.isFailed).map(f => f.path);
  const moved = [], failed = [];
  for (const it of available) {
    try {
      if (!fs.existsSync(it.path) || !fs.statSync(it.path).isDirectory()) throw new Error('文件夹不存在');
      if (!roots.some(r => inRoot(it.path, r))) throw new Error('路径不在已添加书库内');
      if (inDuplicatesDir(it.path)) throw new Error('已在检视库内');
      const dest = uniqueDest(path.join(DUPLICATES_DIR, path.basename(it.path)));
      const keeper = store.comic(it.keeperId) || findKeeper(it);
      moveFolder(it.path, dest);
      // 必须在移动之后重新扫描：移动前算出的 cover 指向旧路径，会导致检视库里全是裂图。
      const { pages, chapters } = collectPages(dest);
      let rec = it.hasRecord ? store.comic(it.recordId) : null;
      if (!rec) rec = comicFromEntry({ id: it.id, path: dest, folderName: path.basename(dest), title: it.title, code: it.code, pageCount: pages.length, cover: pages[0], chapters });
      rec.path = dest; rec.folderPath = dest; rec.folderName = path.basename(dest);
      rec.folderRoot = DUPLICATES_DIR;
      if (pages.length) { rec.cover = pages[0]; rec.pageCount = pages.length; rec.chapters = chapters; }
      rec.inDuplicates = true;
      rec.duplicateOf = keeper ? keeper.id : '';
      rec.duplicateReason = it.reason;
      rec.duplicateAt = nowISO();
      rec.originalPath = it.path;
      // 记住它原本属于哪个书库：子目录以后被删掉也能回到同一个库，而不是落进第一个库。
      rec.originalRoot = rootOfPath(it.path, roots) || path.dirname(it.path);
      store.upsertComic(rec);
      moved.push({ id: rec.id, title: rec.title, from: it.path, to: dest, keeperId: rec.duplicateOf });
    } catch (e) {
      failed.push({ id: it.id, title: it.title, error: e.message });
    }
  }
  return { moved, failed, duplicatesDir: DUPLICATES_DIR };
}

/** 扫描一个真实文件夹得到可比对的事实：图片数、占用字节、最后修改时间。 */
function folderStats(dir) {
  const out = { bytes: 0, files: 0, mtime: 0, firstImage: '' };
  const walk = d => {
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of list) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.isFile()) continue;
      try {
        const st = fs.statSync(full);
        out.bytes += st.size; out.files++;
        if (st.mtimeMs > out.mtime) out.mtime = st.mtimeMs;
        if (!out.firstImage && /\.(jpe?g|png|webp|gif|bmp|avif|jfif)$/i.test(e.name)) out.firstImage = full;
      } catch (_) {}
    }
  };
  walk(dir);
  return out;
}

/** 单个重复件的并排比对数据：两个真实文件夹的事实 + 差异高亮所需字段。 */
function compareDuplicate(id) {
  const c = store.comic(String(id));
  if (!c || !c.inDuplicates) return null;
  const keeper = store.comic(c.duplicateOf);
  const side = (rec, label) => {
    const exists = !!(rec && rec.path && fs.existsSync(rec.path));
    const st = exists ? folderStats(rec.path) : { bytes: 0, files: 0, mtime: 0, firstImage: '' };
    // 顺手修复移动后遗留的失效封面路径（旧版在移动前算 cover，导致检视库裂图）
    if (rec && st.firstImage && (!rec.cover || !fs.existsSync(rec.cover))) {
      rec.cover = st.firstImage;
      try { store.save(); } catch (_) {}
    }
    return {
      label,
      exists,
      id: rec?.id || '', title: rec?.title || '', code: rec?.code || '',
      folderName: rec?.folderName || '', path: rec?.path || '', pageCount: rec?.pageCount || 0,
      coverUrl: exists && rec.cover ? '/thumb?id=' + encodeURIComponent(rec.id) : '',
      bytes: st.bytes, files: st.files, mtime: st.mtime ? new Date(st.mtime).toISOString() : '',
      lost: !!rec?.lost
    };
  };
  return {
    id: c.id, reason: c.duplicateReason || '待比对', duplicateAt: c.duplicateAt || '',
    keeper: side(keeper, '正主（留在原书库的另一份）'),
    item: side(c, '移出件（检视库里的这份）')
  };
}

/**
 * 刷新时自愈检视库：
 *  - 封面指向已失效旧路径（移动前算的）→ 按当前真实目录重算封面/页数，修好裂图；
 *  - 正主已失联或记录不存在 → 它已不再是"重复作品"，转正为普通作品并移回书库。
 * 只动数据与检视库内的文件夹，绝不删除任何文件。
 */
function healDuplicates() {
  const result = { repairedCovers: 0, promoted: 0, promotedIds: [], droppedLost: 0 };
  const roots = store.folders.filter(f => !f.isDuplicates && !f.isFailed && !isReservedAppPath(f.path) && fs.existsSync(f.path)).map(f => f.path);
  for (const c of store.comics.filter(x => x.inDuplicates)) {
    const keeper = store.comic(c.duplicateOf);
    const keeperGone = !keeper || keeper.lost || !keeper.path || !fs.existsSync(keeper.path);
    if (c.path && fs.existsSync(c.path)) {
      const { pages, chapters } = collectPages(c.path);
      if (pages.length && (!c.cover || !fs.existsSync(c.cover))) {
        c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters;
        result.repairedCovers++;
      }
      // 正主没了（唯一实体），或与正主是「同前缀 + 明确分册」（第一部/第二部、1/2、一/二）：
      // 都不属于重复，移回原本所属书库并清除检视标记，让它们能作为独立作品进入合集。
      if (keeperGone || isSequelPair(c.title, keeper && keeper.title)) {
        try {
          const parent = restoreParentFor(c, roots);
          if (!parent) throw new Error('没有可用书库');
          const dest = uniqueDest(path.join(parent, path.basename(c.originalPath || c.path)));
          moveFolder(c.path, dest);
          const fresh = collectPages(dest);
          c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest); c.folderRoot = parent;
          if (fresh.pages.length) { c.cover = fresh.pages[0]; c.pageCount = fresh.pages.length; c.chapters = fresh.chapters; }
          delete c.inDuplicates; delete c.duplicateOf; delete c.duplicateReason; delete c.duplicateAt;
          delete c.originalPath; delete c.originalRoot; delete c.lost; delete c.lostAt;
          c.duplicateHandled = true;
          result.promoted++;
          result.promotedIds.push(c.id);
        } catch (_) { /* 移动失败则保留在检视库，下次再试 */ }
      }
    }
  }
  // 失联记录：磁盘上确实已不存在的，直接移除记录，让"消失的作品"真正消失。
  // 有用户编辑数据（评分/书评/收藏/进度/书签）的仍保留隐藏，避免误丢。
  const bookmarked = new Set(store.bookmarks.map(b => String(b.comicId)));
  // 有 recycledPath 的是真回收站条目（实体文件夹仍在 delete/），不能当失联记录清掉。
  const doomed = store.comics.filter(c => c.lost && !c.inDuplicates && !c.recycledPath && (!c.path || !fs.existsSync(c.path)))
    .filter(c => !c.rating && !(c.reviews || []).length && !c.favorite && !c.progress && !bookmarked.has(String(c.id)))
    .map(c => c.id);
  if (doomed.length) {
    const set = new Set(doomed);
    store.data.comics = store.comics.filter(c => !set.has(c.id));
    result.droppedLost = doomed.length;
  }
  return result;
}

/** 检视库内容：每项带正主快照，供并排比对。 */
function listDuplicates() {
  const items = store.comics.filter(c => c.inDuplicates).map(c => {
    const keeper = store.comic(c.duplicateOf);
    return {
      id: c.id, title: c.title, code: c.code || '', folderName: c.folderName || '',
      path: c.path || '', pageCount: c.pageCount || 0, coverUrl: c.cover ? '/thumb?id=' + encodeURIComponent(c.id) : '',
      reason: c.duplicateReason || '待比对', duplicateAt: c.duplicateAt || '', originalPath: c.originalPath || '',
      keeper: keeper ? {
        id: keeper.id, title: keeper.title, code: keeper.code || '', folderName: keeper.folderName || '',
        path: keeper.path || '', pageCount: keeper.pageCount || 0,
        coverUrl: keeper.cover ? '/thumb?id=' + encodeURIComponent(keeper.id) : '',
        // 正主是否真实存在：失联/记录无路径/文件夹已不在磁盘时为 false。
        // 前端据此把这类孤儿显示成「正主已失联·唯一实体」，不再当待判重项。
        exists: !!(keeper.path && !keeper.lost && fs.existsSync(keeper.path))
      } : null
    };
  });
  items.sort((a, b) => naturalCompare(a.title, b.title));
  return { items, count: items.length, duplicatesDir: DUPLICATES_DIR };
}

/** 误判纠正：把重复件文件夹移回原书库路径，清除检视标记。 */
function restoreDuplicates(ids) {
  const wanted = new Set((ids || []).map(String));
  const roots = store.folders.filter(f => !f.isDuplicates && !f.isFailed && !isReservedAppPath(f.path)).map(f => f.path);
  const restored = [], failed = [];
  for (const c of store.comics.filter(x => x.inDuplicates && wanted.has(String(x.id)))) {
    try {
      const src = c.path;
      if (!src || !fs.existsSync(src)) throw new Error('检视库里的文件夹已不存在');
      // 回到它原本所属的书库（不是「第一个书库」，否则 manga 的作品会被丢进 cangku）
      const parent = restoreParentFor(c, roots);
      if (!parent) throw new Error('原书库已不存在，请先重新添加书库');
      const dest = uniqueDest(path.join(parent, path.basename(c.originalPath || src)));
      moveFolder(src, dest);
      const { pages, chapters } = collectPages(dest);
      c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest); c.folderRoot = parent;
      if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
      delete c.inDuplicates; delete c.duplicateOf; delete c.duplicateReason; delete c.duplicateAt;
      delete c.originalPath; delete c.originalRoot;
      c.duplicateHandled = true; // 已处理，下次检测不再提示
      store.upsertComic(c);
      restored.push({ id: c.id, title: c.title, path: dest, root: parent });
    } catch (e) {
      failed.push({ id: c.id, title: c.title, error: e.message });
    }
  }
  return { restored, failed };
}

/**
 * 反向替换：正主才是坏的那份时，把正主移入回收站，让检视库这份接管它在书库里的位置。
 * 用户数据（评分 / 书评 / 收藏 / 进度 / 书签）随内容一起迁移到留下来的这份，
 * 避免「换了个更好的文件，记录全丢」。
 */
function replaceKeeper(id) {
  const c = store.comic(String(id));
  if (!c || !c.inDuplicates) { const err = new Error('该作品不在检视库中'); err.status = 404; throw err; }
  const src = c.path;
  if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error('检视库里的文件夹已不存在，无法还原');
  const keeper = store.comic(c.duplicateOf);
  const roots = store.folders.filter(f => !f.isDuplicates && !f.isFailed && !isReservedAppPath(f.path)).map(f => f.path);

  // 目标位置：优先接替正主原来的位置（书库结构不变）；正主已失联则回到移出件原本的位置。
  let keeperDir = '';
  if (keeper && keeper.path && fs.existsSync(keeper.path) && !inDuplicatesDir(keeper.path) && roots.some(r => inRoot(keeper.path, r))) {
    keeperDir = keeper.path;
  }
  let dest;
  if (keeperDir) {
    dest = keeperDir;
  } else {
    const parent = restoreParentFor(c, roots);
    if (!parent) throw new Error('原书库已不存在，请先重新添加书库');
    dest = path.join(parent, path.basename(c.originalPath || src));
  }

  // 1) 先把正主送进回收站腾出同名路径；这一步失败就整体放弃，绝不动移出件。
  let recycled = '';
  if (keeperDir) {
    fs.mkdirSync(DEL_DIR, { recursive: true });
    recycled = uniqueDest(path.join(DEL_DIR, path.basename(keeperDir)));
    moveFolder(keeperDir, recycled);
  }

  // 2) 移出件接管位置；失败则把正主挪回原处，保证不会两边都没了。
  const finalDest = uniqueDest(dest);
  try {
    moveFolder(src, finalDest);
  } catch (e) {
    if (recycled && keeperDir) { try { moveFolder(recycled, keeperDir); } catch (_) {} }
    throw new Error('还原失败（正主已放回原处）：' + (e.message || '移动文件夹失败'));
  }

  const { pages, chapters } = collectPages(finalDest);
  c.path = finalDest; c.folderPath = finalDest; c.folderName = path.basename(finalDest);
  c.folderRoot = roots.find(r => inRoot(finalDest, r)) || path.dirname(finalDest);
  if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
  delete c.inDuplicates; delete c.duplicateOf; delete c.duplicateReason; delete c.duplicateAt; delete c.originalPath;
  delete c.lost; delete c.lostAt;
  c.duplicateHandled = true; // 已处理，不再反复提示

  let keeperMoved = null;
  if (keeper) {
    // 用户数据迁移到留下来的这份（正主记录进回收站，留着会重复统计评分/书评）
    for (const k of ['rating', 'views', 'progress']) if (!c[k] && keeper[k]) c[k] = keeper[k];
    if (!c.favorite && keeper.favorite) c.favorite = true;
    if (!c.collectionId && keeper.collectionId) c.collectionId = keeper.collectionId;
    if (!c.lastRead && keeper.lastRead) c.lastRead = keeper.lastRead;
    if (!c.habitId && keeper.habitId) c.habitId = keeper.habitId;
    if (!(c.shelfTags || []).length && (keeper.shelfTags || []).length) c.shelfTags = [...keeper.shelfTags];
    const have = new Set((c.reviews || []).map(r => r.id));
    for (const r of (keeper.reviews || [])) {
      if (have.has(r.id)) continue;
      c.reviews = c.reviews || []; c.reviews.push(r);
    }
    for (const b of store.bookmarks) if (String(b.comicId) === String(keeper.id)) b.comicId = c.id;
    // 其他指向同一正主的移出件改指向新的正主
    for (const other of store.comics) {
      if (other.id !== c.id && other.inDuplicates && String(other.duplicateOf) === String(keeper.id)) other.duplicateOf = c.id;
    }

    keeperMoved = { id: keeper.id, title: keeper.title, from: keeperDir || keeper.path || '', to: recycled };
    if (recycled) { keeper.recycledPath = recycled; keeper.recycledAt = nowISO(); }
    keeper.lost = true;
    keeper.rating = 0; keeper.reviews = []; keeper.progress = 0; keeper.lastRead = null; keeper.views = 0;
    keeper.favorite = false;
    delete keeper.collectionId; delete keeper.shelfTags; delete keeper.habitId;
    delete keeper.inDuplicates; delete keeper.duplicateOf; delete keeper.duplicateReason; delete keeper.duplicateAt;
    store.upsertComic(keeper);
  }
  store.upsertComic(c);
  return {
    id: c.id, title: c.title, path: finalDest, folderName: c.folderName,
    keeper: keeperMoved, recycledTo: recycled
  };
}

/** 确认重复：把重复件文件夹移入回收站（delete/），清除检视库标记；正主不受影响。 */
function deleteDuplicates(ids) {
  const wanted = new Set((ids || []).map(String));
  const deleteDir = path.join(__dirname, '..', 'delete');
  fs.mkdirSync(deleteDir, { recursive: true });
  const roots = store.folders.filter(f => !f.isDuplicates && !f.isFailed && !isReservedAppPath(f.path)).map(f => f.path);
  const deleted = [], removed = [], failed = [];
  for (const c of store.comics.filter(x => x.inDuplicates && wanted.has(String(x.id)))) {
    try {
      const src = c.path;
      // 用户主动删除的「纯影子记录」：没有自己的文件夹（或文件夹已不在磁盘），
      // 没有可移进回收站的实体，只移除软件内这条记录，并在结果清单里回报，绝不静默跳过。
      if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
        store.removeComics([c.id]);
        removed.push({ id: c.id, title: c.title });
        continue;
      }
      const dest = uniqueDest(path.join(deleteDir, path.basename(src)));
      moveFolder(src, dest);
      // 记录路径还原成它原本所属书库的位置，回收站里还原时即可放回原处（同样不能落到第一个书库）
      const backParent = restoreParentFor(c, roots);
      const backPath = backParent ? path.join(backParent, path.basename(c.originalPath || src)) : c.originalPath;
      if (backPath) {
        c.path = backPath; c.folderPath = backPath;
        c.folderName = path.basename(backPath);
        if (backParent) c.folderRoot = backParent;
      }
      c.recycledPath = dest;
      c.recycledAt = nowISO();
      c.lost = true;
      c.duplicateHandled = true; // 已确认重复，回收站还原后也不要再提示
      c.favorite = false;
      delete c.collectionId;
      // 清掉检视库专属标记（保留 originalPath 供回收站展示原位置）
      delete c.inDuplicates; delete c.duplicateOf; delete c.duplicateReason; delete c.duplicateAt;
      store.upsertComic(c);
      deleted.push({ id: c.id, title: c.title, path: dest });
    } catch (e) {
      failed.push({ id: c.id, title: c.title, error: e.message });
    }
  }
  return { deleted, removed, failed, deleteDir };
}

module.exports = { DUPLICATES_DIR, FOLDER_NAME, sameWork, sequelInfo, isSequelPair, findDuplicates, moveDuplicates, listDuplicates, restoreDuplicates, deleteDuplicates, replaceKeeper, ensureFolder, adoptOrphans, compareDuplicate, healDuplicates, duplicateStatus };
