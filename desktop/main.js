'use strict';

const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('path');
const { start } = require('../server.js');
const store = require('../src/store');
const { applyProxy } = require('../src/proxy');

let win = null;
let server = null;

app.setName('IceDay');
Menu.setApplicationMenu(null); // 原生客户端不需要浏览器式菜单
// 去掉自动化指纹：抓取窗口要过站点的人机验证，不能带 Electron/自动化标识。
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});
if (!gotLock) return;

async function createWindow() {
  // 端口 0 = 由系统分配空闲端口，避免与已运行的服务/浏览器模式冲突
  const { port, server: srv } = await start(0);
  server = srv;
  win = new BrowserWindow({
    width: 1180, height: 800, minWidth: 760, minHeight: 520,
    title: 'IceDay', backgroundColor: '#ffffff', show: false,
    icon: path.join(__dirname, '..', 'public', 'icon.png'),
    webPreferences: { nodeIntegration: false, contextIsolation: true, spellcheck: false }
  });
  // 启动即最大化（保留标题栏）；点标题栏的向下还原才会回到 1180x800 的普通窗口
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r'))) {
      e.preventDefault(); win.webContents.reload();
    }
  });
  // 关闭前先问页面：有没有正在抓取 / 未发表书评 / 阅读中 / 批量操作等，按情况给不同提示。
  let forceClose = false, closingGuard = false;
  win.on('close', async e => {
    if (forceClose) return;
    e.preventDefault();
    if (closingGuard) return; // 正在弹确认框，忽略重复的关闭请求
    closingGuard = true;
    let reasons = [];
    try {
      reasons = await Promise.race([
        win.webContents.executeJavaScript('window.__iceDayExitState ? window.__iceDayExitState() : []', true),
        new Promise(r => setTimeout(() => r([]), 1500))
      ]);
    } catch (_) { reasons = []; }
    if (!Array.isArray(reasons)) reasons = [];

    // 正常情况用软件内的确认卡；只有页面已崩溃/重载无法执行脚本时才退回系统弹窗。
    let confirmed = false;
    try {
      confirmed = await win.webContents.executeJavaScript(
        'window.__iceDayAskExit ? window.__iceDayAskExit(' + JSON.stringify(reasons) + ') : Promise.resolve(true)', true);
    } catch (_) {
      const message = !reasons.length ? '确定要退出 IceDay 吗？'
        : reasons.length === 1 ? reasons[0].text + '，是否退出？'
          : `有 ${reasons.length} 项操作尚未完成，是否退出？`;
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['取消', '退出软件'], defaultId: 0, cancelId: 0,
        title: '退出 IceDay', message, detail: reasons.length > 1 ? reasons.map(r => '· ' + r.text).join('\n') : (reasons[0]?.detail || '')
      }).catch(() => ({ response: 0 }));
      confirmed = response === 1;
    }
    closingGuard = false;
    if (confirmed) {
      // 抓取中退出：先让后端停止后续抓取，已抓到的每部都已落盘。
      if (reasons.some(r => r && r.key === 'fetch')) {
        fetch('http://127.0.0.1:' + port + '/api/metadata/batch-cancel', { method: 'POST' }).catch(() => {});
      }
      forceClose = true;
      win.close();
    }
  });
  // 先加载本地页面：此时默认 session 完全没有代理，127.0.0.1 必定可达。
  await win.loadURL('http://127.0.0.1:' + port);
  // 页面就绪后再套代理，代理只用于联网抓取。若代理地址不通也不会再让软件打不开
  // （本地页面已加载完成）；抓取时连接失败由抓取逻辑自己报错处理。
  try {
    const applied = await applyProxy(store.settings.proxy);
    if (applied) console.log('IceDay 网络代理已启用：' + applied);
  } catch (e) { console.error('应用网络代理失败：' + e.message); }
}

app.whenReady().then(createWindow).catch(e => {
  console.error(e);
  dialog.showErrorBox('IceDay 启动失败', String(e.message || e));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { if (server) try { server.close(); } catch (_) {} });
