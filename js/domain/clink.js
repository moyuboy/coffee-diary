/* 碰杯名片 · 纯领域层
 *
 * 把账本压缩成一张「可以递出去的」咖啡名片摘要，编进 URL hash 里：
 *   #cup=<base64url(UTF-8 JSON)>
 *
 * 隐私边界（硬约束）：
 *   - 摘要只包含 v、cups、days、brands、tags、temperature 六个字段；
 *   - 永不读取金额、门店、平台、履约方式、状态、备注、订单号、记录 id 等字段；
 *   - 编码前的 profile 会经过严格校验，任何多余字段都会被拒绝，
 *     所以无法通过手工构造 token 夹带其它数据。
 *
 * 本文件不依赖 DOM、window、localStorage、fetch，也不使用 eval/Function；
 * 只依赖 domain/format.js 的北京时间日期 key，可在浏览器与 Node 中直接运行。
 */

import { getDateKey } from './format.js';

export const CLINK_VERSION = 1;
export const CLINK_HASH_PREFIX = '#cup=';
export const MAX_CLINK_TOKEN_LENGTH = 2048;
export const MAX_CLINK_BRANDS = 3;
export const MAX_CLINK_TAGS = 5;
export const MAX_CLINK_BRAND_LENGTH = 16;
export const MAX_CLINK_TAG_LENGTH = 12;
/* 名片 token 是任何人都能手工改写的明文 JSON：杯数/天数上限收到 1,000,000，
   缩小伪造一个夸张数字的空间（仍是现实账本达不到的量级）。buildClinkProfile 对
   超过上限的极端输入会按比例收敛温度计数并夹住天数，保证产出的摘要始终能过校验。 */
export const MAX_CLINK_CUPS = 1000000;
export const MAX_CLINK_DAYS = 1000000;
/* 与账本一致的单条记录杯数上限，防止异常数据把计数器撑爆。 */
const MAX_RECORD_QUANTITY = 999;

export const CLINK_WEIGHTS = Object.freeze({ brands: 35, tags: 40, temperature: 25 });
export const CLINK_LABELS = Object.freeze([
  Object.freeze({ min: 80, label: '灵魂搭子' }),
  Object.freeze({ min: 60, label: '很合拍' }),
  Object.freeze({ min: 35, label: '偶尔同频' }),
  Object.freeze({ min: 0, label: '各喝各的' })
]);
export const CLINK_EMPTY_LABEL = '先记几杯，再来碰杯';
export const CLINK_INVALID_FRIEND_LABEL = '这张名片读不出来';

/* ---------- 小工具 ---------- */

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/* 白名单标签里绝不允许出现的字符：尖括号（任何 HTML/标签形态的注入都不该借名片传播）、
   C0/C1 控制符、零宽字符与双向控制符（U+061C、U+200B–U+200F、U+202A–U+202E、
   U+2060–U+2069、U+FEFF）以及行/段分隔符。 */
const UNSAFE_LABEL_PATTERN = /[<>\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2069\uFEFF]/;

function codePointLength(value) {
  return Array.from(value).length;
}

/* 清掉控制字符、零宽字符，折叠空白；不做大小写/全半角以外的改写。 */
function cleanText(value) {
  if (value == null) return '';
  let text;
  try {
    text = String(value);
  } catch (error) {
    return '';
  }
  try {
    text = text.normalize('NFKC');
  } catch (error) {
    /* 极老环境没有 normalize：保持原文。 */
  }
  return text
    .replace(/[<>\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2069\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateCodePoints(value, max) {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return chars.slice(0, max).join('').trim();
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function compareLabels(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ---------- 品牌与口味标签清洗规则 ---------- */

const BRAND_PLACEHOLDERS = new Set([
  '未知品牌', '自记咖啡', '未知', '其他', '无', '暂无', 'none', 'unknown', '-', '—', '/'
]);
const BRAND_BRANCH_PATTERN = /[（(【\[][^）)】\]]{0,24}(?:店|门店|分店|门市|地址|电话|手机号|号)[^）)】\]]{0,12}[）)】\]]/g;
const BRAND_AMOUNT_PATTERN = /[¥￥$€£]\s*\d/;
const BRAND_LONG_DIGITS_PATTERN = /\d{5,}/;
const BRAND_URL_PATTERN = /(?:https?:\/\/|www\.)/i;

const TAG_EXCLUSIONS = new Set([
  '热', '冰', '常温', '冷', '温', '温热', '室温', '冰镇', '冷的', '热的',
  '热饮', '冰饮', '冷饮', '常温饮', '冰咖啡', '热咖啡',
  'hot', 'iced', 'ice', 'cold', 'warm', 'room temperature', 'room', 'large', 'medium', 'small', 'venti', 'grande', 'tall',
  '大杯', '中杯', '小杯', '超大杯', '特大杯', '迷你杯', '标准杯', '杯型', '大号', '中号', '小号', '容量',
  '去冰', '少冰', '多冰', '加冰', '减冰', '标准冰', '正常冰', '微冰', '半冰', '多冰少水', '冰量', '温度',
  '默认', '默认规格', '默认配置', '默认浓度', '默认甜度', '默认杯型', '标准', '常规', '正常', '普通', '单杯', '单点',
  '其他', '其它', '未知', '无', '暂无', 'none', '-', '—', '/'
]);
const TAG_SIZE_ONLY_PATTERN = /^(?:(?:超大|特大|大|中|小|标准|迷你)杯|(?:热|冰|冷|常温|温热|室温|冰镇|冷饮|热饮)(?:饮|的|咖啡)?|(?:去|少|多|加|减|微|半|标准|正常|常规)冰)$/;
const TAG_PATTERNS = [
  /^[\d\s.\-+%¥￥$€£#*·_/\\|:：]+$/,
  /[¥￥$€£]\s*\d/,
  /\d{3,}/,
  /\d+\.\d+/,
  /^(?:默认|标准|常规|普通|正常)(?:规格|配置|浓度|甜度|杯型|杯|冰|做法)?$/,
  /^(?:去|少|多|加|减|微|半|标准|正常)冰$/,
  /(?:https?:\/\/|www\.)/i
];

function isOnlySizeOrTemperature(label) {
  const parts = label.toLowerCase().split(/[\s,，、/|·]+/).filter(Boolean);
  if (!parts.length) return true;
  return parts.every(part => TAG_SIZE_ONLY_PATTERN.test(part));
}

function prepareBrand(raw) {
  let label = cleanText(raw);
  if (!label) return '';
  label = label.replace(BRAND_BRANCH_PATTERN, ' ');
  label = label.replace(/^[\-–—_·•*#]+|[\-–—_·•*#]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!label) return '';
  const key = label.toLowerCase();
  if (BRAND_PLACEHOLDERS.has(key)) return '';
  if (BRAND_AMOUNT_PATTERN.test(label) || BRAND_LONG_DIGITS_PATTERN.test(label) || BRAND_URL_PATTERN.test(label)) return '';
  label = truncateCodePoints(label, MAX_CLINK_BRAND_LENGTH);
  return label || '';
}

/* 把品名按括号/分隔符拆成关键词，避免整句被当作标签带出去。 */
function namePieces(raw) {
  const cleaned = cleanText(raw);
  if (!cleaned) return [];
  const separated = cleaned
    .replace(/[（(【\[{]/g, '、')
    .replace(/[）)】\]}]/g, '、');
  return separated
    .split(/[,，、/｜|·•+＋;；:：]+/)
    .map(piece => piece.trim())
    .filter(Boolean);
}

function prepareTag(raw) {
  let label = cleanText(raw);
  if (!label) return '';
  label = label.replace(/^[\-–—_·•*#]+|[\-–—_·•*#]+$/g, '').trim();
  if (!label) return '';
  label = label.replace(/^(?:超大杯|特大杯|大杯|中杯|小杯|标准杯|迷你杯)[\s·\-_]*/, '').trim();
  label = label.replace(/\s*(?:超大杯|特大杯|大杯|中杯|小杯|标准杯|迷你杯|热饮|冰饮|冷饮|常温饮)$/, '').trim();
  label = label.replace(/\s+(?:热|冰|冷|常温|温)$/, '').trim();
  if (!label) return '';
  /* 超长文本直接丢弃而不是截断：不把备注式的长句变成「口味关键词」。 */
  if (codePointLength(label) > MAX_CLINK_TAG_LENGTH) return '';
  const key = label.toLowerCase();
  if (TAG_EXCLUSIONS.has(key)) return '';
  if (isOnlySizeOrTemperature(label)) return '';
  if (TAG_PATTERNS.some(pattern => pattern.test(label))) return '';
  return label;
}

function temperatureBucket(value) {
  const text = cleanText(value).toLowerCase();
  if (!text) return '';
  if (/常温|室温|room|^常$/.test(text)) return 'room';
  if (/冰|冷|ice|cold|chill/.test(text)) return 'ice';
  if (/热|温|hot|warm/.test(text)) return 'hot';
  return '';
}

/* ---------- 摘要（profile） ---------- */

function emptyProfile() {
  return {
    v: CLINK_VERSION,
    cups: 0,
    days: 0,
    brands: [],
    tags: [],
    temperature: { hot: 0, ice: 0, room: 0 }
  };
}

/**
 * 从账本记录构建隐私安全的紧凑摘要。
 * - cups：所有记录 item.quantity 之和（缺省/非法数量按 1 杯计）；
 * - days：按北京时间（Asia/Shanghai）去重后的「有咖啡的日子」数；
 * - brands：按杯数加权、去重后的非空品牌 Top 3，排除占位品牌，最长 16 字；
 * - tags：来自 item.name 的关键词片段（按括号/分隔符拆分）+ item.specs，
 *   每杯记录内去重计数，排除温度/杯型/纯数字/金额/超长文本，最长 12 字，Top 5；
 * - temperature：热/冰/常温分别按 quantity 累加的杯数，未注明温度的记录不计入。
 * 不读取：金额、门店、平台、履约、状态、备注、订单号（id）、来源等任何其它字段。
 */
export function buildClinkProfile(records) {
  const list = Array.isArray(records) ? records : [];
  const profile = emptyProfile();
  const dayKeys = new Set();
  const brandMap = new Map();
  const tagMap = new Map();

  for (const record of list) {
    if (!isPlainObject(record)) continue;
    const item = record.item && typeof record.item === 'object' ? record.item : null;
    if (!item) continue;

    const rawQuantity = Number(item.quantity);
    const quantity = Number.isInteger(rawQuantity) && rawQuantity > 0
      ? Math.min(rawQuantity, MAX_RECORD_QUANTITY)
      : 1;
    profile.cups += quantity;

    if (record.orderedAt != null) {
      try {
        const dayKey = getDateKey(record.orderedAt);
        if (dayKey) dayKeys.add(dayKey);
      } catch (error) {
        /* 无效时间不参与天数统计。 */
      }
    }

    const bucket = temperatureBucket(item.temperature);
    if (bucket) profile.temperature[bucket] += quantity;

    const brand = prepareBrand(record.brand);
    if (brand) {
      const key = brand.toLowerCase();
      const entry = brandMap.get(key);
      if (entry) {
        entry.cups += quantity;
        entry.records += 1;
      } else {
        brandMap.set(key, { label: brand, cups: quantity, records: 1 });
      }
    }

    const seenInRecord = new Set();
    const addTag = raw => {
      const label = prepareTag(raw);
      if (!label) return;
      const key = label.toLowerCase();
      if (seenInRecord.has(key)) return;
      seenInRecord.add(key);
      const entry = tagMap.get(key);
      if (entry) entry.count += 1;
      else tagMap.set(key, { label, count: 1 });
    };
    for (const piece of namePieces(item.name)) addTag(piece);
    if (Array.isArray(item.specs)) {
      for (const spec of item.specs) {
        if (typeof spec === 'string' || typeof spec === 'number') addTag(spec);
      }
    }
  }

  profile.days = dayKeys.size;

  /* 极端的超限数组：按比例收敛温度计数并夹住天数，保持 cups/days/temperature 三者自洽。 */
  if (profile.cups > MAX_CLINK_CUPS) {
    const scale = MAX_CLINK_CUPS / profile.cups;
    profile.temperature.hot = Math.floor(profile.temperature.hot * scale);
    profile.temperature.ice = Math.floor(profile.temperature.ice * scale);
    profile.temperature.room = Math.floor(profile.temperature.room * scale);
    profile.cups = MAX_CLINK_CUPS;
  }
  if (profile.days > MAX_CLINK_DAYS || profile.days > profile.cups) {
    profile.days = Math.min(profile.days, MAX_CLINK_DAYS, profile.cups);
  }

  profile.brands = [...brandMap.values()]
    .sort((a, b) => (b.cups - a.cups) || (b.records - a.records) || compareLabels(a.label, b.label))
    .slice(0, MAX_CLINK_BRANDS)
    .map(entry => entry.label);

  profile.tags = [...tagMap.values()]
    .sort((a, b) => (b.count - a.count)
      || (codePointLength(a.label) - codePointLength(b.label))
      || compareLabels(a.label, b.label))
    .slice(0, MAX_CLINK_TAGS)
    .map(entry => entry.label);

  return profile;
}

/* ---------- 严格校验 ---------- */

const PROFILE_KEYS = Object.freeze(['v', 'cups', 'days', 'brands', 'tags', 'temperature']);
const TEMPERATURE_KEYS = Object.freeze(['hot', 'ice', 'room']);

function hasExactKeys(object, keys) {
  const own = Object.keys(object);
  if (own.length !== keys.length) return false;
  return keys.every(key => Object.prototype.hasOwnProperty.call(object, key));
}

function isCount(value, max) {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

function isCleanLabel(value, maxLength) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value !== value.trim()) return false;
  if (UNSAFE_LABEL_PATTERN.test(value)) return false;
  return codePointLength(value) <= maxLength;
}

function validateLabelList(value, maxItems, maxLength, kind) {
  if (!Array.isArray(value)) return `${kind}列表格式不正确`;
  if (value.length > maxItems) return `${kind}最多只能有 ${maxItems} 项`;
  const seen = new Set();
  for (const item of value) {
    if (!isCleanLabel(item, maxLength)) return `${kind}内容不合法`;
    const key = item.toLowerCase();
    if (seen.has(key)) return `${kind}不能重复`;
    seen.add(key);
  }
  return '';
}

function canonicalProfile(profile) {
  return {
    v: CLINK_VERSION,
    cups: profile.cups,
    days: profile.days,
    brands: profile.brands.slice(),
    tags: profile.tags.slice(),
    temperature: {
      hot: profile.temperature.hot,
      ice: profile.temperature.ice,
      room: profile.temperature.room
    }
  };
}

/**
 * 校验一份摘要。成功返回 { ok: true, profile }（规范化后的新对象），
 * 失败返回 { ok: false, error }，绝不抛异常。
 */
export function validateClinkProfile(profile) {
  if (!isPlainObject(profile)) return { ok: false, error: '名片内容格式不正确' };
  if (!hasExactKeys(profile, PROFILE_KEYS)) {
    return { ok: false, error: profile.v === CLINK_VERSION ? '名片内容包含不支持的字段' : '名片字段不完整' };
  }
  if (profile.v !== CLINK_VERSION) return { ok: false, error: '名片版本不受支持' };
  if (!isCount(profile.cups, MAX_CLINK_CUPS)) return { ok: false, error: '名片杯数不合法' };
  if (!isCount(profile.days, MAX_CLINK_DAYS)) return { ok: false, error: '名片天数不合法' };
  if (profile.days > profile.cups) return { ok: false, error: '名片天数与杯数不一致' };

  const brandError = validateLabelList(profile.brands, MAX_CLINK_BRANDS, MAX_CLINK_BRAND_LENGTH, '品牌');
  if (brandError) return { ok: false, error: brandError };
  const tagError = validateLabelList(profile.tags, MAX_CLINK_TAGS, MAX_CLINK_TAG_LENGTH, '口味标签');
  if (tagError) return { ok: false, error: tagError };

  if (!isPlainObject(profile.temperature)) return { ok: false, error: '名片温度数据格式不正确' };
  if (!hasExactKeys(profile.temperature, TEMPERATURE_KEYS)) return { ok: false, error: '名片温度数据字段不正确' };
  const temperature = profile.temperature;
  if (!isCount(temperature.hot, MAX_CLINK_CUPS)
    || !isCount(temperature.ice, MAX_CLINK_CUPS)
    || !isCount(temperature.room, MAX_CLINK_CUPS)) {
    return { ok: false, error: '名片温度数据不合法' };
  }
  if (temperature.hot + temperature.ice + temperature.room > profile.cups) {
    return { ok: false, error: '名片温度数据与杯数不一致' };
  }
  if (profile.cups === 0 && (profile.brands.length > 0 || profile.tags.length > 0)) {
    return { ok: false, error: '名片杯数与摘要内容不一致' };
  }

  return { ok: true, profile: canonicalProfile(profile) };
}

/* ---------- base64url（纯 JS，无 btoa/atob 依赖，严格规范编码） ---------- */

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let index = 0; index < BASE64URL_ALPHABET.length; index += 1) {
    table[BASE64URL_ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

function bytesToBase64Url(bytes) {
  let output = '';
  const length = bytes.length;
  for (let index = 0; index < length; index += 3) {
    const byte0 = bytes[index];
    const hasByte1 = index + 1 < length;
    const hasByte2 = index + 2 < length;
    const byte1 = hasByte1 ? bytes[index + 1] : 0;
    const byte2 = hasByte2 ? bytes[index + 2] : 0;
    output += BASE64URL_ALPHABET[byte0 >> 2];
    output += BASE64URL_ALPHABET[((byte0 & 0x03) << 4) | (byte1 >> 4)];
    if (hasByte1) output += BASE64URL_ALPHABET[((byte1 & 0x0F) << 2) | (byte2 >> 6)];
    if (hasByte2) output += BASE64URL_ALPHABET[byte2 & 0x3F];
  }
  return output;
}

function base64UrlToBytes(token) {
  const length = token.length;
  if (length % 4 === 1) return null;
  const bytes = new Uint8Array(Math.floor((length * 3) / 4));
  let out = 0;
  for (let index = 0; index < length; index += 4) {
    const c0 = BASE64URL_LOOKUP[token.charCodeAt(index)];
    const c1 = BASE64URL_LOOKUP[token.charCodeAt(index + 1)];
    if (c0 < 0 || c1 < 0) return null;
    bytes[out++] = (c0 << 2) | (c1 >> 4);
    if (index + 2 < length) {
      const c2 = BASE64URL_LOOKUP[token.charCodeAt(index + 2)];
      if (c2 < 0) return null;
      bytes[out++] = ((c1 & 0x0F) << 4) | (c2 >> 2);
      if (index + 3 < length) {
        const c3 = BASE64URL_LOOKUP[token.charCodeAt(index + 3)];
        if (c3 < 0) return null;
        bytes[out++] = ((c2 & 0x03) << 6) | c3;
      } else if ((c2 & 0x03) !== 0) {
        return null; /* 非规范尾部比特，拒绝。 */
      }
    } else if ((c1 & 0x0F) !== 0) {
      return null; /* 非规范尾部比特，拒绝。 */
    }
  }
  return out === bytes.length ? bytes : bytes.subarray(0, out);
}

/* ---------- token 编解码 ---------- */

/**
 * 把已校验的 profile 编成 base64url(UTF-8 JSON)。数据不合法时抛 TypeError，
 * 这是编程错误（正常路径的 profile 来自 buildClinkProfile）。
 */
export function encodeClinkToken(profile) {
  const checked = validateClinkProfile(profile);
  if (!checked.ok) throw new TypeError(`无法生成碰杯名片：${checked.error}`);
  const json = JSON.stringify(checked.profile);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64Url(bytes);
}

/**
 * 解码并严格校验 token。不抛异常：
 * 成功 { ok: true, profile }；失败 { ok: false, error }。
 */
export function decodeClinkToken(token) {
  if (typeof token !== 'string') return { ok: false, error: '名片链接不是文本' };
  if (!token) return { ok: false, error: '名片链接为空' };
  if (token.length > MAX_CLINK_TOKEN_LENGTH) return { ok: false, error: '名片链接过长' };
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return { ok: false, error: '名片链接含有无法识别的字符' };
  if (token.length < 4) return { ok: false, error: '名片链接不完整' };

  const bytes = base64UrlToBytes(token);
  if (!bytes) return { ok: false, error: '名片链接已损坏' };

  let json;
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    return { ok: false, error: '名片链接编码无法识别' };
  }

  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    return { ok: false, error: '名片内容无法解析' };
  }

  return validateClinkProfile(parsed);
}

/* ---------- 链接 ---------- */

/**
 * 纯函数拼链接：不读 location，不校验 base 是否为绝对地址。
 * 会替换掉 base 里已有的 hash，保留 path/query，生成 `${base}#cup=${token}`。
 */
export function buildClinkUrl(baseUrl, token) {
  if (typeof token !== 'string' || !token || token.length > MAX_CLINK_TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new TypeError('无法生成碰杯名片链接：token 不合法');
  }
  const base = String(baseUrl == null ? '' : baseUrl).split('#')[0];
  return `${base}${CLINK_HASH_PREFIX}${token}`;
}

export function buildClinkLink(profile, baseWithoutHash) {
  return buildClinkUrl(baseWithoutHash, encodeClinkToken(profile));
}

/**
 * 从 location.hash 中取出 token；不是 #cup= 开头返回 ''。
 * 先按第一个 & 或 # 截断，再做一次百分号解码并再次截断：
 * 这样 `<token>%26foo`、`<token>&foo=1`、`<token>#journal` 都能取回干净的 token，
 * 解码失败时保留原文交由 decodeClinkToken 给出友好错误。
 */
export function extractClinkToken(hash) {
  const text = typeof hash === 'string' ? hash : '';
  if (!text.startsWith(CLINK_HASH_PREFIX)) return '';
  let token = text.slice(CLINK_HASH_PREFIX.length).split(/[&#]/)[0];
  if (token.includes('%')) {
    try {
      token = decodeURIComponent(token).split(/[&#]/)[0];
    } catch (error) {
      /* 解码失败保留原文，由 decodeClinkToken 的字符白名单兜底。 */
    }
  }
  return token;
}

/* ---------- 合拍度 ---------- */

export function getCompatibilityLabel(score) {
  const value = Number(score);
  if (!Number.isFinite(value)) return CLINK_LABELS[CLINK_LABELS.length - 1].label;
  for (const entry of CLINK_LABELS) {
    if (value >= entry.min) return entry.label;
  }
  return CLINK_LABELS[CLINK_LABELS.length - 1].label;
}

function diceSimilarity(mine, theirs) {
  if (!mine.length || !theirs.length) return 0;
  const myKeys = new Set(mine.map(label => label.toLowerCase()));
  const theirKeys = new Set(theirs.map(label => label.toLowerCase()));
  let shared = 0;
  for (const key of myKeys) if (theirKeys.has(key)) shared += 1;
  const total = myKeys.size + theirKeys.size;
  return total > 0 ? (2 * shared) / total : 0;
}

function temperatureCosine(mine, theirs) {
  const toVector = temperature => {
    const hot = temperature.hot;
    const ice = temperature.ice;
    const room = temperature.room;
    const total = hot + ice + room;
    if (!total) return null;
    return [hot / total, ice / total, room / total];
  };
  const a = toVector(mine);
  const b = toVector(theirs);
  if (!a || !b) return 0;
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const magA = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
  const magB = Math.sqrt(b[0] * b[0] + b[1] * b[1] + b[2] * b[2]);
  if (!magA || !magB) return 0;
  return Math.max(0, Math.min(1, dot / (magA * magB)));
}

/**
 * 娱乐性合拍度（确定性、本地计算）：
 *   score = round(35 * 品牌 Dice + 40 * 口味标签 Dice + 25 * 冷热分布余弦相似度)
 * 相似度都在 0–1，分数最终 clamp 到 0–100 的整数。
 * 标签阈值：>=80 灵魂搭子；>=60 很合拍；>=35 偶尔同频；否则各喝各的。
 * 本机没有记录时 available:false、score:null，并提示先记几杯。
 * 好友名片只在内存里参与计算，不写入任何存储。
 */
export function calcCompatibility(myRecords, friendProfile) {
  const mine = buildClinkProfile(myRecords);
  const checked = validateClinkProfile(friendProfile);

  if (!checked.ok) {
    return {
      available: false,
      score: null,
      label: CLINK_INVALID_FRIEND_LABEL,
      sharedBrands: [],
      sharedTags: [],
      myCups: mine.cups,
      friendCups: 0,
      breakdown: null,
      reason: 'invalid-friend'
    };
  }

  const friend = checked.profile;
  if (mine.cups <= 0) {
    return {
      available: false,
      score: null,
      label: CLINK_EMPTY_LABEL,
      sharedBrands: [],
      sharedTags: [],
      myCups: 0,
      friendCups: friend.cups,
      breakdown: null,
      reason: 'no-records'
    };
  }

  const myBrandKeys = new Set(mine.brands.map(label => label.toLowerCase()));
  const sharedBrands = friend.brands.filter(label => myBrandKeys.has(label.toLowerCase()));
  const myTagKeys = new Set(mine.tags.map(label => label.toLowerCase()));
  const sharedTags = friend.tags.filter(label => myTagKeys.has(label.toLowerCase()));

  const brandSimilarity = diceSimilarity(mine.brands, friend.brands);
  const tagSimilarity = diceSimilarity(mine.tags, friend.tags);
  const temperatureSimilarity = temperatureCosine(mine.temperature, friend.temperature);

  const brandScore = CLINK_WEIGHTS.brands * brandSimilarity;
  const tagScore = CLINK_WEIGHTS.tags * tagSimilarity;
  const temperatureScore = CLINK_WEIGHTS.temperature * temperatureSimilarity;
  const score = Math.max(0, Math.min(100, Math.round(brandScore + tagScore + temperatureScore)));

  return {
    available: true,
    score,
    label: getCompatibilityLabel(score),
    sharedBrands,
    sharedTags,
    myCups: mine.cups,
    friendCups: friend.cups,
    breakdown: {
      brands: round1(brandScore),
      tags: round1(tagScore),
      temperature: round1(temperatureScore)
    },
    reason: ''
  };
}
