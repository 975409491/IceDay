'use strict';

/**
 * 网络代理：让 Electron 的 Chromium 网络栈（net.fetch）走本地 VPN / 系统代理。
 * 关键点：必须让本地服务地址（软件自己的后端 API）绕过代理，否则软件本身都打不开。
 * 设置值 proxy：'' / 'system' / 'auto' = 自动读系统代理；'off' = 直连；其它 = 手动地址。
 */

// <local> 覆盖 localhost 与本机所有主机名；其余显式列出回环地址，双保险。
const BYPASS_RULES = '<local>;localhost;127.0.0.1;[::1]';

function normalize(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s; // Electron 要求带协议
  return s.replace(/\/+$/, '');
}

/** 读取操作系统当前设置的 HTTP 代理（Windows 注册表 / macOS scutil / Linux & 环境变量）。 */
function detectSystemProxy() {
  try {
    if (process.platform === 'win32') {
      const cp = require('child_process');
      const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
      const out = cp.execSync(
        `reg query "${key}" /v ProxyEnable && reg query "${key}" /v ProxyServer`,
        { encoding: 'utf8', windowsHide: true, timeout: 5000 }
      );
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(out);
      const m = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(out);
      return (enabled && m) ? normalize(m[1].trim()) : '';
    }
    if (process.platform === 'darwin') {
      const out = require('child_process').execSync('scutil --proxy', { encoding: 'utf8', timeout: 5000 });
      const https = /HTTPSEnable\s*:\s*1[\s\S]*?HTTPSProxy\s*:\s*([^\s]+)[\s\S]*?HTTPSPort\s*:\s*(\d+)/.exec(out);
      const http = /HTTPEnable\s*:\s*1[\s\S]*?HTTPProxy\s*:\s*([^\s]+)[\s\S]*?HTTPPort\s*:\s*(\d+)/.exec(out);
      const m = https || http;
      return m ? normalize(m[1] + ':' + m[2]) : '';
    }
    const env = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
    return env ? normalize(env) : '';
  } catch (_) { return ''; }
}

/**
 * 兜底：直接探测常见本地 HTTP 代理端口能否转发（不依赖 reg.exe）。
 * 白鲸 / Clash / V2Ray 默认常用这些端口；并发探测，命中即返回。
 */
const COMMON_PORTS = [10810, 7890, 7891, 10809, 1080, 1087, 8888, 8080, 33210, 2080, 2081, 2082];
function probeOnePort(port) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    try {
      const http = require('http');
      const req = http.request({
        host: '127.0.0.1', port, method: 'CONNECT', path: 'www.baidu.com:443',
        timeout: 1500, agent: false
      });
      req.on('connect', (res) => {
        // 命中后不要等到 1.5 秒超时，立即关闭连接，避免残留定时器拖住进程。
        if (res.statusCode === 200) { req.destroy(); finish('http://127.0.0.1:' + port); }
        else { req.destroy(); finish(''); }
      });
      req.on('error', () => finish(''));
      req.on('timeout', () => { req.destroy(); finish(''); });
      req.end();
    } catch (_) { finish(''); }
  });
}
async function detectProxyByPorts() {
  const results = await Promise.all(COMMON_PORTS.map(probeOnePort));
  return results.find(Boolean) || '';
}

/** 自动发现代理：先读系统设置，读不到再扫常见端口。 */
async function detectProxyAuto() {
  return detectSystemProxy() || await detectProxyByPorts();
}

function getFetch() {
  try {
    if (process.versions.electron) {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
    }
  } catch (_) { /* 非 Electron */ }
  return typeof global.fetch === 'function' ? global.fetch : null;
}

function electronSession() {
  try {
    if (process.versions.electron) {
      const { session } = require('electron');
      return session && session.defaultSession ? session.defaultSession : null;
    }
  } catch (_) { /* 非 Electron */ }
  return null;
}

/**
 * 应用代理到默认 session。返回实际生效的代理地址（'' 表示直连）。
 * 非 Electron 环境无法设置 session 代理，返回 ''（浏览器模式本来也用不到）。
 */
async function applyProxy(value) {
  const ses = electronSession();
  if (!ses || typeof ses.setProxy !== 'function') return '';
  const v = String(value ?? '').trim().toLowerCase();
  let rules = '';
  if (v === 'off' || v === 'direct') {
    rules = '';
  } else if (!v || v === 'system' || v === 'auto') {
    rules = await detectProxyAuto();
  } else {
    rules = normalize(value);
  }
  if (!rules) {
    await ses.setProxy({ proxyRules: '' }); // 空 = 直连
    return '';
  }
  const proxyRules = `http=${rules};https=${rules}`;
  await ses.setProxy({ proxyRules, proxyBypassRules: BYPASS_RULES });
  return rules;
}

/** 用当前网络栈探测一个 URL 是否可达（用于设置页「测试代理」）。 */
async function probe(url, ms = 12000) {
  const fn = getFetch();
  if (!fn) return { ok: false, error: '当前环境不支持网络请求' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const started = Date.now();
  try {
    const res = await fn(String(url || 'https://www.baidu.com'), { signal: ctrl.signal, redirect: 'follow' });
    const text = await res.text();
    return { ok: res.ok, status: res.status, bytes: text.length, elapsed: Date.now() - started };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? '请求超时' : (e.message || '连接失败'), elapsed: Date.now() - started };
  } finally { clearTimeout(timer); }
}

module.exports = { applyProxy, detectSystemProxy, detectProxyAuto, detectProxyByPorts, normalize, probe, BYPASS_RULES };
