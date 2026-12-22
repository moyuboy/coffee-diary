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

/* 按北京时间拆出日期时间；year/month/day/hour/minute 都是两位字符串，无效输入返回 null。 */
export function getDateParts(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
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
    const diff = new Date(a.orderedAt).getTime() - new Date(b.orderedAt).getTime();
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
  if (typeof value === 'number') return Number.isFinite(value) ? Math.abs(roundMoney(value)) : null;
  if (value == null) return null;
  const cleaned = String(value)
    .replace(/[¥￥,，\s元]/g, '')
    .replace(/[−–—]/g, '-')
    .replace(/[^\d.-]/g, '');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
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
