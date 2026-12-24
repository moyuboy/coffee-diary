/* 主题皮肤与「我的配色」视图。
   - 读写偏好只经 services/preferences.js；不直接碰 localStorage，不读账本，不发任何请求。
   - 选中主题/色样立即 updatePreferences → apply() → onChange({ source:'user', theme, palette })。
   - 这里只管 html[data-theme]、自定义配色的内联 CSS 变量与 meta[name="theme-color"]；
     不修改其他模块已有的内联样式键。
   - 分享链接只含 customPalette + 名称（#palette=<base64url>）；不触碰 #cup=。 */
import {
  THEMES,
  PALETTE_OPTIONS,
  normalizeThemeId,
  normalizeCustomPalette,
  normalizeCustomPaletteName,
  resolveThemeAppearance,
  buildPaletteShareHash,
  parsePaletteShareCode,
  getThemePaletteCssVars,
  MAX_CUSTOM_PALETTE_NAME
} from '../domain/themes.js';
import { PREFERENCES_STORAGE_KEY, loadPreferences, updatePreferences } from '../services/preferences.js';
import { resolveSeason, SEASONS } from '../domain/appearance.js';
import { openModal, closeModal, copyToClipboard, esc, X_ICON } from './dom.js';

const THEME_DIALOG_ID = 'themeDialog';
const INCOMING_DIALOG_ID = 'paletteIncomingDialog';
const PALETTE_HASH_PREFIX = '#palette=';
const NAME_DEBOUNCE_MS = 260;
const COPY_FEEDBACK_MS = 2000;
const DOT_ORDER = ['paper', 'accent', 'cup', 'stamp'];

const PALETTE_GROUPS = [
  { slot: 'paper', label: '纸色', hint: '页面与纸卡的底色' },
  { slot: 'accent', label: '点缀色', hint: '按钮、标题与胶带' },
  { slot: 'cup', label: '杯釉色', hint: '杯碟与页面的釉色装饰' },
  { slot: 'stamp', label: '印泥色', hint: '印章、判词与选中强调' }
];

/* ---------- 主题卡迷你预览：全部内联 SVG + CSS 变量着色，无外链 ---------- */

function previewSvg(id) {
  switch (id) {
    case 'warm':
      return `
<svg viewBox="0 0 120 78" preserveAspectRatio="xMidYMid slice" focusable="false" aria-hidden="true">
  <rect width="120" height="78" fill="var(--pv-paper)"/>
  <circle cx="103" cy="10" r="30" fill="var(--pv-accent-soft)" opacity=".8"/>
  <g transform="rotate(-3 45 48)">
    <rect x="9" y="27" width="76" height="43" rx="6" fill="var(--pv-paper-light)" stroke="var(--pv-ink)" stroke-opacity=".14" stroke-width="1"/>
    <rect x="16" y="35" width="28" height="3" rx="1.5" fill="var(--pv-ink)" opacity=".7"/>
    <rect x="16" y="42" width="18" height="2" rx="1" fill="var(--pv-ink)" opacity=".28"/>
    <path d="M16 58h58M16 63h40" stroke="var(--pv-ink)" stroke-width="1.5" stroke-linecap="round" opacity=".13"/>
  </g>
  <ellipse cx="48" cy="63" rx="23" ry="4.6" fill="var(--pv-paper)" stroke="var(--pv-stamp-soft)" stroke-width="1.2"/>
  <path d="M30 45h35l-3.2 13.2c-.8 3.3-4.2 5.2-8.8 5.2H42.2c-4.6 0-8-1.9-8.8-5.2L30 45z" fill="var(--pv-glaze)"/>
  <path d="M35 49c1 8.5 3.6 11.5 8 12.4" fill="none" stroke="var(--pv-paper-light)" stroke-width="2.4" stroke-linecap="round" opacity=".42"/>
  <ellipse cx="47.5" cy="45" rx="17.5" ry="4.6" fill="var(--pv-paper-light)"/>
  <ellipse cx="47.5" cy="45.3" rx="14.2" ry="3.3" fill="var(--pv-accent-soft)"/>
  <path d="M47.5 42.6c2.3 2.4 5.4 2.1 5.4 4 0 1.5-2.4 2.7-5.4 2.7s-5.4-1.2-5.4-2.7c0-1.9 3.1-1.6 5.4-4z" fill="var(--pv-accent)" opacity=".88"/>
  <path d="M64.5 48c8.6-.6 9.8 8.8 1 9.4" fill="none" stroke="var(--pv-glaze)" stroke-width="3.4" stroke-linecap="round"/>
  <path d="M42 39c0-3.4 3.2-3.6 3-7M50 39c0-3 3-3.4 2.8-6.4" fill="none" stroke="var(--pv-ink)" stroke-width="1.5" stroke-linecap="round" opacity=".34"/>
  <g transform="rotate(8 99 23)">
    <circle cx="99" cy="23" r="12.5" fill="var(--pv-stamp)"/>
    <circle cx="99" cy="23" r="9" fill="none" stroke="var(--pv-paper-light)" stroke-width="1" opacity=".72"/>
    <path d="M99 16.5v13M92.5 23h13" stroke="var(--pv-paper-light)" stroke-width="1.8" stroke-linecap="round" opacity=".86"/>
  </g>
  <path d="M72 68h26" stroke="var(--pv-accent)" stroke-width="1.6" stroke-linecap="round" opacity=".5"/>
  <rect x="89" y="28" width="20" height="2" rx="1" fill="var(--pv-ink)" opacity=".16"/>
</svg>`;
    case 'pixel':
      return `
<svg viewBox="0 0 120 78" preserveAspectRatio="xMidYMid slice" focusable="false" aria-hidden="true" shape-rendering="crispEdges">
  <rect width="120" height="78" fill="var(--pv-paper)"/>
  <g fill="var(--pv-paper-light)" opacity=".92"><rect x="6" y="6" width="66" height="48"/></g>
  <rect x="6" y="6" width="66" height="4" fill="var(--pv-accent)"/>
  <g fill="var(--pv-ink)" opacity=".22">
    <rect x="12" y="16" width="20" height="2"/><rect x="12" y="21" width="12" height="2"/><rect x="12" y="26" width="28" height="2"/>
  </g>
  <g fill="var(--pv-glow, var(--pv-accent))">
    <rect x="82" y="9" width="10" height="9"/><rect x="86" y="13" width="14" height="7"/><rect x="78" y="13" width="5" height="5"/>
  </g>
  <g fill="var(--pv-accent)"><rect x="88" y="11" width="3" height="3"/><rect x="92" y="15" width="3" height="3"/></g>
  <g fill="var(--pv-glaze)">
    <rect x="38" y="34" width="30" height="6"/>
    <rect x="34" y="40" width="34" height="8"/>
    <rect x="34" y="48" width="38" height="12"/>
    <rect x="38" y="60" width="30" height="4"/>
    <rect x="30" y="48" width="4" height="6"/>
    <rect x="72" y="48" width="4" height="12"/>
    <rect x="76" y="52" width="6" height="7"/>
  </g>
  <g fill="var(--pv-paper-light)"><rect x="40" y="36" width="26" height="3"/></g>
  <g fill="var(--pv-glow, var(--pv-accent))"><rect x="42" y="38" width="22" height="2"/></g>
  <g fill="var(--pv-accent-light, var(--pv-paper-light))" opacity=".5"><rect x="38" y="48" width="4" height="10"/></g>
  <g fill="var(--pv-ink)" opacity=".34">
    <rect x="42" y="28" width="4" height="4"/><rect x="46" y="22" width="4" height="6"/><rect x="52" y="30" width="4" height="4"/><rect x="56" y="24" width="4" height="6"/>
  </g>
  <g transform="translate(86 40)">
    <rect width="23" height="23" fill="var(--pv-stamp)"/>
    <rect x="4" y="4" width="15" height="15" fill="none" stroke="var(--pv-paper-light)" stroke-width="2" opacity=".78"/>
    <rect x="9" y="9" width="5" height="5" fill="var(--pv-paper-light)" opacity=".9"/>
  </g>
  <g fill="var(--pv-ink)" opacity=".18"><rect x="8" y="68" width="30" height="3"/><rect x="42" y="68" width="16" height="3"/></g>
</svg>`;
    case 'lab':
      return `
<svg viewBox="0 0 120 78" preserveAspectRatio="xMidYMid slice" focusable="false" aria-hidden="true">
  <defs>
    <pattern id="pvLabGrid" width="8" height="8" patternUnits="userSpaceOnUse">
      <path d="M8 0H0V8" fill="none" stroke="var(--pv-accent)" stroke-opacity=".2" stroke-width=".7"/>
    </pattern>
  </defs>
  <rect width="120" height="78" fill="var(--pv-paper)"/>
  <rect width="120" height="78" fill="url(#pvLabGrid)"/>
  <rect x="8" y="9" width="66" height="59" rx="3" fill="var(--pv-paper-light)" stroke="var(--pv-accent)" stroke-opacity=".32" stroke-width="1"/>
  <rect x="14" y="15" width="24" height="3" rx="1" fill="var(--pv-accent-ink)" opacity=".82"/>
  <path d="M14 23h54M14 27h38M14 31h46" stroke="var(--pv-ink)" stroke-width="1.2" stroke-linecap="round" opacity=".22"/>
  <g stroke="var(--pv-accent-ink)" stroke-width="1" opacity=".55">
    <path d="M14 38v3M20 38v2M26 38v3M32 38v2M38 38v3M44 38v2M50 38v3M56 38v2M62 38v3"/>
  </g>
  <g transform="translate(20 40)">
    <path d="M13 4h8v9l11 18c1.5 2.5.2 5-2.8 5H4.8c-3 0-4.3-2.5-2.8-5l11-18V4z" fill="var(--pv-paper-light)" stroke="var(--pv-accent-ink)" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M7.6 22h18.8l4.2 7.4c1 1.6.2 3.2-1.8 3.2H5.2c-2 0-2.8-1.6-1.8-3.2L7.6 22z" fill="var(--pv-glaze)" opacity=".86"/>
    <path d="M12 4h10" stroke="var(--pv-accent-ink)" stroke-width="2" stroke-linecap="round"/>
    <path d="M10 27h13" stroke="var(--pv-paper-light)" stroke-width="1.3" stroke-linecap="round" opacity=".65"/>
    <circle cx="14" cy="29.5" r="1.4" fill="var(--pv-paper-light)" opacity=".75"/>
    <circle cx="21" cy="30.5" r="1" fill="var(--pv-paper-light)" opacity=".7"/>
    <g fill="var(--pv-accent)" opacity=".7"><circle cx="15" cy="13" r="1.3"/><circle cx="19" cy="9.5" r="1"/></g>
  </g>
  <g transform="rotate(-5 97 22)">
    <rect x="86" y="10" width="24" height="24" rx="2" fill="var(--pv-stamp)"/>
    <rect x="89" y="13" width="18" height="18" rx="1" fill="none" stroke="var(--pv-paper-light)" stroke-width="1.2" opacity=".72"/>
    <path d="M94 22h8M98 18v8" stroke="var(--pv-paper-light)" stroke-width="2" stroke-linecap="round" opacity=".9"/>
  </g>
  <g stroke="var(--pv-accent-ink)" stroke-width="1.4" stroke-linecap="round" opacity=".55">
    <path d="M87 46h20M87 51h13M88 58l4 4M92 58l-4 4M98 58h8"/>
  </g>
  <rect x="85" y="68" width="24" height="2" rx="1" fill="var(--pv-stamp)" opacity=".55"/>
</svg>`;
    case 'night':
      return `
<svg viewBox="0 0 120 78" preserveAspectRatio="xMidYMid slice" focusable="false" aria-hidden="true">
  <defs>
    <radialGradient id="pvNightGlow" cx="30%" cy="55%" r="55%">
      <stop offset="0%" stop-color="var(--pv-accent)" stop-opacity=".34"/>
      <stop offset="100%" stop-color="var(--pv-accent)" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="pvNightLamp" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="var(--pv-accent)" stop-opacity=".5"/>
      <stop offset="100%" stop-color="var(--pv-accent)" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="120" height="78" fill="var(--pv-paper)"/>
  <circle cx="97" cy="15" r="24" fill="url(#pvNightLamp)"/>
  <g fill="var(--pv-accent-ink)">
    <circle cx="14" cy="12" r="1"/><circle cx="38" cy="8" r=".8" opacity=".7"/><circle cx="70" cy="14" r=".9" opacity=".6"/>
    <circle cx="112" cy="43" r=".8" opacity=".5"/><circle cx="17" cy="58" r=".7" opacity=".5"/><circle cx="58" cy="6" r=".7" opacity=".55"/>
  </g>
  <path d="M100 7a10 10 0 1 0 6.6 15.6A9 9 0 0 1 100 7z" fill="var(--pv-accent)"/>
  <g transform="rotate(-2 46 48)">
    <rect x="9" y="27" width="74" height="43" rx="6" fill="var(--pv-paper-light)" stroke="var(--pv-accent)" stroke-opacity=".24" stroke-width="1"/>
    <rect x="16" y="35" width="26" height="3" rx="1.5" fill="var(--pv-ink)" opacity=".72"/>
    <rect x="16" y="42" width="17" height="2" rx="1" fill="var(--pv-ink)" opacity=".3"/>
    <path d="M16 58h56M16 63h36" stroke="var(--pv-ink)" stroke-width="1.4" stroke-linecap="round" opacity=".12"/>
  </g>
  <circle cx="47" cy="56" r="26" fill="url(#pvNightGlow)"/>
  <ellipse cx="48" cy="65" rx="22" ry="4.4" fill="var(--pv-paper)" stroke="var(--pv-accent)" stroke-opacity=".28" stroke-width="1"/>
  <path d="M31 47h34l-3.1 12.8c-.8 3.2-4.1 5-8.6 5H42.7c-4.5 0-7.8-1.8-8.6-5L31 47z" fill="var(--pv-glaze)"/>
  <path d="M36 51c1 8 3.4 10.8 7.6 11.6" fill="none" stroke="var(--pv-paper-light)" stroke-width="2.2" stroke-linecap="round" opacity=".35"/>
  <ellipse cx="48" cy="47" rx="17" ry="4.4" fill="var(--pv-paper-light)"/>
  <ellipse cx="48" cy="47.2" rx="13.8" ry="3.2" fill="var(--pv-accent)" opacity=".55"/>
  <path d="M64 50c8.4-.5 9.4 8.4 1 9" fill="none" stroke="var(--pv-glaze)" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M42 41c0-3.2 3-3.4 2.8-6.6M50 41c0-2.8 2.8-3.2 2.6-6" fill="none" stroke="var(--pv-ink)" stroke-width="1.5" stroke-linecap="round" opacity=".5"/>
  <g transform="rotate(8 99 62)">
    <rect x="87" y="50" width="24" height="24" rx="4" fill="none" stroke="var(--pv-stamp)" stroke-width="2"/>
    <rect x="91" y="54" width="16" height="16" rx="2" fill="var(--pv-stamp)" opacity=".18"/>
    <path d="M99 55v14M92 62h14" stroke="var(--pv-stamp)" stroke-width="1.8" stroke-linecap="round"/>
  </g>
</svg>`;
    case 'book':
      return `
<svg viewBox="0 0 120 78" preserveAspectRatio="xMidYMid slice" focusable="false" aria-hidden="true">
  <rect width="120" height="78" fill="var(--pv-paper)"/>
  <g stroke="var(--pv-ink)" stroke-opacity=".1" stroke-width="1">
    <path d="M0 12h88M0 20h88M0 28h88M0 36h88M0 44h88M0 52h88M0 60h88M0 68h88"/>
  </g>
  <rect x="9" y="8" width="72" height="62" rx="2" fill="var(--pv-paper-light)" stroke="var(--pv-ink)" stroke-opacity=".22" stroke-width="1"/>
  <path d="M15 8v62" stroke="var(--pv-accent)" stroke-width="1.4" opacity=".55"/>
  <rect x="21" y="17" width="30" height="3" rx="1" fill="var(--pv-ink)" opacity=".7"/>
  <path d="M21 26h44M21 31h32M21 36h48M21 41h26M21 46h40" stroke="var(--pv-ink)" stroke-width="1.2" stroke-linecap="round" opacity=".2"/>
  <path d="M66 8h8v24l-4-4-4 4z" fill="var(--pv-accent)"/>
  <ellipse cx="45" cy="64" rx="22" ry="4.3" fill="var(--pv-paper)" stroke="var(--pv-ink)" stroke-opacity=".16" stroke-width="1"/>
  <path d="M29 45h32l-3 13.2c-.7 3.2-3.8 5-8.2 5H40.2c-4.4 0-7.5-1.8-8.2-5L29 45z" fill="var(--pv-glaze)"/>
  <path d="M34 49c1 8 3.2 10.6 7.2 11.4" fill="none" stroke="var(--pv-paper-light)" stroke-width="2.2" stroke-linecap="round" opacity=".35"/>
  <ellipse cx="45" cy="45" rx="16" ry="4.2" fill="var(--pv-paper-light)"/>
  <ellipse cx="45" cy="45.2" rx="13" ry="3" fill="var(--pv-ink)" opacity=".55"/>
  <path d="M61 48c8.2-.5 9.2 8.2 1 8.8" fill="none" stroke="var(--pv-glaze)" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M40 39.5c0-3 2.8-3.2 2.6-6.2M48 39.5c0-2.6 2.6-3 2.4-5.6" fill="none" stroke="var(--pv-ink)" stroke-width="1.5" stroke-linecap="round" opacity=".36"/>
  <g transform="rotate(-8 98 29)">
    <ellipse cx="98" cy="29" rx="14" ry="18" fill="none" stroke="var(--pv-stamp)" stroke-width="2"/>
    <ellipse cx="98" cy="29" rx="10" ry="13.5" fill="none" stroke="var(--pv-stamp)" stroke-width="1" opacity=".7"/>
    <path d="M98 22v14M92 29h12" stroke="var(--pv-stamp)" stroke-width="1.8" stroke-linecap="round"/>
  </g>
  <path d="M90 60h19M90 65h12" stroke="var(--pv-ink)" stroke-width="1.5" stroke-linecap="round" opacity=".3"/>
</svg>`;
    default:
      return `
<svg viewBox="0 0 120 78" preserveAspectRatio="xMidYMid slice" focusable="false" aria-hidden="true">
  <rect width="120" height="78" fill="var(--pv-paper)"/>
  <circle cx="100" cy="12" r="27" fill="var(--pv-accent-soft)" opacity=".9"/>
  <g transform="rotate(-2 46 46)">
    <rect x="9" y="25" width="76" height="45" rx="5" fill="var(--pv-paper-light)" stroke="var(--pv-ink)" stroke-opacity=".16" stroke-width="1"/>
    <rect x="16" y="33" width="28" height="3" rx="1.5" fill="var(--pv-ink)" opacity=".72"/>
    <rect x="16" y="40" width="16" height="2" rx="1" fill="var(--pv-accent)" opacity=".8"/>
    <path d="M16 62h58M16 67h38" stroke="var(--pv-ink)" stroke-width="1.3" stroke-linecap="round" opacity=".14"/>
  </g>
  <path d="M16 71c18-7 38-6 60-9" fill="none" stroke="var(--pv-accent)" stroke-width="2.4" stroke-linecap="round" opacity=".46"/>
  <ellipse cx="48" cy="63" rx="22" ry="4.4" fill="var(--pv-paper)" stroke="var(--pv-paper-light)" stroke-opacity=".8" stroke-width="1"/>
  <path d="M31 45h34l-3.1 12.8c-.8 3.2-4.1 5-8.6 5H42.7c-4.5 0-7.8-1.8-8.6-5L31 45z" fill="var(--pv-glaze)"/>
  <path d="M36 49c1 8 3.4 10.8 7.6 11.6" fill="none" stroke="var(--pv-paper-light)" stroke-width="2.2" stroke-linecap="round" opacity=".38"/>
  <ellipse cx="48" cy="45" rx="17" ry="4.4" fill="var(--pv-paper-light)"/>
  <ellipse cx="48" cy="45.2" rx="13.8" ry="3.2" fill="var(--pv-accent-soft)"/>
  <path d="M48 42.6c2.3 2.4 5.4 2.1 5.4 4 0 1.5-2.4 2.7-5.4 2.7s-5.4-1.2-5.4-2.7c0-1.9 3.1-1.6 5.4-4z" fill="var(--pv-accent)" opacity=".9"/>
  <path d="M64 48c8.4-.5 9.4 8.4 1 9" fill="none" stroke="var(--pv-glaze)" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M42 39c0-3 3-3.4 2.8-6.4M50 39c0-2.8 2.8-3 2.6-5.8" fill="none" stroke="var(--pv-ink)" stroke-width="1.5" stroke-linecap="round" opacity=".36"/>
  <g transform="rotate(8 98 24)">
    <circle cx="98" cy="24" r="13" fill="var(--pv-stamp)"/>
    <circle cx="98" cy="24" r="9.4" fill="none" stroke="var(--pv-paper-light)" stroke-width="1.1" opacity=".75"/>
    <path d="M98 17.5v13M91.5 24h13" stroke="var(--pv-paper-light)" stroke-width="1.8" stroke-linecap="round" opacity=".9"/>
  </g>
  <g>
    <rect x="86" y="48" width="9" height="9" rx="2" fill="var(--pv-accent)"/>
    <rect x="97" y="48" width="9" height="9" rx="2" fill="var(--pv-glaze)"/>
    <rect x="108" y="48" width="9" height="9" rx="2" fill="var(--pv-stamp)"/>
  </g>
  <rect x="86" y="62" width="31" height="2" rx="1" fill="var(--pv-ink)" opacity=".18"/>
</svg>`;
  }
}

function previewVars(palette) {
  return [
    ['--pv-paper', palette.paper],
    ['--pv-paper-light', palette.paperLight],
    ['--pv-ink', palette.ink],
    ['--pv-ink-soft', palette.inkSoft],
    ['--pv-ink-faint', palette.inkFaint],
    ['--pv-accent', palette.accent],
    ['--pv-accent-ink', palette.accentInk],
    ['--pv-accent-soft', palette.accentSoft],
    ['--pv-accent-light', palette.accentLight || palette.accentSoft],
    ['--pv-glaze', palette.glaze],
    ['--pv-stamp', palette.stamp],
    ['--pv-stamp-deep', palette.stampDeep],
    ['--pv-stamp-soft', palette.stampSoft],
    ['--pv-glow', palette.glow || palette.accent]
  ].map(([key, value]) => `${key}:${value}`).join(';');
}

/* ---------- 小工具 ---------- */

function dotsMarkup(className = 'theme-dot') {
  return DOT_ORDER.map(() => `<span class="${className}"></span>`).join('');
}

function findOptionLabel(slot, id) {
  const list = PALETTE_OPTIONS[slot] || [];
  const option = list.find(item => item.id === id);
  return option ? option.label : id;
}

function findOptionColor(slot, id) {
  const list = PALETTE_OPTIONS[slot] || [];
  const option = list.find(item => item.id === id);
  return option ? option.color : '#CCCCCC';
}

function snapshotPrefs(prefs) {
  const source = prefs && typeof prefs === 'object' ? prefs : {};
  const palette = normalizeCustomPalette(source.customPalette);
  return [
    normalizeThemeId(source.theme),
    palette.paper,
    palette.accent,
    palette.cup,
    palette.stamp,
    normalizeCustomPaletteName(source.customPaletteName)
  ].join('|');
}

export function createThemeView(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
  const doc = typeof document !== 'undefined' ? document : null;
  const win = typeof window !== 'undefined' ? window : null;
  const mountEl = (() => {
    if (!doc) return null;
    if (opts.mount === null) return null;
    if (typeof opts.mount === 'string') return doc.querySelector(opts.mount);
    if (opts.mount && typeof opts.mount.appendChild === 'function') return opts.mount;
    return doc.getElementById('themePickerMount');
  })();

  let destroyed = false;
  let entryWrap = null;
  let entryButton = null;
  let entryNameEl = null;
  let entryTaglineEl = null;
  let entryDots = [];
  let dialog = null;
  let incomingDialog = null;
  let gridEl = null;
  let editorEl = null;
  let nameInput = null;
  let copyButton = null;
  let shareFallback = null;
  let shareUrlArea = null;
  let copyStatus = null;
  let liveDots = [];
  let incomingNameEl = null;
  let incomingColorsEl = null;
  let pendingIncoming = null;
  let lastAppliedSnapshot = null;
  let nameTimer = null;
  let copyTimer = null;
  const ownedVars = new Set();
  const boundListeners = [];

  function listen(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    boundListeners.push([target, type, handler]);
  }

  function notify(change) {
    if (destroyed || !onChange) return;
    try { onChange(change); } catch (error) { /* 回调异常不影响 UI */ }
  }

  function readPrefs() {
    try {
      const prefs = loadPreferences();
      return prefs && typeof prefs === 'object' ? prefs : {};
    } catch (error) {
      return {};
    }
  }

  /* ---------- 入口行 ---------- */

  function buildEntry() {
    if (!mountEl || !doc) return;
    entryWrap = doc.createElement('div');
    entryWrap.className = 'theme-entry-wrap';
    entryButton = doc.createElement('button');
    entryButton.type = 'button';
    entryButton.className = 'theme-entry';
    entryButton.setAttribute('aria-haspopup', 'dialog');
    entryButton.setAttribute('aria-controls', THEME_DIALOG_ID);
    entryButton.innerHTML = [
      '<span class="theme-entry-main">',
      '<span class="theme-entry-top">',
      '<span class="theme-entry-label">手账主题</span>',
      '<span class="theme-entry-name"></span>',
      `<span class="theme-entry-dots" aria-hidden="true">${dotsMarkup()}</span>`,
      '</span>',
      '<span class="theme-entry-tagline"></span>',
      '</span>',
      '<span class="theme-entry-cta" aria-hidden="true">换主题</span>'
    ].join('');
    entryNameEl = entryButton.querySelector('.theme-entry-name');
    entryTaglineEl = entryButton.querySelector('.theme-entry-tagline');
    entryDots = Array.from(entryButton.querySelectorAll('.theme-entry-dots .theme-dot'));
    listen(entryButton, 'click', open);
    entryWrap.appendChild(entryButton);
    if (typeof mountEl.replaceChildren === 'function') mountEl.replaceChildren(entryWrap);
    else {
      mountEl.textContent = '';
      mountEl.appendChild(entryWrap);
    }
  }

  /* ---------- 换装间弹窗 ---------- */

  function buildGrid() {
    const prefs = readPrefs();
    gridEl.innerHTML = THEMES.map(theme => {
      const previewPrefs = theme.id === 'custom' ? { ...prefs, theme: 'custom' } : { theme: theme.id };
      const appearance = resolveThemeAppearance(previewPrefs);
      return [
        `<button class="theme-card" type="button" data-theme-id="${theme.id}" aria-pressed="false" title="${esc(theme.description)}">`,
        `<span class="theme-preview" data-preview-id="${theme.id}" style="${previewVars(appearance.palette)}" aria-hidden="true">${previewSvg(theme.id)}</span>`,
        '<span class="theme-card-copy">',
        `<span class="theme-card-name">${esc(theme.name)}</span>`,
        `<span class="theme-card-tagline">${esc(theme.tagline)}</span>`,
        '</span>',
        '<span class="theme-card-flag" aria-hidden="true">当前</span>',
        '</button>'
      ].join('');
    }).join('');
  }

  function buildEditor() {
    const groups = PALETTE_GROUPS.map(group => {
      const options = (PALETTE_OPTIONS[group.slot] || []).map(option => [
        `<button class="palette-swatch" type="button" data-slot="${group.slot}" data-value="${option.id}" aria-pressed="false" aria-label="${esc(group.label)}：${esc(option.label)}">`,
        `<span class="palette-chip" style="--swatch-color:${option.color}" aria-hidden="true"></span>`,
        `<span class="palette-name">${esc(option.label)}</span>`,
        '</button>'
      ].join('')).join('');
      return [
        `<fieldset class="palette-group" data-slot="${group.slot}">`,
        `<legend>${esc(group.label)}<small>${esc(group.hint)}</small></legend>`,
        `<div class="palette-options">${options}</div>`,
        '</fieldset>'
      ].join('');
    }).join('');

    editorEl = doc.createElement('section');
    editorEl.className = 'palette-editor';
    editorEl.id = 'paletteEditor';
    editorEl.setAttribute('aria-labelledby', 'paletteEditorTitle');
    editorEl.hidden = true;
    editorEl.innerHTML = [
      '<div class="palette-editor-head">',
      '<div>',
      '<h3 class="palette-editor-title" id="paletteEditorTitle">我的配色</h3>',
      '<p class="palette-editor-sub">挑一张纸、一抹点缀、一种杯釉与一方印泥，点一下立刻换上。</p>',
      '</div>',
      `<span class="palette-editor-live" aria-hidden="true">${dotsMarkup()}</span>`,
      '</div>',
      '<label class="palette-name-field" for="customPaletteName">',
      '<span class="palette-name-label">配色名称</span>',
      `<input class="palette-name-input" id="customPaletteName" name="customPaletteName" type="text" maxlength="${MAX_CUSTOM_PALETTE_NAME}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="我的配色" aria-label="我的配色名称">`,
      '</label>',
      `<div class="palette-groups">${groups}</div>`,
      '<div class="palette-share">',
      '<div class="palette-share-actions">',
      '<button class="palette-share-btn" id="copyPaletteCard" type="button">复制配色卡</button>',
      '<span class="palette-share-status sr-only" id="paletteShareStatus" role="status" aria-live="polite"></span>',
      '</div>',
      '<p class="palette-share-hint">朋友打开后会先看到配色卡，确认后才套用到自己的手账，不会碰到你的记录。</p>',
      '<div class="palette-share-fallback" id="paletteShareFallback" hidden>',
      '<label class="palette-share-fallback-label" for="paletteShareUrl">自动复制没成功，长按或全选下面的链接手动复制：</label>',
      '<textarea class="palette-share-url" id="paletteShareUrl" rows="3" readonly aria-label="手动复制配色卡链接"></textarea>',
      '</div>',
      '</div>'
    ].join('');
    nameInput = editorEl.querySelector('#customPaletteName');
    copyButton = editorEl.querySelector('#copyPaletteCard');
    shareFallback = editorEl.querySelector('#paletteShareFallback');
    shareUrlArea = editorEl.querySelector('#paletteShareUrl');
    copyStatus = editorEl.querySelector('#paletteShareStatus');
    liveDots = Array.from(editorEl.querySelectorAll('.palette-editor-live .theme-dot'));

    listen(nameInput, 'input', handleNameInput);
    listen(nameInput, 'blur', handleNameBlur);
    listen(nameInput, 'keydown', handleNameKeydown);
    listen(editorEl, 'click', handleEditorClick);
    listen(copyButton, 'click', handleCopyClick);
    listen(shareUrlArea, 'focus', () => { try { shareUrlArea.select(); } catch (error) { /* ignore */ } });
    listen(shareUrlArea, 'click', () => { try { shareUrlArea.select(); } catch (error) { /* ignore */ } });
  }

  function buildDialog() {
    if (dialog || !doc) return dialog;
    dialog = doc.createElement('dialog');
    dialog.className = 'theme-dialog';
    dialog.id = THEME_DIALOG_ID;
    dialog.setAttribute('aria-labelledby', 'themeDialogTitle');
    dialog.innerHTML = [
      '<div class="theme-dialog-panel">',
      '<div class="theme-dialog-head">',
      '<div class="theme-dialog-heading">',
      '<p class="theme-dialog-kicker">一杯志 · 主题皮肤</p>',
      '<h2 class="theme-dialog-title" id="themeDialogTitle">手账换装间</h2>',
      '<p class="theme-dialog-sub">选一套整本手账的纸、字与杯</p>',
      '</div>',
      `<button class="dialog-close theme-dialog-close" type="button" aria-label="关闭换装间">${X_ICON}</button>`,
      '</div>',
      '<div class="theme-dialog-body">',
      '<div class="theme-grid" role="group" aria-label="主题皮肤"></div>',
      '<div class="palette-editor-slot"></div>',
      '</div>',
      '</div>'
    ].join('');
    gridEl = dialog.querySelector('.theme-grid');
    buildGrid();
    buildEditor();
    const slot = dialog.querySelector('.palette-editor-slot');
    if (slot && editorEl) slot.replaceWith(editorEl);
    doc.body.appendChild(dialog);
    listen(dialog, 'click', handleDialogClick);
    listen(dialog, 'cancel', handleDialogCancel);
    listen(dialog, 'close', handleDialogClose);
    return dialog;
  }

  function releaseScrollLock() {
    if (!doc) return;
    try {
      const root = doc.documentElement;
      if (root.classList.contains('modal-open') && !doc.querySelector('dialog[open]')) {
        root.classList.remove('modal-open');
      }
    } catch (error) { /* ignore */ }
  }

  function closePicker() {
    if (!dialog || !dialog.open) return;
    try { closeModal(dialog); } catch (error) { /* ignore */ }
    releaseScrollLock();
  }

  function open() {
    if (destroyed) return;
    if (incomingDialog && incomingDialog.open) cancelIncoming();
    const prefs = readPrefs();
    const appearance = apply();
    const dlg = buildDialog();
    syncUi(appearance, prefs);
    if (dlg.open) return;
    openModal(dlg);
    const body = dlg.querySelector('.theme-dialog-body');
    if (body && typeof body.scrollTo === 'function') {
      try { body.scrollTo({ top: 0 }); } catch (error) { /* ignore */ }
    }
    const focusTarget = dlg.querySelector('.theme-card.is-active') || dlg.querySelector('.theme-card');
    if (focusTarget && typeof focusTarget.focus === 'function') {
      try { focusTarget.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
    }
  }

  function handleDialogClick(event) {
    const target = event && event.target;
    if (!target) return;
    if (target === dialog) { closePicker(); return; }
    if (typeof target.closest !== 'function') return;
    if (target.closest('.theme-dialog-close')) { closePicker(); return; }
    const card = target.closest('.theme-card');
    if (card && dialog.contains(card)) selectTheme(card.dataset.themeId);
  }

  function handleDialogCancel(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    closePicker();
  }

  function handleDialogClose() {
    releaseScrollLock();
  }

  /* ---------- 选择主题 / 配色 ---------- */

  function selectTheme(id) {
    if (destroyed) return getActiveTheme();
    const next = normalizeThemeId(id);
    const before = readPrefs();
    if (normalizeThemeId(before.theme) === next) {
      return apply();
    }
    const merged = updatePreferences({ theme: next });
    const appearance = apply();
    notify({
      source: 'user',
      theme: appearance.id,
      palette: appearance.palette,
      customPalette: normalizeCustomPalette((merged && merged.customPalette) || readPrefs().customPalette),
      customPaletteName: appearance.name,
      name: appearance.name
    });
    return appearance;
  }

  function handleEditorClick(event) {
    const target = event && event.target;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest('.palette-swatch');
    if (!button || !editorEl || !editorEl.contains(button)) return;
    const slot = button.dataset.slot;
    const value = button.dataset.value;
    if (!PALETTE_GROUPS.some(group => group.slot === slot)) return;
    const optionList = PALETTE_OPTIONS[slot] || [];
    if (!optionList.some(option => option.id === value)) return;
    const prefs = readPrefs();
    const current = normalizeCustomPalette(prefs.customPalette);
    if (current[slot] === value) {
      apply();
      return;
    }
    const nextPalette = { ...current, [slot]: value };
    const merged = updatePreferences({ customPalette: nextPalette });
    const appearance = apply();
    notify({
      source: 'user',
      theme: appearance.id,
      palette: appearance.palette,
      customPalette: normalizeCustomPalette((merged && merged.customPalette) || nextPalette),
      customPaletteName: appearance.name,
      name: appearance.name,
      changedSlot: slot
    });
  }

  /* ---------- 配色名称：输入防抖 + 失焦立即保存 ---------- */

  function clearNameTimer() {
    if (nameTimer != null) {
      win.clearTimeout(nameTimer);
      nameTimer = null;
    }
  }

  function saveName(raw, { forceUi = false } = {}) {
    clearNameTimer();
    const normalized = normalizeCustomPaletteName(raw);
    const before = readPrefs();
    const beforeName = normalizeCustomPaletteName(before.customPaletteName);
    const rawEmpty = typeof raw !== 'string' || !raw.trim();
    if (rawEmpty && forceUi) {
      if (nameInput) nameInput.value = normalized;
      if (beforeName !== normalized) {
        const merged = updatePreferences({ customPaletteName: normalized });
        const appearance = apply({ forceName: true });
        notify({
          source: 'user', theme: appearance.id, palette: appearance.palette,
          customPalette: normalizeCustomPalette(merged.customPalette), customPaletteName: appearance.name, name: appearance.name
        });
      } else {
        apply({ forceName: true });
      }
      return;
    }
    if (rawEmpty) return;
    if (beforeName !== normalized) {
      const merged = updatePreferences({ customPaletteName: normalized });
      const appearance = apply({ forceName: forceUi });
      notify({
        source: 'user', theme: appearance.id, palette: appearance.palette,
        customPalette: normalizeCustomPalette(merged.customPalette), customPaletteName: appearance.name, name: appearance.name
      });
    } else if (forceUi) {
      if (nameInput) nameInput.value = normalized;
      apply({ forceName: true });
    }
  }

  function handleNameInput() {
    if (!nameInput) return;
    const raw = nameInput.value;
    clearNameTimer();
    nameTimer = win.setTimeout(() => { nameTimer = null; saveName(nameInput ? nameInput.value : raw, { forceUi: false }); }, NAME_DEBOUNCE_MS);
  }

  function handleNameBlur() {
    if (!nameInput) return;
    saveName(nameInput.value, { forceUi: true });
  }

  function handleNameKeydown(event) {
    if (!event) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (nameInput) nameInput.blur();
    }
  }

  /* ---------- 复制配色卡 ---------- */

  function buildShareUrl(prefs) {
    const source = typeof location !== 'undefined' ? location : { origin: '', pathname: '' };
    /* 不带当前页的 query（utm / 会话 token / 其他追踪参数）— 分享链接只指向站点与配色 hash。 */
    return `${source.origin}${source.pathname}${buildPaletteShareHash(prefs || readPrefs())}`;
  }

  async function handleCopyClick() {
    if (!copyButton) return;
    clearTimeoutSafeCopy();
    const url = buildShareUrl(readPrefs());
    let ok = false;
    try { ok = await copyToClipboard(url); } catch (error) { ok = false; }
    if (destroyed || !copyButton) return;
    if (shareFallback) shareFallback.hidden = true;
    if (shareUrlArea) shareUrlArea.value = '';
    if (ok) {
      copyButton.classList.add('is-copied');
      copyButton.textContent = '已复制配色卡 ✓';
      if (copyStatus) copyStatus.textContent = '配色卡链接已复制';
      copyTimer = win.setTimeout(() => {
        copyTimer = null;
        if (copyButton) {
          copyButton.classList.remove('is-copied');
          copyButton.textContent = '复制配色卡';
        }
      }, COPY_FEEDBACK_MS);
    } else {
      copyButton.classList.remove('is-copied');
      copyButton.textContent = '复制配色卡';
      if (shareFallback && shareUrlArea) {
        shareFallback.hidden = false;
        shareUrlArea.value = url;
        if (copyStatus) copyStatus.textContent = '自动复制失败，请手动复制配色链接';
        try { shareUrlArea.focus(); shareUrlArea.select(); } catch (error) { /* ignore */ }
      }
    }
  }

  function clearTimeoutSafeCopy() {
    if (copyTimer != null) {
      win.clearTimeout(copyTimer);
      copyTimer = null;
    }
  }

  /* ---------- 朋友配色卡 ---------- */

  function clearPaletteHash() {
    try {
      if (typeof location !== 'undefined' && typeof history !== 'undefined'
        && typeof history.replaceState === 'function'
        && typeof location.hash === 'string' && location.hash.startsWith(PALETTE_HASH_PREFIX)) {
        history.replaceState(null, '', location.pathname + location.search);
      }
    } catch (error) { /* ignore */ }
  }

  function buildIncomingDialog() {
    if (incomingDialog || !doc) return incomingDialog;
    incomingDialog = doc.createElement('dialog');
    incomingDialog.className = 'theme-dialog palette-incoming-dialog';
    incomingDialog.id = INCOMING_DIALOG_ID;
    incomingDialog.setAttribute('aria-labelledby', 'paletteIncomingTitle');
    incomingDialog.innerHTML = [
      '<div class="palette-incoming" id="paletteIncomingCard">',
      '<div class="palette-incoming-head">',
      '<div>',
      '<p class="palette-incoming-kicker">来自朋友的配色卡</p>',
      '<h2 class="palette-incoming-title" id="paletteIncomingTitle">朋友分享了一套配色卡</h2>',
      '</div>',
      `<button class="dialog-close palette-incoming-close" type="button" data-action="dismiss" aria-label="关闭配色卡确认">${X_ICON}</button>`,
      '</div>',
      '<p class="palette-incoming-name" id="paletteIncomingName"></p>',
      '<ul class="palette-incoming-colors" id="paletteIncomingColors" aria-label="配色卡色样"></ul>',
      '<p class="palette-incoming-note">套用后只会换成这套纸色、点缀、杯釉与印泥，不会改动你的咖啡记录。</p>',
      '<p class="palette-incoming-error" id="paletteIncomingError" role="alert" hidden></p>',
      '<div class="palette-incoming-actions">',
      '<button class="btn-outline" type="button" data-action="dismiss">先不用</button>',
      '<button class="btn-solid" type="button" data-action="apply">套用到我的手账</button>',
      '</div>',
      '</div>'
    ].join('');
    doc.body.appendChild(incomingDialog);
    incomingNameEl = incomingDialog.querySelector('#paletteIncomingName');
    incomingColorsEl = incomingDialog.querySelector('#paletteIncomingColors');
    listen(incomingDialog, 'click', handleIncomingClick);
    listen(incomingDialog, 'cancel', handleIncomingCancel);
    listen(incomingDialog, 'close', handleIncomingClose);
    return incomingDialog;
  }

  function renderIncoming(parsed) {
    const dlg = buildIncomingDialog();
    if (!dlg) return;
    const errorEl = dlg.querySelector('#paletteIncomingError');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    const name = parsed.name || '朋友的配色';
    const palette = parsed.palette;
    if (incomingNameEl) incomingNameEl.textContent = name;
    if (incomingColorsEl) {
      const items = [
        { label: '纸色', name: findOptionLabel('paper', palette.paper), color: findOptionColor('paper', palette.paper) },
        { label: '点缀', name: findOptionLabel('accent', palette.accent), color: findOptionColor('accent', palette.accent) },
        { label: '杯釉', name: findOptionLabel('cup', palette.cup), color: findOptionColor('cup', palette.cup) },
        { label: '印泥', name: findOptionLabel('stamp', palette.stamp), color: findOptionColor('stamp', palette.stamp) }
      ];
      incomingColorsEl.innerHTML = items.map(item => [
        '<li>',
        `<span class="palette-incoming-chip" style="background-color:${item.color}" aria-hidden="true"></span>`,
        `<span class="palette-incoming-label">${esc(item.label)}</span>`,
        `<strong class="palette-incoming-value">${esc(item.name)}</strong>`,
        '</li>'
      ].join('')).join('');
    }
  }

  function openIncoming(parsed) {
    if (dialog && dialog.open) closePicker();
    renderIncoming(parsed);
    const dlg = buildIncomingDialog();
    if (!dlg) return;
    if (!dlg.open) openModal(dlg);
    const focusTarget = dlg.querySelector('[data-action="apply"]');
    if (focusTarget && typeof focusTarget.focus === 'function') {
      try { focusTarget.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
    }
  }

  function closeIncoming() {
    if (!incomingDialog || !incomingDialog.open) return;
    try { closeModal(incomingDialog); } catch (error) { /* ignore */ }
    releaseScrollLock();
  }

  function cancelIncoming() {
    pendingIncoming = null;
    clearPaletteHash();
    closeIncoming();
  }

  function applyIncoming() {
    const incoming = pendingIncoming;
    if (!incoming) { closeIncoming(); return getActiveTheme(); }
    const name = incoming.name || '朋友的配色';
    const palette = { ...incoming.palette };
    let merged = null;
    try {
      merged = updatePreferences({ theme: 'custom', customPalette: palette, customPaletteName: name });
    } catch (error) {
      merged = null;
    }
    /* 写盘失败（配额满/禁用存储）时不能假装套用成功并清掉 hash：回读校验，失败留在弹窗里说明原因。 */
    let persisted = null;
    try { persisted = readPrefs(); } catch (error) { persisted = null; }
    const savedPalette = normalizeCustomPalette(persisted ? persisted.customPalette : null);
    const saved = Boolean(persisted)
      && normalizeThemeId(persisted.theme) === 'custom'
      && DOT_ORDER.every(slot => savedPalette[slot] === palette[slot]);
    if (!saved) {
      const dlg = incomingDialog || buildIncomingDialog();
      const errorEl = dlg ? dlg.querySelector('#paletteIncomingError') : null;
      if (errorEl) {
        errorEl.textContent = '主题没能保存：浏览器存储空间不足或不允许写入。清理一些本机数据后再试。';
        errorEl.hidden = false;
      }
      return getActiveTheme();
    }
    const appearance = apply();
    notify({
      source: 'share',
      theme: appearance.id,
      palette: appearance.palette,
      customPalette: normalizeCustomPalette((merged && merged.customPalette) || palette),
      customPaletteName: appearance.name,
      name: appearance.name
    });
    pendingIncoming = null;
    clearPaletteHash();
    closeIncoming();
    return appearance;
  }

  function handleIncomingClick(event) {
    const target = event && event.target;
    if (!target) return;
    if (target === incomingDialog) { cancelIncoming(); return; }
    if (typeof target.closest !== 'function') return;
    const actionEl = target.closest('[data-action]');
    if (!actionEl || !incomingDialog.contains(actionEl)) return;
    const action = actionEl.dataset.action;
    if (action === 'apply') applyIncoming();
    else cancelIncoming();
  }

  function handleIncomingCancel(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    cancelIncoming();
  }

  function handleIncomingClose() {
    pendingIncoming = null;
    releaseScrollLock();
  }

  function checkIncomingPalette() {
    if (destroyed || typeof location === 'undefined') return false;
    const hash = typeof location.hash === 'string' ? location.hash : '';
    if (!hash.startsWith(PALETTE_HASH_PREFIX)) return false;
    const parsed = parsePaletteShareCode(hash);
    clearPaletteHash();
    if (!parsed) return false;
    pendingIncoming = parsed;
    openIncoming(parsed);
    return true;
  }

  function handleHashChange() {
    if (destroyed) return;
    if (typeof location !== 'undefined' && location.hash.startsWith(PALETTE_HASH_PREFIX)) checkIncomingPalette();
  }

  /* ---------- 应用主题、同步 DOM 与跨标签页 ---------- */

  function updateMeta(appearance, prefs) {
    if (!doc) return;
    let meta = doc.querySelector('meta[name="theme-color"]');
    if (!meta && doc.head && typeof doc.createElement === 'function') {
      meta = doc.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      doc.head.appendChild(meta);
    }
    if (!meta) return;
    let color;
    if (appearance.id === 'warm') {
      try {
        const season = resolveSeason(prefs.season);
        color = (SEASONS[season] && SEASONS[season].themeColor) || appearance.palette.paper;
      } catch (error) {
        color = appearance.palette.paper;
      }
    } else {
      color = appearance.palette.paper;
    }
    meta.setAttribute('content', color);
  }

  function syncEntry(appearance) {
    if (!entryButton) return;
    if (entryNameEl) entryNameEl.textContent = appearance.name;
    if (entryTaglineEl) entryTaglineEl.textContent = appearance.tagline;
    for (let i = 0; i < entryDots.length; i += 1) {
      const slot = DOT_ORDER[i];
      const color = appearance.swatch && appearance.swatch[slot];
      if (color) entryDots[i].style.backgroundColor = color;
    }
  }

  function updateCustomPreview(prefs) {
    if (!dialog) return;
    const preview = dialog.querySelector('.theme-preview[data-preview-id="custom"]');
    if (!preview) return;
    const custom = resolveThemeAppearance({ ...prefs, theme: 'custom' });
    preview.setAttribute('style', previewVars(custom.palette));
  }

  function syncUi(appearance, prefs, syncOptions = {}) {
    syncEntry(appearance);
    if (!dialog) return;
    for (const card of dialog.querySelectorAll('.theme-card')) {
      const active = card.dataset.themeId === appearance.id;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    updateCustomPreview(prefs);
    const palette = normalizeCustomPalette(prefs.customPalette);
    if (editorEl) {
      editorEl.hidden = appearance.id !== 'custom';
      for (const button of editorEl.querySelectorAll('.palette-swatch')) {
        const selected = palette[button.dataset.slot] === button.dataset.value;
        button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      }
      for (let i = 0; i < liveDots.length; i += 1) {
        const slot = DOT_ORDER[i];
        const color = appearance.swatch && appearance.swatch[slot];
        if (color) liveDots[i].style.backgroundColor = color;
      }
      if (nameInput) {
        const activeEl = doc && doc.activeElement;
        /* 正在输入时不覆盖光标内容；失焦/强制同步/切换主题时回填规范名称。 */
        if (syncOptions.forceName || activeEl !== nameInput) {
          nameInput.value = normalizeCustomPaletteName(prefs.customPaletteName);
        }
      }
    }
  }

  function apply(optionsForUi = {}) {
    if (destroyed) {
      return resolveThemeAppearance(readPrefs());
    }
    const prefs = readPrefs();
    const appearance = resolveThemeAppearance(prefs);
    const root = doc && doc.documentElement;
    if (root) {
      root.dataset.theme = appearance.id;
      const nextVars = appearance.id === 'custom' ? getThemePaletteCssVars(prefs) : {};
      for (const key of Array.from(ownedVars)) {
        if (!Object.prototype.hasOwnProperty.call(nextVars, key)) {
          root.style.removeProperty(key);
          ownedVars.delete(key);
        }
      }
      for (const [key, value] of Object.entries(nextVars)) {
        root.style.setProperty(key, value);
        ownedVars.add(key);
      }
      if (appearance.id === 'custom') root.dataset.palette = 'custom';
      else root.removeAttribute('data-palette');
    }
    updateMeta(appearance, prefs);
    syncUi(appearance, prefs, optionsForUi);
    lastAppliedSnapshot = snapshotPrefs(prefs);
    return appearance;
  }

  function handleStorageEvent(event) {
    if (destroyed || !event) return;
    if (event.key !== null && event.key !== PREFERENCES_STORAGE_KEY) return;
    const next = readPrefs();
    if (snapshotPrefs(next) === lastAppliedSnapshot) return;
    const appearance = apply();
    notify({
      source: 'storage',
      theme: appearance.id,
      palette: appearance.palette,
      customPalette: normalizeCustomPalette(next.customPalette),
      customPaletteName: appearance.name,
      name: appearance.name
    });
  }

  function refresh() {
    return apply();
  }

  function getActiveTheme() {
    return resolveThemeAppearance(readPrefs());
  }

  function getState() {
    const prefs = readPrefs();
    const appearance = resolveThemeAppearance(prefs);
    return {
      theme: appearance.id,
      appearance,
      name: appearance.name,
      palette: appearance.palette,
      swatch: appearance.swatch,
      customPalette: normalizeCustomPalette(prefs.customPalette),
      customPaletteName: normalizeCustomPaletteName(prefs.customPaletteName),
      open: !!(dialog && dialog.open),
      incomingOpen: !!(incomingDialog && incomingDialog.open),
      pendingIncoming: pendingIncoming
        ? { v: pendingIncoming.v, name: pendingIncoming.name, palette: { ...pendingIncoming.palette } }
        : null
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearNameTimer();
    clearTimeoutSafeCopy();
    for (const [target, type, handler] of boundListeners.splice(0)) {
      try { target.removeEventListener(type, handler); } catch (error) { /* ignore */ }
    }
    if (incomingDialog && incomingDialog.open) {
      try { closeModal(incomingDialog); } catch (error) { /* ignore */ }
    }
    if (dialog && dialog.open) {
      try { closeModal(dialog); } catch (error) { /* ignore */ }
    }
    if (incomingDialog && incomingDialog.parentNode) incomingDialog.parentNode.removeChild(incomingDialog);
    if (dialog && dialog.parentNode) dialog.parentNode.removeChild(dialog);
    if (entryWrap && entryWrap.parentNode) entryWrap.parentNode.removeChild(entryWrap);
    const root = doc && doc.documentElement;
    if (root) {
      for (const key of Array.from(ownedVars)) root.style.removeProperty(key);
      ownedVars.clear();
      root.removeAttribute('data-palette');
      if (root.dataset.theme) delete root.dataset.theme;
    }
    releaseScrollLock();
    entryWrap = null; entryButton = null; entryNameEl = null; entryTaglineEl = null; entryDots = [];
    dialog = null; incomingDialog = null; gridEl = null; editorEl = null; nameInput = null;
    copyButton = null; shareFallback = null; shareUrlArea = null; copyStatus = null; liveDots = [];
    incomingNameEl = null; incomingColorsEl = null; pendingIncoming = null;
  }

  /* ---------- 初始化：先渲染入口/弹窗，再应用主题，最后处理 #palette= ---------- */

  if (doc) {
    buildEntry();
    buildDialog();
    if (win && typeof win.addEventListener === 'function') {
      listen(win, 'storage', handleStorageEvent);
      listen(win, 'hashchange', handleHashChange);
    }
    apply();
    checkIncomingPalette();
  }

  return {
    apply,
    refresh,
    open,
    destroy,
    getActiveTheme,
    getState,
    selectTheme,
    checkIncomingPalette
  };
}

export default createThemeView;
