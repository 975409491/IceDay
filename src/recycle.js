'use strict';

/** 应用内回收站：把漫画文件夹移动到项目根目录下的 delete/，
 *  作品记录（评分、书评、标签等）保留，仅标记为「关联漫画已失联」。 */

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { nowISO } = require('./util');

const DELETE_DIR = path.join(__dirname, '..', 'delete');

function underRoot(src, root) {
  return src.toLowerCase().startsWith(root.toLowerCase() + path.sep);
}

function uniqueDest(base) {
  let dest = base, i = 2;
  while (fs.existsSync(dest)) {
    dest = base + ' (' + i + ')';
    i++;
  }
  return dest;
}

function copyThenRemove(src, dest) {
  fs.cpSync(src, dest, { recursive: true });
  // 复制成功后再移除源，保证「移动」不会丢数据
  fs.rmSync(src, { recursive: true, force: true });
}

function moveFolder(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if (!['EXDEV', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    copyThenRemove(src, dest);
  }
}

/** 把指定 id 的作品移入回收站。返回 { recycled, failed, deleteDir }。 */
function recycleIds(ids) {
  fs.mkdirSync(DELETE_DIR, { recursive: true });
  const roots = store.folders.map(f => f.path);
  const recycled = [], failed = [];
  const changed = [];
  for (const id of ids) {
    const c = store.comic(String(id));
    if (!c) { failed.push({ id, title: '', error: '记录不存在' }); continue; }
    if (c.lost) continue;
    const src = c.path;
    try {
      if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
        throw new Error('漫画文件夹已不存在');
      }
      if (!roots.some(r => underRoot(src, r))) throw new Error('路径不在已添加的书库内');
      if (underRoot(src, DELETE_DIR)) throw new Error('已在回收站中');
      const dest = uniqueDest(path.join(DELETE_DIR, path.basename(src)));
      moveFolder(src, dest);
      c.recycledPath = dest;
      c.recycledAt = nowISO();
      c.lost = true;
      c.favorite = false;
      changed.push(c);
      recycled.push(c.title);
    } catch (e) {
      failed.push({ id: c.id, title: c.title, error: e.message });
    }
  }
  if (changed.length) store.save();
  return { recycled, failed, deleteDir: DELETE_DIR, moved: changed.length };
}

module.exports = { DELETE_DIR, recycleIds };
