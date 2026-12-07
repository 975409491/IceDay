/* ChasteStorage v0.13 — 原生前端 */
'use strict';

const $ = s => document.querySelector(s);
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
  folder: '<svg viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/></svg>'
};

const state = {
  view: 'home', tag: '', comicId: '', q: '', sort: 'added',
  boot: null, home: null, comics: [], total: 0, detail: null, profile: null,
  showAllTags: false, sidebar: false,
  selectMode: false, selected: new Set(), randomRefresh: false, randomPoolIds: null
};

/* ---------------- bootstrap / navigation ---------------- */
async function bootstrap() {
  state.boot = await api('/api/bootstrap');
  const name = state.boot.user.name || '本地用户';
  $('#avatar').textContent = name.slice(0, 1).toUpperCase();
  applyPerRow(); applyHash(); renderNav(); renderTags();
  await render();
}
function applyHash() {
  const [v, arg] = location.hash.replace(/^#/, '').split('/');
  if (!['home', 'library', 'favorites', 'profile', 'settings', 'tag', 'detail'].includes(v)) return;
  Object.assign(state, { view: v, comicId: '', tag: '' });
  if (v === 'tag') state.tag = decodeURIComponent(arg || '');
  if (v === 'detail') state.comicId = arg || '';
}
function updateHash() {
  const v = state.view;
  const h = v === 'tag' ? '#tag/' + encodeURIComponent(state.tag)
    : v === 'detail' ? '#detail/' + state.comicId : '#' + v;
  if (location.hash !== h) history.replaceState(null, '', h);
}
function go(view, extra = {}) {
  Object.assign(state, { view, comicId: '', tag: '', ...extra });
  $('#overlay').hidden = true;
  updateHash(); renderNav(); render();
}
function renderNav() {
  const b = state.boot || { stats: {} };
  const items = [
    ['home', '首页', ic.home, ''],
    ['library', '本地库', ic.lib, b.stats.comics || 0],
    ['favorites', '收藏夹', ic.fav, b.stats.favorites || 0],
    ['profile', '个人中心', ic.user, '']
  ];
  $('#navMain').innerHTML = items.map(([v, label, icon, count]) =>
    `<button class="nav-item ${state.view === v ? 'active' : ''}" data-view="${v}">${icon}<span>${label}</span>${count ? `<span class="badge">${count}</span>` : ''}</button>`).join('');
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
async function render() {
  const v = state.view;
  const content = $('#content');
  if (v !== 'reader') closeReader();
  try {
    if (v === 'home') { await loadHome(); content.innerHTML = viewHome(); }
    else if (v === 'detail') { state.detail = await api('/api/comics/' + encodeURIComponent(state.comicId)); content.innerHTML = viewDetail(); }
    else if (v === 'profile' || v === 'settings') { state.profile = await api('/api/profile'); content.innerHTML = v === 'profile' ? viewProfile() : viewSettings(); }
    else {
      const params = new URLSearchParams({ sort: state.sort });
      if (state.q) params.set('q', state.q);
      if (v === 'favorites') params.set('favorite', 'true');
      if (v === 'tag') { params.set('tag', state.tag); params.set('tagMode', 'comic'); }
      const r = await api('/api/comics?' + params);
      state.comics = r.items; state.total = r.total;
      content.innerHTML = viewGrid();
    }
  } catch (e) { content.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`; }
  content.scrollTop = 0;
  $('#content').classList.toggle('select-mode', state.selectMode);
  $('#manageBtn').classList.toggle('active-mode', state.selectMode);
  if (state.selectMode) content.insertAdjacentHTML('afterbegin', deleteBar());
  renderTags();
}

function card(c) {
  const sub = c.tags?.[0] || '';
  const sel = state.selectMode && !c.lost;
  const attrs = c.lost ? '' : (sel ? `data-sel="${c.id}"` : `data-read="${c.id}"`);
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
    <div class="card-sub">${sub ? esc(sub) : '&nbsp;'}</div>
  </div>`;
}
/** 网格列数：列表够长时固定为「每行本数」；不足一行则按实际数量铺满，避免右侧空白。
 *  单个卡片有最大宽度上限，防止分组只有一两部时封面被拉得过大。 */
function gridOpen(list) {
  const per = Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
  const n = Math.max(1, Math.min(list.length, per));
  return `<div class="grid" style="--cols:${n};max-width:${n * 480 + (n - 1) * 20}px">`;
}
function section(title, list, extra = '') {
  if (!list?.length) return '';
  return `<div class="section"><h2>${title}${extra}</h2>${gridOpen(list)}${list.map(card).join('')}</div></div>`;
}
function viewHome() {
  const h = state.home;
  const any = h.topRated.length + h.favorites.length + h.random.length + h.newlyAdded.length;
  if (!any) return `<div class="page-head"><h1>首页</h1></div><div class="empty"><span class="big">◫</span>书库还是空的<br>点击右上角「+ 添加」选择本地漫画文件夹</div>`;
  return `<div class="page-head"><h1>首页</h1><span class="sub">共 ${state.boot.stats.comics} 部作品 · ${state.boot.stats.pages} 页</span></div>` +
    section('推荐高分作品', h.topRated) + section('收藏作品', h.favorites) +
    section('随机推荐', h.random, '<button class="more" id="reroll">换一批 ↻</button>') + section('最近添加', h.newlyAdded);
}
function viewGrid() {
  const titles = { library: '本地库', favorites: '收藏夹', search: '搜索结果', tag: '标签：' + state.tag, settings: '设置' };
  const sub = [];
  if (state.q) sub.push('关键词「' + state.q + '」');
  sub.push(state.total + ' 部作品');
  const body = state.comics.length
    ? `${gridOpen(state.comics)}${state.comics.map(card).join('')}</div>`
    : `<div class="empty"><span class="big">◫</span>没有找到作品<br>${state.view === 'library' ? '试试添加书库，或换个搜索词' : '换个条件试试'}</div>`;
  return `<div class="page-head"><h1>${esc(titles[state.view] || '')}</h1><span class="sub">${esc(sub.join(' · '))}</span></div>${body}`;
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
  const chips = (arr, kind) => (arr || []).map(t => `<span class="chip click" data-searchtag="${esc(t)}" data-kind="${kind}">${esc(t)}</span>`).join('') +
    `<span class="chip add" data-addfield="${kind}">+</span>`;
  const dateLine = `上架日期：${c.publishDate || c.addedAt?.slice(0, 10) || '—'} · 页数 ${c.pageCount} · ${c.views || 0} 次阅读 · ${c.code || '无禁漫号'}`;
  return `<button class="detail-back" data-back>‹ 返回</button><div class="detail-title" style="margin-bottom:14px">${esc(c.title)}</div>
  ${c.lost ? `<div class="lost-banner">关联漫画已失联：本地文件夹已移入回收站，评分与书评保留。把文件夹放回原书库并重新「+ 添加」即可恢复关联。</div>` : ''}
  <div class="detail">
    <div class="detail-cover">${c.lost ? '<div class="detail-lost">关联漫画已失联</div>' : (c.coverUrl ? `<img src="${c.coverUrl}" alt="">` : '')}
      <div class="cover-foot">${esc(c.folderName)}<br>本地路径：${esc(c.path)}<br>${c.chapters?.length || 1} 个章节 · 共 ${c.pageCount} 页
      <div class="chapter-list">${(c.chapters || []).map(ch => `<span class="chip click" data-chapter="${ch.start}">${esc(ch.name)} (${ch.count})</span>`).join('')}</div></div>
    </div>
    <div>
      <div class="field"><label>禁漫号</label><div class="field-values"><span class="code-text">${esc(c.code || '—')}</span>
        <span class="chip add" data-addfield="code">编辑</span></div></div>
      <div class="field"><label>作品</label><div class="field-values"><span class="chip">${esc(c.title)}</span><span class="chip add" data-addfield="title">编辑</span></div></div>
      <div class="field"><label>登场人物</label><div class="field-values">${chips(c.characters, 'characters')}</div></div>
      <div class="field"><label>分类标签</label><div class="field-values">${shown.map(t => `<span class="chip click" data-searchtag="${esc(t)}" data-kind="tags">${esc(t)}</span>`).join('')}
        <span class="chip add" data-addfield="tags">+</span>${tags.length > 8 ? `<span class="chip all" id="toggleTags">${state.showAllTags ? '收起' : '显示全部'}</span>` : ''}</div></div>
      <div class="field"><label>作者</label><div class="field-values">${chips(c.authors, 'authors')}</div></div>
      <div class="detail-actions">
        ${c.lost ? '<button class="btn" disabled>无法阅读（已失联）</button>' : `<button class="btn primary" data-read="${c.id}">开始阅读</button>`}
        <button class="btn" id="jumpReview">评论 (${c.reviews?.length || 0})</button>
        <button class="btn" id="importMeta">导入元数据</button>
        ${c.lost ? '' : `<button class="btn ${c.favorite ? 'ghost-active' : ''}" data-fav="${c.id}">${c.favorite ? '★ 已收藏' : '☆ 收藏'}</button>`}
        <button class="btn ${c.liked ? 'ghost-active' : ''}" data-like="${c.id}">${c.liked ? '♥ 已喜欢' : '♡ 喜欢'}</button>
        ${tags.length ? `<button class="btn" id="sameTag">搜同标签作品</button>` : ''}
        ${c.lost ? '' : '<button class="btn danger" id="delComic">删除作品</button>'}
      </div>
      ${c.description ? `<div class="description">${esc(c.description)}</div>` : '<div class="description" style="color:#bbb">暂无叙述，可在「导入元数据」或编辑要素里补充。</div>'}
      <div class="meta-line">${esc(dateLine)}</div>
      ${c.uploader ? `<div class="meta-line">上传者：${esc(c.uploader)}</div>` : ''}
      <div class="meta-line">元数据来源：${esc(c.metaSource || 'local')}</div>
      <div class="detail-sep"></div>
      <div class="section" style="margin-bottom:8px"><h2>我的评分与书评</h2></div>
      <div class="stars" id="stars">${[1, 2, 3, 4, 5].map(n => `<span class="star ${n <= (c.rating || 0) ? 'on' : ''}" data-star="${n}">★</span>`).join('')}
        <span class="rating-hint">${c.rating ? c.rating + '.0 分' : '点击星星打分'}</span></div>
      <div class="review-box" id="reviewBox"><textarea id="reviewText" placeholder="写下你的书评…"></textarea>
        <div class="row"><button class="btn primary small" id="submitReview">发表书评</button><span class="hint" style="margin:0">书评会保存在本地，并显示在个人中心</span></div></div>
      <div id="reviewList">${(c.reviews || []).map(r => `<div class="review-item"><div class="rhead"><span class="score">${'★'.repeat(r.score || 0)}</span>
        <span>${esc(r.createdAt.slice(0, 10))}</span><span class="del" data-delreview="${r.id}">删除</span></div>
        <div class="rtext">${esc(r.text)}</div></div>`).join('') || '<div class="hint">暂无书评</div>'}</div>
    </div>
  </div>`;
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
function closeMenus() { document.querySelector('.menu')?.remove(); document.querySelector('.add-menu')?.remove(); }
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
    toast(r.added ? `已加载 ${r.added} 部漫画${r.skipped ? `，跳过 ${r.skipped} 部重名` : ''}` : '没有找到新的漫画文件夹');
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

/* ---------------- 删除 / 取消收藏 / 回收站 ---------------- */
const RECYCLE_HINT = '如果不希望删除的本子占据本地内存，请手动选择清空回收站（项目目录下的 delete 文件夹）。';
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
    const favs = ids.filter(id => knownComic(id)?.favorite);
    const others = ids.filter(id => !knownComic(id)?.favorite);
    let body = `<div class="rm-list">`;
    if (favs.length) body += `<div><b>收藏作品 ${favs.length} 部</b>：${namesOf(favs)}<br><span class="hint" style="margin:0">可选「仅取消收藏」，本地文件夹与全部数据不变</span></div>`;
    if (others.length) body += `<div><b>其他作品 ${others.length} 部</b>：${namesOf(others)}<br><span class="hint" style="margin:0">一律移入回收站，保留评分书评并标记「关联漫画已失联」</span></div>`;
    body += `</div><div class="hint">移入回收站会把漫画文件夹移到 <b>delete/</b>，评分、书评、标签与阅读记录都会保留；作品本身不再可阅读。${RECYCLE_HINT}</div>`;
    const foot = `<span class="spacer"></span><button class="btn" id="delCancel">取消</button>` +
      (favs.length ? `<button class="btn primary" id="delUnfav">仅取消收藏</button>` : '') +
      `<button class="btn danger-solid" id="delRecycle">${favs.length ? '全部移入回收站' : `移入回收站 (${others.length})`}</button>`;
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
  const favs = ids.filter(id => knownComic(id)?.favorite);
  const others = ids.filter(id => !knownComic(id)?.favorite);
  const toRecycle = action === 'recycle' ? ids : others;
  const toUnfav = action === 'unfavorite' ? favs : [];
  let unfavorited = 0, moved = 0, failed = [];
  if (toUnfav.length) unfavorited = (await api('/api/comics/unfavorite', { method: 'POST', body: { ids: toUnfav } })).unfavorited;
  if (toRecycle.length) {
    const r = await api('/api/comics/recycle', { method: 'POST', body: { ids: toRecycle } });
    moved = r.moved; failed = r.failed || [];
  }
  closeReader();
  await bootstrap();
  if (moved || unfavorited || failed.length) {
    const parts = [];
    if (unfavorited) parts.push(`已取消收藏 <b>${unfavorited}</b> 部`);
    if (moved) parts.push(`已移入回收站 <b>${moved}</b> 部，评分与书评保留`);
    if (failed.length) parts.push(`<span style="color:#d9534f">${failed.length} 部失败：${esc(failed.map(f => f.title + '(' + f.error + ')').join('；'))}</span>`);
    modal('操作完成', `<div class="hint" style="margin:0 0 8px;font-size:13px">${parts.join('<br>')}</div>` +
      (moved ? `<div class="hint">${RECYCLE_HINT}<br>把文件夹放回原书库并重新「+ 添加」，即可恢复关联。</div>` : ''),
      `<span class="spacer"></span><button class="btn primary" data-close>知道了</button>`, true);
  }
  return { unfavorited, moved };
}
async function deleteComic(id) {
  try {
    if (!knownComic(id)) state.comics.push(await api('/api/comics/' + encodeURIComponent(id)));
    const action = await askRemove([id]);
    if (!action) return;
    await applyRemove([id], action);
    state.selected.delete(id);
  } catch (e) { toast(e.message); }
}
function deleteBar() {
  const n = state.selected.size;
  return `<div class="delete-bar"><b>删除模式</b><span class="db-hint">框选或点圆圈选择；收藏作品可取消收藏或移入回收站，其他作品移入回收站</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选</button>
    <button class="btn small danger-solid" id="delSelected" ${n ? '' : 'disabled'}>删除选中</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
}
function enterSelectMode() {
  state.selectMode = true; state.selected.clear();
  if (['detail', 'settings'].includes(state.view)) go('library'); else render();
}
function exitSelectMode() {
  state.selectMode = false; state.selected.clear(); render();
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
  const c = $('#selCount'), b = $('#delSelected');
  if (c) c.textContent = n;
  if (b) { b.disabled = !n; b.textContent = n ? `删除选中 (${n})` : '删除选中'; }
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

/* ---------------- 设置 / 标签 / 排序 ---------------- */
function viewSettings() {
  const s = state.boot.settings;
  return `<div class="page-head"><h1>设置</h1></div>
  <div class="form-row"><label>显示名称</label><input type="text" id="setName" value="${esc(state.profile.user.name)}"><button class="btn small" id="saveName">保存</button></div>
  <div class="form-row"><label>每行本数</label><select id="setPerRow">${Array.from({length:11},(_,i)=>i+2).map(n=>`<option value="${n}" ${n===(Number(s.perRow)||8)?'selected':''}>${n} 本</option>`).join('')}</select>
    <span class="hint" style="margin:0">选择后立即生效；封面等比缩放，默认 8 本</span></div>
  <label class="opt-row"><input type="checkbox" id="setOnline" ${s.onlineMetadata ? 'checked' : ''}>默认启用在线元数据（添加书库时仍可单独选择）</label>
  <div class="form-row"><label>站点地址</label><input type="text" id="setBase" value="${esc(s.metadataBaseUrl || 'https://18comic.vip')}"></div>
  <div class="form-row"><label>搜索路径模板</label><input type="text" id="setPath" value="${esc(s.metadataSearchPath || '/search/photos?search_query={code}')}"></div>
  <div class="form-row"><label>&nbsp;</label><button class="btn primary small" id="saveSettings">保存设置</button></div>
  <div class="detail-sep"></div><div class="section"><h2>已添加的书库</h2>
  ${state.boot.folders.length ? state.boot.folders.map(f => `<div class="preview-row"><div class="pinfo"><div class="ptitle">${esc(f.path)}</div>
    <div class="pmeta">添加于 ${esc(f.addedAt.slice(0, 10))}</div></div><button class="btn small" data-rmfolder="${esc(f.path)}">移除</button></div>`).join('')
    : '<div class="hint">尚未添加书库</div>'}</div>
  <div class="detail-sep"></div><div class="hint">ChasteStorage v0.13 · 数据保存在 data/library.json · 图片始终从本地磁盘读取</div>`;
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
async function openReader(id, page = 0) {
  const c = await api('/api/comics/' + encodeURIComponent(id));
  if (c.lost || !c.pageUrls?.length) return toast('关联漫画已失联，无法阅读');
  reader = { comic: c, index: Math.min(page, c.pageUrls.length - 1) };
  const r = $('#reader'); r.hidden = false;
  r.innerHTML = `<div class="reader-bar"><button id="rBack">‹ 返回</button><span class="rtitle">${esc(c.title)}</span>
    <span class="rspacer"></span><span id="rCount"></span><button id="rFit">适应宽度</button></div>
    <div class="reader-stage" id="rStage"><img id="rImg" alt=""><div class="reader-hit left" id="rLeft"></div><div class="reader-hit right" id="rRight"></div></div>
    <div class="reader-foot"><span>← → 翻页 · Esc 退出</span><input id="rPage" type="number" min="1"><span id="rTotal"></span></div>`;
  $('#rBack').onclick = closeReader;
  $('#rLeft').onclick = () => flip(-1); $('#rRight').onclick = () => flip(1);
  $('#rPage').onchange = e => show(Number(e.target.value) - 1);
  $('#rFit').onclick = () => {
    const s = $('#rStage'); s.classList.toggle('fit'); s.scrollTop = 0;
    $('#rFit').textContent = s.classList.contains('fit') ? '适应屏幕' : '适应宽度';
  };
  show(reader.index);
}
function show(i) {
  if (!reader) return;
  const urls = reader.comic.pageUrls, img = $('#rImg');
  reader.index = Math.max(0, Math.min(i, urls.length - 1));
  img.src = urls[reader.index];
  $('#rCount').textContent = `${reader.index + 1} / ${urls.length}`;
  $('#rTotal').textContent = `/ ${urls.length}`;
  $('#rPage').value = reader.index + 1;
  [urls[reader.index + 1], urls[reader.index - 1]].forEach(u => { if (u) { const x = new Image(); x.src = u; } });
  api('/api/comics/' + reader.comic.id + '/progress', { method: 'POST', body: { page: reader.index } }).catch(() => {});
}
function flip(d) { if (reader) show(reader.index + d); }
function closeReader() {
  if (!reader) return;
  reader = null; $('#reader').hidden = true; $('#reader').innerHTML = '';
}

/* ---------------- events ---------------- */
document.addEventListener('click', async e => {
  const t = e.target;
  if (suppressClick) { suppressClick = false; return; }
  const btn = t.closest('button,[data-read],[data-sel],[data-tag],[data-dir],[data-sort],[data-star],[data-del],[data-detail],[data-searchtag],[data-chapter],[data-delreview],[data-addfield],[data-rmfolder],[data-back],[data-delcomic]');
  if (!btn) { closeMenus(); return; }
  const d = btn.dataset;
  if ('close' in d || btn.classList.contains('modal-close')) return closeModal();
  if (btn.dataset.view) return go(btn.dataset.view === 'settings' ? 'settings' : btn.dataset.view);
  if (d.back) return go('library');
  if (d.read) return openReader(d.read).catch(x => toast(x.message));
  if (d.detail) return go('detail', { comicId: d.detail });
  if (d.delcomic) return deleteComic(d.delcomic);
  if (d.sel) return toggleSelect(d.sel);
  if (btn.id === 'manageBtn') return state.selectMode ? exitSelectMode() : enterSelectMode();
  if (btn.id === 'exitSelect') return exitSelectMode();
  if (btn.id === 'selAll') {
    document.querySelectorAll('.card.selectable').forEach(el => state.selected.add(el.dataset.sel));
    return updateSelectionUI();
  }
  if (btn.id === 'delSelected') return deleteSelected();
  if (d.chapter !== undefined) return openReader(state.detail.id, Number(d.chapter)).catch(x => toast(x.message));
  if (d.fav) { await api(`/api/comics/${d.fav}/favorite`, { method: 'POST', body: {} }); return bootstrap(); }
  if (d.like) { await api(`/api/comics/${d.like}/like`, { method: 'POST', body: {} }); return render(); }
  if (d.star) { await api(`/api/comics/${state.detail.id}/rate`, { method: 'POST', body: { score: Number(d.star) } }); return render(); }
  if (d.delreview) { await api(`/api/comics/${state.detail.id}/review/${d.delreview}`, { method: 'DELETE' }); return render(); }
  if (d.searchtag) return go('tag', { tag: d.searchtag });
  if (d.tag && !d.del) return go('tag', { tag: d.tag });
  if (d.del) {
    await api('/api/shelf-tags?tag=' + encodeURIComponent(d.del), { method: 'DELETE' });
    state.boot.shelfTags = (await api('/api/bootstrap')).shelfTags; return render();
  }
  if (d.sort) { state.sort = d.sort; closeMenus(); return render(); }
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
  if (btn.id === 'refreshBtn') { state.randomRefresh = true; return bootstrap(); }
  if (btn.id === 'sortBtn') return openSortMenu();
  if (btn.id === 'reroll') { state.randomPoolIds = (await api('/api/comics?sort=random')).items.filter(c => !c.lost).slice(0, 12).map(c => c.id); return render(); }
  if (btn.id === 'hamburger') { $('.sidebar').classList.toggle('collapsed'); return; }
  if (btn.id === 'toggleTags') { state.showAllTags = !state.showAllTags; return render(); }
  if (btn.id === 'jumpReview') { $('#reviewText')?.focus(); $('#reviewText')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  if (btn.id === 'submitReview') {
    const text = $('#reviewText').value.trim(); if (!text) return toast('请先写点什么');
    await api(`/api/comics/${state.detail.id}/review`, { method: 'POST', body: { text } });
    return render();
  }
  if (btn.id === 'sameTag') return go('tag', { tag: state.detail.tags[0] });
  if (btn.id === 'importMeta') return importMeta();
  if (btn.id === 'saveName') { await api('/api/user', { method: 'POST', body: { name: $('#setName').value.trim() || '本地用户' } }); await bootstrap(); return toast('已保存'); }
  if (btn.id === 'saveSettings') {
    await api('/api/settings', { method: 'POST', body: { onlineMetadata: $('#setOnline').checked, metadataBaseUrl: $('#setBase').value.trim(), metadataSearchPath: $('#setPath').value.trim(), perRow: Number($('#setPerRow').value) } });
    await bootstrap(); return toast('设置已保存');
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
document.addEventListener('change', async e => {
  if (e.target.id !== 'setPerRow') return;
  try {
    await api('/api/settings', { method: 'POST', body: { perRow: Number(e.target.value) } });
    await bootstrap(); toast('每行本数已更新');
  } catch (err) { toast(err.message); }
});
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
  if (reader) {
    if (e.key === 'Escape') closeReader();
    else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); flip(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); flip(-1); }
    else if (e.key === 'Home') show(0);
    else if (e.key === 'End') show(reader.comic.pageUrls.length - 1);
    return;
  }
  if (e.key === 'Escape') { closeModal(); closeMenus(); }
});
$('#overlay').addEventListener('click', e => { if (e.target.id === 'overlay') closeModal(); });
window.addEventListener('hashchange', () => { applyHash(); renderNav(); render(); });

bootstrap().catch(e => { $('#content').innerHTML = `<div class="empty">初始化失败：${esc(e.message)}</div>`; });
