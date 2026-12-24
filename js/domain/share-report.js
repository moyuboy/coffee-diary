/**
 * 分享工坊 · 纯领域模型
 *
 * 把账本记录收束成「可以公开画到卡片上」的白名单视图模型。
 * 只读：item.name / item.size / item.temperature / item.specs / item.quantity / brand / orderedAt，
 * 绝不读取、透传或序列化 totals、paid、original、discount、shop、orderId、remark、id 等字段。
 *
 * 约束：
 * - 纯函数：不碰 DOM / canvas / storage / fetch；时间统计一律按北京时间（format.js 的 Asia/Shanghai）。
 * - 所有字符串都先经过 cleanShareText：去标签、去控制符、折叠空白、长度封顶；
 *   含货币符号、金额写法（12元 / ¥ / ￥ / 12块…）或隐私关键词（订单号、门店、备注、实付…）的文本整段丢弃。
 * - 所有列表排序行为确定，不依赖运行环境的 localeCompare：数量降序，同数量按归一键的码点升序。
 * - 无效记录（非对象、无合法 orderedAt、缺 item）安静跳过，不抛错。
 */

import { getDateParts, parseIsoTimestamp, normalizeTemperature } from './format.js';
import { pickDailyQuote, classifyCupBrew } from './appearance.js';
import { buildMonthCalendar, daysInMonth, shiftMonth } from './calendar.js';
import { calcAchievements } from './achievements.js';

/* ---------- 常量 ---------- */

const DEFAULT_MAX_LEN = 40;
const NAME_MAX = 24;
const BRAND_MAX = 18;
const SPEC_MAX = 16;
const SIZE_MAX = 8;
const SPEC_LIMIT_RECEIPT = 4;

/* 隐私清洗：有命中即整段丢弃，不做“部分打码”，避免半截敏感文本仍被画出来。 */
const CURRENCY_SYMBOL_RE = /[¥￥$€£₩]/u;
const MONEY_AMOUNT_RE = /(?:\d+(?:[.,]\d+)?|[零壹贰叁肆伍陆柒捌玖拾佰仟万亿〇一二两三四五六七八九十百千万]+)\s*(?:元|块钱?|圆|rmb|cny|人民币)/iu;
const CURRENCY_PREFIX_RE = /(?:rmb|cny|人民币)\s*(?:\d|[零壹贰叁肆伍陆柒捌玖拾佰仟万亿〇一二两三四五六七八九十百千万])/iu;
const PRIVATE_LABEL_RE = /(?:订单|单号|实付|原价|优惠|折扣|满减|立减|券后|代金券|门店|店名|地址|收货|收件|手机号|电话|联系方式|备注|金额|支付|付款|合计|小计|总计|记录\s*ID)/iu;

/* 与 achievements.js 同口径的占位品牌：不参与“常喝品牌 Top 3”。 */
const PLACEHOLDER_BRAND_KEYS = new Set([
  '', '自记咖啡', '未知品牌', '未知', '无品牌', '其他', '其他品牌',
  'unknown', 'none', 'null', 'undefined', 'n/a', '-', '—', '/'
]);

/* 省钱类印章在分享图里的非货币别名：不渲染 ¥ / 金额，解锁状态仍完全由 calcAchievements 决定。 */
const STAMP_NAME_ALIASES = Object.freeze({
  'saved-50': '细水长流',
  'saved-100': '积少成多'
});

const STAMP_TIERS = new Set(['bronze', 'silver', 'gold', 'secret']);

/* ---------- 文本清洗 ---------- */

/**
 * 清洗任意用户文本，使其可以进入公开分享模型。
 * - `<script>…</script>` 整块移除，其余标签尖括号移除；
 * - C0/C1 控制符、零宽字符、双向控制符替换为空格，连续空白折叠为一个空格并 trim；
 * - NFKC 归一后若含货币符号 / 金额 / 隐私关键词，整段返回 ''；
 * - 最长 maxLen 个 Unicode 码点（默认 40）。
 * @param {*} value
 * @param {number} [maxLen=40]
 * @returns {string}
 */
export function cleanShareText(value, maxLen = DEFAULT_MAX_LEN) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return '';
  const raw = typeof value === 'symbol' ? '' : String(value);
  if (!raw) return '';
  let textValue = raw
    .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, ' ')
    /* 先做 NFC，再剥掉所有格式控制符与组合标记（\p{Cf}/\p{M}：软连字符、零宽、bidi 隔离、变体选择符、
       组合附标、蒙古文 FVS、填充符等），防止「12<不可见符>元」「门<不可见符>店」绕过下方关键词检测。 */
    .normalize('NFC')
    .replace(/[\p{Cf}\p{M}\u115F\u1160\u17B4\u17B5\u180B-\u180F\u3164\uFE00-\uFE0F\uFFA0\uFFF9-\uFFFB]/gu, '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!textValue) return '';
  let compact = textValue;
  try { compact = textValue.normalize('NFKC'); } catch (error) { /* 环境不支持 normalize 时照常检查原文 */ }
  if (CURRENCY_SYMBOL_RE.test(compact) || MONEY_AMOUNT_RE.test(compact) || CURRENCY_PREFIX_RE.test(compact) || PRIVATE_LABEL_RE.test(compact)) return '';
  const limitRaw = Math.floor(Number(maxLen));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : DEFAULT_MAX_LEN;
  const chars = Array.from(textValue);
  if (chars.length > limit) textValue = chars.slice(0, limit).join('').trim();
  return textValue;
}

/* 分组用的稳定键：NFKC + 小写 + 去掉全部空白。仅内部使用，不进入模型。 */
function labelKey(value) {
  let textValue = String(value == null ? '' : value);
  try { textValue = textValue.normalize('NFKC'); } catch (error) { /* ignore */ }
  return textValue.toLowerCase().replace(/\s+/gu, '');
}

function compareCodePoints(a, b) {
  const left = String(a == null ? '' : a);
  const right = String(b == null ? '' : b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/* ---------- 时间 ---------- */

function toValidDate(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (typeof value === 'string' && value) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  return null;
}

/**
 * 取「现在」在北京时间的年月日（纯函数，不隐式读时钟）；无效 now 返回 null。
 * @param {Date|number|string} [now=new Date()]
 * @returns {{year:number, month:number, day:number, dateKey:string, monthKey:string, weekday:string}|null}
 */
export function getBeijingNow(now = new Date()) {
  const date = toValidDate(now);
  if (!date) return null;
  const parts = getDateParts(date);
  if (!parts) return null;
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return {
    year,
    month,
    day,
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    monthKey: `${parts.year}-${parts.month}`,
    weekday: parts.weekday
  };
}

function recordMoment(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const date = parseIsoTimestamp(record.orderedAt);
  if (!date) return null;
  const parts = getDateParts(date);
  if (!parts) return null;
  return {
    ms: date.getTime(),
    parts,
    dateKey: `${parts.year}-${parts.month}-${parts.day}`
  };
}

function itemOf(record) {
  if (!record || typeof record !== 'object') return null;
  const item = record.item;
  return item && typeof item === 'object' && !Array.isArray(item) ? item : null;
}

function cupsOfItem(item) {
  const quantity = Number(item && item.quantity);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
}

function recordIdKey(record) {
  const id = record && record.id;
  return id === null || id === undefined ? '' : String(id);
}

function collectDatedRecords(records) {
  if (!Array.isArray(records)) return [];
  const out = [];
  for (const record of records) {
    const moment = recordMoment(record);
    if (moment) out.push({ record, moment, dateKey: moment.dateKey });
  }
  return out;
}

/**
 * 有效可分享记录条数：对象、带合法 orderedAt。只用于「账本是否为空」的界面判定。
 * @param {Array} records
 * @returns {number}
 */
export function countShareableRecords(records) {
  let count = 0;
  for (const entry of collectDatedRecords(records)) {
    if (itemOf(entry.record)) count += 1;
  }
  return count;
}

/**
 * 最新一条可展示为小票的记录：合法时间、含 item 与清洗后非空的品名。
 * 时间最大者优先；同毫秒按记录 ID 字符串降序，保证结果确定。
 * @param {Array} records
 * @returns {object|null}
 */
export function getLatestShareRecord(records) {
  let best = null;
  for (const entry of collectDatedRecords(records)) {
    const item = itemOf(entry.record);
    if (!item) continue;
    if (!cleanShareText(item.name, NAME_MAX)) continue;
    if (!best) { best = entry; continue; }
    if (entry.moment.ms > best.moment.ms) { best = entry; continue; }
    if (entry.moment.ms === best.moment.ms && compareCodePoints(recordIdKey(entry.record), recordIdKey(best.record)) > 0) best = entry;
  }
  return best ? best.record : null;
}

/* ---------- 今日小票 ---------- */

/**
 * 今日小票模型。
 * @param {Array|object} recordsOrRecord 账本记录数组（推荐；会取最新可展示记录）；也兼容单条记录
 * @param {Date|number|string} [now=new Date()] 用于判断「今日」的北京时间
 * @returns {null | {
 *   template:'receipt', name:string, size:string, temperature:string, temperatureKey:'hot'|'ice'|'room'|'unknown',
 *   brew:'milk'|'black'|'amber'|'other', specs:string[], dateKey:string, dateLabel:string, weekday:string,
 *   isToday:boolean, cupsToday:number, cupsOnDay:number, todayOrdinal:number|null, totalCups:number
 * }}
 */
export function buildReceiptModel(recordsOrRecord, now = new Date()) {
  let chosen = null;
  let dated = [];
  if (Array.isArray(recordsOrRecord)) {
    dated = collectDatedRecords(recordsOrRecord);
    const latest = getLatestShareRecord(recordsOrRecord);
    if (latest) {
      chosen = dated.find(entry => entry.record === latest) || null;
    }
  } else if (recordsOrRecord && typeof recordsOrRecord === 'object') {
    const moment = recordMoment(recordsOrRecord);
    const item = itemOf(recordsOrRecord);
    if (moment && item && cleanShareText(item.name, NAME_MAX)) {
      chosen = { record: recordsOrRecord, moment };
      dated = [chosen];
    }
  }
  if (!chosen) return null;

  const item = itemOf(chosen.record) || {};
  const name = cleanShareText(item.name, NAME_MAX);
  if (!name) return null;

  const temperature = normalizeTemperature(item.temperature);
  const temperatureKey = temperature === '热' ? 'hot' : temperature === '冰' ? 'ice' : temperature === '常温' ? 'room' : 'unknown';
  const size = cleanShareText(item.size, SIZE_MAX);
  const specs = [];
  if (Array.isArray(item.specs)) {
    const seen = new Set();
    for (const rawSpec of item.specs) {
      if (specs.length >= SPEC_LIMIT_RECEIPT) break;
      const spec = cleanShareText(rawSpec, SPEC_MAX);
      if (!spec) continue;
      const key = labelKey(spec);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      specs.push(spec);
    }
  }

  const today = getBeijingNow(now);
  const date = chosen.moment.parts;
  let totalCups = 0;
  let cupsToday = 0;
  let cupsOnDay = 0;
  for (const entry of dated) {
    const quantity = cupsOfItem(itemOf(entry.record));
    totalCups += quantity;
    if (today && entry.dateKey === today.dateKey) cupsToday += quantity;
    if (entry.dateKey === chosen.moment.dateKey) cupsOnDay += quantity;
  }
  const isToday = !!today && chosen.moment.dateKey === today.dateKey;

  return {
    template: 'receipt',
    name,
    size,
    temperature,
    temperatureKey,
    brew: classifyCupBrew(name),
    specs,
    dateKey: chosen.moment.dateKey,
    dateLabel: `${date.year}.${date.month}.${date.day}`,
    weekday: date.weekday || '',
    isToday,
    cupsToday,
    cupsOnDay,
    todayOrdinal: isToday && cupsOnDay > 0 ? cupsOnDay : null,
    totalCups
  };
}

/* ---------- 咖啡明信片 ---------- */

/**
 * 咖啡明信片模型：今日一句 + 账本小统计（不含任何单条饮品细节）。
 * @param {Array} records
 * @param {Date|number|string} [now=new Date()]
 * @returns {{
 *   template:'postcard', dateKey:string, dateLabel:string, weekday:string,
 *   quote:{id:string,text:string}, cups:number, days:number, hasRecords:boolean
 * }}
 */
export function buildPostcardModel(records, now = new Date()) {
  const today = getBeijingNow(now) || getBeijingNow(new Date());
  const dated = collectDatedRecords(records);
  let cups = 0;
  const days = new Set();
  for (const entry of dated) {
    cups += cupsOfItem(itemOf(entry.record));
    days.add(entry.dateKey);
  }
  const quote = pickDailyQuote(today.dateKey);
  const quoteText = cleanShareText(quote.text, 80) || '今天也要好好喝一杯。';
  const dateLabel = `${pad2(today.year)}.${pad2(today.month)}.${pad2(today.day)}`;
  return {
    template: 'postcard',
    dateKey: today.dateKey,
    dateLabel,
    weekday: today.weekday || '',
    quote: { id: String(quote.id || ''), text: quoteText },
    cups,
    days: days.size,
    hasRecords: dated.length > 0
  };
}

/* ---------- 集章卡 ---------- */

/**
 * 集章卡模型：从 calcAchievements 的结果裁剪出可公开的 4×3 卡片数据。
 * - 未解锁的隐藏款只写「隐藏印章」，不包含真实名称、图标、hint、description 或进度；
 * - 未解锁的普通款只写「待解锁」；
 * - 省钱类印章以非货币别名呈现（细水长流 / 积少成多），解锁状态不变。
 * @param {Array|{list:Array}} achievements calcAchievements 的返回值，或直接传 list
 * @returns {{template:'stamp', unlockedCount:number, total:number, cards:Array<{icon:string,name:string,unlocked:boolean,hidden:boolean,tier:string}>}}
 */
export function buildStampModel(achievements) {
  const list = Array.isArray(achievements)
    ? achievements
    : (achievements && Array.isArray(achievements.list) ? achievements.list : []);
  const cards = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (cards.length >= 60) break;
    const unlocked = item.unlocked === true;
    const hidden = item.hidden === true;
    const id = typeof item.id === 'string' ? item.id : '';
    let name;
    let icon;
    if (unlocked) {
      const alias = Object.prototype.hasOwnProperty.call(STAMP_NAME_ALIASES, id) ? STAMP_NAME_ALIASES[id] : item.name;
      name = cleanShareText(alias, 16) || '咖啡印记';
      icon = cleanShareText(item.icon, 2) || '印';
    } else {
      name = hidden ? '隐藏印章' : '待解锁';
      icon = '？';
    }
    cards.push({
      icon,
      name,
      unlocked,
      hidden,
      tier: STAMP_TIERS.has(item.tier) ? item.tier : 'bronze'
    });
  }
  const unlockedCount = cards.reduce((count, card) => count + (card.unlocked ? 1 : 0), 0);
  return { template: 'stamp', unlockedCount, total: cards.length, cards };
}

/**
 * 便捷封装：直接用记录调用 calcAchievements（可注入 now）再裁剪为集章卡模型。
 * @param {Array} records
 * @param {Date|number|string} [now=new Date()]
 */
export function buildStampModelFromRecords(records, now = new Date()) {
  return buildStampModel(calcAchievements(Array.isArray(records) ? records : [], { now }));
}

/* ---------- 月度小报 ---------- */

function normalizeYearMonth(year, month) {
  const y = Math.trunc(Number(year));
  const m = Math.trunc(Number(month));
  if (!Number.isFinite(y) || !Number.isFinite(m)) return null;
  if (y < 1 || y > 9998) return null;
  try {
    const normalized = shiftMonth(y, m, 0);
    if (!normalized || normalized.year < 1 || normalized.year > 9999) return null;
    return normalized;
  } catch (error) {
    return null;
  }
}

function emptyMonthlyModel(year, month, label, title, monthKey, totalDays) {
  return {
    template: 'monthly',
    year,
    month,
    monthKey,
    label,
    title,
    cups: 0,
    litDays: 0,
    totalDays,
    recordCount: 0,
    hasRecords: false,
    isFuture: false,
    isCurrent: false,
    hot: 0,
    ice: 0,
    room: 0,
    other: 0,
    topDrinks: [],
    topBrands: [],
    topSpecs: [],
    daysWithRecords: [],
    weeks: []
  };
}

function addCount(map, displayText) {
  const key = labelKey(displayText);
  if (!key) return;
  const existing = map.get(key);
  if (existing) existing.count += 1;
  else map.set(key, { name: displayText, count: 1, key });
}

function rankTop(map, limit = 3) {
  return [...map.values()]
    .sort((a, b) => (b.count - a.count) || compareCodePoints(a.key, b.key))
    .slice(0, limit)
    .map(entry => ({ name: entry.name, count: entry.count }));
}

/**
 * 月度小报模型（不返回任何金额字段；实付/优惠/总计等仅存在于 buildMonthCalendar 内部，被本函数裁掉）。
 *
 * 统计口径：
 * - cups / litDays / recordCount / totalDays / daysWithRecords 与 buildMonthCalendar 一致；
 * - hot / ice / room / other 以「杯数」（Σ quantity）计，四者之和 = cups；
 * - topDrinks / topBrands / topSpecs 以「出现次数」（记录条数，同条记录内重复的 spec 只计一次）计；
 *   品牌为空、占位品牌（自记咖啡/未知品牌…）或清洗后为空时不计入；
 * - 并列时按归一键的码点升序，结果与输入数组顺序无关；
 * - 目标月份晚于 now 的北京时间月份时返回全 0、带 isFuture: true 的空模型，不统计任何记录。
 *
 * @param {Array} records
 * @param {number} year 公历年（month 越界按 shiftMonth 口径规整）
 * @param {number} month 月份（1–12，可越界）
 * @param {Date|number|string} [now=new Date()]
 * @returns {object}
 */
export function buildMonthlyModel(records, year, month, now = new Date()) {
  const normalized = normalizeYearMonth(year, month);
  if (!normalized) {
    return {
      ...emptyMonthlyModel(null, null, '', '', '', 0)
    };
  }
  const y = normalized.year;
  const m = normalized.month;
  const label = `${y} 年 ${m} 月`;
  const title = `${label} · 咖啡小报`;
  const monthKey = `${y}-${pad2(m)}`;
  const totalDays = daysInMonth(y, m);
  const today = getBeijingNow(now);
  const currentIndex = today ? today.year * 12 + (today.month - 1) : null;
  const targetIndex = y * 12 + (m - 1);
  const isFuture = currentIndex !== null && targetIndex > currentIndex;
  const isCurrent = currentIndex !== null && targetIndex === currentIndex;
  const base = {
    ...emptyMonthlyModel(y, m, label, title, monthKey, totalDays),
    isFuture,
    isCurrent
  };
  if (isFuture) return base;

  const safeRecords = Array.isArray(records) ? records : [];
  const calendar = buildMonthCalendar(safeRecords, y, m);
  const monthEntries = collectDatedRecords(safeRecords)
    .filter(entry => entry.dateKey.slice(0, 7) === monthKey)
    .sort((a, b) => (a.moment.ms - b.moment.ms) || compareCodePoints(recordIdKey(a.record), recordIdKey(b.record)));

  let hot = 0;
  let ice = 0;
  let room = 0;
  let other = 0;
  const drinkCounts = new Map();
  const brandCounts = new Map();
  const specCounts = new Map();

  for (const entry of monthEntries) {
    const record = entry.record;
    const item = itemOf(record);
    const quantity = cupsOfItem(item);
    const temperature = normalizeTemperature(item ? item.temperature : '');
    if (temperature === '热') hot += quantity;
    else if (temperature === '冰') ice += quantity;
    else if (temperature === '常温') room += quantity;
    else other += quantity;

    if (item) {
      const drinkName = cleanShareText(item.name, NAME_MAX);
      if (drinkName) addCount(drinkCounts, drinkName);
    }
    const brandName = cleanShareText(record.brand, BRAND_MAX);
    if (brandName && !PLACEHOLDER_BRAND_KEYS.has(labelKey(brandName))) addCount(brandCounts, brandName);
    if (item && Array.isArray(item.specs)) {
      const seenSpecs = new Set();
      for (const rawSpec of item.specs) {
        const spec = cleanShareText(rawSpec, SPEC_MAX);
        if (!spec) continue;
        const key = labelKey(spec);
        if (!key || seenSpecs.has(key)) continue;
        seenSpecs.add(key);
        addCount(specCounts, spec);
      }
    }
  }

  const weeks = calendar.weeks.map(week => week.map(cell => (cell
    ? { day: cell.day, cups: cell.cups, lit: cell.lit }
    : null)));
  const daysWithRecords = calendar.days.filter(cell => cell.lit).map(cell => cell.day);

  return {
    ...base,
    cups: calendar.summary.cups,
    litDays: calendar.summary.litDays,
    recordCount: calendar.summary.recordCount,
    hasRecords: calendar.hasRecords,
    hot,
    ice,
    room,
    other,
    topDrinks: rankTop(drinkCounts),
    topBrands: rankTop(brandCounts),
    topSpecs: rankTop(specCounts),
    daysWithRecords,
    weeks
  };
}

/* ---------- 复制文字 ---------- */

/**
 * 由白名单模型生成一小段可复制的纯文字（与图片内容对应，不含任何敏感字段）。
 * @param {object|null} model build*Model 的返回值
 * @returns {string}
 */
export function buildShareCopyText(model) {
  if (!model || typeof model !== 'object') return '';
  if (model.template === 'receipt') {
    const lines = ['【今日小票】', model.name || '今日咖啡'];
    const meta = [model.temperature, model.size].filter(Boolean);
    if (meta.length) lines.push(meta.join(' · '));
    if (Array.isArray(model.specs) && model.specs.length) lines.push(model.specs.join(' / '));
    lines.push(`${model.dateLabel} ${model.weekday}`.trim());
    if (model.isToday && model.todayOrdinal) lines.push(`今日第 ${model.todayOrdinal} 杯`);
    else lines.push(`已记 ${model.totalCups} 杯`);
    lines.push('—— 一杯志');
    return lines.join('\n');
  }
  if (model.template === 'postcard') {
    const lines = ['【咖啡明信片】', `「${model.quote.text}」`, `${model.dateLabel} ${model.weekday}`.trim()];
    if (model.hasRecords) lines.push(`已记录 ${model.cups} 杯 · 喝过 ${model.days} 天`);
    lines.push('—— 一杯志');
    return lines.join('\n');
  }
  if (model.template === 'stamp') {
    const unlocked = (Array.isArray(model.cards) ? model.cards : []).filter(card => card && card.unlocked);
    const lines = ['【我的咖啡印章册】', `已收集 ${model.unlockedCount} / ${model.total}`];
    if (unlocked.length) lines.push(unlocked.map(card => `${card.icon} ${card.name}`).join(' · '));
    else lines.push('第一枚印章，等你来盖。');
    lines.push('—— 一杯志');
    return lines.join('\n');
  }
  if (model.template === 'monthly') {
    if (!model.hasRecords) return `【${model.title}】\n${model.isFuture ? '这个月还没到。' : '这个月还没有记录。'}`;
    const lines = [
      `【${model.title}】`,
      `共 ${model.cups} 杯 · 点亮 ${model.litDays} 天`,
      `温度：热 ${model.hot} 杯 / 冰 ${model.ice} 杯 / 常温 ${model.room} 杯`
    ];
    if (model.other > 0) lines.push(`其他 ${model.other} 杯`);
    lines.push(`常点饮品：${model.topDrinks.map(entry => `${entry.name} ×${entry.count}`).join('、') || '暂无'}`);
    lines.push(`常喝品牌：${model.topBrands.map(entry => `${entry.name} ×${entry.count}`).join('、') || '暂无'}`);
    lines.push(`常出现口味：${model.topSpecs.map(entry => `${entry.name} ×${entry.count}`).join('、') || '暂无'}`);
    lines.push('—— 一杯志');
    return lines.join('\n');
  }
  return '';
}

export default {
  cleanShareText,
  getBeijingNow,
  countShareableRecords,
  getLatestShareRecord,
  buildReceiptModel,
  buildPostcardModel,
  buildStampModel,
  buildStampModelFromRecords,
  buildMonthlyModel,
  buildShareCopyText
};
