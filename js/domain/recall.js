/**
 * 时间回顾 · 纯领域逻辑（「去年今天」+「每月一句」）
 *
 * 只做两件事：从账本里找出「去年/前年/三年前的今天」那一杯；把某年某月的记录压成最多 4 行纯数字事实。
 * 不碰 DOM / 存储 / 网络；时间来源只有两个——调用方注入的 now，或形参默认值 new Date()。
 *
 * 口径：
 * - 一切日期按北京时间（format.getDateParts，Asia/Shanghai），例如 UTC 2025-12-23 17:30 属于北京时间 12-24。
 * - 「去年今天」只认 MM-DD 相同且年份严格小于今天年份的记录，回溯不超过 MEMORY_MAX_YEARS 年；
 *   多条命中时取年份最大的那一年里时间最晚的一条。
 * - 文案只允许数字事实：不含金额（formatMemoryLine）、门店、订单号、备注，也不含任何评价性形容词。
 * - 畸形输入（null / 非数组 / 非法时间 / 缺字段）一律跳过或返回 null / []，不抛错。
 */
import { getDateParts, parseIsoTimestamp, formatMoney, toCents, pad2 } from './format.js';
import { daysInMonth } from './calendar.js';

/** 「去年今天」最多回溯的年数（含 3，即去年 / 前年 / 三年前）。 */
export const MEMORY_MAX_YEARS = 3;

/** 每月一句最多输出的行数。 */
export const MONTH_NOTE_MAX_LINES = 4;

/** 每年一句的前缀；yearsAgo 不在 1..3 时不输出任何文案。 */
const MEMORY_PREFIXES = Object.freeze({ 1: '去年今天', 2: '前年今天', 3: '三年前今天' });

/** 温度只输出这三个值，其余一律不输出。 */
const TEMPERATURE_VALUES = Object.freeze(['热', '冰', '常温']);

/** 品牌占位值：出现在账本里但不代表真实品牌，不参与任何文案。 */
const BRAND_PLACEHOLDERS = new Set(['', '自记咖啡', '未知品牌', '未知', '自记', '未填写', '无', '-', '—']);

/** 每月一句里品名 / 品牌的截断字数。 */
const NOTE_LABEL_MAX = 12;

/** 「去年今天」一行里单个文本段（品牌 / 品名 / 杯型）的安全上限，防止超长文本撑破窄屏。 */
const MEMORY_TEXT_MAX = 40;

/** 金额样式的文本（含 ¥ / ￥ 或「数字+元/块」）一律不进入文案。 */
const MONEY_TEXT_RE = /[¥￥]|\d\s*[元块]/;

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 取北京时间的年月日时分；无效输入返回 null，不抛错。 */
function safeParts(value) {
  if (value === null || value === undefined || value === '') return null;
  try {
    const parts = getDateParts(value);
    return parts && typeof parts === 'object' ? parts : null;
  } catch (error) {
    return null;
  }
}

/** 一条记录归属的北京时间分量；无有效 orderedAt 的记录直接跳过。 */
function recordParts(record) {
  if (!record || typeof record !== 'object') return null;
  return safeParts(record.orderedAt);
}

/** 记录的时间戳（毫秒）；无效返回 NaN。 */
function recordTime(record) {
  try {
    const date = parseIsoTimestamp(record.orderedAt);
    return date ? date.getTime() : NaN;
  } catch (error) {
    return NaN;
  }
}

function itemOf(record) {
  return record && typeof record.item === 'object' && record.item !== null ? record.item : {};
}

function totalsOf(record) {
  return record && typeof record.totals === 'object' && record.totals !== null ? record.totals : {};
}

/** 单条记录的杯数：正数按原值，其余（缺失 / 非数字 / 非正）按 1 杯计。 */
function cupsOfRecord(record) {
  const quantity = Number(itemOf(record).quantity);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 1;
}

/** 数字展示：整数原样，非整数最多两位小数。 */
function formatCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
}

/** 文本段安全过滤：去掉空白与控制字符，剔除金额样式与门店 / 订单号 / 备注原文，并截断。 */
function safeSegment(value, forbidden, maxLength) {
  const text = cleanText(value);
  if (!text) return '';
  if (MONEY_TEXT_RE.test(text)) return '';
  if (forbidden.some(word => word && text.includes(word))) return '';
  return text.slice(0, maxLength);
}

function isPlaceholderBrand(brand) {
  return BRAND_PLACEHOLDERS.has(brand);
}

/**
 * 找出「去年今天」（或前年 / 三年前今天）的那一杯。
 *
 * @param {Array} records 账本记录（任意顺序；非法条目与非法时间直接跳过）
 * @param {Date|string|number} [now=new Date()] 当前时间，可注入以便测试
 * @returns {{ record: object, yearsAgo: number, dateKey: string, parts: object }|null}
 *          yearsAgo ∈ 1..MEMORY_MAX_YEARS；dateKey 为该记录北京时间的 YYYY-MM-DD；无匹配返回 null。
 */
export function findMemoryRecord(records, now = new Date()) {
  const today = safeParts(now);
  if (!today) return null;
  const todayYear = Number(today.year);
  if (!Number.isFinite(todayYear)) return null;

  const list = Array.isArray(records) ? records : [];
  let best = null;

  for (const record of list) {
    const parts = recordParts(record);
    if (!parts) continue;
    if (parts.month !== today.month || parts.day !== today.day) continue;
    const year = Number(parts.year);
    if (!Number.isFinite(year)) continue;
    const yearsAgo = todayYear - year;
    if (yearsAgo < 1 || yearsAgo > MEMORY_MAX_YEARS) continue;
    const time = recordTime(record);
    if (!Number.isFinite(time)) continue;
    if (!best || year > best.year || (year === best.year && time > best.time)) {
      best = { record, parts, year, time, yearsAgo };
    }
  }

  if (!best) return null;
  return {
    record: best.record,
    yearsAgo: best.yearsAgo,
    dateKey: `${best.parts.year}-${best.parts.month}-${best.parts.day}`,
    parts: best.parts
  };
}

/**
 * 「去年今天」一行文案：只含时间、品牌、品名、温度、杯型。
 * 缺项省略；品牌为占位值时不输出品牌段；温度只认 热 / 冰 / 常温。
 * 返回值用 ' · ' 连接各段，绝不含 ¥ / 金额 / 门店 / 订单号 / 备注。
 *
 * @param {{ record: object, yearsAgo: number, parts: object }|null} memory findMemoryRecord 的返回值
 * @returns {string} 一行文案；入参无效时返回空字符串
 */
export function formatMemoryLine(memory) {
  if (!memory || typeof memory !== 'object') return '';
  const prefix = MEMORY_PREFIXES[memory.yearsAgo];
  if (!prefix) return '';

  const record = memory.record && typeof memory.record === 'object' ? memory.record : {};
  const item = itemOf(record);
  const parts = memory.parts && typeof memory.parts === 'object' ? memory.parts : null;
  const forbidden = [cleanText(record.shop), cleanText(record.id), cleanText(record.remark)];

  const hour = parts ? cleanText(parts.hour) : '';
  const minute = parts ? cleanText(parts.minute) : '';
  const time = hour && minute ? `${pad2(hour)}:${pad2(minute)}` : '';
  const segments = [time ? `${prefix} ${time}` : prefix];

  const brand = safeSegment(record.brand, forbidden, MEMORY_TEXT_MAX);
  const name = safeSegment(item.name, forbidden, MEMORY_TEXT_MAX);
  const brandText = brand && !isPlaceholderBrand(brand) ? brand : '';
  if (brandText && name) segments.push(`${brandText} ${name}`);
  else if (brandText) segments.push(brandText);
  else if (name) segments.push(name);

  const temperature = cleanText(item.temperature);
  if (TEMPERATURE_VALUES.includes(temperature)) segments.push(temperature);

  const size = safeSegment(item.size, forbidden, MEMORY_TEXT_MAX);
  if (size) segments.push(size);

  return segments.join(' · ');
}

/**
 * 每月一句：某年某月的纯数字事实，最多 MONTH_NOTE_MAX_LINES 行，空月返回 []。
 *
 * 行序固定：
 *   1. `{month} 月 {cups} 杯`（某款品名出现 ≥2 次时追加 `，其中 {n} 杯{品名}`）
 *   2. `最常去 {品牌}（{n} 杯）`（某品牌出现 ≥2 次；占位品牌跳过）
 *   3. `合计 ¥{paid}，优惠 ¥{discount}`（该月有金额时）
 *   4. `有 {n} 天没有记录`（该月有记录、且存在无记录的自然日；只统计到「今天」为止，未来月不输出）
 *
 * @param {Array} records 账本记录
 * @param {number} year 公历年
 * @param {number} month 月份 1–12
 * @param {Date|string|number} [now=new Date()] 当前时间，仅用于判断「已过天数」，可注入
 * @returns {string[]} 最多 4 行；无记录或入参非法返回 []
 */
export function buildMonthNote(records, year, month, now = new Date()) {
  const yearNumber = Number(year);
  const monthNumber = Number(month);
  if (!Number.isFinite(yearNumber) || !Number.isFinite(monthNumber)) return [];
  const targetYear = Math.trunc(yearNumber);
  const targetMonth = Math.trunc(monthNumber);
  if (targetMonth < 1 || targetMonth > 12) return [];

  const list = Array.isArray(records) ? records : [];
  let recordCount = 0;
  let cups = 0;
  let paidCents = 0;
  let discountCents = 0;
  let hasMoney = false;
  let order = 0;
  const nameStats = new Map();
  const brandStats = new Map();
  const recordedDays = new Set();

  const bump = (map, label, cupCount) => {
    let stat = map.get(label);
    if (!stat) {
      stat = { label, cups: 0, count: 0, order: order += 1 };
      map.set(label, stat);
    }
    stat.cups += cupCount;
    stat.count += 1;
  };

  for (const record of list) {
    const parts = recordParts(record);
    if (!parts) continue;
    if (Number(parts.year) !== targetYear || Number(parts.month) !== targetMonth) continue;

    recordCount += 1;
    const cupCount = cupsOfRecord(record);
    cups += cupCount;
    recordedDays.add(`${parts.year}-${parts.month}-${parts.day}`);

    const totals = totalsOf(record);
    const paid = Number(totals.paid);
    const discount = Number(totals.discount);
    const original = Number(totals.original);
    if ((Number.isFinite(paid) && paid > 0)
      || (Number.isFinite(discount) && discount > 0)
      || (Number.isFinite(original) && original > 0)) {
      hasMoney = true;
    }
    paidCents += toCents(totals.paid);
    discountCents += toCents(totals.discount);

    const name = safeSegment(itemOf(record).name, [], NOTE_LABEL_MAX);
    if (name) bump(nameStats, name, cupCount);

    const brand = safeSegment(record.brand, [], NOTE_LABEL_MAX);
    if (brand && !isPlaceholderBrand(brand)) bump(brandStats, brand, cupCount);
  }

  if (recordCount === 0) return [];

  const lines = [];
  if (cups >= 1) {
    let line = `${targetMonth} 月 ${formatCount(cups)} 杯`;
    const topName = pickTop(nameStats, 2);
    if (topName) line += `，其中 ${formatCount(topName.cups)} 杯${topName.label}`;
    lines.push(line);
  }

  const topBrand = pickTop(brandStats, 2);
  if (topBrand) lines.push(`最常去 ${topBrand.label}（${formatCount(topBrand.cups)} 杯）`);

  if (hasMoney) {
    lines.push(`合计 ¥${formatMoney(paidCents / 100)}，优惠 ¥${formatMoney(discountCents / 100)}`);
  }

  const gap = noRecordDays(targetYear, targetMonth, recordedDays.size, now);
  if (gap > 0) lines.push(`有 ${gap} 天没有记录`);

  return lines.slice(0, MONTH_NOTE_MAX_LINES);
}

/** 出现次数达标（≥ minCount）的条目里取杯数最多的一条；并列取先出现的。 */
function pickTop(stats, minCount) {
  let best = null;
  for (const stat of stats.values()) {
    if (stat.count < minCount) continue;
    if (!best || stat.cups > best.cups || (stat.cups === best.cups && stat.order < best.order)) {
      best = stat;
    }
  }
  return best;
}

/** 该月已过天数 − 有记录天数；未来月、无效 now 返回 0。 */
function noRecordDays(year, month, recordedDayCount, now) {
  const today = safeParts(now);
  if (!today) return 0;
  const todayYear = Number(today.year);
  const todayMonth = Number(today.month);
  const todayDay = Number(today.day);
  if (!Number.isFinite(todayYear) || !Number.isFinite(todayMonth) || !Number.isFinite(todayDay)) return 0;

  const currentIndex = todayYear * 12 + (todayMonth - 1);
  const targetIndex = year * 12 + (month - 1);
  if (targetIndex > currentIndex) return 0;

  const total = daysInMonth(year, month);
  const elapsed = targetIndex === currentIndex ? Math.min(todayDay, total) : total;
  const gap = elapsed - recordedDayCount;
  return gap > 0 ? gap : 0;
}
