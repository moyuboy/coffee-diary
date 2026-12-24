/* 本地偏好：独立 localStorage key，不参与账本、备份与 GitHub 同步。
   偏好不是关键数据：localStorage 不可用、内容损坏或字段非法时一律安静回退默认值，绝不抛错。
   API：
     loadPreferences() / getPreferences()            读取并按默认值补齐
     savePreferences(prefs) / updatePreferences(patch) 与现有偏好做字段级合并后尽力写回，返回合并结果
     resetPreferences()                               恢复默认值（尽力写回）
     markAchievementSeen(id) / markAchievementsSeen(ids) / hasSeenAchievement(id) / getSeenAchievements()
     createPreferencesStore({ storage })              固定存储后返回同上方法的对象（便于测试/依赖注入）
   所有函数最后一个参数都可以传入 Storage 对象、{ storage } 选项或 null（显式表示无存储）；省略时使用 window.localStorage。 */
import { PREFERENCES_KEY } from '../config.js';

export const PREFERENCES_STORAGE_KEY = PREFERENCES_KEY;

export const DEFAULT_PREFERENCES = Object.freeze({
  season: 'auto',
  cupVisual: true,
  seenAchievements: Object.freeze([]),
  lastQuoteDate: '',
  /* 只记账开关：关闭后不再渲染印章墙、不弹解锁提示、不显示今日轻提示。默认开启。 */
  gamification: true,
  /* 今日轻提示：打开页面且今天还没有记录时，在首页显示一行可永久关闭的提示。 */
  dailyNudge: true,
  /* 主题皮肤包：warm(暖纸原版) / pixel(像素咖啡屋) / lab(手冲实验室) / night(夜读咖啡) / book(旧书店) / custom(我的配色) */
  theme: 'warm',
  /* 我的配色：四组从精选色板里挑的色号 id（见 domain/themes.js 的 THEME_PALETTES）。 */
  customPalette: Object.freeze({ paper: 'cream', accent: 'ember', cup: 'cinnabar', stamp: 'cinnabar' }),
  /* 我的配色名称（最多 16 字）。 */
  customPaletteName: '我的配色',
  /* 节令限定彩蛋：最近遇到过的节令 id（用于限定收藏回看）；是否关闭节令小笺。 */
  festivalSeen: Object.freeze([]),
  festivalMuted: false
});

const MAX_SEEN_ACHIEVEMENTS = 500;
const MAX_ACHIEVEMENT_ID_LENGTH = 64;
const MAX_SEASON_LENGTH = 24;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const THEME_IDS = Object.freeze(['warm', 'pixel', 'lab', 'night', 'book', 'custom']);
const PALETTE_OPTION_IDS = Object.freeze({
  paper: Object.freeze(['cream', 'ivory', 'blush', 'mint', 'sky', 'sand']),
  accent: Object.freeze(['ember', 'camellia', 'moss', 'teal', 'plum', 'amber']),
  cup: Object.freeze(['cinnabar', 'teal', 'mustard', 'espresso', 'sage', 'slate']),
  stamp: Object.freeze(['cinnabar', 'pine', 'indigo', 'ochre', 'plum'])
});
const MAX_CUSTOM_PALETTE_NAME = 16;
const MAX_FESTIVALS_SEEN = 24;
const FESTIVAL_ID_PATTERN = /^[a-z0-9-]{1,32}$/;

export function createDefaultPreferences() {
  return {
    season: 'auto',
    cupVisual: true,
    seenAchievements: [],
    lastQuoteDate: '',
    gamification: true,
    dailyNudge: true,
    theme: 'warm',
    customPalette: { paper: 'cream', accent: 'ember', cup: 'cinnabar', stamp: 'cinnabar' },
    customPaletteName: '我的配色',
    festivalSeen: [],
    festivalMuted: false
  };
}

function sanitizeSeason(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > MAX_SEASON_LENGTH) return undefined;
  return text;
}

function sanitizeSeenAchievements(value) {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set();
  const list = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const id = entry.trim();
    if (!id || id.length > MAX_ACHIEVEMENT_ID_LENGTH || seen.has(id)) continue;
    seen.add(id);
    list.push(id);
    if (list.length >= MAX_SEEN_ACHIEVEMENTS) break;
  }
  return list;
}

/* 空字符串表示「清除今日已读」；非空则必须是 YYYY-MM-DD，其余非法值返回 undefined（读取时用默认值，更新时保留当前值）。 */
function sanitizeLastQuoteDate(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text === '') return '';
  return DATE_KEY_PATTERN.test(text) ? text : undefined;
}

function sanitizeTheme(value) {
  return typeof value === 'string' && THEME_IDS.includes(value) ? value : undefined;
}

function sanitizeCustomPalette(value, base) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const next = { ...base };
  let hasValid = false;
  for (const slot of ['paper', 'accent', 'cup', 'stamp']) {
    if (typeof value[slot] === 'string' && PALETTE_OPTION_IDS[slot].includes(value[slot])) {
      next[slot] = value[slot];
      hasValid = true;
    }
  }
  return hasValid ? next : undefined;
}

function sanitizeCustomPaletteName(value) {
  if (typeof value !== 'string') return undefined;
  let normalized = value;
  try { normalized = value.normalize('NFC'); } catch (error) { /* 保留原文 */ }
  const cleaned = normalized
    .replace(/[\u0000-\u001F\u007F-\u009F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u3164\uFFA0\uFE00-\uFE0F\uFFF9-\uFFFB]/g, '')
    .replace(/[\p{Cf}\p{M}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const text = Array.from(cleaned).slice(0, MAX_CUSTOM_PALETTE_NAME).join('').trim();
  return text || undefined;
}

function sanitizeFestivalSeen(value) {
  if (!Array.isArray(value)) return undefined;
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!FESTIVAL_ID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_FESTIVALS_SEEN) break;
  }
  return out;
}

/* 把任意对象限制成偏好结构；非法字段使用默认值。 */
export function normalizePreferences(input) {
  const result = createDefaultPreferences();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  const season = sanitizeSeason(input.season);
  if (season !== undefined) result.season = season;
  if (typeof input.cupVisual === 'boolean') result.cupVisual = input.cupVisual;
  const seen = sanitizeSeenAchievements(input.seenAchievements);
  if (seen !== undefined) result.seenAchievements = seen;
  const lastQuoteDate = sanitizeLastQuoteDate(input.lastQuoteDate);
  if (lastQuoteDate !== undefined) result.lastQuoteDate = lastQuoteDate;
  if (typeof input.gamification === 'boolean') result.gamification = input.gamification;
  if (typeof input.dailyNudge === 'boolean') result.dailyNudge = input.dailyNudge;
  const theme = sanitizeTheme(input.theme);
  if (theme !== undefined) result.theme = theme;
  const palette = sanitizeCustomPalette(input.customPalette, result.customPalette);
  if (palette !== undefined) result.customPalette = palette;
  const paletteName = sanitizeCustomPaletteName(input.customPaletteName);
  if (paletteName !== undefined) result.customPaletteName = paletteName;
  const festivalSeen = sanitizeFestivalSeen(input.festivalSeen);
  if (festivalSeen !== undefined) result.festivalSeen = festivalSeen;
  if (typeof input.festivalMuted === 'boolean') result.festivalMuted = input.festivalMuted;
  return result;
}

/* 字段级合并：patch 中缺失或非法的字段保留 base 的值。 */
function mergePreferences(base, patch) {
  const result = normalizePreferences(base);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return result;
  const season = sanitizeSeason(patch.season);
  if (season !== undefined) result.season = season;
  if (typeof patch.cupVisual === 'boolean') result.cupVisual = patch.cupVisual;
  const seen = sanitizeSeenAchievements(patch.seenAchievements);
  if (seen !== undefined) result.seenAchievements = seen;
  const lastQuoteDate = sanitizeLastQuoteDate(patch.lastQuoteDate);
  if (lastQuoteDate !== undefined) result.lastQuoteDate = lastQuoteDate;
  if (typeof patch.gamification === 'boolean') result.gamification = patch.gamification;
  if (typeof patch.dailyNudge === 'boolean') result.dailyNudge = patch.dailyNudge;
  const theme = sanitizeTheme(patch.theme);
  if (theme !== undefined) result.theme = theme;
  const palette = sanitizeCustomPalette(patch.customPalette, result.customPalette);
  if (palette !== undefined) result.customPalette = palette;
  const paletteName = sanitizeCustomPaletteName(patch.customPaletteName);
  if (paletteName !== undefined) result.customPaletteName = paletteName;
  const festivalSeen = sanitizeFestivalSeen(patch.festivalSeen);
  if (festivalSeen !== undefined) result.festivalSeen = festivalSeen;
  if (typeof patch.festivalMuted === 'boolean') result.festivalMuted = patch.festivalMuted;
  return result;
}

function defaultStorage() {
  try {
    const scope = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
    return scope && scope.localStorage ? scope.localStorage : null;
  } catch (error) {
    return null;
  }
}

function resolveStorage(input) {
  if (input === null) return null;
  if (input && typeof input === 'object' && typeof input.getItem === 'function' && typeof input.setItem === 'function') {
    return input;
  }
  if (input && typeof input === 'object' && Object.prototype.hasOwnProperty.call(input, 'storage')) {
    return resolveStorage(input.storage);
  }
  return defaultStorage();
}

/* 读取偏好：任何异常（无存储、拒绝读取、坏 JSON、非对象）都回退默认值，不写回。 */
export function loadPreferences(storageOrOptions) {
  let raw;
  try {
    const storage = resolveStorage(storageOrOptions);
    if (!storage) return createDefaultPreferences();
    raw = storage.getItem(PREFERENCES_KEY);
  } catch (error) {
    return createDefaultPreferences();
  }
  if (typeof raw !== 'string' || !raw) return createDefaultPreferences();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return createDefaultPreferences();
  }
  return normalizePreferences(parsed);
}

export const getPreferences = loadPreferences;

function writePreferences(preferences, storageOrOptions) {
  const normalized = normalizePreferences(preferences);
  const storage = resolveStorage(storageOrOptions);
  if (!storage) return false;
  try {
    storage.setItem(PREFERENCES_KEY, JSON.stringify(normalized));
    return true;
  } catch (error) {
    return false;
  }
}

/* 与现有偏好做字段级合并后尽力写回；返回合并后的偏好（写回失败也返回，不抛错）。 */
export function updatePreferences(patch, storageOrOptions) {
  const current = loadPreferences(storageOrOptions);
  const next = mergePreferences(current, patch);
  writePreferences(next, storageOrOptions);
  return next;
}

/* 与 updatePreferences 相同：partial 不会清掉其他字段；用于保存完整偏好同样安全。 */
export function savePreferences(preferences, storageOrOptions) {
  return updatePreferences(preferences, storageOrOptions);
}

export function resetPreferences(storageOrOptions) {
  const defaults = createDefaultPreferences();
  writePreferences(defaults, storageOrOptions);
  return defaults;
}

export function markAchievementSeen(id, storageOrOptions) {
  return markAchievementsSeen([id], storageOrOptions);
}

export function markAchievementsSeen(ids, storageOrOptions) {
  const incoming = sanitizeSeenAchievements(ids) || [];
  const current = loadPreferences(storageOrOptions);
  if (!incoming.length) return current;
  /* 新成就优先保留在前，避免历史已满时刚解锁的成就被 slice 截掉而每次重复弹提示。
     注意：即使合并后条数不变（如历史已满 500 条，新 ID 挤掉最旧 ID），也必须写回存储。 */
  const merged = Array.from(new Set([...incoming, ...current.seenAchievements])).slice(0, MAX_SEEN_ACHIEVEMENTS);
  if (merged.length === current.seenAchievements.length && merged.every((id, i) => id === current.seenAchievements[i])) return current;
  return updatePreferences({ seenAchievements: merged }, storageOrOptions);
}

export function getSeenAchievements(storageOrOptions) {
  return loadPreferences(storageOrOptions).seenAchievements;
}

export function hasSeenAchievement(id, storageOrOptions) {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return false;
  return loadPreferences(storageOrOptions).seenAchievements.includes(key);
}

/* 固定存储的偏好仓库：对象方法总是读写同一份存储。 */
export function createPreferencesStore(options = {}) {
  const ref = options && typeof options === 'object' && !Array.isArray(options) && typeof options.getItem !== 'function'
    ? options
    : { storage: options };
  return {
    load: () => loadPreferences(ref),
    get: () => loadPreferences(ref),
    getAll: () => loadPreferences(ref),
    update: patch => updatePreferences(patch, ref),
    set: patch => updatePreferences(patch, ref),
    save: preferences => savePreferences(preferences, ref),
    reset: () => resetPreferences(ref),
    markAchievementSeen: id => markAchievementSeen(id, ref),
    markAchievementsSeen: ids => markAchievementsSeen(ids, ref),
    hasSeenAchievement: id => hasSeenAchievement(id, ref),
    getSeenAchievements: () => getSeenAchievements(ref)
  };
}

export const preferences = createPreferencesStore();
export default preferences;
