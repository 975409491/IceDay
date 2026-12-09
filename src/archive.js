'use strict';

/**
 * 压缩包工具：扫描书库里的禁漫号压缩包、解压到指定目录、从文件名提取禁漫号。
 * 只做纯文件操作，不读写作品库；解压统一先落到临时目录，由 api 层决定最终落点，
 * 避免压缩包内路径穿越（zip slip）直接写到书库任意位置。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { isImage, naturalCompare } = require('./util');

const ARCHIVE_RE = /\.(zip|rar|7z|cbz|cbr|cb7)$/i;

/** Windows 文件名非法字符 + 尾部空白/点，避免改名后资源管理器打不开。 */
function safeFolderName(s) {
  let out = String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, '').replace(/\s+/g, ' ').trim();
  out = out.replace(/[. ]+$/g, '').slice(0, 120).trim();
  // Windows 保留设备名不能作文件夹名。
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(out)) out = '_' + out;
  return out;
}

function uniqueDest(base) {
  let dest = base, i = 2;
  while (fs.existsSync(dest)) { dest = base + ' (' + i + ')'; i++; }
  return dest;
}

function moveFolder(src, dest) {
  try { fs.renameSync(src, dest); }
  catch (e) {
    if (!['EXDEV', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/** 从压缩包名取禁漫号：支持 1 / 123456 / JM123456 / 作品名_123456。 */
function archiveCode(fileName) {
  const name = String(fileName || '').replace(ARCHIVE_RE, '');
  let m = name.match(/(?:JM)?[-_]?(\d{1,9})(?!\d)/i);
  if (m) return m[1];
  // 纯数字优先（禁漫下载默认就是禁漫号压缩包）。
  m = name.match(/(\d{1,9})/);
  return m ? m[1] : '';
}

/** 扫描 root 下（含一层子目录）的压缩包文件。 */
function listArchives(root) {
  const abs = path.resolve(String(root || ''));
  if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return [];
  const out = [];
  const scanDir = dir => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (e.isFile() && !e.name.startsWith('.') && ARCHIVE_RE.test(e.name)) {
        const full = path.join(dir, e.name);
        let size = 0;
        try { size = fs.statSync(full).size; } catch (_) {}
        out.push({ path: full, name: e.name, dir, code: archiveCode(e.name), size });
      }
    }
  };
  scanDir(abs);
  // 一层子目录里的压缩包也处理（用户常把下载直接丢进书库的子文件夹）。
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    if (e.isDirectory() && !e.name.startsWith('.')) scanDir(path.join(abs, e.name));
  }
  return out.sort((a, b) => naturalCompare(a.name, b.name));
}

/** 探测可用的解压程序（结果缓存，按扩展名挑选）。 */
let toolsCache = null;
function tools() {
  if (toolsCache) return toolsCache;
  const winrar = ['C:\\Program Files\\WinRAR\\WinRAR.exe', 'C:\\Program Files (x86)\\WinRAR\\WinRAR.exe']
    .find(p => fs.existsSync(p)) || '';
  const sevenz = ['C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe']
    .find(p => fs.existsSync(p)) || '';
  toolsCache = {
    winrar,
    sevenz,
    tar: process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : '',
    unzip: process.platform !== 'win32' ? 'unzip' : ''
  };
  return toolsCache;
}

function run(exe, args) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || stdout || err.message || '解压失败').toString().slice(0, 400)));
      resolve();
    });
  });
}

/**
 * 解压到 destDir（调用方保证 destDir 是临时目录或受控目录）。
 * 优先用系统自带工具，避免依赖第三方；rar/7z 用已安装的 WinRAR / 7-Zip。
 */
async function extractArchive(archivePath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const ext = path.extname(archivePath).toLowerCase();
  const t = tools();
  const attempts = [];
  if (ext === '.zip' || ext === '.cbz') {
    if (t.tar) attempts.push([t.tar, ['-xf', archivePath, '-C', destDir]]);
    if (t.unzip) attempts.push([t.unzip, ['-o', archivePath, '-d', destDir]]);
    if (t.winrar) attempts.push([t.winrar, ['x', '-ibck', '-o+', archivePath, destDir + path.sep]]);
  } else if (t.winrar) {
    attempts.push([t.winrar, ['x', '-ibck', '-o+', archivePath, destDir + path.sep]]);
    if (t.sevenz) attempts.push([t.sevenz, ['x', archivePath, '-o' + destDir, '-y']]);
  } else if (t.sevenz) {
    attempts.push([t.sevenz, ['x', archivePath, '-o' + destDir, '-y']]);
  }
  if (!attempts.length) throw new Error('没有可用的解压工具（zip 需要系统 tar/unzip，rar/7z 需要 WinRAR 或 7-Zip）');
  let lastErr;
  for (const [exe, args] of attempts) {
    try { await run(exe, args); return; } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('解压失败');
}

/** 递归判断目录树里是否有图片（多章节结构要整体保留，不能只挑某一话）。 */
function hasImageDeep(dir, depth) {
  if (depth > 4) return false;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return false; }
  if (entries.some(e => e.isFile() && isImage(e.name) && !e.name.startsWith('.'))) return true;
  return entries.some(e => e.isDirectory() && !e.name.startsWith('.') && hasImageDeep(path.join(dir, e.name), depth + 1));
}

/**
 * 找解压后的「作品根目录」：
 * - 根目录直接有图片 → 根目录本身；
 * - 只有一层包裹目录（禁漫下载常见 zip 内套一个文件夹）→ 递归进去；
 * - 多个子目录且含图片（多话结构）→ 根目录本身，保证所有章节一起搬走。
 */
function findComicFolder(root) {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return ''; }
  if (entries.some(e => e.isFile() && isImage(e.name) && !e.name.startsWith('.'))) return root;
  const dirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.'));
  if (dirs.length === 1) {
    const sub = findComicFolder(path.join(root, dirs[0].name));
    if (sub) return sub;
  }
  if (dirs.some(d => hasImageDeep(path.join(root, d.name), 1))) return root;
  return '';
}

module.exports = { ARCHIVE_RE, safeFolderName, uniqueDest, moveFolder, archiveCode, listArchives, extractArchive, findComicFolder, tools };
