'use strict';

const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('path');
const { start } = require('../server.js');

let win = null;
let server = null;

app.setName('IceDay');
Menu.setApplicationMenu(null); // 原生客户端不需要浏览器式菜单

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

    let message, detail = '';
    if (!reasons.length) {
      message = '确定要退出 IceDay 吗？';
    } else if (reasons.length === 1) {
      message = reasons[0].text + '，是否退出？';
      detail = reasons[0].detail || '';
    } else {
      message = `有 ${reasons.length} 项操作尚未完成，是否退出？`;
      detail = reasons.map(r => '· ' + r.text).join('\n');
    }
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['取消', '退出软件'], defaultId: 0, cancelId: 0,
      title: '退出 IceDay', message, detail
    }).catch(() => ({ response: 0 }));
    closingGuard = false;
    if (response === 1) {
      // 抓取中退出：先让后端停止后续抓取，已抓到的每部都已落盘。
      if (reasons.some(r => r && r.key === 'fetch')) {
        fetch('http://127.0.0.1:' + port + '/api/metadata/batch-cancel', { method: 'POST' }).catch(() => {});
      }
      forceClose = true;
      win.close();
    }
  });
  await win.loadURL('http://127.0.0.1:' + port);
}

app.whenReady().then(createWindow).catch(e => {
  console.error(e);
  dialog.showErrorBox('IceDay 启动失败', String(e.message || e));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { if (server) try { server.close(); } catch (_) {} });
