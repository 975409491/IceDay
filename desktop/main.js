'use strict';

const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('path');
const { start } = require('../server.js');

let win = null;
let server = null;

app.setName('ChasteStorage');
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
    title: 'ChasteStorage', backgroundColor: '#ffffff', show: false,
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
  await win.loadURL('http://127.0.0.1:' + port);
}

app.whenReady().then(createWindow).catch(e => {
  console.error(e);
  dialog.showErrorBox('ChasteStorage 启动失败', String(e.message || e));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { if (server) try { server.close(); } catch (_) {} });
