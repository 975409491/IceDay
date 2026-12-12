/* IceDay v0.32 — 原生前端 */
'use strict';

const $ = s => document.querySelector(s);
const pathName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (url, opts = {}) => {
  const r = await fetch(url, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('请求失败 ' + r.status));
  return j;
};
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 2200);
}
const ic = {
  home: '<svg viewBox="0 0 24 24"><path d="M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/></svg>',
  lib: '<svg viewBox="0 0 24 24"><path d="M4 4h5v16H4zM10 4h4v16h-4zM15.5 5l4.5 15h-3l-4-14z"/></svg>',
  fav: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/></svg>'
};

const state = {
  view: 'home', tag: '', comicId: '', q: '', sort: 'added', folderPath: '', collectionId: '',
  boot: null, home: null, comics: [], total: 0, page: 1, pages: 1, detail: null, profile: null, recycle: null, bookmarks: null,
  recommend: null, recommendFor: '', showAllRecommend: false,
  backStack: [], restoreScroll: 0, reviewDraft: '', pageMemory: {}, pendingResume: null,
  pendingRating: 0, pendingRatingFor: '', leavingDetailGuard: null,
  showAllTags: false, sidebar: false, expanded: { library: true, favorites: true },
  selectMode: false, selectKind: 'delete', selected: new Set(), randomRefresh: false, randomPoolIds: null,
  moveTarget: 'default'
};

/* ---------------- bootstrap / navigation ---------------- */
async function bootstrap() {
  state.boot = await api('/api/bootstrap');
  const name = state.boot.user.name || '本地用户';
  $('#avatar').textContent = name.slice(0, 1).toUpperCase();
  applyPerRow(); applyHash(true); renderNav(); renderTags();
  await render();
}
function applyHash(keepPage = false) {
  const [v, arg] = location.hash.replace(/^#/, '').split('/');
  if (!['home', 'library', 'favorites', 'bookmarks', 'profile', 'settings', 'tag', 'detail', 'recycle', 'folder', 'collection', 'failed'].includes(v)) return;
  // 从详情回到列表时保留原页码；hash 变化时回到第 1 页；仅刷新数据(keepPage)不动页码
  const fromDetail = state.view === 'detail' && v !== 'detail';
  if (!fromDetail && v !== 'detail' && !keepPage) state.page = 1;
  if (v === 'detail') {
    const id = arg || '';
    if (state.view !== 'detail' || state.comicId !== id) pushBack();
  } else {
    // 浏览器后退离开详情时也还原列表滚动位置
    if (state.view === 'detail' && v !== 'detail') state.restoreScroll = state.backStack.at(-1)?.scrollTop || 0;
    state.backStack = [];
  }
  Object.assign(state, { view: v, comicId: '', tag: '', folderPath: '', collectionId: '' });
  if (v === 'tag') state.tag = decodeURIComponent(arg || '');
  if (v === 'detail') state.comicId = arg || '';
  if (v === 'folder') state.folderPath = decodeURIComponent(arg || '');
  if (v === 'collection') state.collectionId = arg || '';
}
/** 记录进入详情前的界面状态，包含列表滚动位置。 */
function captureBack() {
  return {
    view: state.view, comicId: state.comicId, tag: state.tag, q: state.q, sort: state.sort,
    folderPath: state.folderPath, collectionId: state.collectionId, page: state.page, scrollTop: $('#content').scrollTop
  };
}
function pushBack() {
  state.backStack.push(captureBack());
  if (state.backStack.length > 30) state.backStack.shift();
}
/** 详情「返回」：回到进入详情前的界面（含搜索词、排序、分组与滚动位置）。 */
function goBack() {
  const b = state.backStack.pop();
  if (!b) return go('home', {}, true);
  if (b.view !== 'detail') state.backStack = [];
  state.restoreScroll = b.scrollTop || 0;
  return go(b.view, {
    comicId: b.view === 'detail' ? b.comicId : '', tag: b.tag, q: b.q, sort: b.sort,
    folderPath: b.folderPath, collectionId: b.collectionId, page: b.page || 1
  }, true);
}
/** 清掉本次进详情留下的临时状态：未发表的评分与书评草稿。 */
function discardDetailDraft() {
  state.reviewDraft = '';
  state.pendingRating = 0;
  state.pendingRatingFor = '';
}
/** 离开详情前的守卫：草稿没发表就先问用户，取消则留在原页。 */
async function confirmLeaveDetail() {
  if (state.view !== 'detail') return true;
  if (state.leavingDetailGuard) return state.leavingDetailGuard;
  const box = $('#reviewText');
  const draft = (box ? box.value : (state.reviewDraft || '')).trim();
  if (!draft) { state.pendingRating = 0; state.pendingRatingFor = ''; return true; }
  state.leavingDetailGuard = askConfirm('离开作品详情',
    '<div style="font-size:13px;color:#666;line-height:1.9">你写了书评但<b>还没有发表</b>，现在离开会丢失这段内容。<br>要继续离开吗？</div>', '仍然离开').then(yes => {
    state.leavingDetailGuard = null;
    if (yes) discardDetailDraft();
    return !!yes;
  });
  return state.leavingDetailGuard;
}
function updateHash() {
  const v = state.view;
  const h = ['tag', 'detail', 'folder', 'collection'].includes(v)
    ? '#' + v + '/' + encodeURIComponent(v === 'tag' ? state.tag : v === 'detail' ? state.comicId : v === 'folder' ? state.folderPath : state.collectionId)
    : '#' + v;
  if (location.hash !== h) history.replaceState(null, '', h);
}
/** 列表视图的进度键：同一种视图下不同书库/标签/收藏夹各自记住页码。 */
function viewKey(v = state.view) {
  const q = state.q ? ':' + state.q : '';
  if (v === 'folder') return 'folder:' + state.folderPath;
  if (v === 'collection') return 'collection:' + state.collectionId;
  if (v === 'tag') return 'tag:' + state.tag;
  if (v === 'favorites') return 'favorites' + q;
  if (v === 'library') return 'library' + q;
  if (v === 'search') return 'search:' + state.q;
  return v + q;
}
async function go(view, extra = {}, noHistory = false) {
  const prev = state.view;
  if (prev === 'detail' && (view !== 'detail' || (extra.comicId && extra.comicId !== state.comicId)) && !(await confirmLeaveDetail())) return;
  if (prev === 'settings' && view !== 'settings' && !(await confirmLeaveSettings())) return;
  if (pagedView() && prev !== view) state.pageMemory[viewKey(prev)] = state.page;
  if (!noHistory) {
    if (view === 'detail') {
      const id = extra.comicId || '';
      if (state.view !== 'detail' || state.comicId !== id) pushBack();
    } else state.backStack = [];
  }
  // 详情阶段保留来源列表的页码，返回（含浏览器后退）时能回到原来那一页
  if (view !== 'detail' && !('page' in extra)) state.page = 1;
  Object.assign(state, { view, comicId: '', tag: '', folderPath: '', collectionId: '', ...extra });
  // 切换界面不丢进度：记下每个列表的页码；再次进入时询问是否恢复。
  // noHistory（详情返回 / 浏览器后退）属于「返回」，直接恢复，不再询问。
  if (pagedView() && !('page' in extra)) {
    const key = viewKey(view), saved = Number(state.pageMemory[key]) || 1;
    state.pendingResume = (saved > 1 && !noHistory) ? { view, key, page: saved } : null;
    if (noHistory && saved > 1) state.page = saved;
  } else state.pendingResume = null;
  $('#overlay').hidden = true;
  updateHash(); renderNav(); render();
}
function renderNav() {
  const b = state.boot || { stats: {}, folders: [], collections: [] };
  const folders = b.folders || [], collections = b.collections || [];
  const big = (v, label, icon, count, extra = '') => {
    const group = (v === 'library' || v === 'favorites') ? v : '';
    return `<div class="nav-row"><button class="nav-item" data-view="${v}">${icon}<span>${label}</span>${count ? `<span class="badge">${count}</span>` : ''}</button>` +
      (group ? `<button class="nav-expand ${state.expanded[group] ? 'open' : ''}" data-expand="${group}" title="展开/收起">›</button>` : '') +
      extra + '</div>';
  };
  const subs = (group, html) => state.expanded[group] ? `<div class="nav-subs nav-subs-${group}">${html}</div>` : '';
  const folderRow = (f, top) => {
    const lv = top ? 1 : 2;
    return `<button class="nav-item ${top ? 'nav-topfolder' : 'nav-sub'} ${state.view === 'folder' && state.folderPath === f.path ? 'active' : ''}" data-folder="${esc(f.path)}" data-navfolder="${esc(f.path)}" data-navlevel="${lv}" title="${esc(f.path)} · 长按 0.1 秒拖动调整顺序/层级 · 右键查看属性">${ic.folder}<span>${esc(f.name)}</span>${top ? '<span class="lvl-tag">一级</span>' : ''}<span class="badge">${f.count}</span></button>`;
  };
  const subs2 = folders.filter(f => (f.level || 2) !== 1);
  const tops = folders.filter(f => (f.level || 2) === 1);
  const folderItems = subs2.length ? subs2.map(f => folderRow(f, false)).join('')
    : '<div class="nav-empty">暂无二级书库（可拖动提升）</div>';
  const collItems = collections.map(c =>
    `<button class="nav-item nav-sub ${state.view === 'collection' && state.collectionId === c.id ? 'active' : ''}" data-collection="${esc(c.id)}">${ic.fav}<span>${esc(c.name)}</span><span class="badge">${c.count}</span>` +
    (c.builtin ? '' : `<span class="nav-del" data-delcollection="${esc(c.id)}" title="删除收藏夹">×</span>`) + '</button>').join('');
  $('#navMain').innerHTML =
    big('home', '首页', ic.home, '') +
    big('library', '本地库', ic.lib, b.stats.comics || 0) + subs('library', folderItems) +
    tops.map(f => folderRow(f, true)).join('') +
    big('favorites', '收藏夹', ic.fav, b.stats.favorites || 0, '<button class="nav-plus" data-addcollection title="新建收藏夹">+</button>') + subs('favorites', collItems) +
    big('bookmarks', '书签', ic.bookmark, b.stats.bookmarks || 0);
  const recycleCount = b.stats.recycleCount ?? b.stats.lost ?? 0;
  const failedCount = b.stats.failedCount || 0;
  $('#recycleSlot').innerHTML =
    `<button class="nav-item" data-view="failed">${ic.folder}<span>抓取失败库</span>${failedCount ? `<span class="badge">${failedCount}</span>` : ''}</button>` +
    `<button class="nav-item" data-view="recycle">${ic.trash}<span>回收站</span>${recycleCount ? `<span class="badge">${recycleCount}</span>` : ''}</button>`;
  document.querySelectorAll('.nav-item[data-view]').forEach(el => el.classList.toggle('active', el.dataset.view === state.view));
}
function renderTags() {
  const tags = state.boot?.shelfTags || [];
  $('#tagList').innerHTML = tags.length
    ? tags.map(t => `<span class="tag-chip ${state.view === 'tag' && state.tag === t ? 'active' : ''}" data-tag="${esc(t)}">${esc(t)}<span class="x" data-del="${esc(t)}">×</span></span>`).join('')
    : '<span class="tag-empty">暂无标签</span>';
}

/** 每行本数决定列数与封面大小：列数少 → 卡片宽 → 封面按比例放大。 */
function applyPerRow() {
  const n = Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
  document.documentElement.style.setProperty('--cols', n);
}
/* ---------------- 列表分页 ---------------- */
/** 所有列表视图都有页数功能：网格走后端分页，书签 / 回收站前端按同容量切片。 */
const PAGED_VIEWS = ['library', 'favorites', 'collection', 'folder', 'tag', 'search', 'bookmarks', 'recycle', 'failed'];
function pagedView() { return PAGED_VIEWS.includes(state.view); }
/** 前端切片视图的页数计算与页码钳制。 */
function setListPage(total) {
  state.pages = Math.max(1, Math.ceil(total / pageCapacity()));
  state.page = Math.max(1, Math.min(state.page || 1, state.pages));
}
function pageCols() { return Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8)); }
/** 行数取使「列数 × 行数」不超过且最接近 100 的值，保证每页都是整行。 */
function pageRows(cols = pageCols()) { return Math.max(1, Math.floor(100 / cols)); }
function pageCapacity() { const cols = pageCols(); return cols * pageRows(cols); }
/** 分页栏固定格式并居中：上一页 → 第 x / y 页 → 跳转 → 下一页。 */
function pager() {
  if (!pagedView()) return '';
  const p = state.page, n = Math.max(1, state.pages || 1);
  const btn = (v, label, disabled = false) =>
    `<button class="page-btn arrow" data-gotopage="${v}" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager">${btn(p - 1, '‹ 上一页', p <= 1)}` +
    `<span class="pager-jump">第 <input id="pageJump" class="page-jump" type="number" min="1" max="${n}" value="${p}" aria-label="页码，输入后回车或点击跳转"> / ${n} 页</span>` +
    `<button class="page-btn jump" id="pageJumpBtn">跳转</button>` +
    `${btn(p + 1, '下一页 ›', p >= n)}</div>`;
}
/** 输入页码跳转：空值/非数字保持当前页，超界自动钳制到合法页。 */
function jumpToPage(raw) {
  const s = String(raw ?? '').trim();
  const el = $('#pageJump');
  if (!/^\d+$/.test(s)) { if (el) el.value = state.page; return; }
  const p = Math.max(1, Math.min(Number(s) || 1, state.pages || 1));
  if (el && p === state.page) el.value = p; // 同页或钳制后回填，避免输入框留下非法值
  gotoPage(Number(s));
}
function gotoPage(n) {
  const p = Math.max(1, Math.min(Number(n) || 1, state.pages || 1));
  if (p === state.page) return;
  state.page = p; state.restoreScroll = 0;
  // 批量操作按页进行，翻页时清空选择，避免选中不可见卡片
  if (state.selectMode) state.selected.clear();
  closeMenus(); $('#content').scrollTop = 0;
  return render();
}
/** 首页数据每次都读，但随机推荐只在显式刷新时更换。 */
async function loadHome() {
  // 随机池只在「刷新 / 换一批」时重新抽取；其余时候按缓存的 id 顺序取回，自动剔除失联作品
  const keepPool = !state.randomRefresh && state.randomPoolIds?.length;
  const h = await api('/api/home' + (keepPool ? '?pool=' + state.randomPoolIds.join(',') : ''));
  state.randomPoolIds = h.random.map(c => c.id);
  const per = Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
  h.random = h.random.slice(0, per);
  state.home = h; state.randomRefresh = false;
}
let renderToken = 0;
async function render() {
  const token = ++renderToken;
  const fresh = () => token === renderToken; // 快速切换时丢弃过期的异步结果
  // 重绘会替换整块 DOM：先留住书评草稿，避免点评分/切标签时把写到一半的内容清空。
  const draftBox = $('#reviewText');
  if (draftBox) state.reviewDraft = draftBox.value;
  const v = state.view;
  const content = $('#content');
  if (v !== 'settings' && hotkeyCapture) hotkeyCapture = false; // 离开设置页取消录入
  if (v !== 'reader') closeReader();
  if (['recycle', 'bookmarks', 'detail'].includes(v) && state.selectMode) { state.selectMode = false; state.selected.clear(); }
  try {
    if (v === 'home') { await loadHome(); if (!fresh()) return; content.innerHTML = viewHome(); }
    else if (v === 'recycle') { state.recycle = await api('/api/recycle'); if (!fresh()) return; setListPage(state.recycle?.items?.length || 0); content.innerHTML = viewRecycle(); }
    else if (v === 'bookmarks') { state.bookmarks = await api('/api/bookmarks'); if (!fresh()) return; setListPage(state.bookmarks?.items?.length || 0); content.innerHTML = viewBookmarks(); }
    else if (v === 'failed') {
      const r = await api('/api/failed/list');
      if (!fresh()) return;
      state.failed = r; setListPage(r.items.length);
      state.failedReasons = new Map(r.items.map(it => [it.id, it.reason]));
      state.comics = r.items.slice((state.page - 1) * pageCapacity(), state.page * pageCapacity());
      state.total = r.items.length;
      content.innerHTML = viewGrid();
    }
    else if (v === 'detail') {
      if (state.recommendFor !== state.comicId) { state.showAllRecommend = false; state.recommendFor = state.comicId; }
      if (state.pendingRatingFor !== state.comicId) { state.pendingRatingFor = state.comicId; state.pendingRating = 0; }
      const url = '/api/comics/' + encodeURIComponent(state.comicId);
      const [detail, rec] = await Promise.all([
        api(url), api(url + '/recommendations').catch(() => ({ items: [], total: 0 }))
      ]);
      if (!fresh()) return;
      // 没有已发表书评的旧分数一律清掉：既是「未发表不算分」，也防止继续留在高分榜。
      if (detail.rating > 0 && !(detail.reviews || []).length) {
        await api(url + '/rate', { method: 'POST', body: { score: 0 } });
        if (!fresh()) return;
        detail.rating = 0;
      }
      state.detail = detail; state.recommend = rec;
      content.innerHTML = viewDetail();
    }
    else if (v === 'profile' || v === 'settings') {
      state.profile = await api('/api/profile'); if (!fresh()) return;
      content.innerHTML = v === 'profile' ? viewProfile() : viewSettings();
      if (v === 'settings') { paintColorPicker(); refreshBatchStatus(); refreshDupStatus(); }
    }
    else {
      const params = new URLSearchParams({ sort: state.sort });
      if (state.q) params.set('q', state.q);
      if (v === 'favorites') params.set('favorite', 'true');
      if (v === 'collection') params.set('collection', state.collectionId);
      if (v === 'folder') params.set('folder', state.folderPath);
      if (v === 'tag') { params.set('tag', state.tag); params.set('tagMode', 'comic'); }
      if (pagedView()) { params.set('page', state.page); params.set('limit', pageCapacity()); params.set('cols', pageCols()); }
      const dupFolder = v === 'folder' && !!(state.boot?.folders || []).find(f => f.isDuplicates && f.path === state.folderPath);
      const [r, dupData] = await Promise.all([
        api('/api/comics?' + params),
        dupFolder ? api('/api/duplicates/list').catch(() => ({ items: [] })) : Promise.resolve(null)
      ]);
      if (!fresh()) return;
      state.comics = r.items; state.total = r.total;
      state.pages = r.pages || 1; state.page = r.page || (pagedView() ? state.page : 1);
      if (dupFolder) {
        state.dupInfo = new Map();
        for (const it of (dupData?.items || [])) if (it.keeper) state.dupInfo.set(it.id, it.keeper);
      }
      content.innerHTML = viewGrid();
    }
  } catch (e) { if (!fresh()) return; content.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`; }
  const sc = state.restoreScroll || 0; state.restoreScroll = 0;
  content.scrollTop = sc;
  // 图片会陆续加载，晚一帧再校正一次，确保回到原来的滚动位置
  if (sc) requestAnimationFrame(() => { if ($('#content').scrollTop < sc) $('#content').scrollTop = sc; });
  $('#content').classList.toggle('select-mode', state.selectMode);
  $('#manageBtn').classList.toggle('active-mode', state.selectMode && state.selectKind === 'delete');
  $('#moveBtn').classList.toggle('active-mode', state.selectMode && state.selectKind === 'move');
  if (state.selectMode) content.insertAdjacentHTML('afterbegin', state.selectKind === 'move' ? moveBar() : deleteBar());
  // 顶部一行：询问是否回到上次翻到的那一页（用户主动点左侧导航进来时才出现）
  const pr = state.pendingResume;
  if (pr && pr.view === state.view && pagedView() && state.page === 1) {
    content.insertAdjacentHTML('afterbegin', `<div class="resume-hint">上次看到第 <b>${pr.page}</b> 页。
      <button class="lnk" id="resumeYes">返回上次进度</button><button class="lnk" id="resumeNo">不，从第一页开始</button></div>`);
    $('#resumeYes').onclick = async () => {
      state.page = pr.page; state.pageMemory[pr.key] = pr.page;
      state.pendingResume = null; await render();
    };
    $('#resumeNo').onclick = () => {
      delete state.pageMemory[pr.key]; state.pendingResume = null;
      document.querySelector('.resume-hint')?.remove();
    };
  }
  renderTags();
}

function card(c, subText, subTitle) {
  const sub = subText === undefined ? (c.tags?.length ? c.tags.join(' · ') : '') : subText;
  // 删除模式连失联作品（本地文件夹已不存在）也能选中，直接移除记录；移动模式只允许非失联的收藏作品
  const sel = state.selectMode && (state.selectKind === 'delete' || (c.favorite && !c.lost));
  const attrs = sel ? `data-sel="${c.id}"` : (c.lost ? '' : `data-read="${c.id}"`);
  const cover = c.lost ? '<div class="lost-cover"><span>关联漫画已失联</span></div>'
    : (c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>');
  const controls = sel ? `<span class="select-dot ${state.selected.has(c.id) ? 'on' : ''}"></span>`
    : c.lost ? `<button class="card-detail" data-detail="${c.id}">详情</button>`
    : `<button class="card-fav ${c.favorite ? 'on' : ''}" data-fav="${c.id}" title="${c.favorite ? '取消收藏' : '收藏'}">${c.favorite ? '♥' : '♡'}</button>
      <button class="card-del" data-delcomic="${c.id}" title="删除作品">×</button>
      <button class="card-detail" data-detail="${c.id}">详情</button>`;
  return `<div class="card ${c.lost ? 'lost' : ''} ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''}" ${attrs}>
    <div class="card-cover">${cover}${controls}</div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub"${subTitle ? ` title="${esc(subTitle)}"` : ''}>${sub ? esc(sub) : '&nbsp;'}</div>
  </div>`;
}
/** 网格列数始终等于设置里的「每行本数」，作品数量不影响封面大小。
 *  单个卡片有最大宽度上限，防止每行本数很少时封面被拉得过大。 */
function gridOpen() {
  const per = Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
  return `<div class="grid" style="--cols:${per};max-width:${per * 480 + (per - 1) * 20}px">`;
}
function section(title, list, extra = '') {
  if (!list?.length) return '';
  return `<div class="section"><h2>${title}${extra}</h2>${gridOpen()}${list.map(card).join('')}</div></div>`;
}
function viewHome() {
  const h = state.home;
  const any = h.topRated.length + h.favorites.length + h.random.length + h.newlyAdded.length;
  if (!any) return `<div class="page-head"><h1>首页</h1></div><div class="empty"><span class="big">◫</span>书库还是空的<br>点击右上角「+ 添加」选择本地漫画文件夹</div>`;
  return `<div class="page-head"><h1>首页</h1><span class="sub">共 ${state.boot.stats.comics} 部作品 · ${state.boot.stats.pages} 页</span></div>` +
    section('推荐高分作品', h.topRated) + section('收藏作品', h.favorites) +
    section('随机推荐', h.random, '<button class="more" id="reroll">换一批 ↻</button>') + section('最近添加', h.newlyAdded);
}
function isDupFolder() {
  return state.view === 'folder' && !!(state.boot?.folders || []).find(f => f.isDuplicates && f.path === state.folderPath);
}
function isFailedFolder() {
  // 失败库是左栏的虚拟分类，不是磁盘上的书库；作品文件仍在原书库。
  return state.view === 'failed';
}
function viewGrid() {
  const dup = isDupFolder(), failed = isFailedFolder();
  const titles = { library: '本地库', favorites: '收藏夹', search: '搜索结果', tag: '标签：' + state.tag, settings: '设置', failed: '抓取失败库',
    folder: state.boot?.folders?.find(f => f.path === state.folderPath)?.name || pathName(state.folderPath),
    collection: state.boot?.collections?.find(c => c.id === state.collectionId)?.name || '收藏夹' };
  const sub = [];
  if (state.q) sub.push('关键词「' + state.q + '」');
  sub.push(state.total + ' 部作品');
  if (pagedView()) sub.push(`每页最多 ${pageCapacity()} 本（${pageCols()} 列 × ${pageRows()} 行）`);
  const body = state.comics.length
    ? `${gridOpen()}${state.comics.map(c => failed ? failedCard(c) : dup ? dupCard(c) : card(c)).join('')}</div>`
    : `<div class="empty"><span class="big">◫</span>${failed ? '失败库是空的，没有抓取失败的作品' : dup ? '检视库是空的，没有待比对的重复作品' : '没有找到作品<br>' + (state.view === 'library' ? '试试添加书库，或换个搜索词' : '换个条件试试')}</div>`;
  const tip = failed
    ? '<div class="hint" style="margin:0 0 10px">这里只是把批量抓取失败的作品<b>归到这一栏</b>，<b>文件仍在原来的书库位置</b>，没有移动。失败原因已写入 <b>data/抓取失败名单.txt</b>；修好站点地址或禁漫号后可重试，确认不要的可以「移出失败栏」。</div>'
    : dup
      ? '<div class="hint" style="margin:0 0 10px">这里存放的是从书库里<b>移动</b>出来的那一份实体文件夹（不是复制）。正主仍留在原书库，这里没有多占一份图片。点「对比」并排查看两个文件夹的页数、体积和封面差异，再决定保留哪一份；误判可「移回原书库」。</div>'
      : (state.view === 'favorites' || state.view === 'collection') && (state.boot?.collections || []).length > 1
        ? '<div class="hint" style="margin:0 0 10px">长按卡片约 0.1 秒后拖到左侧收藏夹即可移动；也可用右上角「移动」批量操作。</div>' : '';
  const actions = failed ? '<span class="spacer"></span><button class="btn small" id="failedListBtn">打开失败名单</button><button class="btn small primary" id="failedRestoreAll">全部移出失败栏</button>' : '';
  return `<div class="page-head"><h1>${esc(titles[state.view] || '')}</h1><span class="sub">${esc(sub.join(' · '))}</span>${actions}</div>${tip}${body}${pager()}`;
}
/** 检视库卡片：显示重复理由与正主，提供并排对比与移回原书库。 */
function dupCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const keeper = state.dupInfo?.get?.(c.id);
  return `<div class="card dup-card">
    <div class="card-cover">${cover}
      <button class="card-detail" data-dupcompare="${c.id}">对比</button>
      <button class="card-del" data-duprestore="${c.id}" title="移回原书库">↩</button></div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(keeper?.title || '')}">${c.duplicateReason ? '判重：' + esc(c.duplicateReason) : ''}${keeper?.title ? ' · 正主：' + esc(keeper.title) : ''}</div>
  </div>`;
}
/** 失败库卡片：显示失败原因，提供详情与放回原书库。 */
function failedCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const reason = state.failedReasons?.get?.(c.id) || '';
  return `<div class="card dup-card failed-card">
    <div class="card-cover">${cover}
      <button class="card-detail" data-detail="${c.id}">详情</button>
      <button class="card-del" data-failedrestore="${c.id}" title="移出失败栏">↩</button></div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(reason)}">${esc(reason || '抓取失败')}</div>
  </div>`;
}
/** 并排比对：正主 vs 重复件，封面 + 关键字段一眼对照。 */
function fmtBytes(n) {
  n = Number(n) || 0;
  return n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB'
    : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB'
      : n >= 1024 ? (n / 1024).toFixed(0) + ' KB' : n + ' B';
}
/** 规范文件夹名：作品名_禁漫号。parseFolderName 能原样解析回 title/code，刷新后不会被改回去。 */
function suggestFolderName(title, code, oldName) {
  const t = String(title || '').trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 160).trim();
  const c = String(code || '').trim().replace(/[^0-9A-Za-z_-]/g, '');
  const base = t || String(oldName || '').trim() || '未命名';
  return c ? base + '_' + c : base;
}

/** 从比对预览进阅读器、退出后要回到这个比对弹窗，并恢复原预览展开状态。 */
let dupReturnId = null;
let dupReturnPreview = null;

/** 并排比对的是两个真实存在的文件夹：展示体积/图片数/修改时间等实质差异，而不是雷同的元数据。 */
async function showDupCompare(id) {
  try {
    // 轻量接口：只读这两个文件夹，不对所有书库重新扫描磁盘。
    const d = await api('/api/duplicates/compare?id=' + encodeURIComponent(id));
    const k = d.keeper, it = d.item;
    const targets = new Map();
    if (k.id) targets.set(k.id, k);
    if (it.id) targets.set(it.id, it);
    const side = (x, tag) => {
      const can = !!(x.exists && x.id);
      return `<div class="cmp-side ${x.exists ? '' : 'cmp-gone'}">
      <h4>${esc(x.label)}${tag ? ` <span class="cmp-tag">${tag}</span>` : ''}</h4>
      <div class="cmp-cover">${x.coverUrl ? `<img src="${x.coverUrl}" alt="">` : `<div class="ph">${x.exists ? '无封面' : '正主已失联/不存在'}</div>`}</div>
      <div class="cmp-fields">
        <div><span>作品名</span><b>${esc(x.title || '—')}</b></div>
        <div><span>禁漫号</span><b>${esc(x.code || '—')}</b></div>
        <div class="cmp-key"><span>图片数</span><b>${x.files || 0} 张</b></div>
        <div class="cmp-key"><span>占用空间</span><b>${fmtBytes(x.bytes)}</b></div>
        <div><span>页数</span><b>${x.pageCount || 0}</b></div>
        <div><span>修改时间</span><b>${x.mtime ? esc(x.mtime.slice(0, 10)) : '—'}</b></div>
        <div><span>文件夹</span><b class="cmp-path" title="${esc(x.folderName || '')}">${esc(x.folderName || '—')}</b></div>
        <div><span>磁盘路径</span><b class="cmp-path" title="${esc(x.path || '')}">${esc(x.path || '—')}</b></div>
      </div>
      <div class="cmp-actions">
        <button class="btn" data-ed="${can ? esc(x.id) : ''}" data-edlabel="${esc(x.label)}" ${can ? '' : 'disabled'} title="修改作品信息并同步重命名文件夹">编辑信息</button>
        <button class="btn" data-pv="${can ? esc(x.id) : ''}" ${can ? '' : 'disabled'} title="展开前几页图片，判断内容是否重复">预览内容</button>
      </div>
      <div class="cmp-preview" data-pvbox="${esc(x.id)}" hidden></div>
    </div>`;
    };
    const diff = (() => {
      if (!k.exists) return '<b>注意：正主已失联或记录不存在</b>，这份检视库里的文件已是唯一实体，建议「移回原书库」而不是删除。';
      const parts = [];
      if (k.files !== it.files) parts.push(`图片数 ${k.files} / ${it.files} 张`);
      if (k.bytes !== it.bytes) parts.push(`体积 ${fmtBytes(k.bytes)} / ${fmtBytes(it.bytes)}`);
      if (k.pageCount !== it.pageCount) parts.push(`页数 ${k.pageCount} / ${it.pageCount}`);
      return parts.length ? '两份文件并不相同：' + parts.join(' · ') + '（正主 / 移出件）。请据此判断保留哪一份。'
        : '两份文件的图片数与体积完全一致，多半确为同一份内容的重复。';
    })();
    const body = `<div class="hint" style="margin:0 0 12px">系统判定理由：<b>${esc(d.reason)}</b>。<br>
      这是两个<b>独立的文件夹</b>：正主仍留在原书库，另一份是被<b>移动</b>（不是复制）到检视库的实体文件，不额外占用图片副本。<br>${diff}<br>
      拿不准时点「预览内容」<b>并排看两边的实际页面</b>；作品名贴错了可点「编辑信息」用禁漫号抓取正确名字，改动会同步到磁盘文件夹名。<br>
      <b>方向不对也能反过来：</b>如果<b>正主才是坏的那份</b>，点「改用它」→ 正主进回收站，这份回到正主在书库里的位置，评分 / 书评 / 进度 / 书签一并迁过来。</div>
      <div class="cmp-wrap">${side(k, '保留')}${side(it, '待确认')}</div>`;
    const swapBtn = k.exists
      ? '<button class="btn warn-solid" id="cmpReplace">改用它（正主进回收站）</button>'
      : '';
    const foot = `<span class="spacer"></span><button class="btn" data-close>关闭</button><button class="btn" id="cmpRestore">移回原书库</button>${swapBtn}<button class="btn danger-solid" id="cmpDelete">确认重复，删除移出件</button>`;
    modal('重复作品比对', body, foot);
    const done = () => { pendingConfirm = null; closeModal(); };
    pendingConfirm = done;
    $('#cmpRestore').onclick = async () => { done(); await restoreDupItem(id); };
    const repBtn = $('#cmpReplace');
    if (repBtn) repBtn.onclick = async () => { done(); await replaceDupItem(id); };
    $('#cmpDelete').onclick = async () => { done(); await deleteDupItem(id); };
    document.querySelector('.modal-close').onclick = done;
    document.querySelectorAll('#overlay [data-ed]').forEach(btn => {
      btn.onclick = () => { if (!btn.disabled) openDupEdit(btn.dataset.ed, btn.dataset.edlabel, id, targets.get(btn.dataset.ed)); };
    });
    document.querySelectorAll('#overlay [data-pv]').forEach(btn => {
      btn.onclick = () => { if (!btn.disabled) dupPreview(btn.dataset.pv, btn, id); };
    });
  } catch (e) { toast(e.message); }
}

/** 编辑正主或移出件的信息：复用比对接口已返回的快照，不再额外请求详情（避免扫描几百页目录）。 */
async function openDupEdit(targetId, label, dupId, snap) {
  if (!snap || !snap.exists) return toast('该作品已失联，无法编辑');
  const c = snap;
  const oldName = c.folderName || pathName(c.path);
  let remote = null, touched = false;
  const body = `<div class="hint" style="margin:0 0 14px">正在编辑：<b>${esc(label)}</b>。<br>
    改动会<b>同时重命名磁盘上的文件夹</b>，这样刷新后作品名不会被旧文件夹名覆盖回去。<br>
    「文件夹名」默认按 <b>作品名_禁漫号</b> 生成（解析结果与填写值一致）；你也可以手动改回带汉化组/社团标签的名字，保存后<b>作品名以文件夹名为准</b>。</div>
    <div class="form-row"><label>作品名</label><input type="text" id="edTitle" value="${esc(c.title || '')}" placeholder="正确作品名"></div>
    <div class="form-row"><label>禁漫号</label><input type="text" id="edCode" value="${esc(c.code || '')}" placeholder="例如 1496080"></div>
    <div class="form-row"><label>文件夹名</label><input type="text" id="edFolder" value="${esc(suggestFolderName(c.title, c.code, oldName))}"></div>
    <div class="ed-old">原名：${esc(oldName)}</div>
    <div class="ed-fetch"><button class="btn" id="edFetch">从禁漫天堂抓取正确作品名</button><button class="btn" id="edPaste">粘贴页面 HTML（403 时用）</button><span id="edFetchMsg" class="hint"></span></div>
    <div class="ed-paste" id="edPasteBox" hidden>
      <div class="hint" style="margin:0 0 6px">站点返回 403 时：在浏览器打开该作品详情页 → 右键「查看网页源代码」→ 全选复制粘贴到这里，同样能提取正确作品名（完全离线，不走网络）。</div>
      <textarea id="edPasteHtml" placeholder="把作品详情页的 HTML 源代码粘贴到这里"></textarea>
      <button class="btn primary small" id="edPasteOk">从粘贴的 HTML 提取作品名</button>
    </div>
    <div class="hint" style="margin:10px 0 0">抓取会一并补齐标签 / 作者 / 简介等元数据（保存时生效）；作品名会先填入上方输入框，<b>确认后点保存</b>才会改动文件夹。</div>`;
  const foot = `<span class="spacer"></span><button class="btn" id="edCancel">取消</button><button class="btn primary" id="edSave">保存并重命名文件夹</button>`;
  modal('编辑作品信息', body, foot);
  const titleEl = $('#edTitle'), codeEl = $('#edCode'), folderEl = $('#edFolder');
  const recalc = () => { if (!touched) folderEl.value = suggestFolderName(titleEl.value, codeEl.value, oldName); };
  titleEl.oninput = recalc;
  codeEl.oninput = recalc;
  folderEl.oninput = () => { touched = true; };
  /** 在线抓取与离线粘贴 HTML 共用：把结果填进表单，但不写库，确认后点保存才生效。 */
  const applyRemote = (r, from) => {
    remote = r;
    titleEl.value = r.title;
    if (r.code) codeEl.value = r.code;
    recalc();
    const tags = Array.isArray(r.tags) ? r.tags : [];
    const tagBrief = tags.length ? '（标签：' + tags.slice(0, 6).map(esc).join('、') + (tags.length > 6 ? ' 等' + tags.length + '个' : '') + '）' : '';
    $('#edFetchMsg').textContent = (from === 'paste' ? '已从粘贴的页面提取' : '已抓到') + '作品名' + tagBrief + '，确认后点「保存」生效';
    toast('已填入作品名：' + r.title + (tags.length ? ' + ' + tags.length + ' 个标签' : ''));
  };
  $('#edFetch').onclick = async () => {
    const code = codeEl.value.trim();
    if (!code) return toast('请先填写禁漫号');
    const btn = $('#edFetch'); btn.disabled = true; btn.textContent = '抓取中…';
    $('#edFetchMsg').textContent = '';
    try {
      const r = await api('/api/duplicates/fetch', { method: 'POST', body: { code } });
      applyRemote(r, 'fetch');
    } catch (e) {
      // 下架/失联的作品粘贴 HTML 也救不回来，别给误导性的兜底提示。
      const hint = /下架|失联/.test(e.message) ? '；该作品可能已从站点移除，请手工填写' : '；可点「粘贴页面 HTML」兜底';
      $('#edFetchMsg').textContent = e.message + hint;
      toast(e.message);
    } finally {
      btn.disabled = false; btn.textContent = '从禁漫天堂抓取正确作品名';
    }
  };
  $('#edPaste').onclick = () => {
    const box = $('#edPasteBox');
    box.hidden = !box.hidden;
    if (!box.hidden) $('#edPasteHtml').focus();
  };
  $('#edPasteOk').onclick = async () => {
    const html = $('#edPasteHtml').value.trim();
    if (!html) return toast('请先粘贴页面 HTML');
    const btn = $('#edPasteOk'); btn.disabled = true; btn.textContent = '解析中…';
    $('#edFetchMsg').textContent = '';
    try {
      const r = await api('/api/duplicates/fetch', { method: 'POST', body: { code: codeEl.value.trim(), html } });
      applyRemote(r, 'paste');
      $('#edPasteBox').hidden = true;
    } catch (e) {
      $('#edFetchMsg').textContent = e.message;
      toast(e.message);
    } finally {
      btn.disabled = false; btn.textContent = '从粘贴的 HTML 提取作品名';
    }
  };
  $('#edCancel').onclick = () => showDupCompare(dupId);
  $('#edSave').onclick = async () => {
    const btn = $('#edSave');
    const folderName = folderEl.value.trim();
    if (!folderName) return toast('文件夹名不能为空');
    btn.disabled = true; btn.textContent = '保存中…';
    try {
      const r = await api('/api/duplicates/edit', {
        method: 'POST',
        body: { id: targetId, dupId, title: titleEl.value.trim(), code: codeEl.value.trim(), folderName, meta: remote }
      });
      toast(r.renamed ? '已保存并重命名文件夹：' + r.folderName : '已保存作品信息');
      await showDupCompare(dupId);
    } catch (e) {
      toast(e.message);
      btn.disabled = false; btn.textContent = '保存并重命名文件夹';
    }
  };
}

/** 在比对弹窗内展开该作品前若干页图片；两侧可同时展开，直接并排判断内容是否重复。 */
async function dupPreview(targetId, btn, dupId, restoreShown = 0) {
  const box = [...document.querySelectorAll('#overlay [data-pvbox]')].find(b => b.dataset.pvbox === targetId);
  if (!box) return;
  if (!box.hidden) { box.hidden = true; btn.textContent = '预览内容'; return; }
  box.hidden = false; btn.textContent = '收起预览';
  box._targetId = targetId; box._dupId = dupId || null;
  if (box._urls) {
    // 设置页的默认习惯可能在期间被改过：重新取生效习惯再按新排列刷新。
    box._habit = habitById(box._habitId || state.boot?.settings?.defaultHabitId || '1-ltr');
    renderDupPreview(box, false, true);
    return;
  }
  box.innerHTML = '<div class="hint">正在读取页面…</div>';
  try {
    const c = await api('/api/comics/' + encodeURIComponent(targetId));
    const urls = c.pageUrls || [];
    // 与阅读器完全同一口径：本部单独设置优先，否则跟随设置页的默认阅读习惯。
    box._habitId = c.habitId || '';
    box._custom = !!c.habitId;
    box._habit = habitById(box._habitId || state.boot?.settings?.defaultHabitId || '1-ltr');
    if (!urls.length) { box.innerHTML = '<div class="hint">该作品没有可预览的页面</div>'; return; }
    box._urls = urls;
    if (restoreShown) box.dataset.shown = String(restoreShown);
    renderDupPreview(box, !restoreShown, !!restoreShown);
  } catch (e) {
    box.innerHTML = '<div class="hint">读取失败：' + esc(e.message) + '</div>';
  }
}
/** 预览按当前生效的阅读习惯排版：每屏页数分组、阅读方向决定排列，和阅读器保持一致。 */
function renderDupPreview(box, reset, keep = false) {
  const urls = box._urls || [];
  const h = box._habit || habit();
  const step = h.pages || 1;
  const shown = reset ? 0 : Number(box.dataset.shown || 0);
  // 每次多显示约 6 页，并落到整组边界，双页时不会把跨页拆开；keep 用于收起再展开，保持原进度。
  const next = keep
    ? Math.min(urls.length, Math.max(step, shown))
    : Math.min(urls.length, Math.ceil((shown + 6) / step) * step);
  const groups = [];
  for (let g = 0; g * step < next; g++) {
    const pages = [];
    for (let k = g * step; k < Math.min(next, (g + 1) * step); k++) pages.push(k);
    // 从右到左时第一页在右边，与阅读器 show() 的 DOM 顺序一致。
    const order = h.direction === 'rtl' && step === 2 ? [...pages].reverse() : pages;
    groups.push(`<div class="pv-group">${order.map(k =>
      `<div class="pv-thumb" data-pvpage="${k}" title="第 ${k + 1} 页 · 点此在阅读器中打开本页"><img loading="lazy" src="${esc(urls[k])}" alt="第 ${k + 1} 页"><span>${k + 1}</span></div>`).join('')}</div>`);
  }
  const dirCls = h.direction === 'down' ? ' down' : h.direction === 'rtl' ? ' rtl' : '';
  const modeName = esc(h.name || '单页 · 从左到右');
  const modeSrc = box._custom ? '本部单独设置' : '跟随设置页默认';
  const more = next < urls.length ? '<button class="btn" data-pvmore>再显示 6 页</button>' : '';
  box.innerHTML = `<div class="pv-mode">阅读模式：<b>${modeName}</b>（${modeSrc}） · 点任意页在阅读器中打开本页</div>
    <div class="pv-strip${dirCls}${step === 2 ? ' two' : ''}">${groups.join('')}</div>
    <div class="pv-foot"><span>已显示 ${next} / ${urls.length} 页</span>${more}<button class="btn" data-pvreader>用阅读器打开</button></div>`;
  box.dataset.shown = String(next);
  box.querySelectorAll('[data-pvpage]').forEach(el => {
    el.onclick = () => openReaderFromDup(box._targetId, Number(el.dataset.pvpage), box._dupId);
  });
  const m = box.querySelector('[data-pvmore]');
  if (m) m.onclick = () => renderDupPreview(box, false);
  const rd = box.querySelector('[data-pvreader]');
  if (rd) rd.onclick = () => openReaderFromDup(box._targetId, 0, box._dupId);
}
/** 从比对预览进阅读器：先关掉弹窗（它层级高于阅读器），退出阅读器时再自动回到比对。 */
async function openReaderFromDup(targetId, page = 0, dupId = null) {
  const box = [...document.querySelectorAll('#overlay [data-pvbox]')].find(b => b.dataset.pvbox === targetId);
  dupReturnId = dupId || null;
  dupReturnPreview = { targetId, shown: box ? Number(box.dataset.shown || 0) : 0 };
  pendingConfirm = null;
  closeModal();
  let opened = false;
  try { await openReader(targetId, page); opened = !!reader; }
  catch (e) {
    dupReturnId = null; dupReturnPreview = null;
    toast(e.message);
    if (dupId) showDupCompare(dupId);
    return;
  }
  // openReader 对「已失联」只弹 toast 不抛错，此时别把返回状态留成脏值。
  if (!opened) {
    dupReturnId = null; dupReturnPreview = null;
    if (dupId) showDupCompare(dupId);
  }
}
/** 确认误判：把重复件移回原书库。 */
async function restoreDupItem(id) {
  const yes = await askConfirm('移回原书库', '<div style="font-size:13px;color:#666;line-height:1.9">确认这是误判？该作品文件夹会<b>移回它原本所属的书库</b>（原位置还在就放回原位置，原位置不在了就放到那个书库的根目录），并从检视库移除。正主不受影响。</div>', '移回原书库');
  if (!yes) return;
  try {
    const r = await api('/api/duplicates/restore', { method: 'POST', body: { ids: [id] } });
    const one = (r.restored || [])[0];
    toast(`已移回 ${r.restored.length} 部` + (one ? `到 ${pathName(one.root) || '原书库'}：${pathName(one.path)}` : '') + (r.failed.length ? `，${r.failed.length} 部失败` : ''));
    await bootstrap(); await render();
  } catch (e) { toast(e.message); }
}
/** 反向替换：正主才是坏的那份 → 正主进回收站，检视库这份接管它在书库的位置。 */
async function replaceDupItem(id) {
  const yes = await askConfirm('改用它（删除正主）',
    `<div style="font-size:13px;color:#666;line-height:1.9">确认<b>正主才是坏的那份</b>？<br>
     · 正主的文件夹移入<b>回收站</b>（可在回收站还原或彻底删除）<br>
     · 检视库这份移到正主原来在书库里的位置，并从检视库移出<br>
     · 正主的评分 / 书评 / 收藏 / 阅读进度 / 书签会一起迁到留下来的这份</div>`, '改用它');
  if (!yes) return;
  try {
    const r = await api('/api/duplicates/replace', { method: 'POST', body: { id } });
    toast('已改用它' + (r.folderName ? '：' + r.folderName : '') + '，正主已移入回收站');
    await bootstrap(); await render();
  } catch (e) { toast(e.message); }
}
/** 确认重复：把重复件移入回收站（可还原），正主不受影响。 */
async function deleteDupItem(id) {
  const yes = await askConfirm('删除移出件', '<div style="font-size:13px;color:#666;line-height:1.9">确认这是重复作品？检视库里的这份实体文件夹会移入<b>回收站</b>（可在回收站还原或彻底删除），并从检视库移除。<b>留在原书库的正主不受影响</b>。</div>', '移入回收站');
  if (!yes) return;
  try {
    const r = await api('/api/duplicates/delete', { method: 'POST', body: { ids: [id] } });
    toast(`已删除 ${r.deleted.length} 个副本${r.failed.length ? `，${r.failed.length} 个失败` : ''}（可在回收站还原）`);
    await bootstrap(); await render();
  } catch (e) { toast(e.message); }
}
function viewRecycle() {
  const r = state.recycle, cap = pageCapacity();
  const items = r.items.slice((state.page - 1) * cap, state.page * cap);
  const rows = items.map(it => {
    const meta = [
      it.code ? '禁漫号 ' + it.code : '',
      it.recycledAt ? '移入 ' + it.recycledAt.slice(0, 10) : '',
      it.orphan ? 'delete/ 中的文件夹（无作品记录）'
        : [it.pageCount + ' 页', it.rating ? '评分 ' + it.rating + '★' : '', it.reviews ? it.reviews + ' 条书评' : ''].filter(Boolean).join(' · '),
      it.originalPath ? '原位置 ' + it.originalPath : ''
    ].filter(Boolean).join(' · ');
    return `<div class="recycle-row">
      <div class="pinfo"><div class="ptitle">${esc(it.title)}${it.orphan ? ' <span class="rbadge">无记录</span>' : ''}</div>
        <div class="pmeta">${esc(meta)}</div>
        ${it.folderExists ? '' : '<div class="rwarn">回收站里的文件夹已不存在，仍可移除记录</div>'}</div>
      ${it.orphan ? '' : `<button class="btn small" data-detail="${esc(it.id)}">详情</button>`}
      <button class="btn small" data-restore="${esc(it.id)}" ${it.orphan ? 'disabled' : ''}>还原</button>
      <button class="btn small danger" data-purge="${esc(it.id)}">彻底删除</button></div>`;
  }).join('');
  const body = items.length ? `<div class="recycle-list">${rows}</div>`
    : '<div class="empty"><span class="big">◫</span>回收站是空的<br>删除作品时，本地文件夹会移到这里</div>';
  return `<div class="page-head"><h1>回收站</h1><span class="sub">${r.count} 个条目 · 文件夹位于 delete/ · 每页最多 ${cap} 条</span></div>
    <div class="recycle-bar"><span>移入回收站的作品仍保留书名、评分与书评；「还原」放回原书库，「彻底删除」或「清空回收站」会真正删掉文件夹和记录，释放磁盘空间。</span>
      <span class="spacer"></span>
      <button class="btn small" id="restoreAll" ${r.items.some(x => !x.orphan) ? '' : 'disabled'}>全部还原</button>
      <button class="btn small danger-solid" id="emptyRecycle" ${r.count ? '' : 'disabled'}>清空回收站</button></div>${body}${pager()}`;
}
function viewBookmarks() {
  const all = state.bookmarks?.items || [], cap = pageCapacity();
  const items = all.slice((state.page - 1) * cap, state.page * cap);
  const comics = new Set(all.map(x => x.comicId)).size;
  const rows = items.map(b => {
    const c = b.comic;
    const thumb = c?.coverUrl ? `<img src="${c.coverUrl}" alt="">` : `<div class="bm-none">${c?.lost ? '关联漫画<br>已失联' : '无封面'}</div>`;
    const title = c ? esc(c.title) : '作品记录已移除';
    return `<div class="bm-row"><div class="bm-thumb">${thumb}</div>
      <div class="bm-info"><div class="bm-title">${title}<span class="bm-page-badge">第 ${b.page + 1} 页</span></div>
        <div class="bm-reason ${b.reason ? '' : 'none'}">${b.reason ? esc(b.reason) : '未填写原因'}</div>
        <div class="bm-meta">${esc((b.createdAt || '').slice(0, 10))}${b.updatedAt ? ' · 编辑于 ' + esc(b.updatedAt.slice(0, 10)) : ''}${c ? ' · 共 ' + c.pageCount + ' 页' : ''}</div>
        ${c?.lost ? '<div class="bm-lost">关联漫画已失联，可在回收站还原后继续阅读</div>' : ''}</div>
      <button class="btn small primary" data-bmread="${esc(b.id)}" ${!c || c.lost ? 'disabled' : ''}>阅读</button>
      <button class="btn small" data-bmedit="${esc(b.id)}">编辑原因</button>
      <button class="btn small danger" data-bmdel="${esc(b.id)}">删除</button></div>`;
  }).join('');
  const body = items.length ? `<div class="bookmark-list">${rows}</div>`
    : '<div class="empty"><span class="big">◫</span>还没有书签<br>阅读时点顶栏「书签」，可为当前页添加书签并写下原因</div>';
  return `<div class="page-head"><h1>书签</h1><span class="sub">${all.length} 个书签 · ${comics} 部作品 · 每页最多 ${cap} 条</span></div>
    <div class="hint" style="margin:0 0 14px">点「阅读」会直接跳到对应页；书签只记录页码与原因，不会改动漫画文件。</div>${body}${pager()}`;
}
function openBookmark(id) {
  const b = (state.bookmarks?.items || []).find(x => x.id === id);
  if (!b) return;
  if (!b.comic || b.comic.lost) return toast('关联漫画已失联，无法跳转');
  return openReader(b.comicId, b.page).catch(e => toast(e.message));
}
function editBookmarkReason(id) {
  const b = (state.bookmarks?.items || []).find(x => x.id === id);
  if (!b) return;
  modal('编辑书签原因', `<div class="hint" style="margin:0 0 10px">${esc(b.comic?.title || '作品记录已移除')} · 第 ${b.page + 1} 页</div>
    <div class="bm-form"><label>做书签的原因</label><textarea id="bmEditReason">${esc(b.reason || '')}</textarea></div>`,
    `<span class="spacer"></span><button class="btn small" data-close>取消</button><button class="btn primary small" id="bmEditOk">保存</button>`, true);
  $('#bmEditOk').onclick = async () => {
    try {
      const r = await api('/api/bookmarks', { method: 'POST', body: { id, reason: $('#bmEditReason').value.trim() } });
      closeModal(); refreshBookmarks(r.items); toast('书签原因已更新');
    } catch (e) { toast(e.message); }
  };
}
async function deleteBookmark(id) {
  const yes = await askConfirm('删除书签', '<div style="font-size:13px;color:#666;line-height:1.9">删除后不可恢复，作品与漫画文件不受影响。</div>', '删除书签');
  if (!yes) return;
  try {
    const r = await api('/api/bookmarks?id=' + encodeURIComponent(id), { method: 'DELETE' });
    refreshBookmarks(r.items); toast('书签已删除');
  } catch (e) { toast(e.message); }
}
function viewProfile() {
  const p = state.profile;
  return `<div class="page-head"><h1>个人中心</h1><span class="sub">${esc(p.user.name)}</span></div>
    <div class="stat-row"><div class="stat">书库作品<b>${p.stats.comics}</b></div><div class="stat">收藏<b>${p.stats.favorites}</b></div>
    <div class="stat">书评<b>${p.stats.reviews}</b></div><div class="stat">平均评分<b>${p.stats.avgRating || '—'}</b></div></div>
    ${section('我的收藏夹', p.favorites)}
    <div class="section"><h2>我的书评</h2>${p.reviews.length ? p.reviews.map(r => `
      <div class="review-item"><div class="rhead"><span class="score">${'★'.repeat(r.score || 0)}</span><span>${esc(r.createdAt.slice(0, 10))}</span>
      <span class="chip click" data-detail="${r.comic.id}">${esc(r.comic.title)}</span></div><div class="rtext">${esc(r.text)}</div></div>`).join('') : '<div class="empty" style="padding:26px">还没有写过书评</div>'}</div>`;
}

/* ---------------- detail ---------------- */
function viewDetail() {
  const c = state.detail;
  const tags = c.tags || [], shown = state.showAllTags ? tags : tags.slice(0, 8);
  // 带删除叉的标签：悬停放大后露出 ×，点 × 只从这部作品移除，不影响同标签的其他作品。
  const delChip = (t, kind) => `<span class="chip click" data-searchtag="${esc(t)}" data-kind="${kind}">${esc(t)}<span class="chip-del" data-deltag="${esc(t)}" data-delkind="${kind}" title="从这部作品删除">×</span></span>`;
  const chips = (arr, kind) => (arr || []).map(t => delChip(t, kind)).join('') +
    `<span class="chip add" data-addfield="${kind}">+</span>`;
  const dateLine = `上架日期：${c.publishDate || c.addedAt?.slice(0, 10) || '—'} · 页数 ${c.pageCount} · ${c.views || 0} 次阅读 · ${c.code || '无禁漫号'}`;
  return `<button class="detail-back" data-back>‹ 返回</button><div class="detail-title" style="margin-bottom:14px">${esc(c.title)}</div>
  ${c.lost ? `<div class="lost-banner">关联漫画已失联：本地文件夹已移入回收站，评分与书评保留。可在左栏「回收站」一键还原，或彻底清空释放磁盘空间。</div>` : ''}
  <div class="detail">
    <div class="detail-cover">${c.lost ? '<div class="detail-lost">关联漫画已失联</div>' : (c.coverUrl ? `<img src="${c.coverUrl}" alt="">` : '')}
      <div class="cover-foot"><span class="cover-tags">${tags.length ? '标签：' + tags.map(esc).join(' · ') : '暂无标签'}</span><br>本地路径：${esc(c.path)}<br>${c.chapters?.length || 1} 个章节 · 共 ${c.pageCount} 页
      <div class="chapter-list">${(c.chapters || []).map(ch => `<span class="chip click" data-chapter="${ch.start}">${esc(ch.name)} (${ch.count})</span>`).join('')}</div></div>
    </div>
    <div>
      <div class="field"><label>禁漫号</label><div class="field-values"><span class="code-text">${esc(c.code || '—')}</span>
        <span class="chip add" data-addfield="code">编辑</span></div></div>
      <div class="field"><label>作品</label><div class="field-values"><span class="chip">${esc(c.title)}</span><span class="chip add" data-addfield="title">编辑</span></div></div>
      <div class="field"><label>登场人物</label><div class="field-values">${chips(c.characters, 'characters')}</div></div>
      <div class="field"><label>分类标签</label><div class="field-values">${shown.map(t => delChip(t, 'tags')).join('')}
        <span class="chip add" data-addfield="tags">+</span>${tags.length > 8 ? `<span class="chip all" id="toggleTags">${state.showAllTags ? '收起' : '显示全部'}</span>` : ''}</div></div>
      <div class="field"><label>作者</label><div class="field-values">${chips(c.authors, 'authors')}</div></div>
      <div class="detail-actions">
        ${c.lost ? '<button class="btn" disabled>无法阅读（已失联）</button>' : `<button class="btn primary" data-read="${c.id}">开始阅读</button>`}
        <button class="btn" id="jumpReview">评论 (${c.reviews?.length || 0})</button>
        <button class="btn" id="importMeta">导入元数据</button>
        <button class="btn" id="fetchMeta" ${c.code ? '' : 'disabled'} title="${c.code ? '根据禁漫号从禁漫天堂抓取作品详情' : '请先填写禁漫号'}">从禁漫天堂抓取</button>
        ${c.lost ? '' : `<button class="btn ${c.favorite ? 'ghost-active' : ''}" data-fav="${c.id}">${c.favorite ? '★ 已收藏' : '☆ 收藏'}</button>`}
        ${tags.length ? `<button class="btn" id="sameTag">搜同标签作品</button>` : ''}
        ${c.lost ? '' : '<button class="btn danger" id="delComic">删除作品</button>'}
      </div>
      ${c.description ? `<div class="description">${esc(c.description)}</div>` : '<div class="description" style="color:#bbb">暂无叙述，可在「导入元数据」或编辑要素里补充。</div>'}
      <div class="meta-line">${esc(dateLine)}</div>
      ${c.uploader ? `<div class="meta-line">上传者：${esc(c.uploader)}</div>` : ''}
      <div class="meta-line">元数据来源：${esc(({ local: '本地', manual: '手工编辑', html: 'HTML 导入', online: '禁漫天堂' })[c.metaSource] || c.metaSource || '本地')}</div>
      <div class="detail-sep"></div>
      <div class="section" style="margin-bottom:8px"><h2>我的评分与书评</h2></div>
      <div class="stars" id="stars">${[1, 2, 3, 4, 5].map(n => `<span class="star ${n <= (state.pendingRating || c.rating || 0) ? 'on' : ''}" data-star="${n}">★</span>`).join('')}
        <span class="rating-hint">${state.pendingRating ? state.pendingRating + '.0 分（未发表，发表书评后生效）' : c.rating ? c.rating + '.0 分' : '点击星星打分'}</span></div>
      <div class="review-box" id="reviewBox"><textarea id="reviewText" placeholder="写下你的书评…">${esc(state.reviewDraft || '')}</textarea>
        <div class="row"><button class="btn primary small" id="submitReview">发表书评</button><span class="hint" style="margin:0">书评会保存在本地，并显示在个人中心</span></div></div>
      <div id="reviewList">${(c.reviews || []).map(r => `<div class="review-item"><div class="rhead"><span class="score">${'★'.repeat(r.score || 0)}</span>
        <span>${esc(r.createdAt.slice(0, 10))}</span><span class="del" data-delreview="${r.id}">删除</span></div>
        <div class="rtext">${esc(r.text)}</div></div>`).join('') || '<div class="hint">暂无书评</div>'}</div>
    </div>
  </div>` + viewRecommendations();
}

/** 详情下方：按共同分类标签数量推荐相似漫画。 */
function viewRecommendations() {
  const r = state.recommend || { items: [], total: 0 };
  const all = r.items || [];
  const per = Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
  const list = state.showAllRecommend ? all : all.slice(0, per);
  const extra = all.length > per
    ? `<button class="more" id="toggleRecommend">${state.showAllRecommend ? '收起' : '显示全部 ' + all.length + ' 部 ↗'}</button>` : '';
  const head = `<div class="section"><h2>相似标签推荐${extra}</h2>`;
  if (!list.length) return head + '<div class="hint" style="margin-top:-4px">暂无拥有共同分类标签的作品；补充本作的分类标签后，这里会列出相似的漫画。</div></div>';
  const tip = r.total > all.length ? `，当前列出前 ${all.length} 部` : '';
  return head + `<div class="hint" style="margin:-6px 0 12px">按共同分类标签数量排序，共 ${r.total} 部相似作品${tip}</div>` +
    gridOpen() + list.map(c => card(c, `共同 ${c.sharedCount} 个标签`, '共同标签：' + (c.sharedTags || []).join('、'))).join('') + '</div></div>';
}

/* ---------------- modal helpers ---------------- */
function modal(title, body, foot, small = false, step = '') {
  $('#overlay').innerHTML = `<div class="modal ${small ? 'small' : ''}">
    <div class="modal-head"><h3>${title}</h3>${step ? `<span class="step">${step}</span>` : ''}<button class="modal-close" data-close>×</button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
  $('#overlay').hidden = false;
}
let pendingConfirm = null;
function closeModal() {
  $('#overlay').hidden = true; $('#overlay').innerHTML = '';
  if (pendingConfirm) { const cancel = pendingConfirm; pendingConfirm = null; cancel(); }
}
function promptModal(title, label, value, onOk) {
  modal(title, `<div class="form-row"><label>${label}</label><input type="text" id="promptVal" value="${esc(value || '')}"></div><div class="hint">回车确认，Esc 取消</div>`,
    `<span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn primary" id="promptOk">确定</button>`, true);
  const f = async () => { const v = $('#promptVal').value.trim(); if (!v) return; closeModal(); await onOk(v); };
  $('#promptOk').onclick = f;
  $('#promptVal').onkeydown = e => { if (e.key === 'Enter') f(); };
  $('#promptVal').focus(); $('#promptVal').select();
}

/* ---------------- 添加（系统原生选择器） ---------------- */
function closeMenus() { document.querySelectorAll('.menu,.add-menu,.fav-menu,.reader-menu,.nav-menu').forEach(x => x.remove()); navMenu = null; }
function openAddMenu() {
  closeMenus();
  const m = document.createElement('div');
  m.className = 'add-menu';
  m.innerHTML = '<button id="addFolderOpt">添加本地文件夹</button><button id="addFileOpt">打开本地文件</button>';
  $('.topbar').appendChild(m);
  $('#addFolderOpt').onclick = () => { closeMenus(); addLocalFolder(); };
  $('#addFileOpt').onclick = () => { closeMenus(); addLocalFile(); };
}
async function addLocalFolder() {
  try {
    const r = await api('/api/fs/pick-folder', { method: 'POST', body: {} });
    if (r.canceled || !r.path) return;
    await importPath(r.path);
  } catch (e) { toast(e.message); }
}
async function addLocalFile() {
  try {
    const r = await api('/api/fs/pick-file', { method: 'POST', body: {} });
    if (r.canceled || !r.path) return;
    await importPath(r.dir || r.path);
  } catch (e) { toast(e.message); }
}
/** 选择完文件夹后立即加载全部漫画；仅在出现重名时才询问。 */
async function importPath(folder) {
  toast('正在检查书库…');
  try {
    const pv = await api('/api/library/preview', { method: 'POST', body: { path: folder } });
    if (pv.errors?.length) return toast(pv.errors.join('; '));
    let skip = true;
    if (pv.conflictCount) {
      const choice = await askDuplicate(pv.conflictCount);
      if (choice === null) return;
      skip = choice;
    }
    const r = await api('/api/library/add', {
      method: 'POST',
      body: { path: folder, skipDuplicates: skip, overwrite: !skip, onlineMetadata: !!state.boot.settings.onlineMetadata }
    });
    await bootstrap();
    go('library');
    toast(r.added ? `已加载 ${r.added} 部漫画${r.skipped ? `，跳过 ${r.skipped} 部重复` : ''}` : '没有找到新的漫画文件夹');
    await offerDuplicateCleanup(); // 自动检测重复并给清单，确认后移入 duplicates/
  } catch (e) { toast(e.message); }
}
function askDuplicate(n) {
  return new Promise(resolve => {
    modal('名称重复', `<div style="font-size:13px;color:#666;line-height:1.9">检测到 <b style="color:#e07a20">${n}</b> 部漫画的名称与书库中已有作品重复，是否跳过这些文件夹？</div>`,
      `<span class="spacer"></span><button class="btn" id="dupCancel">取消</button><button class="btn" id="dupKeep">仍然添加</button><button class="btn primary" id="dupSkip">跳过重复</button>`, true);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done(null);
    $('#dupSkip').onclick = () => done(true);
    $('#dupKeep').onclick = () => done(false);
    $('#dupCancel').onclick = () => done(null);
    document.querySelector('.modal-close').onclick = () => done(null);
  });
}

/* ---------------- 重复作品：清单 + 移入 duplicates/ 检视 ---------------- */
/** 扫描重复文件夹，弹出带勾选的清单；确认后把勾选的移入 duplicates/。 */
async function offerDuplicateCleanup() {
  try {
    const r = await api('/api/duplicates');
    if (!r.pendingCount) return;
    const ids = await askDuplicateMove(r.pending);
    if (!ids || !ids.length) return;
    const res = await api('/api/duplicates/move', { method: 'POST', body: { ids } });
    const notes = [`已移入 ${res.moved.length} 个重复文件夹到 duplicates/ 供检视`];
    if (res.removed) notes.push(`移除 ${res.removed} 条重复记录`);
    if (res.failed.length) notes.push(`${res.failed.length} 个移动失败`);
    toast(notes.join('，'));
  } catch (e) { toast('重复检测失败：' + e.message); }
}
/** 勾选清单弹窗，返回要移走的 id 数组（取消为空数组）。 */
function askDuplicateMove(items) {
  return new Promise(resolve => {
    const rows = items.map(it => `<label class="dup-row"><input type="checkbox" class="dup-check" value="${esc(it.id)}" checked>
      <span class="dup-main"><b>${esc(it.title)}</b>${it.code ? ` <span class="dup-code">${esc(it.code)}</span>` : ''}
        <span class="hint" style="margin:0">${esc(it.reason)} · 与「${esc(it.matchTitle || '已收录作品')}」重复${it.pageCount ? ` · ${it.pageCount} 页` : ''}</span>
        <span class="dup-path">${esc(it.path)}</span></span></label>`).join('');
    const body = `<div class="hint" style="margin:0 0 10px">检测到以下 <b>${items.length}</b> 个重复文件夹（名称或禁漫号与已收录作品相同）。勾选确认后会把它们<b>移动到项目内 duplicates/ 目录</b>，方便你集中检视；正主作品与其评分书评不受影响。</div>
      <div class="dup-list">${rows}</div>
      <label class="dup-all"><input type="checkbox" id="dupAll" checked> 全选</label>`;
    const foot = `<span class="spacer"></span><button class="btn" id="dupMoveCancel">稍后处理</button><button class="btn primary" id="dupMoveOk">移入选中的文件夹</button>`;
    modal('重复作品清单', body, foot);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done([]);
    const picks = () => [...document.querySelectorAll('.dup-check:checked')].map(x => x.value);
    $('#dupAll').onchange = e => document.querySelectorAll('.dup-check').forEach(x => { x.checked = e.target.checked; });
    $('#dupMoveCancel').onclick = () => done([]);
    $('#dupMoveOk').onclick = () => done(picks());
    document.querySelector('.modal-close').onclick = () => done([]);
  });
}

/* ---------------- 删除 / 取消收藏 / 回收站 ---------------- */
const RECYCLE_HINT = '如果不希望删除的本子占据本地内存，请到左栏「回收站」清空；也可以在那里一键还原作品。';
function knownComic(id) {
  const pools = [state.comics, state.detail?.id === id ? [state.detail] : [],
    ...Object.values(state.home || {}).filter(Array.isArray), state.profile?.favorites || []];
  for (const p of pools) { const c = p.find(x => x.id === id); if (c) return c; }
  return null;
}
function namesOf(ids) {
  return ids.slice(0, 3).map(id => `「${esc(knownComic(id)?.title || id)}」`).join('、') + (ids.length > 3 ? ` 等 ${ids.length} 部` : '');
}
/** 统一决策弹窗：返回 'unfavorite' | 'recycle' | null */
function askRemove(ids) {
  return new Promise(resolve => {
    const isLost = id => !!knownComic(id)?.lost;
    const favs = ids.filter(id => !isLost(id) && knownComic(id)?.favorite);
    const others = ids.filter(id => !isLost(id) && !knownComic(id)?.favorite);
    const lost = ids.filter(isLost);
    let body = `<div class="rm-list">`;
    if (favs.length) body += `<div><b>收藏作品 ${favs.length} 部</b>：${namesOf(favs)}<br><span class="hint" style="margin:0">可选「仅取消收藏」，本地文件夹与全部数据不变</span></div>`;
    if (others.length) body += `<div><b>其他作品 ${others.length} 部</b>：${namesOf(others)}<br><span class="hint" style="margin:0">一律移入回收站，保留评分书评并标记「关联漫画已失联」</span></div>`;
    if (lost.length) body += `<div><b>失联作品 ${lost.length} 部</b>：${namesOf(lost)}<br><span class="hint" style="margin:0">本地文件夹已不存在（书库缺失），将直接移除记录，不进回收站</span></div>`;
    body += `</div><div class="hint">移入回收站会把漫画文件夹移到 <b>delete/</b>，评分、书评、标签与阅读记录都会保留；作品本身不再可阅读。失联作品只移除软件内的记录，不碰磁盘。${RECYCLE_HINT}</div>`;
    const okLabel = favs.length ? '全部移入回收站' : (others.length ? `移入回收站 (${others.length})` : `移除记录 (${lost.length})`);
    const foot = `<span class="spacer"></span><button class="btn" id="delCancel">取消</button>` +
      (favs.length ? `<button class="btn primary" id="delUnfav">仅取消收藏</button>` : '') +
      `<button class="btn danger-solid" id="delRecycle">${okLabel}</button>`;
    modal('删除作品', body, foot);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done(null);
    $('#delCancel').onclick = () => done(null);
    if (favs.length) $('#delUnfav').onclick = () => done('unfavorite');
    $('#delRecycle').onclick = () => done('recycle');
    document.querySelector('.modal-close').onclick = () => done(null);
  });
}
async function applyRemove(ids, action) {
  const isLost = id => !!knownComic(id)?.lost;
  const lost = ids.filter(isLost);
  const favs = ids.filter(id => !isLost(id) && knownComic(id)?.favorite);
  const others = ids.filter(id => !isLost(id) && !knownComic(id)?.favorite);
  // 失联作品（文件夹已不存在）不走回收站，直接移除记录
  const toRecycle = action === 'recycle' ? ids.filter(id => !isLost(id)) : (action === 'unfavorite' ? others : []);
  const toUnfav = action === 'unfavorite' ? favs : [];
  let unfavorited = 0, moved = 0, purged = 0, failed = [];
  if (toUnfav.length) unfavorited = (await api('/api/comics/unfavorite', { method: 'POST', body: { ids: toUnfav } })).unfavorited;
  if (toRecycle.length) {
    const r = await api('/api/comics/recycle', { method: 'POST', body: { ids: toRecycle } });
    moved = r.moved; failed = r.failed || [];
    purged += (r.dropped || []).length; // 后端发现文件夹已不存在，直接移除了记录
  }
  if (lost.length) purged += (await api('/api/comics/purge-lost', { method: 'POST', body: { ids: lost } })).removed;
  closeReader();
  await bootstrap();
  if (moved || unfavorited || purged || failed.length) {
    const parts = [];
    if (unfavorited) parts.push(`已取消收藏 <b>${unfavorited}</b> 部`);
    if (moved) parts.push(`已移入回收站 <b>${moved}</b> 部，评分与书评保留`);
    if (purged) parts.push(`已移除失联记录 <b>${purged}</b> 部（本地文件夹已不存在，未改动磁盘）`);
    if (failed.length) parts.push(`<span style="color:#d9534f">${failed.length} 部失败：${esc(failed.map(f => f.title + '(' + f.error + ')').join('；'))}</span>`);
    modal('操作完成', `<div class="hint" style="margin:0 0 8px;font-size:13px">${parts.join('<br>')}</div>` +
      (moved ? `<div class="hint">${RECYCLE_HINT}<br>在回收站点「还原」即可自动放回原书库并恢复阅读。</div>` : ''),
      `<span class="spacer"></span><button class="btn primary" data-close>知道了</button>`, true);
  }
  return { unfavorited, moved, purged };
}
async function deleteComic(id) {
  try {
    if (!knownComic(id)) state.comics.push(await api('/api/comics/' + encodeURIComponent(id)));
    const action = await askRemove([id]);
    if (!action) return;
    const wasDetail = state.view === 'detail';
    const r = await applyRemove([id], action);
    state.selected.delete(id);
    // 详情里删掉这本书后，回到进来之前那一页（含原来的页码），不要留在已失效的详情页。
    if (wasDetail && (r.moved || r.purged)) goBack();
  } catch (e) { toast(e.message); }
}

/** 详情页「移动」：直接弹出收藏夹选择，不跳到收藏夹页面。 */
async function moveDetailToCollection(c) {
  if (c.lost) return toast('该作品已失联，无法移动');
  const cols = state.boot?.collections || [];
  const body = `<div class="hint" style="margin:0 0 10px">把「${esc(c.title)}」移动到哪个收藏夹？</div>` +
    `<div class="fav-pick">${cols.map(x => `<button class="btn" data-movecol="${esc(x.id)}">${esc(x.name)}</button>`).join('')}</div>`;
  modal('移动作品', body, '<span class="spacer"></span><button class="btn" data-close>取消</button>', true);
  document.querySelectorAll('[data-movecol]').forEach(btn => btn.onclick = async () => {
    const target = btn.dataset.movecol, name = btn.textContent.trim();
    closeModal();
    try {
      if (c.favorite) await api('/api/comics/move', { method: 'POST', body: { ids: [c.id], collectionId: target } });
      else await api(`/api/comics/${c.id}/favorite`, { method: 'POST', body: { value: true, collectionId: target } });
      await bootstrap(); await render();
      toast(`已移动到「${name}」`);
    } catch (e) { toast(e.message); }
  });
}
function deleteBar() {
  const n = state.selected.size;
  return `<div class="delete-bar"><b>删除模式</b><span class="db-hint">框选或点圆圈选择；收藏作品可取消收藏或移入回收站，其他作品移入回收站</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选</button>
    <button class="btn small danger-solid" id="delSelected" ${n ? '' : 'disabled'}>删除选中</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
}
function enterSelectMode(kind = 'delete') {
  // 详情页只有一部作品：直接对这部作品操作，不要跳到书库/收藏夹第一页再让用户找。
  if (state.view === 'detail' && state.detail) {
    if (kind === 'move') return moveDetailToCollection(state.detail);
    return deleteComic(state.detail.id);
  }
  if (['settings', 'recycle'].includes(state.view)) {
    const b = [...state.backStack].reverse().find(x => x.view !== 'detail' && x.view !== state.view);
    return go(b?.view || 'library', { page: b?.page || 1, folderPath: b?.folderPath || '', tag: b?.tag || '', collectionId: b?.collectionId || '', q: b?.q || '' });
  }
  state.selectMode = true; state.selectKind = kind; state.selected.clear();
  render();
}
function exitSelectMode() {
  state.selectMode = false; state.selected.clear(); render();
}
function moveBar() {
  const n = state.selected.size;
  const cols = state.boot?.collections || [];
  return `<div class="delete-bar move-bar"><b>移动模式</b><span class="db-hint">框选或点圆圈选择收藏作品，再选择目标收藏夹</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选</button>
    <select class="bar-select" id="moveTargetSel">${cols.map(c => `<option value="${esc(c.id)}" ${c.id === state.moveTarget ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <button class="btn small primary" id="moveSelected" ${n ? '' : 'disabled'}>移动选中</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
}
async function moveSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  try {
    const r = await api('/api/comics/move', { method: 'POST', body: { ids, collectionId: state.moveTarget } });
    state.selectMode = false; state.selected.clear();
    await bootstrap(); await render();
    const name = state.boot.collections.find(c => c.id === state.moveTarget)?.name || '';
    toast(`已移动 ${r.moved} 部到「${name}」` + (r.failed?.length ? `，${r.failed.length} 部失败` : ''));
  } catch (e) { toast(e.message); }
}
function toggleSelect(id) {
  state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
  updateSelectionUI();
}
function updateSelectionUI() {
  document.querySelectorAll('.card.selectable').forEach(el => {
    const on = state.selected.has(el.dataset.sel);
    el.classList.toggle('selected', on);
    el.querySelector('.select-dot')?.classList.toggle('on', on);
  });
  const n = state.selected.size;
  const c = $('#selCount'), b = $('#delSelected') || $('#moveSelected');
  if (c) c.textContent = n;
  if (b) {
    const label = b.id === 'moveSelected' ? '移动选中' : '删除选中';
    b.disabled = !n; b.textContent = n ? `${label} (${n})` : label;
  }
}
async function deleteSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  const action = await askRemove(ids);
  if (!action) return;
  try {
    await applyRemove(ids, action);
    state.selectMode = false; state.selected.clear();
    await render();
  } catch (e) { toast(e.message); }
}
/** 书库文件夹已从磁盘消失时，刷新后可一键移除这些书库及记录（不碰磁盘）。 */
function askRemoveMissingFolders(missing) {
  return new Promise(resolve => {
    const body = `<div class="rm-list"><div><b>检测到 ${missing.length} 个书库缺失</b>：本地文件夹已不存在，软件内的记录无法继续阅读。</div>
      <div>${missing.map(f => `<div class="missing-folder">${esc(f.path)} <span>${f.count} 部记录</span></div>`).join('')}</div></div>
      <div class="hint">移除只清理软件内的书库与作品记录，不会删除磁盘文件；如果文件夹只是被移动，请先「添加」重新指向新位置。</div>`;
    modal('书库缺失', body, `<span class="spacer"></span><button class="btn" id="mfLater">稍后处理</button><button class="btn danger-solid" id="mfRemove">移除缺失书库</button>`, true);
    const done = async v => {
      pendingConfirm = null; closeModal();
      if (v) {
        const r = await api('/api/library/remove-missing', { method: 'POST' });
        await bootstrap(); await render();
        toast(`已移除 ${r.folders.length} 个缺失书库、${r.removed} 部记录`);
      }
      resolve(v);
    };
    pendingConfirm = () => done(false);
    $('#mfLater').onclick = () => done(false);
    $('#mfRemove').onclick = () => done(true);
    document.querySelector('.modal-close').onclick = () => done(false);
  });
}

/* ---------------- 回收站视图：还原 / 彻底删除 / 清空 ---------------- */
function askConfirm(title, body, okLabel) {
  return new Promise(resolve => {
    modal(title, body, `<span class="spacer"></span><button class="btn" id="cfCancel">取消</button><button class="btn danger-solid" id="cfOk">${esc(okLabel)}</button>`, true);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done(false);
    $('#cfCancel').onclick = () => done(false);
    $('#cfOk').onclick = () => done(true);
    document.querySelector('.modal-close').onclick = () => done(false);
  });
}
async function restoreRecycle(ids) {
  if (!ids.length) return toast('没有可还原的作品');
  try {
    const r = await api('/api/recycle/restore', { method: 'POST', body: { ids } });
    await bootstrap(); await render();
    toast(`已还原 ${r.moved} 部作品` + (r.failed?.length ? `，${r.failed.length} 部失败：${r.failed.map(f => f.error).join('；')}` : ''));
  } catch (e) { toast(e.message); }
}
async function purgeRecycle(ids) {
  const all = !ids;
  const n = all ? (state.recycle?.count || 0) : ids.length;
  if (!n) return toast('回收站是空的');
  const title = all ? '清空回收站' : '彻底删除作品';
  const ok = await askConfirm(title,
    `<div style="font-size:13px;color:#666;line-height:1.9">将<b style="color:#d9534f">永久删除</b> ${n} 个条目在 <b>delete/</b> 里的漫画文件夹，并移除对应的书名、评分、书评与阅读记录。<br>此操作不可撤销，删除后释放磁盘空间。</div>`,
    all ? '清空回收站' : '彻底删除');
  if (!ok) return;
  try {
    const r = await api('/api/recycle/purge', { method: 'POST', body: all ? {} : { ids } });
    await bootstrap(); await render();
    toast(`已彻底删除 ${r.removed} 个条目` + (r.failed?.length ? `，${r.failed.length} 个失败` : ''));
  } catch (e) { toast(e.message); }
}
/* ---------------- 收藏到指定收藏夹 ---------------- */
async function toggleFavorite(id, e) {
  const c = knownComic(id);
  const cols = state.boot?.collections || [];
  if (c?.favorite || cols.length <= 1) {
    try {
      await api(`/api/comics/${id}/favorite`, { method: 'POST', body: c?.favorite ? { value: false } : { value: true } });
      await bootstrap();
    } catch (err) { toast(err.message); }
    return;
  }
  openFavMenu(id, e);
}
function openFavMenu(id, e) {
  closeMenus();
  const cols = state.boot.collections;
  const m = document.createElement('div');
  m.className = 'fav-menu';
  m.style.left = Math.max(8, Math.min(e.clientX || 100, innerWidth - 190)) + 'px';
  m.style.top = Math.max(8, Math.min((e.clientY || 100) + 6, innerHeight - cols.length * 34 - 50)) + 'px';
  m.innerHTML = '<div class="fav-menu-head">收藏到</div>' +
    cols.map(c => `<button data-favtarget="${esc(c.id)}">${ic.fav}<span>${esc(c.name)}</span></button>`).join('');
  document.body.appendChild(m);
  m.querySelectorAll('[data-favtarget]').forEach(b => b.onclick = async () => {
    const cid = b.dataset.favtarget, name = b.querySelector('span').textContent;
    closeMenus();
    try {
      await api(`/api/comics/${id}/favorite`, { method: 'POST', body: { value: true, collectionId: cid } });
      await bootstrap(); toast('已收藏到「' + name + '」');
    } catch (err) { toast(err.message); }
  });
}

/* ---------------- 长按卡片拖到侧栏收藏夹 ---------------- */
let cardDrag = null;
function startCardDrag(d) {
  d.active = true;
  suppressClick = true;
  const c = knownComic(d.id);
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.innerHTML = `${ic.fav}<span>${esc(c?.title || '')}</span><em>松手放到左侧收藏夹</em>`;
  document.body.appendChild(ghost);
  d.ghost = ghost;
  document.body.classList.add('card-dragging');
  $('.sidebar').classList.remove('collapsed');
  state.expanded.favorites = true;
  renderNav();
  Object.assign(ghost.style, { left: (d.x + 14) + 'px', top: (d.y + 14) + 'px' });
  if ((state.boot?.collections || []).length < 2) toast('先点侧栏「收藏夹」旁的 + 新建一个收藏夹');
}
function cancelCardDrag() {
  const d = cardDrag;
  if (!d) return;
  clearTimeout(d.timer); cardDrag = null;
  if (!d.active) return;
  d.ghost?.remove();
  document.body.classList.remove('card-dragging');
  document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
  setTimeout(() => { suppressClick = false; }, 90);
}
async function applyCardDrag(id, collectionId) {
  const c = knownComic(id);
  if (c?.favorite && (c.collectionId || 'default') === collectionId) return toast('作品已在该收藏夹');
  try {
    if (c?.favorite) await api('/api/comics/move', { method: 'POST', body: { ids: [id], collectionId } });
    else await api(`/api/comics/${id}/favorite`, { method: 'POST', body: { value: true, collectionId } });
    await bootstrap();
    const name = state.boot.collections.find(x => x.id === collectionId)?.name || '';
    toast(`已${c?.favorite ? '移动' : '收藏'}到「${name}」`);
  } catch (e) { toast(e.message); }
}
let navDrag = null;
document.addEventListener('mousedown', e => {
  if (e.button !== 0 || state.selectMode) return;
  // 书库导航项本身是 button，必须先于下面的 button 排除判断处理。
  const nav = e.target.closest('[data-navfolder]');
  if (nav) {
    if (e.target.closest('#overlay,#reader,.recycle-row,.delete-bar')) return;
    const d = { path: nav.dataset.navfolder, x: e.clientX, y: e.clientY, active: false, over: '', after: false, moved: false };
    d.timer = setTimeout(() => startNavDrag(d), 100);
    navDrag = d;
    return;
  }
  if (e.target.closest('button,input,select,#overlay,#reader,.recycle-row,.delete-bar')) return;
  const card = e.target.closest('.card[data-read]');
  if (!card) return;
  const d = { id: card.dataset.read, x: e.clientX, y: e.clientY, active: false, target: '' };
  d.timer = setTimeout(() => startCardDrag(d), 100);
  cardDrag = d;
});
document.addEventListener('mousemove', e => {
  const d = cardDrag;
  if (!d) return;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) { clearTimeout(d.timer); cardDrag = null; }
    return;
  }
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
  Object.assign(d.ghost.style, { left: (e.clientX + 14) + 'px', top: (e.clientY + 14) + 'px' });
  document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
  const under = document.elementFromPoint(e.clientX, e.clientY);
  let el = under?.closest('[data-collection]');
  if (!el && under?.closest('.nav-subs-favorites')) {
    const items = [...document.querySelectorAll('.nav-subs-favorites [data-collection]')];
    for (const x of items) if (!el || Math.abs(x.getBoundingClientRect().top + x.getBoundingClientRect().height / 2 - e.clientY)
      < Math.abs(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2 - e.clientY)) el = x;
  }
  if (el) { el.classList.add('drop-target'); d.target = el.dataset.collection; }
  else d.target = '';
});
document.addEventListener('mouseup', () => {
  const d = cardDrag;
  if (!d) return;
  clearTimeout(d.timer); cardDrag = null;
  if (!d.active) return;
  d.ghost?.remove();
  document.body.classList.remove('card-dragging');
  document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
  const target = d.target;
  // 0.1 秒很短：若只是按住后原地松手（没真正拖动），仍按普通点击处理，避免吃掉「打开阅读」
  if (!d.moved && !target) { suppressClick = false; return; }
  setTimeout(() => { suppressClick = false; }, 90);
  if (target) applyCardDrag(d.id, target);
});
document.addEventListener('dragstart', e => { if (cardDrag || navDrag) e.preventDefault(); });
window.addEventListener('blur', () => { cancelCardDrag(); cancelNavDrag(); });

/* ---------- 左侧书库导航项：长按 0.1 秒拖动排序 ---------- */
function clearNavDropMarks() {
  document.querySelectorAll('[data-navfolder].drop-before,[data-navfolder].drop-after')
    .forEach(el => el.classList.remove('drop-before', 'drop-after'));
  document.querySelectorAll('#navMain .nav-row.drop-as-sub').forEach(el => el.classList.remove('drop-as-sub'));
}
function endNavDragVisuals(d) {
  d.ghost?.remove();
  document.body.classList.remove('nav-dragging');
  document.querySelectorAll('[data-navfolder]').forEach(el => el.classList.remove('drop-before', 'drop-after', 'dragging'));
  clearNavDropMarks();
}
function startNavDrag(d) {
  d.active = true;
  suppressClick = true;
  const f = (state.boot?.folders || []).find(x => x.path === d.path);
  const name = f?.name || pathName(d.path);
  d.fromLevel = f?.level || 2;
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost nav-drag-ghost';
  ghost.innerHTML = `${ic.folder}<span>${esc(name)}</span><em>${d.fromLevel === 1 ? '一级' : '二级'} · 拖动调整顺序/层级</em>`;
  document.body.appendChild(ghost);
  d.ghost = ghost;
  document.body.classList.add('nav-dragging');
  // 折叠时先展开，保证排序目标可见；DOM 重建无妨，后面只按 data-navfolder 定位
  if (!state.expanded.library) { state.expanded.library = true; renderNav(); }
  document.querySelectorAll('[data-navfolder]').forEach(el => {
    if (el.dataset.navfolder === d.path) el.classList.add('dragging');
  });
  Object.assign(ghost.style, { left: (d.x + 14) + 'px', top: (d.y + 14) + 'px' });
}
function cancelNavDrag() {
  const d = navDrag;
  if (!d) return;
  clearTimeout(d.timer); navDrag = null;
  if (!d.active) return;
  endNavDragVisuals(d);
  setTimeout(() => { suppressClick = false; }, 90);
}
async function applyNavDrag(d) {
  const folders = state.boot?.folders || [];
  const list = folders.map(f => f.path);
  if (!list.includes(d.path) || !d.over || d.over === d.path) return;
  const levels = new Map(folders.map(f => [f.path, f.level || 2]));
  const rest = list.filter(p => p !== d.path);
  const level = [1, 2].includes(d.level) ? d.level : (levels.get(d.path) || 2);
  let idx = -1;
  if (d.over.startsWith('@')) {
    // 拖到「本地库」标题/二级区域 = 收回二级；拖到导航空白处 = 提升一级
    if (d.over === '@library') {
      idx = rest.findIndex(p => (levels.get(p) || 2) === 2);
      if (idx < 0) idx = rest.length;
    } else idx = rest.length;
  } else {
    const at = rest.indexOf(d.over);
    if (at >= 0) idx = at + (d.after ? 1 : 0);
  }
  if (idx < 0) return;
  rest.splice(idx, 0, d.path);
  const items = rest.map(p => ({ path: p, level: p === d.path ? level : (levels.get(p) || 2) }));
  const unchanged = folders.every((f, i) => f.path === items[i].path && (f.level || 2) === items[i].level);
  if (unchanged) return;
  try {
    await api('/api/library/reorder', { method: 'POST', body: { items } });
    await bootstrap();
    renderNav();
    toast(level !== (d.fromLevel || 2)
      ? (level === 1 ? '已提升为一级书库' : '已移为本地库下的二级书库')
      : '书库顺序已保存');
  } catch (e) { toast(e.message); renderNav(); }
}
document.addEventListener('mousemove', e => {
  const d = navDrag;
  if (!d) return;
  if (!d.active) {
    // 0.1 秒内就大幅移动：视为普通点击/划过，取消拖拽
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) { clearTimeout(d.timer); navDrag = null; }
    return;
  }
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
  Object.assign(d.ghost.style, { left: (e.clientX + 14) + 'px', top: (e.clientY + 14) + 'px' });
  clearNavDropMarks();
  d.over = ''; d.after = false; d.level = 0;
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const el = under?.closest?.('[data-navfolder]');
  if (el) {
    const r = el.getBoundingClientRect();
    d.over = el.dataset.navfolder;
    d.level = Number(el.dataset.navlevel) || 2;
    d.after = e.clientY > r.top + r.height / 2;
    if (d.over !== d.path) el.classList.add(d.after ? 'drop-after' : 'drop-before');
  } else if (under?.closest?.('[data-view="library"],.nav-subs-library')) {
    d.over = '@library'; d.level = 2;
    const row = document.querySelector('#navMain [data-view="library"]')?.closest('.nav-row');
    row?.classList.add('drop-as-sub');
  } else if (under?.closest?.('#navMain')) {
    d.over = '@nav'; d.level = 1;
  }
  if (d.ghost?.querySelector('em')) {
    const lv = [1, 2].includes(d.level) ? d.level : (d.fromLevel || 2);
    d.ghost.querySelector('em').textContent = lv !== (d.fromLevel || 2)
      ? (lv === 1 ? '→ 提升为一级' : '→ 收回二级') : '拖动调整顺序/层级';
  }
});
document.addEventListener('mouseup', () => {
  const d = navDrag;
  if (!d) return;
  clearTimeout(d.timer); navDrag = null;
  if (!d.active) return; // 0.1 秒内松手：按普通点击处理
  endNavDragVisuals(d);
  // 长按后原地松手（没真正拖动）：仍按普通点击打开书库
  if (!d.moved && !d.over) { suppressClick = false; return; }
  setTimeout(() => { suppressClick = false; }, 90);
  if (d.over) applyNavDrag(d);
});

/* ---------- 批量抓取失败件 ---------- */
async function restoreFailedItems(ids) {
  if (!ids?.length) return toast('没有需要放回的作品');
  const yes = await askConfirm('移出失败栏', `<div style="font-size:13px;color:#666;line-height:1.9">把 <b>${ids.length}</b> 部作品从「抓取失败库」里移出，<b>文件本来就在原书库，不会被移动</b>；评分、书评与进度都保留，失败原因会从名单里移除。</div>`, '移出失败栏');
  if (!yes) return;
  try {
    const r = await api('/api/failed/restore', { method: 'POST', body: { ids } });
    await bootstrap(); await render();
    toast(`已移出失败栏 ${r.restored.length} 部（文件留在原书库）` + (r.failed.length ? `，${r.failed.length} 部失败：${r.failed.map(f => f.error).join('；')}` : ''));
  } catch (e) { toast(e.message); }
}
async function openFailedList() {
  try { await api('/api/failed/open-list', { method: 'POST', body: {} }); }
  catch (e) { toast(e.message); }
}
async function openFailedLocation() {
  try { await api('/api/failed/open', { method: 'POST', body: {} }); }
  catch (e) { toast(e.message); }
}

/* ---------- 书库导航项右键菜单：属性 / 显示名 / 层级 / 位置 ---------- */
let navMenu = null;
function closeNavMenu() { navMenu?.remove(); navMenu = null; }
function openNavMenu(p, x, y) {
  closeMenus();
  const f = (state.boot?.folders || []).find(x2 => x2.path === p);
  if (!f) return;
  const lv = f.level || 2;
  const m = document.createElement('div');
  m.className = 'nav-menu';
  m.dataset.path = p;
  m.innerHTML = `<div class="nav-menu-head">${esc(f.name || pathName(p))}<small>真实文件夹：${esc(pathName(p))}</small></div>
    <button data-navact="rename">重命名（仅软件显示名）</button>
    <div class="nav-menu-sep"></div>
    <button data-navact="up" ${lv === 1 ? 'disabled' : ''}>提升为一级导航</button>
    <button data-navact="down" ${lv === 2 ? 'disabled' : ''}>移到本地库（二级）</button>
    <button data-navact="move">移动至其他位置…</button>
    <div class="nav-menu-sep"></div>
    <button data-navact="info">查看占据空间</button>
    <button data-navact="locate">打开文件夹位置</button>`;
  document.body.appendChild(m);
  navMenu = m;
  const r = m.getBoundingClientRect();
  Object.assign(m.style, {
    left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px',
    top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px'
  });
}
document.addEventListener('contextmenu', e => {
  const nav = e.target.closest?.('[data-navfolder]');
  if (!nav || e.target.closest('#overlay,#reader')) return;
  e.preventDefault(); e.stopPropagation();
  openNavMenu(nav.dataset.navfolder, e.clientX, e.clientY);
}, true);
document.addEventListener('mousedown', e => {
  if (navMenu && !e.target.closest('.nav-menu')) closeNavMenu();
}, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeNavMenu(); }, true);
document.addEventListener('click', e => {
  const act = e.target.closest?.('[data-navact]');
  if (!act || act.disabled) return;
  e.preventDefault(); e.stopPropagation();
  const p = navMenu?.dataset.path || '';
  const action = act.dataset.navact;
  closeNavMenu();
  navAction(action, p).catch(err => toast(err.message || '操作失败'));
}, true);

async function refreshFolderNav() { await bootstrap(); renderNav(); }
async function navAction(action, p) {
  if (action === 'rename') {
    const f = (state.boot?.folders || []).find(x => x.path === p);
    promptModal('重命名书库', '软件中显示的名称（不会改动磁盘文件夹真实名称）', f?.name || pathName(p), async v => {
      try {
        await api('/api/library/rename', { method: 'POST', body: { path: p, name: v } });
        await refreshFolderNav();
        if (state.view === 'folder' && state.folderPath === p) render();
        toast('显示名称已更新：' + v);
      } catch (e) { toast(e.message); }
    });
    return;
  }
  if (action === 'up' || action === 'down') {
    const level = action === 'up' ? 1 : 2;
    await api('/api/library/level', { method: 'POST', body: { path: p, level } });
    await refreshFolderNav();
    toast(level === 1 ? '已提升为一级书库' : '已移为本地库下的二级书库');
    return;
  }
  if (action === 'move') {
    const pick = await api('/api/fs/pick-folder', { method: 'POST', body: {} });
    if (pick.canceled || !pick.path) return;
    const yes = await askConfirm('移动书库文件夹', '<div style="font-size:13px;color:#666;line-height:1.9">' +
      `把 <b>${esc(p)}</b> 整体移动到 <b>${esc(pick.path)}</b> 下：磁盘文件夹名保持不变，软件里所有作品路径、封面路径会自动同步。<br>移动后原位置将不再有这个文件夹。</div>`, '确认移动');
    if (!yes) return;
    const r = await api('/api/library/move', { method: 'POST', body: { path: p, parent: pick.path } });
    await bootstrap();
    if (state.folderPath === p || state.folderPath.startsWith(p + '\\') || state.folderPath.startsWith(p + '/')) go('library');
    else { renderNav(); await render(); }
    toast(`已移动到 ${r.path}，同步 ${r.moved} 部作品`);
    return;
  }
  if (action === 'info') {
    const r = await api('/api/library/info', { method: 'POST', body: { path: p } });
    const row = (k, v) => `<div class="pv-row"><span>${k}</span><b>${v}</b></div>`;
    const body = `<div class="hint" style="margin:-4px 0 12px">书库「${esc(r.name)}」的属性（显示名可改，真实文件夹名不变）</div>` +
      row('软件显示名', esc(r.name)) + row('真实文件夹名', esc(r.realName)) +
      row('导航层级', r.level === 1 ? '一级（顶层导航）' : '二级（本地库下）') +
      row('收录作品', r.comics + ' 部') +
      row('占用空间', r.exists ? fmtBytes(r.bytes) + (r.truncated ? '（部分统计）' : '') : '文件夹已不存在') +
      row('文件 / 子目录', r.exists ? r.files + ' 个文件 / ' + r.dirs + ' 个子目录' : '—') +
      `<div class="form-row" style="margin-top:12px"><label>磁盘路径</label><input type="text" id="navInfoPath" readonly value="${esc(r.path)}"></div>` +
      (r.error ? `<div class="hint">部分目录无法读取：${esc(r.error)}</div>` : '');
    modal('书库属性', body, `<span class="spacer"></span><button class="btn" id="navInfoCopy">复制路径</button><button class="btn primary" id="navInfoOpen">打开文件位置</button><button class="btn" data-close>关闭</button>`, true);
    $('#navInfoCopy').onclick = async () => {
      try { await navigator.clipboard.writeText(r.path); toast('路径已复制'); }
      catch (_) { $('#navInfoPath').select(); document.execCommand?.('copy'); toast('路径已复制'); }
    };
    $('#navInfoOpen').onclick = async () => {
      try { await api('/api/library/reveal', { method: 'POST', body: { path: p } }); }
      catch (e) { toast(e.message); }
    };
    return;
  }
  if (action === 'locate') {
    await api('/api/library/reveal', { method: 'POST', body: { path: p } });
    toast('已在文件管理器中定位');
  }
}

/* 左键按住框选 */
let boxSel = null, suppressClick = false;
document.addEventListener('mousedown', e => {
  if (!state.selectMode || e.button !== 0 || !e.target.closest('#content')) return;
  if (e.target.closest('button,input,.delete-bar,#overlay,#reader')) return;
  boxSel = { x: e.clientX, y: e.clientY, active: false };
  e.preventDefault();
});
document.addEventListener('mousemove', e => {
  if (!boxSel) return;
  if (!boxSel.active && Math.hypot(e.clientX - boxSel.x, e.clientY - boxSel.y) > 6) {
    boxSel.active = true;
    const d = document.createElement('div'); d.id = 'dragBox'; document.body.appendChild(d);
  }
  if (!boxSel.active) return;
  const r = { l: Math.min(boxSel.x, e.clientX), t: Math.min(boxSel.y, e.clientY),
    w: Math.abs(e.clientX - boxSel.x), h: Math.abs(e.clientY - boxSel.y) };
  const d = $('#dragBox');
  Object.assign(d.style, { left: r.l + 'px', top: r.t + 'px', width: r.w + 'px', height: r.h + 'px' });
  boxSel.rect = r;
});
document.addEventListener('mouseup', () => {
  if (!boxSel) return;
  if (boxSel.active) {
    const r = boxSel.rect;
    document.querySelectorAll('.card.selectable').forEach(el => {
      const b = el.getBoundingClientRect();
      if (b.left < r.l + r.w && b.right > r.l && b.top < r.t + r.h && b.bottom > r.t) state.selected.add(el.dataset.sel);
    });
    updateSelectionUI();
    suppressClick = true;
    setTimeout(() => suppressClick = false, 60);
    $('#dragBox')?.remove();
  }
  boxSel = null;
});

/* ---------------- 阅读背景颜色与方案 ---------------- */
const DEFAULT_READER_BG = '#1c1c1c';
/** 阅读背景默认五档：白色 / 护眼色 / 黑色 / 灰色 / 星空色。 */
const BG_PRESETS = [['#ffffff', '白色'], ['#f5ecd9', '护眼色'], ['#1c1c1c', '黑色'], ['#333333', '灰色'], ['#1b2440', '星空色']];
function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  const seg = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h / 60) % 6];
  return seg.map(n => Math.round((n + m) * 255));
}
function hsvToHex(h, s, v) {
  return '#' + hsvToRgb(h, s, v).map(n => n.toString(16).padStart(2, '0')).join('');
}
function hexToHsv(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  if (h < 0) h += 360;
  return { h, s: max ? d / max : 0, v: max };
}
function currentBg() {
  const s = state.boot.settings;
  return s.readerBgEnabled && /^#[0-9a-f]{6}$/i.test(s.readerBg || '') ? s.readerBg : DEFAULT_READER_BG;
}
function applyReaderBg() { const st = $('#rStage'); if (st) st.style.background = currentBg(); }
let bgHSV = hexToHsv(DEFAULT_READER_BG), bgSaveTimer = null;
function paintColorPicker() {
  const hex = currentBg();
  bgHSV = hexToHsv(hex);
  const a = (bgHSV.h - 90) * Math.PI / 180;
  const dot = $('#cpDot');
  if (dot) { dot.style.left = (50 + bgHSV.s * 50 * Math.cos(a)) + '%'; dot.style.top = (50 + bgHSV.s * 50 * Math.sin(a)) + '%'; }
  const bar = $('#cpValue');
  if (bar) bar.style.background = `linear-gradient(to right,#000,${hsvToHex(bgHSV.h, bgHSV.s, 1)})`;
  const handle = $('#cpHandle'); if (handle) handle.style.left = (bgHSV.v * 100) + '%';
  const prev = $('#cpPreview'); if (prev) prev.style.background = hex;
  const inp = $('#cpHex'); if (inp && document.activeElement !== inp) inp.value = hex.toUpperCase();
}
function persistReaderBg() {
  clearTimeout(bgSaveTimer);
  bgSaveTimer = setTimeout(() => {
    const s = state.boot.settings;
    api('/api/settings', { method: 'POST', body: { readerBg: s.readerBg, readerBgEnabled: s.readerBgEnabled, readerThemeId: s.readerThemeId } })
      .catch(e => toast(e.message));
  }, 220);
}
function setReaderColor(hex) {
  hex = String(hex || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(hex)) return;
  Object.assign(state.boot.settings, { readerBg: hex, readerBgEnabled: true, readerThemeId: '' });
  const on = $('#setReaderBgOn'); if (on) on.checked = true;
  paintColorPicker(); applyReaderBg();
  document.querySelectorAll('.theme-chip').forEach(x => x.classList.remove('active'));
  persistReaderBg();
}
function themeChips() {
  const list = state.boot.readerThemes || [], active = state.boot.settings.readerThemeId;
  return list.length ? list.map(t =>
    `<button class="theme-chip ${active === t.id ? 'active' : ''}" data-applytheme="${esc(t.id)}" title="应用方案"><span class="theme-swatch" style="background:${esc(t.color)}"></span><span>${esc(t.name)}</span><span class="theme-del" data-deltheme="${esc(t.id)}" title="删除方案">×</span></button>`).join('')
    : '<span class="hint">还没有保存的方案，选好颜色后输入名称保存即可</span>';
}
async function applyReaderTheme(id) {
  try {
    const r = await api('/api/reader-themes/apply', { method: 'POST', body: { id } });
    state.boot.settings = r.settings;
    const on = $('#setReaderBgOn'); if (on) on.checked = true;
    paintColorPicker(); applyReaderBg();
    const list = $('#themeList'); if (list) list.innerHTML = themeChips();
    closeMenus();
    toast('已应用「' + ((state.boot.readerThemes || []).find(t => t.id === id)?.name || '') + '」背景');
  } catch (e) { toast(e.message); }
}
let cpDrag = null;
function updateFromPicker(e) {
  if (!cpDrag) return;
  if (cpDrag.kind === 'wheel') {
    const r = $('#cpWheel').getBoundingClientRect(), R = r.width / 2;
    const dx = e.clientX - (r.left + R), dy = e.clientY - (r.top + R);
    const s = Math.min(1, Math.hypot(dx, dy) / R);
    const h = (Math.atan2(dy, dx) * 180 / Math.PI + 90 + 360) % 360;
    setReaderColor(hsvToHex(h, s, bgHSV.v));
  } else {
    const r = $('#cpValue').getBoundingClientRect();
    const v = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    setReaderColor(hsvToHex(bgHSV.h, bgHSV.s, v));
  }
}
document.addEventListener('mousedown', e => {
  const wheel = e.target.closest('#cpWheel'), bar = e.target.closest('#cpValue');
  if (!wheel && !bar) return;
  e.preventDefault();
  cpDrag = { kind: wheel ? 'wheel' : 'value' };
  updateFromPicker(e);
});
document.addEventListener('mousemove', e => { if (cpDrag) updateFromPicker(e); });
document.addEventListener('mouseup', () => { cpDrag = null; });

/* ---------------- 自动阅读快捷键 ---------------- */
const DEFAULT_AUTO_HOTKEY = 'Ctrl+Shift+KeyA';
const HOTKEY_NAMES = { Space: '空格', Enter: '回车', Escape: 'Esc', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Backspace: '退格', Tab: 'Tab',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Backquote: '`' };
let hotkeyCapture = false;
function currentHotkey() {
  const h = state.boot?.settings?.autoReadHotkey;
  return typeof h === 'string' ? h : DEFAULT_AUTO_HOTKEY;
}
/** 组合以 e.code 记录（不受输入法/键盘布局影响），例如 Ctrl+Shift+KeyA。 */
function comboFromEvent(e) {
  const code = e.code || '';
  if (!code || /^(Control|Alt|Shift|Meta)(Left|Right)?$/.test(code) || ['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return '';
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Meta');
  return [...mods, code].join('+');
}
function isHotkeyEvent(e, combo) { return !!combo && comboFromEvent(e) === combo; }
function hotkeyLabel(combo) {
  if (!combo) return '未设置';
  return combo.split('+').map(x => HOTKEY_NAMES[x] || x.replace(/^Key([A-Z])$/, '$1').replace(/^Digit(\d)$/, '$1').replace(/^Numpad/, '小键盘 ')).join(' + ');
}
function renderHotkeySetting() {
  const b = $('#setHotkey'); if (!b) return;
  b.textContent = hotkeyCapture ? '请按下组合键…' : hotkeyLabel(currentHotkey());
  b.classList.toggle('primary', hotkeyCapture);
  b.classList.toggle('capturing', hotkeyCapture);
  const tip = $('#hotkeyTip'); if (tip) tip.textContent = hotkeyCapture ? '按 Esc 取消录入' : `当前：${hotkeyLabel(currentHotkey())}`;
}
async function saveAutoHotkey(combo) {
  try {
    const r = await api('/api/settings', { method: 'POST', body: { autoReadHotkey: combo } });
    state.boot.settings.autoReadHotkey = r.settings.autoReadHotkey;
    renderHotkeySetting();
    toast(combo ? `自动阅读快捷键已设为 ${hotkeyLabel(combo)}` : '已清除自动阅读快捷键');
  } catch (e) { toast(e.message); }
}
document.addEventListener('keydown', e => {
  if (!hotkeyCapture) return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === 'Escape' || e.code === 'Escape') { hotkeyCapture = false; renderHotkeySetting(); return toast('已取消录入'); }
  const combo = comboFromEvent(e);
  if (!combo) return; // 只按修饰键时继续等待
  hotkeyCapture = false;
  saveAutoHotkey(combo);
}, true);

/* ---------------- 设置 / 标签 / 排序 ---------------- */
function viewSettings() {
  const s = state.boot.settings, dh = habitById(s.defaultHabitId);
  return `<div class="page-head"><h1>设置</h1></div>
  <div class="form-row"><label>显示名称</label><input type="text" id="setName" value="${esc(state.profile.user.name)}"><button class="btn small" id="saveName">保存</button></div>
  <div class="form-row"><label>每行本数</label><select id="setPerRow">${Array.from({length:11},(_,i)=>i+2).map(n=>`<option value="${n}" ${n===(Number(s.perRow)||8)?'selected':''}>${n} 本</option>`).join('')}</select>
    <span class="hint" style="margin:0">选择后立即生效；封面等比缩放，默认 8 本</span></div>
  <div class="detail-sep"></div>
  <div class="section"><h2>阅读习惯</h2>
    <div class="hint" style="margin:0 0 10px">默认组合：<b id="habitCurrent">${esc(dh.name)}</b>；阅读页可为某部作品单独设置，单独设置优先</div>
    <div class="hint" style="margin:0;font-weight:600;color:#555">每屏页数</div>
    <div class="habit-opts">${HABIT_PAGES.map(([id, , name]) => `<button class="habit-opt ${String(dh.pages) === id ? 'active' : ''}" data-defaulthabitpages="${id}">${name}</button>`).join('')}</div>
    <div class="hint" style="margin:0;font-weight:600;color:#555">阅读方向</div>
    <div class="habit-opts">${HABIT_DIRS.map(([id, name]) => `<button class="habit-opt ${dh.direction === id ? 'active' : ''}" data-defaulthabitdir="${id}">${name}</button>`).join('')}</div>
  </div>
  <div class="detail-sep"></div>
  <div class="section"><h2>自动阅读</h2>
    <div class="form-row"><label>进入快捷键</label>
      <button class="btn small ${hotkeyCapture ? 'primary capturing' : ''}" id="setHotkey">${esc(hotkeyCapture ? '请按下组合键…' : hotkeyLabel(currentHotkey()))}</button>
      <button class="btn small" id="hotkeyDefault">恢复默认</button>
      <button class="btn small" id="hotkeyClear">清除</button>
      <span class="hint" id="hotkeyTip" style="margin:0">当前：${esc(hotkeyLabel(currentHotkey()))}</span></div>
    <div class="hint" style="margin:0">点击左侧按钮后按下任意按键或组合键即可录入（按 Esc 取消）。阅读器中按该键进入自动阅读；自动阅读时进行任何操作都会退出该模式。</div>
  </div>
  <div class="detail-sep"></div>
  <div class="section"><h2>阅读背景颜色</h2>
    <label class="opt-row"><input type="checkbox" id="setReaderBgOn" ${s.readerBgEnabled ? 'checked' : ''}>自定义阅读背景（关闭时使用黑色）</label>
    <div class="color-picker">
      <div class="cp-wheel" id="cpWheel"><span class="cp-dot" id="cpDot"></span></div>
      <div class="cp-preview" id="cpPreview"></div>
      <div class="cp-value" id="cpValue"><span class="cp-handle" id="cpHandle"></span></div>
      <div class="cp-hexrow"><input type="text" id="cpHex" maxlength="7" spellcheck="false" value="${esc(currentBg().toUpperCase())}"><span class="hint" style="margin:0;white-space:nowrap">可输入 #RRGGBB</span></div>
    </div>
    <div class="cp-presets">${BG_PRESETS.map(([c, n]) => `<button class="cp-preset" data-preset="${c}" title="${esc(n)}"><span style="background:${c}"></span>${esc(n)}</button>`).join('')}</div>
    <div class="form-row" style="margin-top:16px"><label>方案名称</label><input type="text" id="themeName" placeholder="给当前背景起个名字"><button class="btn small" id="saveTheme">保存当前方案</button></div>
    <div class="theme-list" id="themeList">${themeChips()}</div>
  </div>
  <div class="detail-sep"></div>
  <label class="opt-row"><input type="checkbox" id="setOnline" ${s.onlineMetadata ? 'checked' : ''}>默认启用在线元数据（添加书库时仍可单独选择）</label>
  <div class="form-row"><label>站点地址</label><input type="text" id="setBase" value="${esc(s.metadataBaseUrl || 'https://18comic.vip')}"></div>
  <div class="hint" style="margin:-4px 0 10px 120px">可填多个地址（逗号或换行分隔），抓取会依次尝试，成功的地址本次运行内优先。若返回 <b>HTTP 403</b>，说明该地址已失效或触发反爬：换成你浏览器里能打开的地址即可；也可在比对弹窗里用「粘贴页面 HTML」离线提取。</div>
  <div class="form-row"><label>搜索路径模板</label><input type="text" id="setPath" value="${esc(s.metadataSearchPath || '/search/photos?search_query={code}')}"></div>
  <div class="hint" style="margin:-4px 0 10px 120px"><code>{code}</code> 会被替换成禁漫号；直接按编号打不开详情页时，会用这个路径做站内搜索兜底。</div>
  <div class="form-row"><label>&nbsp;</label><button class="btn primary small" id="saveSettings">保存设置</button></div>
  <div class="detail-sep"></div>
  <div class="section"><h2>批量抓取元数据</h2>
    <div class="hint" style="margin:0 0 8px">按禁漫号从禁漫天堂抓取标签、作者、登场人物、简介等；<b>已抓取过的作品自动跳过</b>，没有禁漫号的也会跳过。</div>
    <div class="hint" style="margin:0 0 10px">待抓取：<b id="batchPending">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn primary small" id="batchFetchBtn">开始批量抓取</button><button class="btn small danger" id="batchCancelBtn" hidden>取消抓取</button><button class="btn small" id="failedListBtn">打开失败名单</button><button class="btn small" id="failedOpenBtn">打开名单位置</button></div>
    <div class="hint" id="batchStatus" style="margin:0"></div>
  </div>
  <div class="detail-sep"></div>
  <div class="section"><h2>重复作品</h2>
    <div class="hint" style="margin:0 0 10px">名称或禁漫号相同的作品会被视为重复。确认后把重复的那份移入左栏「重复检视库」，可在那里把正主与重复件<b>并排比对</b>，误判可一键移回原书库；正主数据不受影响。检视库就是普通书库，可像其他书库一样点开浏览。</div>
    <div class="hint" style="margin:0 0 10px">待处理：<b id="dupPendingCount">—</b> 个 · 检视库中：<b id="dupMovedCount">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn small" id="dupScanBtn">检测并处理重复</button><button class="btn small" id="dupOpenBtn">打开检视库文件夹</button></div>
  </div>
  <div class="detail-sep"></div>
  <div class="section"><h2>失联作品</h2>
    <div class="hint" style="margin:0 0 10px">书库里记录的作品，若本地文件夹已被删除或移走，点「刷新」后会自动标为失联并从列表隐藏；评分、书评、收藏与阅读进度都保留。文件夹放回来后再次刷新即可自动恢复。</div>
    <div class="hint" style="margin:0 0 10px">当前失联：<b id="lostCount">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn small danger" id="purgeLostBtn">清理全部失联记录</button></div>
  </div>
  <div class="detail-sep"></div><div class="section"><h2>已添加的书库</h2>
  <div class="hint" style="margin:0 0 10px">左侧书库列表可<b>长按 0.1 秒后拖动</b>调整顺序：拖到目标书库的上半部会插到它前面、下半部插到它后面；顺序自动保存，重启后不变。</div>
  ${state.boot.folders.length ? state.boot.folders.map(f => `<div class="preview-row"><div class="pinfo"><div class="ptitle">${esc(f.path)}${f.exists ? '' : ' <span class="missing-tag">书库缺失</span>'}</div>
    <div class="pmeta">添加于 ${esc(f.addedAt.slice(0, 10))} · ${f.count} 部${f.exists ? '' : ' · 点顶栏「刷新」可移除'}</div></div><button class="btn small" data-rmfolder="${esc(f.path)}">移除</button></div>`).join('')
    : '<div class="hint">尚未添加书库</div>'}</div>
  <div class="detail-sep"></div><div class="hint">IceDay v0.32 · 数据保存在 data/library.json · 图片始终从本地磁盘读取</div>`;
}
function openSortMenu() {
  closeMenus();
  const opts = [['added', '最近添加'], ['title', '按名称'], ['rating', '按评分'], ['pages', '按页数'], ['views', '按阅读'], ['random', '随机']];
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = opts.map(([v, l]) => `<button data-sort="${v}" class="${state.sort === v ? 'active' : ''}">${l}</button>`).join('');
  $('.topbar').appendChild(m);
}

/* ---------------- reader ---------------- */
let reader = null;
const HABIT_DIRS = [['ltr', '从左到右'], ['rtl', '从右到左'], ['down', '向下阅读']];
const HABIT_PAGES = [['1', 1, '单页'], ['2', 2, '双页']];
function habitList() { return state.boot?.readerHabits || []; }
function habitById(id) { return habitList().find(h => h.id === id) || habitList()[0] || { id: '1-ltr', pages: 1, direction: 'ltr', name: '单页 · 从左到右' }; }
/** 作品单独设置优先，否则跟随设置页的默认习惯。 */
function currentHabitId() { return reader?.comic.habitId || state.boot?.settings?.defaultHabitId || '1-ltr'; }
function habit() { return habitById(currentHabitId()); }
function habitStep() { return habit().pages || 1; }
function groupStart(i) {
  const step = habitStep(), last = Math.floor((reader.comic.pageUrls.length - 1) / step) * step;
  return Math.max(0, Math.min(Math.floor(i / step) * step, last));
}
const AUTO_STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]; // 常用档位：最低 1s、最高 10s
const AUTO_MIN = 1, AUTO_MAX = 60; // 自定义输入允许超出常用档位
const autoRead = { on: false, left: 0, timer: null };
function autoInterval() {
  const n = Number(state.boot?.settings?.autoReadInterval) || 5;
  return Math.max(AUTO_MIN, Math.min(AUTO_MAX, Math.round(n)));
}
function updateAutoBtn() {
  const b = $('#rAuto'); if (!b) return;
  b.textContent = autoRead.on ? `自动阅读 ${autoRead.left}s` : '自动阅读';
  b.classList.toggle('active', autoRead.on);
}
/** 只停止计时并同步开关文案，不重建菜单（用于菜单内部操作）。 */
function haltAutoRead(msg) {
  clearInterval(autoRead.timer); autoRead.timer = null; autoRead.on = false; autoRead.left = 0;
  updateAutoBtn();
  const t = $('#rAutoToggle'); if (t) { t.textContent = '开启自动阅读'; t.classList.remove('active'); }
  if (msg) toast(msg);
}
function stopAutoRead(msg) {
  const wasOn = autoRead.on;
  haltAutoRead();
  if (wasOn && document.querySelector('.auto-menu') && $('#rAuto')) openReaderAutoMenu($('#rAuto'), true);
  if (msg) toast(msg);
}
function startAutoRead() {
  clearInterval(autoRead.timer);
  autoRead.on = true; autoRead.left = autoInterval();
  updateAutoBtn();
  autoRead.timer = setInterval(() => {
    if (!reader) return stopAutoRead();
    const step = habitStep(), last = Math.floor((reader.comic.pageUrls.length - 1) / step) * step;
    if (reader.index >= last) return stopAutoRead('已读到最后一页，自动阅读已停止');
    autoRead.left--;
    if (autoRead.left <= 0) { autoRead.left = autoInterval(); show(reader.index + step, true); }
    updateAutoBtn();
  }, 1000);
}
/** 非自动触发的翻页视作用户操作，直接退出自动阅读。 */
function interruptAutoRead() { if (autoRead.on) haltAutoRead('已进行其他操作，自动阅读已停止'); }
async function setAutoInterval(n, btn) {
  const raw = Number(n);
  if (String(n).trim() === '' || !Number.isFinite(raw) || raw < AUTO_MIN || raw > AUTO_MAX) {
    return toast(`请输入 ${AUTO_MIN}–${AUTO_MAX} 之间的整数秒`);
  }
  n = Math.max(AUTO_MIN, Math.min(AUTO_MAX, Math.round(raw)));
  state.boot.settings.autoReadInterval = n;
  api('/api/settings', { method: 'POST', body: { autoReadInterval: n } }).catch(() => {});
  if (autoRead.on) { autoRead.left = n; updateAutoBtn(); }
  openReaderAutoMenu(btn, true); toast(`翻页间隔已设为 ${n} 秒`);
}
function placeReaderMenu(m, btn) {
  const r = btn.getBoundingClientRect();
  m.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
  m.style.top = (r.bottom + 6) + 'px';
  $('#reader').appendChild(m);
}
/** 阅读器工具栏菜单：再次点击同一个按钮直接收起；force 用于设置变更后刷新菜单。 */
function openReaderMenuToggled(kind, btn, build, force = false) {
  const old = $(`#reader .reader-menu[data-menufor="${kind}"]`);
  if (old && !force) { old.remove(); return false; }
  closeMenus();
  const m = build();
  if (!m) return false;
  m.dataset.menufor = kind;
  placeReaderMenu(m, btn);
  return true;
}
function openReaderAutoMenu(btn, force = false) {
  return openReaderMenuToggled('auto', btn, () => {
  const cur = autoInterval();
  const m = document.createElement('div');
  m.className = 'reader-menu auto-menu';
  m.innerHTML = `<button id="rAutoToggle" class="${autoRead.on ? 'active' : ''}">${autoRead.on ? '停止自动阅读' : '开启自动阅读'}</button>
    <div class="menu-label">翻页间隔（秒）</div>
    <div class="iv-grid">${AUTO_STEPS.map(n => `<button data-autointerval="${n}" class="${cur === n ? 'active' : ''}">${n}s</button>`).join('')}</div>
    <div class="menu-label">自定义间隔（可输入 ${AUTO_MIN}–${AUTO_MAX} 秒）</div>
    <div class="iv-custom"><input id="rAutoCustom" type="number" min="${AUTO_MIN}" max="${AUTO_MAX}" step="1" value="${cur}" placeholder="秒数" title="自定义秒数"><button id="rAutoApply">应用</button></div>
    <div class="menu-hint">任意操作都会退出自动阅读${currentHotkey() ? ' · 快捷键 ' + esc(hotkeyLabel(currentHotkey())) : ''}<br>到最后一页会自动停止</div>`;
  return m;
  }, force);
}
function habitDirHint(dir) {
  return dir === 'rtl' ? '← 下一页 · → 上一页 · 滚轮翻页'
    : dir === 'down' ? '↓ 平滑下滚 · ↑ 平滑上滚（滚轮 / 长按）'
      : '→ 下一页 · ← 上一页 · 滚轮翻页';
}
/* ----- 向下阅读：连续纵向滚动 + 平滑过渡 ----- */
const WHEEL_MERGE = 90;      // 同一手势内连续 wheel 的合并窗口（远短于原先 350ms 硬冷却）
const WHEEL_UNIT = 100;      // 累积多少像素的 delta 算再滚一屏
const KEY_HOLD_DELAY = 220;  // 按住方向键多久后进入缓慢连续滚动（等首次过渡动画走完）
const KEY_HOLD_SPEED = 14;   // 连续滚动每帧像素（约 1.2~1.5 秒过一屏）
const scr = { raf: 0, driving: false, group: 0, tops: [], from: 0, to: 0, t0: 0, dur: 0 };
const wheelState = { last: 0, accum: 0, steps: 0 };
const flipWheelState = { last: 0, accum: 0, pages: 0 }; // 左右翻页习惯下的滚轮状态
const hold = { dir: 0, raf: 0, start: 0, last: 0 };
let progressAt = 0, lastProgressPage = -1, topRefreshRaf = 0;

function scrollEl() { return $('#rScroll'); }
function groupCount() { return reader ? Math.ceil(reader.comic.pageUrls.length / habitStep()) : 0; }
function clampGroup(g) { return Math.max(0, Math.min(groupCount() - 1, Math.round(g))); }
function maxScroll() { const s = scrollEl(); return s ? Math.max(0, s.scrollHeight - s.clientHeight) : 0; }
function setScreenHeight() { const p = $('#rPages'), s = scrollEl(); if (p && s) p.style.setProperty('--screen-h', s.clientHeight + 'px'); }
function refreshTops() {
  const s = scrollEl(), p = $('#rPages'); if (!s || !p) return;
  const base = s.getBoundingClientRect().top - s.scrollTop;
  scr.tops = [...p.children].map(el => el.getBoundingClientRect().top - base);
}
function scheduleTopRefresh() {
  if (topRefreshRaf) return;
  topRefreshRaf = requestAnimationFrame(() => {
    topRefreshRaf = 0;
    if (habit().direction !== 'down' || !scrollEl()) return;
    refreshTops();
    if (scr.raf) scr.to = Math.min(scr.tops[scr.group] ?? 0, maxScroll());
  });
}
function cancelScrollAnim() {
  if (scr.raf) { cancelAnimationFrame(scr.raf); scr.raf = 0; }
  scr.driving = false;
}
function visibleGroup() {
  const s = scrollEl(); if (!s) return 0;
  const mid = s.scrollTop + s.clientHeight * .5;
  let g = 0;
  for (let k = 0; k < scr.tops.length; k++) { if (scr.tops[k] <= mid + 1) g = k; else break; }
  return clampGroup(g);
}
function maybeProgress(page, force = false) {
  const now = performance.now();
  if (!force && lastProgressPage !== -1 && now - progressAt < 400) return;
  progressAt = now;
  if (lastProgressPage === page) return;
  lastProgressPage = page;
  api('/api/comics/' + reader.comic.id + '/progress', { method: 'POST', body: { page } }).catch(() => {});
}
function flushProgress() { if (reader) maybeProgress(reader.index, true); }
/** 信息栏、页码输入、进度与书签按钮跟随当前显示的一组。 */
function updatePageInfo(index) {
  const urls = reader.comic.pageUrls, b = Math.min(index + habitStep() - 1, urls.length - 1);
  $('#rCount').textContent = b > index ? `${index + 1}-${b + 1} / ${urls.length}` : `${index + 1} / ${urls.length}`;
  $('#rTotal').textContent = `/ ${urls.length}`;
  $('#rPage').value = index + 1;
  maybeProgress(index);
  updateBookmarkBtn();
}
function syncVisibleGroup() {
  if (!reader || habit().direction !== 'down') return;
  const g = visibleGroup();
  if (reader.index !== g * habitStep()) { reader.index = g * habitStep(); updatePageInfo(reader.index); }
  else if (lastProgressPage === -1) updatePageInfo(reader.index);
}
function animateTo(to, dur) {
  cancelScrollAnim();
  const s = scrollEl(); if (!s) return;
  to = Math.max(0, Math.min(to, maxScroll()));
  const from = s.scrollTop;
  if (dur === 0 || Math.abs(to - from) < 1) { s.scrollTop = to; syncVisibleGroup(); flushProgress(); return; }
  scr.from = from; scr.to = to; scr.t0 = performance.now(); scr.dur = dur; scr.driving = true;
  const tick = now => {
    const s2 = scrollEl();
    if (!s2) { scr.raf = 0; scr.driving = false; return; }
    const p = Math.min(1, (now - scr.t0) / scr.dur);
    const e = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    scr.driving = true;
    s2.scrollTop = scr.from + (scr.to - scr.from) * e;
    syncVisibleGroup();
    if (p < 1) scr.raf = requestAnimationFrame(tick);
    else { scr.raf = 0; scr.driving = false; syncVisibleGroup(); flushProgress(); }
  };
  scr.raf = requestAnimationFrame(tick);
}
function scrollToGroup(g, dur) {
  if (habit().direction !== 'down') return;
  g = clampGroup(g);
  const s = scrollEl(); if (!s) return;
  if (scr.tops.length !== groupCount()) refreshTops();
  scr.group = g;
  const to = Math.min(scr.tops[g] ?? 0, maxScroll());
  const d = dur === 0 ? 0 : (dur ?? Math.min(700, Math.max(260, 260 + Math.abs(to - s.scrollTop) / Math.max(1, s.clientHeight) * 150)));
  animateTo(to, d);
}
function scrollByGroups(d) { return scrollToGroup(scr.group + d); }
/** 滚轮：首下立即响应，同手势内的小 delta 合并，独立两次滚轮叠加成两屏。 */
function onReaderWheel(e) {
  const now = performance.now();
  const fresh = now - wheelState.last > WHEEL_MERGE;
  if (fresh) { wheelState.accum = 0; wheelState.steps = 0; scrollByGroups(e.deltaY > 0 ? 1 : -1); }
  wheelState.last = now;
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? ($('#rScroll')?.clientHeight || 800) : 1;
  wheelState.accum += Math.abs(e.deltaY) * unit;
  const want = Math.min(3, Math.max(1, Math.round(wheelState.accum / WHEEL_UNIT)));
  if (want > wheelState.steps) {
    if (fresh) wheelState.steps = 1;
    for (let k = wheelState.steps; k < want; k++) scrollByGroups(e.deltaY > 0 ? 1 : -1);
    wheelState.steps = want;
  } else if (fresh) wheelState.steps = 1;
}
/** 左右翻页习惯的滚轮：下滚=下一页，上滚=上一页；同一手势惯性最多翻两页。 */
const FLIP_WHEEL_MERGE = 90;
const FLIP_WHEEL_UNIT = 100;
function onFlipWheel(e) {
  const now = performance.now(), dir = e.deltaY > 0 ? 1 : -1;
  const fresh = now - flipWheelState.last > FLIP_WHEEL_MERGE;
  if (fresh) { flipWheelState.accum = 0; flipWheelState.pages = 1; flip(dir); }
  flipWheelState.last = now;
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (window.innerHeight || 800) : 1;
  flipWheelState.accum += Math.abs(e.deltaY) * unit;
  const want = Math.min(2, Math.max(1, Math.floor(flipWheelState.accum / FLIP_WHEEL_UNIT)));
  if (want > flipWheelState.pages) {
    for (let k = flipWheelState.pages; k < want; k++) flip(dir);
    flipWheelState.pages = want;
  }
}
/** 短按平滑过渡一屏，按住则进入缓慢连续滚动。 */
function startKeyHold(dir) {
  if (hold.dir === dir && hold.raf) return;
  stopKeyHold();
  hold.dir = dir; hold.start = performance.now(); hold.last = hold.start;
  scrollByGroups(dir);
  const loop = now => {
    if (!hold.dir || !reader || habit().direction !== 'down') { hold.raf = 0; return; }
    const dt = Math.min(48, now - hold.last); hold.last = now;
    if (now - hold.start > KEY_HOLD_DELAY && !scr.raf) {
      const s = scrollEl(); if (!s) { hold.raf = 0; return; }
      s.scrollTop = Math.max(0, Math.min(maxScroll(), s.scrollTop + dir * KEY_HOLD_SPEED * dt / 16.7));
      syncVisibleGroup(); scr.group = visibleGroup();
    }
    hold.raf = requestAnimationFrame(loop);
  };
  hold.raf = requestAnimationFrame(loop);
}
function stopKeyHold() {
  hold.dir = 0;
  if (hold.raf) { cancelAnimationFrame(hold.raf); hold.raf = 0; }
  if (reader && habit().direction === 'down' && scrollEl()) { if (!scr.raf) scr.group = visibleGroup(); flushProgress(); }
}
/** 按当前习惯重建图片区与点击区；习惯切换时无需重开阅读器。 */
function buildReaderStage() {
  const h = habit(), vert = h.direction === 'down';
  const hits = vert
    ? `<div class="reader-hit top" data-flip="-1"></div><div class="reader-hit bottom" data-flip="1"></div>`
    : `<div class="reader-hit left" data-flip="${h.direction === 'rtl' ? 1 : -1}"></div><div class="reader-hit right" data-flip="${h.direction === 'rtl' ? -1 : 1}"></div>`;
  const st = $('#rStage');
  if (!st) return;
  cancelScrollAnim(); stopKeyHold();
  flipWheelState.last = 0; flipWheelState.accum = 0; flipWheelState.pages = 0;
  st.classList.toggle('down', vert);
  if (vert) {
    const urls = reader.comic.pageUrls, step = h.pages, groups = [];
    for (let g = 0; g * step < urls.length; g++) {
      const pages = [];
      for (let k = g * step; k < Math.min(urls.length, (g + 1) * step); k++) pages.push(k);
      groups.push(`<div class="rgroup ${step === 2 ? 'two' : ''}" data-group="${g}">` +
        pages.map(k => `<div class="rpage"><img src="${esc(urls[k])}" alt="" data-page="${k}" loading="${Math.abs(g - scr.group) <= 1 ? 'eager' : 'lazy'}" decoding="async"></div>`).join('') + '</div>');
    }
    st.innerHTML = `<div class="reader-scroll" id="rScroll"><div class="reader-pages col scroll ${step === 2 ? 'two' : 'one'}" id="rPages">${groups.join('')}</div></div>${hits}`;
    const sc = scrollEl();
    sc.onscroll = () => { if (!scr.driving && !hold.raf) cancelScrollAnim(); syncVisibleGroup(); };
    st.querySelectorAll('#rPages img').forEach(im => im.addEventListener('load', scheduleTopRefresh, { once: true }));
    setScreenHeight(); refreshTops();
  } else {
    st.innerHTML = `<div class="reader-pages row ${h.pages === 2 ? 'two' : 'one'}" id="rPages"></div>${hits}`;
    scr.tops = [];
  }
  const hint = $('#rFootHint'); if (hint) hint.textContent = habitDirHint(h.direction) + ' · Esc 退出';
}
async function openReader(id, page = 0) {
  stopAutoRead(); closeMenus();
  const c = await api('/api/comics/' + encodeURIComponent(id));
  if (c.lost || !c.pageUrls?.length) return toast('关联漫画已失联，无法阅读');
  reader = { comic: c, index: 0 };
  scr.group = 0; scr.tops = []; lastProgressPage = -1; progressAt = 0;
  wheelState.last = 0; wheelState.accum = 0; wheelState.steps = 0;
  const r = $('#reader'); r.hidden = false;
  r.innerHTML = `<div class="reader-bar"><button id="rBack">‹ 返回</button><span class="rtitle">${esc(c.title)}</span>
    <span class="rspacer"></span><span id="rCount"></span><button id="rBookmark" title="为当前页添加书签">书签</button><button id="rHabit">习惯</button><button id="rAuto" title="${esc(currentHotkey() ? '自动阅读快捷键：' + hotkeyLabel(currentHotkey()) : '可在设置里配置自动阅读快捷键')}">自动阅读</button><button id="rBg">背景</button><button id="rFit">适应宽度</button></div>
    <div class="reader-stage" id="rStage"></div>
    <div class="reader-foot"><span id="rFootHint"></span><input id="rPage" type="number" min="1"><span id="rTotal"></span></div>`;
  $('#rBack').onclick = closeReader;
  $('#rStage').onclick = e => {
    const hit = e.target.closest('.reader-hit'); if (hit) flip(Number(hit.dataset.flip));
  };
  $('#rStage').onwheel = e => {
    e.preventDefault();
    if (habit().direction === 'down') onReaderWheel(e);
    else onFlipWheel(e); // 左右翻页习惯也支持鼠标滚轮
  };
  $('#rPage').onchange = e => show(Number(e.target.value) - 1);
  $('#rFit').onclick = () => {
    const s = $('#rStage'); s.classList.toggle('fit');
    const sc = scrollEl();
    if (sc) { cancelScrollAnim(); stopKeyHold(); setScreenHeight(); refreshTops(); scrollToGroup(scr.group, 0); }
    else s.scrollTop = 0;
    $('#rFit').textContent = s.classList.contains('fit') ? '适应屏幕' : '适应宽度';
  };
  buildReaderStage();
  show(page, false, true);
  applyReaderBg();
}
function openReaderHabitMenu(btn, force = false) {
  return openReaderMenuToggled('habit', btn, () => {
  const h = habit(), custom = !!reader?.comic.habitId;
  const m = document.createElement('div');
  m.className = 'reader-menu habit-menu';
  m.innerHTML = `<div class="menu-label">每屏页数</div>
    <div class="habit-grid">${HABIT_PAGES.map(([id, , name]) => `<button data-habitpages="${id}" class="${String(h.pages) === id ? 'active' : ''}">${name}</button>`).join('')}</div>
    <div class="menu-label">阅读方向</div>
    <div class="habit-grid three">${HABIT_DIRS.map(([id, name]) => `<button data-habitdir="${id}" class="${h.direction === id ? 'active' : ''}">${name}</button>`).join('')}</div>
    <div class="menu-hint">当前：${esc(h.name)}（${custom ? '本部单独设置' : '跟随默认'}）</div>
    <button id="rHabitReset" ${custom ? '' : 'disabled style="color:#777"'}>恢复默认习惯</button>`;
  return m;
  }, force);
}
async function applyComicHabit(id) {
  if (!reader) return;
  const comicId = reader.comic.id;
  try {
    const r = await api('/api/comics/' + comicId + '/habit', { method: 'POST', body: { habitId: id } });
    // 请求期间可能已退出阅读器或打开别的作品，丢弃过期结果
    if (!reader || reader.comic.id !== comicId) return;
    reader.comic.habitId = r.habitId || '';
    buildReaderStage();
    show(reader.index, false, true);
    openReaderHabitMenu($('#rHabit'), true);
    toast(id ? `本部已设为「${habit().name}」` : '已恢复默认习惯');
  } catch (e) { toast(e.message); }
}
/** 阅读页改习惯时只动一个维度，另一维度沿用当前值。 */
function habitIdFrom(pages, dir) { return pages + '-' + dir; }
async function setDefaultHabit(pages, dir) {
  const cur = habitById(state.boot.settings.defaultHabitId);
  const id = habitIdFrom(pages || String(cur.pages), dir || cur.direction);
  if (id === state.boot.settings.defaultHabitId) return;
  try {
    const r = await api('/api/settings', { method: 'POST', body: { defaultHabitId: id } });
    state.boot.settings.defaultHabitId = r.settings.defaultHabitId;
    const h = habitById(id);
    $('#habitCurrent').textContent = h.name;
    document.querySelectorAll('[data-defaulthabitpages]').forEach(b => b.classList.toggle('active', b.dataset.defaulthabitpages === String(h.pages)));
    document.querySelectorAll('[data-defaulthabitdir]').forEach(b => b.classList.toggle('active', b.dataset.defaulthabitdir === h.direction));
    toast('默认阅读习惯已设为「' + h.name + '」');
  } catch (e) { toast(e.message); }
}
function openReaderBgMenu(btn, force = false) {
  return openReaderMenuToggled('bg', btn, () => {
  const s = state.boot.settings, themes = state.boot.readerThemes || [];
  const m = document.createElement('div');
  m.className = 'reader-menu';
  const cur = currentBg().toLowerCase();
  m.innerHTML = BG_PRESETS.map(([c, n]) =>
    `<button data-readerpreset="${c}" class="${cur === c ? 'active' : ''}"><span class="sw" style="background:${c}"></span>${esc(n)}</button>`).join('') +
    (themes.length ? '<div class="menu-label">我的方案</div>' : '') +
    themes.map(t => `<button data-readertheme="${esc(t.id)}" class="${s.readerThemeId === t.id ? 'active' : ''}"><span class="sw" style="background:${esc(t.color)}"></span>${esc(t.name)}</button>`).join('');
  return m;
  }, force);
}
/* ---------------- 书签 ---------------- */
/** 当前屏幕显示的页码范围（双页习惯下为一组）。 */
function readerPageRange() {
  const step = habitStep(), last = reader.comic.pageUrls.length - 1;
  return [reader.index, Math.min(reader.index + step - 1, last)];
}
function bookmarksForReader() {
  if (!reader) return [];
  const [a, b] = readerPageRange();
  return (state.boot?.bookmarks || []).filter(x => x.comicId === reader.comic.id && x.page >= a && x.page <= b);
}
function updateBookmarkBtn() {
  const b = $('#rBookmark'); if (!b || !reader) return;
  const list = bookmarksForReader();
  b.classList.toggle('active', !!list.length);
  b.textContent = list.length ? '书签 ✓' : '书签';
  b.title = list.length ? '书签原因：' + (list[0].reason || '未填写') : '为当前页添加书签';
}
/** 书签变更后同步导航计数、阅读器按钮与书签页。 */
function refreshBookmarks(items) {
  if (items) state.boot.bookmarks = items;
  state.boot.stats.bookmarks = (state.boot.bookmarks || []).length;
  renderNav(); updateBookmarkBtn();
  if (state.view === 'bookmarks') render();
}
function openBookmarkModal() {
  if (!reader) return;
  const [a, b] = readerPageRange();
  const pages = []; for (let i = a; i <= b; i++) pages.push(i);
  const existing = bookmarksForReader();
  const find = p => existing.find(x => x.page === p);
  let sel = existing.length ? existing[0].page : a;
  modal('书签', `<div class="hint" style="margin:0 0 10px">作品：${esc(reader.comic.title)}</div>
    <div class="bm-pages">${pages.map(p => `<button class="bm-page" data-bmpage="${p}">第 ${p + 1} 页${find(p) ? ' · 已有书签' : ''}</button>`).join('')}</div>
    <div class="bm-form"><label>做书签的原因</label><textarea id="bmReason" placeholder="例如：这一页的分镜很棒…"></textarea></div>`,
    `<button class="btn danger small" id="bmRemove">移除书签</button><span class="spacer"></span>
     <button class="btn small" data-close>取消</button><button class="btn primary small" id="bmSave">添加书签</button>`, true);
  const sync = () => {
    document.querySelectorAll('.bm-page').forEach(el => el.classList.toggle('active', Number(el.dataset.bmpage) === sel));
    const b = find(sel);
    $('#bmReason').value = b?.reason || '';
    $('#bmRemove').disabled = !b;
    $('#bmSave').textContent = b ? '保存修改' : '添加书签';
  };
  document.querySelectorAll('.bm-page').forEach(el => el.onclick = () => { sel = Number(el.dataset.bmpage); sync(); });
  $('#bmSave').onclick = async () => {
    try {
      const r = await api('/api/bookmarks', { method: 'POST', body: { comicId: reader.comic.id, page: sel, reason: $('#bmReason').value.trim() } });
      closeModal(); refreshBookmarks(r.items);
      toast(find(sel) ? '书签原因已更新' : `已在第 ${sel + 1} 页添加书签`);
    } catch (e) { toast(e.message); }
  };
  $('#bmRemove').onclick = async () => {
    const b = find(sel); if (!b) return;
    try {
      const r = await api('/api/bookmarks?id=' + encodeURIComponent(b.id), { method: 'DELETE' });
      closeModal(); refreshBookmarks(r.items); toast('书签已移除');
    } catch (e) { toast(e.message); }
  };
  sync();
}
function show(i, fromAuto = false, instant = false) {
  if (!reader) return;
  if (habit().direction === 'down') {
    scrollToGroup(groupStart(i) / habitStep(), instant ? 0 : undefined);
    if (!fromAuto) interruptAutoRead();
    return;
  }
  const urls = reader.comic.pageUrls, h = habit(), step = h.pages;
  reader.index = groupStart(i);
  const pages = step === 1 ? [reader.index] : [reader.index, reader.index + 1].filter(k => k < urls.length);
  // 从右到左时第一页在右边，因此双页的 DOM 顺序反转
  const order = h.direction === 'rtl' && step === 2 ? [...pages].reverse() : pages;
  $('#rPages').innerHTML = order.map(k => `<img src="${esc(urls[k])}" alt="" data-page="${k}">`).join('');
  $('#rStage').scrollTop = 0;
  updatePageInfo(reader.index); flushProgress();
  for (let k = reader.index + step; k < Math.min(urls.length, reader.index + step * 2); k++) { const x = new Image(); x.src = urls[k]; }
  for (let k = Math.max(0, reader.index - step); k < reader.index; k++) { const x = new Image(); x.src = urls[k]; }
  if (!fromAuto) interruptAutoRead();
}
function flip(d) {
  if (!reader) return;
  if (habit().direction === 'down') { interruptAutoRead(); return scrollByGroups(d); }
  show(reader.index + d * habitStep());
}
function closeReader() {
  if (!reader) return;
  flushProgress();
  api('/api/flush', { method: 'POST', body: {} }).catch(() => {}); // 关闭时立即落盘节流中的进度
  stopAutoRead(); cancelScrollAnim(); stopKeyHold(); closeMenus();
  reader = null; $('#reader').hidden = true; $('#reader').innerHTML = '';
  // 从比对预览进来的，退出阅读器后自动回到原来的比对弹窗并恢复预览，方便继续判断这两份。
  if (dupReturnId) {
    const back = dupReturnId; dupReturnId = null;
    const pv = dupReturnPreview; dupReturnPreview = null;
    showDupCompare(back).then(() => {
      if (!pv || !pv.shown) return;
      const btn = [...document.querySelectorAll('#overlay [data-pv]')].find(b => b.dataset.pv === pv.targetId);
      if (btn) dupPreview(pv.targetId, btn, back, pv.shown);
    }).catch(() => {});
  }
}

/* ---------------- events ---------------- */
/** 自动阅读期间任何用户输入都会退出该模式；快捷键由专门的处理器接管。 */
function onAnyUserAction(e) {
  if (!autoRead.on || !reader) return;
  if (e.type === 'keydown' && isHotkeyEvent(e, currentHotkey())) return;
  const msg = '已进行其他操作，自动阅读已停止';
  // 开关按钮自行负责启停，否则捕获阶段先停掉后 click 会把它重新开启
  if (e.target instanceof Element && e.target.closest('#rAutoToggle')) return;
  // 菜单内部用 halt，避免捕获阶段重建菜单导致随后的 click 丢失
  if (e.target instanceof Element && e.target.closest('#rAuto,.auto-menu')) haltAutoRead(msg);
  else stopAutoRead(msg);
}
['mousedown', 'touchstart', 'wheel', 'contextmenu', 'keydown'].forEach(t => document.addEventListener(t, onAnyUserAction, true));
document.addEventListener('click', async e => {
  const t = e.target;
  if (suppressClick) { suppressClick = false; return; }
  if (t.closest('.reader-menu') && !t.closest('button')) return;
  const btn = t.closest('button,[data-read],[data-sel],[data-tag],[data-dir],[data-sort],[data-star],[data-del],[data-detail],[data-searchtag],[data-deltag],[data-chapter],[data-delreview],[data-addfield],[data-rmfolder],[data-back],[data-delcomic],[data-restore],[data-purge],[data-folder],[data-collection],[data-expand],[data-addcollection],[data-delcollection],[data-applytheme],[data-deltheme],[data-preset],[data-readerpreset],[data-readertheme],[data-bmread],[data-bmedit],[data-bmdel],[data-gotopage],[data-dupcompare],[data-duprestore],[data-failedrestore]');
  if (!btn) { closeMenus(); return; }
  const d = btn.dataset;
  if ('close' in d || btn.classList.contains('modal-close')) return closeModal();
  if (btn.dataset.view) return go(btn.dataset.view);
  if (d.expand) { state.expanded[d.expand] = !state.expanded[d.expand]; return renderNav(); }
  if ('addcollection' in d) return promptModal('新建收藏夹', '收藏夹名称', '', async v => {
    try {
      const r = await api('/api/collections', { method: 'POST', body: { name: v } });
      state.boot.collections = r.collections; state.expanded.favorites = true;
      renderNav(); await render(); toast('已创建收藏夹「' + v + '」');
    } catch (e) { toast(e.message); }
  });
  if (d.delcollection) {
    const c = state.boot.collections.find(x => x.id === d.delcollection);
    return askConfirm('删除收藏夹', `<div style="font-size:13px;color:#666;line-height:1.9">删除收藏夹「${esc(c?.name || '')}」后，其中的 ${c?.count || 0} 部作品会移回默认收藏夹，作品与评分书评都会保留。</div>`, '删除收藏夹').then(async yes => {
      if (!yes) return;
      try { const r = await api('/api/collections?id=' + encodeURIComponent(d.delcollection), { method: 'DELETE' }); state.boot.collections = r.collections; await bootstrap(); if (state.view === 'collection' && state.collectionId === d.delcollection) return go('favorites'); await render(); toast('收藏夹已删除'); }
      catch (e) { toast(e.message); }
    });
  }
  if (d.folder) { state.expanded.library = true; return go('folder', { folderPath: d.folder }); }
  if (d.collection) { state.expanded.favorites = true; return go('collection', { collectionId: d.collection }); }
  if ('back' in d) return goBack();
  if (d.dupcompare) return showDupCompare(d.dupcompare);
  if (d.duprestore) return restoreDupItem(d.duprestore);
  if (d.failedrestore) return restoreFailedItems([d.failedrestore]);
  if (btn.id === 'failedRestoreAll') return restoreFailedItems((state.failed?.items || []).map(c => c.id));
  if (btn.id === 'failedListBtn') return openFailedList();
  if (btn.id === 'failedOpenBtn') return openFailedLocation();
  if (d.read) return openReader(d.read).catch(x => toast(x.message));
  if (d.bmread) return openBookmark(d.bmread);
  if (d.bmedit) return editBookmarkReason(d.bmedit);
  if (d.bmdel) return deleteBookmark(d.bmdel);
  if (d.preset) return setReaderColor(d.preset);
  if (d.deltheme) {
    const r = await api('/api/reader-themes?id=' + encodeURIComponent(d.deltheme), { method: 'DELETE' });
    state.boot.readerThemes = r.themes; state.boot.settings.readerThemeId = '';
    $('#themeList').innerHTML = themeChips(); return toast('方案已删除');
  }
  if (d.applytheme || d.readertheme) return applyReaderTheme(d.applytheme || d.readertheme);
  if (btn.id === 'saveTheme') {
    const name = $('#themeName').value.trim(); if (!name) return toast('请输入方案名称');
    try {
      const r = await api('/api/reader-themes', { method: 'POST', body: { name, color: currentBg() } });
      state.boot.readerThemes = r.themes;
      await applyReaderTheme(r.theme.id);
      $('#themeName').value = '';
      return toast('方案「' + name + '」已保存');
    } catch (err) { return toast(err.message); }
  }
  if (btn.id === 'rBookmark') return openBookmarkModal();
  if (btn.id === 'rHabit') return openReaderHabitMenu(btn);
  if (d.habitpages) return applyComicHabit(habitIdFrom(d.habitpages, habit().direction));
  if (d.habitdir) return applyComicHabit(habitIdFrom(String(habit().pages), d.habitdir));
  if (btn.id === 'rHabitReset') return applyComicHabit('');
  if (d.defaulthabitpages || d.defaulthabitdir) return setDefaultHabit(d.defaulthabitpages, d.defaulthabitdir);
  if (btn.id === 'rAuto') return openReaderAutoMenu(btn);
  if (btn.id === 'rAutoToggle') {
    if (autoRead.on) stopAutoRead('已关闭自动阅读');
    else { startAutoRead(); toast(`自动阅读已开启，每 ${autoInterval()} 秒翻一页`); }
    return openReaderAutoMenu($('#rAuto'));
  }
  if (d.autointerval) return setAutoInterval(d.autointerval, $('#rAuto'));
  if (btn.id === 'rAutoApply') return setAutoInterval($('#rAutoCustom').value, $('#rAuto'));
  if (btn.id === 'rBg') return openReaderBgMenu(btn);
  if (d.readerpreset) return setReaderColor(d.readerpreset);
  if (d.detail) return go('detail', { comicId: d.detail });
  if (d.delcomic) return deleteComic(d.delcomic);
  if (d.restore) return restoreRecycle([d.restore]);
  if (d.purge) return purgeRecycle([d.purge]);
  if (btn.id === 'restoreAll') return restoreRecycle(state.recycle.items.filter(x => !x.orphan).map(x => x.id));
  if (btn.id === 'emptyRecycle') return purgeRecycle(null);
  if (d.sel) return toggleSelect(d.sel);
  if (btn.id === 'manageBtn') return state.selectMode && state.selectKind === 'delete' ? exitSelectMode() : enterSelectMode('delete');
  if (btn.id === 'moveBtn') return state.selectMode && state.selectKind === 'move' ? exitSelectMode() : enterSelectMode('move');
  if (btn.id === 'exitSelect') return exitSelectMode();
  if (btn.id === 'selAll') {
    document.querySelectorAll('.card.selectable').forEach(el => state.selected.add(el.dataset.sel));
    return updateSelectionUI();
  }
  if (btn.id === 'delSelected') return deleteSelected();
  if (btn.id === 'moveSelected') return moveSelected();
  if (d.chapter !== undefined) return openReader(state.detail.id, Number(d.chapter)).catch(x => toast(x.message));
  if (d.fav) return toggleFavorite(d.fav, e);
  if (d.star) {
    // 只点星星不算发表评分：先留在本地草稿里，发表书评时才真正写入，退出未发表则丢弃。
    state.pendingRating = Number(d.star);
    const box = $('#stars');
    if (box) {
      box.querySelectorAll('.star').forEach(s => s.classList.toggle('on', Number(s.dataset.star) <= state.pendingRating));
      const hint = box.querySelector('.rating-hint');
      if (hint) hint.textContent = state.pendingRating + '.0 分（未发表，发表书评后生效）';
    }
    return;
  }
  if (d.delreview) { await api(`/api/comics/${state.detail.id}/review/${d.delreview}`, { method: 'DELETE' }); return render(); }
  if (d.deltag) {
    const kind = d.delkind || 'tags';
    const label = { tags: '分类标签', authors: '作者', characters: '登场人物' }[kind] || '标签';
    const yes = await askConfirm('删除' + label,
      `<div style="font-size:13px;color:#666;line-height:1.9">确定要从<b>这部作品</b>删除「${esc(d.deltag)}」这个${label}吗？<br>只影响当前作品，不会删除左栏的标签，也不影响其他作品。</div>`, '确认删除');
    if (!yes) return;
    const cur = (state.detail[kind] || []).filter(x => x !== d.deltag);
    await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [kind]: cur } });
    await render(); toast('已删除「' + d.deltag + '」');
    return;
  }
  if (d.searchtag) return go('tag', { tag: d.searchtag });
  if (d.tag && !d.del) return go('tag', { tag: d.tag });
  if (d.del) {
    await api('/api/shelf-tags?tag=' + encodeURIComponent(d.del), { method: 'DELETE' });
    state.boot.shelfTags = (await api('/api/bootstrap')).shelfTags; return render();
  }
  if (d.gotopage) return gotoPage(d.gotopage);
  if (btn.id === 'pageJumpBtn') return jumpToPage($('#pageJump').value);
  if (d.sort) { state.sort = d.sort; if (pagedView()) state.page = 1; closeMenus(); return render(); }
  if (d.rmfolder) {
    if (!confirm('移除该书库及其中的漫画记录？本地文件不会被删除。')) return;
    const r = await api('/api/library/remove', { method: 'POST', body: { path: d.rmfolder } });
    toast(`已移除 ${r.removed} 部记录`); await bootstrap(); return render();
  }
  if (d.addfield) {
    const kind = d.addfield, labels = { tags: '分类标签', authors: '作者', characters: '登场人物', title: '作品名', code: '禁漫号' };
    return promptModal('添加' + labels[kind], labels[kind], '', async v => {
      if (kind === 'title' || kind === 'code') await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [kind]: v } });
      else {
        const cur = state.detail[kind] || [];
        await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [kind]: [...cur, v] } });
      }
      await render(); toast('已保存');
    });
  }
  if (btn.id === 'addTagBtn') return promptModal('添加标签', '标签名', '', async v => {
    await api('/api/shelf-tags', { method: 'POST', body: { tag: v } });
    await bootstrap(); toast('标签已添加');
  });
  if (btn.id === 'delComic') return deleteComic(state.detail.id, state.detail.title);
  if (btn.id === 'addBtn') return openAddMenu();
  if (btn.id === 'avatarBtn') return go('profile');
  if (btn.id === 'refreshBtn') {
    if (btn.disabled) return;
    const label = btn.querySelector('span'), oldText = label?.textContent;
    btn.disabled = true;
    if (label) label.textContent = '刷新中…';
    try {
      state.randomRefresh = true;
      const r = await api('/api/library/refresh', { method: 'POST', body: {} });
      await bootstrap();
      const notes = [];
      if (r.added) notes.push(`新增 ${r.added} 部`);
      if (r.updated) notes.push(`更新 ${r.updated} 部`);
      if (r.restored) notes.push(`恢复 ${r.restored} 部`);
      if (r.lost) notes.push(`失联 ${r.lost} 部（已隐藏，可在设置页清理）`);
      if (r.errors?.length) {
        notes.push(`${r.errors.length} 个书库扫描失败`);
        console.warn('书库刷新错误', r.errors);
      }
      toast(notes.length ? `书库刷新：${notes.join('，')}` : '书库已是最新');
      const missing = (state.boot?.folders || []).filter(f => !f.exists);
      if (missing.length) { await render(); return askRemoveMissingFolders(missing); }
      await render();
      await offerDuplicateCleanup();
    } catch (e) {
      toast('刷新失败：' + e.message);
    } finally {
      btn.disabled = false;
      if (label) label.textContent = oldText || '刷新';
    }
  }
  if (btn.id === 'sortBtn') return openSortMenu();
  if (btn.id === 'reroll') { state.randomPoolIds = (await api('/api/comics?sort=random')).items.filter(c => !c.lost).slice(0, 12).map(c => c.id); return render(); }
  if (btn.id === 'hamburger') { $('.sidebar').classList.toggle('collapsed'); return; }
  if (btn.id === 'toggleTags') { state.showAllTags = !state.showAllTags; return render(); }
  if (btn.id === 'toggleRecommend') { state.showAllRecommend = !state.showAllRecommend; return render(); }
  if (btn.id === 'jumpReview') { $('#reviewText')?.focus(); $('#reviewText')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  if (btn.id === 'submitReview') {
    const text = $('#reviewText').value.trim(); if (!text) return toast('请先写点什么');
    await api(`/api/comics/${state.detail.id}/review`, { method: 'POST', body: { text, score: state.pendingRating || 0 } });
    state.reviewDraft = '';
    state.pendingRating = 0;
    return render();
  }
  if (btn.id === 'sameTag') return go('tag', { tag: state.detail.tags[0] });
  if (btn.id === 'importMeta') return importMeta();
  if (btn.id === 'fetchMeta') return fetchMeta();
  if (btn.id === 'saveName') { await api('/api/user', { method: 'POST', body: { name: $('#setName').value.trim() || '本地用户' } }); await bootstrap(); return toast('已保存'); }
  if (btn.id === 'setHotkey') { hotkeyCapture = true; return renderHotkeySetting(); }
  if (btn.id === 'hotkeyDefault') { hotkeyCapture = false; return saveAutoHotkey(DEFAULT_AUTO_HOTKEY); }
  if (btn.id === 'hotkeyClear') { hotkeyCapture = false; return saveAutoHotkey(''); }
  if (btn.id === 'saveSettings') {
    await api('/api/settings', { method: 'POST', body: { onlineMetadata: $('#setOnline').checked, metadataBaseUrl: $('#setBase').value.trim(), metadataSearchPath: $('#setPath').value.trim(), perRow: Number($('#setPerRow').value) } });
    await bootstrap(); return toast('设置已保存');
  }
  if (btn.id === 'batchFetchBtn') return startBatchFetch();
  if (btn.id === 'batchCancelBtn') return cancelBatchFetch();
  if (btn.id === 'dupScanBtn') {
    toast('正在扫描书库中的重复作品…');
    await offerDuplicateCleanup(); await bootstrap(); renderNav(); return refreshDupStatus();
  }
  if (btn.id === 'dupOpenBtn') {
    try { await api('/api/duplicates/open', { method: 'POST', body: {} }); }
    catch (e) { toast(e.message); }
    return;
  }
  if (btn.id === 'purgeLostBtn') {
    const n = state.boot?.stats?.lost ?? 0;
    if (!n) return toast('当前没有失联作品');
    const ok = await askConfirm('清理失联记录', `将永久移除 <b>${n}</b> 部失联作品的记录（评分、书评、收藏、进度一并删除）。本地文件夹已不存在，此操作不可撤销。`, '确认清理');
    if (!ok) return;
    try {
      const r = await api('/api/comics/purge-lost', { method: 'POST', body: { all: true } });
      await bootstrap(); renderNav(); refreshDupStatus();
      toast(`已清理 ${r.removed} 部失联记录`);
    } catch (e) { toast(e.message); }
    return;
  }
});
function importMeta() {
  modal('导入元数据', `<div class="hint" style="margin:0 0 10px">粘贴对应作品页面的 HTML 源码，仅解析作品名、标签、作者、简介等纯文本要素并合并入本地库。</div>
    <textarea id="metaHtml" style="width:100%;min-height:180px;border:1px solid #ddd;border-radius:3px;padding:9px;font-size:12px" placeholder="在此粘贴页面 HTML…"></textarea>`,
    `<span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn primary" id="metaOk">解析并导入</button>`);
  $('#metaOk').onclick = async () => {
    const html = $('#metaHtml').value.trim(); if (!html) return toast('请先粘贴 HTML');
    try {
      await api('/api/metadata/import', { method: 'POST', body: { id: state.detail.id, html } });
      closeModal(); await render(); toast('元数据已导入');
    } catch (e) { toast(e.message); }
  };
}
async function fetchMeta() {
  const c = state.detail;
  if (!c?.code) return toast('请先填写禁漫号');
  const btn = $('#fetchMeta');
  if (btn) { btn.disabled = true; btn.textContent = '抓取中…'; }
  try {
    const r = await api('/api/comics/' + encodeURIComponent(c.id) + '/fetch-metadata', { method: 'POST', body: {} });
    state.detail = r;
    await render();
    toast('已从禁漫天堂更新元数据');
  } catch (e) {
    toast(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '从禁漫天堂抓取'; }
  }
}

/* ---------------- 设置页：批量抓取元数据 ---------------- */
let batchPollTimer = null;
/** 供退出确认读取的抓取快照：executeJavaScript 在页面世界同步调用，不能用异步接口。 */
let batchRunning = false, batchProgress = '';
function paintBatchStatus(s) {
  const p = $('#batchPending'), el = $('#batchStatus'), btn = $('#batchFetchBtn'), cancelBtn = $('#batchCancelBtn');
  batchRunning = !!s.running;
  batchProgress = s.running ? `${s.done}/${s.total} 部（成功 ${s.updated}，失败 ${s.failed}）` : '';
  if (p) p.textContent = s.pending;
  if (el) {
    el.textContent = s.running
      ? `抓取中：${s.done}/${s.total} 部（成功 ${s.updated}，失败 ${s.failed}）`
      : s.canceled
        ? `已取消：抓到 ${s.done}/${s.total} 部即停止。未完成的作品仍留在待抓取列表，随时可以重新开始。${s.markedFailed ? `已完成的 ${s.markedFailed} 部失败作品归入了「抓取失败库」（文件仍在原书库）。` : ''}`
        : s.aborted
          ? `已中止：${s.aborted}。修好站点地址后再点「开始批量抓取」即可，未完成的作品仍留在待抓取列表。${s.markedFailed ? `本次 ${s.markedFailed} 部失败作品已归入「抓取失败库」（文件仍在原书库）。` : ''}`
          : (s.done
            ? `上次完成：共 ${s.total} 部，成功 ${s.updated}，失败 ${s.failed}${s.markedFailed ? `（${s.markedFailed} 部已归入「抓取失败库」，文件仍在原书库）` : ''}；待抓取 ${s.pending} 部${s.failed && s.errors?.length ? '；失败：' + s.errors.map(x => x.title || x.code).join('、') : ''}`
            : `待抓取 ${s.pending} 部`);
  }
  if (btn) { btn.disabled = !!s.running; btn.textContent = s.running ? '抓取中…' : '开始批量抓取'; }
  if (cancelBtn) cancelBtn.hidden = !s.running;
}
async function cancelBatchFetch() {
  try {
    const r = await api('/api/metadata/batch-cancel', { method: 'POST', body: {} });
    toast(r.message || (r.canceled ? '已请求取消' : '当前没有正在进行的抓取'));
    refreshBatchStatus();
  } catch (e) { toast(e.message); }
}
async function refreshBatchStatus() {
  try { paintBatchStatus(await api('/api/metadata/batch-status')); } catch (_) { /* 设置页状态非关键 */ }
}
function stopBatchPoll() { if (batchPollTimer) { clearInterval(batchPollTimer); batchPollTimer = null; } }
async function pollBatchFetch() {
  if (state.view !== 'settings') return stopBatchPoll();
  const s = await api('/api/metadata/batch-status').catch(() => null);
  if (!s) return;
  paintBatchStatus(s);
  if (!s.running) {
    stopBatchPoll();
    toast(s.canceled
      ? `批量抓取已取消：完成 ${s.done} 部，成功 ${s.updated} 部`
      : `批量抓取完成：成功 ${s.updated} 部，失败 ${s.failed} 部`);
  }
}
async function startBatchFetch() {
  try {
    const r = await api('/api/metadata/batch-fetch', { method: 'POST', body: {} });
    toast(r.started ? `开始抓取 ${r.total} 部` : r.message);
    if (r.started) {
      paintBatchStatus({ running: true, total: r.total, done: 0, updated: 0, failed: 0, pending: r.total, errors: [] });
      stopBatchPoll();
      batchPollTimer = setInterval(pollBatchFetch, 1200);
    } else refreshBatchStatus();
  } catch (e) { toast(e.message); refreshBatchStatus(); }
}
async function refreshDupStatus() {
  try {
    // 纯内存计数；全盘扫描只在用户点「检测并处理重复」时执行，进设置页不再卡。
    const r = await api('/api/duplicates/status');
    const p = $('#dupPendingCount'), m = $('#dupMovedCount');
    if (p) p.textContent = r.scanned ? r.pendingCount : '点击检测';
    if (m) m.textContent = r.count;
  } catch (_) { /* 设置页状态非关键 */ }
  const lc = $('#lostCount');
  if (lc) lc.textContent = state.boot?.stats?.lost ?? 0;
}
document.addEventListener('change', async e => {
  if (e.target.id === 'moveTargetSel') { state.moveTarget = e.target.value; return; }
  if (e.target.id === 'setReaderBgOn') {
    state.boot.settings.readerBgEnabled = e.target.checked; state.boot.settings.readerThemeId = '';
    paintColorPicker(); applyReaderBg(); $('#themeList').innerHTML = themeChips(); persistReaderBg(); return;
  }
  if (e.target.id === 'cpHex') {
    let v = e.target.value.trim(); if (v && !v.startsWith('#')) v = '#' + v;
    if (/^#[0-9a-f]{6}$/i.test(v)) setReaderColor(v);
    else { toast('颜色格式应为 #RRGGBB'); e.target.value = currentBg().toUpperCase(); }
    return;
  }
  if (e.target.id !== 'setPerRow') return;
  try {
    await api('/api/settings', { method: 'POST', body: { perRow: Number(e.target.value) } });
    await bootstrap(); toast('每行本数已更新');
  } catch (err) { toast(err.message); }
});
document.addEventListener('focusin', e => { if (e.target?.id === 'pageJump') e.target.select(); });
let searchTimer;
$('#searchInput').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.q = e.target.value.trim();
    state.view = state.q ? 'search' : 'library';
    renderNav(); render();
  }, 220);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target instanceof Element && e.target.id === 'rAutoCustom') {
    e.preventDefault(); return setAutoInterval(e.target.value, $('#rAuto'));
  }
  if (e.key === 'Enter' && e.target instanceof Element && e.target.id === 'pageJump') {
    e.preventDefault(); return jumpToPage(e.target.value);
  }
  if (!$('#overlay').hidden) { // 书签等弹窗打开时不响应阅读器快捷键
    if (e.key === 'Escape') { closeModal(); closeMenus(); }
    return;
  }
  if (reader) {
    if (e.target instanceof Element && e.target.closest('input')) return;
    if (isHotkeyEvent(e, currentHotkey())) {
      e.preventDefault();
      if (!e.repeat) {
        const was = autoRead.on;
        startAutoRead();
        toast(was ? '自动阅读已重新开始' : `自动阅读已开启，每 ${autoInterval()} 秒翻一页`);
      }
      return;
    }
    if (e.key === 'Escape') return closeReader();
    const dir = habit().direction, key = e.key;
    const next = dir === 'rtl' ? ['ArrowLeft', 'PageUp', ' ']
      : dir === 'down' ? ['ArrowDown', 'PageDown', ' ', 'ArrowRight']
        : ['ArrowRight', 'PageDown', ' '];
    const prev = dir === 'rtl' ? ['ArrowRight', 'PageDown']
      : dir === 'down' ? ['ArrowUp', 'PageUp', 'ArrowLeft']
        : ['ArrowLeft', 'PageUp'];
    if (next.includes(key) || prev.includes(key)) {
      e.preventDefault();
      const d = next.includes(key) ? 1 : -1;
      if (habit().direction === 'down') { if (!e.repeat) startKeyHold(d); }
      else flip(d);
      return;
    }
    if (key === 'Home') show(0);
    else if (key === 'End') show(reader.comic.pageUrls.length - 1);
    return;
  }
  if (e.key === 'Escape') { closeModal(); closeMenus(); }
});
$('#overlay').addEventListener('click', e => { if (e.target.id === 'overlay') closeModal(); });
document.addEventListener('keyup', e => {
  if (hold.dir && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', ' ', 'ArrowLeft', 'ArrowRight'].includes(e.key)) stopKeyHold();
});
window.addEventListener('blur', stopKeyHold);
window.addEventListener('resize', () => {
  if (reader && habit().direction === 'down') { setScreenHeight(); refreshTops(); scrollToGroup(scr.group, 0); }
});
/** 离开设置页时，若批量抓取仍在进行先说明情况（抓取不会被离开打断）。 */
async function confirmLeaveSettings() {
  if (state.view !== 'settings' || !batchRunning) return true;
  return askConfirm('正在批量抓取',
    `<div style="font-size:13px;color:#666;line-height:1.9">批量抓取还在进行（${esc(batchProgress)}）。离开设置页<b>不会中断</b>抓取，但你暂时无法取消；随时回到设置页点「取消抓取」即可。<br>要现在离开吗？</div>`, '仍然离开');
}
/** 收集除抓取以外的未完成操作。 */
function collectExitReasons() {
  const out = [];
  const box = $('#reviewText');
  const draft = (box ? box.value : (state.reviewDraft || '')).trim();
  if (state.view === 'detail' && (draft || state.pendingRating)) {
    out.push({ key: 'review', text: draft ? '有尚未发表的书评' : '有尚未发表的评分', detail: '退出会丢失当前编辑的内容。' });
  }
  const r = $('#reader');
  if (reader && r && !r.hidden) {
    out.push({ key: 'read', text: autoRead.on ? '自动阅读进行中' : '阅读器正在打开', detail: '退出后阅读进度会在下次打开时按习惯恢复。' });
  }
  if (state.selectMode && state.selected.size) {
    out.push({ key: 'select', text: '正处于批量' + (state.selectKind === 'move' ? '移动' : '删除') + '（已选 ' + state.selected.size + ' 部）', detail: '退出会取消本次批量操作。' });
  }
  const ov = $('#overlay');
  if (ov && !ov.hidden) out.push({ key: 'modal', text: '有未关闭的弹窗', detail: '退出会丢弃弹窗中未保存的内容。' });
  return out;
}
/** 供 Electron 主进程在关闭窗口前读取：当前有哪些未完成的操作。实时查后端抓取状态，避免轮询停止后状态过期。返回 Promise<[{key,text,detail}]>。 */
window.__iceDayExitState = async () => {
  const out = [];
  try {
    const s = await api('/api/metadata/batch-status');
    if (s.running) out.push({ key: 'fetch', text: '正在批量抓取元数据（' + s.done + '/' + s.total + '）', detail: '退出会中止本次抓取；已抓到的元数据会保留，未完成的下次可继续。' });
  } catch (_) {
    if (batchRunning) out.push({ key: 'fetch', text: '正在批量抓取元数据' + (batchProgress ? '（' + batchProgress + '）' : ''), detail: '退出会中止本次抓取；已抓到的元数据会保留，未完成的下次可继续。' });
  }
  return out.concat(collectExitReasons());
};
// 浏览器模式（非客户端）没有主进程拦截，退化成浏览器的标准离开确认（同步判断）。
if (!/Electron/i.test(navigator.userAgent)) {
  window.addEventListener('beforeunload', e => {
    const reasons = collectExitReasons();
    if (batchRunning) reasons.unshift({ key: 'fetch' });
    if (!reasons.length) return;
    e.preventDefault(); e.returnValue = '';
  });
}
window.addEventListener('hashchange', async () => {
  // 浏览器前进/后退离开详情同样要拦一下未发表的草稿。
  const oldId = state.view === 'detail' ? state.comicId : '';
  const nextHash = location.hash;
  const nextIsDetail = nextHash.startsWith('#detail/');
  const nextId = nextIsDetail ? decodeURIComponent(nextHash.slice('#detail/'.length)) : '';
  if (oldId && (!nextIsDetail || nextId !== oldId) && !(await confirmLeaveDetail())) {
    history.replaceState(null, '', '#detail/' + encodeURIComponent(oldId));
    renderNav();
    return;
  }
  if (state.view === 'settings' && nextHash !== '#settings' && !(await confirmLeaveSettings())) {
    history.replaceState(null, '', '#settings');
    renderNav();
    return;
  }
  applyHash(); renderNav(); render();
});

bootstrap().catch(e => { $('#content').innerHTML = `<div class="empty">初始化失败：${esc(e.message)}</div>`; });
