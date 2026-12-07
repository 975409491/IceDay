'use strict';

const fs = require('fs');
const path = require('path');
const { nowISO, idFrom } = require('./util');
const { parseFolderName } = require('./scanner');
const { DEFAULT_HABIT_ID, HABIT_IDS } = require('./habits');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'library.json');

const DEFAULT = () => ({
  version: 1,
  comics: [],
  folders: [],       // 已添加的书库根目录
  collections: [{ id: 'default', name: '默认收藏夹', builtin: true }], // 收藏夹（default 为内置）
  shelfTags: [],     // 左栏用户自建的筛选标签
  readerThemes: [],  // 保存的阅读背景方案
  bookmarks: [],     // 书签：{ id, comicId, page, reason, createdAt, updatedAt }
  user: { name: '本地用户', avatar: '' },
  settings: { metadataProvider: 'local', onlineMetadata: false, perRow: 8,
    readerBg: '#1c1c1c', readerBgEnabled: false, readerThemeId: '', autoReadInterval: 5,
    autoReadHotkey: 'Ctrl+Shift+KeyA', defaultHabitId: DEFAULT_HABIT_ID },
  createdAt: nowISO()
});

class Store {
  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.data = this.load();
    let dirty = this.normalizeTitles();
    if (this.normalizeCollections()) dirty = true;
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
   * 旧版会把「_禁漫号」并进作品名（如「ハメられたがり 5_1496080」）。
   * 启动时按新约定重解析文件夹名，只修复这类记录，不动手工改过的书名或评分、书评等数据。
   */
  normalizeTitles() {
    let changed = false;
    for (const c of this.data.comics || []) {
      if (!c.folderName || c.metaSource === 'manual' || typeof c.title !== 'string') continue;
      const meta = parseFolderName(c.folderName);
      if (!meta.code || !c.title.includes('_' + meta.code)) continue;
      if (c.title !== meta.title) { c.title = meta.title; changed = true; }
      if (c.code !== meta.code) { c.code = meta.code; changed = true; }
    }
    return changed;
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      const d = Object.assign(DEFAULT(), raw);
      d.settings = Object.assign(DEFAULT().settings, raw.settings || {});
      if (!HABIT_IDS.has(d.settings.defaultHabitId)) d.settings.defaultHabitId = DEFAULT_HABIT_ID;
      if (!Array.isArray(d.readerThemes)) d.readerThemes = [];
      if (!Array.isArray(d.bookmarks)) d.bookmarks = [];
      return d;
    } catch (_) {
      return DEFAULT();
    }
  }

  save() {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
  }

  get comics() { return this.data.comics; }
  get folders() { return this.data.folders; }
  get shelfTags() { return this.data.shelfTags; }
  get collections() { return this.data.collections; }
  get bookmarks() { return this.data.bookmarks; }
  get settings() { return this.data.settings; }

  comic(id) { return this.data.comics.find(c => c.id === id); }

  upsertComic(comic) {
    const i = this.data.comics.findIndex(c => c.id === comic.id);
    if (i >= 0) this.data.comics[i] = Object.assign({}, this.data.comics[i], comic);
    else this.data.comics.push(comic);
    this.save();
    return this.comic(comic.id);
  }

  removeComic(id) {
    const before = this.data.comics.length;
    this.data.comics = this.data.comics.filter(c => c.id !== id);
    if (this.data.comics.length !== before) this.save();
    return before - this.data.comics.length;
  }

  removeComics(ids) {
    const set = new Set(ids.map(String));
    const before = this.data.comics.length;
    this.data.comics = this.data.comics.filter(c => !set.has(c.id));
    const removed = before - this.data.comics.length;
    if (removed) this.save();
    return removed;
  }

  addFolder(p) {
    if (!this.data.folders.some(f => f.path.toLowerCase() === p.toLowerCase())) {
      this.data.folders.push({ path: p, addedAt: nowISO() });
      this.save();
    }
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
    if (!this.data.shelfTags.some(t => t.toLowerCase() === tag.toLowerCase())) {
      this.data.shelfTags.push(tag);
      this.save();
    }
  }

  removeShelfTag(tag) {
    this.data.shelfTags = this.data.shelfTags.filter(t => t.toLowerCase() !== tag.toLowerCase());
    this.save();
  }

  /** All distinct tags & authors collected from comic metadata. */
  facets() {
    const tags = new Map();
    const authors = new Map();
    for (const c of this.data.comics) {
      for (const t of c.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
      for (const a of c.authors || []) authors.set(a, (authors.get(a) || 0) + 1);
    }
    return {
      tags: [...tags.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      authors: [...authors.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    };
  }
}

module.exports = new Store();
