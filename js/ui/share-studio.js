/**
 * 一杯志 · 分享工坊（成图模板）
 *
 * createShareStudio({ trigger, getRecords, getPreferences, getAppearance, openRecordForm, getNow, onClose })
 *   → { open(), close(), refresh(), destroy() }
 *
 * - 弹窗动态 append 到 body，只创建一次；可反复 open/close，不泄漏对象 URL / 定时器 / 监听。
 * - 成图统一 1080 × 1440（竖版 3:4）；所有数据先经 domain/share-report.js 白名单建模，
 *   本文件只负责用 getAppearance() 的 hex 色板绘制、导出，不读账本原始金额/门店/备注等字段。
 * - 依赖：dom.js（openModal/closeModal/copyToClipboard）、preferences.js（默认只读 loadPreferences）、
 *   share-report.js（纯模型）、themes.js（缺省时动态加载；lead 注入 getAppearance 时优先用注入）。
 */

import { X_ICON, openModal, closeModal, copyToClipboard } from './dom.js';
import { pad2 } from '../domain/format.js';
import { shiftMonth } from '../domain/calendar.js';
import { loadPreferences } from '../services/preferences.js';
import {
  cleanShareText,
  getBeijingNow,
  countShareableRecords,
  buildReceiptModel,
  buildPostcardModel,
  buildStampModelFromRecords,
  buildMonthlyModel,
  buildShareCopyText
} from '../domain/share-report.js';

export const SHARE_CANVAS_WIDTH = 1080;
export const SHARE_CANVAS_HEIGHT = 1440;
export const SHARE_TEMPLATES = Object.freeze(['receipt', 'postcard', 'stamp', 'monthly']);

const W = SHARE_CANVAS_WIDTH;
const H = SHARE_CANVAS_HEIGHT;

const TEMPLATE_LABELS = Object.freeze({
  receipt: '今日小票',
  postcard: '咖啡明信片',
  stamp: '集章卡',
  monthly: '月度小报'
});
const MONTH_NAMES_CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const PRIVACY_NOTE = '图中只含饮品、口味与统计，不含金额、门店与备注。';

const FONT_SERIF = '"Songti SC", "STZhongsong", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", "Microsoft YaHei", serif';
const FONT_SANS = '"Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft JhengHei", sans-serif';
const FONT_NUM = 'Georgia, "Times New Roman", "Songti SC", "STZhongsong", "SimSun", serif';
const FONT_PIXEL_FALLBACK = '"Zpix", "Fusion Pixel 12px Proportional SC", "Microsoft YaHei", "PingFang SC", monospace';

/* 与 domain/themes.js 的 THEMES[0] 对齐的暖纸回退色板：themes.js 暂不可用 / 注入异常时仍能出图。 */
const FALLBACK_PALETTE = Object.freeze({
  paper: '#FBF6ED', paperLight: '#FFFDF8', ink: '#2F2117', inkSoft: '#5B493C', inkFaint: '#7B6959',
  accent: '#C05A24', accentInk: '#9E4719', accentSoft: '#F7E6D5', glaze: '#B84A2B',
  stamp: '#B63A21', stampDeep: '#9C2F18', stampSoft: '#F8E5DC', glow: '#E8B765'
});
const PALETTE_KEYS = Object.freeze([
  'paper', 'paperLight', 'ink', 'inkSoft', 'inkFaint', 'accent', 'accentInk', 'accentSoft',
  'glaze', 'stamp', 'stampDeep', 'stampSoft', 'glow'
]);
const FALLBACK_APPEARANCE = Object.freeze({
  id: 'warm', name: '暖纸原版', isPixel: false, isDark: false, palette: FALLBACK_PALETTE
});

/* =====================================================================================
 * 颜色工具（纯函数；只处理 hex，供 canvas 与弹窗变量使用）
 * ===================================================================================== */

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeHex(value) {
  if (typeof value !== 'string') return null;
  let text = value.trim();
  if (!/^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(text)) return null;
  if (text.length === 4) text = `#${Array.from(text.slice(1)).map(ch => ch + ch).join('')}`;
  return text.toUpperCase();
}

function hexToRgb(hex) {
  const safe = normalizeHex(hex) || '#000000';
  return [parseInt(safe.slice(1, 3), 16), parseInt(safe.slice(3, 5), 16), parseInt(safe.slice(5, 7), 16)];
}

function toHexChannel(value) {
  return clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0').toUpperCase();
}

function alpha(hex, value) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp(Number(value) || 0, 0, 1)})`;
}

function mix(hexA, hexB, weight = 0.5) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const t = clamp(Number(weight) || 0, 0, 1);
  return `#${toHexChannel(r1 + (r2 - r1) * t)}${toHexChannel(g1 + (g2 - g1) * t)}${toHexChannel(b1 + (b2 - b1) * t)}`;
}

function channelLuminance(channel) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

function contrastRatio(foreground, background) {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const light = Math.max(a, b);
  const dark = Math.min(a, b);
  return (light + 0.05) / (dark + 0.05);
}

/* 在两个主题色里选和底色对比更高的一个作为文字色。 */
function readableOn(background, palette) {
  return contrastRatio(palette.paperLight, background) >= contrastRatio(palette.ink, background)
    ? palette.paperLight
    : palette.ink;
}

/* =====================================================================================
 * 外观归一化 & 主题解析
 * ===================================================================================== */

function normalizeAppearance(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const sourcePalette = source.palette && typeof source.palette === 'object' ? source.palette : {};
  const palette = {};
  for (const key of PALETTE_KEYS) {
    palette[key] = normalizeHex(sourcePalette[key]) || FALLBACK_PALETTE[key];
  }
  if (!normalizeHex(sourcePalette.glow)) palette.glow = mix(palette.accent, palette.paperLight, 0.45);
  const id = cleanShareText(source.id, 24) || 'warm';
  return {
    id,
    name: cleanShareText(source.name, 16) || (id === 'custom' ? '我的配色' : '暖纸原版'),
    isPixel: source.isPixel === true,
    isDark: source.isDark === true,
    palette
  };
}

let themesModulePromise = null;
async function loadDefaultAppearance(preferences) {
  try {
    if (!themesModulePromise) themesModulePromise = import('../domain/themes.js');
    const mod = await themesModulePromise;
    if (mod && typeof mod.resolveThemeAppearance === 'function') return mod.resolveThemeAppearance(preferences);
  } catch (error) {
    themesModulePromise = null;
  }
  return null;
}

function resolveCanvasFonts(appearance) {
  if (!appearance.isPixel) return { title: FONT_SERIF, body: FONT_SANS, num: FONT_NUM };
  let pixelStack = '';
  try {
    if (typeof getComputedStyle === 'function' && typeof document !== 'undefined') {
      const cssValue = getComputedStyle(document.documentElement).getPropertyValue('--font-pixel').trim();
      if (cssValue && cssValue.length < 260 && !/[;{}]/.test(cssValue)) pixelStack = cssValue;
    }
  } catch (error) { /* 读不到变量就用内置回退栈 */ }
  const title = pixelStack
    ? `"ShareStudioPixel", ${pixelStack}, ${FONT_PIXEL_FALLBACK}`
    : `"ShareStudioPixel", ${FONT_PIXEL_FALLBACK}`;
  return { title, body: FONT_SANS, num: title };
}

/* =====================================================================================
 * Canvas 基础：字号、文字、换行、圆角、线条
 * ===================================================================================== */

function setCanvasFont(ctx, size, weight, family, letterSpacing = 0) {
  ctx.font = `${weight} ${size}px ${family}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${letterSpacing}px`;
}

function measureTextWidth(ctx, value, { size = 32, weight = 400, family = FONT_SANS, letterSpacing = 0 } = {}) {
  const str = String(value == null ? '' : value);
  if (!str) return 0;
  ctx.save();
  setCanvasFont(ctx, size, weight, family, letterSpacing);
  const width = ctx.measureText(str).width - (letterSpacing > 0 ? letterSpacing : 0);
  ctx.restore();
  return width;
}

function drawText(ctx, value, x, y, options = {}) {
  const {
    size = 32, weight = 400, family = FONT_SANS, color = '#000000',
    align = 'left', baseline = 'alphabetic', letterSpacing = 0, opacity = 1
  } = options;
  const str = String(value == null ? '' : value);
  if (!str) return 0;
  ctx.save();
  setCanvasFont(ctx, size, weight, family, letterSpacing);
  ctx.textBaseline = baseline;
  ctx.textAlign = 'left';
  ctx.fillStyle = color;
  ctx.globalAlpha *= opacity;
  const width = ctx.measureText(str).width - (letterSpacing > 0 ? letterSpacing : 0);
  let px = x;
  if (align === 'center') px -= width / 2;
  else if (align === 'right') px -= width;
  ctx.fillText(str, px, y);
  ctx.restore();
  return width;
}

const NO_LINE_START = '，。、；：？！）】》」』〉…—·.,;:!?)]}”’%';
const NO_LINE_END = '（【《「『〈([{“‘';

function tokenizeLine(textValue) {
  return String(textValue).match(/[A-Za-z0-9]+(?:['’.\-+&][A-Za-z0-9]+)*|\s+|[^\sA-Za-z0-9]/gu) || [];
}

/**
 * 中文友好的逐字/整词换行。超出 maxLines 时在末行加省略号，且保证带省略号不超宽。
 * @returns {{lines: string[], truncated: boolean}}
 */
function wrapText(ctx, raw, maxWidth, { size = 32, weight = 400, family = FONT_SANS, letterSpacing = 0, maxLines = Infinity } = {}) {
  const source = String(raw == null ? '' : raw).replace(/\s+/gu, ' ').trim();
  if (!source) return { lines: [], truncated: false };
  ctx.save();
  setCanvasFont(ctx, size, weight, family, letterSpacing);
  const atoms = [];
  for (const token of tokenizeLine(source)) {
    if (/^\s+$/u.test(token)) { atoms.push(' '); continue; }
    if (Array.from(token).length > 1 && ctx.measureText(token).width > maxWidth) atoms.push(...Array.from(token));
    else atoms.push(token);
  }
  const lines = [];
  let line = '';
  for (const atom of atoms) {
    if (atom === ' ') {
      if (line && !line.endsWith(' ')) line += ' ';
      continue;
    }
    const candidate = line + atom;
    if (!line.trim() || ctx.measureText(candidate.replace(/\s+$/u, '')).width <= maxWidth) {
      line = candidate;
      continue;
    }
    if (atom.length === 1 && NO_LINE_START.includes(atom)) {
      line = candidate;
      continue;
    }
    let carry = '';
    let base = line.replace(/\s+$/u, '');
    while (base && NO_LINE_END.includes(base[base.length - 1])) {
      carry = base[base.length - 1] + carry;
      base = base.slice(0, -1).replace(/\s+$/u, '');
    }
    lines.push(base || line.replace(/\s+$/u, ''));
    line = carry + atom;
  }
  if (line.trim()) lines.push(line.replace(/\s+$/u, ''));
  ctx.restore();

  let truncated = false;
  let kept = lines;
  if (Number.isFinite(maxLines) && lines.length > maxLines) {
    truncated = true;
    kept = lines.slice(0, Math.max(0, maxLines));
    if (kept.length > 0) {
      ctx.save();
      setCanvasFont(ctx, size, weight, family, letterSpacing);
      let last = kept[kept.length - 1];
      while (last && ctx.measureText(`${last}…`).width > maxWidth) last = Array.from(last).slice(0, -1).join('');
      kept[kept.length - 1] = `${last}…`;
      ctx.restore();
    }
  }
  return { lines: kept, truncated };
}

/* 单行文字超宽时：先缩字号，再省略号。 */
function fitSingleLine(ctx, raw, maxWidth, { sizes, weight = 600, family = FONT_SANS, letterSpacing = 0 } = {}) {
  const list = Array.isArray(sizes) && sizes.length ? sizes : [32];
  for (const size of list) {
    const width = measureTextWidth(ctx, raw, { size, weight, family, letterSpacing });
    if (width <= maxWidth) return { text: String(raw), size };
  }
  const size = list[list.length - 1];
  let text = String(raw);
  while (text && measureTextWidth(ctx, `${text}…`, { size, weight, family, letterSpacing }) > maxWidth) {
    text = Array.from(text).slice(0, -1).join('');
  }
  return { text: `${text}…`, size };
}

function traceRR(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  if (r <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fillRR(ctx, x, y, w, h, radius, color) {
  ctx.save();
  traceRR(ctx, x, y, w, h, radius);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function circle(ctx, cx, cy, radius, color) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(0, radius), 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function ringStroke(ctx, cx, cy, radius, color, width = 3, dash = null) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(0, radius), 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  if (dash) ctx.setLineDash(dash);
  ctx.stroke();
  ctx.restore();
}

function strokeSegment(ctx, x1, y1, x2, y2, color, width = 2, lineCap = 'butt') {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = lineCap;
  ctx.stroke();
  ctx.restore();
}

/* 虚线（短横）与点线（圆点/像素方块）规则线。 */
function dashedRule(ctx, x1, x2, y, color, width = 3, dash = [10, 12], square = false) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = square ? 'butt' : 'round';
  ctx.setLineDash(square ? dash.map(v => Math.max(2, v)) : dash);
  ctx.stroke();
  ctx.restore();
}

function dottedRule(ctx, app, x1, x2, y, color, size = 4, gap = 14) {
  ctx.save();
  ctx.fillStyle = color;
  if (app.isPixel) {
    const step = Math.max(size + gap, 6);
    for (let x = x1; x <= x2 - size + 0.01; x += step) ctx.fillRect(Math.round(x), Math.round(y - size / 2), size, size);
  } else {
    const step = Math.max(size + gap, 4);
    for (let x = x1 + size / 2; x <= x2 - size / 2 + 0.01; x += step) {
      ctx.beginPath();
      ctx.arc(x, y, size / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/* =====================================================================================
 * 通用装饰：背景、星芒、咖啡豆、杯渍、印章
 * ===================================================================================== */

function drawBackdrop(ctx, app, variant = 'default') {
  const p = app.palette;
  ctx.save();
  ctx.fillStyle = p.paper;
  ctx.fillRect(0, 0, W, H);

  if (app.isPixel) {
    const cell = 60;
    const alt = mix(p.paper, p.paperLight, 0.45);
    for (let row = 0; row * cell < H; row += 1) {
      for (let col = 0; col * cell < W; col += 1) {
        if ((row + col) % 2 === 0) {
          ctx.fillStyle = alt;
          ctx.fillRect(col * cell, row * cell, cell, cell);
        }
      }
    }
  } else {
    let grad = ctx.createRadialGradient(W - 70, 40, 20, W - 70, 40, 640);
    grad.addColorStop(0, alpha(p.accent, app.isDark ? 0.24 : 0.17));
    grad.addColorStop(1, alpha(p.accent, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    grad = ctx.createRadialGradient(30, H - 20, 20, 30, H - 20, 620);
    grad.addColorStop(0, alpha(p.glaze, app.isDark ? 0.2 : 0.14));
    grad.addColorStop(1, alpha(p.glaze, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    if (app.id === 'lab' && variant !== 'plain') {
      ctx.strokeStyle = alpha(p.ink, 0.055);
      ctx.lineWidth = 1.5;
      for (let x = 0; x <= W; x += 54) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      for (let y = 0; y <= H; y += 54) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
    } else if (app.id === 'book' && variant !== 'plain') {
      ctx.strokeStyle = alpha(p.ink, 0.05);
      ctx.lineWidth = 2;
      for (let y = 104; y <= H; y += 58) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function drawSparkle(ctx, cx, cy, radius, color, opacity = 1) {
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius);
  ctx.quadraticCurveTo(cx + radius * 0.16, cy - radius * 0.16, cx + radius, cy);
  ctx.quadraticCurveTo(cx + radius * 0.16, cy + radius * 0.16, cx, cy + radius);
  ctx.quadraticCurveTo(cx - radius * 0.16, cy + radius * 0.16, cx - radius, cy);
  ctx.quadraticCurveTo(cx - radius * 0.16, cy - radius * 0.16, cx, cy - radius);
  ctx.fill();
  ctx.restore();
}

function drawPixelSpark(ctx, cx, cy, size, color, opacity = 1) {
  const u = Math.max(3, Math.round(size / 3));
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(cx - 3 * u), Math.round(cy - u), 6 * u, 2 * u);
  ctx.fillRect(Math.round(cx - u), Math.round(cy - 3 * u), 2 * u, 6 * u);
  ctx.restore();
}

function drawBean(ctx, cx, cy, size, rotation, color, highlight) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(0, 0, size, size * 0.68, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = highlight;
  ctx.lineWidth = Math.max(2, size * 0.14);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-size * 0.18, -size * 0.56);
  ctx.bezierCurveTo(size * 0.32, -size * 0.22, -size * 0.32, size * 0.22, size * 0.18, size * 0.56);
  ctx.stroke();
  ctx.restore();
}

function drawCoffeeRing(ctx, cx, cy, radius, color, lineWidth = 10, rotation = 0) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.arc(0, 0, radius, -0.32 * Math.PI, 1.34 * Math.PI);
  ctx.stroke();
  ctx.globalAlpha *= 0.55;
  ctx.lineWidth = Math.max(2, lineWidth * 0.42);
  ctx.beginPath();
  ctx.arc(lineWidth * 0.35, lineWidth * 0.15, radius - lineWidth * 2.3, 0.06 * Math.PI, 1.22 * Math.PI);
  ctx.stroke();
  ctx.restore();
}

/* 圆形/方形主题印章：receipt 的「热饮」、monthly 的「十二月」等。 */
function drawThemeSeal(ctx, app, fonts, { cx, cy, radius, label, sub = '', color = app.palette.stamp, rotation = -0.14, labelSize = 0, subSize = 22 }) {
  const p = app.palette;
  const inkOn = readableOn(color, p);
  const text = String(label == null ? '' : label);
  const chars = Array.from(text).length;
  const hasSub = !!sub;
  const mainSize = labelSize || Math.round(radius * (chars >= 3 ? 0.62 : hasSub ? 0.66 : 0.8));
  const smallSize = Math.min(subSize || 22, Math.round(radius * 0.34));
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  if (app.isPixel) {
    const s = Math.round(radius * 2);
    ctx.fillStyle = alpha(p.ink, 0.9);
    ctx.fillRect(-s / 2 + 8, -s / 2 + 8, s, s);
    ctx.fillStyle = color;
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.strokeStyle = p.ink;
    ctx.lineWidth = 8;
    ctx.strokeRect(-s / 2 + 4, -s / 2 + 4, s - 8, s - 8);
    ctx.strokeStyle = alpha(inkOn, 0.62);
    ctx.lineWidth = 3;
    ctx.strokeRect(-s / 2 + 18, -s / 2 + 18, s - 36, s - 36);
    drawText(ctx, text, 0, hasSub ? -2 : radius * 0.3, { size: mainSize, weight: 800, family: fonts.title, color: inkOn, align: 'center' });
    if (hasSub) drawText(ctx, sub, 0, radius - 24, { size: Math.round(smallSize * 0.92), weight: 700, family: fonts.body, color: alpha(inkOn, 0.88), align: 'center', letterSpacing: 2 });
  } else {
    circle(ctx, 0, 0, radius, color);
    ringStroke(ctx, 0, 0, radius - 8, alpha(inkOn, 0.7), 3);
    drawText(ctx, text, 0, hasSub ? -4 : radius * 0.3, { size: mainSize, weight: 700, family: fonts.title, color: inkOn, align: 'center' });
    if (hasSub) drawText(ctx, sub, 0, radius - 23, { size: smallSize, weight: 600, family: fonts.body, color: alpha(inkOn, 0.9), align: 'center', letterSpacing: 3 });
  }
  ctx.restore();
}

/* 像素圆盘：用于 postcard 的暖色大圆；以 20px 方块阶梯近似。 */
function drawPixelDisc(ctx, cx, cy, radius, color) {
  const unit = 20;
  ctx.save();
  ctx.fillStyle = color;
  const startY = Math.floor((cy - radius) / unit) * unit;
  const endY = Math.ceil((cy + radius) / unit) * unit;
  for (let y = startY; y < endY; y += unit) {
    const dy = y + unit / 2 - cy;
    if (Math.abs(dy) >= radius) continue;
    const half = Math.floor(Math.sqrt(radius * radius - dy * dy) / unit) * unit;
    if (half > 0) ctx.fillRect(Math.round(cx - half), y, half * 2, unit);
  }
  ctx.restore();
}

/* =====================================================================================
 * 咖啡杯插画（杯型/温度/品类驱动；非像素手绘感、像素阶梯风两套）
 * 局部坐标：原点 = 杯碟底部中心，y 向上为负。
 * ===================================================================================== */

function drawCupIllustration(ctx, app, fonts, { cx, baseY, scale = 1, brew = 'other', temperature = 'unknown', ghost = false }) {
  ctx.save();
  ctx.translate(cx, baseY);
  ctx.scale(scale, scale);
  if (ghost) ctx.globalAlpha *= 0.28;
  if (app.isPixel) drawPixelCup(ctx, app, fonts, { brew, temperature });
  else drawSoftCup(ctx, app, { brew, temperature, ghost });
  ctx.restore();
}

function drawSoftCup(ctx, app, { brew, temperature, ghost = false }) {
  const p = app.palette;
  const line = p.ink;
  const bodyFill = p.glaze;
  const coffeeFill = mix(p.ink, p.stamp, 0.35);
  const foamFill = p.paperLight;
  const hot = temperature === 'hot';
  const iced = temperature === 'ice';

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (hot) {
    ctx.strokeStyle = p.inkSoft;
    ctx.globalAlpha *= 0.62;
    ctx.lineWidth = 9;
    const waves = [[-62, -238, 22, 86], [0, -250, -24, 102], [62, -238, 20, 78]];
    for (const [sx, sy, sway, len] of waves) {
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(sx + sway, sy - len * 0.3, sx - sway, sy - len * 0.62, sx + sway * 0.45, sy - len);
      ctx.stroke();
    }
    ctx.globalAlpha /= 0.62;
  }

  if (iced) {
    // 吸管（斜插在杯里）
    ctx.strokeStyle = line;
    ctx.lineWidth = 30;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(38, -204);
    ctx.lineTo(128, -330);
    ctx.stroke();
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.moveTo(38, -204);
    ctx.lineTo(128, -330);
    ctx.stroke();
  }

  // 杯碟
  ctx.beginPath();
  ctx.ellipse(0, -15, 188, 30, 0, 0, Math.PI * 2);
  ctx.fillStyle = mix(p.paperLight, p.glaze, 0.22);
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.globalAlpha *= 0.82;
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.globalAlpha /= 0.82;
  ctx.beginPath();
  ctx.ellipse(0, -18, 122, 15, 0, 0, Math.PI * 2);
  ctx.strokeStyle = alpha(line, 0.2);
  ctx.lineWidth = 3;
  ctx.stroke();

  // 杯把
  ctx.beginPath();
  ctx.ellipse(90, -126, 78, 64, 0, -1.12, 1.12);
  ctx.strokeStyle = line;
  ctx.lineWidth = 32;
  ctx.stroke();
  ctx.strokeStyle = bodyFill;
  ctx.lineWidth = 20;
  ctx.stroke();

  // 杯身
  const traceBody = () => {
    ctx.beginPath();
    ctx.moveTo(-120, -198);
    ctx.bezierCurveTo(-118, -142, -104, -72, -86, -43);
    ctx.quadraticCurveTo(-70, -26, 0, -26);
    ctx.quadraticCurveTo(70, -26, 86, -43);
    ctx.bezierCurveTo(104, -72, 118, -142, 120, -198);
    ctx.closePath();
  };
  traceBody();
  ctx.fillStyle = bodyFill;
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.save();
  traceBody();
  ctx.clip();
  // 奶白釉带
  ctx.fillStyle = alpha(p.paperLight, 0.24);
  ctx.fillRect(-140, -140, 280, 34);
  ctx.fillStyle = alpha(line, 0.16);
  ctx.fillRect(-140, -145, 280, 4);
  ctx.fillRect(-140, -103, 280, 4);
  // 釉面高光
  ctx.strokeStyle = alpha(p.paperLight, 0.4);
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.moveTo(-94, -172);
  ctx.quadraticCurveTo(-96, -138, -80, -82);
  ctx.stroke();
  ctx.restore();

  // 杯口与咖啡液面
  ctx.beginPath();
  ctx.ellipse(0, -198, 120, 27, 0, 0, Math.PI * 2);
  ctx.fillStyle = coffeeFill;
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, -198, 117, 24, 0, 0, Math.PI * 2);
  ctx.clip();
  if (brew === 'milk') {
    // 奶泡爱心拉花
    ctx.fillStyle = foamFill;
    ctx.beginPath();
    ctx.moveTo(0, -180);
    ctx.bezierCurveTo(-10, -187, -34, -192, -34, -205);
    ctx.bezierCurveTo(-34, -217, -10, -218, 0, -206);
    ctx.bezierCurveTo(10, -218, 34, -217, 34, -205);
    ctx.bezierCurveTo(34, -192, 10, -187, 0, -180);
    ctx.fill();
    ctx.fillStyle = alpha(coffeeFill, 0.55);
    ctx.beginPath();
    ctx.ellipse(0, -200, 6, 9, 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.strokeStyle = alpha(foamFill, 0.42);
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-66, -201);
    ctx.quadraticCurveTo(-20, -216, 30, -211);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(56, -196, 8, 0, Math.PI * 2);
    ctx.fillStyle = alpha(foamFill, 0.35);
    ctx.fill();
  }
  ctx.restore();

  if (iced) {
    const cubes = [[-46, -222, -0.22, 58], [34, -238, 0.18, 62]];
    for (const [x, y, rot, size] of cubes) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      fillRR(ctx, -size / 2, -size / 2, size, size * 0.9, 11, alpha(p.paperLight, 0.86));
      ctx.strokeStyle = alpha(line, 0.52);
      ctx.lineWidth = 4;
      traceRR(ctx, -size / 2, -size / 2, size, size * 0.9, 11);
      ctx.stroke();
      ctx.strokeStyle = alpha(p.paperLight, 0.9);
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(-size * 0.24, -size * 0.2);
      ctx.lineTo(-size * 0.24, size * 0.12);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 周边小星芒
  if (!ghost) {
    drawSparkle(ctx, -172, -258, 19, p.accent, 0.95);
    drawSparkle(ctx, 178, -244, 14, p.stamp, 0.95);
    circle(ctx, 196, -292, 5, alpha(p.accent, 0.7));
    circle(ctx, -148, -304, 4, alpha(p.stamp, 0.7));
  }
  ctx.restore();
}

function drawPixelCup(ctx, app, fonts, { brew = 'other', temperature = 'unknown' } = {}) {
  // 本次游戏感：温度驱动，品类通过奶泡/釉带点题。
  const p = app.palette;
  const hot = temperature === 'hot';
  const iced = temperature === 'ice';
  ctx.save();

  // 蒸汽 / 吸管：像素阶梯
  if (hot) {
    ctx.fillStyle = alpha(p.inkSoft, 0.62);
    const steam = [[-84, -250, 22, 22], [-64, -272, 22, 22], [-82, -294, 22, 22],
      [-6, -260, 22, 22], [14, -282, 22, 22], [-4, -304, 22, 22],
      [70, -250, 22, 22], [90, -272, 22, 22], [72, -294, 22, 22]];
    for (const [x, y, w, h] of steam) ctx.fillRect(x, y, w, h);
  }
  if (iced) {
    // 像素吸管：斜向台阶
    ctx.fillStyle = p.ink;
    for (let i = 0; i < 5; i += 1) ctx.fillRect(36 + i * 16, -206 - i * 20, 30, 36);
    ctx.fillStyle = p.accent;
    for (let i = 0; i < 5; i += 1) ctx.fillRect(44 + i * 16, -198 - i * 20, 14, 22);
  }

  // 杯碟（底部）
  ctx.fillStyle = p.ink;
  ctx.fillRect(-186, -18, 372, 18);
  ctx.fillStyle = p.glaze;
  ctx.fillRect(-166, -18, 332, 8);

  // 杯把：evenodd 外环
  ctx.beginPath();
  ctx.rect(112, -168, 62, 96);
  ctx.rect(128, -152, 30, 62);
  ctx.fillStyle = p.ink;
  ctx.fill('evenodd');
  ctx.fillStyle = p.glaze;
  ctx.fillRect(142, -160, 10, 80);

  // 杯身：像素阶梯轮廓
  const outer = [
    [-120, -214], [120, -214], [120, -70], [108, -70], [108, -56], [92, -56], [92, -42], [68, -42],
    [68, -16], [-68, -16], [-68, -42], [-92, -42], [-92, -56], [-108, -56], [-108, -70], [-120, -70]
  ];
  const inner = [
    [-112, -206], [112, -206], [112, -70], [100, -70], [100, -56], [84, -56], [84, -42], [60, -42],
    [60, -24], [-60, -24], [-60, -42], [-84, -42], [-84, -56], [-100, -56], [-100, -70], [-112, -70]
  ];
  const tracePoly = points => {
    ctx.beginPath();
    points.forEach(([x, y], index) => { if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.closePath();
  };
  tracePoly(outer);
  ctx.fillStyle = p.ink;
  ctx.fill();
  tracePoly(inner);
  ctx.fillStyle = p.glaze;
  ctx.fill();

  // 釉带与高光（块状）
  ctx.fillStyle = alpha(p.paperLight, 0.24);
  ctx.fillRect(-104, -138, 208, 28);
  ctx.fillStyle = alpha(p.paperLight, 0.34);
  ctx.fillRect(-90, -178, 12, 30);
  ctx.fillRect(-82, -148, 10, 22);

  // 杯口
  ctx.fillStyle = p.ink;
  ctx.fillRect(-128, -226, 256, 26);
  ctx.fillStyle = p.glaze;
  ctx.fillRect(-120, -226, 240, 8);
  const coffeeFill = mix(p.ink, p.stamp, 0.35);
  ctx.fillStyle = coffeeFill;
  ctx.fillRect(-114, -216, 228, 12);
  if (brew === 'milk') {
    ctx.fillStyle = p.paperLight;
    ctx.fillRect(-60, -216, 32, 12);
    ctx.fillRect(-12, -216, 24, 12);
    ctx.fillRect(28, -216, 32, 12);
    ctx.fillRect(-40, -210, 20, 6);
    ctx.fillRect(8, -210, 24, 6);
  } else {
    ctx.fillStyle = alpha(p.paperLight, 0.55);
    ctx.fillRect(-84, -213, 40, 6);
    ctx.fillRect(46, -213, 26, 6);
  }

  if (iced) {
    // 两块冰：带描边的方块
    const cubes = [[-74, -248, 56], [22, -262, 60]];
    for (const [x, y, size] of cubes) {
      ctx.fillStyle = p.ink;
      ctx.fillRect(x - 6, y - 6, size + 12, size + 10);
      ctx.fillStyle = alpha(p.paperLight, 0.9);
      ctx.fillRect(x, y, size, size - 2);
      ctx.fillStyle = alpha(p.glaze, 0.45);
      ctx.fillRect(x + size - 18, y + 12, 12, size - 26);
      ctx.fillStyle = p.paperLight;
      ctx.fillRect(x + 10, y + 10, 10, 20);
    }
  }

  // 像素星芒
  drawPixelSpark(ctx, -176, -246, 30, p.accent, 0.9);
  drawPixelSpark(ctx, 184, -286, 24, p.stamp, 0.9);
  ctx.fillStyle = alpha(p.accent, 0.8);
  ctx.fillRect(-150, -300, 10, 10);
  ctx.fillRect(154, -224, 10, 10);
  ctx.restore();
}

/* =====================================================================================
 * 明信片邮政元素：齿孔邮票 + 波浪邮戳
 * ===================================================================================== */

function tracePostagePath(ctx, x, y, w, h, notchRadius) {
  const nx = 6;
  const ny = 7;
  const startX = x + (w - nx * 2 * notchRadius) / 2;
  const startY = y + (h - ny * 2 * notchRadius) / 2;
  ctx.beginPath();
  ctx.moveTo(x + 2, y);
  for (let i = 0; i < nx; i += 1) {
    const cx = startX + (i * 2 + 1) * notchRadius;
    ctx.lineTo(cx - notchRadius, y);
    ctx.arc(cx, y, notchRadius, Math.PI, 0, true);
  }
  ctx.lineTo(x + w, y);
  for (let i = 0; i < ny; i += 1) {
    const cy = startY + (i * 2 + 1) * notchRadius;
    ctx.lineTo(x + w, cy - notchRadius);
    ctx.arc(x + w, cy, notchRadius, -Math.PI / 2, -Math.PI * 1.5, true);
  }
  ctx.lineTo(x + w, y + h);
  for (let i = nx - 1; i >= 0; i -= 1) {
    const cx = startX + (i * 2 + 1) * notchRadius;
    ctx.lineTo(cx + notchRadius, y + h);
    ctx.arc(cx, y + h, notchRadius, 0, -Math.PI, true);
  }
  ctx.lineTo(x, y + h);
  for (let i = ny - 1; i >= 0; i -= 1) {
    const cy = startY + (i * 2 + 1) * notchRadius;
    ctx.lineTo(x, cy + notchRadius);
    ctx.arc(x, cy, notchRadius, Math.PI / 2, -Math.PI / 2, true);
  }
  ctx.closePath();
}

function drawPostageStamp(ctx, app, fonts, { cx, cy, w = 172, h = 214, rotation = 0.07, dateShort = '', label = '今日' }) {
  const p = app.palette;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  const x = -w / 2;
  const y = -h / 2;
  if (app.isPixel) {
    // 像素邮票：方形 + 齿孔缺口（evenodd）
    ctx.fillStyle = alpha(p.ink, 0.9);
    ctx.fillRect(x + 8, y + 9, w, h);
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    const hole = 10;
    for (let i = 1; i <= 5; i += 1) {
      const px = x + (w / 6) * i - hole / 2;
      ctx.rect(px, y - hole / 2, hole, hole);
      ctx.rect(px, y + h - hole / 2, hole, hole);
    }
    for (let i = 1; i <= 6; i += 1) {
      const py = y + (h / 7) * i - hole / 2;
      ctx.rect(x - hole / 2, py, hole, hole);
      ctx.rect(x + w - hole / 2, py, hole, hole);
    }
    ctx.fillStyle = p.paperLight;
    ctx.fill('evenodd');
    ctx.strokeStyle = p.ink;
    ctx.lineWidth = 6;
    ctx.strokeRect(x + 20, y + 20, w - 40, h - 40);
    drawText(ctx, '一杯志', 0, y + 58, { size: 22, weight: 700, family: fonts.title, color: p.inkSoft, align: 'center', letterSpacing: 2 });
    ctx.fillStyle = p.ink;
    ctx.fillRect(-44, y + h / 2 - 44 + 8, 88, 80);
    ctx.fillStyle = p.stamp;
    ctx.fillRect(-38, y + h / 2 - 44, 88, 80);
    drawText(ctx, label, 6, y + h / 2 + 10, { size: 36, weight: 800, family: fonts.title, color: readableOn(p.stamp, p), align: 'center' });
    drawText(ctx, dateShort, 0, y + h - 40, { size: 24, weight: 700, family: fonts.title, color: p.ink, align: 'center', letterSpacing: 1 });
  } else {
    ctx.save();
    ctx.translate(6, 8);
    tracePostagePath(ctx, x, y, w, h, 8.5);
    ctx.fillStyle = alpha(p.ink, 0.2);
    ctx.fill();
    ctx.restore();
    tracePostagePath(ctx, x, y, w, h, 8.5);
    ctx.fillStyle = p.paperLight;
    ctx.fill();
    ctx.strokeStyle = alpha(p.ink, 0.28);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = alpha(p.stamp, 0.55);
    ctx.lineWidth = 2.5;
    ctx.strokeRect(x + 22, y + 24, w - 44, h - 48);
    drawText(ctx, '一杯志', 0, y + 58, { size: 21, weight: 600, family: fonts.body, color: p.inkSoft, align: 'center', letterSpacing: 3 });
    circle(ctx, 0, -10, 44, p.stamp);
    ringStroke(ctx, 0, -10, 35, alpha(readableOn(p.stamp, p), 0.74), 2.5);
    drawText(ctx, label, 0, 2, { size: 30, weight: 700, family: fonts.title, color: readableOn(p.stamp, p), align: 'center' });
    drawText(ctx, dateShort, 0, y + h - 38, { size: 22, weight: 600, family: fonts.body, color: p.ink, align: 'center', letterSpacing: 1 });
  }
  ctx.restore();
}

function drawPostmark(ctx, app, fonts, { cx, cy, radius = 68, rotation = -0.16, dateShort = '', label = '今日' }) {
  const p = app.palette;
  const color = p.stamp;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.globalAlpha *= 0.88;
  if (app.isPixel) {
    // 波浪线用像素台阶
    for (let row = 0; row < 4; row += 1) {
      const baseY = -36 + row * 20;
      for (let i = 0; i < 26; i += 1) {
        const wave = [0, 10, 20, 10, 0][i % 5] - 8;
        const x = -radius - 32 - i * 14;
        if (x < -420) break;
        ctx.fillStyle = alpha(color, 0.72);
        ctx.fillRect(x, baseY + wave, 10, 5);
      }
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 6;
    ctx.strokeRect(-radius, -radius, radius * 2, radius * 2);
    ctx.lineWidth = 3;
    ctx.strokeRect(-radius + 10, -radius + 10, radius * 2 - 20, radius * 2 - 20);
    drawText(ctx, label, 0, -4, { size: 36, weight: 800, family: fonts.title, color, align: 'center', letterSpacing: 2 });
    drawText(ctx, dateShort, 0, 32, { size: 20, weight: 700, family: fonts.title, color, align: 'center' });
  } else {
    ctx.strokeStyle = alpha(color, 0.78);
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    for (let row = 0; row < 4; row += 1) {
      const baseY = -32 + row * 20;
      ctx.beginPath();
      for (let i = 0; i <= 70; i += 1) {
        const x = -radius - 26 - i * 4.6;
        if (x < -416) break;
        const y = baseY + Math.sin(i * 0.44) * 5;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ringStroke(ctx, 0, 0, radius, color, 4.5);
    ringStroke(ctx, 0, 0, radius - 9, color, 2);
    drawText(ctx, label, 0, -2, { size: 34, weight: 700, family: fonts.title, color, align: 'center', letterSpacing: 3 });
    drawText(ctx, dateShort, 0, 34, { size: 20, weight: 600, family: fonts.body, color, align: 'center', letterSpacing: 1 });
  }
  ctx.restore();
}

/* =====================================================================================
 * 模板一：今日小票（receipt）
 * ===================================================================================== */

function formatCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 10) / 10);
}

function drawLogoBadge(ctx, app, fonts, { x, y, size = 48, text = '志' }) {
  const p = app.palette;
  if (app.isPixel) {
    ctx.save();
    ctx.fillStyle = alpha(p.ink, 0.9);
    ctx.fillRect(x + 5, y + 5, size, size);
    ctx.fillStyle = p.stamp;
    ctx.fillRect(x, y, size, size);
    ctx.strokeStyle = p.ink;
    ctx.lineWidth = 4;
    ctx.strokeRect(x + 2, y + 2, size - 4, size - 4);
    ctx.restore();
    drawText(ctx, text, x + size / 2, y + size * 0.7, { size: size * 0.56, weight: 800, family: fonts.title, color: readableOn(p.stamp, p), align: 'center' });
  } else {
    fillRR(ctx, x, y, size, size, Math.min(14, size * 0.28), p.stamp);
    drawText(ctx, text, x + size / 2, y + size * 0.71, { size: size * 0.6, weight: 700, family: fonts.title, color: readableOn(p.stamp, p), align: 'center' });
  }
}

function traceReceiptSlip(ctx, x, y, w, h, r, teethHeight = 16, toothWidth = 30) {
  const n = Math.max(1, Math.round(w / toothWidth));
  const tw = w / n;
  const bottom = y + h;
  ctx.beginPath();
  ctx.moveTo(x, y + r);
  if (r > 0) {
    ctx.arcTo(x, y, x + r, y, r);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
  } else {
    ctx.lineTo(x + w, y);
  }
  ctx.lineTo(x + w, bottom - teethHeight);
  for (let i = 0; i < n; i += 1) {
    const xr = x + w - i * tw;
    ctx.lineTo(xr - tw / 2, bottom);
    ctx.lineTo(xr - tw, bottom - teethHeight);
  }
  ctx.lineTo(x, y + r);
  ctx.closePath();
}

function drawReceiptSlip(ctx, app, x, y, w, h, radius) {
  const p = app.palette;
  const teeth = app.isPixel ? 18 : 16;
  const toothW = app.isPixel ? 32 : 30;
  ctx.save();
  if (app.isPixel) {
    ctx.save();
    ctx.translate(12, 12);
    traceReceiptSlip(ctx, x, y, w, h, 0, teeth, toothW);
    ctx.fillStyle = alpha(p.ink, 0.9);
    ctx.fill();
    ctx.restore();
    traceReceiptSlip(ctx, x, y, w, h, 0, teeth, toothW);
    ctx.fillStyle = p.paperLight;
    ctx.fill();
    traceReceiptSlip(ctx, x + 4, y + 4, w - 8, h - 8, 0, teeth, toothW);
    ctx.strokeStyle = p.ink;
    ctx.lineWidth = 8;
    ctx.lineJoin = 'miter';
    ctx.stroke();
  } else {
    ctx.save();
    ctx.shadowColor = app.isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(46, 25, 10, 0.3)';
    ctx.shadowBlur = 52;
    ctx.shadowOffsetY = 22;
    traceReceiptSlip(ctx, x, y, w, h, radius, teeth, toothW);
    ctx.fillStyle = p.paperLight;
    ctx.fill();
    ctx.restore();
    traceReceiptSlip(ctx, x, y, w, h, radius, teeth, toothW);
    ctx.fillStyle = p.paperLight;
    ctx.fill();
    ctx.strokeStyle = alpha(p.ink, app.isDark ? 0.3 : 0.12);
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.restore();
}

function drawReceiptDecorations(ctx, app) {
  const p = app.palette;
  if (app.isPixel) {
    drawPixelSpark(ctx, 62, 138, 40, p.accent, 0.9);
    drawPixelSpark(ctx, 1022, 282, 30, p.stamp, 0.9);
    drawPixelSpark(ctx, 66, 1244, 30, p.stamp, 0.85);
    drawPixelSpark(ctx, 1016, 1172, 36, p.accent, 0.9);
    ctx.fillStyle = alpha(p.accent, 0.82);
    ctx.fillRect(52, 760, 14, 14);
    ctx.fillRect(58, 834, 8, 8);
    ctx.fillRect(1012, 760, 14, 14);
    ctx.fillRect(1018, 830, 8, 8);
  } else {
    drawCoffeeRing(ctx, 96, 126, 112, alpha(p.glaze, 0.36), 13, 0.55);
    drawCoffeeRing(ctx, 1002, 1318, 138, alpha(p.stamp, 0.3), 11, -0.4);
    drawSparkle(ctx, 64, 300, 18, p.accent, 0.85);
    drawSparkle(ctx, 1020, 520, 22, p.stamp, 0.8);
    drawSparkle(ctx, 74, 1100, 16, p.stamp, 0.75);
    drawBean(ctx, 72, 690, 18, -0.55, alpha(p.inkSoft, 0.42), alpha(p.paper, 0.72));
    drawBean(ctx, 1014, 980, 20, 0.5, alpha(p.inkSoft, 0.4), alpha(p.paper, 0.72));
  }
}

const RECEIPT_METRICS = Object.freeze({
  slipX: 146, slipW: 788, padX: 70, padTop: 66, padBottom: 56,
  headerH: 50, cupBlockH: 350, chipH: 48, chipGapX: 12, chipGapY: 14, chipPadX: 22
});

function planReceipt(ctx, app, fonts, model) {
  const contentW = RECEIPT_METRICS.slipW - RECEIPT_METRICS.padX * 2;
  const titleWeight = app.isPixel ? 800 : 700;

  let nameSize = 0;
  let nameLines = null;
  const preferred = app.isPixel ? 92 : 98;
  const singleSizes = app.isPixel ? [92, 84, 76, 68] : [98, 90, 82, 74, 68];
  for (const size of singleSizes) {
    if (measureTextWidth(ctx, model.name, { size, weight: titleWeight, family: fonts.title }) <= contentW) {
      nameSize = size;
      nameLines = [model.name];
      break;
    }
  }
  if (!nameLines) {
    const wrapSizes = app.isPixel ? [86, 78, 70, 62, 56, 50, 46] : [88, 80, 72, 64, 58, 52, 48];
    for (const size of wrapSizes) {
      const wrapped = wrapText(ctx, model.name, contentW, { size, weight: titleWeight, family: fonts.title, maxLines: 2 });
      if (!wrapped.truncated) {
        nameSize = size;
        nameLines = wrapped.lines;
        break;
      }
      if (size === wrapSizes[wrapSizes.length - 1]) {
        nameSize = size;
        nameLines = wrapped.lines;
      }
    }
  }
  const nameLineHeight = nameSize * 1.14;

  const chipH = app.isPixel ? 46 : 48;
  const chipPadX = app.isPixel ? 19 : 22;
  const chips = [];
  if (model.temperature) chips.push({ text: model.temperature, kind: 'meta' });
  if (model.size) chips.push({ text: model.size, kind: 'meta' });
  for (const spec of model.specs) chips.push({ text: spec, kind: 'spec' });
  const chipRows = [];
  let currentRow = [];
  let currentRowWidth = 0;
  for (const chip of chips) {
    const textWidth = measureTextWidth(ctx, chip.text, { size: 26, weight: 600, family: fonts.body });
    const width = Math.ceil(textWidth) + chipPadX * 2;
    if (currentRow.length && currentRowWidth + RECEIPT_METRICS.chipGapX + width > contentW) {
      chipRows.push(currentRow);
      currentRow = [];
      currentRowWidth = 0;
    }
    if (currentRow.length) currentRowWidth += RECEIPT_METRICS.chipGapX;
    currentRow.push({ ...chip, width, textWidth });
    currentRowWidth += width;
  }
  if (currentRow.length) chipRows.push(currentRow);
  const chipsHeight = chipRows.length ? chipRows.length * chipH + (chipRows.length - 1) * RECEIPT_METRICS.chipGapY : 0;

  let height = 0;
  height += RECEIPT_METRICS.headerH + 26;
  height += 6 + 30;
  height += 34 + 22;
  height += nameLines.length * nameLineHeight + 30;
  height += chipsHeight + (chipRows.length ? 28 : 4);
  height += RECEIPT_METRICS.cupBlockH + 14;
  height += 6 + 26;
  height += 3 * 44 + 24;
  height += 6 + 22;
  height += 30;

  const infoRows = [
    { label: '日期', value: `${model.dateLabel} ${model.weekday}`.trim() },
    { label: '当日', value: model.cupsOnDay > 0 ? `第 ${formatCount(model.cupsOnDay)} 杯` : '—' },
    { label: '累计', value: `已记 ${formatCount(model.totalCups)} 杯` }
  ];

  return {
    contentW, titleWeight, nameSize, nameLines, nameLineHeight, chipH, chipPadX, chipRows, chipsHeight, infoRows, height,
    slipH: Math.round(RECEIPT_METRICS.padTop + height + RECEIPT_METRICS.padBottom + 16),
    top: Math.max(54, Math.round((H - (RECEIPT_METRICS.padTop + height + RECEIPT_METRICS.padBottom + 16)) / 2))
  };
}

function drawReceiptHeader(ctx, app, fonts, model, left, right, y) {
  const p = app.palette;
  const textColor = p.ink;
  drawLogoBadge(ctx, app, fonts, { x: left, y, size: 50 });
  const brandX = left + 50 + 18;
  const brandW = drawText(ctx, '一杯志', brandX, y + 34, {
    size: app.isPixel ? 31 : 31, weight: 700, family: fonts.title, color: textColor, letterSpacing: app.isPixel ? 2 : 0
  });
  circle(ctx, brandX + brandW + 19, y + 25, app.isPixel ? 4 : 3, alpha(p.inkFaint, 0.7));
  drawText(ctx, '咖啡小票', brandX + brandW + 34, y + 33, {
    size: 24, weight: 600, family: fonts.body, color: p.accentInk, letterSpacing: 2
  });
  drawText(ctx, app.name, right, y + 33, { size: 22, weight: 500, family: fonts.body, color: p.inkFaint, align: 'right', letterSpacing: 1 });
}

function drawReceipt(ctx, app, fonts, model) {
  const p = app.palette;
  const m = RECEIPT_METRICS;
  drawBackdrop(ctx, app, 'plain');
  if (!model) {
    drawReceiptEmpty(ctx, app, fonts);
    return;
  }
  drawReceiptDecorations(ctx, app);
  const layout = planReceipt(ctx, app, fonts, model);
  const center = W / 2;
  const { slipX, slipW, padX, padTop } = m;
  const left = slipX + padX;
  const right = slipX + slipW - padX;
  const top = layout.top;
  drawReceiptSlip(ctx, app, slipX, top, slipW, layout.slipH, app.isPixel ? 0 : 28);

  let y = top + padTop;
  drawReceiptHeader(ctx, app, fonts, model, left, right, y);
  y += m.headerH + 26;
  dottedRule(ctx, app, left, right, y, alpha(p.ink, 0.34), app.isPixel ? 5 : 4, 14);
  y += 6 + 30;

  drawText(ctx, '今天喝的是', center, y + 26, {
    size: 26, weight: 600, family: fonts.body, color: p.accentInk, align: 'center', letterSpacing: 6
  });
  y += 34 + 22;

  for (let i = 0; i < layout.nameLines.length; i += 1) {
    const baseline = y + i * layout.nameLineHeight + layout.nameSize * 0.88;
    if (app.isPixel) {
      drawText(ctx, layout.nameLines[i], center + 5, baseline + 5, {
        size: layout.nameSize, weight: layout.titleWeight, family: fonts.title, color: alpha(p.stamp, 0.9), align: 'center'
      });
    }
    drawText(ctx, layout.nameLines[i], center, baseline, {
      size: layout.nameSize, weight: layout.titleWeight, family: fonts.title, color: p.ink, align: 'center'
    });
  }
  y += layout.nameLines.length * layout.nameLineHeight + 30;

  for (let rowIndex = 0; rowIndex < layout.chipRows.length; rowIndex += 1) {
    const row = layout.chipRows[rowIndex];
    const rowTop = y + rowIndex * (layout.chipH + m.chipGapY);
    let total = 0;
    for (const chip of row) total += chip.width;
    total += (row.length - 1) * m.chipGapX;
    let x = center - total / 2;
    for (const chip of row) {
      if (chip.kind === 'meta') {
        fillRR(ctx, x, rowTop, chip.width, layout.chipH, app.isPixel ? 0 : 12, p.ink);
        if (app.isPixel) {
          ctx.save();
          ctx.strokeStyle = p.ink;
          ctx.lineWidth = 3;
          ctx.strokeRect(x + 1.5, rowTop + 1.5, chip.width - 3, layout.chipH - 3);
          ctx.restore();
        }
        drawText(ctx, chip.text, x + chip.width / 2, rowTop + layout.chipH / 2 + 2, {
          size: 26, weight: 700, family: fonts.body, color: readableOn(p.ink, p), align: 'center', baseline: 'middle', letterSpacing: app.isPixel ? 1 : 0
        });
      } else {
        if (app.isPixel) {
          fillRR(ctx, x + 3, rowTop + 3, chip.width, layout.chipH, 0, alpha(p.ink, 0.8));
          fillRR(ctx, x, rowTop, chip.width, layout.chipH, 0, p.accentSoft);
          ctx.save();
          ctx.strokeStyle = p.ink;
          ctx.lineWidth = 3;
          ctx.strokeRect(x + 1.5, rowTop + 1.5, chip.width - 3, layout.chipH - 3);
          ctx.restore();
        } else {
          fillRR(ctx, x, rowTop, chip.width, layout.chipH, 12, p.accentSoft);
        }
        drawText(ctx, chip.text, x + chip.width / 2, rowTop + layout.chipH / 2 + 2, {
          size: 26, weight: 600, family: fonts.body, color: p.accentInk, align: 'center', baseline: 'middle'
        });
      }
      x += chip.width + m.chipGapX;
    }
  }
  y += layout.chipsHeight + (layout.chipRows.length ? 28 : 4);

  const cupBaseY = y + 332;
  drawCupIllustration(ctx, app, fonts, { cx: center, baseY: cupBaseY, scale: 0.98, brew: model.brew, temperature: model.temperatureKey });
  const sealInfo = model.temperatureKey === 'hot' ? { label: '热饮', color: p.stamp }
    : model.temperatureKey === 'ice' ? { label: '冰饮', color: p.glaze }
      : model.temperatureKey === 'room' ? { label: '常温', color: p.accent } : { label: '咖啡', color: p.stamp };
  drawThemeSeal(ctx, app, fonts, {
    cx: right - 62, cy: cupBaseY - 212, radius: app.isPixel ? 50 : 58,
    label: sealInfo.label, sub: app.isPixel ? '' : '今日', color: sealInfo.color, rotation: -0.15
  });
  y += m.cupBlockH + 14;

  dottedRule(ctx, app, left, right, y, alpha(p.ink, 0.34), app.isPixel ? 5 : 4, 14);
  y += 6 + 26;

  for (const row of layout.infoRows) {
    const baseline = y + 30;
    drawText(ctx, row.label, left, baseline, { size: 25, weight: 500, family: fonts.body, color: p.inkSoft });
    drawText(ctx, row.value, right, baseline, { size: 27, weight: 600, family: fonts.body, color: p.ink, align: 'right' });
    const labelWidth = measureTextWidth(ctx, row.label, { size: 25, weight: 500, family: fonts.body });
    const valueWidth = measureTextWidth(ctx, row.value, { size: 27, weight: 600, family: fonts.body });
    const lineStart = left + labelWidth + 22;
    const lineEnd = right - valueWidth - 22;
    if (lineEnd - lineStart > 40) dottedRule(ctx, app, lineStart, lineEnd, baseline - 8, alpha(p.ink, 0.26), app.isPixel ? 3 : 3.5, 12);
    y += 44;
  }
  y += 24;
  dottedRule(ctx, app, left, right, y, alpha(p.ink, 0.34), app.isPixel ? 5 : 4, 14);
  y += 6 + 22;
  drawText(ctx, `一杯志 · ${app.name}`, center, y + 24, {
    size: 24, weight: 500, family: fonts.body, color: p.inkFaint, align: 'center', letterSpacing: 2
  });
}

/* 0 条记录时的小票空态（仅预览，不提供保存）：一张还空着的票，等第一杯。 */
function drawReceiptEmpty(ctx, app, fonts) {
  const p = app.palette;
  const slipW = 788;
  const slipX = 146;
  const slipH = 1010;
  const top = Math.round((H - slipH) / 2);
  const padX = 70;
  const left = slipX + padX;
  const right = slipX + slipW - padX;
  const center = W / 2;
  const teeth = 16;
  drawReceiptDecorations(ctx, app);
  drawReceiptSlip(ctx, app, slipX, top, slipW, slipH, app.isPixel ? 0 : 28);

  drawLogoBadge(ctx, app, fonts, { x: left, y: top + 62, size: 50 });
  const brandW = drawText(ctx, '一杯志', left + 68, top + 96, {
    size: 31, weight: 700, family: fonts.title, color: p.ink, letterSpacing: app.isPixel ? 2 : 0
  });
  circle(ctx, left + 68 + brandW + 19, top + 87, 3, alpha(p.inkFaint, 0.7));
  drawText(ctx, '咖啡小票', left + 68 + brandW + 34, top + 95, { size: 24, weight: 600, family: fonts.body, color: p.accentInk, letterSpacing: 2 });
  drawText(ctx, app.name, right, top + 95, { size: 22, weight: 500, family: fonts.body, color: p.inkFaint, align: 'right', letterSpacing: 1 });
  dottedRule(ctx, app, left, right, top + 142, alpha(p.ink, 0.34), app.isPixel ? 5 : 4, 14);

  drawCupIllustration(ctx, app, fonts, { cx: center, baseY: top + 650, scale: 1.24, brew: 'milk', temperature: 'hot', ghost: true });

  drawText(ctx, '第一杯，等你来记。', center, top + 750, {
    size: 58, weight: 700, family: fonts.title, color: p.ink, align: 'center'
  });
  drawText(ctx, '今天还没有记录，先记一杯吧。', center, top + 806, {
    size: 28, weight: 500, family: fonts.body, color: p.inkSoft, align: 'center', letterSpacing: 1
  });
  dottedRule(ctx, app, left, right, top + 864, alpha(p.ink, 0.3), app.isPixel ? 5 : 4, 14);
  drawText(ctx, `一杯志 · ${app.name}`, center, top + 930, {
    size: 24, weight: 500, family: fonts.body, color: p.inkFaint, align: 'center', letterSpacing: 2
  });
  void teeth;
}

/* =====================================================================================
 * 模板二：咖啡明信片（postcard）—— 今日一句 + 邮票邮戳 + 大杯子静物
 * ===================================================================================== */

function drawPostcard(ctx, app, fonts, model) {
  const p = app.palette;
  drawBackdrop(ctx, app, 'postcard');

  // 顶部暖色大圆 + 细环
  if (app.isPixel) {
    drawPixelDisc(ctx, 872, 316, 318, mix(p.paper, p.accentSoft, 0.92));
  } else {
    circle(ctx, 872, 316, 320, mix(p.paper, p.accentSoft, 0.92));
    ringStroke(ctx, 872, 316, 352, alpha(p.accent, 0.24), 3);
  }

  // 杯后暖日与底部色带（先画，杯子叠在上面）
  if (app.isPixel) drawPixelDisc(ctx, 540, 1108, 248, p.accentSoft);
  else circle(ctx, 540, 1108, 248, mix(p.paper, p.accentSoft, 0.93));

  const bandY = 1298;
  const bandColor = app.isDark ? mix(p.paper, p.paperLight, 0.35) : p.ink;
  ctx.save();
  ctx.fillStyle = bandColor;
  ctx.fillRect(0, bandY, W, H - bandY);
  ctx.fillStyle = p.accent;
  ctx.fillRect(0, bandY, W, 10);
  if (app.isPixel) {
    ctx.fillStyle = alpha(p.paperLight, 0.16);
    for (let x = 0; x < W; x += 60) ctx.fillRect(x + 10, bandY + 18, 24, 8);
  }
  ctx.restore();

  // 品牌行
  drawLogoBadge(ctx, app, fonts, { x: 84, y: 96, size: 52 });
  drawText(ctx, '一杯志', 154, 133, { size: 34, weight: 700, family: fonts.title, color: p.ink, letterSpacing: app.isPixel ? 2 : 0 });
  drawText(ctx, `咖啡明信片 · ${app.name}`, 86, 186, { size: 22, weight: 500, family: fonts.body, color: p.inkSoft, letterSpacing: 1 });

  // 邮票、邮戳（右上角）
  const [, monthText, dayText] = model.dateKey.split('-');
  const dateShort = `${monthText}.${dayText}`;
  drawPostageStamp(ctx, app, fonts, {
    cx: 902, cy: 200, w: app.isPixel ? 164 : 172, h: app.isPixel ? 200 : 216,
    rotation: 0.08, dateShort, label: '今日'
  });
  drawPostmark(ctx, app, fonts, { cx: 798, cy: 334, radius: 66, rotation: -0.15, dateShort: model.dateLabel, label: '今日' });

  // 「今日一句」标签
  if (app.isPixel) {
    ctx.fillStyle = p.ink;
    ctx.fillRect(86, 392, 14, 30);
    ctx.fillStyle = p.stamp;
    ctx.fillRect(82, 388, 14, 30);
  } else {
    fillRR(ctx, 86, 390, 7, 30, 3.5, p.stamp);
  }
  drawText(ctx, '今日一句', 110, 418, { size: 27, weight: 600, family: fonts.body, color: p.accentInk, letterSpacing: 5 });

  // 金句：按可用宽度选最大字号，最多两行
  const quoteX = 86;
  const quoteMaxWidth = 900;
  const titleWeight = app.isPixel ? 800 : 700;
  const quoteLetterSpacing = app.isPixel ? 2 : 0.5;
  const quoteSizes = app.isPixel ? [94, 86, 80, 74, 68, 62, 56] : [98, 92, 86, 80, 74, 68, 62, 56];
  // 若句中有逗号等语气停顿，优先在标点处断成两行（比在词中间折行更像排版过的明信片）。
  const splitCandidates = [];
  const breakPattern = /[，；：、,;:]/g;
  let breakMatch = breakPattern.exec(model.quote.text);
  while (breakMatch) {
    const cut = breakMatch.index + 1;
    if (cut < model.quote.text.length) {
      const first = model.quote.text.slice(0, cut).trim();
      const second = model.quote.text.slice(cut).trim();
      if (first && second) splitCandidates.push([first, second]);
    }
    breakMatch = breakPattern.exec(model.quote.text);
  }
  let quote = null;
  let greedyFallback = null;
  for (const size of quoteSizes) {
    if (splitCandidates.length) {
      let bestSplit = null;
      ctx.save();
      setCanvasFont(ctx, size, titleWeight, fonts.title, quoteLetterSpacing);
      for (const parts of splitCandidates) {
        const widths = parts.map(part => ctx.measureText(part).width - (quoteLetterSpacing > 0 ? quoteLetterSpacing : 0));
        if (widths.every(width => width <= quoteMaxWidth)) {
          const widest = Math.max(...widths);
          if (!bestSplit || widest < bestSplit.widest) bestSplit = { parts, widest };
        }
      }
      ctx.restore();
      if (bestSplit) { quote = { lines: bestSplit.parts, truncated: false, size }; break; }
    }
    const wrapped = wrapText(ctx, model.quote.text, quoteMaxWidth, {
      size, weight: titleWeight, family: fonts.title, letterSpacing: quoteLetterSpacing, maxLines: 2
    });
    if (!wrapped.truncated && wrapped.lines.length <= 2) {
      if (!splitCandidates.length || wrapped.lines.length === 1) { quote = { ...wrapped, size }; break; }
      // 有逗号可断：先记住当前最大字号的贪心结果；若更小字号也放不下标点断行，再用它。
      if (!greedyFallback) greedyFallback = { ...wrapped, size };
    }
  }
  if (!quote && greedyFallback) quote = greedyFallback;
  if (!quote) {
    const lastSize = quoteSizes[quoteSizes.length - 1];
    quote = { ...wrapText(ctx, model.quote.text, quoteMaxWidth, { size: lastSize, weight: titleWeight, family: fonts.title, maxLines: 2 }), size: lastSize };
  }
  const quoteFirstBaseline = 516;
  const quoteLineHeight = quote.size * 1.34;
  quote.lines.forEach((line, index) => {
    const baseline = quoteFirstBaseline + index * quoteLineHeight;
    if (app.isPixel) {
      drawText(ctx, line, quoteX + 5, baseline + 6, { size: quote.size, weight: titleWeight, family: fonts.title, color: alpha(p.stamp, 0.9), letterSpacing: 2 });
    }
    drawText(ctx, line, quoteX, baseline, { size: quote.size, weight: titleWeight, family: fonts.title, color: p.ink, letterSpacing: app.isPixel ? 2 : 0.5 });
  });
  const quoteBottom = quoteFirstBaseline + (quote.lines.length - 1) * quoteLineHeight;

  // 日期 + 手账小统计
  drawText(ctx, `${model.dateLabel} ${model.weekday}`, 88, quoteBottom + 62, {
    size: 26, weight: 500, family: fonts.body, color: p.inkFaint, letterSpacing: 2
  });
  const statsText = model.hasRecords
    ? `已记录 ${formatCount(model.cups)} 杯 · 喝过 ${formatCount(model.days)} 天`
    : '今天从第一杯开始。';
  drawText(ctx, statsText, 88, quoteBottom + 108, {
    size: 32, weight: 600, family: fonts.body, color: p.ink
  });

  // 咖啡杯与装饰
  const cupScale = app.isPixel ? 1.34 : 1.42;
  drawCupIllustration(ctx, app, fonts, {
    cx: 540, baseY: 1322, scale: cupScale, brew: model.hasRecords ? 'milk' : 'black', temperature: 'hot'
  });
  if (app.isPixel) {
    drawPixelSpark(ctx, 208, 1126, 34, p.accent, 0.9);
    drawPixelSpark(ctx, 882, 1170, 28, p.stamp, 0.9);
    drawPixelSpark(ctx, 918, 1020, 22, p.accent, 0.85);
    ctx.fillStyle = alpha(p.stamp, 0.8);
    ctx.fillRect(168, 1060, 12, 12);
    ctx.fillRect(910, 1232, 12, 12);
  } else {
    drawSparkle(ctx, 206, 1122, 22, p.accent, 0.86);
    drawSparkle(ctx, 886, 1168, 18, p.stamp, 0.82);
    drawSparkle(ctx, 926, 1016, 12, p.accent, 0.8);
    drawBean(ctx, 196, 1200, 16, -0.5, alpha(p.inkSoft, 0.36), alpha(p.paper, 0.75));
    drawBean(ctx, 922, 1070, 14, 0.48, alpha(p.inkSoft, 0.34), alpha(p.paper, 0.75));
  }

  // 底部落款
  const bandInk = readableOn(bandColor, p);
  const footer = `一杯志 · ${app.name}`;
  const footerWidth = drawText(ctx, footer, 540, 1402, {
    size: 24, weight: 600, family: fonts.body, color: bandInk, align: 'center', letterSpacing: 4
  });
  if (!app.isPixel) {
    strokeSegment(ctx, 540 - footerWidth / 2 - 74, 1394, 540 - footerWidth / 2 - 26, 1394, alpha(bandInk, 0.5), 2);
    strokeSegment(ctx, 540 + footerWidth / 2 + 26, 1394, 540 + footerWidth / 2 + 74, 1394, alpha(bandInk, 0.5), 2);
  }
}

/* =====================================================================================
 * 模板三：集章卡 / 我的咖啡印章册（stamp）
 * ===================================================================================== */

const STAMP_SEAL_CYCLE = ['stamp', 'glaze', 'accent', 'stampDeep'];
const STAMP_PLACEHOLDER = Object.freeze({ icon: '？', name: '待解锁', unlocked: false, hidden: false, tier: 'bronze' });

function sealColorFor(index, card, palette) {
  if (card.unlocked && card.hidden) return palette.stampDeep;
  return palette[STAMP_SEAL_CYCLE[index % STAMP_SEAL_CYCLE.length]] || palette.stamp;
}

function drawStampAlbum(ctx, app, fonts, model) {
  const p = app.palette;
  const pixel = app.isPixel;
  drawBackdrop(ctx, app, 'stamp');

  // 整页收藏册
  const panelX = 52;
  const panelY = 56;
  const panelW = 976;
  const panelH = 1328;
  const panelR = pixel ? 0 : 30;
  if (pixel) {
    ctx.fillStyle = alpha(p.ink, 0.9);
    ctx.fillRect(panelX + 14, panelY + 14, panelW, panelH);
    ctx.fillStyle = p.paperLight;
    ctx.fillRect(panelX, panelY, panelW, panelH);
    ctx.strokeStyle = p.ink;
    ctx.lineWidth = 8;
    ctx.strokeRect(panelX + 4, panelY + 4, panelW - 8, panelH - 8);
  } else {
    ctx.save();
    ctx.shadowColor = app.isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(46, 25, 10, 0.2)';
    ctx.shadowBlur = 50;
    ctx.shadowOffsetY = 22;
    traceRR(ctx, panelX, panelY, panelW, panelH, panelR);
    ctx.fillStyle = p.paperLight;
    ctx.fill();
    ctx.restore();
    traceRR(ctx, panelX, panelY, panelW, panelH, panelR);
    ctx.fillStyle = p.paperLight;
    ctx.fill();
    ctx.strokeStyle = alpha(p.ink, app.isDark ? 0.4 : 0.14);
    ctx.lineWidth = 2;
    ctx.stroke();
    // 纸页内框发丝线
    traceRR(ctx, panelX + 16, panelY + 16, panelW - 32, panelH - 32, panelR - 10);
    ctx.strokeStyle = alpha(p.ink, 0.1);
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  const left = 112;
  const right = 968;
  const contentW = right - left;

  // 页眉：品牌与主题
  drawLogoBadge(ctx, app, fonts, { x: left, y: 118, size: 44 });
  drawText(ctx, '一杯志', left + 60, 151, { size: 28, weight: 700, family: fonts.title, color: p.ink, letterSpacing: pixel ? 2 : 0 });
  drawText(ctx, app.name, right, 149, { size: 24, weight: 500, family: fonts.body, color: p.inkFaint, align: 'right', letterSpacing: 1 });

  // 标题
  drawText(ctx, '我的咖啡印章册', left, 260, {
    size: 82, weight: pixel ? 800 : 700, family: fonts.title, color: p.ink, letterSpacing: pixel ? 2 : 1
  });
  if (!pixel) {
    // 标题下的一枚小朱点
    circle(ctx, left + measureTextWidth(ctx, '我的咖啡印章册', { size: 82, weight: 700, family: fonts.title, letterSpacing: 1 }) + 22, 248, 7, p.stamp);
  }

  // 右上：已收集计数 + 进度
  drawText(ctx, '已收集', right, 190, { size: 23, weight: 600, family: fonts.body, color: p.inkSoft, align: 'right', letterSpacing: 2 });
  const totalText = `/ ${model.total}`;
  const totalWidth = drawText(ctx, totalText, right, 248, {
    size: 32, weight: 600, family: fonts.num, color: p.inkFaint, align: 'right'
  });
  drawText(ctx, String(model.unlockedCount), right - totalWidth - 14, 248, {
    size: 58, weight: 700, family: fonts.num, color: p.accentInk, align: 'right'
  });

  if (pixel) {
    const blocks = 12;
    const filled = model.total > 0 ? Math.round((model.unlockedCount / model.total) * blocks) : 0;
    const blockW = 14;
    const gap = 4;
    const startX = right - (blocks * blockW + (blocks - 1) * gap);
    for (let i = 0; i < blocks; i += 1) {
      const bx = startX + i * (blockW + gap);
      if (i < filled) {
        ctx.fillStyle = p.stamp;
        ctx.fillRect(bx, 266, blockW, 14);
        ctx.strokeStyle = p.ink;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(bx + 1.25, 267.25, blockW - 2.5, 11.5);
      } else {
        ctx.fillStyle = alpha(p.ink, 0.12);
        ctx.fillRect(bx, 266, blockW, 14);
        ctx.strokeStyle = alpha(p.ink, 0.4);
        ctx.lineWidth = 2;
        ctx.strokeRect(bx + 1, 267, blockW - 2, 12);
      }
    }
  } else {
    const trackX = right - 200;
    const trackW = 200;
    fillRR(ctx, trackX, 266, trackW, 8, 4, alpha(p.ink, 0.12));
    const ratio = model.total > 0 ? clamp(model.unlockedCount / model.total, 0, 1) : 0;
    if (ratio > 0) fillRR(ctx, trackX, 266, Math.max(8, trackW * ratio), 8, 4, p.accentInk);
  }

  // 副标
  const subline = model.unlockedCount === 0 ? '空白的一册，等你盖下第一枚。' : '把喝过的日子，盖成一册。';
  drawText(ctx, subline, left, 314, { size: 27, weight: 500, family: fonts.body, color: p.inkSoft });
  if (pixel) {
    ctx.fillStyle = alpha(p.ink, 0.82);
    ctx.fillRect(left, 340, contentW, 5);
    ctx.fillStyle = alpha(p.ink, 0.25);
    ctx.fillRect(left, 348, contentW, 2);
  } else {
    strokeSegment(ctx, left, 342, right, 342, alpha(p.ink, 0.42), 2.5);
    strokeSegment(ctx, left, 349, right, 349, alpha(p.ink, 0.14), 1.5);
  }

  // 4 × 3 印章格
  const gridTop = 374;
  const gridBottom = 1314;
  const gapX = 20;
  const gapY = 20;
  const colW = (contentW - gapX * 3) / 4;
  const rawCards = Array.isArray(model.cards) ? model.cards : [];
  const slots = Math.max(12, Math.ceil(rawCards.length / 4) * 4);
  const rows = slots / 4;
  const rowH = (gridBottom - gridTop - gapY * (rows - 1)) / rows;

  for (let index = 0; index < slots; index += 1) {
    const card = rawCards[index] || STAMP_PLACEHOLDER;
    const col = index % 4;
    const row = Math.floor(index / 4);
    const cellX = left + col * (colW + gapX);
    const cellY = gridTop + row * (rowH + gapY);
    const cx = cellX + colW / 2;
    const sealCY = cellY + rowH * 0.375;
    const labelBaseline = cellY + rowH * 0.785;
    const radius = pixel ? 64 : 66;

    if (pixel) {
      if (card.unlocked) {
        ctx.fillStyle = alpha(p.ink, 0.62);
        ctx.fillRect(cellX + 8, cellY + 8, colW, rowH);
        ctx.fillStyle = mix(p.paperLight, p.accentSoft, 0.45);
        ctx.fillRect(cellX, cellY, colW, rowH);
        ctx.strokeStyle = p.ink;
        ctx.lineWidth = 5;
        ctx.strokeRect(cellX + 2.5, cellY + 2.5, colW - 5, rowH - 5);
        // 角标小方块
        ctx.fillStyle = alpha(p.ink, 0.55);
        ctx.fillRect(cellX + 14, cellY + 14, 8, 8);
        ctx.fillRect(cellX + colW - 22, cellY + rowH - 22, 8, 8);
      } else {
        ctx.fillStyle = mix(p.paperLight, p.paper, 0.55);
        ctx.fillRect(cellX, cellY, colW, rowH);
        ctx.strokeStyle = alpha(p.ink, 0.42);
        ctx.lineWidth = 3;
        ctx.setLineDash([12, 10]);
        ctx.strokeRect(cellX + 1.5, cellY + 1.5, colW - 3, rowH - 3);
        ctx.setLineDash([]);
      }
    } else {
      if (card.unlocked) {
        ctx.save();
        ctx.shadowColor = app.isDark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(60, 35, 15, 0.12)';
        ctx.shadowBlur = 20;
        ctx.shadowOffsetY = 8;
        traceRR(ctx, cellX, cellY, colW, rowH, 22);
        ctx.fillStyle = mix(p.paperLight, p.accentSoft, 0.46);
        ctx.fill();
        ctx.restore();
        traceRR(ctx, cellX, cellY, colW, rowH, 22);
        ctx.fillStyle = mix(p.paperLight, p.accentSoft, 0.46);
        ctx.fill();
        ctx.strokeStyle = alpha(p.ink, 0.16);
        ctx.lineWidth = 1.8;
        ctx.stroke();
        // 左上角小珠点
        circle(ctx, cellX + 26, cellY + 26, 4, alpha(p.ink, 0.35));
      } else {
        fillRR(ctx, cellX, cellY, colW, rowH, 22, mix(p.paperLight, p.paper, 0.58));
        ctx.save();
        traceRR(ctx, cellX + 0.75, cellY + 0.75, colW - 1.5, rowH - 1.5, 21.25);
        ctx.strokeStyle = alpha(p.ink, 0.12);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
    }

    if (card.unlocked) {
      const color = sealColorFor(index, card, p);
      const onSeal = readableOn(color, p);
      if (pixel) {
        const half = radius;
        const sx = cx - half;
        const sy = sealCY - half;
        ctx.fillStyle = alpha(p.ink, 0.9);
        ctx.fillRect(sx + 10, sy + 10, half * 2, half * 2);
        ctx.fillStyle = p.ink;
        ctx.fillRect(sx - 6, sy - 6, half * 2 + 12, half * 2 + 12);
        ctx.fillStyle = color;
        ctx.fillRect(sx, sy, half * 2, half * 2);
        ctx.strokeStyle = alpha(onSeal, 0.58);
        ctx.lineWidth = 3;
        ctx.strokeRect(sx + 14, sy + 14, half * 2 - 28, half * 2 - 28);
        drawText(ctx, card.icon, cx, sealCY + 2, {
          size: 58, weight: 800, family: fonts.title, color: onSeal, align: 'center', baseline: 'middle'
        });
      } else {
        circle(ctx, cx, sealCY, radius, color);
        ringStroke(ctx, cx, sealCY, radius - 9, alpha(onSeal, 0.7), 3);
        // 章面上的两颗小星
        drawSparkle(ctx, cx - radius * 0.58, sealCY - radius * 0.36, 7, alpha(onSeal, 0.86));
        drawSparkle(ctx, cx + radius * 0.58, sealCY + radius * 0.34, 6, alpha(onSeal, 0.72));
        drawText(ctx, card.icon, cx, sealCY + 2, {
          size: 58, weight: 700, family: fonts.title, color: onSeal, align: 'center', baseline: 'middle'
        });
      }
      const fitted = fitSingleLine(ctx, card.name, colW - 26, {
        sizes: [28, 26, 24, 22], weight: 700, family: fonts.body
      });
      drawText(ctx, fitted.text, cx, labelBaseline, {
        size: fitted.size, weight: 700, family: fonts.body, color: p.ink, align: 'center'
      });
    } else {
      if (pixel) {
        ctx.save();
        ctx.fillStyle = alpha(p.ink, 0.035);
        ctx.fillRect(cx - radius, sealCY - radius, radius * 2, radius * 2);
        ctx.strokeStyle = alpha(p.inkFaint, 0.74);
        ctx.lineWidth = 4;
        ctx.setLineDash([14, 10]);
        ctx.strokeRect(cx - radius + 2, sealCY - radius + 2, radius * 2 - 4, radius * 2 - 4);
        ctx.restore();
        drawText(ctx, '？', cx, sealCY + 2, {
          size: 54, weight: 800, family: fonts.title, color: p.inkFaint, align: 'center', baseline: 'middle'
        });
      } else {
        circle(ctx, cx, sealCY, radius, alpha(p.ink, 0.035));
        ringStroke(ctx, cx, sealCY, radius - 2, alpha(p.inkFaint, 0.68), 3.5, [10, 9]);
        drawText(ctx, '？', cx, sealCY + 2, {
          size: 54, weight: 600, family: fonts.title, color: p.inkFaint, align: 'center', baseline: 'middle'
        });
      }
      drawText(ctx, card.name, cx, labelBaseline, {
        size: 25, weight: 600, family: fonts.body, color: p.inkFaint, align: 'center'
      });
    }
  }

  // 页脚
  if (pixel) {
    ctx.fillStyle = alpha(p.ink, 0.28);
    ctx.fillRect(left, 1330, contentW, 4);
  } else {
    dottedRule(ctx, app, left, right, 1330, alpha(p.ink, 0.3), 4, 16);
  }
  drawText(ctx, '一杯志 · 咖啡印章册', 540, 1364, {
    size: 24, weight: 500, family: fonts.body, color: p.inkFaint, align: 'center', letterSpacing: 3
  });
}

/* =====================================================================================
 * 模板四：月度小报 / 咖啡小报（monthly）—— 报头、数据版、Top 榜、杯印月历、本月小签
 * ===================================================================================== */

function temperatureColor(key, p) {
  if (key === 'hot') return p.accentInk;
  if (key === 'ice') return p.inkSoft;
  if (key === 'room') return mix(p.ink, p.paper, 0.42);
  return mix(p.ink, p.paper, 0.7);
}

function drawMonthlyMasthead(ctx, app, fonts, model) {
  const p = app.palette;
  const pixel = app.isPixel;
  const left = 76;
  const right = 1004;
  const monthIndex = clamp(Math.trunc(Number(model.month) || 1) - 1, 0, 11);

  drawLogoBadge(ctx, app, fonts, { x: left, y: 76, size: 44 });
  drawText(ctx, '一杯志', left + 60, 108, {
    size: 29, weight: 700, family: fonts.title, color: p.ink, letterSpacing: pixel ? 2 : 0
  });
  drawText(ctx, `${app.name} · 月度小报`, right, 108, {
    size: 24, weight: 500, family: fonts.body, color: p.inkFaint, align: 'right', letterSpacing: 1
  });
  drawText(ctx, model.label, left, 172, {
    size: 30, weight: 700, family: fonts.body, color: p.accentInk, letterSpacing: 4
  });
  drawText(ctx, '咖啡小报', left, 300, {
    size: pixel ? 126 : 132, weight: pixel ? 800 : 700, family: fonts.title, color: p.ink, letterSpacing: 4
  });
  drawThemeSeal(ctx, app, fonts, {
    cx: 926, cy: 238, radius: 64, label: `${MONTH_NAMES_CN[monthIndex]}月`,
    color: p.stamp, rotation: 0.1, labelSize: 32
  });
  if (pixel) {
    ctx.fillStyle = p.ink;
    ctx.fillRect(left, 330, right - left, 10);
    ctx.fillRect(left, 347, right - left, 4);
    ctx.fillStyle = p.accentInk;
    ctx.fillRect(left, 330, 86, 10);
  } else {
    ctx.fillStyle = p.ink;
    ctx.fillRect(left, 334, right - left, 4);
    ctx.fillStyle = alpha(p.ink, 0.45);
    ctx.fillRect(left, 345, right - left, 1.5);
    ctx.fillStyle = p.stamp;
    ctx.fillRect(left, 334, 84, 4);
  }
}

function drawColumnHeading(ctx, app, fonts, label, x, baseline, rightText, rightEdge) {
  const p = app.palette;
  ctx.fillStyle = p.accentInk;
  ctx.fillRect(x, baseline - 25, 15, 15);
  drawText(ctx, label, x + 26, baseline, { size: 31, weight: 700, family: fonts.title, color: p.ink });
  if (rightText) {
    drawText(ctx, rightText, rightEdge, baseline - 2, {
      size: 21, weight: 600, family: fonts.body, color: p.inkFaint, align: 'right', letterSpacing: 2
    });
  }
}

function drawMonthly(ctx, app, fonts, model) {
  const p = app.palette;
  const pixel = app.isPixel;
  const left = 76;
  const right = 1004;
  drawBackdrop(ctx, app, 'monthly');
  drawMonthlyMasthead(ctx, app, fonts, model);

  if (!model.hasRecords) {
    drawCupIllustration(ctx, app, fonts, { cx: 540, baseY: 800, scale: 1.14, brew: 'milk', temperature: 'hot', ghost: true });
    drawText(ctx, '这个月还没有记录', 540, 912, {
      size: 64, weight: pixel ? 800 : 700, family: fonts.title, color: p.ink, align: 'center'
    });
    drawText(ctx, '从下一杯开始，给这个月添个刻度。', 540, 974, {
      size: 30, weight: 500, family: fonts.body, color: p.inkSoft, align: 'center', letterSpacing: 1
    });
    const monthIndex = clamp(Math.trunc(Number(model.month) || 1) - 1, 0, 11);
    dottedRule(ctx, app, left, 458, 1074, alpha(p.ink, 0.32), pixel ? 5 : 4, 16);
    dottedRule(ctx, app, 622, right, 1074, alpha(p.ink, 0.32), pixel ? 5 : 4, 16);
    drawThemeSeal(ctx, app, fonts, {
      cx: 540, cy: 1074, radius: 52, label: `${MONTH_NAMES_CN[monthIndex]}月`, color: p.stamp, rotation: -0.08, labelSize: 26
    });
    drawText(ctx, '空白的一页，留给下一杯。', 540, 1178, {
      size: 28, weight: 500, family: fonts.body, color: p.inkFaint, align: 'center', letterSpacing: 2
    });
    if (pixel) {
      ctx.fillStyle = alpha(p.ink, 0.5);
      ctx.fillRect(left, 1376, right - left, 4);
    } else {
      ctx.fillStyle = alpha(p.ink, 0.36);
      ctx.fillRect(left, 1378, right - left, 1.5);
    }
    drawText(ctx, `一杯志 · 咖啡小报 · ${model.label}`, 540, 1408, {
      size: 22, weight: 500, family: fonts.body, color: p.inkFaint, align: 'center', letterSpacing: 2
    });
    return;
  }

  /* ---- 数据版：共 N 杯 + 冷热分布 ---- */
  drawText(ctx, '这个月，一共喝了', left, 408, {
    size: 28, weight: 500, family: fonts.body, color: p.inkSoft, letterSpacing: 1
  });
  const cupsText = formatCount(model.cups);
  const numSize = cupsText.length >= 4 ? 106 : cupsText.length === 3 ? 126 : 148;
  if (pixel) {
    drawText(ctx, cupsText, left + 6, 562, {
      size: numSize, weight: 800, family: fonts.num, color: alpha(p.stamp, 0.9)
    });
  }
  const numWidth = drawText(ctx, cupsText, left, 556, {
    size: numSize, weight: 700, family: fonts.num, color: p.accentInk
  });
  drawText(ctx, '杯', left + numWidth + 20, 552, {
    size: 44, weight: 600, family: fonts.body, color: p.inkSoft
  });
  circle(ctx, left + 7, 595, 5, p.stamp);
  drawText(ctx, `点亮 ${formatCount(model.litDays)} 天 · 记录 ${formatCount(model.recordCount)} 次`, left + 24, 606, {
    size: 30, weight: 600, family: fonts.body, color: p.ink
  });

  const barX = 612;
  const barW = 392;
  const barTop = 430;
  const barH = 26;
  ctx.fillStyle = p.accentInk;
  ctx.fillRect(barX, 383, 15, 15);
  drawText(ctx, '冷热之间', barX + 28, 408, { size: 31, weight: 700, family: fonts.title, color: p.ink });
  const segments = [
    { key: 'hot', label: '热', count: model.hot },
    { key: 'ice', label: '冰', count: model.ice },
    { key: 'room', label: '常温', count: model.room },
    { key: 'other', label: '其他', count: model.other }
  ].filter(segment => segment.count > 0);
  const segmentTotal = segments.reduce((sum, segment) => sum + segment.count, 0);
  if (pixel) {
    ctx.fillStyle = p.ink;
    ctx.fillRect(barX - 6, barTop - 6, barW + 12, barH + 12);
    ctx.fillStyle = p.paperLight;
    ctx.fillRect(barX, barTop, barW, barH);
  } else {
    fillRR(ctx, barX, barTop, barW, barH, 13, alpha(p.ink, 0.07));
  }
  if (segmentTotal > 0) {
    ctx.save();
    if (!pixel) {
      traceRR(ctx, barX, barTop, barW, barH, 13);
      ctx.clip();
    }
    let cursorX = barX;
    const boundaries = [];
    segments.forEach((segment, index) => {
      let segW = index === segments.length - 1 ? barX + barW - cursorX : barW * segment.count / segmentTotal;
      ctx.fillStyle = temperatureColor(segment.key, p);
      ctx.fillRect(cursorX, barTop, segW, barH);
      cursorX += segW;
      if (index < segments.length - 1) boundaries.push(cursorX);
    });
    ctx.fillStyle = pixel ? p.paperLight : p.paperLight;
    for (const bx of boundaries) ctx.fillRect(bx - 1.5, barTop, 3, barH);
    ctx.restore();
  }
  const legend = [];
  for (const key of ['hot', 'ice', 'room']) {
    const meta = key === 'hot' ? { label: '热', count: model.hot } : key === 'ice' ? { label: '冰', count: model.ice } : { label: '常温', count: model.room };
    legend.push({ ...meta, key });
  }
  if (model.other > 0) legend.push({ label: '其他', count: model.other, key: 'other' });
  legend.forEach((item, index) => {
    const lx = barX + (index % 2) * 196;
    const ly = 500 + Math.floor(index / 2) * 42;
    ctx.fillStyle = temperatureColor(item.key, p);
    ctx.fillRect(lx, ly - 19, 16, 16);
    drawText(ctx, `${item.label} ${formatCount(item.count)} 杯`, lx + 28, ly, {
      size: 27, weight: 600, family: fonts.body, color: p.ink
    });
  });
  drawText(ctx, `合计 ${formatCount(model.cups)} 杯`, barX + barW, 592, {
    size: 22, weight: 500, family: fonts.body, color: p.inkFaint, align: 'right'
  });

  if (pixel) {
    ctx.fillStyle = alpha(p.ink, 0.6);
    ctx.fillRect(left, 626, right - left, 4);
  } else {
    ctx.fillStyle = alpha(p.ink, 0.34);
    ctx.fillRect(left, 627, right - left, 1.5);
  }

  /* ---- 榜单版 ---- */
  drawColumnHeading(ctx, app, fonts, '常点饮品', left, 666, 'TOP 3', left + 484);
  const drinkRowBases = [728, 788, 848];
  const topDrinks = Array.isArray(model.topDrinks) ? model.topDrinks.slice(0, 3) : [];
  if (topDrinks.length === 0) {
    drawText(ctx, '下一杯，等你来写。', left, 728, { size: 30, weight: 500, family: fonts.body, color: p.inkFaint });
  }
  topDrinks.forEach((item, index) => {
    const baseline = drinkRowBases[index];
    drawText(ctx, `0${index + 1}`, left, baseline, { size: 30, weight: 700, family: fonts.num, color: p.accentInk });
    const fitted = fitSingleLine(ctx, item.name, 560 - 142 - 88, {
      sizes: [40, 36, 32, 28], weight: 700, family: fonts.title
    });
    drawText(ctx, fitted.text, 142, baseline, {
      size: fitted.size, weight: 700, family: fonts.title, color: p.ink
    });
    drawText(ctx, `${formatCount(item.count)} 次`, 560, baseline, {
      size: 28, weight: 600, family: fonts.body, color: p.inkSoft, align: 'right'
    });
    ctx.fillStyle = alpha(p.ink, 0.13);
    ctx.fillRect(left, baseline + 24, 484, 1.5);
  });

  drawColumnHeading(ctx, app, fonts, '常喝品牌', 612, 666, 'TOP 3', right);
  const brandRowBases = [714, 752, 790];
  const topBrands = Array.isArray(model.topBrands) ? model.topBrands.slice(0, 3) : [];
  topBrands.forEach((item, index) => {
    const baseline = brandRowBases[index];
    drawText(ctx, `0${index + 1}`, 612, baseline, { size: 22, weight: 700, family: fonts.num, color: p.accentInk });
    const fitted = fitSingleLine(ctx, item.name, 1004 - 648 - 70, {
      sizes: [28, 26, 24, 22], weight: 700, family: fonts.title
    });
    drawText(ctx, fitted.text, 648, baseline, {
      size: fitted.size, weight: 700, family: fonts.title, color: p.ink
    });
    drawText(ctx, `${formatCount(item.count)} 次`, 1004, baseline, {
      size: 24, weight: 600, family: fonts.body, color: p.inkSoft, align: 'right'
    });
    ctx.fillStyle = alpha(p.ink, 0.1);
    ctx.fillRect(612, baseline + 15, 392, 1.5);
  });
  if (topBrands.length === 0) {
    drawText(ctx, '自记咖啡', 648, 714, { size: 28, weight: 600, family: fonts.title, color: p.inkFaint });
  }

  drawColumnHeading(ctx, app, fonts, '口味关键词', 612, 846, 'TOP 3', right);
  const topSpecs = Array.isArray(model.topSpecs) ? model.topSpecs.slice(0, 3) : [];
  if (topSpecs.length === 0) {
    drawText(ctx, '这一页，等你写下偏爱的口味。', 612, 884, { size: 25, weight: 500, family: fonts.body, color: p.inkFaint });
  } else {
    // 先按常规字号排 2 行；若 3 个超长词条放不下，改用紧凑字号排 3 行，保证 TOP 3 都出现。
    const buildChipRows = ({ fontSize, padX, height, gapX, gapY, maxRows, top }) => {
      const rows = [];
      let row = [];
      let rowWidth = 0;
      for (const spec of topSpecs) {
        const rawLabel = `${spec.name} ×${formatCount(spec.count)}`;
        const fitted = fitSingleLine(ctx, rawLabel, 392 - padX * 2, {
          sizes: [fontSize], weight: 600, family: fonts.body
        });
        const width = Math.min(392, Math.ceil(measureTextWidth(ctx, fitted.text, { size: fitted.size, weight: 600, family: fonts.body })) + padX * 2);
        if (row.length && rowWidth + gapX + width > 392) {
          rows.push(row);
          row = [];
          rowWidth = 0;
        }
        if (rows.length >= maxRows) return null;
        row.push({ text: fitted.text, size: fitted.size, width });
        rowWidth += (row.length > 1 ? gapX : 0) + width;
      }
      if (row.length) {
        if (rows.length >= maxRows) return null;
        rows.push(row);
      }
      return { rows, fontSize, padX, height, gapX, gapY, top };
    };
    let chipLayout = buildChipRows({ fontSize: 25, padX: 16, height: 44, gapX: 10, gapY: 8, maxRows: 2, top: 862 });
    if (!chipLayout) chipLayout = buildChipRows({ fontSize: 21, padX: 11, height: 34, gapX: 8, gapY: 5, maxRows: 3, top: 858 });
    if (chipLayout) {
      chipLayout.rows.forEach((chips, rowIndex) => {
        let x = 612;
        const chipH = chipLayout.height;
        const chipTop = chipLayout.top + rowIndex * (chipH + chipLayout.gapY);
        for (const chip of chips) {
          if (pixel) {
            fillRR(ctx, x + 3, chipTop + 3, chip.width, chipH, 0, alpha(p.ink, 0.75));
            fillRR(ctx, x, chipTop, chip.width, chipH, 0, p.accentSoft);
            ctx.save();
            ctx.strokeStyle = p.ink;
            ctx.lineWidth = 3;
            ctx.strokeRect(x + 1.5, chipTop + 1.5, chip.width - 3, chipH - 3);
            ctx.restore();
          } else {
            fillRR(ctx, x, chipTop, chip.width, chipH, chipLayout.height === 34 ? 8 : 10, p.accentSoft);
          }
          drawText(ctx, chip.text, x + chip.width / 2, chipTop + chipH / 2 + 2, {
            size: chip.size, weight: 600, family: fonts.body, color: p.accentInk, align: 'center', baseline: 'middle'
          });
          x += chip.width + chipLayout.gapX;
        }
      });
    }
  }

  /* ---- 杯印月历 + 本月小签 ---- */
  if (pixel) {
    ctx.fillStyle = alpha(p.ink, 0.6);
    ctx.fillRect(left, 986, right - left, 4);
  } else {
    ctx.fillStyle = alpha(p.ink, 0.34);
    ctx.fillRect(left, 988, right - left, 1.5);
  }
  drawColumnHeading(ctx, app, fonts, '这个月的杯印', left, 1034, '', right);
  const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
  for (let col = 0; col < 7; col += 1) {
    drawText(ctx, weekdays[col], left + col * 45 + 19, 1068, {
      size: 22, weight: 600, family: fonts.body, color: p.inkFaint, align: 'center'
    });
  }
  const weeks = Array.isArray(model.weeks) ? model.weeks : [];
  for (let rowIndex = 0; rowIndex < weeks.length; rowIndex += 1) {
    const week = weeks[rowIndex] || [];
    for (let col = 0; col < 7; col += 1) {
      const cell = week[col];
      if (!cell) continue;
      const cellX = left + col * 45;
      const cellY = 1076 + rowIndex * 45;
      if (cell.lit) {
        const fill = cell.cups >= 3 ? p.accentInk : cell.cups === 2 ? mix(p.accent, p.paper, 0.2) : mix(p.accent, p.paper, 0.5);
        fillRR(ctx, cellX, cellY, 38, 38, pixel ? 0 : 8, fill);
        if (pixel) {
          ctx.save();
          ctx.strokeStyle = p.ink;
          ctx.lineWidth = 3;
          ctx.strokeRect(cellX + 1.5, cellY + 1.5, 35, 35);
          ctx.restore();
        }
        drawText(ctx, String(cell.day), cellX + 19, cellY + 25, {
          size: 20, weight: 700, family: fonts.num, color: readableOn(fill, p), align: 'center'
        });
      } else {
        fillRR(ctx, cellX, cellY, 38, 38, pixel ? 0 : 8, alpha(p.ink, 0.05));
        drawText(ctx, String(cell.day), cellX + 19, cellY + 25, {
          size: 20, weight: 500, family: fonts.num, color: alpha(p.inkFaint, 0.62), align: 'center'
        });
      }
    }
  }

  // 本月小签（编辑手记）
  const noteX = 432;
  const noteY = 1012;
  const noteW = 572;
  const noteH = 342;
  if (pixel) {
    ctx.fillStyle = alpha(p.ink, 0.8);
    ctx.fillRect(noteX + 10, noteY + 10, noteW, noteH);
    ctx.fillStyle = p.accentSoft;
    ctx.fillRect(noteX, noteY, noteW, noteH);
    ctx.strokeStyle = p.ink;
    ctx.lineWidth = 8;
    ctx.strokeRect(noteX + 4, noteY + 4, noteW - 8, noteH - 8);
    ctx.fillStyle = p.stamp;
    ctx.fillRect(noteX + 22, noteY + 34, 9, noteH - 68);
  } else {
    ctx.save();
    ctx.shadowColor = app.isDark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(60, 35, 15, 0.12)';
    ctx.shadowBlur = 26;
    ctx.shadowOffsetY = 10;
    traceRR(ctx, noteX, noteY, noteW, noteH, 22);
    ctx.fillStyle = mix(p.paper, p.accentSoft, 0.55);
    ctx.fill();
    ctx.restore();
    traceRR(ctx, noteX, noteY, noteW, noteH, 22);
    ctx.fillStyle = mix(p.paper, p.accentSoft, 0.55);
    ctx.fill();
    ctx.strokeStyle = alpha(p.ink, 0.14);
    ctx.lineWidth = 1.6;
    ctx.stroke();
    fillRR(ctx, noteX, noteY + 30, 8, noteH - 60, 4, p.stamp);
  }
  const noteContentX = noteX + 38;
  drawText(ctx, '本月小签', noteContentX, noteY + 56, {
    size: 25, weight: 600, family: fonts.body, color: p.accentInk, letterSpacing: 3
  });
  if (pixel) drawPixelSpark(ctx, noteX + noteW - 54, noteY + 52, 26, alpha(p.stamp, 0.85));
  else drawSparkle(ctx, noteX + noteW - 54, noteY + 52, 14, alpha(p.stamp, 0.8));
  const topDrink = topDrinks[0];
  const sentence = topDrink ? `这个月，${topDrink.name} 陪你最久。` : '这个月，慢慢喝，慢慢记。';
  const noteTextWidth = noteW - 38 - 34;
  const noteSizes = pixel ? [46, 42, 38, 34, 30] : [48, 44, 40, 36, 32];
  const noteTitleWeight = pixel ? 800 : 700;
  const noteLetterSpacing = pixel ? 1 : 0.5;
  let noteWrap = null;
  for (const size of noteSizes) {
    // 优先在名字与「陪你最久」之间换行，避免把「陪你」拆到两行。
    if (topDrink) {
      const lines = [`这个月，${topDrink.name}`, '陪你最久。'];
      ctx.save();
      setCanvasFont(ctx, size, noteTitleWeight, fonts.title, noteLetterSpacing);
      const widest = Math.max(...lines.map(line => ctx.measureText(line).width - noteLetterSpacing));
      ctx.restore();
      if (widest <= noteTextWidth) { noteWrap = { lines, size, truncated: false }; break; }
    }
    const wrapped = wrapText(ctx, sentence, noteTextWidth, {
      size, weight: noteTitleWeight, family: fonts.title, letterSpacing: noteLetterSpacing, maxLines: 3
    });
    if (!wrapped.truncated && wrapped.lines.length <= 3) { noteWrap = { ...wrapped, size }; break; }
  }
  if (!noteWrap) {
    const lastSize = noteSizes[noteSizes.length - 1];
    noteWrap = { ...wrapText(ctx, sentence, noteTextWidth, { size: lastSize, weight: noteTitleWeight, family: fonts.title, letterSpacing: noteLetterSpacing, maxLines: 3 }), size: lastSize };
  }
  noteWrap.lines.forEach((line, index) => {
    const baseline = noteY + 120 + index * noteWrap.size * 1.36;
    drawText(ctx, line, noteContentX, baseline, {
      size: noteWrap.size, weight: pixel ? 800 : 700, family: fonts.title, color: p.ink, letterSpacing: pixel ? 1 : 0.5
    });
  });
  if (pixel) {
    ctx.fillStyle = alpha(p.ink, 0.3);
    ctx.fillRect(noteContentX, noteY + noteH - 68, noteW - 38 - 34, 3);
  } else {
    dottedRule(ctx, app, noteContentX, noteX + noteW - 34, noteY + noteH - 68, alpha(p.ink, 0.26), 3.5, 12);
  }
  drawText(ctx, '下个月，也要好好喝咖啡。', noteContentX, noteY + noteH - 32, {
    size: 26, weight: 500, family: fonts.body, color: p.inkSoft, letterSpacing: 1
  });

  /* ---- 页脚 ---- */
  if (pixel) {
    ctx.fillStyle = alpha(p.ink, 0.5);
    ctx.fillRect(left, 1376, right - left, 4);
  } else {
    ctx.fillStyle = alpha(p.ink, 0.36);
    ctx.fillRect(left, 1378, right - left, 1.5);
  }
  drawText(ctx, `一杯志 · 咖啡小报 · ${model.label}`, 540, 1408, {
    size: 22, weight: 500, family: fonts.body, color: p.inkFaint, align: 'center', letterSpacing: 2
  });
}

/* __TEMPLATES__ */

/* =====================================================================================
 * 弹窗 DOM、状态与导出
 * ===================================================================================== */

function ensureShareStylesheet(doc) {
  if (!doc || !doc.head) return;
  let present = false;
  try {
    present = !!doc.querySelector('link[rel~="stylesheet"][href*="share-studio.css"]');
  } catch (error) { present = false; }
  if (present) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../../styles/features/share-studio.css', import.meta.url).href;
  link.dataset.shareStudioStyle = '1';
  doc.head.appendChild(link);
}

const SHARE_DIALOG_MARKUP = `
<div class="share-panel">
  <header class="share-head">
    <div class="share-head-copy">
      <h2 class="share-title" id="shareStudioTitle">分享工坊</h2>
      <p class="share-sub">把最近喝过的咖啡做成一张图，保存在相册或发给朋友。</p>
    </div>
    <button class="dialog-close share-close" type="button" aria-label="关闭分享工坊" data-share-close>${X_ICON}</button>
  </header>
  <div class="share-body">
    <div class="share-tabs" role="group" aria-label="成图模板">
      <button class="share-tab" type="button" data-share-template="receipt" aria-pressed="false"><span class="share-tab-mark" aria-hidden="true">票</span><span class="share-tab-name">今日小票</span></button>
      <button class="share-tab" type="button" data-share-template="postcard" aria-pressed="false"><span class="share-tab-mark" aria-hidden="true">片</span><span class="share-tab-name">咖啡明信片</span></button>
      <button class="share-tab" type="button" data-share-template="stamp" aria-pressed="false"><span class="share-tab-mark" aria-hidden="true">章</span><span class="share-tab-name">集章卡</span></button>
      <button class="share-tab" type="button" data-share-template="monthly" aria-pressed="false"><span class="share-tab-mark" aria-hidden="true">报</span><span class="share-tab-name">月度小报</span></button>
    </div>
    <div class="share-monthbar" id="shareMonthBar" hidden>
      <button class="share-month-btn" type="button" data-share-month="prev" aria-label="上一个月"><span aria-hidden="true">‹</span> 上月</button>
      <span class="share-month-label" id="shareMonthLabel" aria-live="polite"></span>
      <button class="share-month-btn" type="button" data-share-month="next" aria-label="下一个月">下月 <span aria-hidden="true">›</span></button>
    </div>
    <div class="share-preview" id="sharePreview" aria-busy="false">
      <img class="share-preview-img" id="sharePreviewImg" alt="分享图片预览" decoding="async" hidden>
      <div class="share-empty" id="sharePreviewEmpty" hidden>
        <span class="share-empty-mark" id="sharePreviewEmptyMark" aria-hidden="true">印</span>
        <p class="share-empty-text" id="sharePreviewEmptyText"></p>
      </div>
      <div class="share-loading" id="shareLoading" aria-hidden="true"><span class="share-loading-dot"></span><span>正在排版…</span></div>
    </div>
    <p class="share-hint" id="sharePreviewHint" role="status" aria-live="polite"></p>
    <div class="share-record-wrap" id="shareRecordWrap" hidden>
      <button class="btn-outline share-record-btn" id="shareRecordBtn" type="button">去记一杯</button>
    </div>
  </div>
  <footer class="share-actions">
    <a class="btn-solid share-download is-disabled" id="shareDownloadBtn" aria-disabled="true" tabindex="-1">保存图片</a>
    <button class="btn-outline share-copy" id="shareCopyTextBtn" type="button" disabled>复制文字</button>
    <button class="btn-ghost share-close-text" type="button" data-share-close>关闭</button>
  </footer>
</div>`;

function paintShareCanvas(canvas, template, model, app, fonts) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  if (template === 'receipt') drawReceipt(ctx, app, fonts, model);
  else if (template === 'postcard') drawPostcard(ctx, app, fonts, model);
  else if (template === 'stamp') drawStampAlbum(ctx, app, fonts, model);
  else if (template === 'monthly') drawMonthly(ctx, app, fonts, model);
  ctx.restore();
  return true;
}

function readLocalShareRecords() {
  try {
    const storage = typeof localStorage !== 'undefined' ? localStorage : null;
    if (!storage) return [];
    const raw = storage.getItem('coffee-diary-v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.manualRecords)) return parsed.manualRecords;
    }
    const flat = storage.getItem('coffee-diary-v1.manualRecords');
    if (flat) {
      const list = JSON.parse(flat);
      if (Array.isArray(list)) return list;
    }
  } catch (error) { /* 只读兜底：读不到就按空账本处理 */ }
  return [];
}

function yieldSharePaint() {
  return new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => { requestAnimationFrame(finish); });
      setTimeout(finish, 70);
    } else {
      setTimeout(finish, 0);
    }
  });
}

function canvasToPngBlob(canvas) {
  return new Promise(resolve => {
    try {
      canvas.toBlob(blob => resolve(blob || null), 'image/png');
    } catch (error) {
      resolve(null);
    }
  });
}

function applyShareAppearance(dialog, app) {
  const p = app.palette;
  const style = dialog.style;
  const vars = {
    '--share-paper': p.paper,
    '--share-paper-light': p.paperLight,
    '--share-ink': p.ink,
    '--share-ink-soft': p.inkSoft,
    '--share-ink-faint': p.inkFaint,
    '--share-accent': p.accent,
    '--share-accent-ink': p.accentInk,
    '--share-accent-soft': p.accentSoft,
    '--share-soft': mix(p.paperLight, p.accentSoft, app.isDark ? 0.76 : 0.68),
    '--share-glaze': p.glaze,
    '--share-stamp': p.stamp,
    '--share-stamp-deep': p.stampDeep,
    '--share-stamp-soft': p.stampSoft,
    '--share-line': alpha(p.ink, app.isDark ? 0.24 : 0.12),
    '--share-line-strong': alpha(p.ink, app.isDark ? 0.46 : 0.26),
    '--share-preview-shadow': app.isPixel
      ? `10px 10px 0 ${alpha(p.ink, 0.88)}`
      : (app.isDark ? '0 16px 40px rgba(0, 0, 0, 0.5)' : '0 16px 38px rgba(46, 25, 10, 0.2)'),
    '--share-backdrop': app.isDark ? 'rgba(4, 2, 0, 0.7)' : 'rgba(32, 20, 10, 0.5)'
  };
  for (const [name, value] of Object.entries(vars)) style.setProperty(name, value);
  dialog.classList.toggle('is-pixel-theme', app.isPixel === true);
  dialog.classList.toggle('is-dark-theme', app.isDark === true);
  dialog.dataset.shareTheme = app.id;
}

/**
 * 创建分享工坊。
 * @param {{
 *   trigger?: Element|string|null,
 *   getRecords?: () => Array,
 *   getPreferences?: () => object,
 *   getAppearance?: (preferences?: object) => object|Promise<object>,
 *   openRecordForm?: () => void,
 *   getNow?: () => Date|string|number,
 *   onClose?: () => void
 * }} [options]
 * @returns {{open: () => Promise<boolean>, close: () => void, refresh: () => Promise<boolean>, destroy: () => void}}
 */
export function createShareStudio(options = {}) {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc || !doc.body) {
    return { open: async () => false, close: () => {}, refresh: async () => false, destroy: () => {} };
  }
  const opts = options && typeof options === 'object' ? options : {};
  const getRecords = typeof opts.getRecords === 'function' ? opts.getRecords : readLocalShareRecords;
  const getPreferences = typeof opts.getPreferences === 'function' ? opts.getPreferences : loadPreferences;
  const getAppearance = typeof opts.getAppearance === 'function' ? opts.getAppearance : null;
  const openRecordForm = typeof opts.openRecordForm === 'function' ? opts.openRecordForm : null;
  const getNow = typeof opts.getNow === 'function' ? opts.getNow : null;
  const onClose = typeof opts.onClose === 'function' ? opts.onClose : null;

  ensureShareStylesheet(doc);

  // 动态创建 <dialog>，只创建一个并挂到 body。
  const prior = doc.getElementById('shareStudioDialog');
  if (prior && typeof prior.remove === 'function') prior.remove();
  const dialog = doc.createElement('dialog');
  dialog.id = 'shareStudioDialog';
  dialog.className = 'share-studio-dialog';
  dialog.setAttribute('aria-labelledby', 'shareStudioTitle');
  dialog.innerHTML = SHARE_DIALOG_MARKUP;
  doc.body.appendChild(dialog);

  const query = selector => dialog.querySelector(selector);
  const els = {
    preview: query('#sharePreview'),
    img: query('#sharePreviewImg'),
    empty: query('#sharePreviewEmpty'),
    emptyMark: query('#sharePreviewEmptyMark'),
    emptyText: query('#sharePreviewEmptyText'),
    loading: query('#shareLoading'),
    hint: query('#sharePreviewHint'),
    monthBar: query('#shareMonthBar'),
    monthLabel: query('#shareMonthLabel'),
    prevMonth: query('[data-share-month="prev"]'),
    nextMonth: query('[data-share-month="next"]'),
    tabs: Array.from(dialog.querySelectorAll('[data-share-template]')),
    tabsWrap: query('.share-tabs'),
    monthWrap: query('.share-monthbar'),
    download: query('#shareDownloadBtn'),
    copy: query('#shareCopyTextBtn'),
    recordWrap: query('#shareRecordWrap'),
    recordBtn: query('#shareRecordBtn')
  };

  let triggerEl = null;
  if (opts.trigger !== undefined) {
    triggerEl = typeof opts.trigger === 'string' ? doc.querySelector(opts.trigger) : opts.trigger;
  } else {
    triggerEl = doc.getElementById('shareStudioBtn');
  }

  const canvas = doc.createElement('canvas');
  canvas.width = 0;
  canvas.height = 0;

  const controller = new AbortController();
  const { signal } = controller;

  const state = {
    template: 'receipt',
    month: { year: 2026, month: 1 },
    token: 0,
    blobUrl: '',
    filename: '',
    model: null,
    appearance: FALLBACK_APPEARANCE,
    exportable: false,
    copyText: '',
    busy: false,
    opened: false,
    destroyed: false,
    recordTimer: null,
    copyResetTimer: null
  };

  function readNow() {
    if (getNow) {
      try {
        const value = getNow();
        const date = value instanceof Date ? value : new Date(value);
        if (Number.isFinite(date.getTime())) return date;
      } catch (error) { /* 注入异常时退回真实时间 */ }
    }
    return new Date();
  }

  function readPreferences() {
    try {
      const prefs = getPreferences();
      return prefs && typeof prefs === 'object' ? prefs : {};
    } catch (error) {
      return {};
    }
  }

  function readRecords() {
    try {
      const list = getRecords();
      return Array.isArray(list) ? list : [];
    } catch (error) {
      return [];
    }
  }

  function clearCopyReset() {
    if (state.copyResetTimer !== null) {
      clearTimeout(state.copyResetTimer);
      state.copyResetTimer = null;
    }
  }

  function resetCopyLabel() {
    clearCopyReset();
    els.copy.classList.remove('is-copied');
    els.copy.textContent = '复制文字';
  }

  function revokeBlobUrl() {
    if (state.blobUrl) {
      try { URL.revokeObjectURL(state.blobUrl); } catch (error) { /* ignore */ }
      state.blobUrl = '';
    }
    state.filename = '';
  }

  function disableActions() {
    els.download.removeAttribute('href');
    els.download.removeAttribute('download');
    els.download.classList.add('is-disabled');
    els.download.setAttribute('aria-disabled', 'true');
    els.download.setAttribute('tabindex', '-1');
    els.copy.disabled = true;
    resetCopyLabel();
  }

  function enableActions(url, filename) {
    els.download.href = url;
    els.download.setAttribute('download', filename);
    els.download.classList.remove('is-disabled');
    els.download.removeAttribute('aria-disabled');
    els.download.removeAttribute('tabindex');
    els.copy.disabled = false;
  }

  function setBusy(isBusy) {
    state.busy = isBusy === true;
    els.preview.setAttribute('aria-busy', state.busy ? 'true' : 'false');
    els.preview.classList.toggle('is-loading', state.busy);
    els.loading.hidden = !state.busy;
  }

  function setHint(message) {
    els.hint.textContent = message || '';
  }

  function hideFallback() {
    els.empty.hidden = true;
  }

  function showFallback(mark, message) {
    els.img.hidden = true;
    els.img.removeAttribute('src');
    els.emptyMark.textContent = mark || '印';
    els.emptyText.textContent = message || '';
    els.empty.hidden = false;
  }

  function updateRecordButton(show) {
    const visible = show === true && typeof openRecordForm === 'function' && !state.destroyed;
    els.recordWrap.hidden = !visible;
  }

  function refreshTabs() {
    for (const tab of els.tabs) {
      const active = tab.dataset.shareTemplate === state.template;
      tab.setAttribute('aria-pressed', active ? 'true' : 'false');
      tab.classList.toggle('is-active', active);
    }
  }

  function currentMonthIndex() {
    const today = getBeijingNow(readNow());
    return today ? today.year * 12 + (today.month - 1) : null;
  }

  function updateMonthBar() {
    els.monthBar.hidden = state.template !== 'monthly';
    els.monthLabel.textContent = `${state.month.year} 年 ${state.month.month} 月`;
    const nowIndex = currentMonthIndex();
    const viewIndex = state.month.year * 12 + (state.month.month - 1);
    els.nextMonth.disabled = nowIndex !== null && viewIndex >= nowIndex;
    els.prevMonth.disabled = false;
  }

  function ensureModalClassCleared() {
    if (!doc.querySelector('dialog[open]')) doc.documentElement.classList.remove('modal-open');
  }

  function buildPlan(template, records, prefs, appearance, now) {
    if (template === 'receipt') {
      const model = buildReceiptModel(records, now);
      if (!model) {
        return {
          mode: 'draw', model: null, exportable: false, filename: '',
          alt: '空白小票预览：第一杯，等你来记。',
          hint: `还没有咖啡记录，先记一杯，再来做成小票或小报。${PRIVACY_NOTE}`,
          showRecord: true
        };
      }
      return {
        mode: 'draw', model, exportable: true, filename: `一杯志-今日小票-${model.dateKey}.png`,
        alt: `今日小票：${model.name}${model.temperature ? `，${model.temperature}` : ''}${model.size ? `，${model.size}` : ''}，${model.dateLabel}。`,
        hint: `今日小票 · 取自最近喝的一杯「${model.name}」。${PRIVACY_NOTE}`,
        showRecord: false
      };
    }
    if (template === 'postcard') {
      const model = buildPostcardModel(records, now);
      return {
        mode: 'draw', model, exportable: true, filename: `一杯志-咖啡明信片-${model.dateKey}.png`,
        alt: `咖啡明信片：${model.quote.text} ${model.dateLabel}。`,
        hint: `咖啡明信片 · 今日一句与手账小统计，没有记录也能生成。${PRIVACY_NOTE}`,
        showRecord: !model.hasRecords
      };
    }
    if (template === 'stamp') {
      if (prefs.gamification === false) {
        return {
          mode: 'disabled', mark: '印', text: '印章暂时收起来了',
          hint: `你已在手账设置里关闭了印章，打开后可以生成集章卡。${PRIVACY_NOTE}`,
          showRecord: false
        };
      }
      const model = buildStampModelFromRecords(records, now);
      const hasRecords = countShareableRecords(records) > 0;
      if (!hasRecords) {
        return {
          mode: 'draw', model, exportable: false, filename: '',
          alt: '空白集章卡预览：已收集 0 / 12，等你盖下第一枚。',
          hint: `还没有咖啡记录，先记一杯，再来集章。${PRIVACY_NOTE}`,
          showRecord: true
        };
      }
      return {
        mode: 'draw', model, exportable: true, filename: `一杯志-咖啡印章册-${model.unlockedCount}枚.png`,
        alt: `我的咖啡印章册：已收集 ${model.unlockedCount} / ${model.total}。`,
        hint: `集章卡 · 4 × 3 印章格，已解锁的会盖成实章（已收集 ${model.unlockedCount} / ${model.total}）。${PRIVACY_NOTE}`,
        showRecord: false
      };
    }
    const model = buildMonthlyModel(records, state.month.year, state.month.month, now);
    if (!model.hasRecords) {
      return {
        mode: 'draw', model, exportable: false, filename: '',
        alt: `空白月度小报预览：${model.label}，这个月还没有记录。`,
        hint: `${model.isFuture ? '这个月还没到。' : '这个月还没有记录，换个月看看，或先记一杯。'}${PRIVACY_NOTE}`,
        showRecord: !model.isFuture
      };
    }
    return {
      mode: 'draw', model, exportable: true, filename: `一杯志-月度小报-${model.monthKey}.png`,
      alt: `月度小报：${model.label}，共 ${model.cups} 杯，点亮 ${model.litDays} 天。`,
      hint: `月度小报 · ${model.label}的饮用统计、Top 3 与杯印月历。${PRIVACY_NOTE}`,
      showRecord: false
    };
  }

  async function render() {
    if (state.destroyed || !dialog.open) return false;
    const token = ++state.token;
    const template = state.template;
    refreshTabs();
    updateMonthBar();
    revokeBlobUrl();
    state.model = null;
    state.exportable = false;
    state.copyText = '';
    disableActions();
    hideFallback();
    els.img.hidden = true;
    els.img.removeAttribute('src');
    els.img.alt = '';
    updateRecordButton(false);
    setBusy(true);

    const records = readRecords();
    const prefs = readPreferences();
    const now = readNow();
    let rawAppearance = null;
    try {
      rawAppearance = getAppearance ? await getAppearance(prefs) : await loadDefaultAppearance(prefs);
    } catch (error) {
      rawAppearance = null;
    }
    if (token !== state.token || !dialog.open || state.destroyed) return false;

    const appearance = normalizeAppearance(rawAppearance);
    state.appearance = appearance;
    applyShareAppearance(dialog, appearance);
    const fonts = resolveCanvasFonts(appearance);
    if (appearance.isPixel && doc.fonts && typeof doc.fonts.load === 'function') {
      // 像素主题的本地 @font-face：先等它加载完，Canvas 标题/数字才能用上像素字形（失败时用已加载字体栈回退）。
      try {
        await Promise.race([
          doc.fonts.load('400 36px "ShareStudioPixel"', '一杯志 咖啡小票 咖啡小报 0123456789'),
          new Promise(resolve => setTimeout(resolve, 1600))
        ]);
      } catch (error) { /* 字体加载失败不阻断出图 */ }
      if (token !== state.token || !dialog.open || state.destroyed) return false;
    }

    let plan;
    try {
      plan = buildPlan(template, records, prefs, appearance, now);
    } catch (error) {
      plan = { mode: 'error' };
    }
    if (token !== state.token || !dialog.open || state.destroyed) return false;

    // 让浏览器先把 tab 选中态 / 加载态画出来，再进行 Canvas 排版。
    await yieldSharePaint();
    if (token !== state.token || !dialog.open || state.destroyed) return false;

    if (plan.mode === 'disabled') {
      setBusy(false);
      showFallback(plan.mark, plan.text);
      setHint(plan.hint);
      updateRecordButton(false);
      return true;
    }
    if (plan.mode !== 'draw') {
      setBusy(false);
      showFallback('…', '这张图暂时没有排出来');
      setHint(`这张图暂时没排出来，请再点一次模板试试。${PRIVACY_NOTE}`);
      return false;
    }

    let dataUrl = '';
    let blob = null;
    try {
      const painted = paintShareCanvas(canvas, template, plan.model, appearance, fonts);
      if (painted) {
        dataUrl = canvas.toDataURL('image/png');
        if (plan.exportable) blob = await canvasToPngBlob(canvas);
      }
    } catch (error) {
      dataUrl = '';
      blob = null;
    }
    if (token !== state.token || !dialog.open || state.destroyed) return false;
    if (!dataUrl || (plan.exportable && !blob)) {
      setBusy(false);
      showFallback('…', '这张图暂时没有排出来');
      setHint(`这张图暂时没排出来，请再点一次模板试试。${PRIVACY_NOTE}`);
      return false;
    }

    let blobUrl = '';
    if (plan.exportable && blob) {
      blobUrl = URL.createObjectURL(blob);
      state.blobUrl = blobUrl;
      state.filename = plan.filename;
    }
    state.model = plan.model;
    state.exportable = plan.exportable;
    state.copyText = plan.exportable ? buildShareCopyText(plan.model) : '';
    els.img.alt = plan.alt;
    els.img.src = dataUrl;
    els.img.hidden = false;
    hideFallback();
    setBusy(false);
    setHint(plan.hint);
    updateRecordButton(plan.showRecord);
    if (plan.exportable && blobUrl) enableActions(blobUrl, plan.filename);
    else disableActions();
    return true;
  }

  function clearOwnedResources() {
    revokeBlobUrl();
    clearCopyReset();
    canvas.width = 0;
    canvas.height = 0;
    state.model = null;
    state.exportable = false;
    state.copyText = '';
    state.busy = false;
    els.preview.setAttribute('aria-busy', 'false');
    els.preview.classList.remove('is-loading');
    els.loading.hidden = true;
    els.img.hidden = true;
    els.img.removeAttribute('src');
    els.img.alt = '';
    hideFallback();
    updateRecordButton(false);
    disableActions();
    setHint('');
  }

  function handleClosed() {
    if (!state.opened) {
      ensureModalClassCleared();
      return;
    }
    state.opened = false;
    state.token += 1;
    clearOwnedResources();
    ensureModalClassCleared();
    if (onClose) {
      try { onClose(); } catch (error) { /* 外部回调异常不应阻断关闭 */ }
    }
  }

  function open() {
    if (state.destroyed) return Promise.resolve(false);
    if (state.recordTimer !== null) {
      clearTimeout(state.recordTimer);
      state.recordTimer = null;
    }
    const records = readRecords();
    const today = getBeijingNow(readNow());
    state.template = countShareableRecords(records) > 0 ? 'receipt' : 'postcard';
    state.month = today ? { year: today.year, month: today.month } : { year: 2000, month: 1 };
    state.opened = true;
    refreshTabs();
    updateMonthBar();
    if (!dialog.open) openModal(dialog);
    return render();
  }

  function close() {
    if (dialog.open) closeModal(dialog);
    handleClosed();
  }

  function refresh() {
    if (state.destroyed || !dialog.open) return Promise.resolve(false);
    return render();
  }

  function destroy() {
    if (state.destroyed) return;
    if (state.recordTimer !== null) {
      clearTimeout(state.recordTimer);
      state.recordTimer = null;
    }
    if (dialog.open) closeModal(dialog);
    handleClosed();
    state.destroyed = true;
    state.token += 1;
    controller.abort();
    clearOwnedResources();
    if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
  }

  /* ---------- 事件绑定（全部挂在 AbortController 上，destroy 时一次移除） ---------- */

  if (triggerEl && typeof triggerEl.addEventListener === 'function') {
    triggerEl.addEventListener('click', () => { open(); }, { signal });
  }

  dialog.addEventListener('click', event => {
    const target = event.target;
    if (target === dialog) {
      close();
      return;
    }
    if (target && typeof target.closest === 'function' && target.closest('[data-share-close]')) close();
  }, { signal });

  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  }, { signal });

  dialog.addEventListener('close', () => { handleClosed(); }, { signal });

  els.tabsWrap.addEventListener('click', event => {
    const target = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-share-template]')
      : null;
    if (!target) return;
    const next = target.dataset.shareTemplate;
    if (!TEMPLATE_LABELS[next]) return;
    state.template = next;
    refreshTabs();
    updateMonthBar();
    render();
  }, { signal });

  els.monthWrap.addEventListener('click', event => {
    const target = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-share-month]')
      : null;
    if (!target || target.disabled) return;
    const direction = target.dataset.shareMonth === 'prev' ? -1 : 1;
    const next = shiftMonth(state.month.year, state.month.month, direction);
    const nowIndex = currentMonthIndex();
    const nextIndex = next.year * 12 + (next.month - 1);
    if (direction > 0 && nowIndex !== null && nextIndex > nowIndex) return;
    state.month = { year: next.year, month: next.month };
    updateMonthBar();
    render();
  }, { signal });

  els.download.addEventListener('click', event => {
    if (state.busy || !state.exportable || els.download.classList.contains('is-disabled') || !els.download.getAttribute('href') || !state.blobUrl) {
      event.preventDefault();
    }
  }, { signal });

  els.copy.addEventListener('click', async () => {
    if (state.busy || !state.exportable || !state.copyText) return;
    const text = state.copyText;
    const ok = await copyToClipboard(text);
    if (state.destroyed || !dialog.open) return;
    clearCopyReset();
    els.copy.textContent = ok ? '已复制 ✓' : '复制失败，请重试';
    els.copy.classList.toggle('is-copied', ok === true);
    state.copyResetTimer = setTimeout(() => {
      state.copyResetTimer = null;
      els.copy.textContent = '复制文字';
      els.copy.classList.remove('is-copied');
    }, 1800);
  }, { signal });

  els.recordBtn.addEventListener('click', () => {
    if (typeof openRecordForm !== 'function') return;
    close();
    if (state.recordTimer !== null) clearTimeout(state.recordTimer);
    state.recordTimer = setTimeout(() => {
      state.recordTimer = null;
      if (state.destroyed) return;
      try { openRecordForm(); } catch (error) { /* 外部表单异常不冒泡成未捕获错误 */ }
    }, 90);
  }, { signal });

  return Object.freeze({ open, close, refresh, destroy });
}

export default createShareStudio;
