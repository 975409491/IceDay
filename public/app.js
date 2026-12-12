/* IceDay v0.35 — 原生前端 */
'use strict';

const $ = s => document.querySelector(s);
const pathName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (url, opts = {}) => {
  const r = await fetch(url, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal // 长任务（测试登录/抓取）要能主动放弃，否则界面只能干等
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
/* 耗时操作遮罩：超过 400ms 才出现，小库瞬时完成不会闪；文件量大时模糊整页 + 中心转圈。 */
let busyTimer = null, busyDepth = 0;
function busyOn(text, immediate = false) {
  busyDepth++;
  if (busyDepth > 1) return; // 嵌套操作沿用最外层的提示
  clearTimeout(busyTimer);
  const show = () => {
    const el = $('#busyOverlay'); if (!el) return;
    const t = $('#busyText'); if (t) t.textContent = text || '正在处理，请稍候…';
    el.hidden = false;
  };
  if (immediate) show(); else busyTimer = setTimeout(show, 400);
}
function busyOff() {
  busyDepth = Math.max(0, busyDepth - 1);
  if (busyDepth) return;
  clearTimeout(busyTimer); busyTimer = null;
  const el = $('#busyOverlay'); if (el) el.hidden = true;
}
async function withBusy(promise, text, immediate = false) {
  busyOn(text, immediate);
  try { return await promise; } finally { busyOff(); }
}
const ic = {
  home: '<svg viewBox="0 0 24 24"><path d="M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/></svg>',
  lib: '<svg viewBox="0 0 24 24"><path d="M4 4h5v16H4zM10 4h4v16h-4zM15.5 5l4.5 15h-3l-4-14z"/></svg>',
  fav: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>'
};

// 密码框右侧的小眼睛：睁眼=当前明文（点一下隐藏），带斜线=当前掩码（点一下显示）。
const EYE_ON_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.6 12S5.6 5.6 12 5.6 22.4 12 22.4 12 18.4 18.4 12 18.4 1.6 12 1.6 12z"/><circle cx="12" cy="12" r="3.2"/></svg>';
const EYE_OFF_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.6 12S5.6 5.6 12 5.6 22.4 12 22.4 12 18.4 18.4 12 18.4 1.6 12 1.6 12z"/><circle cx="12" cy="12" r="3.2"/><path d="M3.4 3.4l17.2 17.2"/></svg>';

const state = {
  view: 'home', tag: '', tagField: '', comicId: '', q: '', sort: 'added', folderPath: '', collectionId: '',
  boot: null, home: null, comics: [], total: 0, page: 1, pages: 1, detail: null, profile: null, recycle: null, bookmarks: null,
  recommend: null, recommendFor: '',
  // 相似标签推荐：按作品 id 缓存「批号 / 抽签结果」，同一批号结果稳定，换批才推进。
  recBatches: {}, // { [comicId]: { batch:number, pool:Array, items:Array } }
  recPenalty: {}, // { [comicId]: string[] } 从来源批次带过来的「已见未选」作品，本批 -10
  recVisited: [], // 最近进入过的详情 id 栈，用于阻止返回时把已访问批次重新洗牌
  backStack: [], restoreScroll: 0, reviewDraft: '', reviewDraftFor: '', pageMemory: {}, pendingResume: null,
  recReading: null, recLast: null, recReturn: null,
  leavingDetailGuard: null,
  showAllTags: false, sidebar: false, expanded: { library: true, favorites: true },
  // 详情编辑模式：封面缩放 + 标签 chip 勾选批量删除。width 草稿保存成功才落盘；勾选集仅界面态。
  detailEditing: false, detailEditId: null, detailDraft: null,
  detailPicked: null, // { tags:Set, authors:Set, characters:Set, works:Set } 勾选待删的标签
  selectMode: false, selectKind: 'delete', selected: new Set(), randomRefresh: false, randomPoolIds: null,
  homeRecentRows: 4, // 首页「最近添加」当前显示的行数；「查看更多」每次 +2 行
  batchIncludeManual: false, // 重抓全库时是否连手动标注的作品一起覆写（只是界面勾选，不写进设置文件）
  moveTarget: 'default',
  // 和谐模式：null=尚未初始化，首次 bootstrap 时按设置里的「默认打开」决定；之后只改界面态，不被后续 bootstrap 重置。
  harmony: null,
  harmonySettingCat: 'security', // 设置页左侧分区当前选中项（默认落在安全设置，方便找到和谐模式）
  bundleDraft: null // 制作编辑弹窗的暂存选择
};
/** 标签搜索可指定的字段；key 与后端 TAG_FIELD_KEYS 一致。 */
const TAG_FIELDS = ['tags', 'characters', 'works', 'authors', 'shelfTags'];
/** 已设为无效的标签在任何展示/操作入口都当作不存在：按字段精确匹配，忽略大小写与首尾空格。 */
function visibleMeta(arr, field) {
  const ignored = new Set((state.boot?.ignoredTags || [])
    .filter(t => t.field === field).map(t => String(t.name == null ? '' : t.name).trim().toLowerCase()));
  return (Array.isArray(arr) ? arr : []).filter(v => !ignored.has(String(v == null ? '' : v).trim().toLowerCase()));
}
/** 每部作品可记住封面方向：旋转 0/90/180/270 + 左右镜像。用 CSS 变量统一作用到所有封面。 */
function coverState(c) {
  const r = Number(c?.coverRotate);
  return { rot: [0, 90, 180, 270].includes(r) ? r : 0, mirror: !!c?.coverMirror };
}

/* ---------------- 和谐模式 ---------------- */
/** 三道预留密保问题：答对任意一道才能设置/修改和谐模式密码。 */
const HARMONY_QUESTIONS = [
  '你第一只宠物（或最熟悉的小动物）叫什么？',
  '你出生城市的名字是什么？',
  '你初中同桌姓什么？'
];
function normalizeHarmonyInput(raw, type) {
  const v = String(raw ?? '').trim();
  if (type === 'gesture') {
    const seq = v.split(/[-\s,，、]+/).filter(Boolean);
    if (seq.length < 4 || seq.length > 9 || seq.some(x => !/^[1-9]$/.test(x))) return '';
    if (new Set(seq).size !== seq.length) return '';
    return seq.join('-');
  }
  return /^\d{4,12}$/.test(v) ? v : '';
}
/** 九宫格手势输入：pointer 按下起点、拖动依次经过的点，抬起结束。返回 "1-2-5-6" 序列。 */
function gesturePadHtml(id) {
  const pct = [16.6667, 50, 83.3333];
  return `<div class="gesture-pad" id="${id}"><svg class="gesture-lines" viewBox="0 0 300 300"><polyline points=""></polyline></svg>`
    + Array.from({ length: 9 }, (_, i) => `<span class="gdot" data-dot="${i + 1}" style="left:${pct[i % 3]}%;top:${pct[Math.floor(i / 3)]}%"></span>`).join('') + `</div>`;
}
function initGesturePad(el) {
  const pts = [[50, 50], [150, 50], [250, 50], [50, 150], [150, 150], [250, 150], [50, 250], [150, 250], [250, 250]];
  const seq = [];
  let drawing = false;
  const redraw = () => {
    el.querySelector('polyline').setAttribute('points', seq.map(n => pts[n - 1].join(',')).join(' '));
    el.querySelectorAll('.gdot').forEach(d => d.classList.toggle('on', seq.includes(Number(d.dataset.dot))));
  };
  const add = dot => {
    const n = Number(dot);
    if (!n || seq.includes(n)) return;
    seq.push(n); redraw();
  };
  const move = e => {
    if (!drawing) return;
    const t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.gdot');
    if (t && el.contains(t)) add(t.dataset.dot);
  };
  const up = () => {
    if (!drawing) return;
    drawing = false;
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
  };
  el.addEventListener('pointerdown', e => {
    const d = e.target.closest('.gdot');
    if (!d) return;
    e.preventDefault(); up(); seq.length = 0; drawing = true; add(d.dataset.dot);
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  });
  return { value: () => seq.join('-'), clear: () => { seq.length = 0; redraw(); }, destroy: up };
}
/** 把和谐模式状态同步到 body、开关按钮与提示。 */
function applyHarmony() {
  const on = !!state.harmony;
  document.body.classList.toggle('harmony-mode', on);
  const t = $('#harmonyToggle');
  if (!t) return;
  t.classList.toggle('on', on);
  t.setAttribute('aria-checked', String(on));
  t.title = on ? '和谐模式已开启：点击退出（已设密码时需校验）' : '和谐模式已关闭：点击进入（已设密码时需校验）';
}
/** 进出和谐模式：没设密码直接切；设了密码就先校验，进和出都要校验。 */
async function toggleHarmony() {
  const next = !state.harmony;
  if (state.boot?.settings?.harmonyPassSet) {
    const ok = await askHarmonyPass(next ? '进入和谐模式' : '退出和谐模式');
    if (!ok) return;
  }
  state.harmony = next;
  applyHarmony();
  toast(next ? '已进入和谐模式' : '已退出和谐模式');
}
/** 密码校验弹窗（数字 / 手势）。 */
function askHarmonyPass(title) {
  return new Promise(resolve => {
    const type = state.boot?.settings?.harmonyPassType === 'gesture' ? 'gesture' : 'pin';
    const body = type === 'gesture'
      ? `<div class="hint" style="margin:0 0 10px">在下方九宫格上连线画出密码</div>${gesturePadHtml('harmonyUnlockGesture')}`
      : `<div class="form-row"><label>数字密码</label><input type="password" inputmode="numeric" id="harmonyUnlockPin" maxlength="12" autocomplete="off"></div><div class="hint">4–12 位数字</div>`;
    modal(title, body, `<span class="spacer"></span><button class="btn" data-close id="harmonyUnlockCancel">取消</button><button class="btn primary" id="harmonyUnlockOk">确定</button>`, true);
    const pad = type === 'gesture' ? initGesturePad($('#harmonyUnlockGesture')) : null;
    const done = ok => { if (pad) pad.destroy(); closeModal(); resolve(ok); };
    const submit = async () => {
      const raw = type === 'gesture' ? pad.value() : ($('#harmonyUnlockPin')?.value || '');
      if (!normalizeHarmonyInput(raw, type)) return toast(type === 'gesture' ? '请画出至少 4 个点' : '请输入 4–12 位数字');
      try {
        const r = await api('/api/harmony/verify', { method: 'POST', body: { pass: raw } });
        if (!r.ok) return toast('密码不正确');
        done(true);
      } catch (e) { toast(e.message); }
    };
    $('#harmonyUnlockOk').onclick = submit;
    $('#harmonyUnlockCancel').onclick = () => done(false);
    document.querySelector('.modal-close').onclick = () => done(false);
    if (type === 'pin') {
      $('#harmonyUnlockPin').onkeydown = e => { if (e.key === 'Enter') submit(); };
      $('#harmonyUnlockPin').focus();
    }
  });
}
/** 设置/修改密码前的密保校验：三题答对任一题即可。 */
function askHarmonySecurity() {
  return new Promise(resolve => {
    if (!state.boot?.settings?.harmonySecuritySet) {
      toast('请先在安全设置里保存三道密保问题的答案');
      return resolve(false);
    }
    const body = HARMONY_QUESTIONS.map((q, i) =>
      `<div class="form-row"><label>${esc(q)}</label><input type="text" id="harmonySec${i}" autocomplete="off" placeholder="答对任意一题即可"></div>`).join('')
      + '<div class="hint">三题只需答对一题；答案不区分大小写与首尾空格。</div>';
    modal('密保校验', body, `<span class="spacer"></span><button class="btn" data-close id="harmonySecCancel">取消</button><button class="btn primary" id="harmonySecOk">校验并继续</button>`, true);
    const done = v => { closeModal(); resolve(v); };
    $('#harmonySecCancel').onclick = () => done(false);
    document.querySelector('.modal-close').onclick = () => done(false);
    $('#harmonySecOk').onclick = async () => {
      const answers = HARMONY_QUESTIONS.map((_, i) => $('#harmonySec' + i).value);
      try {
        const r = await api('/api/harmony/security-check', { method: 'POST', body: { answers } });
        if (!r.ok) return toast(r.notSet ? '还没有设置密保答案' : '三题都不正确');
        done(true);
      } catch (e) { toast(e.message); }
    };
    $('#harmonySec0').focus();
  });
}
/** 保存三道密保答案；留空=保留该题原答案。 */
async function saveHarmonyQa() {
  const answers = [0, 1, 2].map(i => String($('#harmonyQ' + i)?.value || ''));
  if (!answers.some(x => x.trim())) return toast('至少填写一道密保问题的答案');
  try {
    await api('/api/settings', { method: 'POST', body: { harmonySecurityAnswers: answers } });
    await bootstrap(true);
    [0, 1, 2].forEach(i => { const el = $('#harmonyQ' + i); if (el) el.value = ''; });
    toast('密保答案已保存；设置密码时三题答对任意一题即可');
  } catch (e) { toast(e.message); }
}
/** 密保校验通过后，设置数字 / 九宫格密码（两次输入一致）。 */
async function openHarmonyPasswordSetup() {
  if (!state.boot?.settings?.harmonySecuritySet) return toast('请先在安全设置里保存密保答案');
  if (!await askHarmonySecurity()) return;
  const type = $('#harmonyPassType')?.value === 'gesture' ? 'gesture' : 'pin';
  return new Promise(resolve => {
    const body = type === 'gesture'
      ? `<div class="hint" style="margin:0 0 10px">画两次同样的手势，至少连接 4 个点</div>
         ${gesturePadHtml('harmonySetGesture1')}<div class="hint">再画一次确认</div>${gesturePadHtml('harmonySetGesture2')}`
      : `<div class="form-row"><label>数字密码</label><input type="password" inputmode="numeric" id="harmonySetPin1" maxlength="12" autocomplete="off"></div>
         <div class="form-row"><label>确认密码</label><input type="password" inputmode="numeric" id="harmonySetPin2" maxlength="12" autocomplete="off"></div>
         <div class="hint">4–12 位数字</div>`;
    modal('设置和谐模式密码', body,
      `<span class="spacer"></span><button class="btn" data-close id="harmonySetCancel">取消</button><button class="btn primary" id="harmonySetOk">保存密码</button>`, true);
    const pads = type === 'gesture' ? [initGesturePad($('#harmonySetGesture1')), initGesturePad($('#harmonySetGesture2'))] : [];
    const cancel = () => { pads.forEach(p => p.destroy()); closeModal(); resolve(false); };
    $('#harmonySetCancel').onclick = cancel;
    document.querySelector('.modal-close').onclick = cancel;
    $('#harmonySetOk').onclick = async () => {
      const a = type === 'gesture' ? pads[0].value() : ($('#harmonySetPin1').value || '');
      const b = type === 'gesture' ? pads[1].value() : ($('#harmonySetPin2').value || '');
      const v = normalizeHarmonyInput(a, type);
      if (!v) return toast(type === 'gesture' ? '请画出至少 4 个点' : '请输入 4–12 位数字');
      if (v !== normalizeHarmonyInput(b, type)) return toast(type === 'gesture' ? '两次手势不一致' : '两次密码不一致');
      pads.forEach(p => p.destroy()); closeModal();
      try {
        await api('/api/settings', { method: 'POST', body: { harmonyPassType: type, harmonyPass: v } });
        await bootstrap(true);
        toast(type === 'gesture' ? '手势密码已设置' : '数字密码已设置');
        resolve(true);
      } catch (e) { toast(e.message); resolve(false); }
    };
  });
}
async function clearHarmonyPassword() {
  const ok = await askConfirm('清除和谐模式密码',
    '清除后进/出和谐模式不再需要密码，密保答案仍保留。', '确认清除');
  if (!ok) return;
  try {
    await api('/api/settings', { method: 'POST', body: { clearHarmonyPass: true } });
    if (state.harmony) { state.harmony = false; applyHarmony(); }
    await bootstrap(true);
    toast('和谐模式密码已清除');
  } catch (e) { toast(e.message); }
}
function coverClass(c) {
  const s = coverState(c);
  return `cover-r${s.rot}${s.mirror ? ' cover-mirror' : ''}`;
}
function coverStyle(c) {
  const s = coverState(c);
  return `--cov-rot:${s.rot}deg;--cov-flip:${s.mirror ? -1 : 1}`;
}
/** 详情页分类标签默认铺开的数量：约 2–3 行，超出才折叠（合集仍全部铺开）。 */
const DETAIL_TAGS_SHOWN = 24;
/**
 * 搜索框里显示的文字：标签视图显示标签本身，其它视图显示搜索词。
 * 点标签后看起来与手动输入这个词搜索完全一样；实际过滤仍由 tag / tagField 决定。
 */
function searchBoxText() {
  return state.view === 'tag' ? (state.tag || '') : (state.q || '');
}
function syncSearchBox() {
  const si = $('#searchInput');
  if (!si) return;
  const v = searchBoxText();
  if (si.value !== v) si.value = v;
}
/** 把字段编进 hash：#tag/characters|娜美；旧 hash #tag/娜美 仍按分类标签解析。 */
function tagHashValue() {
  const f = state.tagField || 'tags';
  return f === 'tags' ? state.tag : f + '|' + state.tag;
}
function parseTagHash(arg) {
  const raw = decodeURIComponent(arg || '');
  const sep = raw.indexOf('|');
  const f = sep >= 0 ? raw.slice(0, sep) : '';
  return TAG_FIELDS.includes(f)
    ? { tagField: f, tag: raw.slice(sep + 1) }
    : { tagField: 'tags', tag: raw };
}

/* ---------------- bootstrap / navigation ---------------- */
async function bootstrap(keepScroll = false) {
  // 设置页保存后要整页重渲染（列数、选项都要跟着变），但滚动位置得留在原处，
  // 否则正在调代理或站点地址时会突然被弹回页首。
  const keep = keepScroll ? ($('#content')?.scrollTop || 0) : 0;
  state.boot = await api('/api/bootstrap');
  // 只在首次加载按「默认打开」决定；之后用户在顶栏切过态，不被 bootstrap 反复重置。
  if (state.harmony === null) state.harmony = !!state.boot.settings.harmonyDefaultOn;
  applyHarmony();
  const name = state.boot.user.name || '本地用户';
  $('#avatar').textContent = name.slice(0, 1).toUpperCase();
  applyPerRow(); applyHash(true); renderNav(); renderTags();
  await render();
  if (keep) {
    const c = $('#content');
    if (c) {
      c.scrollTop = keep;
      // 图片/字体陆续就位时高度会变，再补两次校正，避免停在半截。
      requestAnimationFrame(() => { c.scrollTop = keep; });
      setTimeout(() => { if (c.scrollTop < keep) c.scrollTop = keep; }, 120);
    }
  }
}
function applyHash(keepPage = false) {
  const [v, arg] = location.hash.replace(/^#/, '').split('/');
  if (!['home', 'library', 'favorites', 'bookmarks', 'profile', 'settings', 'tag', 'detail', 'recycle', 'folder', 'collection', 'failed', 'history', 'search'].includes(v)) return;
  // 从详情回到列表时保留原页码；hash 变化时回到第 1 页；仅刷新数据(keepPage)不动页码
  const fromDetail = state.view === 'detail' && v !== 'detail';
  if (!fromDetail && v !== 'detail' && !keepPage) state.page = 1;
  // 直接改 hash / 冷启动恢复进详情时，也记下来源，保证「返回上一页」有落点。
  if (v === 'detail') {
    const id = arg || '';
    if (state.view !== 'detail' || state.comicId !== id) pushBack();
  } else if (state.view === 'detail') {
    const source = state.backStack.pop();
    state.restoreScroll = source?.scrollTop || 0;
  }
  Object.assign(state, { view: v, comicId: '', tag: '', tagField: 'tags', folderPath: '', collectionId: '', q: '' });
  if (v === 'tag') Object.assign(state, parseTagHash(arg));
  if (v === 'detail') state.comicId = arg || '';
  if (v === 'search') state.q = decodeURIComponent(arg || '');
  if (v === 'folder') state.folderPath = decodeURIComponent(arg || '');
  if (v === 'collection') state.collectionId = arg || '';
  syncSearchBox();
}
/** 记录一次「前进」导航之前的界面状态，含列表滚动位置，供「返回上一页」逐级回退。 */
function captureBack() {
  return {
    view: state.view, comicId: state.comicId, tag: state.tag, tagField: state.tagField, q: state.q, sort: state.sort,
    folderPath: state.folderPath, collectionId: state.collectionId, page: state.page, scrollTop: $('#content').scrollTop
  };
}
function pushBack() {
  state.backStack.push(captureBack());
  if (state.backStack.length > 30) state.backStack.shift();
}
/** 「返回上一页」：回到浏览历史里的上一个界面（含搜索词、排序、分组、页码与滚动位置）。 */
function goBack() {
  const b = state.backStack.pop();
  if (!b) return go('home', {}, true);
  state.restoreScroll = b.scrollTop || 0;
  return go(b.view, {
    comicId: b.comicId || '', tag: b.tag, tagField: b.tagField || 'tags', q: b.q, sort: b.sort,
    folderPath: b.folderPath, collectionId: b.collectionId, page: b.page || 1
  }, true);
}
/** 返回条上标注「上一页」是什么，方便确认要回哪儿。 */
function backLabel(b) {
  if (!b) return '';
  if (b.view === 'detail') return '作品详情';
  if (b.view === 'tag') return '搜索结果 · 搜索「' + (b.tag || '') + '」';
  if (b.view === 'folder') return pathName(b.folderPath) || '书库';
  if (b.view === 'collection') return state.boot?.collections?.find(c => c.id === b.collectionId)?.name || '收藏夹';
  const m = { home: '首页', library: '本地库', favorites: '收藏夹', search: '搜索结果', history: '阅读历史', profile: '个人', settings: '设置', recycle: '回收站', bookmarks: '书签', failed: '抓取失败库' };
  const base = m[b.view] || '';
  return b.q ? base + ' · 搜索「' + b.q + '」' : base;
}
/* ---------------- 推荐阅读链：嵌套返回与一次性「返回刚才阅读」提示 ---------------- */
let recReturnTimer = null;
function clearRecReturn() {
  state.recReturn = null;
  if (recReturnTimer) { clearTimeout(recReturnTimer); recReturnTimer = null; }
  document.querySelector('#recReturnHint')?.remove();
}
function offerRecReturn(info) {
  clearRecReturn();
  state.recReturn = info;
  recReturnTimer = setTimeout(clearRecReturn, 12000); // 无视提示也会自动消失
}
/** 切到某部作品详情（不走 go()：绕开书评草稿守卫）。
 *  若当前正停在另一部作品的详情上（例如从推荐里读完回来），记下来源，
 *  这样详情页唯一的「返回」还能回到上一本。 */
function showRecDetail(id) {
  clearRecReturn();
  discardDetailDraft();
  state.leavingDetailGuard = null;
  if (state.view === 'detail' && state.comicId && state.comicId !== id) pushBack();
  Object.assign(state, { view: 'detail', comicId: id, tag: '', folderPath: '', collectionId: '', q: '', page: 1 });
  state.restoreScroll = 0;
  updateHash(); renderNav(); render();
}
/** 从相似推荐卡片进入阅读：退出时落到被阅读作品的详情。 */
async function openRecommended(id) {
  state.recReading = { comicId: id };
  try {
    await openReader(id);
    if (!reader) state.recReading = null; // 失联 / 无页面：openReader 只提示不抛错，回滚这次跳转
  } catch (e) {
    state.recReading = null;
    toast(e.message);
  }
}
/** 清掉本次进详情留下的临时状态：未发表的书评草稿。
 *  必须连 DOM 里的 textarea 一起清空：render() 会从 DOM 收拢草稿，
 *  只清 state 的话，紧接着的重绘又会把旧文字收回来（串到下一部作品 / 已发表却提示未发表）。 */
function discardDetailDraft() {
  const box = $('#reviewText');
  if (box) box.value = '';
  state.reviewDraft = '';
  state.reviewDraftFor = '';
}
/** 离开详情前的守卫：草稿没发表就先问用户，取消则留在原页。 */
async function confirmLeaveDetail() {
  if (state.view !== 'detail') return true;
  if (state.leavingDetailGuard) return state.leavingDetailGuard;
  const box = $('#reviewText');
  const draft = (box ? box.value : (state.reviewDraft || '')).trim();
  if (!draft) return true;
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
  const h = ['tag', 'detail', 'folder', 'collection', 'search'].includes(v)
    ? '#' + v + '/' + encodeURIComponent(v === 'tag' ? tagHashValue() : v === 'detail' ? state.comicId : v === 'folder' ? state.folderPath : v === 'collection' ? state.collectionId : state.q)
    : '#' + v;
  if (location.hash !== h) history.replaceState(null, '', h);
}
/** 列表视图的进度键：同一种视图下不同书库/标签/收藏夹各自记住页码。 */
function viewKey(v = state.view) {
  const q = state.q ? ':' + state.q : '';
  if (v === 'folder') return 'folder:' + state.folderPath;
  if (v === 'collection') return 'collection:' + state.collectionId;
  if (v === 'tag') return 'tag:' + (state.tagField || 'tags') + ':' + state.tag;
  if (v === 'favorites') return 'favorites' + q;
  if (v === 'library') return 'library' + q;
  if (v === 'search') return 'search:' + state.q;
  return v + q;
}
/** 目标界面是否就是当前界面：用来挡掉「连点两次首页 / 连点两次同一个书库」这类重复导航。
 *  重复导航既不压历史栈（否则顶部会冒出「返回上一页」），也不重绘。 */
function isSameView(view, extra = {}) {
  if (state.view !== view) return false;
  const eq = (a, b) => String(a ?? '') === String(b ?? '');
  if (view === 'detail') return eq(extra.comicId, state.comicId);
  if (view === 'folder') return eq(extra.folderPath, state.folderPath);
  if (view === 'collection') return eq(extra.collectionId, state.collectionId);
  if (view === 'tag') return eq(extra.tag, state.tag) && eq(extra.tagField || 'tags', state.tagField || 'tags');
  if (view === 'search') return eq(extra.q, state.q);
  // 其余单页（首页/本地库/收藏夹/设置/回收站…）同视图即同页；带 q 时按关键词区分。
  return eq(extra.q, state.q);
}
/** 历史栈里的一页是否就是「这次要去的界面」：用于识别「绕回访问过的界面」。 */
function backSame(b, view, extra = {}) {
  if (!b || b.view !== view) return false;
  const eq = (a, c) => String(a ?? '') === String(c ?? '');
  if (view === 'detail') return eq(b.comicId, extra.comicId);
  if (view === 'folder') return eq(b.folderPath, extra.folderPath);
  if (view === 'collection') return eq(b.collectionId, extra.collectionId);
  if (view === 'tag') return eq(b.tag, extra.tag) && eq(b.tagField || 'tags', extra.tagField || 'tags');
  return eq(b.q, extra.q);
}
async function go(view, extra = {}, noHistory = false) {
  const prev = state.view;
  clearRecReturn(); // 任何新的导航都撤销上一次的「返回刚才阅读」的提示
  // 已经在目标界面上（比如连点两次「首页」）：直接什么都不做，别往历史栈里塞重复项。
  if (!noHistory && isSameView(view, extra)) return;
  if (prev === 'detail' && view !== 'detail' && state.recLast) {
    // 刚在推荐里读过一本又跳去别的界面：给一次「返回刚才阅读」的机会，随后清掉。
    offerRecReturn(state.recLast);
    state.recLast = null;
  }
  if (prev === 'detail' && (view !== 'detail' || (extra.comicId && extra.comicId !== state.comicId)) && !(await confirmLeaveDetail())) return;
  if (prev === 'settings' && view !== 'settings' && !(await confirmLeaveSettings())) return;
  if (pagedView() && prev !== view) state.pageMemory[viewKey(prev)] = state.page;
  if (!noHistory) {
    // 目标是历史里访问过的界面（典型：首页 → 作品 A → 导航回首页 → 再点 A）：
    // 把中间绕的圈直接丢掉，否则「返回」会在同一部作品与首页之间来回跳、要点好几次才退干净。
    // 只查栈底之外（i > 0）—— 栈底是最初落地的界面，顺着导航回它仍应保留「返回上一页」。
    let hit = -1;
    for (let i = state.backStack.length - 1; i > 0; i--) {
      if (backSame(state.backStack[i], view, extra)) { hit = i; break; }
    }
    if (hit > 0) state.backStack.length = hit;
    else pushBack(); // 每次「前进」导航把当前页面压栈；「返回上一页」(noHistory) 不再重复记录
  }
  // 详情阶段保留来源列表的页码，返回（含浏览器后退）时能回到原来那一页
  if (view !== 'detail' && !('page' in extra)) state.page = 1;
  // 搜索关键词只属于「搜索结果」：主动切到别的界面就清掉，
  // 否则页头会一直挂着「关键词「xx」」，旧关键词还会被带进新页面的过滤条件。
  // 返回上一页 / 恢复来源时 extra 会显式带 q，这里不清。
  if (!('q' in extra)) state.q = '';
  const { _noNest, ...rest } = extra;
  Object.assign(state, { view, comicId: '', tag: '', tagField: 'tags', folderPath: '', collectionId: '', ...rest });
  // 搜索框里的文字始终跟随当前界面：切页清空、标签页显示标签本身、返回时回填搜索词。
  syncSearchBox();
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
/** 连点两次左栏「首页」＝清空所有浏览页：导航栈、页码记忆、一次性提示全部归零，回到干净首页。
 *  只清界面浏览状态，不动作品数据、阅读历史（阅读记录）与磁盘文件。 */
function clearBrowsePages() {
  const n = state.backStack.length;
  state.backStack = [];
  state.pageMemory = {};
  state.pendingResume = null;
  state.restoreScroll = $('#content').scrollTop; // 重绘后停在原处，别把人弹回页首
  clearRecReturn();
  return n;
}
async function navHome() {
  if (state.view !== 'home') return go('home'); // 第一次点击：照常前进导航并压栈
  const n = clearBrowsePages();                 // 第二次点击：清空浏览页
  syncSearchBox();
  await render();                               // 顶部「返回上一页」条随重绘消失
  toast(n ? `已清空 ${n} 个浏览页` : '浏览页已是空的');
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
    // 检视库数量随移入/移回/删除实时变化，读 stats 而非 boot 快照里缓存的 count。
    const count = f.isDuplicates && Number.isFinite(b.stats.dupCount) ? b.stats.dupCount : f.count;
    return `<button class="nav-item ${top ? 'nav-topfolder' : 'nav-sub'} ${state.view === 'folder' && state.folderPath === f.path ? 'active' : ''}" data-folder="${esc(f.path)}" data-navfolder="${esc(f.path)}" data-navlevel="${lv}" title="${esc(f.path)} · 长按 0.1 秒拖动调整顺序/层级 · 右键查看属性">${ic.folder}<span>${esc(f.name)}</span>${top ? '<span class="lvl-tag">一级</span>' : ''}<span class="badge">${count}</span></button>`;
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
    `<button class="nav-item" data-view="history">${ic.clock}<span>阅读历史</span></button>` +
    `<button class="nav-item" data-view="failed">${ic.folder}<span>抓取失败库</span>${failedCount ? `<span class="badge">${failedCount}</span>` : ''}</button>` +
    `<button class="nav-item" data-view="recycle">${ic.trash}<span>回收站</span>${recycleCount ? `<span class="badge">${recycleCount}</span>` : ''}</button>`;
  document.querySelectorAll('.nav-item[data-view]').forEach(el => el.classList.toggle('active', el.dataset.view === state.view));
}
function renderTags() {
  const tags = visibleMeta(state.boot?.shelfTags, 'tags');
  // 内置「合集」入口：所有合集在读时派生出这个标签，按 tags 字段筛即可一次列出全部合集。
  const bundleActive = state.view === 'tag' && (state.tagField || 'tags') === 'tags' && state.tag === '合集';
  const builtin = `<span class="tag-chip tag-builtin ${bundleActive ? 'active' : ''}" data-tag="合集" data-tagfield="tags" title="所有合集">合集</span>`;
  const userTags = tags.map(t => `<span class="tag-chip ${state.view === 'tag' && (state.tagField || 'tags') === 'shelfTags' && state.tag === t ? 'active' : ''}" data-tag="${esc(t)}">${esc(t)}<span class="x" data-del="${esc(t)}">×</span></span>`).join('');
  $('#tagList').innerHTML = builtin + userTags;
}

/** 每行本数决定列数与封面大小：列数少 → 卡片宽 → 封面按比例放大。 */
function applyPerRow() {
  const n = Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
  document.documentElement.style.setProperty('--cols', n);
}
/* ---------------- 列表分页 ---------------- */
/** 所有列表视图都有页数功能：网格走后端分页，书签 / 回收站前端按同容量切片。 */
const PAGED_VIEWS = ['library', 'favorites', 'collection', 'folder', 'tag', 'search', 'bookmarks', 'recycle', 'failed', 'history'];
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
  clearRecReturn(); // 翻页也算「继续其他操作」，撤销一次性提示
  const p = Math.max(1, Math.min(Number(n) || 1, state.pages || 1));
  if (p === state.page) return;
  state.page = p; state.restoreScroll = 0;
  // 批量操作按页进行，翻页时清空选择，避免选中不可见卡片
  if (state.selectMode) state.selected.clear();
  closeMenus(); $('#content').scrollTop = 0;
  return render();
}
/** 首页每行本数：与后端 /api/home 共用同一钳制规则。 */
function homePerRow() {
  return Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
}
/** 随机推荐只显示一行；换一批时按这个数量重抽候选池。 */
function homeRandomCount() { return homePerRow(); }
/** 最近添加当前应该显示的条数：初始四行，每次「查看更多」加两行。 */
function homeRecentCount() { return homePerRow() * state.homeRecentRows; }
/** 首页数据每次都读，但随机推荐只在显式刷新时更换。 */
async function loadHome() {
  // 随机池只在「刷新 / 换一批」时重新抽取；其余时候按缓存的 id 顺序取回，自动剔除失联作品
  const keepPool = !state.randomRefresh && state.randomPoolIds?.length;
  const params = new URLSearchParams({ recent: String(homeRecentCount()), random: String(homeRandomCount()) });
  if (keepPool) params.set('pool', state.randomPoolIds.join(','));
  const h = await api('/api/home?' + params);
  state.randomPoolIds = h.random.map(c => c.id);
  h.random = h.random.slice(0, homeRandomCount());
  state.home = h; state.randomRefresh = false;
}
let renderToken = 0;
async function render() {
  const token = ++renderToken;
  const fresh = () => token === renderToken; // 快速切换时丢弃过期的异步结果
  const sc = state.restoreScroll || 0;
  state.restoreScroll = 0;
  // 重绘会替换整块 DOM：只从「当前这部作品」的 textarea 收拢草稿，避免切标签时丢字。
  // reviewDraftFor 记录当前 DOM 属于哪部作品；换作品 / 发表 / 确认离开时会被清掉，
  // 否则旧文字会被重新收回 state，串到下一部作品或造成「已发表却提示未发表」。
  const draftBox = $('#reviewText');
  if (draftBox && state.view === 'detail' && state.reviewDraftFor === state.comicId) {
    state.reviewDraft = draftBox.value;
  }
  const v = state.view;
  const content = $('#content');
  // 离开详情页时丢弃编辑草稿：只有点「保存修改」才落盘。
  if (v !== 'detail' && state.detailEditing) {
    state.detailEditing = false; state.detailEditId = null; state.detailDraft = null; state.detailPicked = null;
  }
  if (v !== 'settings' && hotkeyCapture) hotkeyCapture = null; // 离开设置页取消录入
  if (v !== 'reader') closeReader();
  if (['recycle', 'bookmarks', 'detail'].includes(v) && state.selectMode) { state.selectMode = false; state.selected.clear(); }
  // 失败库的选择只对失败库有效：离开这一栏就退出，避免把别的列表也画成可勾选、并弹出失败库操作栏。
  if (state.selectMode && state.selectKind === 'failed' && v !== 'failed') { state.selectMode = false; state.selected.clear(); }
  try {
    if (v === 'home') { await loadHome(); if (!fresh()) return; content.innerHTML = viewHome(); }
    else if (v === 'recycle') { state.recycle = await api('/api/recycle'); if (!fresh()) return; setListPage(state.recycle?.items?.length || 0); content.innerHTML = viewRecycle(); }
    else if (v === 'bookmarks') { state.bookmarks = await api('/api/bookmarks'); if (!fresh()) return; setListPage(state.bookmarks?.items?.length || 0); content.innerHTML = viewBookmarks(); }
    else if (v === 'history') {
      const r = await api('/api/history');
      if (!fresh()) return;
      state.comics = r.items || []; state.total = r.items?.length || 0;
      setListPage(state.total);
      content.innerHTML = viewGrid();
    }
    else if (v === 'failed') {
      const r = await api('/api/failed/list');
      if (!fresh()) return;
      state.failed = r; setListPage(r.items.length);
      // 左栏徽标读的是启动时的 boot 快照；进失败库时用实时数量校正一次。
      if (state.boot?.stats && state.boot.stats.failedCount !== r.count) {
        state.boot.stats.failedCount = r.count; renderNav();
      }
      state.failedReasons = new Map(r.items.map(it => [it.id, it.reason]));
      state.comics = r.items.slice((state.page - 1) * pageCapacity(), state.page * pageCapacity());
      state.total = r.items.length;
      content.innerHTML = viewGrid();
    }
    else if (v === 'detail') {
      if (state.recommendFor !== state.comicId) state.recommendFor = state.comicId;
      const url = '/api/comics/' + encodeURIComponent(state.comicId);
      const [detail] = await Promise.all([api(url)]);
      if (!fresh()) return;
      // 合集成员不在书库单独显示：除「从合集详情点分册」外，任何入口进到成员详情，
      // 都统一改弹它所属合集的主作品页（由合集页提供分册选择，不再单独暴露成员）。
      const fromBundle = !!state.fromBundle;
      delete state.fromBundle;
      if (detail.bundleInfo?.id && !fromBundle) {
        // 用 noHistory 替换当前条目，避免返回时又落回成员详情形成循环。
        return go('detail', { comicId: detail.bundleInfo.id }, true);
      }
      // 没有已发表书评的旧分数一律清掉：既是「未发表不算分」，也防止继续留在高分榜。
      if (detail.rating > 0 && !(detail.reviews || []).length) {
        await api(url + '/rate', { method: 'POST', body: { score: 0 } });
        if (!fresh()) return;
        detail.rating = 0;
      }
      // 推荐按作品缓存批号：只有首次进入该作品才取候选池建批，重进复用同一批不被刷掉。
      const recEntry = await prepareRec(state.comicId);
      if (!fresh()) return;
      state.detail = detail;
      state.recommend = { items: recEntry.items, total: recEntry.pool.length, fallback: !!recEntry.fallback };
      content.innerHTML = viewDetail();
      state.reviewDraftFor = state.comicId; // 这份 DOM（含 textarea）属于当前作品
    }
    else if (v === 'profile' || v === 'settings') {
      state.profile = await api('/api/profile'); if (!fresh()) return;
      content.innerHTML = v === 'profile' ? viewProfile() : viewSettings();
      if (v === 'settings') { paintColorPicker(); refreshBatchStatus(); refreshDupStatus(); refreshProxyStatus(); refreshBrowserStatus(); fillJmAccount(); }
    }
    else {
      const params = new URLSearchParams({ sort: state.sort });
      if (state.q) params.set('q', state.q);
      if (v === 'favorites') params.set('favorite', 'true');
      if (v === 'collection') params.set('collection', state.collectionId);
      if (v === 'folder') params.set('folder', state.folderPath);
      if (v === 'tag') { params.set('tag', state.tag); params.set('tagMode', 'comic'); params.set('tagField', state.tagField || 'tags'); }
      if (pagedView()) { params.set('page', state.page); params.set('limit', pageCapacity()); params.set('cols', pageCols()); }
      const dupFolder = v === 'folder' && !!(state.boot?.folders || []).find(f => f.isDuplicates && f.path === state.folderPath);
      const [r, dupData] = await Promise.all([
        api('/api/comics?' + params),
        dupFolder ? api('/api/duplicates/list').catch(() => ({ items: [] })) : Promise.resolve(null)
      ]);
      if (!fresh()) return;
      state.comics = r.items; state.total = r.total;
      state.failedCount = r.failedCount || 0;
      state.pages = r.pages || 1; state.page = r.page || (pagedView() ? state.page : 1);
      if (dupFolder) {
        state.dupInfo = new Map();
        for (const it of (dupData?.items || [])) if (it.keeper) state.dupInfo.set(it.id, it.keeper);
      }
      content.innerHTML = viewGrid();
    }
  } catch (e) { if (!fresh()) return; content.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`; }
  const globalRefresh = $('#refreshBtn');
  if (globalRefresh) globalRefresh.title = state.view === 'detail'
    ? '仅刷新当前作品的数据（阅读进度、收藏、标签等）'
    : '重新扫描所有书库并更新作品';
  content.scrollTop = sc;
  // 图片会陆续加载，晚一帧再校正一次，确保回到原来的滚动位置
  if (sc) requestAnimationFrame(() => { if ($('#content').scrollTop < sc) $('#content').scrollTop = sc; });
  $('#content').classList.toggle('select-mode', state.selectMode);
  $('#manageBtn').classList.toggle('active-mode', state.selectMode && state.selectKind === 'delete');
  $('#moveBtn').classList.toggle('active-mode', state.selectMode && state.selectKind === 'move');
  if (state.selectMode) content.insertAdjacentHTML('afterbegin',
    state.selectKind === 'move' ? moveBar() : state.selectKind === 'failed' ? failedSelectBar() : deleteBar());
  if (v === 'settings') applySettingsCategory();
  setupCoverLoading();
  setupRecommendCarousel();
  setupBundleCarousel();
  adaptWideCover();
  setupDetailEdit();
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
  // 通用「返回上一页」：除详情页（已有自己的返回按钮）外，只要历史里还有上一页就给入口；
  // 标签搜索等空结果页也能靠它回到刚才的作品详情。
  if (state.view !== 'detail' && state.backStack.length) {
    content.insertAdjacentHTML('afterbegin', `<div class="nav-back"><button class="nav-back-btn" data-back title="快捷键 Alt + ←">‹ 返回上一页</button><span class="nav-back-prev">${esc(backLabel(state.backStack.at(-1)))}</span></div>`);
  }
  // 跳去其他书库后的一次性提示：可返回刚才阅读的那本推荐漫画详情
  const rr = state.recReturn;
  if (rr) {
    content.insertAdjacentHTML('afterbegin', `<div class="rec-return-hint" id="recReturnHint">
      <span>刚才阅读《<b>${esc(rr.title || '该作品')}</b>》${rr.page ? `，读到第 ${rr.page + 1} 页` : ''}。是否返回刚才阅读的页面？</span>
      <button class="lnk" id="recReturnYes">返回</button><button class="lnk" id="recReturnNo">忽略</button></div>`);
  }
  renderTags();
}

function card(c, subText, subTitle, fromRec = false) {
  // 默认副标题只显示前几个 tag（超出的靠 CSS 单行省略），鼠标悬停可看完整列表。
  // 注意：调用处必须传明确的对象，不能用 list.map(card)——map 的第二参数是索引，
  // 会被当成 subText，把 tag 显示成 0、1、2…
  const tags = visibleMeta(c.tags, 'tags').filter(Boolean).map(String);
  const sub = subText === undefined ? (tags.length ? tags.slice(0, 4).join(' · ') : '') : subText;
  const tip = subTitle === undefined && subText === undefined ? tags.join(' · ') : subTitle;
  // 删除模式连失联作品（本地文件夹已不存在）也能选中，直接移除记录；移动模式只允许非失联的收藏作品
  const sel = state.selectMode && (state.selectKind === 'delete' || (c.favorite && !c.lost));
  // 相似推荐里的卡片走「推荐阅读」通道：退出后要落到被阅读作品的详情页，而不是原详情
  const attrs = sel ? `data-sel="${c.id}"` : (c.lost ? '' : `data-${fromRec ? 'recread' : 'read'}="${c.id}"`);
  // 合集封面：第一话在最上层，后面的封面逐张向右上露出一点边缘，像一摞书；
  // 全部绝对定位在 .card-cover 内，外层尺寸与普通卡片完全一致，不影响排版。
  const cover = c.lost ? '<div class="lost-cover"><span>关联漫画已失联</span></div>'
    : c.isBundle ? (() => {
      const imgs = (c.bundleCovers || []).slice(0, 5);
      if (!imgs.length) return '<div class="ph">合集</div>';
      return `<div class="bundle-stack">${imgs.map((src, i) =>
        `<img class="bundle-sheet sheet-${i}" decoding="async" data-src="${src}" alt="">`).join('')}
        <span class="bundle-badge">${c.bundleCount || imgs.length} 部</span></div>`;
    })()
    : (c.coverUrl ? `<img decoding="async" data-src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>');
  const controls = sel ? `<span class="select-dot ${state.selected.has(c.id) ? 'on' : ''}"></span>`
    : c.lost ? `<button class="card-detail" data-detail="${c.id}">详情</button>`
    : `<button class="card-fav ${c.favorite ? 'on' : ''}" data-fav="${c.id}" title="${c.favorite ? '取消收藏' : '收藏'}">${c.favorite ? '♥' : '♡'}</button>
      <button class="card-del" data-delcomic="${c.id}" title="删除作品">×</button>
      <button class="card-detail" data-detail="${c.id}">详情</button>`;
  return `<div class="card ${coverClass(c)} ${c.lost ? 'lost' : ''} ${c.isBundle ? 'bundle' : ''} ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''} ${c.harmonyExempt ? 'harmony-exempt' : ''}" style="${coverStyle(c)}" ${attrs}>
    <div class="card-cover">${cover}${controls}${c.inFailed ? '<span class="card-flag">抓取失败</span>' : ''}</div>
    <div class="card-title" title="${esc(c.fullTitle || c.title)}">${esc(c.title)}</div>
    ${c.altTitle ? `<div class="card-alt" title="${esc(c.altTitle)}">${esc(c.altTitle)}</div>` : ''}
    <div class="card-sub"${tip ? ` title="${esc(tip)}"` : ''}>${sub ? esc(sub) : '&nbsp;'}</div>
  </div>`;
}
/** 网格列数始终等于设置里的「每行本数」，作品数量不影响封面大小。
 *  单个卡片有最大宽度上限，防止每行本数很少时封面被拉得过大。 */
function gridOpen(id = '') {
  const per = homePerRow();
  return `<div class="grid"${id ? ` id="${id}"` : ''} style="--cols:${per};max-width:${per * 480 + (per - 1) * 20}px">`;
}
function section(title, list, extra = '', foot = '', gridId = '') {
  if (!list?.length) return '';
  return `<div class="section"><h2>${title}${extra}</h2>${gridOpen(gridId)}${list.map(c => card(c)).join('')}</div>${foot ? `<div class="section-foot"${gridId ? ` id="${gridId}Foot"` : ''}>${foot}</div>` : ''}</div>`;
}
/* 封面低并发懒加载：原生 loading="lazy" 在下滑时会一次放出几十个 /thumb 请求，
 * 而缺缓存的 /thumb 会在主进程同步解码大图生成 220px jpg，一批撞上就掉帧。
 * 改成「进入视口附近才排队、同时在途最多 3 张」，缩略图预热队列也有时间先生成好。 */
let coverQueue = [], coverActive = 0, coverObserver = null, coverInFlight = new Set();
const COVER_MAX_ACTIVE = 3;
const COVER_LOAD_TIMEOUT = 20000;
/** 释放一个在途名额；load / error / 超时 / 节点被重绘摘掉都会走到这里，靠 Set 保证只算一次。 */
function releaseCover(img) {
  if (!coverInFlight.delete(img)) return;
  coverActive = coverInFlight.size;
  pumpCovers();
}
function pumpCovers() {
  while (coverActive < COVER_MAX_ACTIVE && coverQueue.length) {
    const img = coverQueue.shift();
    if (!img.isConnected || !img.dataset.src) continue;
    const src = img.dataset.src;
    delete img.dataset.src;
    coverInFlight.add(img); coverActive = coverInFlight.size;
    let timer = 0;
    const done = () => { clearTimeout(timer); releaseCover(img); };
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
    timer = setTimeout(done, COVER_LOAD_TIMEOUT); // 缩略图卡住也不能把 3 个名额永久占住
    img.src = src;
  }
}
function setupCoverLoading(root = document) {
  // 重绘（阅读后 refreshDetail 重建详情）会把旧 img 从 DOM 里换掉，它们永远等不到 load/error。
  // 先把这些在途项释放，否则 3 个名额被永久占住，新页面所有封面都会白着。
  coverQueue = coverQueue.filter(img => img.isConnected); // 切页后旧的排队项直接丢掉
  for (const img of [...coverInFlight]) if (!img.isConnected) releaseCover(img);
  if (!coverObserver) {
    coverObserver = new IntersectionObserver(entries => {
      for (const en of entries) if (en.isIntersecting) {
        coverObserver.unobserve(en.target);
        coverQueue.push(en.target);
      }
      pumpCovers();
    }, { root: $('#content'), rootMargin: '400px 400px' }); // 相似推荐的横向轮播也提前预载
  }
  root.querySelectorAll('img[data-src]').forEach(img => coverObserver.observe(img));
  pumpCovers();
}
/** 入库时间标记：年份-月份.日期（addedAt 是 ISO UTC 串，按本地时区取年月日）。 */
function addedDateLabel(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}.${p(d.getDate())}`;
}
/** 「最近添加」右下角：最后一部作品的入库时间 + 每次多显示两行的「查看更多」。 */
function homeRecentFoot(h) {
  const stamp = addedDateLabel(h.newlyAdded.at(-1)?.addedAt);
  const hasMore = h.newlyAdded.length < (Number(h.recentTotal) || h.newlyAdded.length);
  return `${stamp ? `<span class="home-added-stamp" title="最后一部作品的入库时间">入库 ${esc(stamp)}</span>` : ''}
    ${hasMore ? '<button class="more home-more" id="homeMore" title="按入库顺序再显示两行">查看更多 ↓</button>' : ''}`;
}
function viewHome() {
  const h = state.home;
  const any = h.topRated.length + h.favorites.length + h.random.length + h.newlyAdded.length;
  if (!any) return `<div class="page-head"><h1>首页</h1></div><div class="empty"><span class="big">◫</span>书库还是空的<br>点击右上角「+ 添加」选择本地漫画文件夹</div>`;
  return `<div class="page-head"><h1>首页</h1><span class="sub">共 ${state.boot.stats.comics} 部作品 · ${state.boot.stats.pages} 页</span></div>` +
    section('推荐高分作品', h.topRated) + section('收藏作品', h.favorites) +
    section('随机推荐', h.random, '<button class="more" id="reroll">换一批 ↻</button>') +
    section('最近添加', h.newlyAdded, '', homeRecentFoot(h), 'homeRecentGrid');
}
/** 「查看更多」只把新增的两行追加到网格末尾，不整页重绘：
 *  已解码的封面、滚动位置和 content-visibility 的渲染状态都保留，首页越展开越不会重新卡一次。 */
async function appendHomeRecent() {
  state.homeRecentRows += 2;
  try {
    await loadHome();
    const grid = $('#homeRecentGrid'), foot = $('#homeRecentGridFoot');
    if (state.view !== 'home' || !grid || !foot) { // 结构已被别的重绘换掉：全量兜底
      state.restoreScroll = $('#content')?.scrollTop || 0;
      return render();
    }
    const more = state.home.newlyAdded.slice(grid.children.length).map(c => card(c)).join('');
    if (more) grid.insertAdjacentHTML('beforeend', more);
    foot.innerHTML = homeRecentFoot(state.home);
    setupCoverLoading(grid);
    // 卡片点击走全局事件委托，新插入的不用重新绑定
  } catch (e) {
    state.homeRecentRows -= 2; // 回滚行数，别让下次跳过两行
    toast('加载失败：' + (e.message || '未知错误'));
  }
}
function isDupFolder() {
  return state.view === 'folder' && !!(state.boot?.folders || []).find(f => f.isDuplicates && f.path === state.folderPath);
}
function isFailedFolder() {
  // 失败库是左栏的虚拟分类，不是磁盘上的书库；作品文件仍在原书库。
  return state.view === 'failed';
}
/** 阅读历史数量：与后端同规则，只认有限数并钳到 1–500。 */
function clampHistoryLimit(v) { const n = Number(v); return Number.isFinite(n) ? Math.max(1, Math.min(500, Math.round(n))) : 50; }
function historyCap() { return clampHistoryLimit(state.boot?.settings?.historyLimit); }
function viewGrid() {
  const dup = isDupFolder(), failed = isFailedFolder(), history = state.view === 'history';
  const titles = { library: '本地库', favorites: '收藏夹', search: '搜索结果', tag: '搜索结果', settings: '设置', failed: '抓取失败库', history: '阅读历史',
    folder: state.boot?.folders?.find(f => f.path === state.folderPath)?.name || pathName(state.folderPath),
    collection: state.boot?.collections?.find(c => c.id === state.collectionId)?.name || '收藏夹' };
  const sub = [];
  if (state.view === 'tag' && state.tag) sub.push('关键词「' + state.tag + '」');
  else if (state.q) sub.push('关键词「' + state.q + '」');
  sub.push(state.total + ' 部作品');
  // 搜索会把「抓取失败库」里的作品也算进来（否则搜编号会得到空结果）。这里说明有几部是失败件。
  const inSearch = !!state.q && !failed && !dup;
  if (inSearch && state.failedCount > 0) sub.push(`含 ${state.failedCount} 部抓取失败`);
  if (pagedView()) sub.push(`每页最多 ${pageCapacity()} 本（${pageCols()} 列 × ${pageRows()} 行）`);
  const body = state.comics.length
    ? `${gridOpen()}${state.comics.map(c => history ? historyCard(c) : failed ? failedCard(c) : dup ? dupCard(c) : card(c)).join('')}</div>`
    : `<div class="empty"><span class="big">◫</span>${failed ? '失败库是空的，没有抓取失败的作品' : history ? '还没有阅读记录<br>打开作品读上几页，这里就会自动记下最近读过的作品' : dup ? '检视库是空的，没有待比对的重复作品' : '没有找到作品<br>' + (state.view === 'library' ? '试试添加书库，或换个搜索词' : '换个条件试试')}${state.backStack.length ? '<div class="empty-back"><button class="btn small" data-back title="快捷键 Alt + ←">‹ 返回上一页</button><div class="hint" style="margin:8px 0 0">回到刚才浏览的界面</div></div>' : ''}</div>`;
  const tip = history
    ? `<div class="hint" style="margin:0 0 10px">最近读过的作品，按<b>最后阅读时间</b>倒序，最多保留 <b>${historyCap()} 本</b>（可在设置里调整）。点封面看详情可继续阅读；在详情里清空进度后，这本会自动从这里消失。</div>`
    : failed
    ? '<div class="hint" style="margin:0 0 10px">这里只是把批量抓取失败的作品<b>归到这一栏</b>，<b>文件仍在原来的书库位置</b>，没有移动。其中一部分可能是站点故障导致的误标。失败原因已写入 <b>data/抓取失败名单.txt</b>；修好站点地址后点「重抓失败作品」只重抓这一批（也可到「设置 → 批量抓取」把范围选成失败库），成功的会自动移出。确认不要的，点卡片右上角 <b>↩</b> 单部移出，或点「选择移出…」框选几部后一次移出；「全部移出失败栏」是把整库清掉，慎用。</div>'
    : dup
      ? '<div class="hint" style="margin:0 0 10px">这里存放的是从书库里<b>移动</b>出来的那一份实体文件夹（不是复制）。正主仍留在原书库，这里没有多占一份图片。点「对比」并排查看两个文件夹的页数、体积和封面差异，再决定保留哪一份；误判可「移回原书库」。</div>'
      : (state.view === 'favorites' || state.view === 'collection') && (state.boot?.collections || []).length > 1
        ? '<div class="hint" style="margin:0 0 10px">长按卡片约 0.1 秒后拖到左侧收藏夹即可移动；也可用右上角「移动」批量操作。</div>'
        : (inSearch && state.failedCount > 0)
          ? '<div class="hint" style="margin:0 0 10px">搜索结果里标着「抓取失败」的作品已归入抓取失败库，<b>文件仍在原书库位置</b>；点开详情可单独重抓，或到左栏「抓取失败库」批量重抓。</div>' : '';
  const actions = failed ? '<span class="spacer"></span><button class="btn small" id="failedRetryAll" title="只重抓失败库里的这一批作品，不会抓全库；建议先在设置里换好站点地址">重抓失败作品</button><button class="btn small" id="failedListBtn">打开失败名单</button><button class="btn small" id="failedRestoreAll" title="把失败库里所有作品都移出失败栏（文件本来就在原书库，不会移动）">全部移出失败栏</button><button class="btn small primary" id="failedSelect" title="框选或点选其中几部，只把选中的移出失败栏">选择移出…</button>' : '';
  return `<div class="page-head"><h1>${esc(titles[state.view] || '')}</h1><span class="sub">${esc(sub.join(' · '))}</span>${actions}</div>${tip}${body}${pager()}`;
}
/** 检视库卡片：显示重复理由与正主，提供并排对比与移回原书库。 */
function dupCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const keeper = state.dupInfo?.get?.(c.id);
  // 正主已失联/不存在：这份是唯一实体，不是待判重的重复，去掉「对比」按钮。
  const keeperGone = !keeper || keeper.exists === false;
  const compareBtn = keeperGone ? '' : `<button class="card-detail" data-dupcompare="${c.id}">对比</button>`;
  // 同名但其实是「第一部/第二部」不同分册：把这份与正主合成合集（需在比对弹窗确认）
  const bundleBtn = keeperGone ? '' : `<button class="card-bundle" data-dupbundle="${c.id}" title="与正主做成合集（不同分册）">合</button>`;
  const sub = keeperGone
    ? '<span class="dup-only">正主已失联 · 唯一实体，可移回或删除</span>'
    : `${c.duplicateReason ? '判重：' + esc(c.duplicateReason) : ''}${keeper?.title ? ' · 正主：' + esc(keeper.title) : ''}`;
  // 顶部「删除」按钮在检视库也要能用：卡片进入选择模式（data-sel），批量删除走 /api/duplicates/delete。
  const sel = state.selectMode && state.selectKind === 'delete';
  const controls = sel
    ? `<span class="select-dot ${state.selected.has(c.id) ? 'on' : ''}"></span>`
    : `${compareBtn}${bundleBtn}
      <button class="dup-del" data-dupdelete="${c.id}" title="删除这份（有实体移入回收站可还原，无实体只清记录）">×</button>
      <button class="card-del" data-duprestore="${c.id}" title="移回原书库">↩</button>`;
  return `<div class="card dup-card ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''}" ${sel ? `data-sel="${esc(c.id)}"` : ''}>
    <div class="card-cover">${cover}${controls}</div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(keeper?.title || '')}">${sub}</div>
  </div>`;
}
/** 失败库卡片：显示失败原因，提供详情与放回原书库；选择模式下换成勾选圈。 */
function failedCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const reason = state.failedReasons?.get?.(c.id) || '';
  const sel = state.selectMode && state.selectKind === 'failed';
  const controls = sel
    ? `<span class="select-dot ${state.selected.has(c.id) ? 'on' : ''}"></span>`
    : `<button class="card-detail" data-detail="${c.id}">详情</button>
      <button class="card-del" data-failedrestore="${c.id}" title="移出失败栏">↩</button>`;
  return `<div class="card dup-card failed-card ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''}" ${sel ? `data-sel="${c.id}"` : ''}>
    <div class="card-cover">${cover}${controls}</div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(reason)}">${esc(reason || '抓取失败')}</div>
  </div>`;
}
/** 阅读历史卡片：显示上次阅读时间与读到的页码。 */
function historyCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const when = c.lastRead ? String(c.lastRead).slice(0, 16).replace('T', ' ') : '';
  const page = Math.max(0, Number(c.progress) || 0) + 1;
  return `<div class="card dup-card history-card">
    <div class="card-cover">${cover}
      <button class="card-detail" data-detail="${c.id}">详情</button></div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(when)}">${esc(when || '读过')} · 读到第 ${page} 页</div>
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
    const done = () => { pendingConfirm = null; closeModal(); };
    // 正主已失联/不存在：这份是唯一实体，根本不是重复。不弹判重框、不给删除/改用它按钮，
    // 只引导移回原书库，避免用户误以为要判重、甚至把唯一一份删掉。
    if (!k.exists) {
      const aloneBody = `<div class="hint" style="margin:0 0 12px;line-height:1.9">
        原正主已<b>失联或不存在</b>，检视库里的这份「${esc(it.title || d.item.title || '')}」已经是<b>唯一的实体</b>，不再构成重复，无需比对判定。<br>
        请把它<b>移回原书库</b>正常阅读；移回后即从检视库移除，评分 / 书评 / 阅读进度都会保留。</div>
        <div class="cmp-wrap">${side(k, '正主（已失联）')}${side(it, '唯一实体')}</div>`;
      const aloneFoot = `<span class="spacer"></span><button class="btn" data-close>关闭</button><button class="btn primary" id="cmpRestore">移回原书库</button>`;
      modal('正主已失联 · 唯一实体', aloneBody, aloneFoot);
      pendingConfirm = done;
      $('#cmpRestore').onclick = async () => { done(); await restoreDupItem(id); };
      document.querySelector('.modal-close').onclick = done;
      return;
    }
    // 名字相同却可能是同一系列的不同分册（第一部/第二部）——提供「制作合集」，两部都保留为分册。
    const bundleBtn = k.id && it.id
      ? `<button class="btn" id="cmpBundle" title="它们是同一系列的不同分册（第一部/第二部），合并为一部作品的多册">制作合集</button>` : '';
    const foot = `<span class="spacer"></span><button class="btn" data-close>关闭</button>${bundleBtn}<button class="btn" id="cmpRestore">移回原书库</button><button class="btn warn-solid" id="cmpReplace">改用它（正主进回收站）</button><button class="btn danger-solid" id="cmpDelete">确认重复，删除移出件</button>`;
    modal('重复作品比对', body, foot);
    pendingConfirm = done;
    $('#cmpRestore').onclick = async () => { done(); await restoreDupItem(id); };
    $('#cmpReplace').onclick = async () => { done(); await replaceDupItem(id); };
    $('#cmpDelete').onclick = async () => { done(); await deleteDupItem(id); };
    if (bundleBtn) $('#cmpBundle').onclick = async () => { done(); await dupToBundle(id); };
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
/** 同名但其实是同一系列不同分册（第一部/第二部）：把检视库这份转正后与正主合成合集。 */
async function dupToBundle(id) {
  const yes = await askConfirm('做成合集（不同分册）',
    '<div style="font-size:13px;color:#666;line-height:1.9">这两部<b>名字虽然相同，其实是同一系列的不同分册</b>（第一部、第二部…）？<br>' +
    '确认后会把检视库这份<b>文件夹移回原书库</b>、清除重复标记，再与正主<b>合成一部合集</b>（合集成员自动共享标签）。<br>' +
    '<b>不会删除任何文件</b>。若正主已在某个合集里，这份会作为下一分册追加进去。</div>', '做成合集');
  if (!yes) return;
  try {
    const r = await api('/api/duplicates/to-bundle', { method: 'POST', body: { id } });
    const b = r.bundle || {};
    toast((r.appended ? '已追加为合集分册：' : '已合成合集：') + (b.title || '') + (r.restored?.length ? `（移回 ${r.restored.length} 部）` : ''));
    await bootstrap(); await render();
    if (b.id) go('detail', { comicId: b.id });
  } catch (e) { toast(e.message); }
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
/** 确认删除检视库里的这一份：有实体移入回收站（可还原），无实体的纯影子记录只清记录。
 *  正主已失联 / 唯一实体也允许删，但确认文案要说清后果，由用户自己拍板。 */
async function deleteDupItem(id) {
  const keeper = state.dupInfo?.get?.(id);
  const gone = !keeper || keeper.exists === false;
  const c = knownComic(id);
  const noEntity = !c || !c.path;
  const tip = noEntity
    ? '这条记录<b>没有对应的本地文件夹</b>（纯影子记录），删除只会移除软件内这条记录，<b>不改动磁盘</b>。'
    : gone
      ? '原正主已失联，这份已是<b>唯一实体</b>。删除后文件夹会移入<b>回收站</b>（可还原或彻底删除），评分 / 书评保留。'
      : '确认这是重复作品？检视库里的这份实体文件夹会移入<b>回收站</b>（可在回收站还原或彻底删除），并从检视库移除。<b>留在原书库的正主不受影响</b>。';
  const yes = await askConfirm('删除检视库作品',
    `<div style="font-size:13px;color:#666;line-height:1.9">要删除「${esc(c?.title || '')}」吗？<br>${tip}</div>`,
    noEntity ? '移除记录' : '移入回收站');
  if (!yes) return;
  try {
    const r = await api('/api/duplicates/delete', { method: 'POST', body: { ids: [id] } });
    const n = (r.deleted?.length || 0) + (r.removed?.length || 0);
    toast(n ? `已删除「${r.deleted?.[0]?.title || r.removed?.[0]?.title || ''}」` + (noEntity ? '（仅移除记录，未改动磁盘）' : '（可在回收站还原）')
      : '删除失败：' + (r.failed?.[0]?.error || '未知原因'));
    if (r.failed?.length) toast(`${r.failed.length} 部失败：` + r.failed.map(f => f.error).join('；'));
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
        : [it.pageCount + ' 页', it.rating ? '评分 ' + it.rating : '', it.reviews ? it.reviews + ' 条书评' : ''].filter(Boolean).join(' · '),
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
      <div class="review-item"><div class="rhead"><span>${esc(r.createdAt.slice(0, 10))}</span>
      <span class="chip click" data-detail="${r.comic.id}">${esc(r.comic.title)}</span></div><div class="rtext">${esc(r.text)}</div></div>`).join('') : '<div class="empty" style="padding:26px">还没有写过书评</div>'}</div>`;
}

/* ---------------- detail ---------------- */
function viewDetail() {
  const c = state.detail;
  const cov = coverState(c);
  const isBundle = !!c.isBundle;
  const editing = !!state.detailEditing;
  // 编辑模式草稿：作品名与封面宽度随「完成编辑」保存；标签沿用原 chip，勾选即时删除。
  if (editing && state.detailEditId !== c.id) {
    state.detailEditId = c.id;
    state.detailDraft = { width: Number(c.coverW) || 0, title: c.title || '' };
    state.detailPicked = { tags: new Set(), authors: new Set(), characters: new Set(), works: new Set() };
  }
  const draft = state.detailDraft || { width: 0 };
  // 封面宽度：编辑中跟随草稿，否则读作品已保存的值；0 表示用默认列宽。
  const savedW = Number(c.coverW) || 0;
  const effW = editing ? (Number(draft.width) || 0) : savedW;
  const widthStyle = effW ? `;--cov-w:${Math.max(160, Math.min(1200, effW))}px` : '';
  const tags = visibleMeta(c.tags, 'tags');
  // 合集标签是成员并集，可能很多：一律全部铺开、自然换行，不做折叠；普通作品默认铺 2–3 行。
  const shown = isBundle ? tags : (state.showAllTags ? tags : tags.slice(0, DETAIL_TAGS_SHOWN));
  // 带删除叉的标签：悬停放大后露出 ×，点 × 只从这部作品移除，不影响同标签的其他作品。
  const delChip = (t, kind) => `<span class="chip click" data-searchtag="${esc(t)}" data-kind="${kind}" title="${esc(t)}">${esc(t)}<span class="chip-del" data-deltag="${esc(t)}" data-delkind="${kind}" title="从这部作品删除">×</span></span>`;
  // 合集标签同样可编辑：✎ 改名 / × 删除都同步到合集内所有分册（有的改/删，没有的补上）。
  const bundleChip = (t, kind) => `<span class="chip click" data-searchtag="${esc(t)}" data-kind="${kind}" title="${esc(t)}">${esc(t)}<span class="chip-edit" data-bundleedit="${esc(t)}" data-delkind="${kind}" title="改名（合集内所有分册同步）">✎</span><span class="chip-del" data-bundledel="${esc(t)}" data-delkind="${kind}" title="从合集内所有分册删除">×</span></span>`;
  // 编辑模式：保持原来的 chip 外观，只是整颗可勾选（前面带方框），用来批量删除；不再有 × / ✎ / 搜索。
  const picked = (kind, t) => !!(state.detailPicked?.[kind]?.has(t));
  const pickChip = (t, kind) => `<button type="button" class="chip pick ${picked(kind, t) ? 'on' : ''}" data-picktag="${esc(t)}" data-pickfield="${kind}" title="选中后可批量删除「${esc(t)}」"><span class="pick-box">${picked(kind, t) ? '✓' : ''}</span>${esc(t)}</button>`;
  const chips = (arr, kind) => {
    const vals = visibleMeta(arr, kind);
    if (editing) return vals.map(t => pickChip(t, kind)).join(''); // 编辑态不铺 + 添加，专注批量删除
    return vals.map(t => isBundle ? bundleChip(t, kind) : delChip(t, kind)).join('') +
      `<span class="chip add" data-addfield="${kind}">+</span>`;
  };
  const pickedCount = editing && state.detailPicked
    ? Object.values(state.detailPicked).reduce((n, s) => n + s.size, 0) : 0;
  // 标题右侧的醒目收藏按键：一眼可见，点击可切换 / 选择收藏夹；失联且未收藏时禁用（后端不允许）。
  const favBtn = c.lost && !c.favorite
    ? `<button class="detail-fav" disabled title="失联作品无法收藏"><span class="heart">♡</span><span>收藏</span></button>`
    : `<button class="detail-fav ${c.favorite ? 'on' : ''}" data-fav="${esc(c.id)}" title="${c.favorite ? '点击取消收藏' : '点击收藏，可选择收藏夹'}"><span class="heart">${c.favorite ? '♥' : '♡'}</span><span>${c.favorite ? '已收藏' : '收藏'}</span></button>`;
  // 合集：分册横向大卡片，常驻在详情右栏顶部，点一张进入对应作品详情。
  const bundleItems = c.isBundle ? (c.bundleItems || []) : [];
  const bundlePart = c.isBundle ? `<div class="bundle-parts" id="bundleParts">
      <div class="bundle-parts-head">选择第几部（共 ${bundleItems.length} 部）<span class="hint">横向滑动查看，点封面进入</span></div>
      <div class="bundle-part-viewport" id="bundleViewport">${bundleItems.length ? bundleItems.map(m =>
        `<button class="bundle-part ${coverClass(m)} ${m.harmonyExempt ? 'harmony-exempt' : ''}" style="${coverStyle(m)}" data-bundlepart="${esc(m.id)}"><span class="bp-cover">${m.coverUrl ? `<img loading="lazy" src="${m.coverUrl}" alt="">` : '<span class="bp-ph">无封面</span>'}<span class="bp-no">${m.order}</span></span><span class="bp-text"><b>${esc(m.title)}</b><small>${m.pages || 0} 页${m.code ? ' · 禁漫号 ' + esc(m.code) : ''}</small></span></button>`).join('')
        : '<div class="hint" style="margin:8px 0">分册暂不可用，可在合集设置里编辑。</div>'}</div>
      ${bundleItems.length ? `<div class="bundle-nav" id="bundleNav" style="display:none">
        <button class="rec-arrow" id="bundlePrev" title="上一部">‹</button>
        <input type="range" class="rec-range" id="bundleRange" min="0" max="1" step="0.002" value="0" aria-label="分册进度">
        <button class="rec-arrow" id="bundleNext" title="下一部">›</button>
        <span class="rec-count" id="bundleCount"></span>
      </div>` : ''}
    </div>` : '';
  // 成员详情：显示所属合集，方便一键返回 / 看其他部。
  const inBundle = c.bundleInfo ? `<div class="bundle-member-bar">本作是合集「${esc(c.bundleInfo.title)}」的第 ${c.bundleInfo.order} / ${c.bundleInfo.total} 部
    <button class="btn small" data-bundlegoto="${esc(c.bundleInfo.id)}">打开合集</button></div>` : '';
  // 阅读进度：存的是 0-based 页索引，展示时 +1；合集 / 失联 / 无页数时不显示。
  const prog = Math.max(0, Number(c.progress) || 0);
  const progTotal = Number(c.pageCount) || 0;
  const hasProgress = !isBundle && !c.lost && prog > 0 && progTotal > 0;
  const progPct = hasProgress ? Math.min(100, Math.max(1, Math.round((prog + 1) / progTotal * 100))) : 0;
  const progressBlock = hasProgress ? `<div class="detail-progress">
      <div class="dp-line"><span>阅读进度</span><b>第 ${prog + 1} / ${progTotal} 页 · ${progPct}%</b></div>
      <div class="dp-track"><div class="dp-fill" style="width:${progPct}%"></div></div>
      <div class="dp-actions"><button class="btn small" data-readfrom0="${esc(c.id)}">从头开始</button>
        <button class="btn small" data-clearprogress="${esc(c.id)}">清空进度</button>
        ${c.lastRead ? `<span class="dp-last">上次阅读 ${esc(String(c.lastRead).slice(0, 10))}</span>` : ''}</div>
    </div>` : '';
  // 编辑模式开关：作品名、封面大小、标签都在这里统一处理；离开时不保存草稿。
  const editToggle = `<button type="button" class="detail-edit-title ${editing ? 'on' : ''}" id="detailEditToggle" title="${editing ? '退出编辑模式（放弃未保存的修改）' : '编辑作品名、封面大小与标签'}">${editing ? '✓ 完成编辑' : '✎ 编辑模式'}</button>`;
  // 编辑条：作品名与封面缩放点「完成编辑」保存；标签 chip 勾选后即时批量删除。
  const editBar = editing ? `<div class="detail-edit-bar">
      <b>编辑模式</b><span>改作品名 / 拖动封面右下角调整大小；点标签勾选，批量删除立即生效。</span>
      <button class="btn primary small" id="detailEditSave">完成编辑</button>
      <button class="btn small" id="detailEditCancel">放弃</button></div>` : '';
  // 作品名编辑框：单部作品可改，保存时同步重命名磁盘文件夹；合集名称仍在合集编辑里改。
  const titleEditor = editing && !isBundle ? `<div class="detail-title-editor">
      <label for="detailTitleInput">作品名</label>
      <input type="text" id="detailTitleInput" maxlength="120" value="${esc(draft.title ?? c.title)}" placeholder="作品名（保存时同步重命名文件夹）">
    </div>` : '';
  // 批量删除工具条：显示已选数量，提供全选/清空当前四类标签、删除选中。
  const pickBar = editing ? `<div class="detail-pick-bar">
      <span>已选 <b id="detailPickedCount">${pickedCount}</b> 个标签</span>
      <button class="btn small" id="detailPickAll">全选四类标签</button>
      <button class="btn small" id="detailPickNone">清空选择</button>
      <button class="btn danger small" id="detailPickDelete" ${pickedCount ? '' : 'disabled'}>删除选中</button></div>` : '';
  // 编辑模式下封面控制：滑块 / 数字 / 重置，与拖拽手柄实时同步。
  const coverEditor = editing ? `<div class="cover-resize-bar">
      <span>宽度</span><input type="range" id="coverWidthRange" min="160" max="1200" step="4" value="${effW || 340}">
      <input type="number" id="coverWidthNum" min="160" max="1200" value="${effW || 340}" aria-label="封面宽度（像素）"><span>px</span>
      <button type="button" class="cover-tool" id="coverWidthReset" title="恢复默认宽度">重置</button></div>` : '';
  const resizeHandle = editing ? '<span class="cover-resize-handle" id="coverResizeHandle" title="拖动调整封面大小（左右方向）">↔</span>' : '';
  // 详情页只留一个「返回」：统一走导航历史栈，栈顶是什么就回什么
  // （搜索/列表 → 回那个界面；从另一部作品跳过来 → 回上一本详情）。
  return `<button class="detail-back" data-back>‹ 返回</button>
  <div class="detail-head ${isBundle ? '' : 'single'}"><div class="detail-title" title="${esc(c.fullTitle || c.title)}">${esc(c.title)}
    ${c.altTitle ? `<div class="detail-alt-title">${esc(c.altTitle)}</div>` : ''}</div>
    <div class="detail-head-actions">${editToggle}${favBtn}</div></div>
  ${c.lost ? `<div class="lost-banner">关联漫画已失联：本地文件夹已移入回收站，评分与书评保留。可在左栏「回收站」一键还原，或彻底清空释放磁盘空间。</div>` : ''}
  ${inBundle}
  <div class="detail ${coverClass(c)}${c.isBundle ? ' has-bundle' : ''}${editing ? ' editing' : ''}${effW ? ' custom-w' : ''}${c.harmonyExempt ? ' harmony-exempt' : ''}" style="${coverStyle(c)}${widthStyle}">
    <div class="detail-cover">${c.lost ? '<div class="detail-lost">关联漫画已失联</div>'
      : c.isBundle ? (() => {
        const imgs = (c.bundleCovers || []).slice(0, 5);
        return imgs.length ? `<div class="bundle-stack detail-stack">${imgs.map((src, i) => `<img class="bundle-sheet sheet-${i}" src="${src}" alt="">`).join('')}<span class="bundle-badge">${c.bundleCount || imgs.length} 部</span></div>` : (c.coverUrl ? `<img src="${c.coverUrl}" alt="">` : '<div class="detail-nocover">无封面</div>');
      })()
      : (c.coverUrl ? `<img src="${c.coverUrl}" alt="">` : '<div class="detail-nocover">无封面</div>')}
      ${resizeHandle}
      <div class="cover-foot">${c.isBundle ? `${bundleItems.length} 部作品` : `${c.chapters?.length || 1} 个章节`} · 共 ${c.pageCount} 页
      <div class="chapter-list">${(c.chapters || []).map(ch => `<span class="chip click" data-chapter="${ch.start}">${esc(ch.name)} (${ch.count})</span>`).join('')}</div>
      <div class="cover-tools"><button type="button" class="cover-tool" data-coverrotate="${c.id}" title="顺时针旋转封面 90°（当前 ${cov.rot}°）">↻ 旋转</button><button type="button" class="cover-tool ${cov.mirror ? 'on' : ''}" data-covermirror="${c.id}" title="左右镜像封面（当前${cov.mirror ? '已' : '未'}镜像）">⇋ 镜像</button><span class="cover-state">${cov.rot}°${cov.mirror ? ' · 已镜像' : ''}</span></div>
      ${coverEditor}</div>
    </div>
    <div class="detail-info">
      ${editBar}${titleEditor}${pickBar}
      <div class="field"><label>禁漫号</label><div class="field-values"><span class="code-text">${esc(c.code || '—')}</span>
        ${isBundle || editing ? '' : '<span class="chip add" data-addfield="code">编辑</span>'}</div></div>
      <div class="field"><label>原作</label><div class="field-values">${chips(c.works, 'works')}</div></div>
      <div class="field"><label>登场人物</label><div class="field-values">${chips(c.characters, 'characters')}</div></div>
      <div class="field"><label>分类标签</label><div class="field-values">${editing
        ? chips(c.tags, 'tags')
        : isBundle ? tags.map(t => bundleChip(t, 'tags')).join('') + '<span class="chip add" data-addfield="tags">+</span>'
        : shown.map(t => delChip(t, 'tags')).join('') + '<span class="chip add" data-addfield="tags">+</span>'
          + (tags.length > DETAIL_TAGS_SHOWN ? `<button type="button" class="chip all" id="toggleTags">${state.showAllTags ? '收起' : '显示全部'}</button>` : '')}</div></div>
      <div class="field"><label>作者</label><div class="field-values">${chips(c.authors, 'authors')}</div></div>
      ${progressBlock}
      <div class="detail-actions">
        ${c.isBundle ? `<button class="btn primary" id="bundlePick" title="按合集编纂顺序从第 1 部读起，读完自动接下一部">顺序播放（共 ${bundleItems.length} 部）</button>
          <button class="btn" id="bundleEdit">编辑合集</button>
          <button class="btn danger" id="bundleDissolve">解散合集</button>`
        : c.lost ? '<button class="btn" disabled>无法阅读（已失联）</button>'
        : `<button class="btn primary" data-read="${c.id}">${hasProgress ? `继续阅读 · 第 ${prog + 1} 页` : '开始阅读'}</button>
          ${!c.inBundleId ? '<button class="btn" id="makeBundle">制作合集</button>' : ''}
          ${c.path ? `<button class="btn path-btn" id="openLocalPath" title="${esc(c.path)}">本地路径</button>` : ''}
          <button class="btn" id="fetchMeta" ${c.code ? '' : 'disabled'} title="${c.code ? '根据禁漫号从禁漫天堂抓取作品详情' : '请先填写禁漫号'}">抓取tag</button>
          <button class="btn danger" id="delComic">删除作品</button>`}
      </div>
      ${c.description ? `<div class="description">${esc(c.description)}</div>` : '<div class="description" style="color:#bbb">暂无叙述。</div>'}
      <div class="detail-sep"></div>
      <div class="section" style="margin-bottom:8px"><h2>我的书评</h2></div>
      <div class="review-box" id="reviewBox"><textarea id="reviewText" placeholder="写下你的书评…">${esc(state.reviewDraftFor === c.id ? (state.reviewDraft || '') : '')}</textarea>
        <div class="row"><button class="btn primary small" id="submitReview">发表书评</button></div></div>
      <div id="reviewList">${(c.reviews || []).map(r => `<div class="review-item"><div class="rhead">
        <span>${esc(r.createdAt.slice(0, 10))}</span><span class="del" data-delreview="${r.id}">删除</span></div>
        <div class="rtext">${esc(r.text)}</div></div>`).join('')}</div>
    </div>
    ${c.isBundle ? `<div class="detail-parts">${bundlePart}</div>` : ''}
  </div>` + viewRecommendations();
}

/** 详情页「清空进度」：从书库记录与界面一起归零，下次进入从第 1 页开始。 */
async function clearReadProgress(id) {
  try {
    await api('/api/comics/' + encodeURIComponent(id) + '/progress', { method: 'POST', body: { clear: true } });
    if (state.view === 'detail' && state.detail?.id === id) await go('detail', { comicId: id }, true);
    toast('阅读进度已清空');
  } catch (e) { toast('清空失败：' + (e.message || '未知错误')); }
}

/* ---------------- 详情：静默刷新 ----------------
 * 阅读器是覆盖层，退出时底层详情 DOM 不会重绘；进度/收藏/评分写到后端后，
 * 界面仍停留在进入详情那一刻的旧数据，必须再点一次按钮才刷新。
 * 这里统一做「只重拉数据 + 重绘详情区」，不动导航栈 / 页码 / 推荐批次 / 滚动位置。 */
let detailRefreshToken = 0;
async function refreshDetail(opts = {}) {
  if (state.view !== 'detail' || !state.comicId) return null;
  // 编辑模式有未保存草稿：自动刷新一律跳过；只有用户手动点刷新才提示。
  if (state.detailEditing) {
    if (opts.manual) toast('请先完成编辑或放弃修改，再刷新详情');
    return null;
  }
  // 自动刷新时若正在输入（书评/标签），别抢焦点、别重建输入框。
  if (!opts.manual) {
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return null;
    const ov = $('#overlay');
    if (ov && !ov.hidden) return null;
    if (reader) return null;
  }
  const id = state.comicId;
  const token = ++detailRefreshToken;
  // 先收拢正在输入的书评草稿，重绘后原样填回；只认当前作品的输入框。
  const draftBox = $('#reviewText');
  if (draftBox && state.reviewDraftFor === id) state.reviewDraft = draftBox.value;
  try {
    const detail = await api('/api/comics/' + encodeURIComponent(id));
    // 期间切走了作品或界面、或有更新的刷新请求，丢弃这次结果。
    if (token !== detailRefreshToken || state.view !== 'detail' || state.comicId !== id) return null;
    // 合集成员变更等边界：交给正常导航流程处理，这里不擅自跳转。
    if (detail.bundleInfo?.id && detail.bundleInfo.id !== id && !state.fromBundle) {
      return go('detail', { comicId: detail.bundleInfo.id }, true);
    }
    const content = $('#content');
    const sc = content.scrollTop;
    state.detail = detail;
    content.innerHTML = viewDetail();
    state.reviewDraftFor = id;
    content.scrollTop = sc; // 保留用户当前滚动位置
    // 详情是整块重建的：卡片封面是 data-src，必须重新登记懒加载，
    // 否则相似推荐里所有封面都停在空白（阅读后 refreshDetail 走的就是这条路径）。
    setupCoverLoading();
    setupRecommendCarousel();
    setupBundleCarousel();
    adaptWideCover();
    setupDetailEdit();
    renderNav(); // 收藏数等左栏徽标可能变化
    if (opts.manual) toast('详情已刷新');
    return detail;
  } catch (e) {
    if (opts.manual) toast('刷新失败：' + (e.message || '未知错误'));
    return null; // 自动刷新静默失败，不打扰用户
  }
}

/* ---------------- 相似推荐：批号 + 权重分档 ----------------
 * 权重只在内存里、按「批号」现算，不落盘：F5 / 重启即重置。
 * 同一作品 + 同一批号 → 结果恒定（重进详情看到同一批）；换一批才推进批号并重抽。
 * 最终权重 = clamp( min(10,共同标签数) + 批号扰动(±3) − 已见未选(10), 0, 10 )
 * 分档推送：≥7 八部 / 3–6 四部 / <3 四部，共 16 部；不足则按权重从高到低补齐。 */
/** FNV-1a 32 位哈希：同一字符串永远得到同一整数，作为批号扰动的稳定随机源。 */
function recHash32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
/** 批号扰动 ±3：同 (作品, 批号, 候选) 恒定，换批号即变。 */
function recJitter(comicId, batch, candidateId) {
  return (recHash32(comicId + '|' + batch + '|' + candidateId) % 7) - 3;
}
/** 尾数扰动：同权重内也随批号变化，让换批尽量洗到不同作品。 */
function recTie(comicId, batch, candidateId) {
  return (recHash32('t|' + comicId + '|' + batch + '|' + candidateId) % 1000) / 1000;
}
/** 构建一批推荐（纯函数）。ctx = { comicId, batch, penalty:string[] }。
 *  先算每部作品的本批权重，按权重降序排好，再切成 8 / 4 / 4 三段：
 *  前 8 部是高权重组、中 4 部、后 4 部低权重组，共 16 部。这样分布恒为 8/4/4，
 *  抖动能让不同批洗进不同作品；候选不足时取全部，不硬凑。 */
function buildRecBatch(pool, ctx) {
  const comicId = ctx.comicId, batch = ctx.batch;
  const pen = new Set(ctx.penalty || []);
  const scored = (pool || []).map(c => {
    const base = Math.min(10, Math.max(0, Number(c.sharedCount) || 0));
    const jitter = recJitter(comicId, batch, c.id);
    const penalty = pen.has(c.id) ? 10 : 0;
    const weight = Math.max(0, Math.min(10, base + jitter - penalty));
    return { ...c, base, jitter, penalty, weight, tie: recTie(comicId, batch, c.id) };
  });
  const cmp = (a, b) => b.weight - a.weight || b.tie - a.tie || String(a.id).localeCompare(String(b.id));
  scored.sort(cmp);
  const out = scored.slice(0, 16);
  // 按切段标记档位：0–7 高、8–11 中、12–15 低。
  out.forEach((x, i) => { x.tier = i < 8 ? 'high' : (i < 12 ? 'mid' : 'low'); });
  return out;
}
/** 进入详情时准备推荐：无缓存才取后端候选池并建 1 批；降权集变化则按同批号重算。 */
async function prepareRec(comicId) {
  let e = state.recBatches[comicId];
  const penalty = state.recPenalty[comicId] || [];
  const pk = penalty.slice().sort().join(',');
  if (!e) {
    const rec = await api('/api/comics/' + encodeURIComponent(comicId) + '/recommendations?limit=200').catch(() => ({ items: [] }));
    // penaltyKey 必须用 null 作哨兵：默认 pk 就是空串，若初始也写 ''，
    // 首次进入会因为「键值相同」跳过建批，导致所有作品都显示「暂无相似」。
    e = state.recBatches[comicId] = {
      batch: 1, pool: rec.items || [], items: [], penaltyKey: null, fallback: !!rec.fallback
    };
  }
  if (e.penaltyKey !== pk) {
    e.penaltyKey = pk;
    e.items = buildRecBatch(e.pool, { comicId, batch: e.batch, penalty });
  }
  return e;
}
/** 换一批：批号严格 +1 重抽（保持用户看到的「第1批→第2批→第3批」连续递增）。
 *  因扰动随批号变化，结果自然不同；仅当极端情况下两批完全一样时，才再推进一次避开重复。 */
function rerollRec() {
  const comicId = state.comicId, e = state.recBatches[comicId];
  if (!e) return;
  const penalty = state.recPenalty[comicId] || [];
  const prevIds = e.items.map(x => x.id).sort().join(',');
  e.batch++;
  e.items = buildRecBatch(e.pool, { comicId, batch: e.batch, penalty });
  // 完全相同则再推进一批（最多几次），保证刷新确有变化。
  for (let guard = 0; guard < 5 && e.items.map(x => x.id).sort().join(',') === prevIds; guard++) {
    e.batch++;
    e.items = buildRecBatch(e.pool, { comicId, batch: e.batch, penalty });
  }
}
/** 从 A 的推荐批次点进 B：把 A 本批的作品连同 A 自己记为 B 的「已见未选」降权集。 */
function markRecNav(targetId) {
  const src = state.comicId;
  if (!src || src === targetId) return;
  const e = state.recBatches[src];
  const ids = e ? e.items.map(x => x.id) : [];
  const penalty = [src, ...ids].filter((v, i, a) => a.indexOf(v) === i);
  state.recPenalty[targetId] = penalty;
  const te = state.recBatches[targetId];
  if (te) te.items = buildRecBatch(te.pool, { comicId: targetId, batch: te.batch, penalty });
}

/** 详情下方：按共同分类标签数量推荐相似漫画。单行横向滚动，最多展示「一行容量 × 2」部。 */
function viewRecommendations() {
  const r = state.recommend || { items: [], total: 0 };
  const per = Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
  const list = (r.items || []).slice(0, per * 2);
  const e = state.recBatches[state.comicId];
  const batch = e ? e.batch : 1;
  const fallback = !!r.fallback;
  const head = '<div class="section rec-section"><h2>相似标签推荐'
    + `<span class="rec-batch" title="换一批会推进批号并重抽权重">第 ${batch} 批</span>`
    + (fallback ? '<span class="rec-batch" title="本作暂无共同分类标签，已从书库随机抽取">随机推荐</span>' : '')
    + '<button class="more rec-reroll" id="recReroll" title="重新抽取一批（批号 +1）">换一批 ↻</button></h2>';
  if (!list.length) return head + '<div class="hint" style="margin-top:-4px">作品库里暂时没有可推荐的作品；补充分类标签或收藏更多作品后再来看看。</div></div>';
  const tierText = { high: '高权重', mid: '中权重', low: '低权重' };
  const max = Math.max(0, list.length - per);
  return head +
    `<div class="rec-viewport" id="recViewport"><div class="rec-track" style="--cols:${per}">${list.map(c => card(c,
      fallback ? `随机推荐 · 权重 ${c.weight}` : `共同 ${c.sharedCount} 个标签 · 权重 ${c.weight}`,
      fallback
        ? `本作暂无共同分类标签，已从书库随机抽取\n${tierText[c.tier] || ''}（基础 ${c.base} ${c.jitter >= 0 ? '+' : ''}${c.jitter}${c.penalty ? ' −已读' : ''} = 权重 ${c.weight}）`
        : `共同标签：${(c.sharedTags || []).join('、')}\n${tierText[c.tier] || ''}（基础 ${c.base} ${c.jitter >= 0 ? '+' : ''}${c.jitter}${c.penalty ? ' −已读' : ''} = 权重 ${c.weight}）`, true)).join('')}</div></div>
    <div class="rec-controls">
      <button class="rec-arrow" id="recPrev" title="上一部">‹</button>
      <input type="range" class="rec-range" id="recRange" min="0" max="${max}" step="0.02" value="0" aria-label="相似推荐进度">
      <button class="rec-arrow" id="recNext" title="下一部">›</button>
      <span class="rec-count" id="recCount">1–${per} / ${list.length}</span>
    </div></div>`;
}

/** 调整封面方向：旋转按钮按 0→90→180→270 循环，镜像按钮独立开关；保存到作品记录。 */
async function setCoverTransform(id, patch) {
  try {
    await api('/api/comics/' + encodeURIComponent(id) + '/cover', { method: 'POST', body: patch });
    await go('detail', { comicId: id }, true);
    toast('封面方向已更新');
  } catch (e) { toast('调整失败：' + (e.message || '未知错误')); }
}

/* ---------------- 详情：编辑模式（封面缩放 + 标签批量编辑） ---------------- */
/** 编辑模式的宽度钳制：160–1200px，与后端 /cover 的保存范围一致。 */
function clampCoverW(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(160, Math.min(1200, Math.round(n))) : 0;
}
function toggleDetailEdit() {
  if (state.detailEditing) return saveDetailEdit();
  if (!state.detail || state.detail.lost) return toast('失联作品无法编辑');
  state.detailEditing = true;
  state.detailEditId = null; // 强制重新取草稿
  return render();
}
function cancelDetailEdit() {
  state.detailEditing = false; state.detailEditId = null; state.detailDraft = null; state.detailPicked = null;
  return render();
}
const DETAIL_PICK_FIELDS = ['works', 'characters', 'tags', 'authors'];
/** 封面宽度：编辑模式里只改草稿和即时样式，点「完成编辑」才落盘。 */
function setDetailCoverWidth(v) {
  const w = clampCoverW(v);
  if (!state.detailEditing || !state.detailDraft) return;
  state.detailDraft.width = w;
  const detail = document.querySelector('#content .detail');
  const range = $('#coverWidthRange'), num = $('#coverWidthNum');
  if (range) range.value = String(w || 160);
  if (num) num.value = String(w || 160);
  if (!detail) return;
  detail.classList.toggle('custom-w', !!w);
  if (w) detail.style.setProperty('--cov-w', w + 'px');
  else detail.style.removeProperty('--cov-w');
}
/** "完成编辑"：保存作品名与封面宽度并退出；标签删除在勾选时就已即时落库。 */
async function saveDetailEdit() {
  const c = state.detail, draft = state.detailDraft;
  if (!c || !draft) return cancelDetailEdit();
  const width = clampCoverW(draft.width);
  const title = String(draft.title ?? '').trim();
  if (!c.isBundle && !title) return toast('作品名不能为空');
  let renamedFolder = false;
  try {
    if (!c.isBundle && title !== c.title) {
      const r = await api('/api/comics/' + encodeURIComponent(c.id) + '/meta',
        { method: 'POST', body: { title, renameFolder: true } });
      renamedFolder = !!r?.renamedFolder;
    }
    if (width !== (Number(c.coverW) || 0)) {
      await api('/api/comics/' + encodeURIComponent(c.id) + '/cover',
        { method: 'POST', body: { width: width || null } });
    }
    state.detailEditing = false; state.detailEditId = null; state.detailDraft = null; state.detailPicked = null;
    await go('detail', { comicId: c.id }, true);
    toast(renamedFolder ? '编辑完成，作品名与文件夹已更新' : '编辑完成');
  } catch (e) { toast('保存失败：' + (e.message || '未知错误')); }
}
/** 切换一颗标签 chip 的勾选状态，只更新这一颗与计数，不重绘整页。 */
function toggleDetailPick(field, name) {
  if (!state.detailEditing || !state.detailPicked?.[field]) return;
  const set = state.detailPicked[field];
  set.has(name) ? set.delete(name) : set.add(name);
  const chip = document.querySelector(`#content [data-pickfield="${CSS.escape(field)}"][data-picktag="${CSS.escape(name)}"]`);
  if (chip) {
    chip.classList.toggle('on', set.has(name));
    const box = chip.querySelector('.pick-box');
    if (box) box.textContent = set.has(name) ? '✓' : '';
  }
  updateDetailPickCount();
}
function updateDetailPickCount() {
  const n = DETAIL_PICK_FIELDS.reduce((s, f) => s + (state.detailPicked?.[f]?.size || 0), 0);
  const el = $('#detailPickCount'), btn = $('#detailPickDelete');
  if (el) el.textContent = String(n);
  if (btn) btn.disabled = n === 0;
}
/** 全选 / 取消当前作品四类字段的全部标签。 */
function togglePickAll() {
  if (!state.detailEditing || !state.detailPicked || !state.detail) return;
  const c = state.detail;
  const all = DETAIL_PICK_FIELDS.flatMap(f => visibleMeta(c[f], f));
  const picked = DETAIL_PICK_FIELDS.reduce((s, f) => s + state.detailPicked[f].size, 0);
  const shouldSelect = picked < all.length;
  for (const f of DETAIL_PICK_FIELDS) {
    state.detailPicked[f] = new Set(shouldSelect ? visibleMeta(c[f], f) : []);
  }
  document.querySelectorAll('#content [data-picktag]').forEach(chip => {
    const on = state.detailPicked[chip.dataset.pickfield]?.has(chip.dataset.picktag);
    chip.classList.toggle('on', !!on);
    const box = chip.querySelector('.pick-box');
    if (box) box.textContent = on ? '✓' : '';
  });
  updateDetailPickCount();
}
/**
 * 删除标签前的统一询问：默认只删当前范围；勾选后把值登记为「无效标签」，
 * 由 /api/ignored-tags 把全库其他作品同字段的同名值一起清掉，并防止抓取写回。
 * @param {{field:string,names:string[]}[]} jobs 按字段分组的待删值
 * @param {string} scopeHtml 当前作用域的说明（内部常量，已是安全 HTML）
 * @returns {Promise<{ignore:boolean}|null>} 取消返回 null
 */
function askDeleteTagOptions(jobs, scopeHtml) {
  const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
  const rows = jobs.map(({ field, names }) => `<div class="form-row del-tag-row"><label>${esc(label[field] || field)}</label>
    <div class="del-tag-list">${names.map(n => `<span class="chip">${esc(n)}</span>`).join('')}</div></div>`).join('');
  const body = `<div class="hint del-tag-scope">即将从${scopeHtml}删除以下值：</div>
    ${rows}
    <label class="del-ignore-opt" for="delTagIgnore"><input type="checkbox" id="delTagIgnore">
      <span><b>标记为无效标签，并应用到全库其他作品</b>
      <small>勾选后这些值会加入「无效标签库」：全库所有作品在<b>相同字段</b>上的同名值都会被删除，左栏自建标签也会移除，之后抓取不会再写回。可在设置页「无效标签库」解除。</small></span></label>`;
  const count = jobs.reduce((s, j) => s + j.names.length, 0);
  return new Promise(resolve => {
    modal('删除标签', body,
      '<span class="spacer"></span><button class="btn" id="dtCancel">取消</button><button class="btn danger-solid" id="dtOk">确认删除</button>', count <= 4);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done(null);
    $('#dtCancel').onclick = () => done(null);
    $('#dtOk').onclick = () => done({ ignore: !!$('#delTagIgnore')?.checked });
    document.querySelector('.modal-close').onclick = () => done(null);
  });
}
/** 把多个字段的待删值登记为无效标签（顺带全库清理），返回受影响作品数 / 清除条数。 */
async function markTagsIgnored(jobs) {
  let comics = 0, removed = 0;
  for (const { field, names } of jobs) {
    const r = await api('/api/ignored-tags', { method: 'POST', body: { field, names } });
    comics += r.comics || 0; removed += r.removed || 0;
  }
  return { comics, removed };
}
/** 批量删除勾选的标签：普通作品走 /meta 整体写回，合集逐字段走 /bundleMeta remove。 */
async function deletePickedTags() {
  if (!state.detailEditing || !state.detailPicked || !state.detail) return;
  const c = state.detail;
  const jobs = DETAIL_PICK_FIELDS.filter(f => state.detailPicked[f].size).map(f => ({ field: f, names: [...state.detailPicked[f]] }));
  if (!jobs.length) return toast('请先勾选要删除的标签');
  const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
  const choice = await askDeleteTagOptions(jobs, c.isBundle ? '<b>这个合集的所有分册</b>' : '<b>这部作品</b>');
  if (!choice) return;
  try {
    let affected = null;
    if (choice.ignore) {
      affected = await markTagsIgnored(jobs);
    } else if (c.isBundle) {
      const url = '/api/comics/' + encodeURIComponent(c.id) + '/bundleMeta';
      for (const { field, names } of jobs) {
        for (const name of names) {
          await api(url, { method: 'POST', body: { op: 'remove', field, value: name } });
        }
      }
    } else {
      const payload = {};
      for (const { field, names } of jobs) {
        const cur = visibleMeta(c[field], field);
        payload[field] = cur.filter(x => !names.some(n => n.toLowerCase() === String(x).toLowerCase()));
      }
      await api('/api/comics/' + encodeURIComponent(c.id) + '/meta', { method: 'POST', body: payload });
    }
    const total = jobs.reduce((s, j) => s + j.names.length, 0);
    for (const f of DETAIL_PICK_FIELDS) state.detailPicked[f].clear();
    await go('detail', { comicId: c.id }, true); // 重绘后回到编辑态（state.detailEditing 仍为 true）
    toast(choice.ignore
      ? `已标记 ${total} 个无效标签：全库 ${affected.comics} 部作品共清除 ${affected.removed} 处`
      : `已删除 ${total} 个${jobs.length === 1 ? label[jobs[0].field] : '标签'}`);
  } catch (e) { toast('删除失败：' + (e.message || '未知错误')); }
}
/** 绑定编辑模式的拖拽手柄、滑块与数字输入（每次 render 后调用）。 */
function setupDetailEdit() {
  const titleInput = $('#detailTitleInput');
  if (titleInput) titleInput.oninput = () => {
    if (state.detailEditing && state.detailDraft) state.detailDraft.title = titleInput.value;
  };
  const detail = document.querySelector('#content .detail.editing');
  const handle = $('#coverResizeHandle');
  const range = $('#coverWidthRange'), num = $('#coverWidthNum');
  if (!detail || !handle) return;
  if (range) range.oninput = () => setDetailCoverWidth(range.value);
  if (num) num.onchange = () => setDetailCoverWidth(num.value);
  let startX = 0, startW = 0;
  handle.onpointerdown = e => {
    e.preventDefault();
    startX = e.clientX;
    startW = Number(state.detailDraft?.width) || Math.round(detail.querySelector('.detail-cover').getBoundingClientRect().width) || 340;
    handle.setPointerCapture(e.pointerId);
    detail.classList.add('resizing');
    const move = ev => setDetailCoverWidth(startW + (ev.clientX - startX));
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      detail.classList.remove('resizing');
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };
}

/* ---------------- 详情：相似推荐滚动 ---------------- */
let recTimer = null, recDragging = false, recResumeAt = 0;
/** 用户主动拖动推荐进度条 / 横向滚动后，2 秒内不自动推进轮播。 */
function markRecManual() { recResumeAt = Date.now() + 2000; }
function recStep() {
  const vp = $('#recViewport');
  const first = vp?.querySelector('.card');
  return first ? first.getBoundingClientRect().width + 20 : 20; // 与 .rec-track 的 gap 一致
}
/** 判定点：最左侧那张卡片滑出视口超过 60% 才算进入下一部，只隐藏 40% 仍算它自己。 */
function recIndex() {
  const vp = $('#recViewport'), step = recStep();
  if (!vp || !step) return 0;
  return Math.max(0, Math.floor(vp.scrollLeft / step + 0.4));
}
function recSync() {
  const vp = $('#recViewport'), range = $('#recRange'), count = $('#recCount');
  if (!vp) return;
  const step = recStep(), idx = recIndex(), n = vp.querySelectorAll('.card').length;
  const per = Math.max(2, Math.min(12, Number(state.boot?.settings?.perRow) || 8));
  // 滑块按连续滚动进度走，像传送带上的指针，不按整格跳。
  if (range && step) {
    const max = Number(range.max) || 0;
    range.value = Math.max(0, Math.min(max, vp.scrollLeft / step));
  }
  if (count) count.textContent = `${idx + 1}–${Math.min(n, idx + per)} / ${n}`;
}
function recGo(index) {
  const vp = $('#recViewport'), step = recStep();
  if (!vp || !step) return;
  const max = Math.max(0, vp.scrollWidth - vp.clientWidth);
  const target = Math.max(0, Math.min(index, Math.ceil(max / step))) * step;
  vp.scrollTo({ left: target, behavior: 'smooth' });
  recSync();
}
/** 详情页超宽封面适配：宽高比明显>1 的长条封面（如 1280×528），
 *  按「普通竖版封面的显示高度」等比放大完整显示，横向挤占信息栏空间；
 *  合集时分册列表降到每行 2 部让出宽度。窄屏（<=1340px）回退竖版布局避免溢出。 */
function adaptWideCover() {
  const detail = document.querySelector('#content .detail');
  if (!detail) return;
  // 单部作品是封面直系 img；合集是 bundle-stack 里的 sheet-0，两张都可能是超宽条幅
  const img = detail.querySelector(':scope > .detail-cover > img, :scope > .detail-cover .bundle-sheet.sheet-0');
  if (!img) return;
  const apply = () => {
    detail.classList.remove('wide-cover');
    detail.style.removeProperty('--wide-cover-ratio');
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return;
    const ratio = w / h;
    // 旋转 90/270 后视觉宽高比取倒数；列宽要跟着换，否则旋转后的封面会溢出。
    const rot = coverState(state.detail).rot;
    const shown = (rot === 90 || rot === 270) ? 1 / ratio : ratio;
    // 普通封面按 136/190 竖版显示；只有明显更宽（>1.1:1）的横条图才需要适配
    if (shown <= 1.1) return;
    detail.style.setProperty('--wide-cover-ratio', String(shown));
    detail.classList.add('wide-cover');
  };
  if (img.complete) apply();
  else img.addEventListener('load', apply, { once: true });
}
function setupRecommendCarousel() {
  const vp = $('#recViewport');
  recDragging = false;
  if (!vp) { if (recTimer) { clearInterval(recTimer); recTimer = null; } return; }
  const range = $('#recRange');
  if (range) {
    // 像传送带一样跟手连续滑动：进度条的值就是要滚到第几部（可为小数），直接换算成像素，不整格跳。
    range.oninput = () => {
      markRecManual();
      const step = recStep();
      if (!step) return;
      vp.scrollLeft = Number(range.value) * step;
      recSync();
    };
    range.onpointerdown = e => {
      recDragging = true; markRecManual();
      try { range.setPointerCapture(e.pointerId); } catch (_) {}
    };
    // 松手后仍保留 2 秒冷却：拖动刚结束就自动推进会把手感打断。
    const endDrag = () => { recDragging = false; markRecManual(); };
    range.onpointerup = endDrag;
    range.onpointercancel = endDrag;
    range.onchange = endDrag;
    range.onblur = () => { recDragging = false; };
  }
  const prev = $('#recPrev'), next = $('#recNext');
  if (prev) prev.onclick = () => recGo(recIndex() - 1);
  if (next) next.onclick = () => recGo(recIndex() + 1);
  // 滚动监听按帧节流：不需要每像素都判断判定点，一帧最多算一次。
  let recScrollRaf = 0;
  vp.addEventListener('scroll', () => {
    if (recScrollRaf) return;
    recScrollRaf = requestAnimationFrame(() => { recScrollRaf = 0; recSync(); });
  }, { passive: true });
  // 直接在画面上按住拖动 / 横向滚轮也算主动干预，同样给 2 秒冷却。
  vp.addEventListener('pointermove', e => { if (e.buttons) markRecManual(); }, { passive: true });
  vp.addEventListener('wheel', markRecManual, { passive: true });
  if (recTimer) clearInterval(recTimer);
  recTimer = setInterval(() => {
    const box = $('#recViewport');
    if (!box) { clearInterval(recTimer); recTimer = null; return; }
    if (recDragging || Date.now() < recResumeAt || document.hidden) return;
    const step = recStep(), max = Math.max(0, box.scrollWidth - box.clientWidth);
    if (max <= 1 || !step) return;
    // 自动翻页也按同一个判定点推进：隐藏超过 60% 才算下一部，到末尾平滑回到开头。
    const cur = recIndex(), total = Math.round(max / step);
    recGo(cur >= total ? 0 : cur + 1);
  }, 2000);
  recSync();
}

/* ---------------- 详情：合集分册横向滑动 ---------------- */
/** 一张分册卡的宽度（含间距），用于箭头翻页与可见数量计算。 */
function bundleStep() {
  const vp = $('#bundleViewport');
  const first = vp?.querySelector('.bundle-part');
  return first ? first.getBoundingClientRect().width + 14 : 0; // 与 .bundle-part-viewport 的 gap 一致
}
/** 同步进度条与计数；没有溢出（不需要滑动）时整条控件隐藏。 */
function bundleSync() {
  const vp = $('#bundleViewport'), nav = $('#bundleNav');
  const range = $('#bundleRange'), count = $('#bundleCount');
  if (!vp) return;
  const max = Math.max(0, vp.scrollWidth - vp.clientWidth);
  const overflow = max > 2;
  if (nav) nav.style.display = overflow ? '' : 'none';
  // 不需要滑动时，"横向滑动查看"这句提示也没有意义。
  const hint = $('#bundleParts .bundle-parts-head .hint');
  if (hint) hint.style.display = overflow ? '' : 'none';
  if (!overflow) { if (range) range.value = '0'; return; }
  if (range) range.value = String(Math.max(0, Math.min(1, vp.scrollLeft / max)));
  const step = bundleStep() || 1;
  const n = vp.querySelectorAll('.bundle-part').length;
  const idx = Math.max(0, Math.min(n - 1, Math.round(vp.scrollLeft / step)));
  const per = Math.max(1, Math.floor((vp.clientWidth + 14) / step));
  if (count) count.textContent = `${idx + 1}–${Math.min(n, idx + per)} / ${n}`;
}
function setupBundleCarousel() {
  const vp = $('#bundleViewport');
  if (!vp) return;
  const range = $('#bundleRange');
  const maxScroll = () => Math.max(0, vp.scrollWidth - vp.clientWidth);
  const snapTo = (idx, smooth = true) => {
    const step = bundleStep() || 1;
    const target = Math.max(0, Math.min(maxScroll(), idx * step));
    vp.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'auto' });
  };
  // 卡片按住拖动的临时状态
  let drag = null;
  if (range) {
    // 跟手连续滑动：进度条的值就是滚动比例，不做整卡跳。
    range.oninput = () => {
      vp.scrollLeft = Number(range.value) * maxScroll();
      bundleSync();
    };
  }
  const move = dir => snapTo(Math.round(vp.scrollLeft / (bundleStep() || 1)) + dir);
  const prev = $('#bundlePrev'), next = $('#bundleNext');
  if (prev) prev.onclick = () => move(-1);
  if (next) next.onclick = () => move(1);

  // 按住拖动：像翻卡片一样跟手平移；松手按「力度」（位移或速度）决定扣到下一部还是回原位。
  vp.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, left: vp.scrollLeft, id: e.pointerId, moved: false,
      lastX: e.clientX, lastT: performance.now(), vx: 0 };
  });
  vp.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) > 4) {
      drag.moved = true;
      vp.classList.add('dragging');
      try { vp.setPointerCapture(e.pointerId); } catch (_) {}
    }
    if (!drag.moved) return;
    const now = performance.now(), dt = now - drag.lastT;
    if (dt > 0) drag.vx = (e.clientX - drag.lastX) / dt; // px/ms，正=向右拖=往回翻
    drag.lastX = e.clientX; drag.lastT = now;
    vp.scrollLeft = drag.left - dx;
  });
  const endDrag = e => {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.moved) return;
    state._bundleDragAt = performance.now(); // 拖过就不算点击，避免松手时误进某一部详情
    const step = bundleStep() || 1;
    const from = Math.round(d.left / step);
    // 正数=向左拖=往后翻一部；拖过半张或甩得快都算「拖了一下」。
    const dragged = (d.left - vp.scrollLeft) / step;
    let delta = Math.round(dragged);
    if (!delta && (Math.abs(dragged) > 0.15 || Math.abs(d.vx) > 0.35)) delta = Math.sign(dragged || d.vx);
    vp.classList.remove('dragging');
    // 平滑滑到整卡位置：松手后上一部顺势滑出视野（被遮住），而不是「啪」地弹到下一部。
    snapTo(from + delta);
  };
  vp.addEventListener('pointerup', endDrag);
  vp.addEventListener('pointercancel', endDrag);

  // 滚动监听按帧节流，一帧最多同步一次。
  let raf = 0;
  vp.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; bundleSync(); });
  }, { passive: true });
  // 窗口尺寸变化会改变是否溢出，重测一次（旧的监听先摘掉，避免累积）。
  if (state._bundleResize) window.removeEventListener('resize', state._bundleResize);
  state._bundleResize = bundleSync;
  window.addEventListener('resize', bundleSync);
  // 封面是懒加载的，晚一帧再测一次尺寸，避免首次误判为「不需要滑动」。
  requestAnimationFrame(bundleSync);
  bundleSync();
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

/** 给作品添加标签：输入框 + 基于本作其它字段线索的相关标签推荐（协同过滤）。
 *  点推荐项 / 回车即添加并立即保存，弹窗不关闭，可连续添加多个；点「完成」统一刷新详情。 */
async function openAddTagModal(field) {
  const labels = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
  const label = labels[field] || field;
  const addedHere = [];
  let queue = Promise.resolve();
  const has = v => (state.detail[field] || []).some(x => String(x).toLowerCase() === String(v).toLowerCase());
  modal('添加' + label, `
    <div class="form-row"><label>${esc(label)}</label><input type="text" id="addTagVal" placeholder="输入新的${esc(label)}，回车即可添加"></div>
    <div class="tag-suggest">
      <div class="tag-suggest-head" id="tagSugHead">相关推荐 · 正在从书库查找…</div>
      <div class="tag-suggest-list" id="tagSugList"></div>
    </div>
    <div class="tag-added" id="tagAdded" hidden></div>
    <div class="hint">点推荐项或按回车：添加一个并立即保存；可以继续点添加多个，最后点「完成」</div>`,
    `<span class="spacer"></span><button class="btn" id="addTagClose">关闭</button><button class="btn primary" id="addTagDone">完成</button>`, true);
  const input = $('#addTagVal');
  input.focus();
  const paintAdded = () => {
    const host = $('#tagAdded'); if (!host) return;
    host.hidden = !addedHere.length;
    host.innerHTML = addedHere.length
      ? `<span>本次已添加：</span>` + addedHere.map(t => `<span class="tag-added-item">${esc(t)}</span>`).join('') : '';
  };
  const markAdded = host => {
    if (!host) return;
    host.querySelectorAll('[data-sug]').forEach(b => {
      const on = has(b.dataset.sug);
      b.classList.toggle('added', on);
      b.title = on ? '已添加' : (b.dataset.reason || '');
    });
  };
  // 串行落库：连续点多个也不会用同一份旧数组覆盖前面的结果。
  // 合集走 bundleMeta：加给每一部分册；普通作品仍直接写自身 meta。
  const isBundle = !!state.detail.isBundle;
  const add = v => {
    v = String(v || '').trim();
    if (!v) { toast('请输入' + label); return; }
    if (has(v)) { toast((isBundle ? '这个合集' : '这部作品') + '已经有这个' + label + '了：' + v); return; }
    input.value = '';
    queue = queue.then(async () => {
      try {
        const cur = state.detail[field] || [];
        if (cur.some(x => String(x).toLowerCase() === v.toLowerCase())) return;
        if (isBundle) {
          const r = await api(`/api/comics/${state.detail.id}/bundleMeta`, { method: 'POST', body: { op: 'add', field, value: v } });
          toast(`已添加到合集 ${r.changed} 部分册：${v}`);
        } else {
          await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [field]: [...cur, v] } });
          toast('已添加：' + v);
        }
        state.detail[field] = [...cur, v];
        addedHere.push(v);
        paintAdded(); markAdded($('#tagSugList'));
      } catch (e) {
        if (!$('#addTagVal').value) $('#addTagVal').value = v;
        toast('保存失败：' + e.message);
      }
    });
  };
  const finish = async () => { await queue; closeModal(); await render(); };
  $('#addTagDone').onclick = finish;
  $('#addTagClose').onclick = finish;
  input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(input.value); } };
  try {
    const r = await api('/api/tags/suggest', { method: 'POST', body: { comicId: state.detail.id, field, limit: 30 } });
    const host = $('#tagSugList'); if (!host) return; // 用户已关闭弹窗
    if (!r.items.length) { $('#tagSugHead').textContent = '相关推荐 · 书库里没有可推荐的'; return; }
    $('#tagSugHead').textContent = `相关推荐 · ${r.items.length} 个（点一下直接添加）`;
    host.innerHTML = r.items.map(it => {
      const reason = it.via.length ? '因为共同：' + it.via.join('、') : `${it.count} 部作品用过`;
      return `<button type="button" class="tag-suggest-item" data-sug="${esc(it.name)}" data-reason="${esc(reason)}" title="${esc(reason)}"><b>${esc(it.name)}</b><span>${it.count}</span></button>`;
    }).join('');
    markAdded(host);
    host.onclick = e => { const b = e.target.closest('[data-sug]'); if (b) add(b.dataset.sug); };
  } catch (_) { const h = $('#tagSugHead'); if (h) h.textContent = '相关推荐 · 加载失败，可直接输入'; }
}

/** 标签库弹窗：点标签=单选；「批量选择」进入多选模式；「全选」一次选中当前筛选结果。
 *  选中项按标签原文精确匹配：NTR / ntr / Ntr 是三个独立标签，点谁只选谁。
 *  右下角四个操作按钮统一处理选中项：新建标签 / 无效标签 / 一键修改 / 取消。
 *  没选中任何标签时，新建标签与无效标签退化为使用搜索框里输入的标签名。 */
function openTagPicker() {
  const PICK_FIELDS = [['tags', '分类标签'], ['authors', '作者'], ['characters', '登场人物'], ['works', '原作']];
  const shelf = new Set((state.boot?.shelfTags || []).map(t => String(t).toLowerCase()));
  const perPage = 50; // 5 列 × 10 行
  const pick = { field: 'tags', page: 1, q: '', sel: new Set(), batch: false };
  let ignored = new Set(), all = [];
  // 切换字段时重取该类型的候选；无效标签在任何字段都不出现（设置页仍可查看/解除）。
  const rebuild = () => {
    ignored = new Set((state.boot?.ignoredTags || [])
      .filter(t => t.field === pick.field).map(t => String(t.name || '').trim().toLowerCase()));
    all = (state.boot?.facets?.[pick.field] || [])
      .map(t => ({ name: String(t.name || ''), count: Number(t.count) || 0 }))
      .filter(t => t.name && !ignored.has(t.name.trim().toLowerCase()));
  };
  rebuild();
  const filtered = () => {
    const q = pick.q.trim().toLowerCase();
    return q ? all.filter(t => t.name.toLowerCase().includes(q)) : all;
  };

  modal('标签库', `
    <div class="form-row"><label>搜索标签</label><input type="text" id="tagPickSearch" placeholder="筛选当前类型的标签；没选中时也可直接输入标签名"></div>
    <div class="tag-pick-types" id="tagPickTypes">${PICK_FIELDS.map(([v, l]) =>
      `<button type="button" class="tag-type ${pick.field === v ? 'on' : ''}" data-field="${v}">${l}</button>`).join('')}</div>
    <div class="tag-pick-grid" id="tagPickGrid"></div>
    <div class="tag-pick-foot"><span id="tagPickInfo"></span><span class="spacer"></span>
      <button class="btn" id="tagPickPrev">上一页</button><button class="btn" id="tagPickNext">下一页</button></div>
    <div class="tag-pick-rename" id="tagPickRename" hidden><label>改成</label><input type="text" id="tagPickTo" placeholder="新标签名"><button class="btn primary small" id="tagPickRenameOk">确认修改</button></div>
    <div class="hint" id="tagPickHint">先选标签类型再搜索；默认点一个只选它自己，「批量选择」进入多选，「全选」选中当前筛选结果。大小写不同的标签互不干扰，无效标签/改名/清理都作用于当前类型。</div>`,
    `<span class="spacer"></span><button class="btn" id="tagPickCreate">新建标签</button><button class="btn" id="tagPickIgnore">无效标签</button><button class="btn" id="tagPickRenameBtn">一键修改</button><button class="btn" data-close>取消</button>`,
    false, '<button class="btn small" id="tagPickBatch">批量选择</button><button class="btn small" id="tagPickAll">全选</button>');

  const draw = () => {
    const list = filtered();
    const pages = Math.max(1, Math.ceil(list.length / perPage));
    pick.page = Math.max(1, Math.min(pick.page, pages));
    const slice = list.slice((pick.page - 1) * perPage, pick.page * perPage);
    $('#tagPickGrid').innerHTML = slice.length
      ? slice.map(t => {
        const key = t.name.toLowerCase(), on = pick.sel.has(t.name);
        const marks = [];
        if (pick.field === 'tags' && shelf.has(key)) marks.push('已收藏');
        if (ignored.has(key)) marks.push('已无效');
        return `<button class="tag-pick-item ${on ? 'selected' : ''}" data-pick="${esc(t.name)}" title="${esc(t.name)}（${t.count} 部作品）· 点击${on ? '取消' : ''}选择"><b>${on ? '✓ ' : ''}${esc(t.name)}</b><span>${marks.length ? esc(marks.join('·')) : t.count}</span></button>`;
      }).join('')
      : '<div class="tag-pick-empty">没有匹配的标签</div>';
    $('#tagPickInfo').textContent = `${ignFieldLabel(pick.field)} · 第 ${pick.page} / ${pages} 页 · 共 ${list.length} 个 · 已选 ${pick.sel.size} 个${pick.batch ? ' · 批量中' : ''}`;
    $('#tagPickTypes').querySelectorAll('[data-field]').forEach(b => b.classList.toggle('on', b.dataset.field === pick.field));
    $('#tagPickPrev').disabled = pick.page <= 1;
    $('#tagPickNext').disabled = pick.page >= pages;
    $('#tagPickBatch').textContent = pick.batch ? '退出批量' : '批量选择';
    $('#tagPickBatch').classList.toggle('primary', pick.batch);
    $('#tagPickAll').textContent = list.length && list.every(t => pick.sel.has(t.name)) ? '取消全选' : '全选';
  };
  const finish = async msg => { closeModal(); await bootstrap(); toast(msg); };
  const selNames = () => [...pick.sel];
  const fallbackName = () => { const v = $('#tagPickSearch').value.trim(); return v ? [v] : []; };

  $('#tagPickGrid').onclick = e => {
    const b = e.target.closest('[data-pick]'); if (!b) return;
    const name = b.dataset.pick; // 按原始写法精确选中，不把 NTR / ntr / Ntr 混在一起
    if (!pick.batch) pick.sel.clear();
    if (pick.sel.has(name)) pick.sel.delete(name); else pick.sel.add(name);
    draw();
  };
  $('#tagPickTypes').onclick = e => {
    const b = e.target.closest('[data-field]'); if (!b || b.dataset.field === pick.field) return;
    pick.field = b.dataset.field;
    pick.page = 1; pick.q = ''; pick.sel.clear(); pick.batch = false;
    $('#tagPickSearch').value = '';
    rebuild(); draw();
  };
  $('#tagPickSearch').oninput = e => { pick.q = e.target.value; pick.page = 1; draw(); };
  $('#tagPickPrev').onclick = () => { pick.page--; draw(); };
  $('#tagPickNext').onclick = () => { pick.page++; draw(); };
  $('#tagPickBatch').onclick = () => { pick.batch = !pick.batch; draw(); };
  $('#tagPickAll').onclick = () => {
    pick.batch = true;
    const list = filtered();
    const allOn = list.length > 0 && list.every(t => pick.sel.has(t.name));
    if (allOn) pick.sel.clear();
    else for (const t of list) pick.sel.add(t.name);
    draw();
  };
  $('#tagPickCreate').onclick = async () => {
    const names = selNames().length ? selNames() : fallbackName();
    if (!names.length) return toast('请先在搜索框输入新标签名');
    try {
      for (const tag of names) await api('/api/shelf-tags', { method: 'POST', body: { tag } });
      await finish(names.length > 1 ? `已添加 ${names.length} 个标签` : '标签已添加');
    } catch (e) { toast('操作失败：' + e.message); }
  };
  $('#tagPickIgnore').onclick = async () => {
    const names = selNames().length ? selNames() : fallbackName();
    if (!names.length) return toast('请先选中标签，或在搜索框输入标签名');
    try {
      const r = await api('/api/ignored-tags', { method: 'POST', body: { field: pick.field, names } });
      await finish(r.removed ? `已将${ignFieldLabel(pick.field)}设为无效：从 ${r.comics} 部作品删除 ${r.removed} 处`
        : `已将${ignFieldLabel(pick.field)}设为无效：全库没有命中，之后抓取也不会写回`);
    } catch (e) { toast('操作失败：' + e.message); }
  };
  $('#tagPickRenameBtn').onclick = () => {
    if (!pick.sel.size) return toast(`请先选中要修改的${ignFieldLabel(pick.field)}（右上角「批量选择」进入多选，「全选」一次选中当前筛选结果）`);
    const box = $('#tagPickRename'); box.hidden = !box.hidden;
    if (!box.hidden) $('#tagPickTo').focus();
  };
  $('#tagPickRenameOk').onclick = async () => {
    const to = $('#tagPickTo').value.trim();
    if (!to) return toast('请输入新标签名');
    const from = selNames();
    if (from.some(x => x.toLowerCase() === to.toLowerCase())) return toast('新名字和选中的标签相同，无需修改');
    try {
      const r = await api('/api/tags/rename', { method: 'POST', body: { field: pick.field, from, to } });
      await finish(r.comics
        ? `已把 ${r.renamed} 处${ignFieldLabel(pick.field)}改为「${to}」，涉及 ${r.comics} 部作品，去重 ${r.deduped} 处`
        : '没有找到需要修改的项');
    } catch (e) { toast('修改失败：' + e.message); }
  };
  $('#tagPickTo').onkeydown = e => { if (e.key === 'Enter') $('#tagPickRenameOk').click(); };
  draw(); $('#tagPickSearch').focus();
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
    const pv = await withBusy(api('/api/library/preview', { method: 'POST', body: { path: folder } }), '正在检查书库…');
    if (pv.errors?.length && !pv.entries?.length) return toast(pv.errors.join('; '));
    let skip = true;
    if (pv.conflictCount) {
      const choice = await askDuplicate(pv.conflictCount);
      if (choice === null) return;
      skip = choice;
    }
    // 有压缩包时告知将要发生的自动处理（全自动，不额外要求确认）。
    if (pv.archiveCount) toast(`检测到 ${pv.archiveCount} 个压缩包，正在解压并按禁漫号抓取作品名…`);
    const r = await withBusy(api('/api/library/add', {
      method: 'POST',
      body: { path: folder, skipDuplicates: skip, overwrite: !skip, onlineMetadata: true }
    }), '正在解压并加载漫画…');
    await withBusy(bootstrap(), '正在整理书库…');
    go('library');
    let msg = r.added ? `已加载 ${r.added} 部漫画${r.skipped ? `，跳过 ${r.skipped} 部重复` : ''}` : '没有找到新的漫画文件夹';
    if (r.archives?.total) {
      const a = r.archives;
      const bits = [];
      if (a.ok) bits.push(`解压并改名 ${a.ok}`);
      if (a.failed) bits.push(`抓取失败 ${a.failed}（已解压，归到失败库，重抓成功会自动改名）`);
      if (a.error) bits.push(`解压失败 ${a.error}`);
      if (a.duplicate) bits.push(`已存在跳过 ${a.duplicate}`);
      if (a.nocode) bits.push(`无禁漫号 ${a.nocode}`);
      msg += '；压缩包：' + (bits.join('、') || '无');
    }
    toast(msg);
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
    // 移入检视库后数量变化；这条路径的 bootstrap 在移入之前，必须再刷一次导航徽标。
    if (res.moved.length) await bootstrap();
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
/* ---------------- 合集：制作 / 编辑 / 分册 / 解散 ---------------- */
/** 合集制作/编辑弹窗：名称 + 有序分册列表 + 可搜索的作品候选。 */
async function openBundleEditor(editId = '', selfId = '') {
  try {
    const bundle = editId ? await api('/api/comics/' + encodeURIComponent(editId)) : null;
    const ids = bundle?.bundleItems ? bundle.bundleItems.map(m => m.id) : [];
    // 分册标题单独记一份：成员作品未必在当前页/详情/首页/收藏等内存池里，
    // 只靠 knownComic 会查不到而退回显示内部 id（那一串十六进制）。
    const names = {};
    for (const m of (bundle?.bundleItems || [])) if (m?.id && m.title) names[m.id] = m.title;
    // 从作品详情页「制作合集」：本体自动作为第 1 部，候选里就不再重复出现它。
    if (!editId && selfId && !ids.includes(selfId)) ids.unshift(selfId);
    if (!editId && selfId && state.detail?.id === selfId && state.detail.title) names[selfId] = state.detail.title;
    const draft = {
      editId,
      selfId,
      title: bundle?.title || '',
      ids,
      names,
      candidates: [], q: ''
    };
    state.bundleDraft = draft;
    paintBundleEditor();
    await loadBundleCandidates('');
  } catch (e) { toast(e.message); }
}
async function loadBundleCandidates(q) {
  const d = state.bundleDraft;
  if (!d) return;
  try {
    const r = await api('/api/bundles/candidates?q=' + encodeURIComponent(q) + '&except=' + encodeURIComponent(d.editId) + '&self=' + encodeURIComponent(d.selfId || '') + '&limit=80');
    if (state.bundleDraft !== d) return;
    d.candidates = r.items;
    for (const c of r.items) if (c?.id && c.title) d.names[c.id] = c.title;
    paintBundleChosen();
    paintBundleCandidates();
  } catch (e) { toast(e.message); }
}
function paintBundleEditor() {
  const d = state.bundleDraft;
  if (!d) return;
  const body = `<div class="bundle-editor">
    <div class="form-row"><label>合集名称</label><input type="text" id="bundleTitle" maxlength="120" value="${esc(d.title)}" placeholder="例如：海贼王 全彩版"></div>
    <div class="bundle-sec"><b>分册顺序（第 1 部在最前）</b><span class="hint" style="margin:0">按住 ⋮⋮ 拖动排序（也可点 ↑↓），点 × 移出合集</span></div>
    <div id="bundleChosen" class="bundle-chosen"></div>
    <div class="bundle-sec"><b>从书库添加作品</b></div>
    <input type="search" id="bundleSearch" class="bundle-search" placeholder="搜索作品名或禁漫号" value="${esc(d.q)}">
    <div id="bundleCands" class="bundle-cands"></div>
  </div>`;
  const foot = `<span class="spacer"></span><button class="btn" data-close>取消</button>
    <button class="btn primary" id="bundleSave">${d.editId ? '保存合集' : '创建合集'}</button>`;
  modal(d.editId ? '编辑合集' : '制作合集', body, foot, false);
  paintBundleChosen();
  const input = $('#bundleTitle');
  input.oninput = e => { d.title = e.target.value; };
  const search = $('#bundleSearch');
  let timer;
  search.oninput = e => {
    clearTimeout(timer); d.q = e.target.value;
    timer = setTimeout(() => loadBundleCandidates(d.q), 250);
  };
  $('#bundleSave').onclick = saveBundle;
}
function paintBundleChosen() {
  const d = state.bundleDraft, box = $('#bundleChosen');
  if (!d || !box) return;
  box.innerHTML = d.ids.length ? d.ids.map((id, i) => {
    const c = knownComic(id);
    const name = d.names?.[id] || c?.title || id;
    // 整行可拖拽重排：按住左侧把手上下拖动即可换位，不必再一步步按 ↑↓。
    // 注意不要用 HTML5 原生 draggable——它会跟页面其它拖拽抢事件，出现消失/闪烁。
    return `<div class="bundle-row" data-bdrag="${i}"><span class="br-grip" title="按住拖动调整顺序">⋮⋮</span><span class="br-no">${i + 1}</span><span class="br-name">${esc(name)}</span>
      <button class="br-btn" data-bmove="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="上移">↑</button>
      <button class="br-btn" data-bmove="${i}" data-dir="1" ${i === d.ids.length - 1 ? 'disabled' : ''} title="下移">↓</button>
      <button class="br-btn danger" data-bremove="${i}" title="移出">×</button></div>`;
  }).join('') : '<div class="hint" style="margin:0">还没有选作品，请在下面搜索并添加（至少 2 部）。</div>';
  setupBundleDrag();
}
/** 分册顺序拖拽：自己用 pointer 事件实现，不碰 HTML5 原生 DnD。
 *  原生 draggable 会接管鼠标、跟页面其它拖拽抢事件，表现为行消失/闪烁/和别的组件串联；
 *  这里只移动「幽灵行 + 插入线」，原列表布局始终不动，所以不会抖。 */
function setupBundleDrag() {
  const box = $('#bundleChosen');
  if (!box) return;
  box.querySelectorAll('.bundle-row').forEach(row => {
    row.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;             // 只认左键
      if (e.target.closest('button')) return; // ↑↓× 按钮照常点击
      startBundleRowDrag(e, row, box);
    });
  });
}

function startBundleRowDrag(e, row, box) {
  const d = state.bundleDraft;
  if (!d || d.ids.length < 2) return;
  e.preventDefault();
  e.stopPropagation();
  const rows = [...box.querySelectorAll('.bundle-row')];
  const from = Number(row.dataset.bdrag);
  const startY = e.clientY;
  const startX = e.clientX;
  const rect = row.getBoundingClientRect();
  let slot = from, lastY = startY, raf = 0, active = false, paintedSlot = -1;
  let ghost = null, marker = null;

  // 插入槽位：0=第1行前，i=第i行前，n=最后一行后。
  const slotAt = y => {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return rows.length;
  };
  const paintMarker = s => {
    if (!marker || s === paintedSlot) return; // 落点没变就不重写，避免每帧都动 DOM
    paintedSlot = s;
    const br = box.getBoundingClientRect();
    const y = (s >= rows.length
      ? rows[rows.length - 1].getBoundingClientRect().bottom
      : rows[s].getBoundingClientRect().top) - br.top + box.scrollTop;
    marker.style.transform = `translateY(${Math.max(0, y)}px)`;
  };
  // 超过 4px 才真正开始拖：纯粹单击（想看名字/点滚动）不会闪一下淡影。
  const begin = () => {
    active = true;
    ghost = row.cloneNode(true);
    ghost.className = 'bundle-row bundle-ghost';
    ghost.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;margin:0;pointer-events:none;z-index:10001`;
    document.body.appendChild(ghost);
    row.classList.add('dragging'); // 原位留淡影占位，布局不塌
    marker = document.createElement('div');
    marker.className = 'bundle-drop-line';
    box.appendChild(marker);
    document.body.classList.add('bundle-dragging');
    paintMarker(slot);
  };
  const autoScroll = () => {
    const br = box.getBoundingClientRect(), edge = 28;
    if (lastY < br.top + edge) box.scrollTop -= 12;
    else if (lastY > br.bottom - edge) box.scrollTop += 12;
  };
  const frame = () => {
    raf = 0;
    if (!active) return;
    ghost.style.transform = `translateY(${lastY - startY}px)`;
    autoScroll();
    slot = slotAt(lastY);
    paintMarker(slot);
  };
  const onMove = ev => {
    lastY = ev.clientY;
    if (!active) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      begin();
    }
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const finish = ev => {
    row.removeEventListener('pointermove', onMove);
    row.removeEventListener('pointerup', finish);
    row.removeEventListener('pointercancel', finish);
    if (raf) cancelAnimationFrame(raf);
    if (ghost) ghost.remove();
    if (marker) marker.remove();
    row.classList.remove('dragging');
    document.body.classList.remove('bundle-dragging');
    try { row.releasePointerCapture?.(ev.pointerId); } catch (_) {}
    if (!active) return;                               // 只是单击，什么都不做
    if (slot === from || slot === from + 1) return;    // 原地或紧邻原位，不动
    const [moved] = d.ids.splice(from, 1);
    d.ids.splice(slot > from ? slot - 1 : slot, 0, moved);
    paintBundleChosen();
  };
  try { row.setPointerCapture(e.pointerId); } catch (_) {}
  row.addEventListener('pointermove', onMove);
  row.addEventListener('pointerup', finish);
  row.addEventListener('pointercancel', finish);
}
function paintBundleCandidates() {
  const d = state.bundleDraft, box = $('#bundleCands');
  if (!d || !box) return;
  const list = d.candidates || [];
  box.innerHTML = list.length ? list.map(c =>
    `<div class="bundle-row cand"><span class="br-name">${esc(c.title)}${c.code ? ` <small>${esc(c.code)}</small>` : ''}</span>
      <button class="br-btn" data-badd="${esc(c.id)}" ${d.ids.includes(c.id) ? 'disabled' : ''}>${d.ids.includes(c.id) ? '已加' : '+ 添加'}</button></div>`).join('')
    : '<div class="hint" style="margin:0">没有找到作品，换个关键词试试。</div>';
}
async function saveBundle() {
  const d = state.bundleDraft;
  if (!d) return;
  if (d.ids.length < 2) return toast('至少需要 2 部作品才能制作合集');
  const fromDetail = state.view === 'detail' && state.comicId ? state.comicId : '';
  try {
    const r = await api(d.editId ? '/api/bundles/edit' : '/api/bundles', {
      method: 'POST', body: { id: d.editId, title: d.title.trim(), ids: d.ids }
    });
    closeModal(); state.bundleDraft = null;
    toast(r.message || '合集已保存');
    if (fromDetail && r.bundle?.id) {
      // 只刷新导航数据，不走 bootstrap→render：来源作品此时已成为合集成员，
      // 再 render 它会被「成员自动跳合集」的规则重定向，打乱返回栈。
      state.boot = await api('/api/bootstrap');
      renderNav(); renderTags();
      // 进入合集详情，不把来源作品记进返回栈/「返回上一本」链：
      // 它是成员，回到它会被弹回合集，看起来就是「点返回没反应」。返回应落到原列表页。
      return go('detail', { comicId: r.bundle.id, _noNest: true }, true);
    }
    await bootstrap();
  } catch (e) { toast(e.message); }
}
async function dissolveCurrentBundle() {
  const c = state.detail;
  if (!c?.isBundle) return;
  const yes = await askConfirm('解散合集', `<div style="font-size:13px;color:#666;line-height:1.9">解散「${esc(c.title)}」后，其中 ${c.bundleItems?.length || 0} 部作品会全部回到书库，可正常单独阅读。<br><b>不会删除任何作品或本地文件夹</b>；合集本身的评分书评会一并移除。</div>`, '解散合集');
  if (!yes) return;
  try {
    const r = await api('/api/bundles/dissolve', { method: 'POST', body: { id: c.id } });
    await bootstrap();
    toast(r.message);
    go('library');
  } catch (e) { toast(e.message); }
}
async function bundleFromSelection() {
  const ids = [...state.selected].filter(id => !knownComic(id)?.isBundle);
  if (ids.length < 2) return toast('请至少选择 2 部作品（合集不能套合集）');
  state.selectMode = false; state.selected.clear();
  await openBundleEditor('');
  state.bundleDraft.ids = ids;
  paintBundleChosen();
}

function deleteBar() {
  const n = state.selected.size;
  const dup = isDupFolder();
  return `<div class="delete-bar"><b>${dup ? '检视库删除模式' : '删除模式'}</b><span class="db-hint">${dup ? '勾选要处置的检视库作品；有实体移入回收站（可还原），无实体只清记录，正主不受影响' : '框选或点圆圈选择；收藏作品可取消收藏或移入回收站，其他作品移入回收站'}</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选</button>
    <button class="btn small" id="bundleSelected" ${n >= 2 ? '' : 'disabled'}>做成合集</button>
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
/** 失败库选择模式：只对选中的那几部动手，不必整库清掉。 */
function failedSelectBar() {
  const n = state.selected.size;
  return `<div class="delete-bar"><b>选择模式</b><span class="db-hint">框选或点圆圈选择作品，可只移出/只重抓所选（文件本来就在原书库，移出不会移动文件）</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选本页</button>
    <button class="btn small" id="failedRetrySel" ${n ? '' : 'disabled'}>重抓所选</button>
    <button class="btn small primary" id="failedRestoreSel" ${n ? '' : 'disabled'}>移出所选</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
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
  const bs = $('#bundleSelected');
  if (bs) bs.disabled = n < 2;
  // 失败库选择栏：没选任何作品时两个动作都不可点
  const fr = $('#failedRestoreSel'), fx = $('#failedRetrySel');
  if (fr) { fr.disabled = !n; fr.textContent = n ? `移出所选 (${n})` : '移出所选'; }
  if (fx) { fx.disabled = !n; fx.textContent = n ? `重抓所选 (${n})` : '重抓所选'; }
}
async function deleteSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  // 检视库是真实文件夹（duplicates/），通用删除接口按原书库路径处理会不对，走专用接口。
  if (isDupFolder()) {
    const names = ids.map(id => knownComic(id)?.title || id);
    const yes = await askConfirm('删除检视库作品',
      `<div style="font-size:13px;color:#666;line-height:1.9">已勾选 <b>${ids.length}</b> 部：${esc(names.slice(0, 5).join('、'))}${names.length > 5 ? ' 等' : ''}<br>
      有实体文件夹的移入<b>回收站</b>（可还原或彻底删除），没有实体的纯影子记录只移除软件内记录；<b>原书库里的正主不受影响</b>。</div>`,
      '确认删除');
    if (!yes) return;
    try {
      const r = await api('/api/duplicates/delete', { method: 'POST', body: { ids } });
      state.selectMode = false; state.selected.clear();
      await bootstrap(); await render();
      const n = (r.deleted?.length || 0) + (r.removed?.length || 0);
      toast(`已删除 ${n} 部${r.removed?.length ? `（其中 ${r.removed.length} 部无实体，仅清记录）` : ''}${r.failed?.length ? `，${r.failed.length} 部失败` : ''}`);
    } catch (e) { toast(e.message); }
    return;
  }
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
    const wasFav = !!c?.favorite;
    try {
      await api(`/api/comics/${id}/favorite`, { method: 'POST', body: wasFav ? { value: false } : { value: true } });
      await bootstrap();
      toast(wasFav ? '已取消收藏' : '已收藏');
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
    state.selectMode = false; state.selected.clear();
    await bootstrap(); await render();
    toast(`已移出失败栏 ${r.restored.length} 部（文件留在原书库）` + (r.failed.length ? `，${r.failed.length} 部失败：${r.failed.map(f => f.error).join('；')}` : ''));
  } catch (e) { toast(e.message); }
}
/** 失败栏重抓：清标记 → 回到待抓取列表 → 启动批量抓取，并跳到设置页看进度。
 *  传 ids 时只重抓这几部（选择模式下「重抓所选」），不传则整库。 */
async function retryFailedItems(ids) {
  try {
    const body = Array.isArray(ids) && ids.length ? { ids } : {};
    const r = await api('/api/failed/retry', { method: 'POST', body });
    if (!r.started) return toast(r.message || '没有需要重抓的作品');
    state.selectMode = false; state.selected.clear();
    toast(`已移出失败栏 ${r.restored || 0} 部，开始重抓 ${r.total} 部`);
    await bootstrap();
    await go('settings');
    const sc = $('#batchScope'); if (sc) sc.value = 'failed';
    stopBatchPoll();
    batchPollTimer = setInterval(pollBatchFetch, 1200);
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
function applyReaderBg() {
  const st = $('#rStage'); if (!st) return;
  const c = currentBg();
  if (st.classList.contains('book-mode')) { st.style.background = ''; st.style.setProperty('--bk-tint', c); }
  else { st.style.background = c; st.style.removeProperty('--bk-tint'); }
}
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
/* ---------------- 通用快捷键面板 ---------------- */
const HOTKEY_ACTIONS = [
  { key: 'hotkeyImportMeta', name: '从剪贴板导入元数据', scope: '任意界面', def: 'Ctrl+Shift+KeyV', desc: '读取浏览器复制的作品页，自动认出作品并写回' },
  { key: 'hotkeyAutoRead',   name: '自动阅读',           scope: '阅读器内', def: DEFAULT_AUTO_HOTKEY, desc: '进入 / 重新开始自动翻页' },
  { key: 'hotkeyFetchMeta',  name: '抓取当前作品',       scope: '详情页',   def: 'Ctrl+Shift+KeyF', desc: '对当前作品执行一次在线抓取' },
  { key: 'hotkeyFullscreen', name: '全屏 / 退出全屏',    scope: '阅读器内', def: 'F11',             desc: '收起 / 唤出上下栏' },
  { key: 'hotkeyBack',       name: '返回上一页',         scope: '非阅读器', def: 'Alt+ArrowLeft',   desc: '沿软件内导航历史回退' },
];
let hotkeyCapture = null; // 正在录入的动作 key，或 null

/** 取某动作当前生效的快捷键；空串=用户已清除，该动作不响应。 */
function actionKey(key) {
  const s = state.boot?.settings || {};
  if (key === 'hotkeyAutoRead') {
    // 老数据没有 hotkeyAutoRead 字段：沿用旧的 autoReadHotkey，保证自定义值不丢。
    // 字段存在且为空串，才是用户主动「清除」。
    if ('hotkeyAutoRead' in s) return s.hotkeyAutoRead || '';
    return typeof s.autoReadHotkey === 'string' ? s.autoReadHotkey : DEFAULT_AUTO_HOTKEY;
  }
  const a = HOTKEY_ACTIONS.find(x => x.key === key);
  const v = s[key];
  return typeof v === 'string' ? v : (a ? a.def : '');
}
function currentHotkey() { return actionKey('hotkeyAutoRead'); }
function hotkeyConflict(combo, exceptKey) {
  if (!combo) return null;
  return HOTKEY_ACTIONS.find(a => a.key !== exceptKey && actionKey(a.key) === combo) || null;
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
/** 设置页快捷键面板的每一行：动作说明 + 当前组合 + 录制 / 默认 / 清除。 */
function hotkeyRowsHtml() {
  return HOTKEY_ACTIONS.map(a => {
    const combo = actionKey(a.key), capturing = hotkeyCapture === a.key;
    const conflict = hotkeyConflict(combo, a.key);
    return `<div class="hk-row">
      <div class="hk-label"><b>${esc(a.name)}</b><span>${esc(a.scope)} · ${esc(a.desc)}</span></div>
      <div class="hk-btns">
        <button class="btn small ${capturing ? 'primary capturing' : ''}" data-hkset="${a.key}">${esc(capturing ? '请按下组合键…' : hotkeyLabel(combo))}</button>
        <button class="btn small" data-hkdefault="${a.key}">默认</button>
        <button class="btn small" data-hkclear="${a.key}">清除</button>
        <span class="hk-warn" data-hkwarn="${a.key}"${conflict ? '' : ' hidden'}>${conflict ? '与「' + esc(conflict.name) + '」冲突' : ''}</span>
      </div>
    </div>`;
  }).join('');
}

/** 只更新面板里的按钮与冲突提示，不整页重绘（避免丢掉设置页尚未保存的输入）。 */
function renderHotkeyPanel() {
  for (const a of HOTKEY_ACTIONS) {
    const b = document.querySelector(`[data-hkset="${a.key}"]`);
    if (b) {
      const capturing = hotkeyCapture === a.key;
      b.textContent = capturing ? '请按下组合键…' : hotkeyLabel(actionKey(a.key));
      b.classList.toggle('primary', capturing);
      b.classList.toggle('capturing', capturing);
    }
    const w = document.querySelector(`[data-hkwarn="${a.key}"]`);
    if (w) {
      const c = hotkeyConflict(actionKey(a.key), a.key);
      w.textContent = c ? `与「${c.name}」冲突` : '';
      w.hidden = !c;
    }
  }
}
async function saveHotkey(key, combo) {
  const a = HOTKEY_ACTIONS.find(x => x.key === key);
  if (!a) return;
  const body = { [key]: combo };
  if (key === 'hotkeyAutoRead') body.autoReadHotkey = combo; // 与旧字段保持同步，清除也生效
  // 同一组合不能绑两个动作：自动清掉被占用的那个，避免「按了没反应」。
  const cleared = [];
  if (combo) for (const other of HOTKEY_ACTIONS) {
    if (other.key === key || actionKey(other.key) !== combo) continue;
    body[other.key] = '';
    if (other.key === 'hotkeyAutoRead') body.autoReadHotkey = '';
    cleared.push(other.name);
  }
  try {
    const r = await api('/api/settings', { method: 'POST', body });
    state.boot.settings = r.settings;
    renderHotkeyPanel();
    toast(combo
      ? `${a.name}已设为 ${hotkeyLabel(combo)}${cleared.length ? '（已清除冲突：' + cleared.join('、') + '）' : ''}`
      : `${a.name}快捷键已清除`);
  } catch (e) { toast(e.message); }
}
document.addEventListener('keydown', e => {
  if (!hotkeyCapture) return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === 'Escape' || e.code === 'Escape') { hotkeyCapture = null; renderHotkeyPanel(); return toast('已取消录入'); }
  const combo = comboFromEvent(e);
  if (!combo) return; // 只按修饰键时继续等待
  const key = hotkeyCapture;
  hotkeyCapture = null;
  saveHotkey(key, combo);
}, true);

/* ---------------- 设置 / 标签 / 排序 ---------------- */
/** 无效标签库支持的字段（value 与后端 store 的 META_FIELDS 一致）。 */
const IGN_FIELDS = [['tags', '分类标签'], ['authors', '作者'], ['characters', '登场人物'], ['works', '原作']];
function ignFieldLabel(f) { return (IGN_FIELDS.find(x => x[0] === f) || [f, f])[1]; }
/** 设置页里已设的无效标签：字段名 + 标签 + 解除按钮。 */
function ignoredTagChips() {
  const items = state.boot?.ignoredTags || [];
  if (!items.length) return '<div class="hint" style="margin:0">还没有设置任何无效标签。</div>';
  return items.map(t => `<span class="chip ign-chip" title="${esc(ignFieldLabel(t.field))} · ${esc(t.name)}"><b>${esc(ignFieldLabel(t.field))}</b>${esc(t.name)}<button type="button" class="ign-del" data-ignfield="${esc(t.field)}" data-igndel="${esc(t.name)}" title="从无效标签库移除（不再自动清理，下次抓取会重新写回）">×</button></span>`).join('');
}

/** 设置页左侧分类：用 body 上的 data 属性控制显示哪一组，类似 Windows 设置的分区导航。 */
function applySettingsCategory() {
  const cat = state.harmonySettingCat || 'security';
  document.body.dataset.settingsCat = cat;
  document.querySelectorAll('.settings-cat').forEach(b => b.classList.toggle('active', b.dataset.settingscat === cat));
}
function viewSettings() {
  const s = state.boot.settings, dh = habitById(s.defaultHabitId);
  return `<div class="settings-page">
  <div class="page-head"><h1>设置</h1><span class="sub">安全、个性化与通用设置分区管理；修改后记得点顶部保存</span></div>
  <div class="settings-savebar"><span class="hint" style="margin:0">显示、阅读、快捷键等改动点「保存设置」即可；禁漫账号填完离开输入框会自动保存</span><span class="spacer"></span><button class="btn primary small" id="saveSettings">保存设置</button></div>
  <div class="settings-layout">
    <nav class="settings-cats" aria-label="设置分类">
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'security' ? 'active' : ''}" data-settingscat="security"><svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.4 8.4-8 9-4.6-.6-8-4-8-9V6z"/></svg><span>安全设置</span><small>和谐模式 · 密保 · 无效标签</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'personal' ? 'active' : ''}" data-settingscat="personal"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/></svg><span>个性化设置</span><small>阅读习惯 · 背景主题</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'general' ? 'active' : ''}" data-settingscat="general"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="17" r="2"/></svg><span>通用设置</span><small>显示 · 快捷键 · 抓取与书库</small></button>
    </nav>
    <div class="settings-groups">
  <section class="set-card" id="setHarmony" data-setcat="security"><h2>和谐模式</h2>
    <label class="opt-row" style="margin-top:0"><input type="checkbox" id="setHarmonyDefault" ${s.harmonyDefaultOn ? 'checked' : ''}>启动时默认开启和谐模式</label>
    <div class="hint" style="margin:0 0 12px">开启后所有封面、作品名与标签都会模糊；<b>未设置密码时可自由进出</b>，设置后进/出都需要校验。带豁免标签的作品不打码。</div>
    <div class="form-row"><label>密码类型</label>
      <select id="harmonyPassType"><option value="pin" ${s.harmonyPassType !== 'gesture' ? 'selected' : ''}>纯数字密码</option><option value="gesture" ${s.harmonyPassType === 'gesture' ? 'selected' : ''}>九宫格手势</option></select>
      <button class="btn small primary" id="harmonySetPass">设置 / 修改密码</button>
      <button class="btn small danger" id="harmonyClearPass" ${s.harmonyPassSet ? '' : 'disabled'}>清除密码</button>
      <span class="hint" style="margin:0">${s.harmonyPassSet ? '已设置密码' : '未设置密码'}</span></div>
    <div class="security-qa" id="harmonyQa">
      ${HARMONY_QUESTIONS.map((q, i) => `<div class="form-row"><label>${esc(q)}</label><input type="text" id="harmonyQ${i}" autocomplete="off" placeholder="${s.harmonySecuritySet ? '已设置，留空表示不修改' : '填写答案'}"></div>`).join('')}
      <div class="form-row"><label>&nbsp;</label><button class="btn small" id="harmonySaveQa">保存密保答案</button>
        <span class="hint" style="margin:0">至少填一题；设置/修改密码时三题答对任意一题即可</span></div>
    </div>
    <div class="form-row" style="margin-top:14px"><label>豁免标签</label><input type="text" id="harmonyExempt" value="${esc((s.harmonyExemptTags || []).join(', '))}" placeholder="逗号分隔，如：全年龄, 已打码"></div>
    <div class="hint" style="margin:0">预留接口：命中这些标签（分类 / 作者 / 人物 / 原作任一字段）的作品不会被和谐模糊；合集按成员标签并集判断。</div>
  </section>
  <section class="set-card" id="setGeneral" data-setcat="general"><h2>常规</h2>
  <div class="form-row"><label>显示名称</label><input type="text" id="setName" value="${esc(state.profile.user.name)}"><button class="btn small" id="saveName">保存</button></div>
  <div class="form-row"><label>每行本数</label><select id="setPerRow">${Array.from({length:11},(_,i)=>i+2).map(n=>`<option value="${n}" ${n===(Number(s.perRow)||8)?'selected':''}>${n} 本</option>`).join('')}</select>
    <span class="hint" style="margin:0">选择后立即生效；封面等比缩放，默认 8 本</span></div>
  <div class="form-row"><label>阅读历史保留</label><input type="number" id="setHistoryLimit" min="1" max="500" step="1" value="${historyCap()}">
    <span class="hint" style="margin:0">最近读过的作品保留几本（1–500，默认 50）。只存阅读记录，不影响运行速度</span></div>
  </section>
  <section class="set-card" id="setHabit" data-setcat="personal"><h2>阅读习惯</h2>
    <div class="hint" style="margin:0 0 10px">默认组合：<b id="habitCurrent">${esc(dh.name)}</b>；阅读页可为某部作品单独设置，单独设置优先</div>
    <div class="hint" style="margin:0;font-weight:600;color:#555">每屏页数</div>
    <div class="habit-opts">${HABIT_PAGES.map(([id, , name]) => `<button class="habit-opt ${String(dh.pages) === id ? 'active' : ''}" data-defaulthabitpages="${id}">${name}</button>`).join('')}</div>
    <div class="hint" style="margin:0;font-weight:600;color:#555">阅读方向</div>
    <div class="habit-opts">${HABIT_DIRS.map(([id, name]) => `<button class="habit-opt ${dh.direction === id ? 'active' : ''}" data-defaulthabitdir="${id}">${name}</button>`).join('')}</div>
  </section>
  <section class="set-card" id="setIgnored" data-setcat="security"><h2>无效标签库</h2>
    <div class="hint" style="margin:0 0 10px">有人乱填标签会让作品定位失准。加进来之后，系统会<b>只在该字段内</b>搜索全库同名标签并删除（不区分大小写，不做包含匹配）：例如把「登场人物 · 恶心黄毛」设为无效，只清理各作品的登场人物，不影响分类标签里的同名项。<b>之后无论自动抓取、手工添加还是合集编辑，都不会再写回；详情、卡片和标签库也不再显示。</b></div>
    <div class="form-row"><label>添加无效标签</label>
      <select id="ignField">${IGN_FIELDS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <input type="text" id="ignName" placeholder="要屏蔽的标签名，如：恶心黄毛" maxlength="60">
      <button class="btn primary small" id="ignAdd">加入并清理</button></div>
    <details class="ign-details"><summary>已屏蔽标签（<b>${(state.boot.ignoredTags || []).length}</b> 条，点开查看/解除）</summary>
      <div class="ign-list" id="ignList">${ignoredTagChips()}</div></details>
    <div class="form-row" style="margin-top:12px"><label>&nbsp;</label><button class="btn small" id="ignPurge">按清单重新清理全库</button>
      <span class="hint" id="ignMsg" style="margin:0">已设置 <b>${(state.boot.ignoredTags || []).length}</b> 条 · 展开上方清单可逐条解除</span></div>
  </section>
  <section class="set-card clip-section" id="setClip" data-setcat="general"><h2>数据爬取（推荐）</h2>
    <div class="clip-steps">
      <span><b>1</b> 在浏览器打开作品详情页，等真正加载出内容（别停在 Cloudflare 验证页）</span>
      <span><b>2</b> 按 <kbd>Ctrl</kbd> + <kbd>A</kbd> 全选，再按 <kbd>Ctrl</kbd> + <kbd>C</kbd> 复制</span>
      <span><b>3</b> 切回 IceDay 按 <kbd>${esc(hotkeyLabel(actionKey('hotkeyImportMeta')))}</kbd>，或点下面的按钮</span>
    </div>
    <div class="hint" style="margin:0 0 10px">不经过网络、不受站点验证影响。软件从页面里认出禁漫号，自动匹配到库里的作品，写入作品名、分类标签、作者、登场人物、作品（角色出处）、简介；同号校验会拦住串名，导入后能看到这次抓到的全部字段。</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn primary small" id="clipImportBtn">立即从剪贴板导入</button>
      <button class="btn small" id="clipHelpBtn">复制不到？看详细用法</button>
      <span class="hint" style="margin:0">可连续导入：结果窗口先别关，切去浏览器复制下一部，回来再按一次快捷键</span></div>
  </section>
  <section class="set-card" id="setHotkeys" data-setcat="general"><h2>快捷键</h2>
    <div class="hint" style="margin:0 0 10px">点右侧按钮后按下任意按键或组合键即可录入（按 Esc 取消）；「默认」恢复初始值，「清除」后该动作不再响应快捷键。同一组合被两个动作占用时会自动清掉旧的那个，避免按了没反应。</div>
    <div class="hk-list">${hotkeyRowsHtml()}</div>
  </section>
  <section class="set-card" id="setTheme" data-setcat="personal"><h2>阅读背景颜色</h2>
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
  </section>
  <details class="advanced-net set-card" id="setFetch" data-setcat="general">
    <summary>自动抓取设置（直连 + 软件内抓取窗口）</summary>
    <div class="advanced-body">
      <div class="hint" style="margin:0 0 10px">自动抓取先走软件内置网络直连；站点用 Cloudflare 拦住（「Just a moment」/403）时，会自动用<b>软件内抓取窗口</b>打开页面取一次。窗口里过一次验证就够了，不需要退出浏览器或配置任何参数。遇到镜像域名失效或网络中断会<b>立即停止整批</b>，不会把整批作品误判为失败。</div>
      <label class="opt-row"><input type="checkbox" id="setOnline" ${s.onlineMetadata ? 'checked' : ''}>默认启用在线元数据（添加书库时仍可单独选择）</label>
      <div class="form-row"><label>站点地址</label><input type="text" id="setBase" value="${esc(s.metadataBaseUrl || 'https://18comic.vip')}"></div>
      <div class="form-row" style="margin:-8px 0 4px"><label>常用地址</label><div class="site-presets">
        <button type="button" class="chip click" data-basepreset="https://18comic.vip">18comic.vip</button>
        <button type="button" class="chip click" data-basepreset="https://18comic.org">18comic.org</button>
        <button type="button" class="chip click" data-basepreset="https://jmcomic.me">jmcomic.me</button>
      </div></div>
      <div class="hint" style="margin:-4px 0 10px 120px">填入你浏览器里实际能打开的地址，可填多个（逗号分隔），抓取会依次尝试。<b>18comic.vip 会跳 Cloudflare 验证</b>：软件直连拿不到作品页时，会自动用下面的抓取窗口取（过一次验证即可）。<code>18comic.ink</code> 已失效（作品页会回首页），不要再填。</div>
      <div class="detail-sep" style="margin:6px 0 14px"></div>
      <div class="form-row"><label>网络代理</label><input type="text" id="setProxy" placeholder="留空=用系统代理；off=直连" value="${esc(s.proxy || '')}"></div>
      <div class="hint" style="margin:-4px 0 10px 120px" id="proxyHint">检测到系统代理：<b id="sysProxyLabel">检测中…</b>。留空或填 <code>auto</code> 会自动使用系统代理（如你开的白鲸 VPN）；填 <code>off</code> 则直连；也可手动填代理地址。软件自身的本地访问已自动绕过代理，不受影响。</div>
      <div class="form-row" style="margin:-4px 0 12px"><label>&nbsp;</label><button class="btn small" id="proxyApplyBtn">应用代理</button><button class="btn small" id="proxyTestBtn">测试连通</button><span class="hint" id="proxyResult" style="margin:0"></span></div>
      <div class="detail-sep" style="margin:6px 0 14px"></div>
      <div class="form-row"><label>搜索路径模板</label><input type="text" id="setPath" value="${esc(s.metadataSearchPath || '/search/photos?search_query={code}')}"></div>
      <div class="hint" style="margin:-4px 0 10px 120px"><code>{code}</code> 会被替换成禁漫号；直接按编号打不开详情页时，会用这个路径做站内搜索兜底。</div>
      <div class="detail-sep" style="margin:6px 0 14px"></div>
      <div class="form-row"><label>禁漫账号</label><input type="text" id="setJmUser" placeholder="用户名 / 邮箱" autocomplete="off" value="${esc(s.jmUser || '')}"></div>
      <div class="form-row"><label>密码</label>
        <input type="text" id="setJmPass" autocomplete="off" placeholder="未设置">
        <button class="btn small eye-btn" id="jmPassEye" type="button" title="隐藏密码" aria-label="显示或隐藏密码">${EYE_OFF_ICON}</button>
      </div>
      <div class="form-row" style="margin:6px 0 12px"><label>&nbsp;</label>
        <button class="btn small primary" id="jmSaveBtn">保存账号</button>
        <button class="btn small" id="jmTestBtn">测试登录</button>
        <button class="btn small danger" id="jmClearBtn" ${s.jmPassSet ? '' : 'disabled'}>清除账号</button>
        <span class="hint" id="jmResult" style="margin:0">${s.jmPassSet ? '已配置，抓取以登录态进行' : '未填账号时，也可以直接在下方抓取窗口里登录'}</span></div>
      <div class="hint" style="margin:-6px 0 10px 120px">账号密码<b>填完离开输入框就会自动保存</b>，点「保存账号」也可以；不必再点顶部的「保存设置」。已保存的密码会<b>回填在输入框里</b>，点右侧小眼睛可切换显示/隐藏。</div>
      <div class="hint" style="margin:-4px 0 10px 120px">填了账号就<b>以登录为前提抓取</b>：登录失败会直接报错，不会退回匿名抓取（否则会拿到一份看起来正常、实际缺标签的数据）。登录后站点会多返回一部分未登录看不到的标签、人物、原作。账号密码只存本机 <code>data/library.json</code>，不上传。<br>不想填账号也行：点下面的<b>「打开抓取窗口」</b>在窗口里登录禁漫，那条路的登录态同样生效（不依赖 Python），测试登录会直接认它。</div>
      <div class="detail-sep" style="margin:6px 0 14px"></div>
      <label class="opt-row"><input type="checkbox" id="setBrowserFetch" ${s.browserFetch !== false ? 'checked' : ''}>站点被 Cloudflare 拦住时，自动用软件内抓取窗口</label>
      <div class="hint" style="margin:0 0 10px">软件直连拿不到「Just a moment」这类验证页时，会自动用下面这个抓取窗口打开页面。窗口里点一下验证即可，Cookie 会留在本机，之后批量抓取全程复用。<b>不用退出浏览器，也不用任何命令行参数。</b></div>
      <div class="form-row" style="margin:-4px 0 8px"><label>&nbsp;</label>
        <button class="btn primary small" id="browserOpenBtn">打开抓取窗口</button>
        <button class="btn small" id="browserCheckBtn">检测状态</button>
        <span class="hint" id="browserResult" style="margin:0">未检测</span></div>
      <div class="form-row" style="margin:-4px 0 4px"><label>&nbsp;</label>
        <button class="lnk" id="browserCloseBtn">关闭抓取窗口</button>
        <span class="hint" id="browserDetail" style="margin:0"></span></div>
    </div>
  </details>
  <section class="set-card" id="setBatch" data-setcat="general"><h2>批量抓取元数据</h2>
    <div class="hint" style="margin:0 0 8px">按禁漫号从禁漫天堂抓取标签、作者、作品（角色出处）、登场人物、简介等；<b>已抓取过的作品自动跳过</b>，没有禁漫号的也会跳过，<b>你自己打过标签的作品同样跳过</b>（不覆盖你的标注，需要时可在作品详情里单独点抓取）。直连被 Cloudflare 拦住时会自动借软件内抓取窗口抓取；站点验证、镜像域名失效或网络中断会立即停止整批并保留已抓到的部分，不会把整批误判为失败。</div>
    <div class="form-row"><label>抓取范围</label><select id="batchScope">
      <option value="pending">待抓取作品（跳过已抓取与失败库）</option>
      <option value="failed">抓取失败库里的作品（重抓）</option>
      <option value="all">全部作品（重抓全库，含已抓取过、合集成员）</option>
    </select></div>
    <div class="hint" style="margin:-4px 0 10px 120px">失败库里混有<b>软件错误导致的误标</b>（如站点地址失效时整批被判失败）。选「抓取失败库里的作品」可只重抓这一批：成功后自动移出失败栏，仍失败的会更新原因并留在失败栏。<br>选「全部作品」会重抓<b>所有有禁漫号的作品</b>，用来修「以前抓少了标签/作者」的情况：<b>合集里的成员各自单独抓</b>（合集只是合并显示，不会解散、不会改文件夹），抓到的标签若在<b>无效标签库</b>里会被当场删掉；这次没抓到的作品<b>保留原有数据、不会进失败库</b>。<br>待抓取 <b id="batchPending">—</b> 部 · 失败库可重抓 <b id="batchFailedPending">—</b> 部 · 全库可重抓 <b id="batchAll">—</b> 部 · 已手动打标签跳过 <b id="batchManual">—</b> 部。</div>
    <label class="opt-row" style="margin:0 0 8px 120px"><input type="checkbox" id="batchIncludeManual" ${state.batchIncludeManual ? 'checked' : ''}>重抓全库时，连我手动标注过的作品也一起覆写（默认跳过以保护你的标注）</label>
    <div class="form-row"><label>&nbsp;</label><button class="btn primary small" id="batchFetchBtn">开始批量抓取</button><button class="btn small danger" id="batchCancelBtn" hidden>取消抓取</button><button class="btn small" id="failedListBtn">打开失败名单</button><button class="btn small" id="failedOpenBtn">打开名单位置</button></div>
    <div class="hint" id="batchStatus" style="margin:0"></div>
  </section>
  <section class="set-card" id="setDuplicates" data-setcat="general"><h2>重复作品</h2>
    <div class="hint" style="margin:0 0 10px">名称或禁漫号相同的作品会被视为重复。确认后把重复的那份移入左栏「重复检视库」，可在那里把正主与重复件<b>并排比对</b>，误判可一键移回原书库；正主数据不受影响。检视库就是普通书库，可像其他书库一样点开浏览。</div>
    <div class="hint" style="margin:0 0 10px">待处理：<b id="dupPendingCount">—</b> 个 · 检视库中：<b id="dupMovedCount">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn small" id="dupScanBtn">检测并处理重复</button><button class="btn small" id="dupOpenBtn">打开检视库文件夹</button></div>
  </section>
  <section class="set-card" id="setLost" data-setcat="general"><h2>失联作品</h2>
    <div class="hint" style="margin:0 0 10px">书库里记录的作品，若本地文件夹已被删除或移走，点「刷新」后会自动标为失联并从列表隐藏；评分、书评、收藏与阅读进度都保留。文件夹放回来后再次刷新即可自动恢复。</div>
    <div class="hint" style="margin:0 0 10px">当前失联：<b id="lostCount">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn small danger" id="purgeLostBtn">清理全部失联记录</button></div>
  </section>
  <section class="set-card" id="setFolders" data-setcat="general"><h2>已添加的书库</h2>
  <div class="hint" style="margin:0 0 10px">左侧书库列表可<b>长按 0.1 秒后拖动</b>调整顺序：拖到目标书库的上半部会插到它前面、下半部插到它后面；顺序自动保存，重启后不变。</div>
  ${state.boot.folders.length ? state.boot.folders.map(f => `<div class="preview-row"><div class="pinfo"><div class="ptitle">${esc(f.path)}${f.exists ? '' : ' <span class="missing-tag">书库缺失</span>'}</div>
    <div class="pmeta">添加于 ${esc(f.addedAt.slice(0, 10))} · ${f.count} 部${f.exists ? '' : ' · 点顶栏「刷新」可移除'}</div></div><button class="btn small" data-rmfolder="${esc(f.path)}">移除</button></div>`).join('')
    : '<div class="hint">尚未添加书库</div>'}
  </section>
    </div>
  </div>
  <div class="settings-foot">IceDay v0.35 · 数据保存在 <code>data/library.json</code> · 图片始终从本地磁盘读取</div>
  </div>`;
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
// 合集顺序播放：{ bundleId, items: [{id,title,order}], idx }；null 表示普通单本阅读
let seqMode = null;
let seqTipTimer = 0, seqBusy = false;
const HABIT_DIRS = [['ltr', '从左到右'], ['rtl', '从右到左'], ['down', '向下阅读']];
const HABIT_PAGES = [['1', 1, '单页'], ['2', 2, '双页']];
function habitList() { return state.boot?.readerHabits || []; }
function habitById(id) { return habitList().find(h => h.id === id) || habitList()[0] || { id: '1-ltr', pages: 1, direction: 'ltr', name: '单页 · 从左到右' }; }
/** 作品单独设置优先，否则跟随设置页的默认习惯。 */
function currentHabitId() { return reader?.comic.habitId || state.boot?.settings?.defaultHabitId || '1-ltr'; }
function habit() { return habitById(currentHabitId()); }
/** 真实书页模式：只在左右翻页下生效，且固定双页摊开（一本摊开的书）。 */
function bookModeOn() {
  return !!state.boot?.settings?.bookMode && habit().direction !== 'down';
}
function habitStep() { return bookModeOn() ? 2 : (habit().pages || 1); }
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
    if (reader.index >= last) {
      // 顺序播放中读到本作最后一页：自动接下一部，不打断阅读。
      if (seqMode && seqMode.idx < seqMode.items.length - 1) { seqGo(1); return; }
      return stopAutoRead('已读到最后一页，自动阅读已停止');
    }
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
/* ---- Ctrl + 滚轮缩放漫画：以鼠标为锚点，放大后可拖动平移 ---- */
const ZOOM_MIN = 0.5, ZOOM_MAX = 5;
const readerZoom = { z: 1, x: 0, y: 0 };
const zoomDrag = { on: false, moved: false, x0: 0, y0: 0, sx: 0, sy: 0 };
let zoomDragBound = false;
function clampZoom(z) { return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z)); }
function applyZoom() {
  const layer = $('#rZoomLayer'), st = $('#rStage'), z = readerZoom.z;
  if (layer) layer.style.transform = (z === 1 && !readerZoom.x && !readerZoom.y)
    ? '' : `translate(${readerZoom.x}px, ${readerZoom.y}px) scale(${z})`;
  if (st) st.classList.toggle('zoomed', z > 1.001);
  const info = $('#rZoomInfo');
  if (info) { info.textContent = Math.round(z * 100) + '%'; info.hidden = z > 0.999 && z < 1.001; }
}
function resetZoom() { readerZoom.z = 1; readerZoom.x = 0; readerZoom.y = 0; zoomDrag.on = false; zoomDrag.moved = false; applyZoom(); }
function zoomBy(factor) {
  const old = readerZoom.z, nz = clampZoom(old * factor), k = nz / old;
  if (Math.abs(nz - old) < 0.0001) return;
  readerZoom.z = nz;
  // 缩小到 100% 以下时画面自动居中，不需要（也无法）平移；复位交给按钮 / Ctrl+0。
  if (nz <= 1) { readerZoom.x = 0; readerZoom.y = 0; }
  else { readerZoom.x *= k; readerZoom.y *= k; }
  applyZoom();
}
/** Ctrl+滚轮：鼠标指针下的画面点缩放前后保持不动，缩放手感与看图软件一致。 */
function zoomAt(e) {
  const st = $('#rStage'); if (!st) return;
  const r = st.getBoundingClientRect();
  const mx = e.clientX - (r.left + r.width / 2);
  const my = e.clientY - (r.top + r.height / 2);
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
  const old = readerZoom.z;
  const nz = clampZoom(old * Math.exp(-e.deltaY * unit * 0.002));
  if (Math.abs(nz - old) < 0.0001) return;
  const px = (mx - readerZoom.x) / old, py = (my - readerZoom.y) / old;
  readerZoom.z = nz;
  if (nz <= 1) { readerZoom.x = 0; readerZoom.y = 0; }
  else { readerZoom.x = mx - nz * px; readerZoom.y = my - nz * py; }
  applyZoom();
}
/** 放大后按住拖动平移；拖动结束拦下那次 click，避免误翻页。 */
function onZoomDragMove(e) {
  if (!zoomDrag.on) return;
  if (e.buttons === 0) return onZoomDragEnd(); // 指针在窗口外松开时收尾，避免拖拽状态卡住
  const dx = e.clientX - zoomDrag.x0, dy = e.clientY - zoomDrag.y0;
  if (!zoomDrag.moved && Math.hypot(dx, dy) < 4) return;
  zoomDrag.moved = true;
  readerZoom.x = zoomDrag.sx + dx; readerZoom.y = zoomDrag.sy + dy;
  applyZoom();
  $('#rStage')?.classList.add('dragging');
}
function onZoomDragEnd() {
  if (!zoomDrag.on) return;
  zoomDrag.on = false;
  $('#rStage')?.classList.remove('dragging');
}
function bindZoomDrag() {
  const st = $('#rStage'); if (!st) return;
  st.addEventListener('mousedown', e => {
    if (!reader || readerZoom.z <= 1.001 || e.button !== 0) return;
    zoomDrag.on = true; zoomDrag.moved = false;
    zoomDrag.x0 = e.clientX; zoomDrag.y0 = e.clientY;
    zoomDrag.sx = readerZoom.x; zoomDrag.sy = readerZoom.y;
  });
  st.addEventListener('click', e => {
    if (!zoomDrag.moved) return;
    e.stopPropagation(); e.preventDefault(); zoomDrag.moved = false;
  }, true);
  if (!zoomDragBound) { // 全局监听只挂一次，避免每次开阅读器重复绑定
    zoomDragBound = true;
    document.addEventListener('mousemove', onZoomDragMove);
    document.addEventListener('mouseup', onZoomDragEnd);
  }
}
const hold = { dir: 0, raf: 0, start: 0, last: 0 };
let progressAt = 0, lastProgressPage = -1, topRefreshRaf = 0;

function scrollEl() { return $('#rScroll'); }
function groupCount() { return reader ? Math.ceil(reader.comic.pageUrls.length / habitStep()) : 0; }
function clampGroup(g) { return Math.max(0, Math.min(groupCount() - 1, Math.round(g))); }
function maxScroll() { const s = scrollEl(); return s ? Math.max(0, s.scrollHeight - s.clientHeight) : 0; }
function setScreenHeight() { const p = $('#rPages'), s = scrollEl(); if (p && s) p.style.setProperty('--screen-h', s.clientHeight + 'px'); }
function refreshTops() {
  const s = scrollEl(), p = $('#rPages'); if (!s || !p) return;
  // 用布局 offsetTop 而非 getBoundingClientRect：缩放层的 transform 会把 rect 放大 z 倍，
  // 而 scrollTop 始终按布局坐标计，两者混算会让按组滚动定位错页。offsetTop 不受 transform 影响。
  const base = p.offsetTop;
  scr.tops = [...p.children].map(el => el.offsetTop - base);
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
  if (!force && lastProgressPage !== -1 && now - progressAt < 400) return Promise.resolve();
  progressAt = now;
  if (lastProgressPage === page) return Promise.resolve();
  lastProgressPage = page;
  // 返回 Promise：阅读退出后要等这一页落盘，再刷新详情，避免读到旧进度。
  return api('/api/comics/' + reader.comic.id + '/progress', { method: 'POST', body: { page } }).catch(() => {});
}
/* ---- 阅读进度条：拖动 / 点击翻页，拖动时实时换页但不逐页落盘 ---- */
const seekDrag = { on: false, group: -1 };
/** 从右到左阅读时进度条整条镜像：右端为第 1 页，向左拖动才是往后翻。 */
function seekRtl() { return !!reader && habit().direction === 'rtl'; }
function seekTotal() { return reader ? Math.max(1, groupCount()) : 1; }
function seekRatio(g) { const n = seekTotal(); return n <= 1 ? 1 : Math.max(0, Math.min(1, g / (n - 1))); }
function seekGroupFromX(clientX) {
  const t = $('#rSeekTrack'); if (!t) return 0;
  const r = t.getBoundingClientRect();
  const raw = (clientX - r.left) / (r.width || 1);
  const p = seekRtl() ? 1 - raw : raw; // RTL：右端为起点，往左推进
  return clampGroup(Math.round(Math.max(0, Math.min(1, p)) * (seekTotal() - 1)));
}
function seekTip(g) {
  const n = reader.comic.pageUrls.length, step = habitStep();
  const a = g * step + 1, b = Math.min(a + step - 1, n);
  return (b > a ? `${a}-${b}` : `${a}`) + ` / ${n} 页`;
}
/** 画进度条；tipText 为空则隐藏气泡，tipX 是轨道内像素坐标。 */
function paintSeek(ratio, tipX, tipText) {
  const fill = $('#rSeekFill'), thumb = $('#rSeekThumb'), tip = $('#rSeekTip'), seek = $('#rSeek');
  const rtl = seekRtl();
  // RTL 时填充从右端长起、滑块贴右端定位，视觉方向与拖动方向一致。
  if (fill) { fill.style.width = (ratio * 100) + '%'; fill.style.left = rtl ? 'auto' : '0'; fill.style.right = rtl ? '0' : 'auto'; }
  if (thumb) {
    thumb.style.left = rtl ? 'auto' : (ratio * 100) + '%';
    thumb.style.right = rtl ? (ratio * 100) + '%' : 'auto';
    thumb.style.transform = rtl ? 'translate(50%,-50%)' : 'translate(-50%,-50%)';
  }
  if (tip) {
    tip.hidden = !tipText;
    if (tipText) {
      tip.textContent = tipText;
      const t = $('#rSeekTrack');
      if (t) {
        const w = t.getBoundingClientRect().width || 1, off = t.offsetLeft; // 轨道两侧有 24px 内边距
        tip.style.left = Math.max(off + 48, Math.min(off + w - 48, off + (tipX || 0))) + 'px';
      }
    }
  }
  if (seek) seek.classList.toggle('dragging', seekDrag.on);
}
/** 由显示页变化驱动；拖动中滑块跟随鼠标，不被 show() 回写。 */
function updateSeek() {
  if (!reader || seekDrag.on) return;
  paintSeek(seekRatio(Math.round(reader.index / habitStep())));
}
function seekTo(g) {
  g = clampGroup(g);
  if (g === seekDrag.group) return;
  seekDrag.group = g;
  // fromAuto=true 避免实时换页时反复弹「自动阅读已停止」；instant=true 跳过掀页/滚动动画。
  show(g * habitStep(), true, true);
}
function bindSeek() {
  const seek = $('#rSeek'), track = $('#rSeekTrack');
  if (!seek || !track) return;
  const xInTrack = clientX => {
    const r = track.getBoundingClientRect();
    return Math.max(0, Math.min(r.width || 1, clientX - r.left));
  };
  seek.addEventListener('pointerdown', e => {
    if (!reader || e.button !== 0) return;
    e.preventDefault(); // 阻止兼容性的 mousedown，避免后续事件被当成普通点击
    // 拖动进度条时自动阅读不推进（与轮播进度条一致的要求）
    if (autoRead.on) stopAutoRead('已进行其他操作，自动阅读已停止');
    finishBookFlip(); // 书页模式：取消进行中的 3D 掀页，别让动画把画面画回去
    seekDrag.on = true; seekDrag.group = -1;
    try { seek.setPointerCapture(e.pointerId); } catch (_) {}
    const g = seekGroupFromX(e.clientX), x = xInTrack(e.clientX);
    paintSeek(seekRatio(g), x, seekTip(g));
    seekTo(g);
  });
  seek.addEventListener('pointermove', e => {
    if (!reader) return;
    const g = seekGroupFromX(e.clientX), x = xInTrack(e.clientX);
    if (seekDrag.on) {
      e.preventDefault();
      paintSeek(seekRatio(g), x, seekTip(g));
      seekTo(g); // 实时换页：只在目标组变化时触发一次 show
    } else {
      // 仅悬停预览：填充与滑块保持真实进度，只显示目标页码
      paintSeek(seekRatio(Math.round(reader.index / habitStep())), x, seekTip(g));
    }
  });
  const end = e => {
    if (!seekDrag.on) return;
    const g = seekGroupFromX(e.clientX);
    seekDrag.on = false; seekDrag.group = -1;
    show(g * habitStep(), true, true); // 最终定位；此时 flushProgress 不再被拦，一次性写入进度
    paintSeek(seekRatio(g));
    try { seek.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  seek.addEventListener('pointerup', end);
  seek.addEventListener('pointercancel', end);
  seek.addEventListener('pointerleave', () => {
    if (seekDrag.on) return;
    paintSeek(seekRatio(Math.round(reader.index / habitStep())));
  });
}
// 拖动过程中不逐页写进度，松手由 end 里的 show() 落盘一次。
function flushProgress() { return (reader && !seekDrag.on) ? maybeProgress(reader.index, true) : Promise.resolve(); }
/** 底部提示里标明进度条方向，避免从右到左阅读时误以为往右拖才是前进。 */
function seekDirHint() { return seekRtl() ? ' · 进度条向左拖前进' : ''; }
/** 每次重建阅读舞台（含切换阅读习惯 / 开关书页模式）都同步进度条方向并立即重画。 */
function syncSeekDirection() {
  const seek = $('#rSeek'); if (!seek) return;
  const rtl = seekRtl();
  seek.classList.toggle('rtl', rtl);
  seek.title = rtl
    ? '从右到左阅读：右端是第 1 页，向左拖动进度条可往后翻页；点击任意位置可直接跳转'
    : '拖动进度条翻页；点击任意位置可直接跳转';
  updateSeek();
}
/** 信息栏、页码输入、进度与书签按钮跟随当前显示的一组。 */
function updatePageInfo(index) {
  const urls = reader.comic.pageUrls, b = Math.min(index + habitStep() - 1, urls.length - 1);
  $('#rCount').textContent = b > index ? `${index + 1}-${b + 1} / ${urls.length}` : `${index + 1} / ${urls.length}`;
  $('#rTotal').textContent = `/ ${urls.length}`;
  $('#rPage').value = index + 1;
  maybeProgress(index);
  updateBookmarkBtn();
  updateSeek();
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
function scrollByGroups(d) {
  hideSeqTip(); // 翻页就让「已自动切换」提示消失
  if (seqMode && seqAtEdge(d)) { seqGo(d); return; }
  return scrollToGroup(scr.group + d);
}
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
/* ---- 真实书页模式：摊开的书 + 3D 掀页 ---- */
/** 取一"摊"的左右页索引；书页模式固定双页，rtl 时第一页在右。单页/末页时另一侧留白。 */
function bookSpread(index) {
  const urls = reader.comic.pageUrls, step = habitStep();
  const a = index, b = index + 1 < urls.length ? index + 1 : -1;
  if (step === 1) return { left: -1, right: a };
  return habit().direction === 'rtl' ? { left: b, right: a } : { left: a, right: b };
}
function bookLeafHtml(k) {
  if (k < 0 || !reader) return '<div class="bk-paper"><div class="bk-blank">· · ·</div></div>';
  return `<div class="bk-paper"><img src="${esc(reader.comic.pageUrls[k])}" alt="" data-page="${k}"></div>`;
}
/** 把某一摊渲染到静态书页上（可选只渲染一侧，供翻页动画预置底页）。 */
function paintBookSpread(sp, side) {
  const l = $('#bkLeft'), r = $('#bkRight');
  if (l && side !== 'right') l.innerHTML = bookLeafHtml(sp.left);
  if (r && side !== 'left') r.innerHTML = bookLeafHtml(sp.right);
}
function bookFaceHtml(k) { return bookLeafHtml(k); }
/** 书页模式的翻页动画：掀起的纸正面是当前页、背面是下一摊的那一页。 */
let bookFlipCtl = null;
function finishBookFlip() { if (bookFlipCtl) { const f = bookFlipCtl; bookFlipCtl = null; f(); } }
/* 让纸页翻卷更像真实书页：分段缓动（慢起翻→快掠中缝→慢落页+轻回弹），
   translateZ 让纸页翻起时向外鼓起、落下时贴回，明暗/反光/书脊暗影随角度呼吸。
   连续快速翻页时缩短时长，避免动画层层堆叠、跟手更利落。 */
const BK_FLIP_DUR = 760, BK_FLIP_FAST = 420;
let lastBookFlipAt = 0;
function animateBookFlip(fromIndex, toIndex, dir, done) {
  finishBookFlip(); // 连续快速翻页：先把上一次动画收尾，再开始新的
  const book = $('#bkBook');
  if (!book || !reader) return done();
  const cur = bookSpread(fromIndex), nxt = bookSpread(toIndex);
  // 从右往左读时，下一页在左边，掀左页；上一页掀右页。
  const rtl = habit().direction === 'rtl';
  const forward = dir > 0;
  const flipLeft = rtl ? forward : !forward;
  const cls = flipLeft ? 'on-left' : 'on-right';
  const deg = flipLeft ? 180 : -180;
  const sign = flipLeft ? 1 : -1; // 落页轻回弹时的方向
  // 正面 = 当前被掀起的那一侧；背面 = 目标摊在同一物理侧（镜像后朝上）
  const front = flipLeft ? cur.left : cur.right;
  const back = flipLeft ? nxt.right : nxt.left;
  // 掀右页时右半边露出目标摊的右页；掀左页时左半边露出目标摊的左页。
  // paintBookSpread 的 side 表示「只画这一侧」，另一侧保持当前画面直到动画收尾。
  paintBookSpread(nxt, flipLeft ? 'left' : 'right');
  const el = document.createElement('div');
  el.className = 'bk-flip ' + cls;
  el.innerHTML = `<div class="bk-face front">${bookFaceHtml(front)}<div class="bk-tone"></div><div class="bk-sheen"></div></div>` +
    `<div class="bk-face back">${bookFaceHtml(back)}<div class="bk-tone"></div></div>`;
  book.appendChild(el);
  const tone = el.querySelectorAll('.bk-tone'), sheen = el.querySelector('.bk-sheen');
  const gutter = $('#bkGutter');
  const now = Date.now(), fast = now - lastBookFlipAt < 260;
  const dur = fast ? BK_FLIP_FAST : BK_FLIP_DUR;
  lastBookFlipAt = now;
  let finished = false, anims = [];
  const finish = () => {
    if (finished) return; finished = true;
    // 先把底页刷成完整目标摊：翻转层移除后露出的必须已是新画面。
    // 若先 remove 再 done，会短暂露出动画开始时保留的旧页 → 闪过上一页的频闪。
    done();
    el.remove();
    anims.forEach(a => { try { a.cancel(); } catch (_) {} });
    if (gutter) gutter.style.opacity = '';
    if (bookFlipCtl === finish) bookFlipCtl = null;
  };
  bookFlipCtl = finish;
  try {
    // 关键帧：起翻慢、掠中缝快、落页慢，末段轻微过冲再回正 —— 纸页「翻过去残留」的手感
    const frames = [
      { offset: 0,    transform: 'translateZ(0px) rotateY(0deg)',            easing: 'cubic-bezier(.32,.04,.66,.98)' },
      { offset: 0.26, transform: `translateZ(18px) rotateY(${sign * 58}deg)`, easing: 'cubic-bezier(.2,.55,.32,1)' },
      { offset: 0.62, transform: `translateZ(26px) rotateY(${sign * 126}deg)`, easing: 'cubic-bezier(.25,.6,.4,1)' },
      { offset: 0.88, transform: `translateZ(10px) rotateY(${sign * 176}deg)`, easing: 'cubic-bezier(.34,.06,.6,1)' },
      // 末段保持正向 Z 偏移，翻页背面始终浮在底页之上；归零会与底下旧页共面 z-fighting → 闪上一页
      { offset: 0.95, transform: `translateZ(7px) rotateY(${sign * 183}deg)` },
      { offset: 1,    transform: `translateZ(7px) rotateY(${deg}deg)` }
    ];
    const anim = el.animate(frames, { duration: dur, fill: 'forwards' });
    anim.onfinish = finish;
    anim.oncancel = finish;
    anims.push(anim);
    // 纸面明暗：翻起时沉入书脊阴影、过中缝后受光，正面/背面同步呼吸
    if (tone.length) anims.push(tone[0].animate([
      { offset: 0, opacity: 0.02, easing: 'ease-in' },
      { offset: 0.4, opacity: 0.9 },
      { offset: 0.72, opacity: 0.45 },
      { offset: 1, opacity: 0 }
    ], { duration: dur, fill: 'forwards' }));
    if (tone.length > 1) anims.push(tone[1].animate([
      { offset: 0, opacity: 0 },
      { offset: 0.6, opacity: 0.5 },
      { offset: 1, opacity: 0.06 }
    ], { duration: dur, fill: 'forwards' }));
    // 一道反光扫过正面纸面，模拟纸张掠过光源
    if (sheen) anims.push(sheen.animate([
      { offset: 0, opacity: 0 }, { offset: 0.3, opacity: 0 },
      { offset: 0.5, opacity: 0.75 }, { offset: 0.72, opacity: 0 }, { offset: 1, opacity: 0 }
    ], { duration: dur, fill: 'forwards' }));
    // 书脊内侧暗影随翻页掠过而加深、再退去
    if (gutter) anims.push(gutter.animate([
      { offset: 0, opacity: 0 }, { offset: 0.5, opacity: 0.95 }, { offset: 1, opacity: 0 }
    ], { duration: dur, fill: 'forwards' }));
    setTimeout(finish, dur + 260); // 兜底：动画异常也别把书卡住
  } catch (_) { finish(); }
}
function renderBookStage() {
  const st = $('#rStage'); if (!st) return;
  const h = habit();
  const hits = `<div class="reader-hit left" data-flip="${h.direction === 'rtl' ? 1 : -1}"></div><div class="reader-hit right" data-flip="${h.direction === 'rtl' ? -1 : 1}"></div>`;
  st.classList.remove('down', 'fit');
  st.classList.add('book-mode');
  st.innerHTML = `<div class="rzoom-layer" id="rZoomLayer"><div class="bk-desk"><div class="bk-book" id="bkBook">
      <div class="bk-board left"></div><div class="bk-board right"></div>
      <div class="bk-stack left"></div><div class="bk-stack right"></div>
      <div class="bk-leaf left" id="bkLeft"></div><div class="bk-leaf right" id="bkRight"></div>
      <div class="bk-gutter" id="bkGutter"></div>
      <div class="bk-spine"></div>
    </div></div></div>${hits}`;
  scr.tops = [];
  applyZoom();
}

/** 按当前习惯重建图片区与点击区；习惯切换时无需重开阅读器。 */
function buildReaderStage() {
  const h = habit(), vert = h.direction === 'down';
  syncSeekDirection(); // 阅读方向可能刚变过，进度条要跟着镜像
  const hits = vert
    ? `<div class="reader-hit top" data-flip="-1"></div><div class="reader-hit bottom" data-flip="1"></div>`
    : `<div class="reader-hit left" data-flip="${h.direction === 'rtl' ? 1 : -1}"></div><div class="reader-hit right" data-flip="${h.direction === 'rtl' ? -1 : 1}"></div>`;
  const st = $('#rStage');
  if (!st) return;
  cancelScrollAnim(); stopKeyHold();
  finishBookFlip(); // 作废正在进行中的翻页动画
  flipWheelState.last = 0; flipWheelState.accum = 0; flipWheelState.pages = 0;
  const bookOn = bookModeOn();
  st.classList.toggle('down', vert && !bookOn);
  st.classList.toggle('book-mode', bookOn);
  const fit = $('#rFit'); if (fit) fit.style.display = bookOn ? 'none' : ''; // 书页模式按书本尺寸，适应宽度无意义
  if (bookOn) {
    renderBookStage();
    const hint = $('#rFootHint'); if (hint) hint.textContent = habitDirHint(h.direction) + ' · 真实书页' + seekDirHint() + ' · Ctrl+滚轮缩放 · Esc 退出';
    return;
  }
  st.classList.remove('book-mode');
  if (vert && !bookOn) {
    const urls = reader.comic.pageUrls, step = h.pages, groups = [];
    for (let g = 0; g * step < urls.length; g++) {
      const pages = [];
      for (let k = g * step; k < Math.min(urls.length, (g + 1) * step); k++) pages.push(k);
      groups.push(`<div class="rgroup ${step === 2 ? 'two' : ''}" data-group="${g}">` +
        pages.map(k => `<div class="rpage"><img src="${esc(urls[k])}" alt="" data-page="${k}" loading="${Math.abs(g - scr.group) <= 1 ? 'eager' : 'lazy'}" decoding="async"></div>`).join('') + '</div>');
    }
    st.innerHTML = `<div class="rzoom-layer" id="rZoomLayer"><div class="reader-scroll" id="rScroll"><div class="reader-pages col scroll ${step === 2 ? 'two' : 'one'}" id="rPages">${groups.join('')}</div></div></div>${hits}`;
    const sc = scrollEl();
    sc.onscroll = () => { if (!scr.driving && !hold.raf) cancelScrollAnim(); syncVisibleGroup(); };
    st.querySelectorAll('#rPages img').forEach(im => im.addEventListener('load', scheduleTopRefresh, { once: true }));
    setScreenHeight(); refreshTops();
  } else {
    st.innerHTML = `<div class="rzoom-layer" id="rZoomLayer"><div class="reader-pages row ${h.pages === 2 ? 'two' : 'one'}" id="rPages"></div></div>${hits}`;
    scr.tops = [];
  }
  applyZoom(); // 重建内容层后恢复当前缩放
  const hint = $('#rFootHint'); if (hint) hint.textContent = habitDirHint(h.direction) + seekDirHint() + ' · Ctrl+滚轮缩放 · Esc 退出';
}
/* ---- 全屏沉浸模式：F11 切换；上下栏收起，鼠标移到对应边缘再滑出 ---- */
let readerFull = false, fullBarTimer = 0;
function setReaderFull(on) {
  if (!reader) return;
  const el = $('#reader'); if (!el) return;
  readerFull = !!on;
  clearTimeout(fullBarTimer);
  el.classList.toggle('full', readerFull);
  el.classList.remove('show-top', 'show-bottom'); // 进入与退出都先收起
  // 上下栏脱离文档流后画面高度变了：等一帧重算页高 / 分组位置，再按当前页重新定位
  requestAnimationFrame(() => {
    if (!reader) return;
    setScreenHeight(); refreshTops();
    show(reader.index, true, true);
    applyZoom();
  });
  toast(readerFull ? '已进入全屏：F11 或 Esc 退出，鼠标移到上 / 下边缘可唤出工具栏' : '已退出全屏');
}
function onFullPointerMove(e) {
  if (!readerFull || !reader) return;
  const el = $('#reader'); if (!el) return;
  clearTimeout(fullBarTimer);
  // 指针停在已唤出的栏上（点按钮、拖进度条）时保持显示，不收起
  if (e.target instanceof Element && e.target.closest('.reader-bar,.reader-seek,.reader-foot')) return;
  const top = e.clientY <= 72, bottom = e.clientY >= window.innerHeight - 110;
  if (top) el.classList.add('show-top');
  if (bottom) el.classList.add('show-bottom');
  if (!top || !bottom) {
    fullBarTimer = setTimeout(() => {
      if (!top) el.classList.remove('show-top');
      if (!bottom) el.classList.remove('show-bottom');
    }, 420);
  }
}
document.addEventListener('pointermove', onFullPointerMove, { passive: true });
// 兜底：若 Electron/Chromium 自己把 F11 或 Esc 当成系统全屏处理了，同步沉浸模式的开关状态。
document.addEventListener('fullscreenchange', () => {
  if (!reader) return;
  const on = !!document.fullscreenElement;
  if (on !== readerFull) setReaderFull(on);
});
async function openReader(id, page = null, opts = {}) {
  stopAutoRead(); closeMenus();
  // 顺序播放切换下一部时保持全屏状态，避免中途退出全屏；普通打开仍回到普通模式。
  if (!opts.keepFull) {
    readerFull = false; clearTimeout(fullBarTimer);
    $('#reader').classList.remove('full', 'show-top', 'show-bottom'); // 防止上一部残留全屏状态
  }
  const c = await api('/api/comics/' + encodeURIComponent(id));
  // 合集成员仍带真实文件夹、可被阅读入口命中；但按统一入口原则，外部入口（书签/推荐等）
  // 命中成员时改弹它所属合集主作品页。只有正在该成员详情页内点「开始阅读」才放行；
  // 顺序播放切部时用 opts.allowMember 放行。
  if (c.bundleInfo?.id && !opts.allowMember && !(state.view === 'detail' && state.comicId === id)) {
    $('#reader').hidden = true;
    return go('detail', { comicId: c.bundleInfo.id });
  }
  if (c.lost || !c.pageUrls?.length) { toast('关联漫画已失联，无法阅读'); return false; }
  reader = { comic: c, index: 0 };
  scr.group = 0; scr.tops = []; lastProgressPage = -1; progressAt = 0;
  wheelState.last = 0; wheelState.accum = 0; wheelState.steps = 0;
  const r = $('#reader'); r.hidden = false;
  r.innerHTML = `<div class="reader-bar"><button id="rBack">‹ 返回</button><span class="rtitle">${esc(c.title)}</span>
    <span class="rspacer"></span><span id="rCount"></span><button id="rZoomInfo" class="rzoom-info" hidden title="按住 Ctrl + 滚轮缩放漫画；放大后可拖动平移。点击复位到 100%">100%</button><button id="rBookmark" title="为当前页添加书签">书签</button><button id="rHabit">习惯</button><button id="rAuto" title="${esc(currentHotkey() ? '自动阅读快捷键：' + hotkeyLabel(currentHotkey()) : '可在设置里配置自动阅读快捷键')}">自动阅读</button><button id="rBg">背景</button><button id="rBook" class="${bookModeOn() ? 'active' : ''}" title="真实书页：把画面变成桌面上一本摊开的书，翻页带 3D 动画（仅左右翻页可用）">书页</button><button id="rFit">适应宽度</button></div>
    <div class="reader-stage" id="rStage"></div>
    <div class="reader-seek" id="rSeek" title="拖动进度条翻页；点击任意位置可直接跳转">
      <div class="rseek-track" id="rSeekTrack"><div class="rseek-fill" id="rSeekFill"></div><div class="rseek-thumb" id="rSeekThumb"></div></div>
      <div class="rseek-tip" id="rSeekTip" hidden></div>
    </div>
    <div class="reader-foot"><span id="rFootHint"></span><input id="rPage" type="number" min="1"><span id="rTotal"></span></div>`;
  $('#rBack').onclick = closeReader;
  $('#rStage').onclick = e => {
    const hit = e.target.closest('.reader-hit'); if (hit) flip(Number(hit.dataset.flip));
  };
  $('#rStage').onwheel = e => {
    e.preventDefault();
    // 按住 Ctrl（Mac 用 Command）时滚轮只缩放漫画：不翻页，也不触发浏览器整页缩放。
    if (e.ctrlKey || e.metaKey) return zoomAt(e);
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
  resetZoom();
  bindZoomDrag();
  bindSeek();
  buildReaderStage();
  // page 未指定：从上次读到的页续读；显式传 0（顺序播放下一部 / 「从头开始」）仍从第 1 页进。
  // page < 0：从「最后一屏」进入——顺序播放往前翻上一部时落在它的结尾。
  let start = (page === null || page === undefined) ? (Number(c.progress) || 0) : page;
  if (start < 0) {
    const step = habitStep(), n = c.pageUrls.length;
    start = Math.max(0, Math.floor((n - 1) / step) * step);
  }
  // show() 内部 groupStart 会把越界页数钳到最后一屏，页数变了也不会跳空。
  show(start, false, true);
  applyReaderBg();
  return true;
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
    <div class="menu-label">真实书页模式</div>
    <div class="habit-grid"><button data-bookmode="1" class="${bookModeOn() ? 'active' : ''}">开启（摊开的书）</button><button data-bookmode="0" class="${!bookModeOn() ? 'active' : ''}">关闭</button></div>
    <div class="menu-hint">当前：${esc(h.name)}（${custom ? '本部单独设置' : '跟随默认'}）<br>书页模式固定双页摊开，仅支持从左到右 / 从右到左；切到「向下阅读」时自动退回普通模式。</div>
    <button id="rHabitReset" ${custom ? '' : 'disabled style="color:#777"'}>恢复默认习惯</button>`;
  return m;
  }, force);
}
/** 切换真实书页模式：持久化到设置，重建舞台；向下阅读时给出提示并拒绝开启。 */
async function setBookMode(on) {
  if (on && habit().direction === 'down') return toast('真实书页模式仅支持左右翻页，请先把阅读方向改成「从左到右」或「从右到左」');
  try {
    const r = await api('/api/settings', { method: 'POST', body: { bookMode: !!on } });
    state.boot.settings.bookMode = !!r.settings.bookMode;
  } catch (_) { state.boot.settings.bookMode = !!on; }
  const b = $('#rBook'); if (b) b.classList.toggle('active', !!on);
  finishBookFlip();
  buildReaderStage();
  if (reader) show(reader.index, false, true);
  applyReaderBg();
  // 只有习惯菜单本来就开着才刷新它，避免从工具栏点「书页」时凭空弹出菜单
  if (document.querySelector('.habit-menu')) openReaderHabitMenu($('#rHabit'), true);
  toast(on ? '已开启真实书页模式：双页摊开，翻页带 3D 动画' : '已关闭真实书页模式');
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
    const bm = $('#rBook'); if (bm) bm.classList.toggle('active', bookModeOn());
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
  hideSeqTip(); // 翻到下一页就让「已自动切换」提示消失（含自动阅读翻页）
  if (habit().direction === 'down') {
    scrollToGroup(groupStart(i) / habitStep(), instant ? 0 : undefined);
    if (!fromAuto) interruptAutoRead();
    return;
  }
  const urls = reader.comic.pageUrls, h = habit(), step = habitStep();
  const prev = reader.index;
  reader.index = groupStart(i);
  if (bookModeOn()) {
    // 书页模式：静态摊开；非即时翻页时播放 3D 掀页动画
    const target = reader.index;
    // 跳页（页码输入 / Home / End / 书签）跨过不止一摊，掀页动画的纸面对不上，直接切换
    if (instant || target === prev || Math.abs(target - prev) > habitStep()) paintBookSpread(bookSpread(target));
    else animateBookFlip(prev, target, target > prev ? 1 : -1,
      () => { if (reader && bookModeOn()) paintBookSpread(bookSpread(target)); });
    $('#rStage').scrollTop = 0;
    updatePageInfo(reader.index); flushProgress();
    for (let k = reader.index + step; k < Math.min(urls.length, reader.index + step * 2); k++) { const x = new Image(); x.src = urls[k]; }
    for (let k = Math.max(0, reader.index - step); k < reader.index; k++) { const x = new Image(); x.src = urls[k]; }
    if (!fromAuto) interruptAutoRead();
    return;
  }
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
  hideSeqTip(); // 任何翻页都让「已自动切换」提示消失
  if (seqMode && seqAtEdge(d)) { seqGo(d); return; }
  if (habit().direction === 'down') { interruptAutoRead(); return scrollByGroups(d); }
  show(reader.index + d * habitStep());
}
function closeReader() {
  if (!reader) return;
  // 推荐阅读：退出前记下刚才读的是哪本、读到第几页，随后落到它的详情页
  const recJust = state.recReading;
  const recInfo = recJust ? { comicId: recJust.comicId, title: reader.comic?.title || '', page: reader.index || 0 } : null;
  seekDrag.on = false; seekDrag.group = -1; // 万一拖动中退出，仍要正常落盘
  const progressSaved = flushProgress();
  api('/api/flush', { method: 'POST', body: {} }).catch(() => {}); // 关闭时立即落盘节流中的进度
  stopAutoRead(); cancelScrollAnim(); stopKeyHold(); closeMenus();
  readerFull = false; clearTimeout(fullBarTimer);
  $('#reader').classList.remove('full', 'show-top', 'show-bottom'); // 元素会复用，class 必须清干净
  resetZoom(); // 缩放只在本次阅读会话内有效，下次打开回到 100%
  reader = null; // 先置空，翻页动画的收尾回调就不会再画已不存在的书页
  finishBookFlip();
  $('#reader').hidden = true; $('#reader').innerHTML = '';
  if (recJust) {
    state.recReading = null;
    state.recLast = recInfo;
    showRecDetail(recJust.comicId);
  }
  // 从比对预览进来的，退出阅读器后自动回到原来的比对弹窗并恢复预览，方便继续判断这两份。
  const dupJust = !!dupReturnId;
  if (dupReturnId) {
    const back = dupReturnId; dupReturnId = null;
    const pv = dupReturnPreview; dupReturnPreview = null;
    showDupCompare(back).then(() => {
      if (!pv || !pv.shown) return;
      const btn = [...document.querySelectorAll('#overlay [data-pv]')].find(b => b.dataset.pv === pv.targetId);
      if (btn) dupPreview(pv.targetId, btn, back, pv.shown);
    }).catch(() => {});
  }
  seqMode = null; // 退出阅读器即结束顺序播放
  hideSeqTip();
  // 从详情进入的阅读：等进度落盘后静默刷新底层详情，进度/时间立刻可见。
  // 推荐阅读（showRecDetail 会整页 render）和比对返回各有自己的刷新路径，这里跳过。
  if (!recJust && !dupJust && state.view === 'detail' && state.comicId) {
    progressSaved.then(() => refreshDetail());
  }
}

/* ---------------- 合集：顺序播放 ---------------- */
/** 顶部一行提示：已自动切换至第 N 部。5 秒后淡出，翻页也会立刻消失。 */
function showSeqTip(text) {
  const host = $('#reader');
  if (!host) return;
  let el = $('#seqTip');
  if (!el) {
    el = document.createElement('div');
    el.id = 'seqTip'; el.className = 'seq-tip';
    host.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(seqTipTimer);
  seqTipTimer = setTimeout(hideSeqTip, 5000);
}
function hideSeqTip() {
  clearTimeout(seqTipTimer); seqTipTimer = 0;
  const el = $('#seqTip'); if (el) el.classList.remove('show');
}
/** 当前这一屏是否已经顶到该部的首/末，再翻就该换部了。 */
function seqAtEdge(d) {
  if (!reader) return false;
  if (habit().direction === 'down') return d > 0 ? scr.group >= groupCount() - 1 : scr.group <= 0;
  const step = habitStep(), n = reader.comic.pageUrls.length;
  const last = Math.floor((n - 1) / step) * step;
  return d > 0 ? reader.index >= last : reader.index <= 0;
}
/** 开始顺序播放：按合集的编纂顺序从第 1 部读起。 */
async function startBundlePlay(bundle) {
  const items = (bundle?.bundleItems || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  if (items.length < 2) return toast('合集至少要 2 部作品才能顺序播放');
  seqMode = { bundleId: bundle.id, items: items.map(m => ({ id: m.id, title: m.title, order: m.order })), idx: -1 };
  const ok = await seqGo(1, true);
  if (!ok && seqMode) { seqMode = null; toast('合集里没有可阅读的作品'); }
}
/** 顺序播放切到下一部（dir=1）或上一部（dir=-1）；跳过失联作品。 */
async function seqGo(dir, first = false) {
  if (!seqMode || seqBusy) return false;
  if (!first && !reader) return false;
  let i = seqMode.idx + dir;
  const wasFull = readerFull, wasAuto = autoRead.on;
  seqBusy = true;
  stopKeyHold(); cancelScrollAnim(); // 切换途中别让按键连发/滚动动画继续作用到新作
  try {
    while (i >= 0 && i < seqMode.items.length) {
      const it = seqMode.items[i];
      flushProgress();
      const ok = await openReader(it.id, dir > 0 || first ? 0 : -1, { allowMember: true, keepFull: wasFull });
      if (ok) {
        seqMode.idx = i;
        if (!first) {
          const no = Number(it.order) || i + 1;
          showSeqTip(`已自动切换至第 ${no} 部：${it.title}`);
        }
        if (wasAuto) startAutoRead();
        return true;
      }
      i += dir;
    }
    if (!first) toast(dir > 0 ? '已经是最后一部了' : '已经是第一部了');
    return false;
  } finally { seqBusy = false; }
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
// 回到窗口/标签页时静默刷新详情：外部改动或阅读产生的进度、收藏等能即时显示。
// 节流避免频繁切换造成重复请求；refreshDetail 内部还会判断编辑态/弹窗/阅读器。
let lastFocusRefresh = 0;
function refreshDetailOnFocus() {
  if (state.view !== 'detail' || !state.comicId) return;
  const now = Date.now();
  if (now - lastFocusRefresh < 1500) return;
  lastFocusRefresh = now;
  refreshDetail();
}
window.addEventListener('focus', refreshDetailOnFocus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDetailOnFocus(); });
// 「返回刚才阅读」是一次性提示：无视它、翻页或继续任何操作（点击别处 / 按键 / 滚轮）都撤销
['pointerdown', 'keydown', 'wheel'].forEach(t => document.addEventListener(t, e => {
  if (!state.recReturn) return;
  if (e.target instanceof Element && e.target.closest('#recReturnHint')) return;
  clearRecReturn();
}, true));
// 双保险：Electron 默认把 Ctrl+滚轮当作整页缩放，阅读器打开时捕获阶段统一取消，
// 保证任何位置按 Ctrl 滚轮都只影响漫画画面（画面内的缩放由 #rStage 的 onwheel 执行）。
document.addEventListener('wheel', e => {
  if ((e.ctrlKey || e.metaKey) && reader) e.preventDefault();
}, { passive: false, capture: true });
document.addEventListener('click', async e => {
  const t = e.target;
  // 点按钮/标签时清掉可能残留的文字选区，避免按钮文字留下灰底“被选中”的样子
  if (t.closest('button,.btn,.chip,.tag-chip,.nav-item,.page-btn,.detail-edit-title,.path-btn,.br-btn,[role="button"]')) {
    const sel = window.getSelection?.();
    if (sel && !sel.isCollapsed) sel.removeAllRanges();
  }
  if (suppressClick) { suppressClick = false; return; }
  if (t.closest('.reader-menu') && !t.closest('button')) return;
  const btn = t.closest('button,[data-read],[data-recread],[data-sel],[data-tag],[data-dir],[data-sort],[data-del],[data-detail],[data-searchtag],[data-deltag],[data-bundledel],[data-bundleedit],[data-chapter],[data-delreview],[data-addfield],[data-rmfolder],[data-back],[data-delcomic],[data-restore],[data-purge],[data-folder],[data-collection],[data-expand],[data-addcollection],[data-delcollection],[data-applytheme],[data-deltheme],[data-preset],[data-readerpreset],[data-readertheme],[data-bmread],[data-bmedit],[data-bmdel],[data-gotopage],[data-dupcompare],[data-duprestore],[data-dupdelete],[data-failedrestore],[data-basepreset],[data-bundlepart],[data-bundlegoto],[data-bmove],[data-bremove],[data-badd],[data-igndel],[data-coverrotate],[data-covermirror],[data-picktag]');
  if (!btn) { closeMenus(); return; }
  const d = btn.dataset;
  if (btn.id === 'harmonyToggle') return toggleHarmony();
  if (d.settingscat) {
    state.harmonySettingCat = d.settingscat;
    applySettingsCategory();
    if ($('#content')) $('#content').scrollTop = 0;
    return;
  }
  if (btn.id === 'harmonySaveQa') return saveHarmonyQa();
  if (btn.id === 'harmonySetPass') return openHarmonyPasswordSetup();
  if (btn.id === 'harmonyClearPass') return clearHarmonyPassword();
  if (btn.id === 'detailEditToggle') return toggleDetailEdit();
  if (btn.id === 'detailEditSave') return saveDetailEdit();
  if (btn.id === 'detailPickAll') return togglePickAll();
  if (btn.id === 'detailPickDelete') return deletePickedTags();
  if (d.picktag) return toggleDetailPick(d.pickfield, d.picktag);
  if (btn.id === 'detailEditCancel') return cancelDetailEdit();
  if (btn.id === 'coverWidthReset') return setDetailCoverWidth(0);
  if ('close' in d || btn.classList.contains('modal-close')) return closeModal();
  if (btn.dataset.view === 'home') return navHome();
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
  if (d.dupbundle) return dupToBundle(d.dupbundle);
  if (d.dupdelete) return deleteDupItem(d.dupdelete);
  if (d.duprestore) return restoreDupItem(d.duprestore);
  if (d.failedrestore) return restoreFailedItems([d.failedrestore]);
  if (d.basepreset) {
    const inp = $('#setBase'); if (inp) { inp.value = d.basepreset; inp.focus(); }
    toast('已填入 ' + d.basepreset + '，确认后点「保存设置」');
    return;
  }
  if (btn.id === 'recReturnYes') { const rr = state.recReturn; if (rr) showRecDetail(rr.comicId); return; }
  if (btn.id === 'recReturnNo') return clearRecReturn();
  if (btn.id === 'failedRetryAll') return retryFailedItems();
  if (btn.id === 'failedRestoreAll') return restoreFailedItems((state.failed?.items || []).map(c => c.id));
  if (btn.id === 'failedSelect') return enterSelectMode('failed');
  if (btn.id === 'failedRestoreSel') return restoreFailedItems([...state.selected]);
  if (btn.id === 'failedRetrySel') return retryFailedItems([...state.selected]);
  if (btn.id === 'failedListBtn') return openFailedList();
  if (btn.id === 'failedOpenBtn') return openFailedLocation();
  if (d.recread) { markRecNav(d.recread); return openRecommended(d.recread); }
  // 合集是虚拟作品、没有可阅读的页面：点卡片主体应进合集详情选分册，而不是尝试阅读。
  if (d.read) {
    const rc = knownComic(d.read);
    if (rc && rc.isBundle) return go('detail', { comicId: d.read });
    return openReader(d.read).catch(x => toast(x.message));
  }
  if (d.readfrom0) return openReader(d.readfrom0, 0).catch(x => toast(x.message));
  if (d.clearprogress) return clearReadProgress(d.clearprogress);
  if (d.coverrotate) {
    const c = knownComic(d.coverrotate) || state.detail;
    return setCoverTransform(d.coverrotate, { rotate: (coverState(c).rot + 90) % 360 });
  }
  if (d.covermirror) {
    const c = knownComic(d.covermirror) || state.detail;
    return setCoverTransform(d.covermirror, { mirror: !coverState(c).mirror });
  }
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
  if (btn.id === 'rZoomInfo') return resetZoom();
  if (btn.id === 'rBookmark') return openBookmarkModal();
  if (btn.id === 'rHabit') return openReaderHabitMenu(btn);
  if (btn.id === 'rBook') return setBookMode(!bookModeOn());
  if ('bookmode' in d) return setBookMode(d.bookmode === '1');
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
  if (d.detail) {
    // 推荐卡片里的「详情」按钮：同样记录降权，来源批次的作品在目标详情里权重 -10。
    if (e.target instanceof Element && e.target.closest('#recViewport')) markRecNav(d.detail);
    return go('detail', { comicId: d.detail });
  }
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
  if (btn.id === 'bundleSelected') return bundleFromSelection();
  if (btn.id === 'bundlePick') return startBundlePlay(state.detail);
  if (btn.id === 'bundleEdit') return openBundleEditor(state.detail?.id);
  if (btn.id === 'bundleDissolve') return dissolveCurrentBundle();
  if (btn.id === 'makeBundle') return openBundleEditor('', state.detail?.id);
  if (btn.id === 'openLocalPath') {
    try { await api('/api/comics/reveal', { method: 'POST', body: { id: state.detail?.id } }); }
    catch (e) { toast(e.message); }
    return;
  }
  if (d.bundlegoto) return go('detail', { comicId: d.bundlegoto });
  // 从合集详情点分册：允许进那一部自己的详情（fromBundle 标记豁免成员重定向）。
  // 刚拖过分册卡片（卡扣切换）时松手会补一次 click，这里吃掉，避免误进某一部。
  if (d.bundlepart) {
    if (performance.now() - (state._bundleDragAt || 0) < 400) return;
    return go('detail', { comicId: d.bundlepart, fromBundle: true });
  }
  if (d.badd) {
    const dr = state.bundleDraft;
    if (dr && !dr.ids.includes(d.badd)) { dr.ids.push(d.badd); paintBundleChosen(); paintBundleCandidates(); }
    return;
  }
  if (d.bmove) {
    const dr = state.bundleDraft;
    if (!dr) return;
    const i = Number(d.bmove), j = i + Number(d.dir);
    if (j < 0 || j >= dr.ids.length) return;
    [dr.ids[i], dr.ids[j]] = [dr.ids[j], dr.ids[i]];
    return paintBundleChosen();
  }
  if (d.bremove) {
    const dr = state.bundleDraft;
    if (!dr) return;
    dr.ids.splice(Number(d.bremove), 1);
    paintBundleChosen(); paintBundleCandidates();
    return;
  }
  if (d.chapter !== undefined) return openReader(state.detail.id, Number(d.chapter)).catch(x => toast(x.message));
  if (d.fav) return toggleFavorite(d.fav, e);
  if (d.delreview) { await api(`/api/comics/${state.detail.id}/review/${d.delreview}`, { method: 'DELETE' }); return render(); }
  // 合集标签编辑：同步到合集内每一部分册（有旧值的改/删，没有的补上）。
  if (d.bundledel || d.bundleedit) {
    const kind = d.delkind || 'tags';
    const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' }[kind] || '标签';
    const url = `/api/comics/${state.detail.id}/bundleMeta`;
    if (d.bundledel) {
      const choice = await askDeleteTagOptions([{ field: kind, names: [d.bundledel] }], '<b>这个合集的所有分册</b>');
      if (!choice) return;
      if (choice.ignore) {
        const r = await markTagsIgnored([{ field: kind, names: [d.bundledel] }]);
        await render(); toast(`已把「${d.bundledel}」标记为无效标签：全库 ${r.comics} 部作品共清除 ${r.removed} 处`);
        return;
      }
      const r = await api(url, { method: 'POST', body: { op: 'remove', field: kind, value: d.bundledel } });
      await render(); toast(`已从 ${r.changed} 部分册删除「${d.bundledel}」`);
      return;
    }
    return promptModal('修改' + label, '新名称', d.bundleedit, async v => {
      const r = await api(url, { method: 'POST', body: { op: 'rename', field: kind, from: d.bundleedit, to: v } });
      await render(); toast(`已把「${d.bundleedit}」改为「${v}」，同步到 ${r.changed} 部分册`);
    });
  }
  if (d.deltag) {
    const kind = d.delkind || 'tags';
    const choice = await askDeleteTagOptions([{ field: kind, names: [d.deltag] }], '<b>这部作品</b>');
    if (!choice) return;
    if (choice.ignore) {
      const r = await markTagsIgnored([{ field: kind, names: [d.deltag] }]);
      await render(); toast(`已把「${d.deltag}」标记为无效标签：全库 ${r.comics} 部作品共清除 ${r.removed} 处`);
      return;
    }
    const cur = (state.detail[kind] || []).filter(x => x !== d.deltag);
    await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [kind]: cur } });
    await render(); toast('已删除「' + d.deltag + '」');
    return;
  }
  if (d.searchtag) return go('tag', { tag: d.searchtag, tagField: d.kind || 'tags' });
  if (d.tag && !d.del) return go('tag', { tag: d.tag, tagField: d.tagfield || 'shelfTags' });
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
    const kind = d.addfield, labels = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作', code: '禁漫号' };
    // 四类标签用带「相关推荐」的专用弹窗；作品名已并入编辑模式，这里只剩禁漫号是单值字段。
    if (['tags', 'authors', 'characters', 'works'].includes(kind)) return openAddTagModal(kind);
    const single = true;
    const curVal = state.detail?.[kind] || '';
    return promptModal('修改' + labels[kind], labels[kind], curVal, async v => {
      if (kind === 'code') await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { code: v } });
      else {
        const cur = state.detail[kind] || [];
        await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [kind]: [...cur, v] } });
      }
      await render(); toast('已保存');
    });
  }
  if (btn.id === 'addTagBtn') return openTagPicker();
  // 无效标签库：加入即清理全库对应字段，并登记排除，抓取不会写回。
  if (btn.id === 'ignAdd') {
    const field = $('#ignField').value, name = ($('#ignName').value || '').trim();
    if (!name) { $('#ignName').focus(); return toast('请先填写要屏蔽的标签名'); }
    btn.disabled = true;
    try {
      const r = await api('/api/ignored-tags', { method: 'POST', body: { field, name } });
      await bootstrap();
      toast(r.removed
        ? `已加入「${r.label}」无效标签「${name}」：从 ${r.comics} 部作品中删除 ${r.removed} 处`
        : `已加入「${r.label}」无效标签「${name}」：全库没有命中，无需清理`);
    } catch (e) { toast('添加失败：' + e.message); }
    finally { btn.disabled = false; }
    return;
  }
  if (d.igndel !== undefined) {
    const field = d.ignfield, name = d.igndel;
    if (!confirm(`把「${ignFieldLabel(field)} · ${name}」从无效标签库移除？\n\n已删掉的标签不会自动恢复；该作品下次抓取时会重新写入这个标签。`)) return;
    try {
      await api('/api/ignored-tags?field=' + encodeURIComponent(field) + '&name=' + encodeURIComponent(name), { method: 'DELETE' });
      await bootstrap(); toast('已解除：' + name);
    } catch (e) { toast('解除失败：' + e.message); }
    return;
  }
  if (btn.id === 'ignPurge') {
    btn.disabled = true;
    try {
      const r = await api('/api/ignored-tags/purge', { method: 'POST' });
      await bootstrap();
      toast(r.removed ? `重新清理完成：${r.comics} 部作品共删除 ${r.removed} 处` : '重新清理完成：全库没有命中');
    } catch (e) { toast('清理失败：' + e.message); }
    finally { btn.disabled = false; }
    return;
  }
  if (btn.id === 'delComic') return deleteComic(state.detail.id, state.detail.title);
  if (btn.id === 'addBtn') return openAddMenu();
  if (btn.id === 'avatarBtn') return go('profile');
  if (btn.id === 'refreshBtn') {
    // 详情页的刷新只作用于当前作品；其他界面才走整库重扫。
    if (state.view === 'detail') return refreshDetail({ manual: true });
    if (btn.disabled) return;
    const label = btn.querySelector('span'), oldText = label?.textContent;
    btn.disabled = true;
    if (label) label.textContent = '刷新中…';
    try {
      state.randomRefresh = true;
      const r = await withBusy(api('/api/library/refresh', { method: 'POST', body: {} }), '正在扫描书库…');
      await withBusy(bootstrap(), '正在整理书库…');
      const notes = [];
      if (r.archives) {
        const a = r.archives;
        const bits = [];
        if (a.ok) bits.push(`解压入库 ${a.ok}`);
        if (a.failed) bits.push(`抓取失败 ${a.failed}（已解压，已入失败库，重抓成功会自动改名）`);
        if (a.duplicate) bits.push(`已有跳过 ${a.duplicate}`);
        if (a.nocode) bits.push(`无编号跳过 ${a.nocode}`);
        if (a.error) bits.push(`解压失败 ${a.error}`);
        notes.push(`压缩包 ${bits.join('、') || `${a.total} 个未处理`}`);
      }
      if (r.added) notes.push(`新增 ${r.added} 部`);
      if (r.updated) notes.push(`更新 ${r.updated} 部`);
      if (r.restored) notes.push(`恢复 ${r.restored} 部`);
      if (r.lost) notes.push(`失联 ${r.lost} 部（已隐藏，可在设置页清理）`);
      if (r.cached) notes.push(`略过未变化 ${r.cached} 部`);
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
  if (btn.id === 'reroll') { state.randomPoolIds = (await api('/api/comics?sort=random')).items.filter(c => !c.lost).slice(0, homeRandomCount()).map(c => c.id); return render(); }
  // 首页「最近添加」：按入库次序每次多显示两行；只追加新卡片，不重建整页。
  if (btn.id === 'homeMore') return appendHomeRecent();
  // 相似推荐「换一批」：推进批号重抽权重，重新渲染详情（同一个作品复用候选池，不重新请求）。
  if (btn.id === 'recReroll') { rerollRec(); return render(); }
  if (btn.id === 'hamburger') { $('.sidebar').classList.toggle('collapsed'); return; }
  if (btn.id === 'toggleTags') { state.showAllTags = !state.showAllTags; return render(); }
  if (btn.id === 'submitReview') {
    const text = $('#reviewText').value.trim(); if (!text) return toast('请先写点什么');
    await api(`/api/comics/${state.detail.id}/review`, { method: 'POST', body: { text } });
    // 发表成功后连 DOM 一起清，否则 render() 会把已发表的文字重新收成草稿。
    discardDetailDraft();
    return render();
  }
  if (btn.id === 'fetchMeta') return fetchMeta();
  if (btn.id === 'saveName') { await api('/api/user', { method: 'POST', body: { name: $('#setName').value.trim() || '本地用户' } }); await bootstrap(true); return toast('已保存'); }
  const hkSet = btn.dataset.hkset, hkDef = btn.dataset.hkdefault, hkClr = btn.dataset.hkclear;
  if (hkSet) { hotkeyCapture = hkSet; return renderHotkeyPanel(); }
  if (hkDef) { hotkeyCapture = null; const a = HOTKEY_ACTIONS.find(x => x.key === hkDef); return saveHotkey(hkDef, a ? a.def : ''); }
  if (hkClr) { hotkeyCapture = null; return saveHotkey(hkClr, ''); }
  if (btn.id === 'clipImportBtn') return importMetaFromClipboard();
  if (btn.id === 'clipHelpBtn') return showClipHelp();
  if (btn.id === 'saveSettings') {
    const proxyVal = $('#setProxy')?.value.trim() || '';
    const browserFetch = $('#setBrowserFetch') ? $('#setBrowserFetch').checked : true;
    const historyLimit = clampHistoryLimit($('#setHistoryLimit')?.value);
    const jmUser = $('#setJmUser') ? $('#setJmUser').value.trim() : '';
    const jmPass = $('#setJmPass') ? $('#setJmPass').value : '';
    const harmonyDefaultOn = $('#setHarmonyDefault') ? $('#setHarmonyDefault').checked : !!state.boot.settings.harmonyDefaultOn;
    const harmonyExemptTags = String($('#harmonyExempt')?.value || '').split(/[,，]/).map(x => x.trim()).filter(Boolean);
    const passType = $('#harmonyPassType')?.value || state.boot.settings.harmonyPassType;
    const body = { onlineMetadata: $('#setOnline').checked, metadataBaseUrl: $('#setBase').value.trim(), metadataSearchPath: $('#setPath').value.trim(), proxy: proxyVal, perRow: Number($('#setPerRow').value), browserFetch, historyLimit, jmUser, jmPass, harmonyDefaultOn, harmonyExemptTags };
    // 改密码类型而没重新设密码时，旧密码按旧格式存着会永远校验不过，直接清掉。
    if (passType !== state.boot.settings.harmonyPassType) { body.harmonyPassType = passType; body.clearHarmonyPass = true; }
    await api('/api/settings', { method: 'POST', body });
    // 代理改动立即生效，不必重启客户端。
    try { await api('/api/proxy/apply', { method: 'POST', body: { proxy: proxyVal } }); } catch (_) {}
    if (harmonyDefaultOn && !state.harmony) { state.harmony = true; applyHarmony(); }
    await bootstrap(true); return toast('设置已保存，网络代理已同步');
  }
  if (btn.id === 'proxyApplyBtn') return applyProxySetting();
  if (btn.id === 'proxyTestBtn') return testProxy();
  if (btn.id === 'jmTestBtn') return jmTestLogin();
  if (btn.id === 'jmSaveBtn') return saveJmAccount();
  if (btn.id === 'jmPassEye') {
    const p = $('#setJmPass'); if (!p) return;
    const show = p.type === 'password';           // 当前是掩码 → 点一下变明文
    p.type = show ? 'text' : 'password';
    btn.innerHTML = show ? EYE_OFF_ICON : EYE_ON_ICON;
    btn.title = show ? '隐藏密码' : '显示密码';
    try { p.focus(); p.setSelectionRange(p.value.length, p.value.length); } catch (_) {}
    return;
  }
  if (btn.id === 'jmClearBtn') {
    const ok = await askConfirm('清除禁漫账号', '将清除本机保存的禁漫账号与密码，之后抓取会以未登录状态进行。', '确认清除');
    if (!ok) return;
    try { await api('/api/settings', { method: 'POST', body: { clearJmPass: true, jmUser: '' } }); await bootstrap(true); render(); toast('已清除禁漫账号'); }
    catch (e) { toast(e.message); }
    return;
  }
  if (btn.id === 'browserOpenBtn') return openBrowserWindow();
  if (btn.id === 'browserCheckBtn') return refreshBrowserStatus(false);
  if (btn.id === 'browserCloseBtn') return closeBrowserWindow();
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
/* ---------------- 剪贴板导入：数据爬取主通道（完全不走网络） ---------------- */
const clipLog = [];      // 一次连续导入的累计清单
let clipBusy = false;

/** 渲染进程能读到就带上；读不到留空，由后端主进程的 clipboard 兜底。 */
async function readClipboardHtmlFront() {
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        if (it.types && it.types.includes('text/html')) {
          const html = await (await it.getType('text/html')).text();
          if (html && html.length > 200) return html;
        }
      }
    }
  } catch (_) { /* 权限或格式不支持时交给后端 */ }
  try {
    const txt = navigator.clipboard?.readText ? await navigator.clipboard.readText() : '';
    if (txt && /<html|<div|data-type=|album_photo_cover|<a\b/i.test(txt)) return txt;
  } catch (_) {}
  return '';
}

/** 把解析到的字段逐项列出来，让用户看得到这次到底抓到了什么。 */
function clipFieldList(meta) {
  const rows = [
    ['作品名', meta.title], ['禁漫号', meta.albumId],
    ['分类标签', (meta.tags || []).join('、')], ['作者', (meta.authors || []).join('、')],
    ['登场人物', (meta.characters || []).join('、')], ['原作（角色出处）', (meta.works || []).join('、')],
    ['简介', meta.description], ['发布日期', meta.publishDate]
  ];
  return rows.filter(([, v]) => v && String(v).trim()).map(([k, v]) =>
    `<div class="clip-field"><span class="clip-k">${esc(k)}</span><span class="clip-v">${esc(String(v).slice(0, 800))}</span></div>`).join('')
    || '<div class="hint">这个页面里没有解析出任何可用字段</div>';
}

function showClipResult(r) {
  const c = r.comic || {}, m = r.meta || {}, k = r.counts || {};
  const continuous = clipLog.length > 1;
  const logHtml = continuous ? `<div class="clip-log"><div class="hint" style="margin:0 0 6px">本次连续导入 ${clipLog.length} 部：</div>${clipLog.map((x, i) =>
    `<div class="clip-log-row">${i + 1}. ${esc(x.comic?.title || '?')}<span>${esc(x.matchedBy || '')} · 标签 ${x.counts?.tags || 0} / 人物 ${x.counts?.characters || 0}</span></div>`).join('')}</div>` : '';
  modal(`已从剪贴板导入${continuous ? ' · 第 ' + clipLog.length + ' 部' : ''}`,
    `<div class="clip-result">
      <div class="clip-ok-head"><b>${esc(c.title || m.title || '已导入')}</b>
        <span class="clip-badge">${esc(r.matchedBy || '')}${r.clearedFailed ? ' · 已移出失败库' : ''}</span></div>
      <div class="hint" style="margin:0 0 10px">实际写回：${k.tags || 0} 个分类标签 · ${k.authors || 0} 位作者 · ${k.characters || 0} 位登场人物 · ${k.works || 0} 个原作。下面是这次从页面里解析到的内容：</div>
      <div class="clip-fields">${clipFieldList(m)}</div>
      ${logHtml}
      <div class="hint" style="margin:10px 0 0">想连续导入就别关这个窗口：切到浏览器复制下一部，回来再按一次 ${esc(hotkeyLabel(actionKey('hotkeyImportMeta')))}，结果会累计在下面。</div>
    </div>`,
    `<span class="spacer"></span><button class="btn" id="clipGoDetail">打开作品详情</button><button class="btn primary" data-close>完成</button>`);
  const goBtn = $('#clipGoDetail');
  if (goBtn) goBtn.onclick = () => { const id = c.id; closeModal(); if (id) go('detail', { comicId: id }); };
}

function showClipError(r) {
  modal('导入未成功',
    `<div class="clip-err">${esc(r.error || '未知原因')}</div>
     <div class="hint" style="margin:10px 0">常见原因：复制到了验证页 / 列表页、只选中了一小段文字，或库里没有这个禁漫号。${r.reason === 'no_match' ? '可先打开对应作品的详情页，再按一次快捷键，软件会以当前作品为准。' : ''}</div>
     ${r.meta ? `<div class="clip-fields">${clipFieldList(r.meta)}</div>` : ''}`,
    `<span class="spacer"></span><button class="btn" id="clipErrHelp">查看详细用法</button><button class="btn primary" data-close>知道了</button>`);
  const h = $('#clipErrHelp');
  if (h) h.onclick = showClipHelp;
}

function showClipHelp() {
  modal('复制页面的正确姿势',
    `<div class="clip-help">
      <p><b>方式一（最简单）</b>：在浏览器打开作品详情页，等真正加载出内容，按 <kbd>Ctrl</kbd>+<kbd>A</kbd> 全选、<kbd>Ctrl</kbd>+<kbd>C</kbd> 复制。复制的是渲染后的页面，软件会从里面的链接认出禁漫号。</p>
      <p><b>方式二（最稳）</b>：页面右键「查看网页源代码」，在新标签里 <kbd>Ctrl</kbd>+<kbd>A</kbd> → <kbd>Ctrl</kbd>+<kbd>C</kbd>。源码含 canonical 声明，识别最准。</p>
      <p><b>方式三</b>：把页面 HTML 粘进详情页「导入元数据」的输入框，点「解析并导入」。</p>
      <div class="hint" style="margin:0">注意：别停在 Cloudflare 的 <i>Just a moment…</i> 验证页复制；若库里没有这个禁漫号，先打开对应作品详情页，软件会以当前作品为准并做同号校验。结果窗口不关可以连续导入多部。</div>
    </div>`,
    `<span class="spacer"></span><button class="btn primary" data-close>知道了</button>`);
}

async function importMetaFromClipboard() {
  if (clipBusy) return toast('正在解析上一个页面，请稍候');
  clipBusy = true;
  try {
    const html = await readClipboardHtmlFront();
    const targetId = state.view === 'detail' && state.detail?.id ? state.detail.id : '';
    // 前端读到就带上；读不到时 body 很小，后端主进程会自己读系统剪贴板。
    const r = await api('/api/metadata/clipboard', { method: 'POST', body: html ? { html, targetId } : { targetId } });
    if (!r.ok) return showClipError(r);
    // 结果窗口还开着=连续导入，累计；已关闭=新一轮，清空重来。
    if ($('#overlay').hidden) clipLog.length = 0;
    clipLog.push(r);
    if (state.view === 'detail' && r.comic?.id === state.comicId) {
      state.detail = await api('/api/comics/' + encodeURIComponent(r.comic.id));
    }
    await bootstrap();
    showClipResult(r);
  } catch (e) { toast(e.message); }
  finally { clipBusy = false; }
}

function importMeta() {
  modal('导入元数据', `<div class="hint" style="margin:0 0 10px">粘贴对应作品页面的 HTML 源码，仅解析作品名、标签、作者、作品（角色出处）、登场人物、简介等纯文本要素并合并入本地库。</div>
    <textarea id="metaHtml" style="width:100%;min-height:180px;border:1px solid #ddd;border-radius:3px;padding:9px;font-size:12px" placeholder="在此粘贴页面 HTML…"></textarea>
    <div class="form-row" style="margin:10px 0 0"><label>&nbsp;</label>
      <button class="btn small" id="metaFromClip">从剪贴板读入上方输入框</button>
      <button class="btn small primary" id="metaClipAuto">一键导入（自动匹配作品）</button></div>`,
    `<span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn primary" id="metaOk">解析并导入</button>`);
  const ta = $('#metaHtml');
  // 浏览器里 Ctrl+C 复制的是富文本：直接取 text/html，比粘进来的纯文本更完整。
  if (ta) ta.addEventListener('paste', e => {
    const h = e.clipboardData?.getData('text/html');
    if (h && h.length > 300) { e.preventDefault(); ta.value = h; toast('已读入页面 HTML'); }
  });
  const fromClip = $('#metaFromClip');
  if (fromClip) fromClip.onclick = async () => {
    const h = await readClipboardHtmlFront();
    if (h) { ta.value = h; toast('已读入剪贴板里的页面，点「解析并导入」生效'); }
    else toast('前端读不到剪贴板，请直接 Ctrl+V 粘贴到上面的输入框');
  };
  const auto = $('#metaClipAuto');
  if (auto) auto.onclick = () => importMetaFromClipboard();
  $('#metaOk').onclick = async () => {
    const html = $('#metaHtml').value.trim(); if (!html) return toast('请先粘贴 HTML');
    try {
      const r = await api('/api/metadata/import', { method: 'POST', body: { id: state.detail.id, html } });
      closeModal(); state.detail = r; await bootstrap(); toast('元数据已导入');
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
    // 一次抓取可能同时改名、站点改号：把有的提示都拼上，别漏掉改名结果。
    const notes = [r.renameNote, r.codeNote, r.authNote].filter(Boolean);
    // 抓回来的字段是空的：不是「成功了但没内容」，要明确说明原因，别让用户以为标签被吞了。
    const thin = !(r.tags || []).length && !(r.authors || []).length;
    if (thin) notes.push('这次没抓到标签和作者：可能未登录（登录后才可见部分标签），或这部页面本身没填');
    else if (!state.boot?.settings?.jmPassSet) notes.push('提示：未配置禁漫账号，少数标签只有登录后才显示');
    toast(notes.length ? notes.join('；') : '已从禁漫天堂更新元数据');
  } catch (e) {
    toast(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '抓取tag'; }
  }
}

/* ---------------- 设置页：网络代理 ---------------- */
async function refreshProxyStatus() {
  try {
    const r = await api('/api/proxy/status');
    const lab = $('#sysProxyLabel');
    if (lab) lab.textContent = r.system || '未检测到系统代理';
    const inp = $('#setProxy');
    if (inp && !inp.value) inp.placeholder = r.system ? `留空=用系统代理（${r.system}）` : '留空=用系统代理；off=直连';
  } catch (_) { /* 非关键 */ }
}
async function applyProxySetting() {
  const val = $('#setProxy')?.value.trim() || '';
  const out = $('#proxyResult'); if (out) out.textContent = '应用中…';
  try {
    const r = await api('/api/proxy/apply', { method: 'POST', body: { proxy: val } });
    if (out) out.textContent = r.applied ? '已启用：' + r.applied : '已设为直连';
    toast(r.applied ? '网络代理已启用：' + r.applied : '已关闭代理，改为直连');
    await refreshProxyStatus();
  } catch (e) { if (out) out.textContent = e.message; toast(e.message); }
}
async function testProxy() {
  const out = $('#proxyResult'); if (out) out.textContent = '正在测试…';
  try {
    const r = await api('/api/proxy/test', { method: 'POST', body: { url: 'https://www.baidu.com', timeout: 12000 } });
    if (out) out.textContent = r.ok ? `连通正常（HTTP ${r.status}，${r.elapsed}ms）` : `连接失败：${r.error}（${r.elapsed}ms）`;
  } catch (e) { if (out) out.textContent = e.message; }
}

/**
 * 回填禁漫账号密码：密码只存本机（data/library.json），设置页直接显示在输入框里，
 * 需要遮挡时用右侧小眼睛切换掩码。只回填空输入框，不覆盖用户已经输入的内容。
 */
async function fillJmAccount() {
  const u = $('#setJmUser'), p = $('#setJmPass');
  if (!u && !p) return;
  let acc = null;
  try { acc = await api('/api/jm/account'); } catch (_) { return; }
  if (!acc) return;
  if (u && !u.value) u.value = acc.user || '';
  if (p && !p.value) p.value = acc.pass || '';
}

/**
 * 保存禁漫账号：填完就存。
 * 账号密码以前只在页面底部「保存设置」时才落盘，用户点「测试登录」测完就以为存过了，
 * 下次进来输入框空的、以为软件没记住——所以单独走这里，并在输入框失焦时自动调用。
 */
async function saveJmAccount(opts = {}) {
  const userEl = $('#setJmUser'), passEl = $('#setJmPass'), out = $('#jmResult');
  if (!userEl && !passEl) return false;
  const user = userEl ? userEl.value.trim() : '';
  const pass = passEl ? passEl.value : '';
  // 什么都没填：如果本来就没存过账号，那没什么可写；
  // 如果存过账号而用户把输入框清空了，那就是「要清掉」，得照清。
  const savedUser = String(state.boot?.settings?.jmUser || '');
  if (!user && !pass && !savedUser && !opts.force) return false;
  if (pass && !user) { if (out && !opts.keepHint) out.textContent = '请先填账号，再保存密码'; return false; }
  const body = { jmUser: user };
  if (pass) body.jmPass = pass;       // 密码框留空=保留原来那份，不覆盖
  if (!user) body.clearJmPass = true; // 把账号清空等于清除账号，别留下对不上号的旧密码
  try {
    const r = await api('/api/settings', { method: 'POST', body });
    // 不回整页 bootstrap：那会把设置页其他还没保存的输入（代理、站点地址…）一起刷掉。
    // 只把服务端确认过的状态合回本地，然后就地更新这几个控件。
    if (r && r.settings) {
      if (!state.boot.settings) state.boot.settings = {};
      Object.assign(state.boot.settings, r.settings);
    }
    const saved = !!(state.boot?.settings?.jmUser && state.boot.settings.jmPassSet);
    if (passEl) {
      // 不要清空密码框：清空会让人以为「密码没存上」。保留刚才输入的内容，想改直接改；
      // 留空提交仍然表示「沿用已存的那份」，不会把密码覆盖成空。
      passEl.placeholder = saved ? '已保存' : '未设置';
    }
    const clearBtn = $('#jmClearBtn'); if (clearBtn) clearBtn.disabled = !saved;
    if (out && !opts.keepHint) {
      out.textContent = !user ? '账号已清空'
        : saved ? `已保存账号 ${user}（密码已存本机）` : '账号已保存，还缺密码';
    }
    if (!opts.silent) toast(!user ? '已清除禁漫账号' : (saved ? '禁漫账号已保存' : '账号已保存，请再填密码'));
    return true;
  } catch (e) {
    if (out && !opts.keepHint) out.textContent = '保存失败：' + e.message;
    if (!opts.silent) toast(e.message);
    return false;
  }
}

/** 禁漫登录测试：先认「抓取窗口」里的登录态（不依赖 Python），再用账号走 jmcomic 校验。 */
async function jmTestLogin() {
  const out = $('#jmResult');
  const btn = $('#jmTestBtn');
  const user = $('#setJmUser') ? $('#setJmUser').value.trim() : '';
  const pass = $('#setJmPass') ? $('#setJmPass').value : '';
  if (out) out.textContent = '正在检查登录态…';
  // 两条通道串起来最长要几十秒（浏览器读页面 + Python 首次启动）：按钮要锁住、界面要报秒数，
  // 否则「正在检查登录态…」一动不动，看起来就是卡死。
  if (btn) { btn.dataset.label = btn.textContent; btn.textContent = '检查中…'; btn.disabled = true; }
  const t0 = Date.now();
  const tick = setInterval(() => {
    if (out) out.textContent = `正在检查登录态…（已等 ${Math.round((Date.now() - t0) / 1000)} 秒，最长 40 秒）`;
  }, 1000);
  const ctrl = new AbortController();
  const guard = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 45000);
  const body = { jmUser: user };
  if (pass) body.jmPass = pass; // 留空=用已保存的密码，不覆盖
  try {
    const r = await api('/api/jm/login-test', { method: 'POST', body, signal: ctrl.signal });
    // 账号能登上去就顺手存下，不用再点一次保存：测试成功=这套凭据可用。
    if (r.ok && r.via !== 'browser') await saveJmAccount({ silent: true, keepHint: true });
    if (out) {
      out.textContent = r.ok
        ? (r.via === 'browser'
          ? `登录态可用：${r.note || '已在「抓取窗口」里登录禁漫'}，抓取会带这个登录态`
          : `登录成功${r.user ? '（账号 ' + r.user + '）' : ''}，账号已保存，之后抓取将带登录态`)
        : `登录失败：${r.loginError || '未知原因'}${r.browserNote ? `（抓取窗口：${r.browserNote}）` : ''}`;
    }
    toast(r.ok ? (r.via === 'browser' ? '浏览器登录态可用' : '禁漫登录成功，账号已保存') : '禁漫登录失败');
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(e.message || ''));
    if (out) out.textContent = aborted
      ? '登录态检查超时（45 秒）：站点没响应，或「抓取窗口」停在验证页。先在窗口里过一次验证，再点一次「测试登录」。'
      : '登录失败：' + e.message;
  } finally {
    clearInterval(tick); clearTimeout(guard);
    if (btn) { btn.textContent = btn.dataset.label || '测试登录'; delete btn.dataset.label; btn.disabled = false; }
  }
}

/* ---------------- 设置页：软件内抓取窗口 ---------------- */
/** 统一落文案：不管成功、失败、超时，都必须把结论写到界面上，不让用户看见按钮「没反应」。 */
function browserSay(text, detail) {
  const out = $('#browserResult'), sub = $('#browserDetail');
  if (out) out.textContent = text;
  if (sub) sub.textContent = detail || '';
}
async function refreshBrowserStatus(silent = true) {
  if (!silent) browserSay('正在检测…', '最多等 5 秒');
  try {
    const r = await api('/api/browser/status');
    if (!r.available) {
      browserSay('不可用：' + (r.error || '未知原因'));
      return;
    }
    const where = r.mode === 'cdp' ? '外部浏览器的调试端口已被检测到，可直接抓取' : '';
    if (r.opened) {
      browserSay('抓取窗口已打开', `${r.url ? '当前页面：' + r.url : ''}${r.title ? '（' + r.title + '）' : ''}`.trim());
    } else {
      browserSay('就绪：点「打开抓取窗口」过一次验证，之后自动使用', where);
    }
  } catch (e) {
    browserSay('检测失败：' + (e.message || '请求出错'));
  }
}
async function openBrowserWindow() {
  browserSay('正在打开抓取窗口…', '');
  try {
    const r = await api('/api/browser/open', { method: 'POST', body: {} });
    if (!r.opened) {
      const msg = r.error || '打开失败';
      browserSay('打开失败：' + msg);
      toast('打开失败：' + msg);
      return;
    }
    browserSay('抓取窗口已打开：在里面完成验证后可最小化，批量抓取会自动用它', r.url || '');
    toast('抓取窗口已打开，过完验证可最小化');
  } catch (e) {
    browserSay('打开失败：' + e.message);
    toast('打开失败：' + e.message);
  }
}
async function closeBrowserWindow() {
  try {
    const r = await api('/api/browser/close', { method: 'POST', body: {} });
    browserSay(r.closed ? '抓取窗口已关闭，下次抓取时会重新打开' : '抓取窗口本来就没开', '');
  } catch (e) { browserSay('关闭失败：' + e.message); }
}

/* ---------------- 设置页：批量抓取元数据 ---------------- */
let batchPollTimer = null;
/** 供退出确认读取的抓取快照：executeJavaScript 在页面世界同步调用，不能用异步接口。 */
let batchRunning = false, batchProgress = '';
function fmtEta(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const m = Math.floor(sec / 60), r = Math.round(sec % 60);
  return m ? `${m} 分 ${String(r).padStart(2, '0')} 秒` : `${r} 秒`;
}
/** 最近抓取结果：一眼看出刚才是哪部成功、哪部失败及原因。 */
function batchRecentHtml(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return `<div class="batch-recent">${list.slice(-6).reverse().map(x =>
    `<div class="batch-item ${x.ok ? 'ok' : 'bad'}"><b>${esc(x.title || x.code || '')}</b><span>${x.ok ? '✓ 成功' : '✗ 失败'}</span><span>${x.ms ?? 0} ms</span><em>${esc(String(x.detail || '').slice(0, 160))}</em></div>`).join('')}</div>`;
}
function paintBatchStatus(s) {
  const p = $('#batchPending'), fp = $('#batchFailedPending'), mp = $('#batchManual'), ap = $('#batchAll'), el = $('#batchStatus'), btn = $('#batchFetchBtn'), cancelBtn = $('#batchCancelBtn');
  batchRunning = !!s.running;
  batchProgress = s.running ? `${s.done}/${s.total} 部（成功 ${s.updated}，失败 ${s.failed}）` : '';
  if (p) p.textContent = s.pending;
  if (mp) mp.textContent = Number.isFinite(s.manualSkipped) ? s.manualSkipped : mp.textContent;
  if (fp) fp.textContent = Number.isFinite(s.failedPending) ? s.failedPending : (state.boot?.stats?.failedCount ?? 0);
  if (ap) ap.textContent = Number.isFinite(s.allPending) ? s.allPending : ap.textContent;
  if (el) {
    const live = s.running ? `<div class="batch-live">
      <div class="batch-line">正在抓取：<b>${esc(s.current || '准备中…')}</b></div>
      <div class="batch-line">进度 <b>${s.done}/${s.total}</b> · 成功 <b>${s.updated}</b> · 失败 <b>${s.failed}</b> · 速度 <b>${Number(s.speed) > 0 ? s.speed + ' 部/秒' : '统计中…'}</b> · 预计剩余 <b>${fmtEta(s.etaSec) || '统计中…'}</b></div>
    </div>` : '';
    el.innerHTML = live + batchRecentHtml(s.recent) + (s.running ? '' : s.canceled
        ? `已取消：抓到 ${s.done}/${s.total} 部即停止。未完成的作品仍留在待抓取列表，随时可以再点一次。${s.returnedToFailed ? `其中 ${s.returnedToFailed} 部原在「抓取失败库」重抓，已放回失败库。` : ''}${s.markedFailed ? `已确认失败的 ${s.markedFailed} 部已归入「抓取失败库」（文件仍在原书库）。` : ''}`
        : s.aborted
          ? `已中止：${esc(s.aborted)}${s.markedFailed ? `本次 ${s.markedFailed} 部失败作品已归入「抓取失败库」（文件仍在原书库）。` : ''}`
          : (s.done
            ? (s.scope === 'all'
              ? `上次重抓全库：共 ${s.total} 部，成功 ${s.updated}，本次没抓到 ${s.failed} 部（<b>保留原有数据，没有进失败库</b>）`
                + `${s.ignoredStripped ? `；顺手删掉无效标签 <b>${s.ignoredStripped}</b> 条` : ''}`
                + `；待抓取 ${s.pending} 部${s.failed && s.errors?.length ? '；没抓到的：' + s.errors.map(x => x.title || x.code).join('、') : ''}`
              : `上次完成：共 ${s.total} 部，成功 ${s.updated}，失败 ${s.failed}${s.markedFailed ? `（${s.markedFailed} 部已归入「抓取失败库」，文件仍在原书库）` : ''}${s.ignoredStripped ? `；顺手删掉无效标签 ${s.ignoredStripped} 条` : ''}；待抓取 ${s.pending} 部${s.failed && s.errors?.length ? '；失败：' + s.errors.map(x => x.title || x.code).join('、') : ''}`)
            : `待抓取 ${s.pending} 部`));
  }
  const scopeNow = $('#batchScope')?.value || 'pending';
  if (btn) {
    btn.disabled = !!s.running;
    btn.textContent = s.running ? '抓取中…'
      : scopeNow === 'failed' ? '重抓失败库作品'
        : scopeNow === 'all' ? '重抓全部作品' : '开始批量抓取';
  }
  if (cancelBtn) cancelBtn.hidden = !s.running;
  // 失败数在抓取过程中会变；徽标读的是启动时的 boot 快照，随进度实时同步，避免「页面 126 / 左栏 45」。
  if (state.boot?.stats && Number.isFinite(s.failedCount) && state.boot.stats.failedCount !== s.failedCount) {
    state.boot.stats.failedCount = s.failedCount;
    renderNav();
  }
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
    const picked = $('#batchScope')?.value || 'pending';
    const scope = picked === 'failed' || picked === 'all' ? picked : 'pending';
    if (scope === 'all') {
      // 重抓全库耗时较长、且会用站点数据覆盖现有标签，先说清楚再开跑。
      const nAll = ($('#batchAll')?.textContent || '').trim();
      const manual = ($('#batchManual')?.textContent || '').trim();
      const extra = state.batchIncludeManual ? '' : `其中你自己标注过的 <b>${manual || '若干'}</b> 部默认跳过（勾选上面的选项可以一起覆写）。`;
      const yes = await askConfirm('重抓全部作品',
        `<div style="font-size:13px;color:#666;line-height:1.9">将按禁漫号重抓全库 <b>${nAll || '全部'}</b> 部作品的标签、作者、人物、原作与简介，用来补齐「以前抓少了」的字段。<br>`
        + `· <b>合集里的成员各自单独抓</b>，合集只是合并显示：不会解散、不会改文件夹、成员仍在合集里；<br>`
        + `· 抓回来的标签若在<b>无效标签库</b>里，会被当场删掉，以后也不会再写回；<br>`
        + `· 这次没抓到的作品<b>保留原有数据，不会进失败库</b>；<br>`
        + `· 已抓取过的也会重新抓，作品多的库会比较久，可随时点「取消抓取」。${extra ? '<br>' + extra : ''}</div>`,
        '开始重抓');
      if (!yes) return;
    }
    const body = { scope };
    if (scope === 'all') body.includeManual = !!state.batchIncludeManual;
    const r = await api('/api/metadata/batch-fetch', { method: 'POST', body });
    toast(r.started
      ? `开始抓取 ${r.total} 部${scope === 'failed' ? '（失败库重抓，成功即移出失败栏）' : scope === 'all' ? '（重抓全库，合集成员逐个抓）' : ''}`
      : r.message);
    if (r.started) {
      paintBatchStatus({ running: true, total: r.total, done: 0, updated: 0, failed: 0, pending: r.total, errors: [], current: '', recent: [], speed: 0, etaSec: 0, scope });
      stopBatchPoll();
      batchPollTimer = setInterval(pollBatchFetch, 500);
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
  // 禁漫账号：离开输入框就落盘，不依赖页面底部的「保存设置」（以前漏点就白填了，重启还是一片空白）。
  if (e.target.id === 'setJmUser' || e.target.id === 'setJmPass') {
    saveJmAccount({ silent: true }).catch(() => {});
    return;
  }
  if (e.target.id === 'batchScope') {
    const v = e.target.value;
    const b = $('#batchFetchBtn');
    if (b && !b.disabled) {
      b.textContent = v === 'failed' ? '重抓失败库作品' : v === 'all' ? '重抓全部作品' : '开始批量抓取';
    }
    return;
  }
  if (e.target.id === 'batchIncludeManual') { state.batchIncludeManual = e.target.checked; return; }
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
    const q = e.target.value.trim();
    // 已经停在搜索结果页：只换关键词，不重复压栈（否则每敲一个字都进一次历史）。
    if (state.view === 'search') {
      if (!q) return go('library'); // 清空关键词 = 退出搜索
      state.q = q; updateHash(); renderNav(); render();
      return;
    }
    if (!q) return; // 不在搜索页又没有关键词：什么都不做
    // 必须走 go()：压入导航历史、清掉推荐阅读链、更新 hash。
    // 之前这里直接改 state.view，导致详情→另一部→搜索→再点作品后，
    // 「返回」会跳过搜索界面（栈里没有它）并残留上一条阅读链。
    go('search', { q });
  }, 220);
});
document.addEventListener('keydown', e => {
  const fullKey = actionKey('hotkeyFullscreen');
  const macFull = e.ctrlKey && e.metaKey && (e.key === 'f' || e.key === 'F');
  const isFull = (!!fullKey && isHotkeyEvent(e, fullKey)) || macFull;
  // 全屏键只在阅读器里生效；别处拦掉浏览器默认全屏，避免界面状态不一致
  if (isFull) e.preventDefault();

  const typing = e.target instanceof Element && e.target.closest('input,textarea,[contenteditable]');
  // 剪贴板导入特意放在弹窗判断之前：结果窗口不关时，可以连续导入下一部。
  const importKey = actionKey('hotkeyImportMeta');
  if (importKey && !typing && !e.repeat && !hotkeyCapture && isHotkeyEvent(e, importKey)) {
    e.preventDefault(); return importMetaFromClipboard();
  }
  // 返回上一页（组合可在设置里改）。客户端导航走 replaceState、浏览器历史是空的，
  // 拦下默认后退改走软件内的导航历史，避免按了没反应。
  const backKey = actionKey('hotkeyBack');
  if (backKey && !reader && $('#overlay').hidden && !typing &&
      isHotkeyEvent(e, backKey) && state.backStack.length) {
    e.preventDefault(); return goBack();
  }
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
  // 抓取当前作品（详情页）：走在线通道；连不上时仍可用剪贴板导入这条备用路径。
  const fetchKey = actionKey('hotkeyFetchMeta');
  if (fetchKey && !e.repeat && !typing && isHotkeyEvent(e, fetchKey) &&
      !reader && state.view === 'detail' && state.detail?.id) {
    e.preventDefault(); return fetchMeta();
  }
  if (reader) {
    // 全屏键（设置里可改，macOS 另保留 Ctrl+Cmd+F）；全屏中 Esc 先退出全屏，不直接关闭阅读器
    if (isFull) {
      e.preventDefault(); if (!e.repeat) setReaderFull(!readerFull); return;
    }
    if (e.key === 'Escape' && readerFull) { e.preventDefault(); setReaderFull(false); return; }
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
    if (e.ctrlKey || e.metaKey) {
      if (e.key === '0') { e.preventDefault(); return resetZoom(); }
      if (e.key === '=' || e.key === '+') { e.preventDefault(); return zoomBy(1.2); }
      if (e.key === '-' || e.key === '_') { e.preventDefault(); return zoomBy(1 / 1.2); }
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
  if (state.view === 'detail' && draft) {
    out.push({ key: 'review', text: '有尚未发表的书评', detail: '退出会丢失当前编辑的内容。' });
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
/** 软件内的退出确认卡（替代系统弹窗）。resolve(true) 表示确认退出。 */
window.__iceDayAskExit = reasons => new Promise(resolve => {
  const old = document.getElementById('exitOverlay');
  if (old) old.remove();
  const items = Array.isArray(reasons) ? reasons : [];
  const icons = {
    fetch: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/></svg>',
    review: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>',
    read: '<svg viewBox="0 0 24 24"><path d="M4 19V5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2Z"/><path d="M8 7h7M8 11h7"/></svg>',
    select: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 3 3 5-6"/></svg>',
    default: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>'
  };
  const list = items.length
    ? `<ul class="exit-list">${items.map(r => `<li class="exit-item"><span class="exit-ico">${icons[r.key] || icons.default}</span><span class="exit-copy"><b>${esc(r.text || '')}</b>${r.detail ? `<small>${esc(r.detail)}</small>` : ''}</span></li>`).join('')}</ul>`
    : '<p class="exit-empty">当前没有正在进行的任务，随时可以回来。</p>';
  const overlay = document.createElement('div');
  overlay.id = 'exitOverlay';
  overlay.className = 'exit-overlay';
  overlay.innerHTML = `<div class="exit-card" role="dialog" aria-modal="true" aria-label="退出 IceDay">
    <div class="exit-mark"><svg viewBox="0 0 24 24"><path d="M12 3v9"/><path d="M18.4 6.6a8 8 0 1 1-12.8 0"/></svg></div>
    <h2 class="exit-title">${items.length ? (items.length === 1 ? '还有一个操作没做完' : `还有 ${items.length} 个操作没做完`) : '要退出 IceDay 吗？'}</h2>
    <p class="exit-sub">${items.length ? '退出前确认一下，下面这些内容将不会被保存。' : '所有操作都已完成，数据已保存在本机。'}</p>
    ${list}
    <div class="exit-actions"><button class="btn" id="exitStay">继续留在 IceDay</button><button class="btn primary" id="exitQuit">确认退出</button></div>
    <div class="exit-hint">按 <kbd>Esc</kbd> 返回软件</div>
  </div>`;
  document.body.appendChild(overlay);
  let settled = false;
  const done = v => {
    if (settled) return;
    settled = true;
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    resolve(!!v);
  };
  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
  };
  document.addEventListener('keydown', onKey, true);
  $('#exitStay').onclick = () => done(false);
  $('#exitQuit').onclick = () => done(true);
  overlay.addEventListener('click', e => { if (e.target === overlay) done(false); });
  $('#exitStay').focus();
});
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

/* 下滑时鼠标会连续扫过几十张卡片：每张都跑阴影/位移/按钮淡入过渡 = 持续重绘掉帧。
 * 滚动期间统一关掉这些 hover 动效，停稳 100ms 后恢复，不影响点击与静态悬停。 */
let scrollIdleTimer = null;
function setupScrollIdle() {
  const content = $('#content');
  if (!content || setupScrollIdle.bound) return;
  setupScrollIdle.bound = true;
  content.addEventListener('scroll', () => {
    document.body.classList.add('is-scrolling');
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => document.body.classList.remove('is-scrolling'), 100);
  }, { passive: true });
}
setupScrollIdle();
bootstrap().catch(e => { $('#content').innerHTML = `<div class="empty">初始化失败：${esc(e.message)}</div>`; });
