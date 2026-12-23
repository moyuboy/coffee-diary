import { MAX_AMOUNT, MAX_QUANTITY, TEXT_LIMITS } from '../config.js';
import {
  toCents, roundMoney, pad2, getDateParts, parseIsoTimestamp, sanitizeText, sanitizeOrderId,
  parseMoneyLoose, normalizeTemperature
} from './format.js';

/* id 禁止 C0/C1 控制字符、DEL 与 Unicode 双向控制符（避免 HTML 属性解析后 NUL→FFFD、CR→LF 造成串号）。 */
const FORBIDDEN_ID_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

export function isValidRecordId(value) {
  return typeof value === 'string'
    && value.length > 0
    && value === value.trim()
    && value.length <= TEXT_LIMITS.id
    && !FORBIDDEN_ID_CHARS_RE.test(value);
}

export function validateRecord(record) {
  const errors = [];
  if (!record || typeof record !== 'object' || !record.item || !record.fees || !record.discounts || !record.totals) {
    return ['缺少订单、费用或优惠数据'];
  }
  const i = record.item, f = record.fees, d = record.discounts, t = record.totals;
  const amounts = [
    i.originalPrice, i.paidPrice, f.packaging, f.deliveryOriginal, f.deliveryPaid,
    d.item, d.delivery, d.coupon, t.original, t.discount, t.paid
  ];
  if (!amounts.every(value => Number.isFinite(Number(value)) && value !== '' && value !== null && value !== undefined)) {
    errors.push('金额格式不合法');
  } else if (amounts.some(value => toCents(value) > MAX_AMOUNT * 100)) {
    errors.push('金额超出上限（单项最高 ¥99,999）');
  }
  if (toCents(t.original) !== toCents(i.originalPrice) + toCents(f.packaging) + toCents(f.deliveryOriginal)) {
    errors.push('订单总价与商品、打包、配送原价之和不一致');
  }
  if (toCents(t.discount) !== toCents(d.item) + toCents(d.delivery) + toCents(d.coupon)) {
    errors.push('总优惠与各优惠项之和不一致');
  }
  if (toCents(t.paid) !== toCents(t.original) - toCents(t.discount)) {
    errors.push('实付金额不等于总价减总优惠');
  }
  if (toCents(i.paidPrice) !== toCents(i.originalPrice) - toCents(d.item) - toCents(d.coupon)) {
    errors.push('商品实付与商品原价、商品优惠、红包抵用券不一致');
  }
  if (toCents(f.deliveryPaid) !== toCents(f.deliveryOriginal) - toCents(d.delivery)) {
    errors.push('配送费实付与配送费原价、配送费优惠不一致');
  }
  if (toCents(t.paid) !== toCents(i.paidPrice) + toCents(f.packaging) + toCents(f.deliveryPaid)) {
    errors.push('实付合计与商品实付、打包费、配送费实付之和不一致');
  }
  if (!Number.isInteger(Number(i.quantity)) || Number(i.quantity) < 1) {
    errors.push('商品数量不合法');
  }
  return errors;
}

function isOptionalText(value, maxLength) {
  return value === undefined || value === null || (typeof value === 'string' && value.length <= maxLength);
}

export function isValidRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (!isValidRecordId(record.id)) return false;
  if (typeof record.orderedAt !== 'string' || record.orderedAt.length > TEXT_LIMITS.orderedAt
    || !parseIsoTimestamp(record.orderedAt)) return false;
  if (typeof record.brand !== 'string' || record.brand.length > TEXT_LIMITS.brand) return false;
  if (!['shop', 'platform', 'fulfillment', 'status', 'deliveryNote', 'remark']
    .every(key => isOptionalText(record[key], TEXT_LIMITS[key]))) return false;
  const i = record.item, f = record.fees, d = record.discounts, t = record.totals;
  if (!i || !f || !d || !t || [i, f, d, t].some(value => typeof value !== 'object' || Array.isArray(value))) return false;
  if (typeof i.name !== 'string' || !i.name.trim() || i.name.length > TEXT_LIMITS.name) return false;
  if (typeof i.size !== 'string' || i.size.length > TEXT_LIMITS.size) return false;
  if (typeof i.temperature !== 'string' || i.temperature.length > TEXT_LIMITS.temperature) return false;
  if (!Array.isArray(i.specs) || i.specs.length > TEXT_LIMITS.specs) return false;
  if (!i.specs.every(spec => typeof spec === 'string' && spec.length <= TEXT_LIMITS.spec)) return false;
  const numeric = [
    i.originalPrice, i.paidPrice,
    f.packaging, f.deliveryOriginal, f.deliveryPaid,
    d.item, d.delivery, d.coupon,
    t.original, t.discount, t.paid
  ];
  if (!numeric.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= MAX_AMOUNT)) return false;
  /* 金额必须落在整数“分”网格上，拦截 1.005 之类在 toCents 与 formatMoney 间口径不一致的亚分值。 */
  if (!numeric.every(n => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6)) return false;
  if (!Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > MAX_QUANTITY) return false;
  return validateRecord(record).length === 0;
}

export function normalizeRecord(record, source) {
  const text = (value, max) => sanitizeText(value, max);
  const amount = value => Number.isFinite(Number(value)) ? roundMoney(Number(value)) : 0;
  const item = record.item || {};
  const fees = record.fees || {};
  const discounts = record.discounts || {};
  const totals = record.totals || {};
  return {
    id: record.id,
    source,
    orderedAt: record.orderedAt,
    brand: text(record.brand, TEXT_LIMITS.brand) || '自记咖啡',
    shop: text(record.shop, TEXT_LIMITS.shop),
    platform: text(record.platform, TEXT_LIMITS.platform),
    fulfillment: text(record.fulfillment, TEXT_LIMITS.fulfillment),
    status: text(record.status, TEXT_LIMITS.status),
    deliveryNote: text(record.deliveryNote, TEXT_LIMITS.deliveryNote),
    remark: text(record.remark, TEXT_LIMITS.remark),
    item: {
      name: text(item.name, TEXT_LIMITS.name),
      size: text(item.size, TEXT_LIMITS.size),
      temperature: text(item.temperature, TEXT_LIMITS.temperature),
      specs: (Array.isArray(item.specs) ? item.specs : [])
        .map(spec => text(spec, TEXT_LIMITS.spec)).filter(Boolean).slice(0, TEXT_LIMITS.specs),
      quantity: item.quantity,
      originalPrice: amount(item.originalPrice),
      paidPrice: amount(item.paidPrice)
    },
    fees: {
      packaging: amount(fees.packaging),
      deliveryOriginal: amount(fees.deliveryOriginal),
      deliveryPaid: amount(fees.deliveryPaid)
    },
    discounts: {
      item: amount(discounts.item),
      delivery: amount(discounts.delivery),
      coupon: amount(discounts.coupon)
    },
    totals: {
      original: amount(totals.original),
      discount: amount(totals.discount),
      paid: amount(totals.paid)
    }
  };
}

export function parseSpecs(text) {
  const seen = new Set();
  const result = [];
  for (const raw of String(text == null ? '' : text).split(/[,，、;；/]+/)) {
    const spec = raw.trim();
    if (!spec || seen.has(spec)) continue;
    seen.add(spec);
    result.push(spec);
  }
  return result;
}

export function normalizeOrderedAt(value) {
  if (value instanceof Date) {
    const parsedDate = parseIsoTimestamp(value);
    return parsedDate ? parsedDate.toISOString() : '';
  }
  let text = String(value == null ? '' : value).trim();
  if (!text) return '';
  text = text.replace(/^(\d{4}-\d{2}-\d{2})[t ]/, '$1T');
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(\.\d{1,3})?)?(Z|z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (!match) return '';
  const base = `${match[1]}:${match[2] || '00'}${match[3] || ''}`;
  const zoneRaw = match[4] || '';
  if (!zoneRaw) {
    const candidate = `${base}+08:00`;
    return parseIsoTimestamp(candidate) ? candidate : '';
  }
  const zone = zoneRaw.toUpperCase() === 'Z'
    ? 'Z'
    : (zoneRaw.includes(':') ? zoneRaw : `${zoneRaw.slice(0, 3)}:${zoneRaw.slice(3, 5)}`);
  const candidate = `${base}${zone}`;
  const parsed = parseIsoTimestamp(candidate);
  return parsed ? parsed.toISOString() : '';
}

export function normalizeVisionOrderedAt(value) {
  const text = sanitizeText(value, 60)
    .replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日/, '$1-$2-$3')
    .replace(/\//g, '-');
  const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):([0-5]\d)(?::([0-5]\d)(\.\d{1,3})?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(text);
  if (!parts) return '';
  const [, year, month, day, hour, minute, second = '00', fraction = '', zone = '+08:00'] = parts;
  if (Number(hour) > 23) return '';
  const dayText = `${year}-${pad2(month)}-${pad2(day)}`;
  let normalizedZone = String(zone).toUpperCase();
  if (/^[+-]\d{4}$/.test(normalizedZone)) {
    normalizedZone = `${normalizedZone.slice(0, 3)}:${normalizedZone.slice(3)}`;
  }
  /* 纯 UTC 算术 + 公历回读校验，不调用 new Date(string)，保证 V8 与 WebKit 结果一致。 */
  const date = parseIsoTimestamp(`${dayText}T${pad2(hour)}:${minute}:${second}${fraction}${normalizedZone}`);
  return date ? date.toISOString() : '';
}

export function toDateTimeInputValue(iso) {
  const parts = getDateParts(iso);
  if (!parts) return '';
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function nowDateTimeInputValue() {
  return toDateTimeInputValue(new Date().toISOString());
}

export function validateEntryValues(values) {
  values = values && typeof values === 'object' ? values : {};
  const errors = {};
  if (!String(values.name || '').trim()) errors.name = '请填写咖啡名称';
  const orderedAt = normalizeOrderedAt(values.orderedAt);
  if (!orderedAt || !parseIsoTimestamp(orderedAt)) errors.orderedAt = '请选择下单时间';
  const temperature = values.temperature == null ? '' : values.temperature;
  if (!['热', '冰', '常温', ''].includes(temperature)) errors.temperature = '请选择温度';
  const paidText = String(values.paid == null ? '' : values.paid).trim();
  const paid = Number(paidText);
  if (paidText === '' || !Number.isFinite(paid) || paid < 0) errors.paid = '请输入正确的实付金额';
  else if (paid > 99999) errors.paid = '金额过大，请检查';
  const originalText = String(values.original == null ? '' : values.original).trim();
  if (originalText !== '') {
    const original = Number(originalText);
    if (!Number.isFinite(original) || original < 0) errors.original = '请输入正确的原价';
    else if (original > 99999) errors.original = '金额过大，请检查';
    else if (Number.isFinite(paid) && paid >= 0 && toCents(original) < toCents(paid)) errors.original = '原价不能低于实付金额';
  }
  return errors;
}

/* 编辑记录：基础信息做最小更新，只有用户真的改了金额才重算。 */
export function hasDetailedAmounts(record) {
  if (!record || !record.fees || !record.discounts) return false;
  return toCents(record.fees.packaging) !== 0
    || toCents(record.fees.deliveryOriginal) !== 0
    || toCents(record.fees.deliveryPaid) !== 0
    || toCents(record.discounts.item) !== 0
    || toCents(record.discounts.delivery) !== 0;
}

// 返回 ''（金额未改）、'simplify'（有费用明细，改动后按简化规则重算）或 'update'（无明细，直接更新金额）。
export function entryAmountChangeKind(record, paid, original) {
  if (!record || !record.totals) return '';
  const changed = toCents(paid) !== toCents(record.totals.paid)
    || toCents(original) !== toCents(record.totals.original);
  if (!changed) return '';
  return hasDetailedAmounts(record) ? 'simplify' : 'update';
}

export function getEntryAmountHint(record, paid, original) {
  const kind = entryAmountChangeKind(record, paid, original);
  if (kind === 'simplify') {
    return '金额已改动：保存后会按新金额简化重算，原打包费、配送费及原有优惠明细将清零，原价与实付的差额记为总优惠；数量、平台、配送、状态、来源等其余信息会保留。';
  }
  if (kind === 'update') {
    return '金额已改动：保存后会按新的实付与原价更新，优惠记为原价与实付的差额；数量、平台、配送、状态、来源等其余信息会保留。';
  }
  return '';
}

export function generateManualId() {
  return 'manual-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

export function createManualRecord(values, id = null) {
  const paid = roundMoney(Number(values.paid));
  const original = String(values.original == null ? '' : values.original).trim() === ''
    ? paid
    : roundMoney(Number(values.original));
  const discount = roundMoney(Math.max(0, original - paid));
  const temperature = values.temperature || '';
  const specs = parseSpecs(values.specs).filter(spec => spec !== temperature);
  return {
    id: id == null || id === '' ? generateManualId() : id,
    source: 'manual',
    orderedAt: normalizeOrderedAt(values.orderedAt),
    brand: String(values.brand == null ? '' : values.brand).trim() || '自记咖啡',
    shop: String(values.shop == null ? '' : values.shop).trim(),
    platform: '',
    fulfillment: '',
    status: '',
    deliveryNote: '',
    item: {
      name: String(values.name == null ? '' : values.name).trim(),
      size: String(values.size == null ? '' : values.size).trim(),
      temperature,
      specs,
      quantity: 1,
      originalPrice: original,
      paidPrice: paid
    },
    fees: { packaging: 0, deliveryOriginal: 0, deliveryPaid: 0 },
    discounts: { item: 0, delivery: 0, coupon: discount },
    totals: { original, discount, paid },
    remark: String(values.remark == null ? '' : values.remark).trim()
  };
}

export function buildEditedRecord(existing, values) {
  const paid = roundMoney(Number(values.paid));
  const originalInputEmpty = String(values.original == null ? '' : values.original).trim() === '';
  const existingOriginal = existing && existing.totals && existing.totals.original != null
    ? roundMoney(Number(existing.totals.original))
    : paid;
  /* 编辑态清空原价输入框视为“未改原价”：实付未变时完整保留原费用/优惠明细，不触发 simplify。 */
  const original = originalInputEmpty ? existingOriginal : roundMoney(Number(values.original));
  const temperature = values.temperature == null ? '' : values.temperature;
  const name = values.name.trim();
  const brand = values.brand.trim() || '自记咖啡';
  const shop = values.shop.trim();
  const size = values.size.trim();
  const remark = values.remark.trim();
  const orderedAt = normalizeOrderedAt(values.orderedAt);
  const item = existing.item || {};
  const keepTemperature = temperature === ''
    || temperature === item.temperature
    || normalizeTemperature(item.temperature) === temperature;
  const nextTemperature = keepTemperature
    ? (item.temperature == null ? '' : item.temperature)
    : temperature;
  const specs = parseSpecs(values.specs).filter(spec => spec !== nextTemperature);
  const sameSpecs = (() => {
    const current = parseSpecs((item.specs || []).join('、'));
    return specs.length === current.length && specs.every((spec, index) => spec === current[index]);
  })();
  const keepOrderedAt = orderedAt === normalizeOrderedAt(existing.orderedAt)
    || String(values.orderedAt == null ? '' : values.orderedAt).trim() === toDateTimeInputValue(existing.orderedAt);
  const edited = {
    ...existing,
    id: existing.id,
    source: existing.source,
    orderedAt: keepOrderedAt ? existing.orderedAt : orderedAt,
    brand: brand === String(existing.brand == null ? '' : existing.brand).trim() ? existing.brand : brand,
    shop: shop === String(existing.shop == null ? '' : existing.shop).trim() ? existing.shop : shop,
    remark: remark === String(existing.remark == null ? '' : existing.remark).trim() ? existing.remark : remark,
    item: {
      ...item,
      name: name === String(item.name == null ? '' : item.name).trim() ? item.name : name,
      size: size === String(item.size == null ? '' : item.size).trim() ? item.size : size,
      temperature: nextTemperature,
      specs: sameSpecs ? item.specs : specs
    }
  };
  if (entryAmountChangeKind(existing, paid, original) === '') return edited;
  const discount = roundMoney(Math.max(0, original - paid));
  return {
    ...edited,
    item: {
      ...edited.item,
      originalPrice: original,
      paidPrice: paid
    },
    fees: { packaging: 0, deliveryOriginal: 0, deliveryPaid: 0 },
    discounts: { item: 0, delivery: 0, coupon: discount },
    totals: { original, discount, paid }
  };
}

export function getEntryAmountPrefill(record) {
  const totals = record && record.totals ? record.totals : {};
  const item = record && record.item ? record.item : {};
  const paid = totals.paid != null ? totals.paid : item.paidPrice;
  const original = totals.original != null ? totals.original : '';
  return {
    paid: paid == null ? '' : String(paid),
    original: original == null ? '' : String(original)
  };
}

// 识图结果不完整时，把它转成手动表单的草稿；金额口径与补全表单保持一致。
export function createVisionDraftEntry(draft) {
  const itemRaw = draft.item && typeof draft.item === 'object' ? draft.item : {};
  const totalsRaw = draft.totals && typeof draft.totals === 'object' ? draft.totals : {};
  let paid = parseMoneyLoose(totalsRaw.paid);
  if (!paid) paid = parseMoneyLoose(itemRaw.paidPrice);
  if (paid != null && toCents(paid) === 0) paid = null;
  let original = parseMoneyLoose(totalsRaw.original);
  if (!original) original = parseMoneyLoose(itemRaw.originalPrice);
  if (original != null && toCents(original) === 0) original = null;
  if (original != null && paid != null && toCents(original) < toCents(paid)) original = paid;
  const orderedAt = normalizeVisionOrderedAt(draft.orderedAt);
  const rawSpecs = Array.isArray(itemRaw.specs)
    ? itemRaw.specs.map(spec => sanitizeText(spec, 40)).filter(Boolean)
    : parseSpecs(itemRaw.specs);
  return {
    item: {
      name: sanitizeText(itemRaw.name, 40),
      size: sanitizeText(itemRaw.size, 10) || '大杯',
      temperature: normalizeTemperature(itemRaw.temperature) || '热',
      specs: [...new Set(rawSpecs)].slice(0, 8),
      paidPrice: paid != null ? paid : ''
    },
    brand: sanitizeText(draft.brand, 30),
    shop: sanitizeText(draft.shop, 30),
    orderedAt,
    remark: sanitizeText(draft.remark, 140),
    totals: {
      original: original != null ? original : (paid != null ? paid : ''),
      paid: paid != null ? paid : ''
    }
  };
}

/* 辅助订单指纹：只用于本机提示“可能重复”，不改变记录 id，也不会自动拦截入账。 */
function normalizeFingerprintText(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000·•.,，。:：;；\-—_/\\|+~!！?？'"“”‘’()（）[\]【】「」『』{}<>《》]+/g, '')
    .trim();
}

function normalizeFingerprintBrand(value) {
  const text = normalizeFingerprintText(value);
  if (!text || text === '自记咖啡' || text === '未知品牌') return '';
  return text.replace(/咖啡(?:店)?$/, '') || text;
}

function normalizeFingerprintShop(value) {
  const text = normalizeFingerprintText(value);
  return text.replace(/店$/, '') || text;
}

export function getOrderFingerprint(record) {
  if (!record || typeof record !== 'object' || !record.item) return null;
  const parsedDate = parseIsoTimestamp(record.orderedAt);
  const timestamp = parsedDate ? parsedDate.getTime() : NaN;
  const itemName = normalizeFingerprintText(record.item.name);
  const rawPaid = record.totals && record.totals.paid != null
    ? record.totals.paid
    : record.item.paidPrice;
  if (!Number.isFinite(timestamp) || !itemName || rawPaid == null || rawPaid === '') return null;
  const paid = toCents(rawPaid);
  if (!Number.isFinite(paid)) return null;
  return {
    brand: normalizeFingerprintBrand(record.brand),
    shop: normalizeFingerprintShop(record.shop),
    minute: Math.floor(timestamp / 60000),
    item: itemName,
    paid
  };
}

export function orderFingerprintKey(record) {
  const fingerprint = getOrderFingerprint(record);
  return fingerprint
    ? [fingerprint.minute, fingerprint.paid, fingerprint.item, fingerprint.brand, fingerprint.shop].join('|')
    : '';
}

export function fingerprintsMayMatch(left, right) {
  const a = getOrderFingerprint(left);
  const b = getOrderFingerprint(right);
  if (!a || !b) return false;
  if (a.minute !== b.minute || a.paid !== b.paid || a.item !== b.item) return false;
  if (a.brand && b.brand && a.brand !== b.brand) return false;
  if (a.shop && b.shop && a.shop !== b.shop) return false;
  return true;
}

export function findPossibleDuplicateRecords(candidate, records) {
  if (!candidate || !Array.isArray(records)) return [];
  return records.filter(record => record && record.id !== candidate.id && fingerprintsMayMatch(candidate, record));
}
