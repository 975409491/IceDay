'use strict';

const fs = require('fs');
const path = require('path');
const { isImage, naturalCompare, idFrom, uniq, normalizePath } = require('./util');

/** Extract bracket blocks such as 【xx】, [xx], (xx). */
function bracketBlocks(name) {
  const re = /【([^】]*)】|\[([^\]]*)\]|\(([^)]*)\)|\（([^）]*)\）/g;
  const out = [];
  let m;
  while ((m = re.exec(name)) !== null) {
    out.push({ text: m[1] ?? m[2] ?? m[3] ?? m[4] ?? '', start: m.index, end: re.lastIndex });
  }
  return out;
}

/** Extract a trailing "禁漫号" like JM286368 / 286368 / ABC-123456. */
function extractCode(name) {
  const cleaned = name.replace(/[\[\]【】()（）]/g, ' ').trim();
  let m = cleaned.match(/([A-Za-z]{1,4}[-_]?\d{4,9})\s*$/);
  if (m) return m[1].toUpperCase().replace('_', '-');
  m = cleaned.match(/(\d{5,9})\s*$/);
  return m ? m[1] : '';
}

function cleanTitle(s) {
  return s
    .replace(/JM[-_]?\d{4,9}/gi, '')
    .replace(/\b\d{5,9}\b/g, '')
    .replace(/[\[\]【】()（）]/g, ' ')
    .replace(/^[_\-—\s·,.、|]+|[_\-—\s·,.、|]+$/g, '')
    .trim();
}

/**
 * Folder name convention: 【xx】名字【xxx】禁漫号
 * The middle segment (between the 1st and 2nd bracket block) is the display title.
 */
function parseFolderName(folderName) {
  const blocks = bracketBlocks(folderName);
  const code = extractCode(folderName);
  let title = '';

  if (blocks.length >= 2) {
    title = folderName.slice(blocks[0].end, blocks[1].start);
    if (!cleanTitle(title)) title = folderName.slice(blocks[blocks.length - 1].end);
  } else if (blocks.length === 1) {
    title = folderName.slice(blocks[0].end);
  } else {
    title = folderName;
  }
  title = cleanTitle(title) || cleanTitle(folderName) || folderName;

  const bracketTags = uniq(blocks.map(b => cleanTitle(b.text)).filter(t => t && t.length <= 20));
  return { title, code, bracketTags, folderName };
}

/** Collect images of a comic folder, flattening chapter sub-folders when needed. */
function collectPages(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (_) { return { pages: [], chapters: [] }; }
  const files = entries.filter(e => e.isFile() && isImage(e.name) && !e.name.startsWith('.'))
    .map(e => e.name).sort(naturalCompare);
  if (files.length) {
    return {
      pages: files.map(f => path.join(dir, f)),
      chapters: [{ name: '正篇', start: 0, count: files.length }]
    };
  }
  const pages = [], chapters = [];
  const subs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => e.name).sort(naturalCompare);
  for (const sub of subs) {
    const p = path.join(dir, sub);
    let subEntries;
    try { subEntries = fs.readdirSync(p, { withFileTypes: true }); } catch (_) { continue; }
    const imgs = subEntries.filter(e => e.isFile() && isImage(e.name) && !e.name.startsWith('.'))
      .map(e => e.name).sort(naturalCompare);
    if (!imgs.length) continue;
    chapters.push({ name: sub, start: pages.length, count: imgs.length });
    for (const f of imgs) pages.push(path.join(p, f));
  }
  return { pages, chapters };
}

/** One level of sub folders under root; folders containing images count as a comic. */
function scanRoot(root) {
  const abs = normalizePath(root);
  const errors = [];
  const entries = [];
  if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    return { entries, errors: ['文件夹不存在或不是有效目录：' + root] };
  }
  let dirs;
  try {
    dirs = fs.readdirSync(abs, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name).sort(naturalCompare);
  } catch (e) { return { entries, errors: [e.message] }; }

  for (const name of dirs) {
    const full = path.join(abs, name);
    const { pages, chapters } = collectPages(full);
    if (!pages.length) continue;
    const meta = parseFolderName(name);
    entries.push({
      id: idFrom(full.toLowerCase()),
      path: full,
      folderName: name,
      title: meta.title,
      code: meta.code,
      bracketTags: meta.bracketTags,
      cover: pages[0],
      pageCount: pages.length,
      pages,
      chapters
    });
  }
  // Root itself may be a single comic folder.
  if (!entries.length) {
    const { pages, chapters } = collectPages(abs);
    if (pages.length) {
      const meta = parseFolderName(path.basename(abs));
      entries.push({
        id: idFrom(abs.toLowerCase()), path: abs, folderName: path.basename(abs),
        title: meta.title, code: meta.code, bracketTags: meta.bracketTags,
        cover: pages[0], pageCount: pages.length, pages, chapters
      });
    }
  }
  return { entries, errors };
}

/** Directory picker data: parent, current and child directories. */
function browseFolders(input) {
  let base = normalizePath(input || '');
  if (!base) {
    if (process.platform === 'win32') {
      const drives = [];
      for (let i = 67; i <= 90; i++) {
        const d = String.fromCharCode(i) + ':\\';
        try { if (fs.existsSync(d)) drives.push(d); } catch (_) {}
      }
      return { current: '', parent: '', dirs: drives.map(d => ({ name: d, path: d })), root: true };
    }
    base = process.env.HOME || '/';
  }
  if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
    return { current: '', parent: '', dirs: [], root: true, error: '目录不存在' };
  }
  const dirs = [];
  try {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const p = path.join(base, e.name);
      try { fs.readdirSync(p); } catch (_) { continue; }
      dirs.push({ name: e.name, path: p });
    }
  } catch (e) { return { current: base, parent: path.dirname(base), dirs: [], error: e.message }; }
  dirs.sort((a, b) => naturalCompare(a.name, b.name));
  const parent = path.dirname(base);
  return { current: base, parent: parent === base ? '' : parent, dirs, root: false };
}

module.exports = { parseFolderName, collectPages, scanRoot, browseFolders };
