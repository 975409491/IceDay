'use strict';

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { scanRoot, browseFolders, collectPages } = require('./scanner');
const { comicFromEntry, applyMetadata, enrich, parseMetadataHtml } = require('./metadata');
const { sendJson, readBody, normalizePath, uniq, nowISO, idFrom, isImage, naturalCompare } = require('./util');
const { recycleIds, listRecycle, restoreIds, purgeIds, DELETE_DIR } = require('./recycle');
const { HABITS, HABIT_IDS } = require('./habits');
const { recommend } = require('./recommend');

const previewRoots = new Set();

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
  return store.collections.map(c => ({ ...c, count: store.comics.filter(x => x.favorite && (x.collectionId || 'default') === c.id).length }));
}

function inFolder(c, root) {
  const p = (c.folderRoot || path.dirname(c.path || '') || '').toLowerCase();
  const r = root.toLowerCase();
  return p === r || p.startsWith(r + path.sep) || (c.path || '').toLowerCase().startsWith(r + path.sep);
}

function publicComic(c, withPages = false) {
  const o = Object.assign({}, c);
  delete o.pages;
  o.lost = !!c.lost;
  o.coverUrl = c.lost ? '' : fileUrl(c.cover);
  if (withPages) o.pageUrls = c.lost ? [] : (collectPages(c.path).pages || []).map(fileUrl);
  return o;
}

function fileUrl(abs) {
  return abs ? '/media?p=' + encodeURIComponent(abs) : '';
}

function matchQuery(c, q) {
  if (!q) return true;
  const hay = [c.title, c.folderName, c.code, c.description, c.uploader,
    ...(c.tags || []), ...(c.authors || []), ...(c.characters || [])].join(' ').toLowerCase();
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

function queryComics(params) {
  let list = store.comics.slice();
  const q = params.get('q') || '';
  const tag = params.get('tag') || '';
  const author = params.get('author') || '';
  const fav = params.get('favorite');
  const collection = params.get('collection') || '';
  const folder = params.get('folder') || '';
  const tagMode = params.get('tagMode') || 'comic';
  if (q) list = list.filter(c => matchQuery(c, q));
  if (collection) list = list.filter(c => c.favorite && (c.collectionId || 'default') === collection);
  if (folder) list = list.filter(c => inFolder(c, folder));
  if (tag) {
    list = list.filter(c => tagMode === 'shelf'
      ? (c.shelfTags || []).some(t => t.toLowerCase() === tag.toLowerCase())
      : (c.tags || []).some(t => t.toLowerCase() === tag.toLowerCase()));
  }
  if (author) list = list.filter(c => (c.authors || []).some(a => a.toLowerCase() === author.toLowerCase()));
  if (fav === 'true' || fav === '1') list = list.filter(c => c.favorite);
  return sortComics(list, params.get('sort') || 'added');
}

/** 书签列表：按添加时间倒序，附带作品快照用于书签栏展示（失联/无记录也能显示）。 */
function bookmarksPayload() {
  return [...store.bookmarks].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).map(b => {
    const c = store.comic(b.comicId);
    return { ...b, comic: c ? { id: c.id, title: c.title, coverUrl: publicComic(c).coverUrl, pageCount: c.pageCount, lost: !!c.lost } : null };
  });
}

function previewEntry(e, batchConflict) {
  const conflict = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || c.title.toLowerCase() === e.title.toLowerCase()));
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
    return sendJson(res, 200, {
      folders: store.folders.map(f => ({ ...f, name: path.basename(f.path), exists: fs.existsSync(f.path), count: store.comics.filter(c => inFolder(c, f.path)).length })),
      collections: collectionsPayload(),
      shelfTags: store.shelfTags, facets: store.facets(),
      user: store.data.user, settings: store.settings, readerThemes: store.data.readerThemes,
      bookmarks: bookmarksPayload(), readerHabits: HABITS,
      stats: {
        comics: store.comics.length,
        pages: store.comics.reduce((s, c) => s + c.pageCount, 0),
        favorites: store.comics.filter(c => c.favorite).length,
        lost: store.comics.filter(c => c.lost).length,
        missingFolders: store.folders.filter(f => !fs.existsSync(f.path)).length,
        recycleCount: listRecycle().count,
        bookmarks: store.bookmarks.length,
        deleteDir: DELETE_DIR,
        reviews: store.comics.reduce((s, c) => s + (c.reviews || []).length, 0),
        rated: store.comics.filter(c => c.rating > 0).length
      }
    });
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
    return sendJson(res, 200, {
      total, page, pages, limit,
      items: list.slice(from, to).map(c => publicComic(c))
    });
  }

  if (p === '/api/home' && method === 'GET') {
    const all = store.comics.filter(c => !c.lost);
    const take = Math.max(2, Math.min(12, Number(store.settings.perRow) || 8));
    return sendJson(res, 200, {
      topRated: sortComics(all.filter(c => c.rating > 0), 'rating').slice(0, take).map(c => publicComic(c)),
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
    const reviews = [];
    for (const c of store.comics) for (const r of c.reviews || []) reviews.push({ ...r, comic: publicComic(c) });
    reviews.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return sendJson(res, 200, {
      user: store.data.user,
      favorites: sortComics(store.comics.filter(c => c.favorite), 'added').map(c => publicComic(c)),
      reviews,
      stats: {
        comics: store.comics.length,
        favorites: store.comics.filter(c => c.favorite).length,
        reviews: reviews.length,
        avgRating: (() => { const r = store.comics.filter(c => c.rating > 0); return r.length ? +(r.reduce((s, c) => s + c.rating, 0) / r.length).toFixed(1) : 0; })()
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

  const action = p.match(/^\/api\/comics\/([^/]+)\/(rate|review|favorite|like|meta|progress|refresh|shelfTag|habit)$/);
  if (action && method === 'POST') {
    const c = store.comic(decodeURIComponent(action[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const what = action[2];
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
      for (const k of ['tags', 'authors', 'characters']) if (Array.isArray(body[k])) c[k] = uniq(body[k].map(String));
      c.metaSource = 'manual'; c.metaUpdatedAt = nowISO();
    } else if (what === 'progress') {
      c.progress = Math.max(0, Number(body.page) || 0); c.lastRead = nowISO(); c.views = (c.views || 0) + 0;
    } else if (what === 'refresh') {
      const { pages, chapters } = collectPages(c.path);
      if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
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
    const seen = new Map();
    const items = entries.map(e => {
      const key = e.title.toLowerCase();
      const prev = seen.get(key);
      if (!seen.has(key)) seen.set(key, { id: e.id, title: e.title, folderName: e.folderName });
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
    const addedTitles = new Set();
    const settings = { ...store.settings, onlineMetadata: !!body.onlineMetadata || store.settings.onlineMetadata };
    for (const e of entries) {
      const batchConflict = addedTitles.has(e.title.toLowerCase())
        ? { id: '', title: e.title, folderName: e.folderName } : null;
      // 从回收站还原的文件夹：恢复原来的失联记录，保留评分/书评等数据
      const lost = store.comics.find(c => c.lost && (c.id === e.id || c.title.toLowerCase() === e.title.toLowerCase()));
      if (lost) {
        const fresh = comicFromEntry(e);
        Object.assign(lost, {
          path: fresh.path, folderPath: fresh.path, folderName: fresh.folderName,
          cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: root
        });
        delete lost.lost; delete lost.recycledPath; delete lost.recycledAt;
        store.save();
        addedTitles.add(e.title.toLowerCase());
        added.push(previewEntry(e));
        continue;
      }
      const existing = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || c.title.toLowerCase() === e.title.toLowerCase()));
      if (existing) {
        if (skipDuplicates || !body.overwrite) { skipped.push(previewEntry(e, batchConflict)); continue; }
      }
      let comic = comicFromEntry(e);
      if (body.html) applyMetadata(comic, parseMetadataHtml(body.html, comic.code), 'html');
      await enrich(comic, { settings });
      comic.folderRoot = root;
      const item = previewEntry(e);
      store.upsertComic(comic);
      addedTitles.add(e.title.toLowerCase());
      added.push(item);
    }
    store.addFolder(root);
    return sendJson(res, 200, { added: added.length, skipped: skipped.length, entries: added, conflicts: skipped, root });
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
    const targets = store.comics.filter(c => set.has(c.id) && c.lost).map(c => c.id);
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

  if (p === '/api/settings' && method === 'POST') {
    if ('defaultHabitId' in body && !HABIT_IDS.has(String(body.defaultHabitId))) return sendJson(res, 400, { error: '未知的阅读习惯' });
    if ('autoReadInterval' in body) {
      const n = Number(body.autoReadInterval);
      if (!Number.isFinite(n) || n < 1 || n > 60) return sendJson(res, 400, { error: '翻页间隔需为 1–60 秒' });
      body.autoReadInterval = Math.round(n);
    }
    if ('autoReadHotkey' in body) {
      const h = String(body.autoReadHotkey ?? '');
      if (h.length > 64 || !/^[A-Za-z0-9+]*$/.test(h)) return sendJson(res, 400, { error: '快捷键格式无效' });
      body.autoReadHotkey = h;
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

  if (p === '/api/metadata/import' && method === 'POST') {
    const c = store.comic(body.id);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    applyMetadata(c, parseMetadataHtml(body.html, c.code), 'html');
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

function isAllowed(abs) {
  const lower = abs.toLowerCase();
  const roots = [...store.folders.map(f => f.path), ...store.comics.map(c => c.path), ...previewRoots];
  return roots.some(r => {
    const rel = path.relative(r.toLowerCase(), lower);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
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

module.exports = { handle, serveMedia };
