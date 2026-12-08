'use strict';

const fs = require('fs');
const path = require('path');
const { isImage, naturalCompare, idFrom, uniq, normalizePath, isAppDir, isUnder } = require('./util');

const APP_ROOT = path.join(__dirname, '..');
const DUP_DIR = path.join(APP_ROOT, 'duplicates');
const DEL_DIR = path.join(APP_ROOT, 'delete');
const FAILED_DIR = path.join(APP_ROOT, 'failed');

/**
 * 软件安装目录内放的是程序文件、缓存、缩略图，不是漫画。把它们当作品收录，
 * 全选删除时会直接移走 src/、data/、public/ 导致软件损坏，必须跳过。
 * 例外：duplicates/（检视库）、delete/（回收站）、failed/（抓取失败库）里确实是漫画，照常扫描。
 * 书库根若选了软件目录本身或其父级，这种情况也能正确跳过程序目录。
 */
function isReservedAppPath(full) {
  if (!isAppDir(full)) return false;
  return !isUnder(full, DUP_DIR) && !isUnder(full, DEL_DIR) && !isUnder(full, FAILED_DIR);
}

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

/**
 * 命名约定：下划线用来分隔「作品名里的数字」与「禁漫号」，下划线前才是真正的作品名。
 * 例：ハメられたがり 5_1496080 → 标题「ハメられたがり 5」，禁漫号 1496080。
 * 下划线后紧跟的编号即禁漫号，后面即使还有 [DL版] 之类的后缀也不属于作品名。
 */
const UNDERSCORE_CODE = /_([A-Za-z]{1,4}[-_]?\d{4,9}|\d{5,9})(?![0-9A-Za-z])/i;

function splitTitleCode(name) {
  const m = UNDERSCORE_CODE.exec(name);
  if (!m) return null;
  return { index: m.index, code: m[1].toUpperCase().replace(/_/g, '-'), end: m.index + m[0].length };
}

/** Extract a trailing "禁漫号" like JM286368 / 286368 / ABC-123456. */
function extractCode(name) {
  const split = splitTitleCode(name);
  if (split) return split.code;
  const cleaned = name.replace(/[\[\]【】()（）]/g, ' ').trim();
  let m = cleaned.match(/([A-Za-z]{1,4}[-_]?\d{4,9})\s*$/);
  if (m) return m[1].toUpperCase().replace('_', '-');
  m = cleaned.match(/(\d{5,9})\s*$/);
  return m ? m[1] : '';
}

/** keepNumbers=true 时保留作品名自带的数字（下划线已明确标出禁漫号的位置）。 */
function cleanTitle(s, keepNumbers) {
  let out = s.replace(/[\[\]【】()（）]/g, ' ');
  if (!keepNumbers) out = out.replace(/JM[-_]?\d{4,9}/gi, '').replace(/\b\d{5,9}\b/g, '');
  return out.replace(/^[_\-—\s·,.、|]+|[_\-—\s·,.、|]+$/g, '').trim();
}

/** 括号块之外的文本里，明显不属于作品名的噪音（站点名 / 版本 / 翻译说明等）。 */
const NAME_NOISE_RE = /^(?:禁漫天堂|禁漫|jmcomic\d*|18comic(?:\.[a-z]+)*|nhentai|原创|オリジナル|dl版|漢化|汉化|中国翻訳|中文翻訳|无修正|無修正|完結|完结|連載|连载)$/i;

/**
 * 从文件夹名里取「真正的作品名」。
 *
 * 命名约定：一系列括号标签（汉化组、同人展届数、作者、版本、翻译说明…）之后是
 * 作品名，最后跟禁漫号。例：
 *   （ESTEST个人汉化）(C104) [超斬開 (TER)] オナホ売りの少女2 ～わるい子とパパのエロい漫画～ (オリジナル) [DL版] [中国翻訳]618802
 *   → 作品名「オナホ売りの少女2 ～わるい子とパパのエロい漫画～」，禁漫号 618802。
 *
 * 规则：所有【】/[]/()/（）包裹的内容都是标签，一律不算作品名；把括号之间的
 * 文本段收集起来，去掉禁漫号与噪音后，取最长的一段作为作品名。这样既能处理
 * 多个前置标签，也不会再把「超斬開 TER」或「中国翻訳」拼进标题。
 */
function pickTitleFromName(raw, code) {
  const blocks = bracketBlocks(raw);
  const parts = [];
  let pos = 0;
  for (const b of blocks) {
    if (b.start > pos) parts.push(raw.slice(pos, b.start));
    pos = b.end;
  }
  if (pos < raw.length) parts.push(raw.slice(pos));
  const codeRe = code ? new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
  const candidates = parts.map(s => {
    let t = cleanTitle(s, false);
    if (codeRe) t = t.replace(codeRe, ' ');
    t = t.replace(/[_\-—·,.、|]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t;
  }).filter(t => t && t.length >= 2 && !/^\d+$/.test(t) && !NAME_NOISE_RE.test(t));
  if (!candidates.length) return '';
  // 作品名通常是最长的非括号段；长度接近时取靠前的（前置标签已被括号排除）
  candidates.sort((a, b) => b.length - a.length);
  return candidates[0];
}

function parseFolderName(folderName) {
  const raw = String(folderName || '');
  const split = splitTitleCode(raw);
  const code = split ? split.code : extractCode(raw);
  const title = pickTitleFromName(raw, code) || cleanTitle(raw) || raw;
  const bracketTags = uniq(bracketBlocks(raw).map(b => cleanTitle(b.text)).filter(t => t && t.length <= 20));
  return { title, code, bracketTags, folderName: raw };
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
  // 整个软件安装目录（或它的程序子目录）不能作为书库：下面的 collectPages 会把
  // src/、data/thumbs/、public/ 里的图标与缓存图当漫画页，删除时会移走程序文件。
  if (isReservedAppPath(abs)) {
    return { entries, errors: ['这是软件程序目录，不能添加为漫画书库'] };
  }
  let dirs;
  try {
    dirs = fs.readdirSync(abs, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name).sort(naturalCompare);
  } catch (e) { return { entries, errors: [e.message] }; }

  for (const name of dirs) {
    const full = path.join(abs, name);
    // 程序目录（软件安装目录内）一律跳过：里面的图片是图标/缩略图/缓存，不是漫画
    if (isReservedAppPath(full)) continue;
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

module.exports = { parseFolderName, pickTitleFromName, collectPages, scanRoot, browseFolders };
