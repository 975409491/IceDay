'use strict';

/**
 * 软件内「抓取窗口」：用 IceDay 自己的 Chromium 窗口加载站点，
 * 用户在窗口里过 Cloudflare 验证（Cookie 会留在本机），软件再从同一窗口取 HTML。
 *
 * 对比旧的浏览器调试端口方案：不需要退出 Chrome、不需要命令行参数、不需要复制命令，
 * 点一下按钮就有一个窗口，验证过一次之后批量抓取直接复用它。
 * 窗口与主界面同一个 session，因此自动继承「设置 → 网络代理」里配好的代理。
 */

const CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|turnstile|Verifying you are human|Attention Required|安全检查|正在验证/i;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function parts() {
  try {
    if (!process.versions.electron) return null;
    const el = require('electron');
    return el && el.BrowserWindow ? el : null;
  } catch (_) { return null; }
}

/** 去掉 Electron 标识：站点看到 Electron 会直接判成自动化浏览器。 */
function chromeUA() {
  const c = process.versions.chrome || '131.0.0.0';
  const plat = process.platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'linux' ? 'X11; Linux x86_64' : 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${plat}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${c} Safari/537.36`;
}

let win = null;
let lastTitle = '';
let lastError = '';
let lastRedirect = ''; // 站点把请求编号跳到另一个编号时的落点（作品改号）
let busy = false;

function alive() {
  return !!(win && !win.isDestroyed());
}

function currentUrl() {
  if (!alive()) return '';
  try { return win.webContents.getURL(); } catch (_) { return ''; }
}

/** 供设置页「检测」使用：始终返回可读结论，不抛异常。 */
function status() {
  const el = parts();
  if (!el) {
    return {
      available: false, mode: 'none', opened: false, title: '', url: '',
      error: '当前是浏览器/命令行模式运行，软件内抓取窗口只在桌面客户端里可用；可以改用「数据爬取」复制导入。'
    };
  }
  return {
    available: true, mode: 'window', opened: alive(), title: lastTitle, url: currentUrl(),
    redirect: lastRedirect, error: lastError
  };
}

function ensureWindow({ show = true } = {}) {
  const el = parts();
  if (!el) throw new Error('当前环境不能创建抓取窗口');
  if (alive()) {
    if (show) { try { if (win.isMinimized()) win.restore(); win.showInactive(); } catch (_) {} }
    return win;
  }
  const { BrowserWindow } = el;
  const w = new BrowserWindow({
    width: 1024, height: 760, minWidth: 640, minHeight: 480,
    title: 'IceDay 抓取窗口（过完验证可最小化）',
    backgroundColor: '#ffffff', show: false, autoHideMenuBar: true,
    webPreferences: {
      // 不开 node：站点页面不需要任何本地能力，安全边界与普通浏览器一致。
      nodeIntegration: false, contextIsolation: true, spellcheck: false,
      backgroundThrottling: false // 最小化后仍要能取到页面，不让 Chromium 降频
    }
  });
  win = w;
  try { w.webContents.setUserAgent(chromeUA()); } catch (_) {}
  w.webContents.setWindowOpenHandler(({ url }) => {
    // 站内弹窗一律在本窗口里开，避免冒出无主窗口
    if (/^https?:/i.test(url)) { w.loadURL(url).catch(() => {}); }
    return { action: 'deny' };
  });
  w.webContents.on('page-title-updated', (_e, t) => { lastTitle = String(t || ''); });
  w.on('closed', () => { if (win === w) win = null; });
  if (show) w.once('ready-to-show', () => { try { w.showInactive(); } catch (_) {} });
  return w;
}

/** 打开窗口停在指定地址（一般是站点首页），让用户先过验证。 */
async function open(url) {
  const el = parts();
  if (!el) throw new Error('当前是浏览器/命令行模式，不能打开软件内抓取窗口');
  const w = ensureWindow({ show: true });
  const target = String(url || '').trim();
  lastError = '';
  if (!target) return { opened: true, url: currentUrl() };
  w.loadURL(target).catch(e => { lastError = e.message || String(e); });
  return { opened: true, url: target };
}

function pageReady(html) {
  return !!html && html.length > 3000 && !CHALLENGE_RE.test(html.slice(0, 8000));
}

function pathOf(u) {
  try { return new URL(u).pathname.replace(/\/+$/, '') || '/'; }
  catch (_) { return ''; }
}

/**
 * 在抓取窗口里加载 url 并取回 HTML。
 * 首次几秒没拿到页面就把窗口显示出来，让用户可能需要在里面点一下验证。
 * 任一时刻只允许一个调用（批量抓取本来就是串行的）。
 */
async function fetchHtml(url, { waitMs = 30000 } = {}) {
  if (!parts()) throw new Error('当前环境不能使用软件内抓取窗口');
  if (busy) throw new Error('抓取窗口正忙，请稍后再试');
  busy = true;
  lastError = '';
  lastRedirect = '';
  try {
    // 窗口本来没开：直接亮出来让用户看到（可能需要在里面过验证）；
    // 已经开着且可见：不打扰，按原样复用。开始时不可见的，抓完再藏回去。
    const existed = alive();
    const wasVisible = existed && (() => { try { return win.isVisible(); } catch (_) { return false; } })();
    const w = ensureWindow({ show: !existed });
    const wantPath = pathOf(url);
    // 请求的就是作品页时，站点可能把旧编号跳到新编号（/album/1167470 → /album/1167288）。
    // 页面本身是作品页就该收下，否则会被误判成「抓不到 / 搜不到」。
    const wantAlbum = /^\/album\/\d+$/.test(wantPath);
    let redirectedTo = '';
    try { await w.loadURL(url); } catch (e) { /* 403/挑战页也会走完加载，交给下面的轮询判断 */ }

    const startedAt = Date.now();
    const deadline = startedAt + waitMs;
    let revealed = false;
    while (Date.now() < deadline) {
      await sleep(700);
      let raw;
      try {
        raw = await w.webContents.executeJavaScript(
          'JSON.stringify({r:document.readyState,t:document.title||"",u:location.href,h:(document.documentElement?document.documentElement.outerHTML:"")})', true);
      } catch (_) { continue; } // 页面正在跳转（过验证会刷新）
      if (!raw) continue;
      let s;
      try { s = JSON.parse(raw); } catch (_) { continue; }
      lastTitle = s.t || lastTitle;
      // 站点的「作品不存在」错误页（/error/album_missing）：立刻结束等待，
      // 交给上层记成「这部没有」，不要白等二十多秒。
      if (s.r === 'complete' && /^\/error\//.test(pathOf(s.u))) {
        const missing = /album_missing/i.test(s.u) || /album_missing/i.test(String(s.h || '').slice(0, 20000));
        lastError = missing ? '站点上没有这个禁漫号的作品页（album_missing）' : `站点返回错误页：${s.u}`;
        if (!existed) { try { w.hide(); } catch (_) {} }
        const err = new Error(lastError);
        err.siteErrorPage = true;
        if (missing) { err.soft = true; err.status = 404; }
        throw err;
      }
      const here = pathOf(s.u);
      const sameAlbum = wantAlbum && /^\/album\/\d+$/.test(here);
      if (s.r === 'complete' && (here === wantPath || sameAlbum) && pageReady(s.h)) {
        // 站点把编号改掉了：记下来，抓取逻辑可以据此提示用户「这部已改号」。
        if (here !== wantPath) redirectedTo = here;
        lastRedirect = redirectedTo;
        // 开始时窗口不可见（新建或之前藏起来的）：抓完再藏回去，别在用户面前闪。
        if (!wasVisible) { try { w.hide(); } catch (_) {} }
        return s.h;
      }
      // 卡在验证页：把窗口亮出来让用户点一下（只提醒一次）。复用的隐藏窗口也一样要亮。
      if (!revealed && Date.now() - startedAt > 3500 && CHALLENGE_RE.test(String(s.h || '').slice(0, 8000))) {
        revealed = true;
        try { if (win.isMinimized()) win.restore(); win.showInactive(); } catch (_) {}
      }
    }
    // 超时：留下窗口，用户可以在里面继续验证，下次抓取直接复用
    try { if (win.isMinimized()) win.restore(); win.showInactive(); } catch (_) {}
    throw new Error(`抓取窗口在 ${Math.round(waitMs / 1000)} 秒内没拿到成品页${lastTitle ? '（当前标题：' + lastTitle + '）' : ''}。`
      + '窗口已留给你，在里面完成验证后重试即可。');
  } finally {
    busy = false;
  }
}

/** 读取抓取窗口当前页面 HTML（设置页/诊断用，不改变窗口状态）。 */
async function peek() {
  if (!alive()) return '';
  try {
    return (await win.webContents.executeJavaScript(
      'document.documentElement?document.documentElement.outerHTML:""', true)) || '';
  } catch (_) { return ''; }
}

/** 关闭抓取窗口（批量结束或用户自己关都可以）。 */
function close() {
  if (!alive()) return { closed: false };
  try { win.close(); } catch (_) { /* 已关 */ }
  win = null;
  return { closed: true };
}

module.exports = { status, open, fetchHtml, close, peek, chromeUA };
