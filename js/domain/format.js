import { TZ } from '../config.js';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const dateTimePartsFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const moneyFormatter = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2
});

export function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

export function toCents(value) {
  return Math.round((Number(value) || 0) * 100);
}

export function roundMoney(value) {
  return toCents(value) / 100;
}

export function formatMoney(value) {
  const num = Number(value);
  return moneyFormatter.format(Number.isFinite(num) ? num : 0);
}

export function pad2(value) {
  return String(value).padStart(2, '0');
}

export function pad3(value) {
  return String(value).padStart(3, '0');
}

/* 严格带时区 ISO 时间格式：YYYY-MM-DDTHH:mm[:ss[.sss]](Z|±HH:mm)。
   兼容历史小写 t / z（先规范化再校验）；不接受无时区字符串，也不交给 new Date(string) 按引擎/本地时区猜测。 */
const STRICT_ISO_ZONE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

/* 跨引擎一致的纯解析：Date / 有限时间戳 / 严格带时区 ISO 字符串 → Date（无效一律 null）。
   内部用 UTC 分量构造并回读核对公历月/日/时/分/秒，拦截 2026-02-30、04-31、24:00、闰秒 60 等滚日差异。 */
export function parseIsoTimestamp(value) {
  if (value instanceof Date || Object.prototype.toString.call(value) === '[object Date]') {
    const time = value.getTime();
    return Number.isFinite(time) ? new Date(time) : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (typeof value !== 'string' || !value) return null;
  const text = value.replace(/t/g, 'T').replace(/z/g, 'Z');
  const match = STRICT_ISO_ZONE_RE.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const ms = match[7] === undefined ? 0 : Number((match[7] + '00').slice(0, 3));
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  const zone = match[8];
  let offsetMinutes = 0;
  if (zone !== 'Z') {
    const oh = Number(zone.slice(1, 3));
    const om = Number(zone.slice(4, 6));
    if (oh > 23 || om > 59) return null;
    offsetMinutes = (zone[0] === '+' ? 1 : -1) * (oh * 60 + om);
  }

  const localAsUtc = new Date(0);
  localAsUtc.setUTCFullYear(year, month - 1, day);
  localAsUtc.setUTCHours(hour, minute, second, ms);
  if (localAsUtc.getUTCFullYear() !== year
    || localAsUtc.getUTCMonth() !== month - 1
    || localAsUtc.getUTCDate() !== day
    || localAsUtc.getUTCHours() !== hour
    || localAsUtc.getUTCMinutes() !== minute
    || localAsUtc.getUTCSeconds() !== second) {
    return null;
  }
  const date = new Date(localAsUtc.getTime() - offsetMinutes * 60000);
  return Number.isFinite(date.getTime()) ? date : null;
}

/* 按北京时间拆出日期时间；year/month/day/hour/minute 都是两位字符串，无效输入返回 null。 */
export function getDateParts(iso) {
  const date = parseIsoTimestamp(iso);
  if (!date) return null;
  const parts = {};
  for (const part of dateTimePartsFormatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const weekday = WEEKDAYS[new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day))).getUTCDay()];
  return {
    year: parts.year, month: parts.month, day: parts.day,
    hour: parts.hour, minute: parts.minute, weekday
  };
}

/* 北京时间日期键 YYYY-MM-DD；入参可为 ISO 字符串或 Date，无效输入返回空字符串。 */
export function getDateKey(iso) {
  if (iso == null || iso === '') return '';
  const parts = getDateParts(iso);
  return parts ? `${parts.year}-${parts.month}-${parts.day}` : '';
}

export function getTodayDateKey(now = new Date()) {
  return getDateKey(now);
}

export function sortRecords(records, direction = 'desc') {
  const sign = direction === 'asc' ? 1 : -1;
  return [...records].sort((a, b) => {
    const ta = parseIsoTimestamp(a && a.orderedAt);
    const tb = parseIsoTimestamp(b && b.orderedAt);
    const diff = (ta ? ta.getTime() : 0) - (tb ? tb.getTime() : 0);
    if (diff !== 0) return diff * sign;
    return String(a.id).localeCompare(String(b.id)) * sign;
  });
}

export function calcSummary(records) {
  let cups = 0, paidCents = 0, originalCents = 0, savedCents = 0;
  for (const record of records) {
    cups += Number(record.item.quantity) || 0;
    paidCents += toCents(record.totals.paid);
    originalCents += toCents(record.totals.original);
    savedCents += toCents(record.totals.discount);
  }
  return {
    cups,
    paid: paidCents / 100,
    original: originalCents / 100,
    saved: savedCents / 100,
    avg: cups > 0 ? paidCents / cups / 100 : 0
  };
}

export function calcTags(records) {
  const counts = new Map();
  const add = tag => {
    const label = String(tag == null ? '' : tag).trim();
    if (!label) return;
    counts.set(label, (counts.get(label) || 0) + 1);
  };
  for (const record of records) {
    add(record.item.name);
    add(record.item.size);
    add(record.item.temperature);
    for (const spec of record.item.specs) add(spec);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);
}

export function sanitizeText(value, maxLength = 80) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeOrderId(value) {
  return String(value == null ? '' : value).replace(/[^0-9A-Za-z_-]/g, '').slice(0, 80);
}

export function parseMoneyLoose(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? roundMoney(value) : null;
  if (value == null) return null;
  let cleaned = String(value)
    .replace(/[¥￥\s元]/g, '')
    .replace(/[−–—]/g, '-')
    .trim();
  if (/[,，]/.test(cleaned)) {
    cleaned = cleaned.replace(/，/g, ',');
    if (!/^-?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(cleaned)) return null;
    cleaned = cleaned.replace(/,/g, '');
  }
  /* 只接受单个严格金额 token，绝不把多个数字片段（如 "20元(券后12)"）拼接成一个数。 */
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.abs(roundMoney(num)) : null;
}

export function normalizeTemperature(value) {
  const text = String(value == null ? '' : value).trim();
  if (text.includes('常温')) return '常温';
  if (text.includes('冰')) return '冰';
  if (text.includes('热')) return '热';
  return '';
}

export const TEMPERATURE_FILTERS = ['热', '冰', '常温'];

/* 热 / 冰 / 常温以外的值（旧数据里没填或识别不出的温度）统一归到「其他」。 */
export function temperatureFilterOf(record) {
  const temperature = record && record.item ? record.item.temperature : '';
  return TEMPERATURE_FILTERS.includes(temperature) ? temperature : '其他';
}

export function getTemperatureCounts(records) {
  const counts = { all: 0, 热: 0, 冰: 0, 常温: 0, 其他: 0 };
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record !== 'object') continue;
    counts.all += 1;
    counts[temperatureFilterOf(record)] += 1;
  }
  return counts;
}

export function recordMatches(record, filters) {
  if (!record || typeof record !== 'object') return false;
  const temp = filters && typeof filters.temp === 'string' ? filters.temp : 'all';
  if (temp !== 'all' && temperatureFilterOf(record) !== temp) return false;
  const query = String((filters && filters.query) || '').trim().toLowerCase();
  if (!query) return true;
  const item = record.item && typeof record.item === 'object' ? record.item : {};
  const specs = Array.isArray(item.specs) ? item.specs : [];
  const haystack = [
    record.brand, record.shop, item.name, item.size, item.temperature, ...specs, record.remark,
    record.platform, record.fulfillment, record.status, record.deliveryNote, record.id
  ]
    .filter(value => value != null && value !== '')
    .map(value => typeof value === 'string' ? value : String(value))
    .join(' ')
    .toLowerCase();
  return query.split(/\s+/).every(token => haystack.includes(token));
}
