'use strict';

const { uniq, nowISO } = require('./util');

// Electron 下优先走 Chromium 网络栈，能使用系统代理；普通 Node 模式回退到内置 fetch。
let electronFetch = null;
try {
  if (process.versions.electron) {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') electronFetch = net.fetch.bind(net);
  }
} catch (_) { /* 非 Electron 环境 */ }
const doFetch = electronFetch || global.fetch;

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
function stripTagsKeepLines(s) {
  return decodeEntities(String(s || '').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/p\s*>/gi, '\n').replace(/<[^>]*>/g, ' '))
    .split('\n').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** 提取指定标签内第一处元素的内部 HTML，能正确匹配同名嵌套标签。 */
function elementInner(html, tag, attrPattern) {
  const openRe = new RegExp('<' + tag + '\\b[^>]*' + attrPattern + '[^>]*>', 'i');
  const m = openRe.exec(html);
  if (!m) return '';
  const start = m.index + m[0].length;
  const tagRe = new RegExp('<(/?)' + tag + '\\b[^>]*>', 'gi');
  tagRe.lastIndex = start;
  let depth = 1, x;
  while ((x = tagRe.exec(html)) !== null) {
    if (x[1]) depth--; else depth++;
    if (depth === 0) return html.slice(start, x.index);
  }
  return '';
}

/** 禁漫天堂详情页用 data-type 区分人物 / 作者 / 分类标签。 */
function dataTypeTexts(html, type) {
  const out = [];
  const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
  let m;
  while ((m = spanRe.exec(html)) !== null) {
    const tm = m[1].match(/\bdata-type\s*=\s*["']([^"']+)["']/i);
    if (!tm || tm[1].toLowerCase() !== type) continue;
    const linkRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let a;
    while ((a = linkRe.exec(m[2])) !== null) {
      const text = stripTags(a[1]);
      if (text) out.push(text);
    }
  }
  return uniq(out);
}

/** 只解析禁漫天堂详情页的中性文本元数据，不读取图片。 */
function parse18ComicHtml(html, code) {
  const result = { title: '', tags: [], authors: [], characters: [], description: '', uploader: '', publishDate: '', code: code || '' };
  if (!html || typeof html !== 'string') return result;
  const head = html.slice(0, 4000);
  if (/<title[^>]*>\s*(?:Just a moment|Attention Required|403 Forbidden)/i.test(head) || /cf-chl-/i.test(head)) {
    throw new Error('网站触发了 Cloudflare 验证，请稍后重试，或使用「导入元数据」粘贴页面 HTML');
  }
  result.title = stripTags(elementInner(html, 'h1', '')) || metaContent(html, 'og:title') || decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').split('|')[0].trim();
  result.tags = dataTypeTexts(html, 'tags').slice(0, 40);
  result.authors = dataTypeTexts(html, 'author').slice(0, 10);
  result.characters = dataTypeTexts(html, 'actor').slice(0, 10);
  const intro = elementInner(html, 'div', 'id=["\']intro-block["\']');
  const descAttr = 'class=["\'][^"\']*\\bp-t-5\\b[^"\']*["\']';
  const descHtml = elementInner(intro, 'div', descAttr) || elementInner(intro, 'p', descAttr) || elementInner(intro, 'section', descAttr);
  result.description = stripTagsKeepLines(descHtml) || metaContent(html, 'description') || metaContent(html, 'og:description');
  const dateRe = /<(?:span|div)\b[^>]*\bitemprop\s*=\s*["']datePublished["'][^>]*>/gi;
  let dm;
  while ((dm = dateRe.exec(html)) !== null) {
    const cm = dm[0].match(/\bcontent\s*=\s*["']([^"']+)["']/i);
    if (cm) { result.publishDate = cm[1].slice(0, 10); break; }
  }
  return result;
}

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
    // 文件夹名里的括号常含作者、翻译组、版本等，不是作品标签；标签只来自详情页或手工编辑。
    tags: [],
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

/** Merge parsed fields into a comic. replaceLists=true 时用抓取结果覆盖列表字段。 */
function applyMetadata(comic, meta, source, options = {}) {
  if (!meta) return comic;
  for (const key of ['title', 'description', 'uploader']) {
    if (meta[key] && (options.overwriteText || !comic[key])) comic[key] = meta[key];
  }
  for (const key of ['tags', 'authors', 'characters']) {
    if (Array.isArray(meta[key])) {
      comic[key] = options.replaceLists ? uniq(meta[key]) : uniq([...(comic[key] || []), ...meta[key]]);
    }
  }
  comic.metaSource = source || comic.metaSource;
  comic.metaUpdatedAt = nowISO();
  return comic;
}

/** 请求详情页 HTML；Electron 下自动使用系统代理，普通 Node 下使用内置 fetch。 */
async function requestHtml(url, base) {
  if (typeof doFetch !== 'function') throw new Error('当前运行环境不支持在线请求');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await doFetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Referer': base + '/'
      }
    });
    if (!res.ok) throw new Error(`网站返回 HTTP ${res.status}`);
    return await res.text();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('请求超时，请检查网络或代理');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 根据禁漫号抓取详情页元数据。默认失败返回 null（添加书库时不影响导入）；
 * strict=true 时抛出可展示的错误，供详情页手动抓取使用。
 */
async function fetchOnline(code, settings = {}, options = {}) {
  if (!options.force && !settings.onlineMetadata) return null;
  try {
    const raw = String(code || '').trim();
    if (!raw) throw new Error('缺少禁漫号');
    const base = (settings.metadataBaseUrl || 'https://18comic.vip').replace(/\/$/, '');
    const idMatch = raw.match(/^(?:JM)?(\d{5,9})$/i);
    let html = '', meta = null;
    if (idMatch) {
      html = await requestHtml(base + '/album/' + idMatch[1], base);
      meta = parse18ComicHtml(html, raw);
    }
    // 直接详情页失败时，用站内搜索找到真实的 album id 再取一次。
    if ((!meta || (!meta.title && !meta.tags.length))) {
      const searchHtml = await requestHtml(base + '/search/photos?search_query=' + encodeURIComponent(raw), base);
      const found = searchHtml.match(/href=["']\/album\/(\d+)/i);
      if (!found) throw new Error('未找到对应作品，请检查禁漫号');
      html = await requestHtml(base + '/album/' + found[1], base);
      meta = parse18ComicHtml(html, raw);
    }
    if (!meta.title && !meta.tags.length) throw new Error('未解析到作品信息，页面结构可能已变化或被拦截');
    return meta;
  } catch (e) {
    if (options.strict) throw e;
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

module.exports = { parseMetadataHtml, parse18ComicHtml, comicFromEntry, applyMetadata, enrich, fetchOnline, decodeEntities };
