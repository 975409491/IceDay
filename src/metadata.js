'use strict';

const { uniq, nowISO } = require('./util');
const { pickTitleFromName } = require('./scanner');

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

/**
 * 禁漫天堂详情页用 data-type 区分人物 / 作者 / 分类标签。
 * types 收数组：不同镜像用 tags / tag / genre 等写法，都要认。
 */
function dataTypeTexts(html, types) {
  const want = new Set((Array.isArray(types) ? types : [types]).map(s => String(s).toLowerCase()));
  const out = [];
  const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
  let m;
  while ((m = spanRe.exec(html)) !== null) {
    const tm = m[1].match(/\bdata-type\s*=\s*["']([^"']+)["']/i);
    if (!tm || !want.has(tm[1].toLowerCase())) continue;
    const linkRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let a, got = 0;
    while ((a = linkRe.exec(m[2])) !== null) {
      const text = stripTags(a[1]);
      if (text) { out.push(text); got++; }
    }
    // 有的镜像把标签文本直接写在 span 里、不带 <a>
    if (!got) {
      const own = stripTags(m[2]);
      if (own) out.push(own);
    }
  }
  return uniq(out);
}

/** 站点自身名称：标题里出现这些说明抓错地方了（导航栏 Logo 常是 h1）。 */
const SITE_NAME_RE = /^(?:禁漫天堂|禁漫|jmcomic\d*|18comic(?:\.(?:vip|club|me|cc|io|one|fun|art|top|site|xyz))*|18comicvip|紳士漫畫|绅士漫画|nhentai)$/i;
/** 页面导航 / 按钮之类的 UI 文案，不是作品名。 */
const UI_TEXT_RE = /^(?:登录|登入|註冊|注册|首页|首頁|主页|主頁|搜索|搜尋|目錄|目录|分類|分类|標籤|标签|排行|最新|更新|留言|評論|评论|收藏|喜欢|喜歡|下載|下载|返回|上一頁|下一頁|上一页|下一页|更多|全部|原创|原創)$/;

/** 归一化标题文本：去空白、去「- 禁漫天堂」这类站点前后缀。 */
function cleanTitle(raw) {
  let t = decodeEntities(String(raw || '')).replace(/\s+/g, ' ').trim();
  if (!t) return '';
  // 页面上抓到的标题若也是「(标签) 作品名 (标签) 禁漫号」格式，按与文件夹名相同的规则取中间作品名。
  const picked = pickTitleFromName(t, '');
  if (picked && picked !== t && /[\[\]【】()（）]/.test(t)) t = picked;
  const SEP = '\\s*[-–—|｜·•_/]\\s*';
  const SITE = '(?:禁漫天堂|禁漫|jmcomic\\d*|18comic(?:\\.[a-z]+)*|18comicvip|紳士漫畫|绅士漫画|nhentai)';
  t = t.replace(new RegExp(SEP + SITE + '\\s*$', 'i'), '').trim();
  t = t.replace(new RegExp('^\\s*' + SITE + SEP, 'i'), '').trim();
  return t.replace(/\s+/g, ' ').trim();
}

/** 是否只是站点名 / UI 文案，不能当作作品名。 */
function isSiteName(text) {
  const t = String(text || '').replace(/[\s\-–—|｜·•_/]+/g, '');
  if (!t) return true;
  return SITE_NAME_RE.test(t) || UI_TEXT_RE.test(t);
}

/**
 * 清洗标签 / 作者 / 人物列表：去空白、去站点名与导航文案、丢纯符号或超长串、去重。
 * 抓错页面（首页、别人的作品页）时这些字段最先被污染，必须在入口统一过一遍。
 */
function cleanList(list, maxLen = 30, max = 40) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const t = decodeEntities(String(raw || '')).replace(/\s+/g, ' ').trim();
    if (!t || t.length > maxLen) continue;
    if (isSiteName(t)) continue;
    if (!/[\u4e00-\u9fa5A-Za-z]/.test(t)) continue; // 纯数字 / 纯符号（页码、分隔符）
    if (out.includes(t)) continue;
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/** 按文档顺序取出所有同名标签的内部 HTML（h1/h2 几乎不会嵌套，够用）。 */
function allInner(html, tag) {
  const out = [];
  const re = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'gi');
  let m;
  while ((m = re.exec(html)) !== null) out.push(m[1]);
  return out;
}

/**
 * 取作品名：优先禁漫专辑页的结构化标题，其次是所有 h1/h2，最后才是 og:title / <title>。
 * 每一档都过滤站点名（导航栏 Logo 是 h1 的站点很容易把「禁漫天堂」当标题）。
 * metaFirst=true 用于通用页面：og:title 比 h1 更贴近整页标题。
 */
function pickTitle(html, options = {}) {
  const cands = [];
  const metaCands = () => {
    cands.push(metaContent(html, 'og:title'));
    cands.push(metaContent(html, 'twitter:title'));
    cands.push(decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || ''));
  };
  if (options.metaFirst) metaCands();
  // 1) 专辑页里的 itemprop="name" 是真正的作品名
  const ipm = html.match(/<h[12]\b[^>]*itemprop\s*=\s*["']name["'][^>]*>([\s\S]*?)<\/h[12]>/i);
  if (ipm) cands.push(stripTags(ipm[1]));
  // 2) 常见的作品名容器
  const boxPatterns = [
    'id=["\'](?:book-name|album-name|comic-name)["\']',
    'class=["\'][^"\']*\\b(?:book-name|album-name|comic-name|comic-title)\\b'
  ];
  for (const box of boxPatterns) {
    for (const tag of ['h1', 'h2', 'div', 'span']) {
      const inner = elementInner(html, tag, box);
      if (inner) cands.push(stripTags(inner));
    }
  }
  // 3) 所有 h1，再退到 h2
  for (const h of allInner(html, 'h1')) cands.push(stripTags(h));
  for (const h of allInner(html, 'h2')) cands.push(stripTags(h));
  // 4) 元信息与 <title>
  if (!options.metaFirst) metaCands();
  for (const c of cands) {
    const t = cleanTitle(c);
    if (t && !isSiteName(t)) return t;
  }
  return '';
}

/** 业务性失败（作品下架/搜不到），不应冻结整站；与站点不可达区分开。 */
function softError(msg, status) {
  const err = new Error(msg);
  err.soft = true;
  err.status = status || 404;
  return err;
}

/** 页面自己声明的专辑 id：canonical / og:url 是最可靠的「我到底是哪一部」声明。 */
function albumIdOf(html) {
  const pats = [
    /<link[^>]+rel=["']canonical["'][^>]*href=["'][^"']*\/album\/(\d+)/i,
    /<link[^>]+href=["'][^"']*\/album\/(\d+)[^"']*["'][^>]*rel=["']canonical["']/i,
    /(?:property|name)=["']og:url["'][^>]*content=["'][^"']*\/album\/(\d+)/i,
    /content=["'][^"']*\/album\/(\d+)[^"']*["'][^>]*(?:property|name)=["']og:url["']/i
  ];
  for (const re of pats) { const m = html.match(re); if (m) return m[1]; }
  return '';
}

/**
 * 详情页独有的结构标记（首页 / 列表页 / 404 页都没有）。
 * 故意不收 `data-type="tags"`：列表页的标签徽章也会带它，把它当证据等于没校验。
 */
const ALBUM_MARK_RE = /album_photo_cover|id=["'](?:book-name|album-name|intro-block)["']|data-type\s*=\s*["'](?:author|artist|actor)["']/i;

/**
 * 确认手里这页 HTML 就是 wantId 这一部的详情页。
 * 作品在站点失联时，详情页会 404、或 200 返回首页 / 错误页 / 推荐列表——
 * 那里面照样有 h1 和一堆别的作品名，不校验就会把别人的名字填进来。
 */
function assertAlbumPage(html, wantId) {
  const canonId = albumIdOf(html);
  if (wantId && canonId && canonId !== wantId) {
    throw softError(`站点返回的是另一部作品（#${canonId}），禁漫号 ${wantId} 可能已下架或被替换，未填写作品名`);
  }
  const marked = ALBUM_MARK_RE.test(html);
  // 仅凭页面里出现 /album/<id> 链接不够（首页的推荐位也会有），必须是详情页结构或自带 canonical 且 id 相符。
  const identified = !!canonId && (!wantId || canonId === wantId);
  if (!marked && !identified) {
    throw softError(wantId
      ? `站点上没有禁漫号 ${wantId} 的详情页（作品可能已下架或失联，或站点地址已变更），未填写作品名`
      : '这个页面不是作品详情页，未找到作品名');
  }
  return canonId;
}

/** 只解析禁漫天堂详情页的中性文本元数据，不读取图片。 */
function parse18ComicHtml(html, code) {
  const result = { title: '', tags: [], authors: [], characters: [], description: '', uploader: '', publishDate: '', code: code || '' };
  if (!html || typeof html !== 'string') return result;
  const head = html.slice(0, 4000);
  if (/<title[^>]*>\s*(?:Just a moment|Attention Required|403 Forbidden)/i.test(head) || /cf-chl-/i.test(head)) {
    throw new Error('网站触发了 Cloudflare 验证，请稍后重试，或使用「导入元数据」粘贴页面 HTML');
  }
  const wantId = (String(code || '').trim().match(/^(?:JM)?(\d{5,9})$/i) || [])[1] || '';
  result.albumId = assertAlbumPage(html, wantId);
  if (!result.code && result.albumId) result.code = result.albumId;
  result.title = pickTitle(html);
  // 标签 / 作者 / 人物同样只在「确实是这一部」的页面上才取，并且统一清洗。
  result.tags = cleanList(dataTypeTexts(html, ['tags', 'tag', 'genre', 'genres', 'category', 'categories']), 30, 40);
  result.authors = cleanList(dataTypeTexts(html, ['author', 'authors', 'artist', 'artists']), 40, 10);
  result.characters = cleanList(dataTypeTexts(html, ['actor', 'actors', 'character', 'characters']), 40, 10);
  // 标签里出现作品全名基本是把标题串进标签了，丢掉。
  if (result.title) {
    const flat = result.title.replace(/\s+/g, '');
    result.tags = result.tags.filter(x => x.replace(/\s+/g, '') !== flat);
  }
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
  result.title = pickTitle(html, { metaFirst: true });
  result.description = metaContent(html, 'description') || metaContent(html, 'og:description');

  const kw = metaContent(html, 'keywords');
  if (kw) result.tags = cleanList(kw.split(/[,，、\s]+/), 30, 40);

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
  result.tags = cleanList([...result.tags, ...tagCandidates], 30, 40);

  // Chinese-labelled text blocks used by many comic sites.
  const labelled = (label) => {
    const re = new RegExp(label + '\\s*[:：]?\\s*</?[^>]*>?\\s*([^<]{1,80})', 'g');
    const found = [];
    let x;
    while ((x = re.exec(html)) !== null) found.push(decodeEntities(x[1]));
    return found;
  };
  result.authors = cleanList([...result.authors, ...labelled('作者'), ...labelled('作者名')], 40, 10);
  result.characters = cleanList(labelled('登場人物'), 40, 10);
  if (result.title) {
    const flat = result.title.replace(/\s+/g, '');
    result.tags = result.tags.filter(x => x.replace(/\s+/g, '') !== flat);
  }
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
    // 站点名 / UI 文案永远不写进作品名（导航栏 Logo 就是 h1 的站点常踩这个坑）。
    if (key === 'title' && isSiteName(meta.title)) continue;
    if (meta[key] && (options.overwriteText || !comic[key])) comic[key] = meta[key];
  }
  const lim = { tags: [30, 40], authors: [40, 10], characters: [40, 10] };
  for (const key of ['tags', 'authors', 'characters']) {
    if (!Array.isArray(meta[key])) continue;
    // 抓错页面时标签/作者会被别人的数据污染，写入前再洗一遍（来源可能是插件、手工传入）。
    const clean = cleanList(meta[key], lim[key][0], lim[key][1]);
    // 洗成空说明这次没取到有效值（页面缺少该区块），不要拿空列表把已有数据冲掉。
    if (!clean.length) continue;
    comic[key] = options.replaceLists ? clean : cleanList([...(comic[key] || []), ...clean], lim[key][0], lim[key][1]);
  }
  comic.metaSource = source || comic.metaSource;
  comic.metaUpdatedAt = nowISO();
  return comic;
}

/** 尽量贴近真实浏览器的请求头：不少站点对非浏览器请求直接回 403。 */
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'sec-ch-ua': '"Chromium";v="131", "Not(A:Brand";v="24", "Google Chrome";v="131"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'same-origin',
  'Upgrade-Insecure-Requests': '1',
  'Cache-Control': 'max-age=0'
};

/** 请求详情页 HTML；Electron 下自动使用系统代理，普通 Node 下使用内置 fetch。 */
async function requestHtml(url, base, headers) {
  if (typeof doFetch !== 'function') throw new Error('当前运行环境不支持在线请求');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await doFetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: Object.assign({}, BROWSER_HEADERS, { Referer: base + '/' }, headers || {})
    });
    if (!res.ok) {
      const msg = res.status === 403
        ? '站点拒绝了请求（HTTP 403）：站点地址可能已更换，或触发了反爬'
        : res.status === 404 ? '站点返回 HTTP 404：作品页路径可能已变化'
          : `网站返回 HTTP ${res.status}`;
      const err = new Error(msg); err.status = res.status; throw err;
    }
    return await res.text();
  } catch (e) {
    if (e.name === 'AbortError') { const err = new Error('请求超时，请检查网络或代理'); err.status = 408; throw err; }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 先访问首页建立会话 Cookie；Electron 网络栈会自动带到后续请求，纯 Node 不管理 Cookie 故跳过。 */
async function warmup(base) {
  if (!electronFetch || typeof doFetch !== 'function') return;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    await doFetch(base + '/', {
      signal: ctrl.signal, redirect: 'follow',
      headers: Object.assign({}, BROWSER_HEADERS, { Referer: base + '/' })
    });
  } catch (_) { /* 首页不通不代表详情页不通，不阻断 */ }
  finally { clearTimeout(timer); }
}

/** 站点地址可填多个（逗号 / 换行 / 空格分隔）；成功过的地址本次运行内优先，不写盘。 */
let lastGoodBase = '';
let onlineBlockedUntil = 0;
function baseCandidates(settings) {
  const raw = String(settings.metadataBaseUrl || 'https://18comic.vip');
  const list = [...new Set(raw.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)
    .map(s => (/^https?:\/\//i.test(s) ? s : 'https://' + s).replace(/\/+$/, '')))];
  if (!list.length) list.push('https://18comic.vip');
  if (lastGoodBase && list.includes(lastGoodBase)) return [lastGoodBase, ...list.filter(b => b !== lastGoodBase)];
  return list;
}

async function tryOneBase(raw, base, settings) {
  await warmup(base);
  const idMatch = raw.match(/^(?:JM)?(\d{5,9})$/i);
  const wantId = idMatch ? idMatch[1] : '';
  let meta = null;
  let albumReason = '';
  if (wantId) {
    try {
      const html = await requestHtml(base + '/album/' + wantId, base);
      meta = parse18ComicHtml(html, raw);
    } catch (e) {
      // 404 / 403 / 返回别的作品：记下原因，再用站内搜索按禁漫号精确兜底；其余错误换下一个站点地址。
      if ([403, 404, 408].includes(e.status)) albumReason = e.message || '';
      else throw e;
    }
  }
  if (!meta || (!meta.title && !meta.tags.length)) {
    const tpl = String(settings.metadataSearchPath || '/search/photos?search_query={code}');
    const searchUrl = base + (tpl.includes('{code}')
      ? tpl.replace(/\{code\}/g, encodeURIComponent(raw))
      : tpl + encodeURIComponent(raw));
    const searchHtml = await requestHtml(searchUrl, base);
    const links = [...searchHtml.matchAll(/href=["']\/album\/(\d+)/gi)].map(m => m[1]);
    // 只有搜索结果里的禁漫号与目标完全一致才认；绝不拿「第一条结果」顶替，那正是失联作品被乱填名字的根源。
    const hit = wantId ? (links.includes(wantId) ? wantId : '') : (links[0] || '');
    if (!hit) {
      throw softError(wantId
        ? `站点上搜不到禁漫号 ${wantId}（作品可能已下架或失联）${albumReason ? '：' + albumReason : ''}，未填写作品名`
        : '未找到对应作品，请检查禁漫号或站点地址');
    }
    const html = await requestHtml(base + '/album/' + hit, base);
    meta = parse18ComicHtml(html, wantId || raw);
  }
  return meta;
}

/**
 * 根据禁漫号抓取详情页元数据。默认失败返回 null（添加书库时不影响导入）；
 * strict=true 时抛出可展示的错误，供详情页手动抓取使用。
 * 多个站点地址依次尝试；全部失败后短暂冻结自动抓取，避免批量导入逐部重试卡死。
 */
async function fetchOnline(code, settings = {}, options = {}) {
  if (!options.force && !settings.onlineMetadata) return null;
  // 站点整体不可达时暂停自动重试；单次手动抓取用 retry:true 绕过，方便改完地址立刻重试。
  if (!options.retry && Date.now() < onlineBlockedUntil) {
    if (options.strict) throw new Error('站点暂不可达（连续失败，已暂停自动重试 5 分钟），请在设置里更换站点地址后重试，或粘贴页面 HTML');
    return null;
  }
  const raw = String(code || '').trim();
  if (!raw) {
    if (options.strict) throw new Error('缺少禁漫号');
    return null;
  }
  const errors = [];
  let hard = false;
  for (const base of baseCandidates(settings)) {
    try {
      const meta = await tryOneBase(raw, base, settings);
      if (meta && (meta.title || meta.tags.length)) { lastGoodBase = base; onlineBlockedUntil = 0; return meta; }
      errors.push(base + '：未解析到作品信息'); hard = true;
    } catch (e) {
      errors.push(base + '：' + (e.message || '请求失败'));
      if (!e.soft) hard = true;
    }
  }
  // 只有站点级失败才冻结；单个禁漫号搜不到属于业务错误，不应阻断整批批量抓取。
  if (hard) onlineBlockedUntil = Date.now() + 5 * 60 * 1000;
  if (options.strict) {
    const err = new Error(errors.join('；') + '。可在设置里更换站点地址，或粘贴页面 HTML 提取');
    // 明确区分「站点整体不可达」与「单个禁漫号搜不到」，供批量抓取决定是否熔断。
    err.siteFailure = hard;
    throw err;
  }
  return null;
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

module.exports = { parseMetadataHtml, parse18ComicHtml, comicFromEntry, applyMetadata, enrich, fetchOnline, decodeEntities, pickTitle, isSiteName, cleanTitle };
