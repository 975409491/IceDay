'use strict';

const fs = require('fs');
const path = require('path');
const { nowISO, idFrom } = require('./util');
const { parseFolderName, repairTitle } = require('./scanner');
const { DEFAULT_HABIT_ID, HABIT_IDS } = require('./habits');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'library.json');

/** 参与「无效标签库」的元数据字段：只在这四类里按字段精确匹配，不跨字段乱删。 */
const META_FIELDS = ['tags', 'authors', 'characters', 'works'];

const DEFAULT = () => ({
  version: 1,
  comics: [],
  folders: [],       // 已添加的书库根目录
  collections: [{ id: 'default', name: '默认收藏夹', builtin: true }], // 收藏夹（default 为内置）
  shelfTags: [],     // 左栏用户自建的筛选标签
  ignoredTags: [],   // 无效标签库：[{ field, name, createdAt }]，添加后立刻从全库对应字段里清除
  readerThemes: [],  // 保存的阅读背景方案
  bookmarks: [],     // 书签：{ id, comicId, page, reason, createdAt, updatedAt }
  user: { name: '本地用户', avatar: '' },
  settings: { metadataProvider: 'local', onlineMetadata: false, perRow: 8, historyLimit: 50,
    readerBg: '#1c1c1c', readerBgEnabled: false, readerThemeId: '', autoReadInterval: 5,
    autoReadHotkey: 'Ctrl+Shift+KeyA', defaultHabitId: DEFAULT_HABIT_ID, bookMode: false,
    // 通用快捷键面板（hotkeyAutoRead 故意不设默认值：老数据靠 autoReadHotkey 兼容，
    // 字段不存在与用户主动清除成空串是两种不同状态，见 actionKey()）。
    hotkeyImportMeta: 'Ctrl+Shift+KeyV', hotkeyFetchMeta: 'Ctrl+Shift+KeyF',
    hotkeyFullscreen: 'F11', hotkeyBack: 'Alt+ArrowLeft',
    // 抓取相关开关：browserFetch=直连被反爬拦住时借抓取窗口。
    // 禁漫账号：填了就以登录态抓取（登录后能看到未登录隐藏的标签/人物/原作），
    // 密码只留在本地 library.json，不下发前端（见 api.js 的 publicSettings）。
    browserFetch: true, jmUser: '', jmPass: '',
    // 和谐模式：默认是否开启；密码只存本机 library.json，不下发 bootstrap。
    // passType=pin（4–12 位数字）或 gesture（九宫格连线，存 "1-5-2-3" 这类序列）。
    // securityAnswers 存三道预留问题的答案（归一化后），设置/修改密码前需答对其中一题。
    // exemptTags 里的标签（任一元数据字段命中）不被和谐模糊，留作接口。
    harmonyDefaultOn: false, harmonyPass: '', harmonyPassType: 'pin',
    harmonySecurityAnswers: ['', '', ''], harmonyExemptTags: [] },
  createdAt: nowISO()
});

class Store {
  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.data = this.load();
    // 高频写盘节流：翻页进度等只在内存改，攒一批后再落盘，避免每次同步序列化整个库。
    this._saveTimer = null;
    this._dirty = false;
    // 派生数据缓存：bootstrap/facets 等只在数据变更后重算一次。
    this._rev = 0;
    this._facetsCache = null;
    this._facetsRev = -1;
    this._statsCache = null;
    this._statsRev = -1;
    let dirty = this.compactExcludedMeta();
    if (this.normalizeTitles()) dirty = true;
    if (this.normalizeCollections()) dirty = true;
    if (this.normalizeLocalTags()) dirty = true;
    if (dirty) this.save();
  }

  /** 收藏夹兼容：确保内置夹存在，旧收藏记录归入默认收藏夹。 */
  normalizeCollections() {
    let changed = false;
    const cs = this.data.collections;
    if (!Array.isArray(cs) || !cs.length) { this.data.collections = [{ id: 'default', name: '默认收藏夹', builtin: true }]; changed = true; }
    if (!this.data.collections.some(c => c.id === 'default')) {
      this.data.collections.unshift({ id: 'default', name: '默认收藏夹', builtin: true }); changed = true;
    }
    const ids = new Set(this.data.collections.map(c => c.id));
    for (const c of this.data.comics) {
      if (c.favorite && (!c.collectionId || !ids.has(c.collectionId))) {
        c.collectionId = 'default'; changed = true;
      } else if (!c.favorite && c.collectionId) {
        delete c.collectionId; changed = true;
      }
    }
    return changed;
  }

  /**
   * 修复旧版抓取/扫描时写进书名的括号标签和禁漫号（如
   * 「ESTEST个人汉化 C104 超斬開 TER 作品名 オリジナル DL版」）。
   * 只删除能从文件夹名括号里证实的标签，不动手工改过的书名、评分与书评。
   */
  normalizeTitles() {
    let changed = false;
    const rows = [];
    for (const c of this.data.comics || []) {
      if (!c.folderName || c.metaSource === 'manual' || typeof c.title !== 'string') continue;
      const oldTitle = c.title, oldCode = c.code || '';
      const meta = parseFolderName(c.folderName);
      const fixed = repairTitle(c.title, c.folderName);
      if (fixed && fixed !== c.title) { c.title = fixed; changed = true; }
      // 旧版把标题末尾的英文误当编号（Belfast1241322 → FAST1241322），一并纠正。
      if (meta.code && oldCode !== meta.code && /^[A-Za-z]{1,4}[-_]?\d{4,9}$/.test(oldCode) && /^\d+$/.test(meta.code)) {
        c.code = meta.code; changed = true;
      }
      if (c.title !== oldTitle) rows.push(`${oldTitle} → ${c.title}`);
      else if (c.code !== oldCode) rows.push(`[禁漫号] ${oldCode} → ${c.code}（${c.title}）`);
    }
    if (changed) {
      this.writeTitleRepairReport(rows);
      console.log(`[IceDay] 已按命名规则校正 ${rows.length} 个作品名，清单见 data/作品名校正清单.txt`);
    }
    return changed;
  }

  /** 校正前留一份 JSON 备份，并把改动清单写到 data/作品名校正清单.txt。 */
  writeTitleRepairReport(rows) {
    try {
      fs.copyFileSync(DATA_FILE, DATA_FILE + '.titlefix.bak');
    } catch (_) {}
    try {
      const text = [
        'IceDay 作品名校正清单',
        '生成时间：' + nowISO(),
        `本次校正 ${rows.length} 项。规则：括号内容一律视为标签；括号外文本为作品名；末尾数字为禁漫号。`,
        '',
        ...rows
      ].join('\r\n');
      fs.writeFileSync(path.join(DATA_DIR, '作品名校正清单.txt'), text, 'utf8');
    } catch (_) {}
  }

  /** 旧版本把文件夹名括号内容当标签；清掉本地来源的这类伪标签，手工/在线来源不动。
   *  保护：有 metaFetchedAt（明确抓取过）或 metaSource=online 的记录，标签是真实抓取结果，
   *  即使来源字段被扫描降级成 local 也绝不清空——否则一次刷新就会把全库标签抹掉。 */
  normalizeLocalTags() {
    let changed = false;
    for (const c of this.data.comics || []) {
      if (c.metaFetchedAt || c.metaSource === 'online' || c.metaSource === 'manual' || c.metaSource === 'bundle') continue;
      if ((!c.metaSource || c.metaSource === 'local') && Array.isArray(c.tags) && c.tags.length) {
        c.tags = []; changed = true;
      }
    }
    return changed;
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      const d = Object.assign(DEFAULT(), raw);
      d.settings = Object.assign(DEFAULT().settings, raw.settings || {});
      if (!HABIT_IDS.has(d.settings.defaultHabitId)) d.settings.defaultHabitId = DEFAULT_HABIT_ID;
      if (!Array.isArray(d.settings.harmonySecurityAnswers)) d.settings.harmonySecurityAnswers = ['', '', ''];
      if (!Array.isArray(d.settings.harmonyExemptTags)) d.settings.harmonyExemptTags = [];
      if (!['pin', 'gesture'].includes(d.settings.harmonyPassType)) d.settings.harmonyPassType = 'pin';
      d.settings.harmonyDefaultOn = !!d.settings.harmonyDefaultOn;
      if (!Array.isArray(d.readerThemes)) d.readerThemes = [];
      if (!Array.isArray(d.bookmarks)) d.bookmarks = [];
      // 无效标签库：只保留合法字段名，防止旧数据/手改把清理逻辑带偏。
      d.ignoredTags = (Array.isArray(d.ignoredTags) ? d.ignoredTags : [])
        .filter(t => t && META_FIELDS.includes(t.field) && String(t.name || '').trim())
        .map(t => ({ field: t.field, name: String(t.name).trim(), createdAt: t.createdAt || nowISO() }));
      return d;
    } catch (_) {
      return DEFAULT();
    }
  }

  /**
   * 一次性精简旧数据：无效标签现在由全局 ignoredTags 统一拦截，不需要给每部作品各抄一份。
   * 旧版把 96 条全局无效标签写进 2696 部作品的 excludedMeta，共 258851/258863 条冗余登记，
   * 让 library.json 凭空多出约 4.7MB。这里只删「与全局清单同字段同名」的登记；
   * 用户单独删过、且不在全局清单里的值会原样保留。改动前自动留一份 .bak。
   */
  compactExcludedMeta() {
    const byField = new Map();
    for (const t of (this.data.ignoredTags || [])) {
      const key = String(t.name || '').trim().toLowerCase();
      if (!META_FIELDS.includes(t.field) || !key) continue;
      if (!byField.has(t.field)) byField.set(t.field, new Set());
      byField.get(t.field).add(key);
    }
    if (!byField.size) return false;
    let changed = false, removed = 0, comics = 0;
    for (const c of this.data.comics || []) {
      const ex = c.excludedMeta;
      if (!ex || typeof ex !== 'object' || Array.isArray(ex)) continue;
      let touched = false;
      for (const [field, keys] of byField) {
        const arr = ex[field];
        if (!Array.isArray(arr) || !arr.length) continue;
        const next = arr.filter(x => !keys.has(String(x).trim().toLowerCase()));
        if (next.length === arr.length) continue;
        removed += arr.length - next.length;
        if (next.length) ex[field] = next; else delete ex[field];
        touched = true;
      }
      if (!Object.keys(ex).length) delete c.excludedMeta;
      if (touched) { comics++; changed = true; }
    }
    if (!changed) return false;
    try { if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, DATA_FILE + '.excluded-compact.bak'); } catch (_) {}
    console.log(`[IceDay] 已精简 ${comics} 部作品里 ${removed} 条重复的无效标签登记（全局清单已覆盖，原文件见 .excluded-compact.bak）`);
    return true;
  }

  /** 立即落盘（唯一真正写磁盘的入口），并推进数据版本号使派生缓存失效。 */
  save() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    this._dirty = false;
    this._rev++;
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
  }

  /**
   * 延迟合并写盘：只标记脏数据，delay 毫秒内的多次调用合并为一次 save。
   * 用于阅读进度这类高频、可容忍秒级延迟的写入；关键数据仍走 save() 立即落盘。
   */
  saveSoon(delay = 1200) {
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => { this._saveTimer = null; if (this._dirty) this.save(); }, delay);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  /** 有未落盘改动时立即写入（退出/关闭阅读器前调用，保证进度不丢）。 */
  flushSave() {
    if (this._dirty || this._saveTimer) this.save();
  }

  get revision() { return this._rev; }

  get comics() { return this.data.comics; }
  get folders() { return this.data.folders; }
  get shelfTags() { return this.data.shelfTags; }
  get collections() { return this.data.collections; }
  get bookmarks() { return this.data.bookmarks; }
  get settings() { return this.data.settings; }

  /**
   * 按 id 取作品。列表/合集并集/批量抓取里这是最高频的查找（单次搜索可达数千次），
   * 线性 find 会让耗时随库规模线性增长。这里用惰性 Map 索引：数组被整体替换（filter 赋值）
   * 或长度变化（push/splice）时自动重建，其余情况直接命中。元素字段被原地修改不影响索引
   * （索引存的是对象引用，改的是同一对象）。
   */
  comic(id) {
    const arr = this.data.comics;
    if (!this._idIndex || this._idIndexArr !== arr || this._idIndexLen !== arr.length) {
      const m = new Map();
      for (const c of arr) if (!m.has(c.id)) m.set(c.id, c);
      this._idIndex = m; this._idIndexArr = arr; this._idIndexLen = arr.length;
    }
    return this._idIndex.get(id);
  }

  /**
   * 合集的标签/作者/登场人物/作品全部继承自它包含的每一部作品（并集，去重保序）。
   * 读时派生：成员的元数据后续更新、加入或移出，合集的标签立刻跟着变，不需要回写磁盘。
   * 普通作品原样返回同一个对象（零拷贝），只有合集会拿到一份派生副本。
   */
  withBundleTags(c) {
    if (!c || !c.isBundle || !Array.isArray(c.bundleIds)) return c;
    const out = Object.assign({}, c);
    for (const k of ['tags', 'authors', 'characters', 'works']) {
      const seen = new Set(), arr = [];
      for (const id of c.bundleIds) {
        const m = this.comic(id);
        for (const v of (m && Array.isArray(m[k]) ? m[k] : [])) {
          const key = String(v).trim().toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key); arr.push(v);
        }
      }
      out[k] = arr;
    }
    // 合集自动带「合集」标签：标签云、详情标签栏、标签筛选都能一次找出所有合集。
    // 只在读时派生，不写回磁盘——成员增删后仍由并集实时维护。
    if (!(out.tags || []).some(t => String(t).trim().toLowerCase() === '合集')) {
      out.tags = ['合集', ...(out.tags || [])];
    }
    return out;
  }

  upsertComic(comic) {
    const i = this.data.comics.findIndex(c => c.id === comic.id);
    if (i >= 0) { this.data.comics[i] = Object.assign({}, this.data.comics[i], comic); this._idIndex = null; }
    else this.data.comics.push(comic);
    this.save();
    return this.comic(comic.id);
  }

  get ignoredTags() { return this.data.ignoredTags || []; }

  /** 无效标签按字段精确匹配（去空格、忽略大小写）。 */
  isIgnoredTag(field, name) {
    const key = String(name == null ? '' : name).trim().toLowerCase();
    if (!key) return false;
    return this.ignoredTags.some(t => t.field === field && String(t.name == null ? '' : t.name).trim().toLowerCase() === key);
  }

  /** 过滤掉某字段里的无效标签，保留原写法；不修改传入数组。 */
  stripIgnored(field, values) {
    return (Array.isArray(values) ? values : []).filter(v => !this.isIgnoredTag(field, v));
  }

  /**
   * 单部作品过一遍无效标签库：命中就删。是否允许写回由全局 ignoredTags 决定
   * （applyMetadata / 手工添加 / suggestTags 都会查它），不再逐部登记 excludedMeta。
   * 批量重抓时每抓完一部就调一次，代价只和这部作品的字段有关，不必等收尾再全库扫一遍。
   * @returns {number} 实际删掉的条目数
   */
  stripIgnoredFrom(comic) {
    if (!comic) return 0;
    const byField = new Map();
    for (const t of this.ignoredTags) {
      const key = String(t.name || '').trim().toLowerCase();
      if (!META_FIELDS.includes(t.field) || !key) continue;
      if (!byField.has(t.field)) byField.set(t.field, new Set());
      byField.get(t.field).add(key);
    }
    if (!byField.size) return 0;
    let removed = 0;
    for (const [field, keys] of byField) {
      const arr = comic[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      const drop = arr.filter(x => keys.has(String(x).trim().toLowerCase()));
      if (!drop.length) continue;
      comic[field] = arr.filter(x => !keys.has(String(x).trim().toLowerCase()));
      removed += drop.length;
      // 全局无效标签由 ignoredTags 统一拦截（suggestTags / 手工添加 / 每次抓取都查它），
      // 这里不再往每部作品重复登记 excludedMeta。excludedMeta 只保留「这一部手动删过的值」：
      // 旧逻辑给全库每部作品各抄一份全局清单，25 万条、约 4.8MB，是 library.json 膨胀的主因。
    }
    if (byField.has('tags')) {
      const keys = byField.get('tags');
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => !keys.has(String(t).trim().toLowerCase()));
    }
    return removed;
  }

  /**
   * 把一个标签加入无效标签库，并立刻从全库对应字段里清掉。
   * 匹配规则：同字段内 trim + 不区分大小写精确相等（不做包含匹配，避免误删正常标签）。
   * 之后自动抓取不会再写回来（由 ignoredTags 拦截，不再逐部登记 excludedMeta）。
   * @returns {{comics:number, removed:number}} 受影响作品数 / 实际删掉的条目数
   */
  purgeIgnoredTag(field, name) {
    if (!META_FIELDS.includes(field)) return { comics: 0, removed: 0 };
    const key = String(name || '').trim().toLowerCase();
    if (!key) return { comics: 0, removed: 0 };
    let comics = 0, removed = 0;
    for (const c of this.data.comics) {
      // 不逐部作品登记 excludedMeta：全局清单 ignoredTags 已经保证以后抓不回来，
      // 逐部抄一份只会让数据文件随「作品数 × 无效标签数」膨胀。
      const arr = c[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      const drop = arr.filter(x => String(x).trim().toLowerCase() === key);
      if (!drop.length) continue;
      c[field] = arr.filter(x => String(x).trim().toLowerCase() !== key);
      comics++; removed += drop.length;
    }
    // 自建标签栏也不能再留着这个标签。
    if (field === 'tags') {
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => String(t).trim().toLowerCase() !== key);
    }
    return { comics, removed };
  }

  /** 按当前无效标签库把全库重新扫一遍（添加新书库 / 批量抓取后调用，保证不留残渣）。
   *  单次遍历同时处理所有黑名单条目：按字段归组后逐部比对，避免「每条黑名单扫一遍全库」。 */
  purgeIgnoredAll() {
    const byField = new Map();
    for (const t of this.ignoredTags) {
      const key = String(t.name || '').trim().toLowerCase();
      if (!META_FIELDS.includes(t.field) || !key) continue;
      if (!byField.has(t.field)) byField.set(t.field, new Set());
      byField.get(t.field).add(key);
    }
    if (!byField.size) return { comics: 0, removed: 0 };
    let comics = 0, removed = 0;
    for (const c of this.data.comics) {
      let touched = false;
      for (const [field, keys] of byField) {
        // 只删标签，不再全库登记排除（全局 ignoredTags 已覆盖，逐部登记纯属冗余）。
        const arr = c[field];
        if (Array.isArray(arr) && arr.length) {
          const drop = arr.filter(x => keys.has(String(x).trim().toLowerCase()));
          if (drop.length) {
            c[field] = arr.filter(x => !keys.has(String(x).trim().toLowerCase()));
            removed += drop.length; touched = true;
          }
        }
      }
      if (touched) comics++;
    }
    if (byField.has('tags')) {
      const keys = byField.get('tags');
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => !keys.has(String(t).trim().toLowerCase()));
    }
    return { comics, removed };
  }

  /**
   * 一键改名：把指定字段里命中 from 列表的标签统一改成 to，并在每部作品内按「不区分大小写」去重。
   * 去重时保留 to 的写法：例如作品有 NTR、NTR哈哈，把 NTR哈哈 改成 NTR，最终只剩一个 NTR。
   * 只处理真正含源标签的作品，不含的作品一律不碰。
   * @returns {{comics:number, renamed:number, deduped:number}} 受影响作品数 / 改名条目数 / 去重条数
   */
  renameTag(field, fromNames, toName) {
    if (!META_FIELDS.includes(field)) return { comics: 0, renamed: 0, deduped: 0 };
    const to = String(toName || '').trim();
    const toKey = to.toLowerCase();
    if (!to) return { comics: 0, renamed: 0, deduped: 0 };
    const fromKeys = new Set((Array.isArray(fromNames) ? fromNames : [fromNames])
      .map(x => String(x || '').trim().toLowerCase()).filter(k => k && k !== toKey));
    if (!fromKeys.size) return { comics: 0, renamed: 0, deduped: 0 };
    let comics = 0, renamed = 0, deduped = 0;
    for (const c of this.data.comics) {
      const arr = c[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      if (!arr.some(x => fromKeys.has(String(x).trim().toLowerCase()))) continue; // 没命中源标签就不碰这部
      const out = [], seen = new Set();
      for (const x of arr) {
        const key = String(x).trim().toLowerCase();
        if (fromKeys.has(key) || key === toKey) {
          // 命中源标签 → 换成 to；本来就是 to（含大小写变体）→ 统一成 to 写法。两者都参与去重。
          if (!seen.has(toKey)) { seen.add(toKey); out.push(to); }
          if (fromKeys.has(key)) renamed++;
        } else if (!seen.has(key)) {
          seen.add(key); out.push(String(x).trim());
        }
      }
      deduped += arr.length - out.length;
      if (arr.length !== out.length || arr.some((x, i) => String(x).trim() !== out[i])) { c[field] = out; comics++; }
    }
    return { comics, renamed, deduped };
  }

  /**
   * 相关标签推荐（协同过滤）：以本作「其它元字段」的值为线索，在全库找含有相同线索的作品，
   * 把它们在该字段上的值作为候选。命中线索越多的作品贡献权重越高。
   * 例：本作登场人物有 a 而原作为空 → 同样有人物 a 的作品原作多为 b → 推荐 b。
   * 本字段已有的值、无效标签、本作手动删过的值都不再推荐。
   * @returns {Array<{name:string, weight:number, count:number, via:string[]}>}
   */
  suggestTags(comicId, field, limit = 12) {
    const FIELDS = ['tags', 'authors', 'characters', 'works'];
    if (!FIELDS.includes(field)) return [];
    const self = this.comic(comicId);
    if (!self) return [];
    // 线索：其它字段的值（同字段内去重），小写便于比对，保留原写法用于说明。
    const clues = [];
    for (const f of FIELDS) {
      if (f === field) continue;
      for (const v of (Array.isArray(self[f]) ? self[f] : [])) {
        const label = String(v).trim(), key = label.toLowerCase();
        if (!key) continue;
        if (!clues.some(x => x.field === f && x.key === key)) clues.push({ field: f, key, label });
      }
    }
    if (!clues.length) return [];
    const own = new Set((Array.isArray(self[field]) ? self[field] : []).map(x => String(x).trim().toLowerCase()).filter(Boolean));
    for (const t of this.ignoredTags) if (t.field === field) own.add(String(t.name).trim().toLowerCase());
    for (const x of (self.excludedMeta?.[field] || [])) own.add(String(x).trim().toLowerCase());

    const found = new Map();
    for (const o of this.data.comics) {
      if (o === self || o.id === self.id) continue;
      const target = Array.isArray(o[field]) ? o[field] : [];
      if (!target.length) continue;
      const hit = [];
      for (const clue of clues) {
        const arr = Array.isArray(o[clue.field]) ? o[clue.field] : [];
        if (arr.some(x => String(x).trim().toLowerCase() === clue.key)) hit.push(clue);
      }
      if (!hit.length) continue;
      const once = new Set();
      for (const v of target) {
        const name = String(v).trim(), key = name.toLowerCase();
        if (!key || own.has(key) || once.has(key)) continue;
        once.add(key);
        let e = found.get(key);
        if (!e) { e = { name, weight: 0, count: 0, via: new Set() }; found.set(key, e); }
        e.weight += hit.length;
        e.count += 1;
        for (const h of hit) e.via.add(h.label);
      }
    }
    return [...found.values()]
      .map(e => ({ name: e.name, weight: e.weight, count: e.count, via: [...e.via].slice(0, 3) }))
      .sort((a, b) => b.weight - a.weight || b.count - a.count || String(a.name ?? '').localeCompare(String(b.name ?? '')))
      .slice(0, Math.max(1, Math.min(30, Number(limit) || 12)));
  }

  /** 从无效标签库移除一条（只解除限制）；顺带清掉旧版残留的同名 excludedMeta 登记，下次抓取才能重新写回。 */
  releaseIgnoredTag(field, name) {
    const key = String(name || '').trim().toLowerCase();
    const before = this.ignoredTags.length;
    this.data.ignoredTags = this.ignoredTags.filter(t => !(t.field === field && String(t.name).trim().toLowerCase() === key));
    if (!META_FIELDS.includes(field) || !key) return before !== this.ignoredTags.length;
    for (const c of this.data.comics) {
      const ex = c.excludedMeta?.[field];
      if (!Array.isArray(ex) || !ex.length) continue;
      const next = ex.filter(x => String(x).trim().toLowerCase() !== key);
      if (next.length === ex.length) continue;
      if (next.length) c.excludedMeta[field] = next;
      else {
        delete c.excludedMeta[field];
        if (!Object.keys(c.excludedMeta).length) delete c.excludedMeta;
      }
    }
    return before !== this.ignoredTags.length;
  }

  /** 删除合集/作品后的自愈：
   *  1) 被删的若是合集本身，先释放它的全部成员（清 inBundleId），否则成员会留下
   *     一个指向不存在合集的 inBundleId，从书库/首页/统计里永久消失。
   *  2) 被删的若是普通作品，从所属合集的分册清单里摘掉，避免留下失效分册；
   *     只剩 0/1 部时合集失去意义，自动解散并把剩余那部放回书库。 */
  detachBundleMembers(ids) {
    const set = new Set(ids.map(String));
    let changed = false;
    // 1) 删除合集本身：先解放其成员。
    for (const c of this.data.comics) {
      if (!c.isBundle || !set.has(String(c.id))) continue;
      for (const id of (Array.isArray(c.bundleIds) ? c.bundleIds : [])) {
        const m = this.comic(id);
        if (m && m.inBundleId === c.id) { delete m.inBundleId; changed = true; }
      }
    }
    // 2) 删除普通作品：从各合集分册里摘掉。
    for (const c of this.data.comics) {
      if (!c.isBundle || !Array.isArray(c.bundleIds)) continue;
      const next = c.bundleIds.filter(id => !set.has(id));
      if (next.length === c.bundleIds.length) continue;
      c.bundleIds = next;
      changed = true;
      // 只剩 0/1 部时合集失去意义，直接解散，剩余那部也回到书库。
      if (next.length < 2) {
        for (const id of next) { const m = this.comic(id); if (m && m.inBundleId === c.id) delete m.inBundleId; }
        this.data.comics = this.data.comics.filter(x => x.id !== c.id);
      }
    }
    return changed;
  }

  removeComic(id) {
    const before = this.data.comics.length;
    const detached = this.detachBundleMembers([id]);
    this.data.comics = this.data.comics.filter(c => c.id !== id);
    if (this.data.comics.length !== before || detached) this.save();
    return before - this.data.comics.length;
  }

  removeComics(ids) {
    const set = new Set(ids.map(String));
    const detached = this.detachBundleMembers(ids);
    const before = this.data.comics.length;
    this.data.comics = this.data.comics.filter(c => !set.has(c.id));
    const removed = before - this.data.comics.length;
    if (removed || detached) this.save();
    return removed;
  }

  addFolder(p) {
    if (!this.data.folders.some(f => f.path.toLowerCase() === p.toLowerCase())) {
      this.data.folders.push({ path: p, addedAt: nowISO() });
      this.save();
    }
  }

  /**
   * 按前端给出的完整路径顺序重排书库（左侧导航拖拽排序用）。
   * 必须是「当前书库集合的完整排列」：数量一致、无重复、不缺项，否则拒绝，
   * 避免前端漏传导致书库被误删。顺序即 data.folders 数组顺序。
   */
  reorderFolders(paths) {
    const norm = p => String(p || '').toLowerCase();
    const cur = this.data.folders;
    const wanted = (paths || []).map(norm);
    const current = cur.map(f => norm(f.path));
    if (wanted.length !== current.length || new Set(wanted).size !== current.length) return false;
    if (current.some(p => !wanted.includes(p))) return false;
    const byPath = new Map(cur.map(f => [norm(f.path), f]));
    this.data.folders = wanted.map(p => byPath.get(p));
    this.save();
    return true;
  }

  /** 按路径取书库条目（Windows 大小写不敏感）。 */
  folderByPath(p) {
    const key = String(p || '').toLowerCase();
    return this.data.folders.find(f => f.path.toLowerCase() === key) || null;
  }

  /**
   * 按前端给出的完整「路径 + 层级」列表重排/升级书库导航。
   * 层级：1 = 左侧一级导航项，2 = 「本地库」下的二级项（默认）。
   * 必须覆盖当前全部书库且不重复，避免前端漏传导致书库丢失。
   */
  setFolderTree(items) {
    const norm = p => String(p || '').toLowerCase();
    const cur = this.data.folders;
    if (!Array.isArray(items) || items.length !== cur.length) return false;
    const paths = items.map(x => norm(x && x.path));
    if (new Set(paths).size !== cur.length) return false;
    if (cur.some(f => !paths.includes(norm(f.path)))) return false;
    if (items.some(x => ![1, 2].includes(Number(x && x.level)))) return false;
    const byPath = new Map(cur.map(f => [norm(f.path), f]));
    this.data.folders = items.map(x => {
      const f = byPath.get(norm(x.path));
      f.level = Number(x.level) === 1 ? 1 : 2;
      return f;
    });
    this.save();
    return true;
  }

  /** 只改导航层级，不改顺序。 */
  setFolderLevel(p, level) {
    const f = this.folderByPath(p);
    if (!f) throw new Error('书库不存在');
    f.level = Number(level) === 1 ? 1 : 2;
    this.save();
    return f;
  }

  /**
   * 重命名书库在软件里的显示名：只改内存数据里的 name 字段，
   * 绝不动磁盘文件夹真实名称、也不改任何作品路径。
   */
  renameFolderDisplay(p, name) {
    const f = this.folderByPath(p);
    if (!f) throw new Error('书库不存在');
    const n = String(name || '').trim();
    if (!n) throw new Error('显示名称不能为空');
    if (n.length > 40) throw new Error('显示名称不能超过 40 个字符');
    f.name = n;
    this.save();
    return f;
  }

  /**
   * 书库文件夹被整体移动到别处后，批量更新书库根路径与所有作品里指向它的路径。
   * 只在磁盘移动成功后调用；章节是 {name,start,count} 结构，不含路径，无需处理。
   */
  relocateFolder(oldPath, newPath) {
    const f = this.folderByPath(oldPath);
    if (!f) throw new Error('书库不存在');
    const oldKey = String(oldPath).toLowerCase();
    const rep = p => {
      if (!p || typeof p !== 'string') return p;
      const k = p.toLowerCase();
      if (k === oldKey) return newPath;
      if (k.startsWith(oldKey + '\\') || k.startsWith(oldKey + '/')) return newPath + p.slice(oldPath.length);
      return p;
    };
    f.path = newPath;
    let comics = 0;
    for (const c of this.data.comics) {
      let hit = false;
      for (const key of ['path', 'folderPath', 'cover', 'folderRoot', 'originalPath', 'recycledPath']) {
        if (!c[key]) continue;
        const next = rep(c[key]);
        if (next !== c[key]) hit = true;
        c[key] = next;
      }
      if (hit) comics++;
    }
    this.save();
    return { folder: f, comics };
  }

  collection(id) { return this.data.collections.find(c => c.id === id); }
  addCollection(name) {
    const n = String(name || '').trim();
    if (!n) throw new Error('收藏夹名称不能为空');
    if (this.data.collections.some(c => c.name.toLowerCase() === n.toLowerCase())) throw new Error('已存在同名收藏夹');
    const c = { id: idFrom('collection:' + n + ':' + nowISO() + Math.random()), name: n, createdAt: nowISO() };
    this.data.collections.push(c);
    this.save();
    return c;
  }
  renameCollection(id, name) {
    const c = this.collection(id);
    if (!c || c.builtin) throw new Error('该收藏夹不能重命名');
    const n = String(name || '').trim();
    if (!n) throw new Error('收藏夹名称不能为空');
    if (this.data.collections.some(x => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error('已存在同名收藏夹');
    c.name = n; this.save(); return c;
  }
  /** 删除自建收藏夹：其中的收藏作品移回默认收藏夹。 */
  removeCollection(id) {
    const c = this.collection(id);
    if (!c || c.builtin) throw new Error('默认收藏夹不能删除');
    let movedBack = 0;
    for (const x of this.data.comics) if (x.favorite && x.collectionId === id) { x.collectionId = 'default'; movedBack++; }
    this.data.collections = this.data.collections.filter(x => x.id !== id);
    this.save();
    return movedBack;
  }

  addShelfTag(tag) {
    if (this.isIgnoredTag('tags', tag)) return;
    if (!this.data.shelfTags.some(t => t.toLowerCase() === tag.toLowerCase())) {
      this.data.shelfTags.push(tag);
      this.save();
    }
  }

  removeShelfTag(tag) {
    this.data.shelfTags = this.data.shelfTags.filter(t => t.toLowerCase() !== tag.toLowerCase());
    this.save();
  }

  /** 四类元数据的去重视图（按版本号缓存）：分类标签 / 作者 / 登场人物 / 原作。
   *  标签库按字段切换时用；无效标签在任何字段都不进入候选。 */
  facets() {
    if (this._facetsCache && this._facetsRev === this._rev) return this._facetsCache;
    const buckets = { tags: new Map(), authors: new Map(), characters: new Map(), works: new Map() };
    for (const c of this.data.comics) {
      if (c.lost || c.inBundleId || c.inFailed) continue; // 失联/合集成员/失败件不计入标签云
      // 合集的标签是成员并集，标签云与筛选要按继承后的结果计数。
      const cc = this.withBundleTags(c);
      for (const field of Object.keys(buckets)) {
        for (const v of cc[field] || []) {
          if (this.isIgnoredTag(field, v)) continue;
          const map = buckets[field];
          map.set(v, (map.get(v) || 0) + 1);
        }
      }
    }
    const sorted = map => [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || String(a.name ?? '').localeCompare(String(b.name ?? '')));
    this._facetsCache = {
      tags: sorted(buckets.tags), authors: sorted(buckets.authors),
      characters: sorted(buckets.characters), works: sorted(buckets.works)
    };
    this._facetsRev = this._rev;
    return this._facetsCache;
  }

  /** 统计聚合：多次 reduce/filter 合并为一次遍历，按版本号缓存。recycleCount 由调用层实时覆盖。 */
  stats(deleteDir) {
    if (this._statsCache && this._statsRev === this._rev) return this._statsCache;
    let comics = 0, pages = 0, favorites = 0, lost = 0, reviews = 0, rated = 0;
    for (const c of this.data.comics) {
      // 失联作品已从磁盘消失且默认隐藏：只单独计入 lost，绝不进入作品数/页数/收藏/评分等统计。
      // 有 recycledPath 的是真回收站条目，不算失联（回收站数量由 listRecycle 单独提供）。
      if (c.lost) { if (!c.recycledPath) lost++; continue; }
      if (c.inBundleId) continue; // 合集成员已整合成一部，不重复计入作品/页数/收藏/评分
      if (c.inFailed) continue;   // 抓取失败件只挂在失败栏，不算书库里的可见作品
      comics++;
      pages += c.pageCount || 0;
      if (c.favorite) favorites++;
      // 只有已发表书评的评分才算数（点与未发表的临时评分不进入统计）
      if (c.rating > 0 && (c.reviews || []).length) rated++;
      reviews += (c.reviews || []).length;
    }
    let missingFolders = 0;
    for (const f of this.data.folders) if (!fs.existsSync(f.path)) missingFolders++;
    this._statsCache = {
      comics, pages, favorites, lost, missingFolders,
      bookmarks: this.data.bookmarks.length, deleteDir, reviews, rated
    };
    this._statsRev = this._rev;
    return this._statsCache;
  }
}

module.exports = new Store();
