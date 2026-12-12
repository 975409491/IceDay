'use strict';

/** 标签归一化：忽略大小写与首尾空白；展示时仍用原始写法。 */
function tagKey(t) { return String(t == null ? '' : t).trim().toLowerCase(); }

/** 去重的分类标签，保留原文用于展示。 */
function tagList(c) {
  const seen = new Set(), out = [];
  for (const t of c.tags || []) {
    const key = tagKey(t);
    if (!key || seen.has(key)) continue;
    seen.add(key); out.push({ key, label: String(t).trim() });
  }
  return out;
}

/**
 * 基于共同分类标签推荐相似漫画。
 * 稀有标签权重更高（idf = log(1 + N/df)），避免「中国翻訳」这类通用标签刷屏；
 * 排序稳定可复现：共同标签数 → 加权分数 → 评分 → 添加时间 → id。
 * 只推荐未失联且至少有一个共同标签的作品；结果不含 target 自身。
 * @param {string[]} [overrideTags] 目标标签覆盖：合集用它自己的标签为空，改传各分册标签的并集来参与相似度。
 * @returns {Array<{comic: object, sharedCount: number, sharedTags: string[], similarity: number}>}
 */
function recommend(target, comics, overrideTags) {
  if (!target) return [];
  const pool = comics.filter(c => !c.lost);
  const keys = new Map(pool.map(c => [c.id, tagList(c)]));
  const N = pool.length;
  const df = new Map();
  for (const list of keys.values()) for (const t of list) df.set(t.key, (df.get(t.key) || 0) + 1);
  const own = overrideTags ? tagList({ tags: overrideTags }) : (keys.get(target.id) || tagList(target));
  if (!own.length) return [];
  const ownMap = new Map(own.map(t => [t.key, t.label]));

  const out = [];
  for (const c of pool) {
    if (c.id === target.id) continue;
    const shared = (keys.get(c.id) || []).filter(t => ownMap.has(t.key));
    if (!shared.length) continue;
    const similarity = shared.reduce((s, t) => s + Math.log(1 + N / (df.get(t.key) || 1)), 0);
    out.push({ comic: c, sharedCount: shared.length, sharedTags: shared.map(t => ownMap.get(t.key)), similarity });
  }
  out.sort((a, b) =>
    b.sharedCount - a.sharedCount ||
    b.similarity - a.similarity ||
    (b.comic.rating || 0) - (a.comic.rating || 0) ||
    String(b.comic.addedAt || '').localeCompare(String(a.comic.addedAt || '')) ||
    String(a.comic.id).localeCompare(String(b.comic.id)));
  return out;
}

module.exports = { recommend, tagKey, tagList };
