/* 主题皮肤与「我的配色」纯领域规则。
   只做数据、派生与编码；不碰 DOM、不读写 localStorage、不发请求。
   所有颜色输出统一大写十六进制（#RRGGBB）；所有 ID 与 services/preferences.js 的白名单一致。 */

/* ---------- 颜色工具（仅供本模块与测试校验） ---------- */

const HEX_PATTERN = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function clampByte(value) {
  const rounded = Math.round(Number(value) || 0);
  return Math.max(0, Math.min(255, rounded));
}

function parseHexColor(value) {
  if (typeof value !== 'string') return null;
  const match = HEX_PATTERN.exec(value.trim());
  if (!match) return null;
  let body = match[1];
  if (body.length === 3) body = body.split('').map(ch => ch + ch).join('');
  return {
    r: parseInt(body.slice(0, 2), 16),
    g: parseInt(body.slice(2, 4), 16),
    b: parseInt(body.slice(4, 6), 16)
  };
}

function toHex(r, g, b) {
  const part = (n) => clampByte(n).toString(16).padStart(2, '0').toUpperCase();
  return '#' + part(r) + part(g) + part(b);
}

/* 颜色 b 的权重为 weight（0 → 全是 a，1 → 全是 b）。 */
function mixColor(a, b, weight) {
  const ca = parseHexColor(a);
  const cb = parseHexColor(b);
  if (!ca || !cb) return String(a || '').toUpperCase();
  const w = Math.max(0, Math.min(1, Number(weight) || 0));
  return toHex(
    ca.r + (cb.r - ca.r) * w,
    ca.g + (cb.g - ca.g) * w,
    ca.b + (cb.b - ca.b) * w
  );
}

function relativeLuminance(color) {
  const c = parseHexColor(color);
  if (!c) return 0;
  const channel = (value) => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/* WCAG 2.x 对比度：1–21。非法颜色返回 1（不会误判为通过）。 */
export function getContrastRatio(foreground, background) {
  if (!parseHexColor(foreground) || !parseHexColor(background)) return 1;
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

function meetsContrast(color, backgrounds, minimum) {
  return backgrounds.every(bg => getContrastRatio(color, bg) >= minimum);
}

/* 把颜色向深色 target 逐步混色，直到对全部背景都达到 minimum；返回有效 hex。 */
function deepenUntilReadable(baseColor, backgrounds, minimum, target = '#150D08') {
  let color = parseHexColor(baseColor) ? baseColor.toUpperCase() : '#2A1D15';
  if (meetsContrast(color, backgrounds, minimum)) return color;
  for (let step = 1; step <= 80; step += 1) {
    const weight = 1 - (1 - 0.035) ** step;
    color = mixColor(baseColor, target, weight);
    if (meetsContrast(color, backgrounds, minimum)) return color;
  }
  return mixColor(baseColor, '#000000', 0.96);
}

/* ---------- 白名单色板（ID 与 preferences 一致） ---------- */

export const PALETTE_OPTIONS = Object.freeze({
  paper: Object.freeze([
    Object.freeze({ id: 'cream', label: '暖奶油', color: '#FBF6ED' }),
    Object.freeze({ id: 'ivory', label: '象牙白', color: '#FFF9F0' }),
    Object.freeze({ id: 'blush', label: '浅桃', color: '#FBF0EC' }),
    Object.freeze({ id: 'mint', label: '薄荷', color: '#F0F6F2' }),
    Object.freeze({ id: 'sky', label: '雾蓝', color: '#EFF4F8' }),
    Object.freeze({ id: 'sand', label: '燕麦', color: '#F4ECDD' })
  ]),
  accent: Object.freeze([
    Object.freeze({ id: 'ember', label: '栗橙', color: '#C05A24' }),
    Object.freeze({ id: 'camellia', label: '山茶红', color: '#B84A3A' }),
    Object.freeze({ id: 'moss', label: '苔绿', color: '#4F6B4A' }),
    Object.freeze({ id: 'teal', label: '青瓷', color: '#2B6F7E' }),
    Object.freeze({ id: 'plum', label: '梅子', color: '#7B4B5A' }),
    Object.freeze({ id: 'amber', label: '琥珀', color: '#B07A2A' })
  ]),
  cup: Object.freeze([
    Object.freeze({ id: 'cinnabar', label: '朱砂釉', color: '#B84A2B', glaze: '#B84A2B' }),
    Object.freeze({ id: 'teal', label: '青瓷釉', color: '#2E7E91', glaze: '#2E7E91' }),
    Object.freeze({ id: 'mustard', label: '芥末黄釉', color: '#B88A44', glaze: '#B88A44' }),
    Object.freeze({ id: 'espresso', label: '深咖釉', color: '#6B4A35', glaze: '#6B4A35' }),
    Object.freeze({ id: 'sage', label: '鼠尾草绿', color: '#6B8565', glaze: '#6B8565' }),
    Object.freeze({ id: 'slate', label: '墨蓝釉', color: '#3E4A5C', glaze: '#3E4A5C' })
  ]),
  stamp: Object.freeze([
    Object.freeze({ id: 'cinnabar', label: '朱砂印', color: '#B63A21' }),
    Object.freeze({ id: 'pine', label: '松针印', color: '#356B50' }),
    Object.freeze({ id: 'indigo', label: '靛蓝印', color: '#3C4E82' }),
    Object.freeze({ id: 'ochre', label: '赭石印', color: '#9A6424' }),
    Object.freeze({ id: 'plum', label: '梅子印', color: '#7C3D56' })
  ])
});

/* preferences.js 注释里提到的旧命名，保留为同一份冻结对象的别名。 */
export const THEME_PALETTES = PALETTE_OPTIONS;

export const DEFAULT_CUSTOM_PALETTE = Object.freeze({
  paper: 'cream',
  accent: 'ember',
  cup: 'cinnabar',
  stamp: 'cinnabar'
});

export const DEFAULT_CUSTOM_PALETTE_NAME = '我的配色';
export const MAX_CUSTOM_PALETTE_NAME = 16;

const PALETTE_SLOTS = Object.freeze(['paper', 'accent', 'cup', 'stamp']);
const PALETTE_ID_MAP = (() => {
  const map = {};
  for (const slot of PALETTE_SLOTS) {
    map[slot] = new Set(PALETTE_OPTIONS[slot].map(option => option.id));
  }
  return map;
})();

function findOption(slot, id) {
  return PALETTE_OPTIONS[slot].find(option => option.id === id) || null;
}

/* 名称：剥离控制符、零宽/双向隔离符等不可见格式字符，折叠空白，按码点截到 16 字；空或非法回默认。 */
const PALETTE_NAME_INVISIBLE = /[\u0000-\u001F\u007F-\u009F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u3164\uFFA0\uFE00-\uFE0F\uFFF9-\uFFFB]/g;
const PALETTE_NAME_FORMAT = /[\p{Cf}\p{M}]/gu;

export function normalizeCustomPaletteName(value) {
  if (typeof value !== 'string') return DEFAULT_CUSTOM_PALETTE_NAME;
  let normalized = value;
  try { normalized = value.normalize('NFC'); } catch (error) { /* 保留原文 */ }
  const cleaned = normalized
    .replace(PALETTE_NAME_INVISIBLE, '')
    .replace(PALETTE_NAME_FORMAT, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const text = Array.from(cleaned).slice(0, MAX_CUSTOM_PALETTE_NAME).join('').trim();
  return text || DEFAULT_CUSTOM_PALETTE_NAME;
}

export function normalizeThemeId(value) {
  return typeof value === 'string' && THEME_IDS.includes(value) ? value : 'warm';
}

export function normalizeCustomPalette(value) {
  const result = { ...DEFAULT_CUSTOM_PALETTE };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const slot of PALETTE_SLOTS) {
    const candidate = value[slot];
    if (typeof candidate === 'string' && PALETTE_ID_MAP[slot].has(candidate)) result[slot] = candidate;
  }
  return result;
}

/* ---------- 自定义配色派生 ----------
   纸色永远从浅色纸出发：ink 固定深棕墨色；accentInk / stampDeep 按对比度自动加深，
   保证大字、小字、弱墨、点缀与印泥在各自的纸上都读得清。 */
export function deriveCustomPalette(paletteInput) {
  const ids = normalizeCustomPalette(paletteInput);
  const paper = findOption('paper', ids.paper).color.toUpperCase();
  const accent = findOption('accent', ids.accent).color.toUpperCase();
  const stamp = findOption('stamp', ids.stamp).color.toUpperCase();
  const cup = findOption('cup', ids.cup);
  const glaze = (cup.glaze || cup.color).toUpperCase();

  const paperLight = mixColor(paper, '#FFFFFF', 0.6);
  const ink = deepenUntilReadable(mixColor('#241811', paper, 0.07), [paper, paperLight], 9);
  const inkSoft = deepenUntilReadable(mixColor(ink, paper, 0.22), [paper, paperLight], 5.4);
  const inkFaint = deepenUntilReadable(mixColor(inkSoft, paper, 0.3), [paper, paperLight], 4.8);
  const accentSoft = mixColor(accent, paper, 0.86);
  const accentInk = deepenUntilReadable(accent, [paper, paperLight, accentSoft], 4.9);
  const stampSoft = mixColor(stamp, paper, 0.86);
  const stampDeep = deepenUntilReadable(stamp, [paper, paperLight, stampSoft], 4.9);

  return {
    paper,
    paperLight,
    ink,
    inkSoft,
    inkFaint,
    accent,
    accentInk,
    accentSoft,
    glaze,
    stamp,
    stampDeep,
    stampSoft
  };
}

/* ---------- 主题元数据（顺序即选择器顺序：warm, pixel, lab, night, book, custom） ---------- */

function buildTheme(entry) {
  const palette = Object.freeze({ ...entry.palette });
  return Object.freeze({
    id: entry.id,
    name: entry.name,
    tagline: entry.tagline,
    description: entry.description,
    isDark: !!entry.isDark,
    isPixel: !!entry.isPixel,
    isCustom: !!entry.isCustom,
    swatch: Object.freeze({
      paper: palette.paper,
      paperLight: palette.paperLight,
      accent: palette.accent,
      cup: palette.glaze,
      stamp: palette.stamp
    }),
    palette
  });
}

const WARM_PALETTE = {
  paper: '#FBF6ED', paperLight: '#FFFDF8', ink: '#2F2117', inkSoft: '#5B493C', inkFaint: '#7B6959',
  accent: '#C05A24', accentInk: '#9E4719', accentSoft: '#F7E6D5',
  glaze: '#B84A2B', stamp: '#B63A21', stampDeep: '#9C2F18', stampSoft: '#F8E5DC'
};

/* 像素咖啡屋：供 styles/theme-pixel.css 直接对齐的色板。
   paper / paperLight / ink / accent / stamp / cup(glaze) 按 lead 建议；其余为可读性派生色。 */
const PIXEL_PALETTE = {
  paper: '#F6EBD3', paperLight: '#FFF9E8', ink: '#2A2130', inkSoft: '#55444B', inkFaint: '#6F5C5F',
  accent: '#D24B2E', accentInk: '#A5361F', accentSoft: '#F8DDCC',
  glaze: '#267D75', stamp: '#C83E2B', stampDeep: '#982A1C', stampSoft: '#F7DAD0',
  glow: '#F1B94A'
};

const LAB_PALETTE = {
  paper: '#F3F5EE', paperLight: '#FBFDF7', ink: '#1F2B24', inkSoft: '#3E5246', inkFaint: '#566A5D',
  accent: '#3F6B4D', accentInk: '#2B543A', accentSoft: '#DCEADF',
  glaze: '#2E7E91', stamp: '#A3422A', stampDeep: '#7C2C1B', stampSoft: '#F3DED5'
};

const NIGHT_PALETTE = {
  paper: '#221B16', paperLight: '#2C241D', ink: '#F2E8D5', inkSoft: '#D0C0A9', inkFaint: '#A5947E',
  accent: '#E0A458', accentInk: '#F2BC76', accentSoft: '#3A2B1E',
  glaze: '#D9955A', stamp: '#E07455', stampDeep: '#F2A68C', stampSoft: '#3B241D'
};

const BOOK_PALETTE = {
  paper: '#F1E7D3', paperLight: '#FBF5E7', ink: '#3B2A1E', inkSoft: '#5B4533', inkFaint: '#725C47',
  accent: '#96452A', accentInk: '#80371F', accentSoft: '#F0DCCB',
  glaze: '#9A5E36', stamp: '#A23B25', stampDeep: '#822D19', stampSoft: '#F2DDD1'
};

export const THEMES = Object.freeze([
  buildTheme({
    id: 'warm', name: '暖纸原版',
    tagline: '暖奶油纸上的朱印与彩杯',
    description: '像刚放在咖啡桌上的暖纸手账：象牙白小卡、柔暖阴影与朱红印章，是「一杯志」原本的样子。',
    palette: WARM_PALETTE
  }),
  buildTheme({
    id: 'pixel', name: '像素咖啡屋',
    tagline: '8-bit 像素咖啡屋的收集册',
    description: '奶油底、像素阶梯与青绿釉杯，像一台老掌机里的咖啡小店，热闹但克制。',
    isPixel: true,
    palette: PIXEL_PALETTE
  }),
  buildTheme({
    id: 'lab', name: '手冲实验室',
    tagline: '方格纸、刻度与一杯手冲记录',
    description: '偏冷的方格记录纸、墨绿主色与等宽标签，像在实验室里认真记下每一次粉水比与水温。',
    palette: LAB_PALETTE
  }),
  buildTheme({
    id: 'night', name: '夜读咖啡',
    tagline: '深咖夜色里的一点琥珀暖灯',
    description: '暖黑咖啡纸、奶油色字与琥珀灯色，适合夜里翻账本；所有卡片、输入框与印章都跟着一起暗下来。',
    isDark: true,
    palette: NIGHT_PALETTE
  }),
  buildTheme({
    id: 'book', name: '旧书店',
    tagline: '旧书页、横线纸与棕红书签',
    description: '旧书米黄纸、很淡的横线纸纹与棕红点缀，像从二手书店淘来一本写满批注的旧笔记。',
    palette: BOOK_PALETTE
  }),
  buildTheme({
    id: 'custom', name: DEFAULT_CUSTOM_PALETTE_NAME,
    tagline: '纸、点缀、杯釉与印泥随你挑',
    description: '从精选色板里各挑一种纸色、点缀色、杯釉色与印泥色，调到一页只属于你的手账。',
    isCustom: true,
    palette: deriveCustomPalette(DEFAULT_CUSTOM_PALETTE)
  })
]);

export const THEME_IDS = Object.freeze(THEMES.map(theme => theme.id));

const THEME_MAP = (() => {
  const map = new Map();
  for (const theme of THEMES) map.set(theme.id, theme);
  return map;
})();

/* 永远返回一个主题元数据对象；非法/空值回退 warm。返回冻结对象，不要修改。 */
export function getThemeMeta(id) {
  return THEME_MAP.get(normalizeThemeId(id)) || THEME_MAP.get('warm');
}

/* 把偏好对象解析为最终可用的主题外观。入参可缺字段/非法，永远返回完整结果。 */
export function resolveThemeAppearance(preferences) {
  const prefs = preferences && typeof preferences === 'object' && !Array.isArray(preferences) ? preferences : {};
  const id = normalizeThemeId(prefs.theme);
  const meta = getThemeMeta(id);
  if (id === 'custom') {
    const palette = deriveCustomPalette(normalizeCustomPalette(prefs.customPalette));
    return {
      id,
      name: normalizeCustomPaletteName(prefs.customPaletteName),
      tagline: meta.tagline,
      description: meta.description,
      isDark: false,
      isPixel: false,
      isCustom: true,
      palette,
      swatch: {
        paper: palette.paper,
        paperLight: palette.paperLight,
        accent: palette.accent,
        cup: palette.glaze,
        stamp: palette.stamp
      }
    };
  }
  const palette = { ...meta.palette };
  return {
    id,
    name: meta.name,
    tagline: meta.tagline,
    description: meta.description,
    isDark: meta.isDark,
    isPixel: meta.isPixel,
    isCustom: false,
    palette,
    swatch: { ...meta.swatch }
  };
}

/* ---------- 我的配色 → CSS 变量 ---------- */

/* 仅当主题为 custom 时返回完整变量表（键为 --*，值均为颜色字符串）；其余主题返回 {}。
   变量直接写到 <html> 的 inline style，因此优先级高于所有样式表里的 :root / 主题作用域。 */
export function getThemePaletteCssVars(preferences) {
  const prefs = preferences && typeof preferences === 'object' && !Array.isArray(preferences) ? preferences : {};
  if (normalizeThemeId(prefs.theme) !== 'custom') return {};
  const palette = deriveCustomPalette(normalizeCustomPalette(prefs.customPalette));
  const p = palette;
  const ink = parseHexColor(p.ink);
  const rgba = (alpha) => `rgba(${ink.r}, ${ink.g}, ${ink.b}, ${alpha})`;
  return {
    '--paper': p.paper,
    '--paper-light': p.paperLight,
    '--surface-2': mixColor(p.paper, p.ink, 0.075),
    '--ink': p.ink,
    '--ink-soft': p.inkSoft,
    '--ink-faint': p.inkFaint,
    '--espresso': p.ink,
    '--espresso-dark': mixColor(p.ink, '#000000', 0.2),
    '--stamp': p.stamp,
    '--stamp-deep': p.stampDeep,
    '--stamp-soft': p.stampSoft,
    '--accent': p.accent,
    '--accent-ink': p.accentInk,
    '--accent-soft': p.accentSoft,
    '--accent-light': mixColor(p.accent, p.paper, 0.55),
    '--glaze': p.glaze,
    '--tomato': p.stamp,
    '--tomato-deep': p.stampDeep,
    '--tomato-soft': p.stampSoft,
    '--cream': '#FFFBF2',
    '--cream-soft': 'rgba(255, 251, 242, 0.72)',
    '--green': p.accentInk,
    '--green-bg': p.accentSoft,
    /* 月历 2 级杯印底色：由所选点缀色与纸色混合，避免依赖 CSS color-mix。 */
    '--cal-mid-bg': mixColor(p.accent, p.paper, 0.64),
    '--line': rgba(0.14),
    '--line-strong': rgba(0.26),
    '--input-border': mixColor(p.ink, p.paper, 0.56)
  };
}

/* ---------- 配色卡分享编码：UTF-8 → base64url，无任何记录字段 ---------- */

export const PALETTE_SHARE_PREFIX = '#palette=';
export const MAX_SHARE_CODE_LENGTH = 512;

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function utf8Encode(text) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(text);
  /* 极旧环境兜底：encodeURIComponent + 手动百分号解码。 */
  const encoded = encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const bytes = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i += 1) bytes[i] = encoded.charCodeAt(i) & 0xFF;
  return bytes;
}

function utf8Decode(bytes) {
  if (typeof TextDecoder === 'function') return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(binary));
}

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  let base64;
  if (typeof btoa === 'function') base64 = btoa(binary);
  else if (typeof Buffer !== 'undefined') base64 = Buffer.from(bytes).toString('base64');
  else throw new Error('base64 unavailable');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(code) {
  const padded = code.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (code.length % 4)) % 4);
  if (typeof atob === 'function') {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(padded, 'base64'));
  throw new Error('base64 unavailable');
}

/* 生成 `#palette=<code>`：只含 { v:1, n:名称, p:{paper,accent,cup,stamp} }，不含主题以外任何偏好或记录。 */
export function buildPaletteShareHash(preferences) {
  const prefs = preferences && typeof preferences === 'object' && !Array.isArray(preferences) ? preferences : {};
  const palette = normalizeCustomPalette(prefs.customPalette);
  const name = normalizeCustomPaletteName(prefs.customPaletteName);
  const payload = {
    v: 1,
    n: name,
    p: { paper: palette.paper, accent: palette.accent, cup: palette.cup, stamp: palette.stamp }
  };
  const code = bytesToBase64Url(utf8Encode(JSON.stringify(payload)));
  return PALETTE_SHARE_PREFIX + code;
}

/* 接受 `#palette=<code>`、`palette=<code>` 或纯 code。
   成功返回 { v:1, name, palette }（名称已截断、色号已校验）；任何非法/超长/缺字段/未知字段返回 null。 */
export function parsePaletteShareCode(codeOrHash) {
  if (typeof codeOrHash !== 'string') return null;
  let raw = codeOrHash.trim();
  if (raw.startsWith('#')) raw = raw.slice(1);
  if (raw.startsWith('palette=')) raw = raw.slice('palette='.length);
  if (!raw || raw.length > MAX_SHARE_CODE_LENGTH || !BASE64URL_PATTERN.test(raw)) return null;
  /* base64url 长度 mod 4 === 1 不可能是合法字节序列。 */
  if (raw.length % 4 === 1) return null;
  let payload;
  try {
    const json = utf8Decode(base64UrlToBytes(raw));
    payload = JSON.parse(json);
  } catch (error) {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const topKeys = Object.keys(payload);
  if (topKeys.some(key => key !== 'v' && key !== 'n' && key !== 'p')) return null;
  if (payload.v !== 1) return null;
  if (payload.n !== undefined && typeof payload.n !== 'string') return null;
  const source = payload.p;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const sourceKeys = Object.keys(source);
  if (sourceKeys.length !== PALETTE_SLOTS.length || sourceKeys.some(key => !PALETTE_SLOTS.includes(key))) return null;
  for (const slot of PALETTE_SLOTS) {
    if (typeof source[slot] !== 'string' || !PALETTE_ID_MAP[slot].has(source[slot])) return null;
  }
  return {
    v: 1,
    name: normalizeCustomPaletteName(payload.n),
    palette: normalizeCustomPalette(source)
  };
}
