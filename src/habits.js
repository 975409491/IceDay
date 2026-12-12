/**
 * 阅读习惯组合表：每屏页数 × 阅读方向，共 6 种固定组合。
 * 作品只在偏离默认时存一个 habitId 指向这里，不复制完整配置，
 * 因此改默认习惯是 O(1) 全库生效，读取也是一次查表。
 */
const DIRECTIONS = [
  { id: 'ltr', name: '从左到右' },
  { id: 'rtl', name: '从右到左' },
  { id: 'down', name: '向下阅读' }
];
const PAGE_MODES = [
  { id: '1', pages: 1, name: '单页' },
  { id: '2', pages: 2, name: '双页' }
];
const HABITS = PAGE_MODES.flatMap(pm => DIRECTIONS.map(d => ({
  id: pm.id + '-' + d.id,
  pages: pm.pages,
  direction: d.id,
  name: pm.name + ' · ' + d.name
})));
const HABIT_IDS = new Set(HABITS.map(h => h.id));
const DEFAULT_HABIT_ID = '1-ltr';

module.exports = { HABITS, HABIT_IDS, DEFAULT_HABIT_ID, DIRECTIONS, PAGE_MODES };
