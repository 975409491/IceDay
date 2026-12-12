'use strict';

const fs = require('fs');
const path = require('path');
const { nowISO } = require('./util');
const { parseFolderName } = require('./scanner');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'library.json');

const DEFAULT = () => ({
  version: 1,
  comics: [],
  folders: [],       // 已添加的书库根目录
  shelfTags: [],     // 左栏用户自建的筛选标签
  user: { name: '本地用户', avatar: '' },
  settings: { metadataProvider: 'local', onlineMetadata: false, perRow: 8 },
  createdAt: nowISO()
});

class Store {
  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.data = this.load();
    if (this.normalizeTitles()) this.save();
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
      return Object.assign(DEFAULT(), raw);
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
