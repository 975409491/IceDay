'use strict';

const { uniq, nowISO } = require('./util');
const { pickTitleFromName, repairTitle } = require('./scanner');

// Electron 下用 Chromium 网络栈（自动带系统代理与会话 Cookie），普通 Node 回退内置 fetch。
// 站点被 Cloudflare 这类反爬挡在门口（403 / 验证页）时，再借用户已通过验证的浏览器抓一次。
let electronFetch = null;
try {
  if (process.versions.electron) {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') electronFetch = net.fetch.bind(net);
  }
} catch (_) { /* 非 Electron 环境 */ }
const doFetch = electronFetch || global.fetch;

/** 两次站点请求之间至少间隔 300ms；超时 6 秒、网络错误只重试一次，失败时能快速给出结论。 */
const REQUEST_GAP_MS = 300;
const REQUEST_TIMEOUT_MS = 6000;
const MAX_ATTEMPTS = 2;
let lastRequestAt = 0;
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function pace() {
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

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
/** 简介里常混入「上傳者：xxx」单独一行，用户不要这一项，写入前一律剥掉。 */
function cleanDescription(s) {
  return String(s || '').split('\n').map(x => x.replace(/\s+/g, ' ').trim())
    .filter(x => x && !/^\s*(上傳者|上传者|uploader)\s*[:：]?/i.test(x))
    .join('\n').trim();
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

/** 站点级失败（403 / 超时 / 验证页）：整批应立即停，不该逐部判失败。 */
function siteError(msg, status) {
  const err = new Error(msg);
  err.siteFailure = true;
  err.status = status || 403;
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
 * 从「用户在浏览器里全选复制」的页面片段里猜禁漫号。
 * 这类剪贴板 HTML 是渲染后的 DOM（head 里的 canonical/og:url 通常选不中），
 * 但作品自己的编号会在封面链接、表单 action、脚本变量里反复出现，
 * 而侧栏推荐位的其他编号往往只出现一两次 —— 所以按出现频次取最高者。
 * 用于「复制页面 → 软件自动认出是哪部作品」，不用于在线抓取的串名校验。
 */
function guessAlbumId(html) {
  const direct = albumIdOf(html);
  if (direct) return direct;
  if (!html || typeof html !== 'string') return '';
  const counts = new Map();
  const bump = (id, n) => counts.set(id, (counts.get(id) || 0) + n);
  let m;
  const linkRe = /\/album\/(\d{5,9})\b/g;
  while ((m = linkRe.exec(html)) !== null) bump(m[1], 1);
  // 页面自带的编号属性比链接更可信，加权。
  const attrRe = /(?:data-(?:album-)?id|data-aid|album_id|albumid|data-book-id)\s*=\s*["'](\d{5,9})["']/gi;
  while ((m = attrRe.exec(html)) !== null) bump(m[1], 3);
  let best = '', bestN = 0;
  for (const [id, n] of counts) if (n > bestN) { best = id; bestN = n; }
  // 只有一个候选时即便出现一次也采信；多个候选则要求至少出现两次，避免推荐位串号。
  return bestN >= 2 || counts.size === 1 ? best : '';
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
  const marked = ALBUM_MARK_RE.test(html);
  // 没有详情页结构时，只能靠 canonical 认身份：
  // canonical 指向别的编号 → 站点明确回的是另一部作品；连 canonical 都没有 → 不是作品页。
  if (!marked) {
    if (canonId && wantId && canonId !== wantId) {
      throw softError(`站点返回的是另一部作品（#${canonId}），禁漫号 ${wantId} 可能已下架或被替换，未填写作品名`);
    }
    if (!canonId) {
      // 连详情页结构都没有：多半是镜像站换了域名 / 路由失效，把任意路径都回成了首页。
      // 这不是「作品不存在」，必须按站点级失败处理，否则整库作品都会被误标成抓取失败。
      throw siteError(wantId
        ? `站点地址返回的不是作品页（镜像域名已更换、路由失效或被反爬页拦截）。请把设置里的站点地址改成浏览器能打开的那个（如 https://18comic.vip）`
        : '这个页面不是作品详情页，未找到作品名', 502);
    }
  }
  // 结构齐全但 canonical 是别的编号：18comic 会把旧编号跳到新编号（1167470 → 1167288），
  // 这是「改号」而不是抓错页。接受它，由调用方用 redirectedFrom 说明，并核对标题。
  return canonId || wantId || '';
}

/** 只解析禁漫天堂详情页的中性文本元数据，不读取图片。
 *  lenient=true：剪贴板可能只复制了页面片段（缺封面/结构标记），跳过页面身份校验，
 *  由调用方凭 guessAlbumId + 库内同号比对来保证不串名。 */
function parse18ComicHtml(html, code, options = {}) {
  const result = { title: '', tags: [], authors: [], characters: [], works: [], description: '', uploader: '', publishDate: '', code: code || '' };
  if (!html || typeof html !== 'string') return result;
  const head = html.slice(0, 4000);
  if (/<title[^>]*>\s*(?:Just a moment|Attention Required|403 Forbidden)/i.test(head) || /cf-chl-/i.test(head)) {
    throw siteError('网站触发了安全验证，软件直连拿不到作品页；请在「设置 → 打开抓取窗口」里过一次验证，或改用数据爬取复制导入');
  }
  const wantId = (String(code || '').trim().match(/^(?:JM)?(\d{5,9})$/i) || [])[1] || '';
  result.albumId = options.lenient ? albumIdOf(html) : assertAlbumPage(html, wantId);
  if (!result.code && result.albumId) result.code = result.albumId;
  result.title = pickTitle(html);
  // 标签 / 作者 / 人物同样只在「确实是这一部」的页面上才取，并且统一清洗。
  result.tags = cleanList(dataTypeTexts(html, ['tags', 'tag', 'genre', 'genres', 'category', 'categories']), 30, 40);
  result.authors = cleanList(dataTypeTexts(html, ['author', 'authors', 'artist', 'artists']), 40, 10);
  result.characters = cleanList(dataTypeTexts(html, ['actor', 'actors', 'character', 'characters']), 40, 10);
  // 禁漫的「作品」是角色出处（data-type="works"），不是这部漫画自己的名字。
  result.works = cleanList(dataTypeTexts(html, ['works', 'work']), 60, 20);
  // 标签里出现作品全名基本是把标题串进标签了，丢掉。
  if (result.title) {
    const flat = result.title.replace(/\s+/g, '');
    result.tags = result.tags.filter(x => x.replace(/\s+/g, '') !== flat);
  }
  const intro = elementInner(html, 'div', 'id=["\']intro-block["\']');
  const descAttr = 'class=["\'][^"\']*\\bp-t-5\\b[^"\']*["\']';
  const descHtml = elementInner(intro, 'div', descAttr) || elementInner(intro, 'p', descAttr) || elementInner(intro, 'section', descAttr);
  result.description = cleanDescription(stripTagsKeepLines(descHtml) || metaContent(html, 'description') || metaContent(html, 'og:description'));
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
  const result = { title: '', tags: [], authors: [], characters: [], works: [], description: '', uploader: '' };
  if (!html || typeof html !== 'string') return result;
  result.title = pickTitle(html, { metaFirst: true });
  result.description = cleanDescription(metaContent(html, 'description') || metaContent(html, 'og:description'));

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
  result.works = cleanList([...dataTypeTexts(html, ['works', 'work']), ...labelled('作品'), ...labelled('原作')], 60, 20);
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
    // 角色出处（禁漫 data-type="works"），与作品名 title 分开保存。
    works: [],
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
    // 抓取页面的标题也可能带括号标签或禁漫号，写入前按文件夹名的命名规则再修一次。
    let val = key === 'title' && meta.title && comic.folderName
      ? repairTitle(meta.title, comic.folderName) : meta[key];
    if (key === 'description') val = cleanDescription(val);
    if (val && (options.overwriteText || !comic[key])) comic[key] = val;
  }
  const lim = { tags: [30, 40], authors: [40, 10], characters: [40, 10], works: [60, 20] };
  // 用户手工删掉的标签/作者/人物/作品不再被自动抓取写回来（各抓取入口都走这里）。
  const excluded = comic.excludedMeta || {};
  for (const key of ['tags', 'authors', 'characters', 'works']) {
    if (!Array.isArray(meta[key])) continue;
    // 抓错页面时标签/作者会被别人的数据污染，写入前再洗一遍（来源可能是插件、手工传入）。
    let clean = cleanList(meta[key], lim[key][0], lim[key][1]);
    // 排除清单按「去空格 + 小写」比对：网站返回的大小写/空格变体同样会被挡住。
    const bannedKey = x => String(x).trim().toLowerCase();
    const banned = new Set((excluded[key] || []).map(bannedKey));
    if (banned.size) clean = clean.filter(x => !banned.has(bannedKey(x)));
    if (excluded[key] && excluded[key].length) {
      // 即使本次抓到的全是用户删掉的项，也按空处理，不能靠「洗成空就跳过」把它们带回来。
      const kept = cleanList([...(comic[key] || []), ...clean], lim[key][0], lim[key][1]).filter(x => !banned.has(bannedKey(x)));
      comic[key] = kept;
      continue;
    }
    // 洗成空说明这次没取到有效值（页面缺少该区块），不要拿空列表把已有数据冲掉。
    if (!clean.length) continue;
    comic[key] = options.replaceLists ? clean : cleanList([...(comic[key] || []), ...clean], lim[key][0], lim[key][1]);
  }
  comic.metaSource = source || comic.metaSource;
  comic.metaUpdatedAt = nowISO();
  return comic;
}

/* ---------------- 在线抓取：单一稳定直连通道 ---------------- */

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

const CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|turnstile|Verifying you are human|Attention Required|安全检查|正在验证/i;
/**
 * 验证页/错误页绝不能当作品页解析，否则会把别人的名字填进来。
 */
function isChallengePage(html) {
  return !html || html.length < 500 || CHALLENGE_RE.test(html.slice(0, 8000));
}

/**
 * 站点的「作品不存在」页（/error/album_missing）：这是可信的「没有这部」，
 * 不是站点故障。抓取窗口过完验证后拿到这一页，就该记入失败库，不该停掉整批。
 */
function isAlbumMissingPage(html) {
  return !!html && /\/error\/album_missing|album_missing/i.test(String(html).slice(0, 60000));
}

/** 浏览器抓取通道：只在直连被反爬挡住时用，拿不到就静默回退，不影响原有流程。 */
let cdpMod = null;
function getCdp() {
  if (cdpMod === null) {
    try { cdpMod = require('./browser-cdp'); } catch (_) { cdpMod = false; }
  }
  return cdpMod || null;
}
/** 软件内抓取窗口（桌面客户端一体方案）：优先用它，不需要调试端口。 */
let winMod = null;
function getWinFetch() {
  if (winMod === null) {
    try { winMod = require('./fetch-window'); } catch (_) { winMod = false; }
  }
  return winMod || null;
}
let cdpCooldownUntil = 0; // 外部浏览器没开时别每部作品都去探一遍
let lastBrowserError = ''; // 抓取窗口最近一次失败原因，便于把「为什么没拿到」写进错误提示
let browserEnabled = true; // 设置页开关：站点被拦时是否借浏览器抓
async function browserHtml(url) {
  if (!browserEnabled) return '';
  lastBrowserError = '';
  // 1) 软件内抓取窗口：点一下按钮就有窗口，过完验证一直复用，不需要退出 Chrome 或调试端口。
  const wf = getWinFetch();
  if (wf) {
    try {
      if (wf.status().available) return (await wf.fetchHtml(url, { waitMs: 25000 })) || '';
    } catch (e) {
      // 抓取窗口已经过完验证、站点明确回「没有这部」：这是可信结论，按作品不存在上抛，
      // 不要退化成站点级失败把整批停掉。
      if (e && e.soft) throw e;
      lastBrowserError = (e && e.message) || '抓取窗口不可用';
    }
  }
  // 2) 回退：用户自己用 --remote-debugging-port 启动的 Chrome（浏览器模式 / 老配置）。
  if (Date.now() < cdpCooldownUntil) return '';
  const mod = getCdp();
  if (!mod) return '';
  try {
    const st = await mod.status();
    if (!st.available) { cdpCooldownUntil = Date.now() + 60000; return ''; }
  } catch (_) { cdpCooldownUntil = Date.now() + 60000; return ''; }
  try { return (await mod.fetchHtml(url, { waitMs: 25000 })) || ''; }
  catch (e) { if (e && e.soft) throw e; lastBrowserError = lastBrowserError || (e && e.message) || '外部调试端口抓取失败'; return ''; }
}

/**
 * 请求页面 HTML：直连 + 15 秒超时；网络错误最多重试 2 次（1s / 2s 退避）。
 * HTTP 403/404/429 与安全验证页不重试——重试只会更慢且更容易被风控。
 */
async function requestHtml(url, base) {
  if (typeof doFetch !== 'function') throw siteError('当前运行环境不支持在线请求');
  let lastErr = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    await pace();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await doFetch(url, {
        signal: ctrl.signal, redirect: 'follow',
        headers: Object.assign({}, BROWSER_HEADERS, { Referer: base + '/' })
      });
      if (res.status === 403 || res.status === 429) {
        throw siteError(`站点拒绝了请求（HTTP ${res.status}）：可能触发了安全验证或反爬，请在「设置 → 打开抓取窗口」里过一次验证，或改用数据爬取复制导入`, res.status);
      }
      if (res.status === 404) {
        const err = new Error('页面不存在（HTTP 404）'); err.status = 404; err.soft = true; throw err;
      }
      if (!res.ok) throw siteError(`网站返回 HTTP ${res.status}`, res.status);
      const html = await res.text();
      if (isChallengePage(html)) {
        throw siteError('站点返回的是安全验证页，软件直连拿不到作品页；请在「设置 → 打开抓取窗口」里过一次验证，或改用数据爬取复制导入', 403);
      }
      return html;
    } catch (e) {
      lastErr = e;
      if (e.name === 'AbortError') lastErr = siteError(`请求超时（${REQUEST_TIMEOUT_MS / 1000} 秒）：站点不可达或网络不通`, 408);
      // 断网 / 代理（梯子）断开时 DNS 或连接会直接失败：这类错误重试也没用，
      // 立即按站点级失败抛出，让批量抓取马上停下，而不是每部都空等三遍重试。
      const netCode = (e && e.code) || (e && e.cause && e.cause.code) || '';
      if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(netCode)) {
        lastErr = siteError(`网络不可用（${netCode}）：代理或网络连接可能已断开，请检查后重试`, 503);
        lastErr.noRetry = true;
      }
      // 明确被站点拒绝/页面不存在/网络硬失败时，重试没有意义。
      if ([403, 404, 429].includes(lastErr.status) || lastErr.noRetry) {
        // 被 Cloudflare 这类反爬挡在门口：软件直连拿不到，改用软件内抓取窗口取一次。
        if (lastErr.status === 403 || lastErr.status === 429) {
          const viaBrowser = await browserHtml(url);
          if (viaBrowser) return viaBrowser;
          if (lastBrowserError) {
            lastErr = siteError(`${lastErr.message}；抓取窗口也没拿到：${lastBrowserError}`, lastErr.status);
          }
        }
        throw lastErr;
      }
      if (attempt < MAX_ATTEMPTS - 1) await sleep(1000 * (attempt + 1));
    } finally { clearTimeout(timer); }
  }
  throw lastErr || siteError('请求失败');
}

/** 每个站点地址只预热一次：建立 Cookie/会话，失败也不阻断。 */
const warmedBases = new Set();
async function warmup(base) {
  if (warmedBases.has(base) || typeof doFetch !== 'function') return;
  warmedBases.add(base);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    await doFetch(base + '/', {
      signal: ctrl.signal, redirect: 'follow',
      headers: Object.assign({}, BROWSER_HEADERS, { Referer: base + '/' })
    });
  } catch (_) { /* 首页不通不代表详情页不通 */ }
  finally { clearTimeout(timer); }
}

/** 站点地址可填多个（逗号 / 换行 / 空格分隔）；成功过的地址本次运行内优先，不写盘。 */
let lastGoodBase = '';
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
  if (wantId) {
    try {
      const html = await requestHtml(base + '/album/' + wantId, base);
      // 站点自己说「没有这部」（错误页）：不必再解析，直接按搜不到处理。
      if (isAlbumMissingPage(html)) {
        throw softError(`站点上搜不到禁漫号 ${wantId}（站点返回作品不存在提示页），未填写作品名`);
      }
      // parse18ComicHtml 内部会校验「这页到底是不是作品详情页」：
      // 200 但只是镜像首页（换域名/路由失效）时会抛站点级错误，不再落到下面判成「搜不到」。
      const meta = parse18ComicHtml(html, raw);
      if (meta.title || meta.tags.length) {
        // 站点把旧编号跳到新编号（1167470 → 1167288）：记下来，并把记录里的编号更新成站点当前编号。
        if (wantId && meta.albumId && String(meta.albumId) !== String(wantId)) {
          meta.redirectedFrom = wantId;
          meta.code = meta.albumId;
        }
        return meta;
      }
      // 页面确实是作品页（有封面/标题结构），但标题和标签都提不出来：
      // 这不是「站点上没有这部」，别再用「搜不到」误导用户。
      if (meta.albumId) {
        const err = new Error(`作品页已打开（编号 ${meta.albumId}），但页面里没有标题和标签可提取；可能这部作品没填标签，或站点页面改版`);
        err.partial = true; // 算这一部失败，但不停整批、也不当站点故障
        throw err;
      }
    } catch (e) {
      // 404 / 业务错误：记下原因，再用站内搜索按禁漫号精确兜底；其余（站点级）换下一个地址。
      if (e.soft || e.status === 404) { /* 继续搜索兜底 */ }
      else throw e;
    }
  }
  const tpl = String(settings.metadataSearchPath || '/search/photos?search_query={code}');
  const searchUrl = base + (tpl.includes('{code}')
    ? tpl.replace(/\{code\}/g, encodeURIComponent(raw))
    : tpl + encodeURIComponent(raw));
  const searchHtml = await requestHtml(searchUrl, base);
  // 搜索页也被站点导到「作品不存在」页：同样是可信的搜不到，不是镜像故障。
  if (isAlbumMissingPage(searchHtml)) {
    throw softError(wantId
      ? `站点上搜不到禁漫号 ${wantId}（搜索页也提示作品不存在），未填写作品名`
      : '未找到对应作品，请检查禁漫号或站点地址');
  }
  // 结果链接有相对（/album/1）和绝对（https://域名/album/1）两种写法，都要认。
  const links = [...searchHtml.matchAll(/href=["'](?:https?:\/\/[^"']*?)?\/album\/(\d+)/gi)].map(m => m[1]);
  // 一整页搜索结果里一个作品链接都没有：说明拿到的根本不是搜索页（换域名 / 改版 / 反爬页）。
  if (!links.length) {
    throw siteError(`站点地址 ${base} 的搜索页没有返回任何作品链接（镜像域名可能已更换或页面改版），请更新站点地址`, 502);
  }
  // 只有搜索结果里的禁漫号与目标完全一致才认；绝不拿「第一条结果」顶替，那正是失联作品被乱填名字的根源。
  const hit = wantId ? (links.includes(wantId) ? wantId : '') : (links[0] || '');
  if (!hit) {
    throw softError(wantId
      ? `站点上搜不到禁漫号 ${wantId}（站点地址或搜索路径可能已变更），未填写作品名`
      : '未找到对应作品，请检查禁漫号或站点地址');
  }
  const html = await requestHtml(base + '/album/' + hit, base);
  return parse18ComicHtml(html, wantId || raw);
}

/**
 * 根据禁漫号抓取详情页元数据。默认失败返回 null（添加书库时不影响导入）；
 * strict=true 时抛出可展示的错误，供详情页手动抓取与批量抓取使用。
 * 多个站点地址依次尝试；站点级失败带 siteFailure 标记，供批量抓取熔断整批。
 */
async function fetchOnline(code, settings = {}, options = {}) {
  if (!options.force && !settings.onlineMetadata) return null;
  browserEnabled = settings.browserFetch !== false;
  const raw = String(code || '').trim();
  if (!raw) {
    if (options.strict) throw new Error('缺少禁漫号');
    return null;
  }
  const errors = [];
  let siteFailure = false;
  for (const base of baseCandidates(settings)) {
    try {
      const meta = await tryOneBase(raw, base, settings);
      if (meta && (meta.title || meta.tags.length)) { lastGoodBase = base; return meta; }
      errors.push(base + '：未解析到作品信息（页面结构可能已改版）');
      siteFailure = true;
    } catch (e) {
      errors.push(base + '：' + (e.message || '请求失败'));
      // 只有真正的站点级故障才熔断整批：作品不存在（soft）与「页面打开了但没内容可提」（partial）都不算。
      if (!e.soft && !e.partial) siteFailure = true;
    }
  }
  if (options.strict) {
    const err = new Error(errors.join('；') + (siteFailure ? '。可在设置里更换站点地址，或粘贴页面 HTML 提取' : '。'));
    // 区分「站点整体不可达」与「单个禁漫号搜不到」，供批量抓取决定是否中止整批。
    err.siteFailure = siteFailure;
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

module.exports = { parseMetadataHtml, parse18ComicHtml, comicFromEntry, applyMetadata, enrich, fetchOnline, decodeEntities, pickTitle, isSiteName, cleanTitle, guessAlbumId };
