/* 咖啡印章成就墙 · 纯领域规则
   - 只依赖 domain/format.js；不碰 DOM、localStorage、fetch，不写数据库。
   - 所有印章都由账本记录实时推导，不往记录里写任何字段；「已提示」状态由 UI 通过本地偏好保存。
   - 日期与时段一律按北京时间（getDateParts 内部使用 Asia/Shanghai 时区）。
   - 对空账本、损坏/缺字段的旧记录、数量或金额异常保持确定且不抛错。

   规则口径：
   首杯            账本中至少有 1 杯（item.quantity 汇总 >= 1）
   连记 3/7/14/30  有记录的自然日（北京时间去重）里最长的连续天数
   同日冰火        某个北京时间自然日里，既有 temperature=热 又有 temperature=冰 的记录
   单月十杯        同一个北京时间自然月里，item.quantity 汇总最大的一月 >= 10
   省下 ¥50 / ¥100 totals.discount 累计（分）>= 5000 / 10000；负值、非数字按 0 计
   集齐 5 个品牌   去重后的非空品牌数 >= 5；排除「自记咖啡」「未知品牌」等占位值；
                   同品牌写法归一：去掉末尾通用业态后缀（咖啡/咖啡店/咖啡馆/咖啡厅/咖啡屋/咖啡吧/咖啡公司/
                   珈琲/coffee/cafe/café/caffè/coffee shop/coffee house/coffee store/coffee bar 等），
                   只剥末尾、可连续剥，名称中间词与 Roasters/Project/Bean 等非通用后缀保留
   深夜续命（隐藏） 至少 1 条记录的下单时间落在北京时间 22:00–04:59
   同口味三连（隐藏） 同一品名（归一化：NFKC → 去掉所有空白 → 小写）连续 3 个自然日出现
*/

import { getDateParts, toCents } from './format.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const HIDDEN_LABEL = '？？？';

/* 这些不是真实品牌：手动记录/识图缺失时的占位值，不计入「集齐品牌」。 */
const PLACEHOLDER_BRANDS = new Set([
  '', '自记咖啡', '未知品牌', '未知', '无品牌', '其他', '其他品牌',
  'unknown', 'none', 'null', 'undefined', 'n/a', '-', '—', '/'
]);

/* 12 枚印章的静态元数据（顺序即展示顺序）；冻结防止调用方误改规则。 */
const ACHIEVEMENT_DEFS = [
  {
    id: 'first-cup', name: '首杯开张', icon: '首', mark: '首杯',
    tier: 'bronze', category: 'milestone', hidden: false, target: 1, unit: '杯',
    description: '记录第 1 杯咖啡'
  },
  {
    id: 'streak-3', name: '连记 3 天', icon: '三', mark: '连记',
    tier: 'bronze', category: 'streak', hidden: false, target: 3, unit: '天',
    description: '连续 3 天有记录'
  },
  {
    id: 'streak-7', name: '连记 7 天', icon: '七', mark: '连记',
    tier: 'silver', category: 'streak', hidden: false, target: 7, unit: '天',
    description: '连续 7 天有记录'
  },
  {
    id: 'streak-14', name: '连记 14 天', icon: '恒', mark: '连记',
    tier: 'gold', category: 'streak', hidden: false, target: 14, unit: '天',
    description: '连续 14 天有记录'
  },
  {
    id: 'streak-30', name: '连记 30 天', icon: '卅', mark: '连记',
    tier: 'gold', category: 'streak', hidden: false, target: 30, unit: '天',
    description: '连续 30 天有记录'
  },
  {
    id: 'ice-fire', name: '同日冰火', icon: '冰', mark: '同日',
    tier: 'silver', category: 'moment', hidden: false, target: 2, unit: '种',
    description: '同一天既有热饮也有冰饮'
  },
  {
    id: 'monthly-ten', name: '单月十杯', icon: '拾', mark: '单月',
    tier: 'silver', category: 'monthly', hidden: false, target: 10, unit: '杯',
    description: '单个自然月累计 10 杯'
  },
  {
    id: 'saved-50', name: '省下 ¥50', icon: '省', mark: '¥50',
    tier: 'silver', category: 'savings', hidden: false, target: 50, unit: '元',
    description: '累计优惠满 ¥50'
  },
  {
    id: 'saved-100', name: '省下 ¥100', icon: '惠', mark: '¥100',
    tier: 'gold', category: 'savings', hidden: false, target: 100, unit: '元',
    description: '累计优惠满 ¥100'
  },
  {
    id: 'five-brands', name: '集齐五牌', icon: '集', mark: '品牌',
    tier: 'bronze', category: 'brands', hidden: false, target: 5, unit: '个',
    description: '累计记录 5 个不同品牌'
  },
  {
    id: 'night-owl', name: '深夜续命', icon: '夜', mark: '深夜',
    tier: 'secret', category: 'secret', hidden: true, target: 1, unit: '次',
    description: '在北京时间 22:00–05:00 下过单',
    hint: '线索：夜深之后的一杯'
  },
  {
    id: 'same-flavor-3', name: '同口味三连', icon: '专', mark: '三连',
    tier: 'secret', category: 'secret', hidden: true, target: 3, unit: '天',
    description: '连续 3 天点同一款咖啡',
    hint: '线索：连续三天相同的选择'
  }
];

export const ACHIEVEMENTS = Object.freeze(
  ACHIEVEMENT_DEFS.map(def => Object.freeze({ ...def, hint: def.hint || '' }))
);

/* ---------- 小工具 ---------- */

function safeToCents(value) {
  try {
    const cents = toCents(value);
    return Number.isFinite(cents) ? cents : 0;
  } catch (error) {
    return 0;
  }
}

function compactUnicode(value) {
  const text = String(value);
  try {
    return text.normalize('NFKC');
  } catch (error) {
    return text;
  }
}

/* 品牌归一化：
   1) NFKC 全半角统一 → 小写 → 折叠空白 / 去掉首尾句读；
   2) 只从【末尾】剥掉通用业态后缀，可连续剥多层，直到没有后缀为止：
      中文：咖啡店 / 咖啡馆 / 咖啡厅 / 咖啡屋 / 咖啡吧 / 咖啡公司 / 咖啡（以及 珈琲店 / 珈琲）
      英文：coffee shop / coffee house / coffee store / coffee bar（含连写、连字符）、
            coffeehouse / coffeeshop、coffee、cafe / café / caffe / caffè
      于是「瑞幸 / 瑞幸咖啡 / 瑞幸咖啡店」「星巴克 / 星巴克咖啡」「Manner / Manner Coffee / Manner Cafe」
      都归到同一个键；而「Manner Coffee Roasters」「Coffee Bean」「Café de Flore」等
      后缀不是通用业态词的正常名称保持原样，不会被误合并。
   3) 剥完为空（如「咖啡」「Coffee」「Cafe」这类纯通用词）或落入占位词（如「未知咖啡」→「未知」）
      的，不计入品牌数。
   注意：不做跨语言别名映射（星巴克 与 Starbucks 仍是两个键），也不删名称中间的词。 */
const BRAND_TRAILING_PUNCT = /[\s.。，,、;；:：!！?？~～·•・_\-]+$/u;
const BRAND_SUFFIX = /(?:\s*(?:咖啡店|咖啡馆|咖啡厅|咖啡屋|咖啡吧|咖啡公司|珈琲店|珈琲|咖啡)|\s*(?:coffee[\s-]*(?:shop|house|store|bar)|coffeehouse|coffeeshop|coffee|café|cafe|caffè|caffe))$/u;

function stripBrandSuffix(input) {
  let key = input;
  for (let round = 0; round < 8; round += 1) {
    const trimmed = key.replace(BRAND_TRAILING_PUNCT, '').trim();
    if (!trimmed) return '';
    const stripped = trimmed.replace(BRAND_SUFFIX, '').replace(BRAND_TRAILING_PUNCT, '').trim();
    if (stripped === trimmed) return trimmed;
    if (!stripped) return '';
    key = stripped;
  }
  return key;
}

function normalizeBrandKey(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = compactUnicode(value).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!text || PLACEHOLDER_BRANDS.has(text)) return '';
  const key = stripBrandSuffix(text);
  if (!key || PLACEHOLDER_BRANDS.has(key)) return '';
  return key;
}

/* 品名归一化键：NFKC → 去掉所有空白（含全角空格）→ 小写；空名返回空串。 */
function normalizeFlavorKey(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return compactUnicode(value).replace(/[\s\u3000]+/g, '').toLowerCase();
}

/* 北京时间日期拆解；无效/缺失 orderedAt 返回 null。 */
function dateInfoOf(record) {
  try {
    const raw = record && record.orderedAt;
    /* 注意 new Date(null)/new Date('') 会被当成 1970 年，缺失的下单时间必须显式排除。 */
    if (raw == null) return null;
    const isDate = Object.prototype.toString.call(raw) === '[object Date]';
    if (typeof raw === 'string') {
      if (!raw.trim()) return null;
    } else if (typeof raw === 'number') {
      if (!(Number.isFinite(raw) && raw > 0)) return null;
    } else if (!isDate) {
      /* 数组、对象、布尔等会被 new Date() 误读成 1970 年，一律视为没有下单时间。 */
      return null;
    }
    const parts = getDateParts(raw);
    if (!parts) return null;
    const year = String(parts.year);
    const month = String(parts.month).padStart(2, '0');
    const day = String(parts.day).padStart(2, '0');
    const hour = Number(parts.hour);
    return {
      dayKey: `${year}-${month}-${day}`,
      monthKey: `${year}-${month}`,
      hour: Number.isFinite(hour) ? hour : -1
    };
  } catch (error) {
    return null;
  }
}

/* 22:00–04:59 的深夜时段（按小时判定，22–23 点与 0–4 点整点内均符合）。 */
function isLateNightHour(hour) {
  return Number.isFinite(hour) && (hour >= 22 || hour <= 4) && hour >= 0;
}

/* YYYY-MM-DD → 自 1970-01-01 起的天数（用 UTC 计算，避免夏令时/本机时区干扰）。 */
function dayNumberOf(dayKey) {
  const [year, month, day] = String(dayKey).split('-').map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
}

/* 一组日期键里最长的连续自然日天数；空集合为 0。 */
function longestConsecutive(dayKeys) {
  const numbers = Array.from(dayNumberSet(dayKeys)).sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  let previous = null;
  for (const number of numbers) {
    run = previous !== null && number === previous + 1 ? run + 1 : 1;
    if (run > best) best = run;
    previous = number;
  }
  return best;
}

/* 日期键集合 → 去重后的「自 1970-01-01 起的天数」集合。 */
function dayNumberSet(dayKeys) {
  const numbers = new Set();
  for (const dayKey of dayKeys) {
    const number = dayNumberOf(dayKey);
    if (Number.isFinite(number)) numbers.add(number);
  }
  return numbers;
}

/* 北京时间「今天」的天数；无法解析 now 时返回 null（此时当前连记按 0 处理）。 */
function todayDayNumber(now) {
  try {
    const parts = getDateParts(now);
    if (!parts) return null;
    const month = String(parts.month).padStart(2, '0');
    const day = String(parts.day).padStart(2, '0');
    return dayNumberOf(`${parts.year}-${month}-${day}`);
  } catch (error) {
    return null;
  }
}

/* 当前连续天数：以今天或昨天为终点向前数连续自然日；今天与昨天都没有记录则为 0。 */
function currentConsecutive(dayNumbers, todayNumber) {
  if (!dayNumbers || dayNumbers.size === 0) return 0;
  if (!Number.isFinite(todayNumber)) return 0;
  let end = null;
  if (dayNumbers.has(todayNumber)) end = todayNumber;
  else if (dayNumbers.has(todayNumber - 1)) end = todayNumber - 1;
  if (end === null) return 0;
  let run = 0;
  while (run < dayNumbers.size && dayNumbers.has(end - run)) run += 1;
  return run;
}

function clampProgress(value, target) {
  const limit = Number(target);
  const raw = Number(value);
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, limit);
}

/* ---------- 统计 ---------- */

function analyzeRecords(records, now) {
  const list = Array.isArray(records) ? records : [];
  let cups = 0;
  let savedCents = 0;
  let nightOrders = 0;
  const recordDays = new Set();
  const monthCups = new Map();
  const brands = new Set();
  const hotDays = new Set();
  const icedDays = new Set();
  const flavorDays = new Map();

  for (const record of list) {
    if (!record || typeof record !== 'object') continue;
    const item = record.item && typeof record.item === 'object' ? record.item : null;

    /* 数量：只接受正的有限数字；缺失/非法/负数按 0 杯计。 */
    let quantity = 0;
    if (item && typeof item.quantity !== 'boolean') {
      const rawQuantity = Number(item.quantity);
      if (Number.isFinite(rawQuantity) && rawQuantity > 0) quantity = rawQuantity;
    }
    cups += quantity;

    /* 优惠：按分累加；负数、NaN、缺失都按 0，不冲减已经省下的钱。 */
    const discountCents = safeToCents(record.totals && record.totals.discount);
    if (discountCents > 0) savedCents += discountCents;

    /* 品牌：去重非空；占位值不计。 */
    const brandKey = normalizeBrandKey(record.brand);
    if (brandKey) brands.add(brandKey);

    const dateInfo = dateInfoOf(record);
    if (!dateInfo) continue;

    recordDays.add(dateInfo.dayKey);
    if (isLateNightHour(dateInfo.hour)) nightOrders += 1;
    if (quantity > 0) {
      monthCups.set(dateInfo.monthKey, (monthCups.get(dateInfo.monthKey) || 0) + quantity);
    }

    if (!item) continue;
    const temperature = String(item.temperature == null ? '' : item.temperature).trim();
    if (temperature === '热') hotDays.add(dateInfo.dayKey);
    else if (temperature === '冰') icedDays.add(dateInfo.dayKey);

    const flavorKey = normalizeFlavorKey(item.name);
    if (flavorKey) {
      let days = flavorDays.get(flavorKey);
      if (!days) {
        days = new Set();
        flavorDays.set(flavorKey, days);
      }
      days.add(dateInfo.dayKey);
    }
  }

  const dayNumbers = dayNumberSet(recordDays);
  const longestStreak = longestConsecutive(recordDays);
  const totalDays = recordDays.size;
  const currentStreak = currentConsecutive(dayNumbers, todayDayNumber(now));
  let bestMonthCups = 0;
  for (const value of monthCups.values()) {
    if (value > bestMonthCups) bestMonthCups = value;
  }

  let bothOnSameDay = false;
  for (const day of hotDays) {
    if (icedDays.has(day)) {
      bothOnSameDay = true;
      break;
    }
  }
  const iceFireProgress = bothOnSameDay ? 2 : (hotDays.size > 0 || icedDays.size > 0 ? 1 : 0);

  let longestSameFlavor = 0;
  for (const days of flavorDays.values()) {
    const run = longestConsecutive(days);
    if (run > longestSameFlavor) longestSameFlavor = run;
  }

  return {
    cups,
    savedCents,
    nightOrders,
    longestStreak,
    totalDays,
    currentStreak,
    bestMonthCups,
    brandCount: brands.size,
    iceFireProgress,
    longestSameFlavor
  };
}

const RULES = {
  'first-cup': stats => ({ value: stats.cups, unlocked: stats.cups >= 1 }),
  'streak-3': stats => ({ value: stats.longestStreak, unlocked: stats.longestStreak >= 3 }),
  'streak-7': stats => ({ value: stats.longestStreak, unlocked: stats.longestStreak >= 7 }),
  'streak-14': stats => ({ value: stats.longestStreak, unlocked: stats.longestStreak >= 14 }),
  'streak-30': stats => ({ value: stats.longestStreak, unlocked: stats.longestStreak >= 30 }),
  'ice-fire': stats => ({ value: stats.iceFireProgress, unlocked: stats.iceFireProgress >= 2 }),
  'monthly-ten': stats => ({ value: stats.bestMonthCups, unlocked: stats.bestMonthCups >= 10 }),
  'saved-50': stats => ({ value: stats.savedCents / 100, unlocked: stats.savedCents >= 50 * 100 }),
  'saved-100': stats => ({ value: stats.savedCents / 100, unlocked: stats.savedCents >= 100 * 100 }),
  'five-brands': stats => ({ value: stats.brandCount, unlocked: stats.brandCount >= 5 }),
  'night-owl': stats => ({ value: stats.nightOrders, unlocked: stats.nightOrders >= 1 }),
  'same-flavor-3': stats => ({ value: stats.longestSameFlavor, unlocked: stats.longestSameFlavor >= 3 })
};

/* 按解锁状态生成对外展示的条目：锁定中的隐藏印章不泄露真名、图标与描述。 */
function presentAchievement(def, current, unlocked) {
  const progress = def.target > 0 ? Math.min(1, Math.max(0, current / def.target)) : 1;
  if (def.hidden && !unlocked) {
    return {
      id: def.id,
      name: HIDDEN_LABEL,
      description: '',
      icon: '？',
      mark: HIDDEN_LABEL,
      tier: 'secret',
      category: 'secret',
      hidden: true,
      masked: true,
      hint: def.hint || '',
      target: def.target,
      unit: def.unit,
      unlocked: false,
      current,
      progress
    };
  }
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    icon: def.icon,
    mark: def.mark,
    tier: def.tier,
    category: def.category,
    hidden: def.hidden,
    masked: false,
    hint: def.hint || '',
    target: def.target,
    unit: def.unit,
    unlocked,
    current,
    progress
  };
}

/**
 * 由账本记录实时推导全部咖啡印章。
 * @param {Array<object>} records 归一化后的账本记录（只读，不会被修改）
 * @param {{now?: Date|string|number}} [options] 可选；now 用于判定「当前连记」的北京时间今天（默认取系统当前时间）
 * @returns {{
 *   list: Array<{id:string,name:string,description:string,icon:string,mark:string,tier:string,category:string,
 *     hidden:boolean,masked:boolean,hint:string,target:number,unit:string,unlocked:boolean,current:number,progress:number}>,
 *   unlockedCount:number,total:number,unlockedIds:string[],
 *   streak:{totalDays:number,longestStreak:number,currentStreak:number},
 *   stats:{cups:number,longestStreak:number,savedCents:number,saved:number,brandCount:number,
 *     bestMonthCups:number,nightOrders:number,longestSameFlavor:number}
 * }}
 * `current` 是 0..target 的数值进度（金额印章以元为单位），`progress` 是 0..1 的比例。
 * 锁定中的隐藏印章：name/mark 为「？？？」，icon 为「？」，description 为空串，只给 hint 与进度。
 */
export function calcAchievements(records, options = {}) {
  const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const now = safeOptions.now === undefined ? new Date() : safeOptions.now;
  const stats = analyzeRecords(records, now);
  const list = ACHIEVEMENT_DEFS.map(def => {
    const rule = RULES[def.id];
    const outcome = rule ? rule(stats) : { value: 0, unlocked: false };
    const current = clampProgress(outcome.value, def.target);
    const unlocked = Boolean(outcome.unlocked);
    return presentAchievement(def, current, unlocked);
  });
  const unlockedIds = list.filter(entry => entry.unlocked).map(entry => entry.id);
  return {
    list,
    unlockedCount: unlockedIds.length,
    total: list.length,
    unlockedIds,
    streak: {
      totalDays: stats.totalDays,
      longestStreak: stats.longestStreak,
      currentStreak: stats.currentStreak
    },
    stats: {
      cups: stats.cups,
      longestStreak: stats.longestStreak,
      savedCents: stats.savedCents,
      saved: stats.savedCents / 100,
      brandCount: stats.brandCount,
      bestMonthCups: stats.bestMonthCups,
      nightOrders: stats.nightOrders,
      longestSameFlavor: stats.longestSameFlavor
    }
  };
}

/**
 * 找出「已经解锁、但之前没有提示过」的印章。
 * @param {Iterable<string>|string|null|undefined} seenIds 已提示过的印章 ID（数组/Set/字符串）
 * @param {object|Array} result calcAchievements 的返回值（也接受直接传入 list）
 * @returns {Array<object>} 新解锁的条目（保持 list 顺序，已解锁的条目不会被打码）
 */
export function getNewlyUnlocked(seenIds, result) {
  const list = Array.isArray(result) ? result : (result && Array.isArray(result.list) ? result.list : []);
  const seen = new Set();
  if (typeof seenIds === 'string') {
    if (seenIds) seen.add(seenIds);
  } else if (seenIds && typeof seenIds[Symbol.iterator] === 'function') {
    for (const id of seenIds) {
      if (typeof id === 'string' && id) seen.add(id);
    }
  }
  return list.filter(entry => entry && entry.unlocked && !seen.has(entry.id));
}

export default { ACHIEVEMENTS, HIDDEN_LABEL, calcAchievements, getNewlyUnlocked };
