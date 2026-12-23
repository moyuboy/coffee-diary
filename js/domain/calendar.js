/**
 * 杯印月历 · 纯领域逻辑
 *
 * 只做三件事：按北京时间把账本记录归到「天」、把「天」排成周一起始的月矩阵、给出本月小结。
 * 不碰 DOM / 存储 / 网络，也不依赖视图层；唯一外部依赖是 domain/format.js 的北京时间工具。
 *
 * 口径：
 * - 归属哪天以 format.getDateKey(record.orderedAt) 为准（Asia/Shanghai），
 *   例如 UTC 2026-12-31 17:30 的记录属于北京时间 2027-01-01。
 * - 杯数按每条记录的 item.quantity 累加（不是记录条数）；数量非正或非数字时按 0 杯计。
 * - 金额一律先 toCents 转成整数分再累加，最后 /100，避免浮点误差。
 * - 一条记录同属一天：cups = Σquantity，recordCount = 记录条数。
 * - paidCents 为实付分之和；paid 为实付元（paidCents / 100）。
 */
import { getDateParts, getDateKey, toCents } from './format.js';
import { TZ } from '../config.js';

/** 月历使用的时区（直接引用 config.TZ，与 format.js 保持单一来源）。 */
export const CALENDAR_TZ = TZ;

/** 表头：周一起始，一…日。 */
export const WEEKDAY_HEADERS = Object.freeze(['一', '二', '三', '四', '五', '六', '日']);

/** 周一起始的完整星期名：weekdayIndex 0 → 周一，6 → 周日。 */
export const WEEKDAY_NAMES = Object.freeze(['周一', '周二', '周三', '周四', '周五', '周六', '周日']);

/** 杯印最深一级：1 杯浅印、2 杯半印、3 杯及以上满印。 */
export const MAX_STAMP_LEVEL = 3;

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_KEY_RE = /^\d{4}-\d{2}$/;

function toInteger(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : NaN;
}

function padYear(year) {
  return String(year).padStart(4, '0');
}

function makeDateKey(year, month, day) {
  return `${padYear(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * 把任意年月规整为合法年月：month 可越界（0 → 上一年 12 月，13 → 下一年 1 月）。
 * year/month 不是有限数字时抛 RangeError，避免静默生成垃圾矩阵。
 */
function normalizeYearMonth(year, month) {
  const y = toInteger(year);
  const m = toInteger(month);
  if (!Number.isFinite(y) || !Number.isFinite(m)) {
    throw new RangeError('杯印月历：year 与 month 必须是有限数字');
  }
  const total = y * 12 + (m - 1);
  return {
    year: Math.floor(total / 12),
    month: ((total % 12) + 12) % 12 + 1
  };
}

/** 某年某月的天数（month 越界会自动规整；闰年 2 月 29 天）。 */
export function daysInMonth(year, month) {
  const norm = normalizeYearMonth(year, month);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  // 下个月的第 0 天 = 本月最后一天；用 setUTCFullYear 避开 Date.UTC 把 0–99 当 19xx 的坑。
  date.setUTCFullYear(norm.year, norm.month, 0);
  return date.getUTCDate();
}

/** 某天是星期几（周日=0 … 周六=6），纯公历计算，与运行环境时区无关。 */
function sundayZeroWeekday(year, month, day) {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCDay();
}

/**
 * 切换月份，自动跨年、支持任意正负整数 delta（默认 0，仅做规整）。
 * 例：shiftMonth(2026, 12, 1) → { year: 2027, month: 1 }；
 *     shiftMonth(2027, 1, -1) → { year: 2026, month: 12 }；
 *     shiftMonth(2026, 1, -13) → { year: 2024, month: 12 }。
 */
export function shiftMonth(year, month, delta = 0) {
  const norm = normalizeYearMonth(year, month);
  const step = toInteger(delta);
  const offset = Number.isFinite(step) ? step : 0;
  const total = norm.year * 12 + (norm.month - 1) + offset;
  return {
    year: Math.floor(total / 12),
    month: ((total % 12) + 12) % 12 + 1
  };
}

/** 月份标题：formatMonthLabel(2026, 12) → '2026年12月'（month 越界自动规整）。 */
export function formatMonthLabel(year, month) {
  const norm = normalizeYearMonth(year, month);
  return `${norm.year}年${norm.month}月`;
}

/** 杯数 → 杯印等级：0 杯 0 级，1 杯 1 级，2 杯 2 级，3 杯及以上 3 级。 */
export function stampLevelForCups(cups) {
  const num = Number(cups);
  if (!Number.isFinite(num) || num < 1) return 0;
  return Math.min(MAX_STAMP_LEVEL, Math.floor(num));
}

/**
 * 取「现在」在北京时间的年月日。
 * @param {Date|string|number} [now=new Date()]
 * @returns {{ year:number, month:number, day:number, dateKey:string, weekday:string }|null}
 *          无效时间返回 null；year/month/day 为数字，dateKey 为北京时间 YYYY-MM-DD，weekday 如 '周三'。
 */
export function getTodayParts(now = new Date()) {
  if (now === null || now === undefined || now === '') return null;
  let date;
  try {
    date = new Date(now);
  } catch (error) {
    return null;
  }
  if (Number.isNaN(date.getTime())) return null;
  const parts = getDateParts(date);
  if (!parts) return null;
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  const dateKey = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    year,
    month,
    day,
    dateKey,
    weekday: parts.weekday || WEEKDAY_NAMES[(sundayZeroWeekday(year, month, day) + 6) % 7]
  };
}

/** 一条记录归属的北京时间日期键；无效记录返回 ''（不抛错）。 */
function dateKeyOfRecord(record) {
  if (!record || typeof record !== 'object') return '';
  const raw = record.orderedAt;
  if (raw === null || raw === undefined || raw === '') return '';
  try {
    const key = getDateKey(raw);
    return typeof key === 'string' && DATE_KEY_RE.test(key) ? key : '';
  } catch (error) {
    return '';
  }
}

/** 单条记录的杯数：只认正数 quantity，其余按 0 杯。 */
function cupsOfRecord(record) {
  const item = record && typeof record === 'object' ? record.item : null;
  const quantity = Number(item ? item.quantity : NaN);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
}

/** 单条记录的实付分：非法/缺失/非有限值按 0 分。 */
function paidCentsOfRecord(record) {
  const totals = record && typeof record === 'object' ? record.totals : null;
  const cents = toCents(totals ? totals.paid : 0);
  return Number.isFinite(cents) ? cents : 0;
}

/**
 * 按北京时间日期聚合全部记录。
 * @returns {Map<string, { cups:number, paidCents:number, recordCount:number }>}
 */
function aggregateByDateKey(records) {
  const buckets = new Map();
  if (!Array.isArray(records)) return buckets;
  for (const record of records) {
    const dateKey = dateKeyOfRecord(record);
    if (!dateKey) continue;
    let bucket = buckets.get(dateKey);
    if (!bucket) {
      bucket = { cups: 0, paidCents: 0, recordCount: 0 };
      buckets.set(dateKey, bucket);
    }
    bucket.cups += cupsOfRecord(record);
    bucket.paidCents += paidCentsOfRecord(record);
    bucket.recordCount += 1;
  }
  return buckets;
}

/**
 * 构建某年某月的杯印月历矩阵。
 *
 * @param {Array} records 账本记录（任意顺序；不合法、无有效 orderedAt 的条目会被忽略，不抛错）
 * @param {number} year 公历年
 * @param {number} month 月份（1–12；越界自动规整，如 13 → 下一年 1 月）
 * @returns {{
 *   year:number, month:number, key:string, label:string,
 *   daysInMonth:number, firstWeekdayIndex:number,
 *   weeks:Array<Array<object|null>>, matrix:Array<Array<object|null>>, days:Array<object>,
 *   summary:{ litDays:number, cups:number, paid:number, paidCents:number, recordCount:number },
 *   hasRecords:boolean
 * }}
 *
 * 说明：
 * - weeks（matrix 是它的同一引用）为「周一起始」的周矩阵，每行恰好 7 格；
 *   月初/月末空位用 null 补齐，非空格的日期都属于本月且 inMonth === true。
 * - 每日格子字段：dateKey、year、month、day、inMonth、weekday（'周三'）、weekdayIndex（周一=0…周日=6）、
 *   cups（Σquantity）、paid（元）、paidCents（分）、recordCount（记录条数）、lit（是否点亮）、level（0–3 杯印等级）。
 * - summary：litDays 点亮天数、cups 杯数合计、paid 实付元、paidCents 实付分、recordCount 记录条数。
 * - 无记录月份同样返回完整、合法的空矩阵与全 0 小结（hasRecords === false）。
 */
export function buildMonthCalendar(records, year, month) {
  const norm = normalizeYearMonth(year, month);
  const y = norm.year;
  const m = norm.month;
  const total = daysInMonth(y, m);
  const buckets = aggregateByDateKey(records);

  const days = [];
  let litDays = 0;
  let totalCups = 0;
  let totalPaidCents = 0;
  let totalRecords = 0;

  for (let day = 1; day <= total; day += 1) {
    const dateKey = makeDateKey(y, m, day);
    const bucket = buckets.get(dateKey);
    const cups = bucket ? bucket.cups : 0;
    const paidCents = bucket ? bucket.paidCents : 0;
    const recordCount = bucket ? bucket.recordCount : 0;
    const lit = recordCount > 0 || cups > 0;
    const sundayIndex = sundayZeroWeekday(y, m, day);
    const weekdayIndex = (sundayIndex + 6) % 7;
    days.push({
      dateKey,
      year: y,
      month: m,
      day,
      inMonth: true,
      weekday: WEEKDAY_NAMES[weekdayIndex],
      weekdayIndex,
      cups,
      paidCents,
      paid: paidCents / 100,
      recordCount,
      lit,
      level: stampLevelForCups(cups)
    });
    if (lit) litDays += 1;
    totalCups += cups;
    totalPaidCents += paidCents;
    totalRecords += recordCount;
  }

  const firstWeekdayIndex = days[0].weekdayIndex;
  const weeks = [];
  let week = new Array(7).fill(null);
  let column = firstWeekdayIndex;
  for (const cell of days) {
    week[column] = cell;
    column += 1;
    if (column === 7) {
      weeks.push(week);
      week = new Array(7).fill(null);
      column = 0;
    }
  }
  if (column !== 0) weeks.push(week);

  return {
    year: y,
    month: m,
    key: `${padYear(y)}-${String(m).padStart(2, '0')}`,
    label: formatMonthLabel(y, m),
    daysInMonth: total,
    firstWeekdayIndex,
    weeks,
    matrix: weeks,
    days,
    summary: {
      litDays,
      cups: totalCups,
      paid: totalPaidCents / 100,
      paidCents: totalPaidCents,
      recordCount: totalRecords
    },
    hasRecords: totalRecords > 0
  };
}

/**
 * 最近一条有效记录所在的北京时间月份（不修改入参、不排序原数组）。
 * @param {Array} records
 * @returns {{ year:number, month:number, label:string, dateKey:string }|null}
 *          dateKey 为最近一条记录的北京时间日期；没有任何带有效时间的记录时返回 null。
 */
export function getLatestRecordMonth(records) {
  if (!Array.isArray(records)) return null;
  let latestKey = '';
  let latestMs = -Infinity;
  for (const record of records) {
    const dateKey = dateKeyOfRecord(record);
    if (!dateKey) continue;
    const ms = new Date(record.orderedAt).getTime();
    if (!Number.isFinite(ms)) continue;
    if (ms > latestMs) {
      latestMs = ms;
      latestKey = dateKey;
    }
  }
  if (!latestKey || !MONTH_KEY_RE.test(latestKey.slice(0, 7))) return null;
  const year = Number(latestKey.slice(0, 4));
  const month = Number(latestKey.slice(5, 7));
  return {
    year,
    month,
    label: formatMonthLabel(year, month),
    dateKey: latestKey
  };
}
