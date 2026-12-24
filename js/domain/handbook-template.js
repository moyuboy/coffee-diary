/* ==========================================================================
   一杯志 · 同款空白手账模板（纯函数层）
   —— 只把「当前主题皮肤 + 可选的一句寄语」编进 URL hash，供朋友打开后套用同款主题。
   形如：#starter=<base64url(UTF-8 JSON)>

   安全与隐私约定（与 UI 共用）：
   1. payload 只允许 5 个白名单字段：v / theme / p / pn / m。
      绝不读取或携带任何账本记录、金额、门店、杯数、昵称、API Key、Token、时间戳。
   2. encode 前重建白名单对象，decode 后重建白名单对象，不透传未知字段，不合并到原型。
   3. 寄语、配色名只当纯文本：过滤控制符 / 双向控制 / 零宽隐形字符（保留 emoji ZWJ），
      换行折成空格并压缩连续空格，按用户感知字符（grapheme）截断；
      HTML 标签原样保留为普通文字，由 UI 用 textContent 展示，绝不作为 HTML 解析。
   4. 非法输入一律安静返回 null / ''，不抛错。
   5. 本模块无 DOM、无 storage、无网络、无 Date.now / 随机数依赖，可在 Node / 浏览器运行。
   ========================================================================== */
import { normalizeCustomPalette, normalizeThemeId } from './themes.js';

export const TEMPLATE_HASH_PREFIX = '#starter=';
export const TEMPLATE_VERSION = 1;
export const TEMPLATE_MAX_MESSAGE = 80;
export const TEMPLATE_MAX_NAME = 16;
/* 编码后的 code 长度上限；超过则 encodeTemplateCode 返回 ''，由 UI 提示手动/稍后重试。 */
export const TEMPLATE_MAX_CODE_LENGTH = 1200;
/* 解码输入（去掉首尾空白后的 code）长度上限；远大于合法模板长度，用于拒绝超大输入。 */
export const TEMPLATE_MAX_INPUT_LENGTH = 2000;

/* 白名单：与 domain/themes.js 的主题 id 保持一致（warm/pixel/lab/night/book/custom）。 */
const TEMPLATE_THEME_IDS = Object.freeze(['warm', 'pixel', 'lab', 'night', 'book', 'custom']);
const PALETTE_SLOTS = Object.freeze(['paper', 'accent', 'cup', 'stamp']);
const FALLBACK_PALETTE = Object.freeze({ paper: 'cream', accent: 'ember', cup: 'cinnabar', stamp: 'cinnabar' });

const WHITESPACE_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;
/* 零宽空格 / 双向控制符等可见性陷阱：剥离。保留 U+200C ZWNJ、U+200D ZWJ（emoji 与部分文字需要）。
   配色名称落盘/套用前还会在 themes.js 与 preferences.js 中做更强的 NFC + \p{Cf}/\p{M} 清洗，不依赖此处。 */
const INVISIBLE_FORMATS = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g;
const MULTI_SPACE = / {2,}/g;

function isTemplateThemeId(value) {
  return typeof value === 'string' && TEMPLATE_THEME_IDS.includes(value);
}

/* 去掉落单代理项（合法 emoji 代理对会作为完整码点保留）。 */
function stripLoneSurrogates(text) {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code >= 0xD800 && code <= 0xDFFF) continue;
    out += ch;
  }
  return out;
}

/* 以用户感知字符切分：优先 Intl.Segmenter（中文 / emoji / 组合字符都不会被截断成半个）。 */
function splitGraphemes(text) {
  if (typeof Intl !== 'undefined' && Intl && typeof Intl.Segmenter === 'function') {
    try {
      const segmenter = new Intl.Segmenter('zh-Hans', { granularity: 'grapheme' });
      return Array.from(segmenter.segment(text), part => part.segment);
    } catch (error) {
      /* fall through to code points */
    }
  }
  return Array.from(text);
}

function cleanTemplateText(value, maxLength, byCodePoint = false) {
  if (typeof value !== 'string') return '';
  let text = value.replace(WHITESPACE_BREAKS, ' ');
  text = text.replace(CONTROL_CHARS, '').replace(INVISIBLE_FORMATS, '');
  text = stripLoneSurrogates(text).replace(MULTI_SPACE, ' ').trim();
  if (!text) return '';
  const units = byCodePoint ? Array.from(text) : splitGraphemes(text);
  return units.slice(0, maxLength).join('').trim();
}

/* 清洗「开账寄语」：最多 80 个用户感知字符；空字符串表示没有寄语。 */
export function sanitizeTemplateMessage(value) {
  return cleanTemplateText(value, TEMPLATE_MAX_MESSAGE);
}

/* 清洗「我的配色」名称：按 Unicode 码点截到 16 字（与 themes.normalizeCustomPaletteName / 偏好服务一致）；空字符串表示未命名。 */
export function sanitizeTemplateName(value) {
  return cleanTemplateText(value, TEMPLATE_MAX_NAME, true);
}

/* 当前输入会生成的寄语字符数（用于 UI 计数，与 buildTemplatePayload 使用同一套清洗规则）。 */
export function countTemplateMessage(value) {
  const clean = sanitizeTemplateMessage(value);
  return clean ? splitGraphemes(clean).length : 0;
}

/* 把任意 palette 归一成严格四字段 {paper,accent,cup,stamp}；永不抛错。 */
function normalizeTemplatePalette(value) {
  let normalized = null;
  try {
    normalized = normalizeCustomPalette(value);
  } catch (error) {
    normalized = null;
  }
  if (!normalized || typeof normalized !== 'object' || Array.isArray(normalized)) {
    try {
      normalized = normalizeCustomPalette(FALLBACK_PALETTE);
    } catch (error) {
      normalized = null;
    }
  }
  const result = {};
  for (const slot of PALETTE_SLOTS) {
    const candidate = normalized && typeof normalized[slot] === 'string' ? normalized[slot] : '';
    result[slot] = candidate || FALLBACK_PALETTE[slot];
  }
  return result;
}

/* --------------------------------------------------------------------------
   编码：UTF-8 → base64url（无填充，- 与 _，不依赖 btoa / Buffer）
   -------------------------------------------------------------------------- */
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i += 1) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();
const B64_PATTERN = /^[A-Za-z0-9_-]+$/;

function utf8Encode(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
  const bytes = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x7F) {
      bytes.push(cp);
    } else if (cp <= 0x7FF) {
      bytes.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F));
    } else if (cp <= 0xFFFF) {
      bytes.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
    } else {
      bytes.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
    }
  }
  return Uint8Array.from(bytes);
}

/* 严格 UTF-8 解码（fatal）：非法字节 / 过长编码 / 落单代理项全部返回 null。 */
function manualUtf8Decode(bytes) {
  let out = '';
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index++];
    if (first < 0x80) {
      out += String.fromCharCode(first);
      continue;
    }
    let extra;
    let cp;
    let min;
    if (first >= 0xC2 && first <= 0xDF) {
      extra = 1; cp = first & 0x1F; min = 0x80;
    } else if (first >= 0xE0 && first <= 0xEF) {
      extra = 2; cp = first & 0x0F; min = 0x800;
    } else if (first >= 0xF0 && first <= 0xF4) {
      extra = 3; cp = first & 0x07; min = 0x10000;
    } else {
      return null;
    }
    if (index + extra > bytes.length) return null;
    for (let k = 0; k < extra; k += 1) {
      const next = bytes[index++];
      if ((next & 0xC0) !== 0x80) return null;
      cp = (cp << 6) | (next & 0x3F);
    }
    if (cp < min || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return null;
    out += String.fromCodePoint(cp);
  }
  return out;
}

function utf8Decode(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
      return null;
    }
  }
  return manualUtf8Decode(bytes);
}

function encodeBase64Url(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (has1) out += B64_ALPHABET[((b1 & 0x0F) << 2) | (b2 >> 6)];
    if (has2) out += B64_ALPHABET[b2 & 0x3F];
  }
  return out;
}

/* 严格 base64url 解码：只接受无填充的 URL 安全字母表，拒绝非规范尾比特。 */
function decodeBase64Url(code) {
  if (typeof code !== 'string' || !code || !B64_PATTERN.test(code)) return null;
  const remainder = code.length % 4;
  if (remainder === 1) return null;
  const bytes = [];
  const length = code.length;
  for (let i = 0; i < length; i += 4) {
    const c0 = B64_LOOKUP[code.charCodeAt(i)];
    const c1 = B64_LOOKUP[code.charCodeAt(i + 1)];
    const has2 = i + 2 < length;
    const has3 = i + 3 < length;
    const c2 = has2 ? B64_LOOKUP[code.charCodeAt(i + 2)] : 0;
    const c3 = has3 ? B64_LOOKUP[code.charCodeAt(i + 3)] : 0;
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null;
    bytes.push((c0 << 2) | (c1 >> 4));
    if (has2) bytes.push(((c1 & 0x0F) << 4) | (c2 >> 2));
    if (has3) bytes.push(((c2 & 0x03) << 6) | c3);
  }
  /* 非规范尾比特：1 字节余 2 字符时末字符低 4 位须为 0；2 字节余 3 字符时末字符低 2 位须为 0。 */
  if (remainder === 2 && (B64_LOOKUP[code.charCodeAt(length - 1)] & 0x0F) !== 0) return null;
  if (remainder === 3 && (B64_LOOKUP[code.charCodeAt(length - 1)] & 0x03) !== 0) return null;
  return Uint8Array.from(bytes);
}

/* --------------------------------------------------------------------------
   payload 白名单
   -------------------------------------------------------------------------- */

/**
 * 从偏好对象构造模板 payload。只输出白名单字段，任何账本 / 用户数据都不会进入。
 * @param {object} preferences 形如 loadPreferences() 的返回；theme / customPalette / customPaletteName
 * @param {{ message?: string }} [options]
 * @returns {{ v: 1, theme: string, p?: object, pn?: string, m?: string }}
 */
export function buildTemplatePayload(preferences, options = {}) {
  const prefs = preferences && typeof preferences === 'object' && !Array.isArray(preferences) ? preferences : {};
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const themeCandidate = typeof prefs.theme === 'string' && isTemplateThemeId(prefs.theme) ? prefs.theme : 'warm';
  let theme = 'warm';
  try {
    const normalized = normalizeThemeId(themeCandidate);
    if (isTemplateThemeId(normalized)) theme = normalized;
  } catch (error) {
    theme = 'warm';
  }

  const payload = { v: TEMPLATE_VERSION, theme };
  if (theme === 'custom') {
    payload.p = normalizeTemplatePalette(prefs.customPalette);
    const paletteName = sanitizeTemplateName(prefs.customPaletteName);
    if (paletteName) payload.pn = paletteName;
  }
  const message = sanitizeTemplateMessage(opts.message);
  if (message) payload.m = message;
  return payload;
}

/* 编码前再次重建白名单 payload（防止调用方传入带额外字段的对象）。非法版本 / 主题返回 null。 */
function pickPayloadForEncode(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.v !== TEMPLATE_VERSION) return null;
  if (typeof payload.theme !== 'string' || !isTemplateThemeId(payload.theme)) return null;
  let theme = 'warm';
  try {
    const normalized = normalizeThemeId(payload.theme);
    if (isTemplateThemeId(normalized)) theme = normalized;
  } catch (error) {
    return null;
  }
  const result = { v: TEMPLATE_VERSION, theme };
  if (theme === 'custom') {
    result.p = normalizeTemplatePalette(payload.p);
    const paletteName = sanitizeTemplateName(payload.pn);
    if (paletteName) result.pn = paletteName;
  }
  const message = sanitizeTemplateMessage(payload.m);
  if (message) result.m = message;
  return result;
}

/**
 * 把 payload 编成可放进 URL hash 的 base64url code（无 `#starter=` 前缀、无 `=` 填充）。
 * 非法 payload / 编码异常 / 编码后超过 1200 字符时返回 ''。
 */
export function encodeTemplateCode(payload) {
  const safe = pickPayloadForEncode(payload);
  if (!safe) return '';
  let code = '';
  try {
    code = encodeBase64Url(utf8Encode(JSON.stringify(safe)));
  } catch (error) {
    return '';
  }
  if (!code || code.length > TEMPLATE_MAX_CODE_LENGTH) return '';
  return code;
}

/**
 * 解码 code，返回白名单结构 `{ v, theme, customPalette?, paletteName?, message? }`。
 * 只接受 v:1 与白名单主题；任何非法输入返回 null，不抛错。
 */
export function decodeTemplateCode(code) {
  if (typeof code !== 'string') return null;
  const raw = code.trim();
  if (!raw || raw.length > TEMPLATE_MAX_INPUT_LENGTH) return null;
  const bytes = decodeBase64Url(raw);
  if (!bytes) return null;
  const json = utf8Decode(bytes);
  if (json === null) return null;
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.v !== TEMPLATE_VERSION) return null;
  if (!isTemplateThemeId(parsed.theme)) return null;
  let theme = '';
  try {
    theme = normalizeThemeId(parsed.theme);
  } catch (error) {
    return null;
  }
  if (!isTemplateThemeId(theme)) return null;

  /* 重建全新的白名单对象；不 spread 解析结果，避免 __proto__ 等键进入结果。 */
  const result = { v: TEMPLATE_VERSION, theme };
  if (theme === 'custom') {
    result.customPalette = normalizeTemplatePalette(parsed.p);
    const paletteName = sanitizeTemplateName(parsed.pn);
    if (paletteName) result.paletteName = paletteName;
  }
  const message = sanitizeTemplateMessage(parsed.m);
  if (message) result.message = message;
  return result;
}

/* --------------------------------------------------------------------------
   Hash / URL 辅助
   -------------------------------------------------------------------------- */
function getHashFragment(hashOrUrl) {
  if (typeof hashOrUrl !== 'string') return '';
  const index = hashOrUrl.indexOf('#');
  if (index < 0) return '';
  return hashOrUrl.slice(index + 1);
}

/* 是否为「同款手账模板」hash。接受 `#starter=...` 或含该 hash 的完整 URL；`#cup=` 等一律 false。 */
export function isStarterHash(hashOrUrl) {
  return getHashFragment(hashOrUrl).startsWith('starter=');
}

/**
 * 解析 `#starter=...`、完整 URL 中携带的 `#starter=...`。
 * 不是模板 hash 或解码校验失败时返回 null。
 */
export function parseTemplateHash(hashOrUrl) {
  if (!isStarterHash(hashOrUrl)) return null;
  const fragment = getHashFragment(hashOrUrl);
  const code = fragment.slice('starter='.length);
  return decodeTemplateCode(code);
}

/**
 * 生成 `'#starter=' + code`；无法编码（空 / 超长）时返回 ''。
 * 只包含主题与寄语，绝不带 `cup=` 等任何其他参数。
 */
export function buildTemplateHash(preferences, options = {}) {
  const payload = buildTemplatePayload(preferences, options);
  const code = encodeTemplateCode(payload);
  if (!code) return '';
  return TEMPLATE_HASH_PREFIX + code;
}

export default {
  TEMPLATE_HASH_PREFIX,
  TEMPLATE_VERSION,
  TEMPLATE_MAX_MESSAGE,
  TEMPLATE_MAX_NAME,
  TEMPLATE_MAX_CODE_LENGTH,
  TEMPLATE_MAX_INPUT_LENGTH,
  buildTemplatePayload,
  encodeTemplateCode,
  decodeTemplateCode,
  isStarterHash,
  parseTemplateHash,
  buildTemplateHash
};
