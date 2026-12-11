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
    // loadURL 只在「加载完成」时 resolve；站点被墙/一直不返回时会永不 resolve，
    // 整个抓取（含批量）就卡死在这一行。给个上界，后面靠轮询判断页面状态。
    await Promise.race([
      w.loadURL(url).catch(() => {}),
      sleep(Math.min(waitMs, 20000))
    ]);

    const startedAt = Date.now();
    const deadline = startedAt + waitMs;
    let revealed = false;
    while (Date.now() < deadline) {
      await sleep(700);
      // 页面正在跳转/过验证时 executeJavaScript 可能一直不返回，必须带上界，否则循环停不下来。
      const raw = await jsEval(w,
        'JSON.stringify({r:document.readyState,t:document.title||"",u:location.href,h:(document.documentElement?document.documentElement.outerHTML:"")})', 6000);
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

/**
 * 在页面里执行一段 JS 并取回结果，带硬超时。
 * 站点被墙、卡在验证页、导航一直不结束时，Electron 的 executeJavaScript 会永远不 resolve，
 * 调用方（测试登录 / 抓取）就会一直挂在「正在检查…」。任何读页面都必须走上界。
 */
function jsEval(w, code, ms = 4000) {
  if (!w || w.isDestroyed()) return Promise.resolve(null);
  let timer = null;
  const guard = new Promise(resolve => {
    timer = setTimeout(() => resolve(null), ms);
    if (timer.unref) timer.unref();
  });
  const run = Promise.resolve()
    .then(() => w.webContents.executeJavaScript(code, true))
    .catch(() => null);
  return Promise.race([run, guard]).then(v => { clearTimeout(timer); return v == null ? null : v; });
}

/** 读取抓取窗口当前页面 HTML（设置页/诊断用，不改变窗口状态）。 */
async function peek() {
  if (!alive()) return '';
  return (await jsEval(win, 'document.documentElement?document.documentElement.outerHTML:""', 5000)) || '';
}

/** 站点「已登录」的痕迹：登出链接/锚文本（限定链接，避免正文里出现「登出」两个字就误判）。 */
const SIGN_OUT_RE = /(?:href|action)\s*=\s*["'][^"']*(?:sign[_-]?out|log[_-]?out|signout|logout)[^"']*["']|<a\b[^>]*>\s*(?:登出|退出登录|退出登錄|注销账号)\s*<\/a>/i;
/** 站点「未登录」的痕迹：登录/注册入口。 */
const SIGN_IN_RE = /(?:href|action)\s*=\s*["'][^"']*(?:sign[_-]?in|\/login|register|signup)[^"']*["']|<a\b[^>]*>\s*(?:登入|登录|登錄|註冊|注册)\s*<\/a>/i;

/**
 * 禁漫（IPB 论坛）**只有登录后才有**的 Cookie：会员编号 + 密码哈希。
 * 匿名访问时它们要么不存在，要么值为 "0"。
 *
 * 特别注意：igneous、avs 是站点的**反爬签名** Cookie，匿名访问也会下发。
 * 之前把这两个算进登录凭据，结果「窗口根本没登录」也会报「登录态可用：已通过 Cookie 确认」。
 * 现在只认 ipb_member_id（非 0），并且要求 ipb_pass_hash 不是 0（登出后它可能残留成 0）。
 */
function judgeLoginCookie(cookies) {
  const list = (Array.isArray(cookies) ? cookies : []).filter(c => c && typeof c === 'object');
  const get = name => list.find(c => String(c.name || '').toLowerCase() === name);
  const valid = v => { const s = String(v == null ? '' : v).trim(); return !!s && s !== '0'; };
  const mid = get('ipb_member_id');
  const hash = get('ipb_pass_hash');
  const ok = !!(mid && valid(mid.value) && (!hash || valid(hash.value)));
  return { ok, memberId: ok ? String(mid.value).trim() : '', names: list.map(c => String(c.name || '')) };
}

/**
 * 判断抓取窗口所在会话在某个站点是否已登录。
 * 这条路不依赖 Python/jmcomic：用户在抓取窗口里登录过，Cookie 就留在本机 session 里，
 * 抓取时窗口请求会自动带上，所以「登录态」在这里同样成立。
 * 返回 { available, loggedIn, via, url, error, note }；只读，不改窗口状态（没开就用隐藏窗口读一次）。
 */
async function loginState(baseUrl) {
  const el = parts();
  if (!el) {
    return { available: false, loggedIn: false, via: '', url: '', error: '当前不是桌面客户端，读不到浏览器登录态' };
  }
  const target = String(baseUrl || '').trim();
  if (!target) return { available: true, loggedIn: false, via: '', url: '', error: '没有可用的站点地址' };
  // 正在为抓取加载页面：这时候再导航会打断那一次抓取，直接让调用方稍后再试。
  if (busy) {
    return { available: true, loggedIn: false, via: '', url: currentUrl(), error: '抓取窗口正在抓取，稍后再测登录态' };
  }

  const created = !alive();
  const w = ensureWindow({ show: false });
  const wasVisible = (() => { try { return w.isVisible(); } catch (_) { return false; } })();
  let cookies = [];
  try { cookies = await w.webContents.session.cookies.get({ url: target }); } catch (_) {}
  const ck = judgeLoginCookie(cookies);
  const hasLoginCookie = ck.ok;

  let html = '';
  try {
    // 窗口当前就在这个站上（用户刚登录完）：直接读当前页，不重载、不打断他。
    let sameHost = false;
    try { const cur = currentUrl(); sameHost = !!cur && new URL(cur).host === new URL(target).host; } catch (_) {}
    if (!sameHost) {
      w.loadURL(target).catch(() => {});
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        await sleep(400);
        if ((await jsEval(w, 'document.readyState', 2500)) === 'complete') break;
      }
    }
    html = (await jsEval(w, 'document.documentElement?document.documentElement.outerHTML:""', 4000)) || '';
  } catch (_) { /* 页面没加载出来就退回 Cookie 判断 */ }
  finally {
    // 只是为了判定而新建的隐藏窗口：读完关掉，别留在后台。
    if (created && !wasVisible) { try { w.close(); } catch (_) {} }
  }

  const signOut = SIGN_OUT_RE.test(html);
  const signIn = SIGN_IN_RE.test(html);
  const challenged = !!html && CHALLENGE_RE.test(html.slice(0, 8000));
  let loggedIn = signOut;
  let via = signOut ? 'page' : '';
  // 页面能读到、并且明确是「登录/注册」入口：以页面为准，不看 Cookie（登出后 Cookie 可能残留）。
  if (!loggedIn && html && hasLoginCookie && !signIn) { loggedIn = true; via = 'cookie'; }
  // 页面没读到（站点被墙/一直跳转）：只有 IPB 登录凭据才敢断定，反爬签名 Cookie 不算。
  if (!loggedIn && !html && hasLoginCookie) { loggedIn = true; via = 'cookie'; }
  // 只有 igneous / avs 这类反爬签名：说明不了登录态，明确告诉用户去窗口里登录。
  const antiBotOnly = !ck.ok && ck.names.some(n => /^(igneous|avs)$/i.test(n));

  return {
    available: true, loggedIn, via, url: currentUrl(),
    cookieCount: cookies.length,
    note: loggedIn
      ? (via === 'page'
        ? '抓取窗口页面里有登出入口'
        : '本机 session 里有禁漫登录 Cookie（ipb_member_id），窗口请求会带上它')
      : '',
    error: loggedIn ? '' : (challenged
      ? '抓取窗口停在站点验证页：先在窗口里过一下验证，再登录禁漫'
      : (signIn
        ? '页面里仍是「登录/注册」入口，说明这个窗口还没登录禁漫'
        : (html
          ? '页面里没看到登录状态，请确认抓取窗口里已登录禁漫'
          : '抓取窗口没能加载站点页面')))
      + (antiBotOnly ? '（本机只有 igneous/avs 这类反爬签名 Cookie，它们不等于已登录）' : ''),
  };
}

/** 关闭抓取窗口（批量结束或用户自己关都可以）。 */
function close() {
  if (!alive()) return { closed: false };
  try { win.close(); } catch (_) { /* 已关 */ }
  win = null;
  return { closed: true };
}

module.exports = { status, open, fetchHtml, close, peek, loginState, chromeUA };
