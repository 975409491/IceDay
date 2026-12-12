'use strict';

/**
 * 通过 Chrome DevTools Protocol 复用用户正在使用的浏览器抓取页面。
 * 浏览器本身已配好代理、Cookie 并已通过 Cloudflare 验证，软件直连做不到这一点。
 * 零运行时依赖：Node 22 / Electron 45 自带全局 fetch 与 WebSocket。
 */

const PORT = 9222;
const BASE = `http://127.0.0.1:${PORT}`;
const CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|turnstile|Verifying you are human|安全检查|正在验证/i;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function http(path, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(BASE + path, { ...opts, signal: ctrl.signal });
    if (!res.ok) throw new Error(`调试接口返回 HTTP ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('浏览器调试接口无响应');
    throw e;
  } finally { clearTimeout(timer); }
}

/** 探测本机 Chrome / Edge 安装路径，生成给用户的启动命令。 */
function launchCommand() {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const candidates = process.platform === 'win32'
    ? [
        ['Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
        ['Chrome', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'],
        ['Chrome', path.join(os.homedir(), 'AppData\\Local\\Google\\Chrome\\Application\\chrome.exe')],
        ['Edge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'],
        ['Edge', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe']
      ]
    : process.platform === 'darwin'
      ? [
          ['Chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
          ['Edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
        ]
      : [['Chrome', '/usr/bin/google-chrome'], ['Chromium', '/usr/bin/chromium'], ['Edge', '/usr/bin/microsoft-edge']];
  const found = candidates.find(([, p]) => { try { return fs.existsSync(p); } catch (_) { return false; } });
  const exe = found ? found[1] : (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : 'google-chrome');
  const dataDir = path.join(os.homedir(), '.iceday-browser');
  const q = p => '"' + p + '"';
  return process.platform === 'win32'
    ? `${q(exe)} --remote-debugging-port=${PORT} --user-data-dir=${q(dataDir)}`
    : `${q(exe)} --remote-debugging-port=${PORT} --user-data-dir=${q(dataDir)}`;
}

/** 检测浏览器调试端口是否开启。 */
async function status() {
  const command = launchCommand();
  try {
    const v = await http('/json/version');
    return { available: true, port: PORT, browser: v.Browser || '', url: v.webSocketDebuggerUrl || '', command };
  } catch (e) {
    return { available: false, port: PORT, error: e.message || '未开启调试端口', command };
  }
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.onmessage = ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      if (!msg.id || !this.pending.has(msg.id)) return;
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP 调用失败'));
      else p.resolve(msg);
    };
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接浏览器调试接口超时')), 8000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('连接浏览器调试接口失败')); };
    });
    return new CdpSession(ws);
  }

  send(method, params = {}, timeoutMs = 12000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 调用超时：' + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  close() {
    try { this.ws.close(); } catch (_) { /* 已关闭 */ }
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
  }
}

function pageReady(html) {
  if (!html || html.length < 8000) return false;
  if (CHALLENGE_RE.test(html)) return false;
  return true;
}

/**
 * 在用户浏览器里加载 url，确认页面真正加载完毕（过完验证）后取回 HTML。
 * 复用一个常驻标签页：批量抓取时不会每部都开关一个新标签，抓完由 releaseWorker() 统一关闭。
 */
let workerId = '';

async function findWorker() {
  if (!workerId) return null;
  try {
    const list = await http('/json/list');
    return (Array.isArray(list) ? list : []).find(t => t.id === workerId && t.type === 'page') || null;
  } catch (_) { return null; }
}

function pathOf(u) {
  try { return new URL(u).pathname.replace(/\/+$/, '') || '/'; }
  catch (_) { return ''; }
}

async function fetchHtml(url, { waitMs = 30000, intervalMs = 1000, reuse = true } = {}) {
  const s = await status();
  if (!s.available) throw new Error('浏览器调试接口未开启：请在浏览器地址栏确认能用，或按设置页说明以调试模式启动浏览器');

  let target = reuse ? await findWorker() : null;
  const fresh = !target;
  let session = null;
  try {
    if (fresh) {
      target = await http('/json/new?' + encodeURIComponent(url), { method: 'PUT' });
      if (reuse) workerId = target.id;
    }
    if (!target.webSocketDebuggerUrl) throw new Error('浏览器未返回页面调试地址');
    session = await CdpSession.connect(target.webSocketDebuggerUrl);
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    // 复用标签时导航到新地址；新建标签已经打开目标地址。
    if (!fresh) await session.send('Page.navigate', { url });

    const wantPath = pathOf(url);
    const deadline = Date.now() + waitMs;
    let lastTitle = '';
    while (Date.now() < deadline) {
      await sleep(intervalMs);
      let reply;
      try {
        reply = await session.send('Runtime.evaluate', {
          expression: '(()=>{var h=document.documentElement?document.documentElement.outerHTML:"";return JSON.stringify({r:document.readyState,t:document.title||"",u:location.href,h:h});})()',
          returnByValue: true
        }, 8000);
      } catch (_) { continue; } // 页面正在跳转，下一秒再看
      const raw = reply && reply.result && reply.result.result && reply.result.result.value;
      if (!raw) continue;
      let state;
      try { state = JSON.parse(raw); } catch (_) { continue; }
      lastTitle = state.t || lastTitle;
      // 复用标签时，导航完成前读到的还是上一页；路径对上才算拿到了这次的页面。
      if (state.r === 'complete' && pathOf(state.u) === wantPath && pageReady(state.h)) return state.h;
    }
    throw new Error(`页面未就绪：等待 ${Math.round(waitMs / 1000)} 秒后仍停留在验证页或空白页${lastTitle ? '（当前标题：' + lastTitle + '）' : ''}`);
  } finally {
    if (session) session.close();
    // 只关「一次性」标签；常驻的留给下次复用，最后统一 releaseWorker。
    if (target && target.id && (!reuse)) { try { await http('/json/close/' + target.id); } catch (_) { /* 用户可能已手动关掉 */ } }
    scheduleIdleRelease();
  }
}

/** 单部抓取结束后 30 秒没再用到，就自动关掉常驻标签，不给用户留垃圾标签。 */
let idleTimer = null;
function scheduleIdleRelease() {
  if (!workerId) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { releaseWorker(); }, 30000);
  if (idleTimer.unref) idleTimer.unref();
}

/** 抓取结束（完成/中止/取消）时关掉常驻标签页，不给用户留垃圾标签。 */
async function releaseWorker() {
  const id = workerId;
  workerId = '';
  if (!id) return false;
  try { await http('/json/close/' + id); return true; } catch (_) { return false; }
}

module.exports = { status, fetchHtml, releaseWorker, launchCommand, PORT, BASE };
