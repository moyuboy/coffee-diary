/* 入账回声 · 纯领域规则
   buildEcho(record, allRecords) 用「入账之前」的账本事实，为刚记下的这一杯生成一句短批注：
   只陈述账本里已经发生的事（今天第几杯、比上次同款贵或便宜多少、这月第几杯、连续记了几天），
   不评价、不煽情、不出现金额符号和 emoji；四条规则都不命中时返回 ''。

   - allRecords 是入账之前的账本记录（不含本条）。
   - 只依赖 domain/format.js；不碰 DOM、storage、fetch，金额一律用 toCents 的整数分比较。
   - 记录或字段无效时安全返回 ''（本条记录缺 item 或没有可解析的下单时间时整体返回 ''，
     账本里的坏记录逐条跳过，不影响其余记录）。
   - 规则优先级：同一天多杯 > 同款价格变化 > 本月同品牌杯数 > 连续记录天数。 */

import { getDateKey, parseIsoTimestamp, sanitizeText, toCents } from './format.js';

/* 一句回声的最大长度（汉字与数字都按 1 个字符计）。 */
export const ECHO_MAX_LENGTH = 20;

/* 这些不是真实品牌：手动记录或识图缺失时的占位值，不参与「同品牌」判断（已按 normalizeEchoText 归一）。 */
export const ECHO_PLACEHOLDER_BRANDS = Object.freeze([
  '', '自记咖啡', '未知品牌', '未知', '无品牌', '其他', '其他品牌',
  'unknown', 'none', 'null', 'undefined', 'n/a', '-', '—', '/'
]);

const DAY_MS = 24 * 60 * 60 * 1000;
/* 规则 2 的触发门槛：本条与上次同款实付相差至少 5 角。 */
const PRICE_DIFF_MIN_CENTS = 50;
/* 规则 3 的触发门槛：本月同品牌在入账前已经喝到 4 杯。 */
const MONTHLY_BRAND_MIN_CUPS = 4;
/* 规则 3 展示品牌时最多保留的字数。 */
const BRAND_DISPLAY_MAX = 8;
/* 规则 4 的触发门槛：含本条当日在内的连续自然日至少 3 天。 */
const STREAK_MIN_DAYS = 3;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/* 文本归一化：NFKC → 去掉所有空白（含全角空格）→ 小写；非字符串/数字返回空串。 */
export function normalizeEchoText(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  let text = String(value);
  try {
    text = text.normalize('NFKC');
  } catch (error) {
    /* 极老引擎不支持 normalize 时按原样比较 */
  }
  return text.replace(/[\s\u3000]+/g, '').toLowerCase();
}

/* 品牌归一化键：在 normalizeEchoText 基础上排除占位品牌；占位或空值返回空串。 */
export function normalizeEchoBrand(value) {
  const key = normalizeEchoText(value);
  if (!key || ECHO_PLACEHOLDER_BRANDS.includes(key)) return '';
  return key;
}

/* 一条记录的杯数：正的有限数字取整，其余（缺失/非法/负数）按 1 杯计——账本里一条记录至少是一杯。 */
function quantityOf(record) {
  const item = isPlainObject(record) && isPlainObject(record.item) ? record.item : null;
  if (!item) return 0;
  const raw = Number(item.quantity);
  if (typeof item.quantity === 'boolean' || !Number.isFinite(raw) || raw <= 0) return 1;
  return Math.floor(raw);
}

/* 实付金额（整数分）：优先 totals.paid，其次 item.paidPrice；无法可靠解析时返回 null。 */
function paidCentsOf(record) {
  if (!isPlainObject(record)) return null;
  const totals = isPlainObject(record.totals) ? record.totals : null;
  const item = isPlainObject(record.item) ? record.item : null;
  let raw = null;
  if (totals && totals.paid != null && totals.paid !== '') raw = totals.paid;
  else if (item && item.paidPrice != null && item.paidPrice !== '') raw = item.paidPrice;
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  return toCents(num);
}

function timeOf(record) {
  if (!isPlainObject(record)) return NaN;
  const date = parseIsoTimestamp(record.orderedAt);
  return date ? date.getTime() : NaN;
}

/* YYYY-MM-DD → 自 1970-01-01 起的天数（UTC 计算，避免本机时区干扰）；格式不对返回 NaN。 */
function dayNumberOf(dayKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey || ''));
  if (!match) return NaN;
  return Math.round(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS);
}

function fit(text) {
  return text.length <= ECHO_MAX_LENGTH ? text : '';
}

/**
 * 为刚入账的这一杯生成一句基于账本事实的短句。
 * @param {object} record 本条记录（已归一化，含 orderedAt / brand / item / totals）
 * @param {Array<object>} allRecords 入账之前的账本记录（不含本条）
 * @returns {string} 命中第一条规则时的短句（≤ ECHO_MAX_LENGTH），都不命中或记录无效时返回 ''
 */
export function buildEcho(record, allRecords) {
  if (!isPlainObject(record) || !isPlainObject(record.item)) return '';
  const ownDayKey = getDateKey(record.orderedAt);
  if (!ownDayKey) return '';
  const list = Array.isArray(allRecords) ? allRecords.filter(isPlainObject) : [];

  const ownQuantity = quantityOf(record);
  const ownTime = timeOf(record);
  const ownBrand = normalizeEchoBrand(record.brand);
  const ownName = normalizeEchoText(record.item.name);
  const ownSize = normalizeEchoText(record.item.size);
  const ownPaidCents = paidCentsOf(record);
  const ownMonthKey = ownDayKey.slice(0, 7);

  /* 规则 1：同一天（北京时间）已经有记录，加上本条后当日杯数 ≥ 2。 */
  let sameDayExists = false;
  let sameDayCups = 0;
  for (const other of list) {
    const key = getDateKey(other.orderedAt);
    if (!key || key !== ownDayKey) continue;
    sameDayExists = true;
    sameDayCups += quantityOf(other);
  }
  if (sameDayExists && sameDayCups + ownQuantity >= 2) {
    const text = `今天第 ${sameDayCups + ownQuantity} 杯`;
    const fitted = fit(text);
    if (fitted) return fitted;
  }

  /* 规则 2：存在更早的同品牌 + 同品名 + 同杯型记录，且实付相差 ≥ 5 角。 */
  if (ownBrand && ownName && ownPaidCents !== null && Number.isFinite(ownTime)) {
    let previous = null;
    for (const other of list) {
      if (normalizeEchoBrand(other.brand) !== ownBrand) continue;
      const item = isPlainObject(other.item) ? other.item : null;
      if (!item) continue;
      if (normalizeEchoText(item.name) !== ownName) continue;
      if (normalizeEchoText(item.size) !== ownSize) continue;
      const time = timeOf(other);
      if (!Number.isFinite(time) || time >= ownTime) continue;
      const cents = paidCentsOf(other);
      if (cents === null) continue;
      if (!previous || time > previous.time) previous = { time, cents };
    }
    if (previous) {
      const diff = ownPaidCents - previous.cents;
      if (Math.abs(diff) >= PRICE_DIFF_MIN_CENTS) {
        const yuan = Math.max(1, Math.round(Math.abs(diff) / 100));
        const text = diff > 0 ? `比上次同款贵 ${yuan} 块` : `比上次同款便宜 ${yuan} 块`;
        const fitted = fit(text);
        if (fitted) return fitted;
      }
    }
  }

  /* 规则 3：本月（北京时间）同品牌在入账前已经喝到 4 杯。 */
  if (ownBrand) {
    let monthBrandCups = 0;
    for (const other of list) {
      if (normalizeEchoBrand(other.brand) !== ownBrand) continue;
      const key = getDateKey(other.orderedAt);
      if (!key || key.slice(0, 7) !== ownMonthKey) continue;
      monthBrandCups += quantityOf(other);
    }
    if (monthBrandCups >= MONTHLY_BRAND_MIN_CUPS) {
      const brand = sanitizeText(record.brand, BRAND_DISPLAY_MAX);
      const text = `这月第 ${monthBrandCups + ownQuantity} 杯${brand}`;
      const fitted = fit(text);
      if (fitted) return fitted;
    }
  }

  /* 规则 4：本条把连续记录天数延长到 ≥ 3 天（本条当日此前没有记录，按北京时间自然日去重）。 */
  const dayNumbers = new Set();
  for (const other of list) {
    const key = getDateKey(other.orderedAt);
    if (!key) continue;
    const number = dayNumberOf(key);
    if (Number.isFinite(number)) dayNumbers.add(number);
  }
  const ownNumber = dayNumberOf(ownDayKey);
  if (Number.isFinite(ownNumber) && !dayNumbers.has(ownNumber)) {
    let run = 1;
    for (let cursor = ownNumber - 1; dayNumbers.has(cursor); cursor -= 1) run += 1;
    for (let cursor = ownNumber + 1; dayNumbers.has(cursor); cursor += 1) run += 1;
    if (run >= STREAK_MIN_DAYS) {
      const text = `连续记了 ${run} 天`;
      const fitted = fit(text);
      if (fitted) return fitted;
    }
  }

  return '';
}

export default buildEcho;
