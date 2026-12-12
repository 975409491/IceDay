'use strict';

const { uniq, nowISO } = require('./util');

/**
 * Metadata adapters are intentionally pluggable.
 *  - local  : derive from the folder name only (default, always safe/offline)
 *  - html   : parse a supplied HTML page and extract plain-text fields
 *  - online : opt-in experimental fetch, disabled unless explicitly enabled
 * Only neutral textual fields (title / tags / authors / description) are read.
 */

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ').trim();
}

function stripTags(s) { return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')); }

function metaContent(html, key) {
  const re = new RegExp('<meta[^>]+(?:name|property)=["\']' + key + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
  let m = html.match(re);
  if (!m) {
    const re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:name|property)=["\']' + key + '["\']', 'i');
    m = html.match(re2);
  }
  return m ? decodeEntities(m[1]) : '';
}

function linkTexts(html) {
  const out = [];
  const re = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const text = stripTags(m[1]);
    if (text && text.length <= 40) out.push(text);
  }
  return out;
}

/** Parse a page HTML into neutral textual metadata. Never reads or stores images. */
function parseMetadataHtml(html, code) {
  const result = { title: '', tags: [], authors: [], characters: [], description: '', uploader: '' };
  if (!html || typeof html !== 'string') return result;
  result.title = metaContent(html, 'og:title') || decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  result.description = metaContent(html, 'description') || metaContent(html, 'og:description');

  const kw = metaContent(html, 'keywords');
  if (kw) result.tags = uniq(kw.split(/[,，、\s]+/).map(s => s.trim())).filter(s => s.length <= 20);

  // Tag / author links are commonly marked with a "tag" class or a data attribute.
  const tagCandidates = [];
  const attrRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = attrRe.exec(html)) !== null) {
    const attrs = m[1], text = stripTags(m[2]);
    if (!text || text.length > 30) continue;
    if (/\b(?:class|href)=["'][^"']*(?:tag|category|genre)[^"']*["']/i.test(attrs)) tagCandidates.push(text);
    if (/\b(?:class|href)=["'][^"']*(?:author|artist)[^"']*["']/i.test(attrs)) result.authors.push(text);
  }
  result.tags = uniq([...result.tags, ...tagCandidates]).slice(0, 40);

  // Chinese-labelled text blocks used by many comic sites.
  const labelled = (label) => {
    const re = new RegExp(label + '\\s*[:：]?\\s*</?[^>]*>?\\s*([^<]{1,80})', 'g');
    const found = [];
    let x;
    while ((x = re.exec(html)) !== null) found.push(decodeEntities(x[1]));
    return found;
  };
  result.authors = uniq([...result.authors, ...labelled('作者'), ...labelled('作者名')]).slice(0, 10);
  result.characters = uniq(labelled('登場人物')).slice(0, 10);
  result.uploader = labelled('上傳者')[0] || labelled('上传者')[0] || '';
  if (code) result.code = code;
  return result;
}

/** Build the base comic object for an entry scanned from disk. */
function comicFromEntry(entry) {
  return {
    id: entry.id,
    path: entry.path,
    folderName: entry.folderName,
    title: entry.title,
    code: entry.code || '',
    authors: [],
    tags: uniq(entry.bracketTags || []),
    characters: [],
    description: '',
    uploader: '',
    pageCount: entry.pageCount,
    cover: entry.cover,
    chapters: entry.chapters || [],
    folderPath: entry.path,
    addedAt: nowISO(),
    rating: 0,
    reviews: [],
    favorite: false,
    liked: false,
    views: 0,
    lastRead: null,
    progress: 0,
    metaSource: 'local'
  };
}

/** Merge parsed fields into a comic, never wiping user edits. */
function applyMetadata(comic, meta, source) {
  if (!meta) return comic;
  for (const key of ['title', 'description', 'uploader']) {
    if (meta[key] && !comic[key]) comic[key] = meta[key];
  }
  for (const key of ['tags', 'authors', 'characters']) {
    if (Array.isArray(meta[key])) comic[key] = uniq([...(comic[key] || []), ...meta[key]]);
  }
  comic.metaSource = source || comic.metaSource;
  comic.metaUpdatedAt = nowISO();
  return comic;
}

/** Opt-in experimental remote lookup. Disabled by default, short timeout, text only. */
async function fetchOnline(code, settings = {}) {
  if (!settings.onlineMetadata || !code) return null;
  const base = settings.metadataBaseUrl || 'https://18comic.vip';
  const template = settings.metadataSearchPath || '/search/photos?search_query={code}';
  const url = base.replace(/\/$/, '') + template.replace('{code}', encodeURIComponent(code));
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (ChasteStorage/0.16)' } });
    clearTimeout(timer);
    if (!res.ok) return null;
    const html = await res.text();
    const detail = html.match(/href=["']([^"']*(?:album|photo|comic)[^"']*\d+[^"']*)["']/i);
    let target = html;
    if (detail) {
      const durl = new URL(detail[1].replace(/&amp;/g, '&'), base).href;
      const r2 = await fetch(durl, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (ChasteStorage/0.16)' } });
      if (r2.ok) target = await r2.text();
    }
    return parseMetadataHtml(target, code);
  } catch (_) {
    return null;
  }
}

async function enrich(comic, options = {}) {
  if (options.html) {
    applyMetadata(comic, parseMetadataHtml(options.html, comic.code), 'html');
    return comic;
  }
  const remote = await fetchOnline(comic.code, options.settings || {});
  if (remote) applyMetadata(comic, remote, 'online');
  return comic;
}

module.exports = { parseMetadataHtml, comicFromEntry, applyMetadata, enrich, fetchOnline, decodeEntities };
