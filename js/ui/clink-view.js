/* 碰杯名片 · 视图层
 *
 * 对外只暴露 createClinkView 工厂（外加从领域层转出的 extractClinkToken 方便路由）。
 * 好友名片与待回看的 pendingFriendToken 只存在于本视图实例内存与弹窗 DOM 中：
 * 绝不写 localStorage、账本、偏好、备份或同步。
 * 所有动态文本都经过 esc() 或 textContent。
 */

import {
  esc,
  showToast as defaultShowToast,
  copyToClipboard as defaultCopyToClipboard,
  openModal,
  closeModal,
  X_ICON
} from './dom.js';
import {
  CLINK_HASH_PREFIX,
  CLINK_WEIGHTS,
  MAX_CLINK_CUPS,
  MAX_CLINK_DAYS,
  buildClinkProfile,
  buildClinkUrl,
  calcCompatibility,
  decodeClinkToken,
  encodeClinkToken,
  extractClinkToken
} from '../domain/clink.js';

export { extractClinkToken };

const COPY_ICON = '<svg class="clink-btn-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><rect x="8.5" y="8.5" width="10.5" height="11.5" rx="2.2" stroke="currentColor" stroke-width="1.6"/><path d="M15.2 8.5V6.8a2.2 2.2 0 0 0-2.2-2.2H6.7a2.3 2.3 0 0 0-2.3 2.3v7.3a2.2 2.2 0 0 0 2.2 2.2h1.9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

/* 静态渲染片段（动态值全部 esc / 数值钳制） */

function safeNumber(value, min, max, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function percentWidth(value, max) {
  const safe = safeNumber(value, 0, max, 0);
  return Math.round((safe / max) * 1000) / 10;
}

/**
 * 从真实摘要拼一句具体主句，只用 tags / brands，绝不混入金额、门店或记录 ID。
 */
export function buildSummaryLine(profile) {
  const source = profile && typeof profile === 'object' ? profile : {};
  const tag = Array.isArray(source.tags) && source.tags[0] ? String(source.tags[0]) : '';
  const brand = Array.isArray(source.brands) && source.brands[0] ? String(source.brands[0]) : '';
  if (tag && brand) return `一杯「${tag}」，最常去${brand}`;
  if (brand) return `最常去的那家，是${brand}`;
  if (tag) return `这一阵子偏爱「${tag}」`;
  return '正把每一杯慢慢写进手账里';
}

function renderHeader(title, subtitle = '') {
  return `<div class="clink-head">
    <div class="clink-head-copy">
      <h2 class="clink-title" id="clinkTitle">${esc(title)}</h2>
      ${subtitle ? `<p class="clink-sub">${esc(subtitle)}</p>` : ''}
    </div>
    <button type="button" class="dialog-close clink-close" data-clink-close aria-label="关闭碰杯名片">${X_ICON}</button>
  </div>`;
}

function renderChips(labels, className, emptyText) {
  if (!Array.isArray(labels) || labels.length === 0) {
    return `<li class="clink-card-empty">${esc(emptyText)}</li>`;
  }
  return labels.map(label => `<li class="clink-card-chip ${className}">${esc(label)}</li>`).join('');
}

function renderTemperature(profile) {
  const temperature = profile.temperature;
  const total = temperature.hot + temperature.ice + temperature.room;
  const rows = [
    { key: 'hot', label: '热', count: temperature.hot },
    { key: 'ice', label: '冰', count: temperature.ice },
    { key: 'room', label: '常温', count: temperature.room }
  ];
  const bars = rows.map(row => {
    const percent = total > 0 ? Math.round((row.count / total) * 100) : 0;
    const width = row.count > 0 ? Math.max(3, percent) : 0;
    const count = safeNumber(row.count, 0, MAX_CLINK_CUPS);
    return `<li class="clink-temp-row">
      <span class="clink-temp-label">${row.label}</span>
      <span class="clink-temp-track" aria-hidden="true"><i class="clink-temp-fill is-${row.key}" style="width:${width}%"></i></span>
      <span class="clink-temp-count">${count} 杯</span>
    </li>`;
  }).join('');
  return `<ul class="clink-temp-bars" aria-label="冷热偏好：热 ${safeNumber(temperature.hot, 0, MAX_CLINK_CUPS)} 杯，冰 ${safeNumber(temperature.ice, 0, MAX_CLINK_CUPS)} 杯，常温 ${safeNumber(temperature.room, 0, MAX_CLINK_CUPS)} 杯">${bars}</ul>`;
}

function renderCard(profile, mode) {
  const isOwn = mode === 'own';
  const role = isOwn ? '我的名片' : '好友名片';
  const cups = safeNumber(profile.cups, 0, MAX_CLINK_CUPS);
  const days = safeNumber(profile.days, 0, MAX_CLINK_DAYS);
  const digitCount = Math.max(String(cups).length, String(days).length);
  const numbersClass = digitCount >= 7 ? ' is-wide' : digitCount >= 5 ? ' is-long' : '';
  return `<article class="clink-card" aria-label="${isOwn ? '我的碰杯名片预览' : '好友的碰杯名片'}">
    <div class="clink-card-top">
      <span class="clink-card-brandmark">一杯志 · 咖啡名片</span>
      <span class="clink-card-role">${role}</span>
    </div>
    <p class="clink-card-summary">${esc(buildSummaryLine(profile))}</p>
    <p class="clink-card-intro">${isOwn ? '如果你也想认识我的口味，从这里开始：' : '朋友把 TA 的咖啡口味寄了过来：'}</p>
    <dl class="clink-card-numbers${numbersClass}">
      <div>
        <dt>累计杯数</dt>
        <dd><strong>${cups}</strong><span class="clink-card-unit">杯</span></dd>
      </div>
      <div>
        <dt>记录天数</dt>
        <dd><strong>${days}</strong><span class="clink-card-unit">天</span></dd>
      </div>
    </dl>
    <section class="clink-card-block" aria-label="常喝品牌">
      <h4 class="clink-card-label">常喝品牌</h4>
      <ul class="clink-card-chips">${renderChips(profile.brands, 'clink-card-chip-brand', '暂无品牌记录')}</ul>
    </section>
    <section class="clink-card-block" aria-label="口味偏好">
      <h4 class="clink-card-label">口味偏好</h4>
      <ul class="clink-card-chips">${renderChips(profile.tags, 'clink-card-chip-tag', '暂无口味标签')}</ul>
    </section>
    <section class="clink-card-block clink-card-temp" aria-label="冷热偏好">
      <h4 class="clink-card-label">冷热偏好</h4>
      ${renderTemperature(profile)}
    </section>
    <footer class="clink-card-foot">
      <span class="clink-card-fineprint">只聊口味，不谈账单</span>
      <span class="clink-card-seal" aria-hidden="true">
        <svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" stroke-width="2.6"/><circle cx="32" cy="32" r="23" fill="none" stroke="currentColor" stroke-width="1.1" stroke-dasharray="2 2"/><text x="32" y="39" text-anchor="middle" fill="currentColor" font-size="20" font-weight="700">碰杯</text></svg>
      </span>
    </footer>
  </article>`;
}

function formatPoints(value) {
  const rounded = Math.round(Number(value) * 10) / 10;
  if (!Number.isFinite(rounded)) return '0';
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function renderSharedBlock(label, items, variant, emptyText) {
  const content = Array.isArray(items) && items.length > 0
    ? items.map(item => `<span class="clink-shared-chip clink-shared-chip-${variant}">${esc(item)}</span>`).join('')
    : `<span class="clink-shared-empty">${esc(emptyText)}</span>`;
  return `<div class="clink-shared-block">
    <p class="clink-shared-label">${esc(label)}</p>
    <div class="clink-shared-chips">${content}</div>
  </div>`;
}

function renderMatch(compat) {
  if (!compat || !compat.available) {
    return `<section class="clink-match clink-match-empty" aria-labelledby="clinkMatchTitle">
      <h3 class="clink-match-title" id="clinkMatchTitle">咖啡合拍度</h3>
      <p class="clink-match-empty-copy">记下一杯咖啡后，就能算出你们的合拍度。</p>
    </section>`;
  }

  const score = safeNumber(compat.score, 0, 100);
  const label = String(compat.label || '各喝各的');
  const breakdown = compat.breakdown || { brands: 0, tags: 0, temperature: 0 };
  const myCups = safeNumber(compat.myCups, 0, MAX_CLINK_CUPS);
  const friendCups = safeNumber(compat.friendCups, 0, MAX_CLINK_CUPS);
  const bars = [
    { label: '品牌默契', value: breakdown.brands, max: CLINK_WEIGHTS.brands },
    { label: '口味同频', value: breakdown.tags, max: CLINK_WEIGHTS.tags },
    { label: '冷热相近', value: breakdown.temperature, max: CLINK_WEIGHTS.temperature }
  ].map(row => {
    const value = safeNumber(row.value, 0, row.max);
    const width = percentWidth(value, row.max);
    return `<li class="clink-match-bar">
      <span class="clink-match-bar-label">${row.label}</span>
      <span class="clink-match-bar-track" aria-hidden="true"><i class="clink-match-bar-fill" style="width:${width}%"></i></span>
      <b class="clink-match-bar-value">${formatPoints(value)}<span class="clink-match-bar-max">/${row.max}</span></b>
    </li>`;
  }).join('');

  return `<section class="clink-match" aria-labelledby="clinkMatchTitle">
    <div class="clink-match-head">
      <h3 class="clink-match-title" id="clinkMatchTitle">咖啡合拍度</h3>
      <p class="clink-match-cups">你 ${myCups} 杯 · TA ${friendCups} 杯</p>
    </div>
    <div class="clink-match-score">
      <p class="clink-score-num" role="img" aria-label="合拍度 ${score} 分，满分 100 分"><strong>${score}</strong><span class="clink-score-max">/100</span></p>
      <span class="clink-match-badge">${esc(label)}</span>
    </div>
    <ul class="clink-match-bars" aria-label="合拍度分项">${bars}</ul>
    <div class="clink-shared">
      ${renderSharedBlock('共同品牌', compat.sharedBrands, 'brand', '暂无重叠品牌')}
      ${renderSharedBlock('共同口味', compat.sharedTags, 'tag', '暂无重叠口味')}
    </div>
    <p class="clink-match-note">按品牌、口味与冷热偏好估算，仅供娱乐。名片内容可被转发或修改。</p>
  </section>`;
}

function renderFallback() {
  return `<div class="clink-fallback" data-clink-fallback hidden>
    <label class="clink-fallback-label" for="clinkLinkText">复制没成功，长按或全选下面的链接手动复制：</label>
    <textarea id="clinkLinkText" class="clink-link-text" rows="2" readonly spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
  </div>`;
}

function renderLive() {
  return '<span class="clink-live sr-only" role="status" aria-live="polite" data-clink-live></span>';
}

/* 保存图片：次按钮，夹在主按钮与关闭之间。 */
function renderSaveImageButton() {
  return '<button type="button" class="btn-outline clink-btn clink-secondary" data-clink-action="save-image">保存图片</button>';
}

function renderEmptyHtml() {
  return `${renderHeader('碰杯名片', '把你的口味写成一张小卡，寄给朋友碰个杯。')}
    <div class="clink-state clink-empty">
      <p class="clink-state-copy">先记下一杯咖啡，就能生成可以分享给朋友的碰杯名片。</p>
    </div>
    <div class="clink-actions clink-actions-single">
      <button type="button" class="btn-solid clink-btn clink-primary" data-clink-close>关闭</button>
    </div>
    ${renderLive()}`;
}

function renderErrorHtml(detail) {
  return `${renderHeader('无法读取这张名片', '链接可能不完整，或混入了无法识别的字符。')}
    <div class="clink-state clink-error-state" role="alert">
      <p class="clink-state-copy">请让朋友重新发送完整的碰杯名片链接。</p>
      <p class="clink-error-detail">${esc(detail || '名片内容无法识别')}</p>
    </div>
    <div class="clink-actions clink-actions-single">
      <button type="button" class="btn-solid clink-btn clink-primary" data-clink-close>关闭</button>
    </div>
    ${renderLive()}`;
}

function canNativeShare() {
  try {
    return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  } catch (error) {
    return false;
  }
}

function renderOwnHtml(profile) {
  return `${renderHeader('碰杯名片', '把你的口味写成一张小卡，寄给朋友碰个杯。')}
    ${renderCard(profile, 'own')}
    <div class="clink-actions">
      <button type="button" class="btn-solid clink-btn clink-primary" data-clink-action="copy-own" data-clink-copy>
        ${COPY_ICON}<span data-clink-copy-label>复制名片链接</span>
      </button>
      ${renderSaveImageButton()}
      ${canNativeShare() ? '<button type="button" class="btn-outline clink-btn clink-secondary" data-clink-action="share" data-clink-share>分享…</button>' : ''}
      <button type="button" class="btn-outline clink-btn clink-secondary" data-clink-close>关闭</button>
    </div>
    ${renderFallback()}
    ${renderLive()}`;
}

function renderFriendHtml(profile, compat) {
  const canReturn = !!(compat && compat.available);
  return `${renderHeader('朋友寄来一张名片', '看看你们的口味有多合得来（只读，不会写进你的账本）。')}
    ${renderCard(profile, 'friend')}
    ${renderMatch(compat)}
    <div class="clink-actions">
      ${canReturn ? `<button type="button" class="btn-solid clink-btn clink-primary" data-clink-action="copy-return" data-clink-copy>
        ${COPY_ICON}<span data-clink-copy-label>复制我的名片回敬</span>
      </button>` : `<button type="button" class="btn-solid clink-btn clink-primary" data-clink-action="start-record">记一杯，看合拍度</button>`}
      ${canReturn ? renderSaveImageButton() : ''}
      <button type="button" class="btn-outline clink-btn clink-secondary" data-clink-close>关闭</button>
    </div>
    ${canReturn ? renderFallback() : ''}
    ${renderLive()}`;
}

/* 杯卡成图（canvas 本地绘制，不加载任何外部字体 / 图片 / 脚本） ---------- */

/* 实际像素 1080×1440（3:4）。所有尺寸按 360×480 的逻辑像素排版再整体 ×3，
   这样圆角 10px、发丝线 1px、最小 12px 字都与页面上的名片同一口径。 */
const CARD_IMAGE_WIDTH = 1080;
const CARD_IMAGE_HEIGHT = 1440;
const CARD_IMAGE_SCALE = 3;
const CARD_IMAGE_LOGICAL_WIDTH = CARD_IMAGE_WIDTH / CARD_IMAGE_SCALE;
const CARD_IMAGE_LOGICAL_HEIGHT = CARD_IMAGE_HEIGHT / CARD_IMAGE_SCALE;
const CARD_IMAGE_RADIUS = 10;
const CARD_IMAGE_FONT_STACK = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif';
const CARD_IMAGE_COLORS = Object.freeze({
  paper: '#FBF6ED',
  card: '#FFFDF8',
  chip: '#F3E8D6',
  track: '#EFE5D6',
  ink: '#2F2117',
  inkSoft: '#5B493C',
  inkFaint: '#7A6959',
  stamp: '#B63A21',
  hairline: 'rgba(74,51,35,.14)'
});
const CARD_IMAGE_LAYOUT = Object.freeze({
  margin: 12,
  padding: 16,
  columnGap: 12,
  chipGap: 6,
  chipPadX: 8,
  chipRadius: 6,
  tempLabelWidth: 34,
  tempCountWidth: 46,
  tempColumnGap: 10,
  trackHeight: 4,
  stampSize: 42,
  footerPadTop: 10
});
const CARD_IMAGE_BRANDMARK = '一杯志 · 咖啡名片';
const CARD_IMAGE_FINEPRINT = '只聊口味，不谈账单';
const CARD_IMAGE_STAMP_CHAR = '碰';
const CARD_IMAGE_DOWNLOAD_NAME = 'coffee-card.png';
/* 冷热三行：同一种朱红，只用不透明度区分主次（不用橙 / 蓝 / 米三色）。 */
const CARD_IMAGE_TEMPERATURE_ROWS = Object.freeze([
  Object.freeze({ key: 'hot', label: '热', color: '#B84A2B', alpha: 1 }),
  Object.freeze({ key: 'ice', label: '冰', color: '#2B7C8F', alpha: 1 }),
  Object.freeze({ key: 'room', label: '常温', color: '#C99742', alpha: 1 })
]);
/* 从舒适到紧凑的排版档位：正文超出卡片版心时依次降档。
   最小字号 10 逻辑像素 = 30 实际像素（底部一行始终 12 逻辑 = 36 实际像素）。 */
const CARD_IMAGE_ATTEMPTS = Object.freeze([
  Object.freeze({ gap: 12, summary: 17, label: 12, chip: 12, chipPadY: 4, rowGap: 7 }),
  Object.freeze({ gap: 10, summary: 16, label: 12, chip: 12, chipPadY: 3, rowGap: 6 }),
  Object.freeze({ gap: 8, summary: 15, label: 12, chip: 12, chipPadY: 3, rowGap: 6 }),
  Object.freeze({ gap: 7, summary: 14, label: 11, chip: 11, chipPadY: 3, rowGap: 5 }),
  Object.freeze({ gap: 6, summary: 13, label: 11, chip: 10, chipPadY: 2, rowGap: 5 })
]);

/* 换行用：不能出现在行首的标点跟随上一个 token，不能出现在行尾的标点跟随下一个 token。 */
const CARD_IMAGE_NO_LINE_START = '，。、；：？！）】》」』”’,.;:?!)]}%…·';
const CARD_IMAGE_NO_LINE_END = '（【《「『“‘([{';
const CARD_IMAGE_WORD_CHAR = /[0-9A-Za-z@#&'’_.+\-/%$]/;

function setCardFont(ctx, weight, size) {
  ctx.font = `${weight} ${size}px ${CARD_IMAGE_FONT_STACK}`;
}

/* 手写圆角矩形路径（不依赖 ctx.roundRect）。 */
function traceRoundRect(ctx, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function tokenizeCardText(text) {
  const chars = Array.from(String(text == null ? '' : text));
  const tokens = [];
  let index = 0;
  while (index < chars.length) {
    if (chars[index] === ' ' || chars[index] === '\t') {
      tokens.push({ text: ' ', space: true });
      index += 1;
      continue;
    }
    let token = '';
    while (index < chars.length && CARD_IMAGE_NO_LINE_END.includes(chars[index])) {
      token += chars[index];
      index += 1;
    }
    if (index < chars.length) {
      if (CARD_IMAGE_WORD_CHAR.test(chars[index])) {
        while (index < chars.length && CARD_IMAGE_WORD_CHAR.test(chars[index])) {
          token += chars[index];
          index += 1;
        }
      } else {
        token += chars[index];
        index += 1;
      }
    }
    while (index < chars.length && CARD_IMAGE_NO_LINE_START.includes(chars[index])) {
      token += chars[index];
      index += 1;
    }
    if (token) tokens.push({ text: token, space: false });
  }
  return tokens;
}

/**
 * CJK 感知换行：逐 token 累计宽度，超出即换行。
 * 中文逐字可断；英文 / 数字连成一个词尽量不拆（只有单词本身比整行还宽时才逐字符硬拆）；
 * 收尾标点不落行首、起始标点不落行尾。
 */
function wrapCardText(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  let width = 0;
  const pushLine = () => {
    const trimmed = line.replace(/\s+$/, '');
    if (trimmed) lines.push(trimmed);
    line = '';
    width = 0;
  };
  for (const token of tokenizeCardText(text)) {
    if (token.space) {
      if (!line) continue;
      const spaceWidth = ctx.measureText(' ').width;
      if (width + spaceWidth > maxWidth) pushLine();
      else {
        line += ' ';
        width += spaceWidth;
      }
      continue;
    }
    const tokenWidth = ctx.measureText(token.text).width;
    if (tokenWidth <= maxWidth) {
      if (line && width + tokenWidth > maxWidth) pushLine();
      line += token.text;
      width += tokenWidth;
      continue;
    }
    /* 单个 token 比整行还宽：逐字符硬拆，保证不横向溢出。 */
    if (line) pushLine();
    for (const char of Array.from(token.text)) {
      const charWidth = ctx.measureText(char).width;
      if (line && width + charWidth > maxWidth) pushLine();
      line += char;
      width += charWidth;
    }
  }
  pushLine();
  return lines.length ? lines : [''];
}

/* 数字按等宽格子绘制：canvas 没有 font-variant-numeric，tabular 只能自己排。 */
function measureTabularText(ctx, text) {
  let cell = 0;
  for (let digit = 0; digit <= 9; digit += 1) {
    cell = Math.max(cell, ctx.measureText(String(digit)).width);
  }
  let width = 0;
  for (const char of Array.from(String(text))) {
    width += /[0-9]/.test(char) ? cell : ctx.measureText(char).width;
  }
  return { width, cell };
}

function drawTabularText(ctx, text, x, centerY) {
  const { cell } = measureTabularText(ctx, text);
  let cursor = x;
  for (const char of Array.from(String(text))) {
    const charWidth = ctx.measureText(char).width;
    if (/[0-9]/.test(char)) {
      ctx.fillText(char, cursor + (cell - charWidth) / 2, centerY);
      cursor += cell;
    } else {
      ctx.fillText(char, cursor, centerY);
      cursor += charWidth;
    }
  }
}

function toCardLabelList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item == null ? '' : item)).filter(Boolean);
}

function collectCardImageData(profile) {
  const source = profile && typeof profile === 'object' ? profile : {};
  const temperature = source.temperature && typeof source.temperature === 'object' ? source.temperature : {};
  const cups = safeNumber(source.cups, 0, MAX_CLINK_CUPS);
  const days = safeNumber(source.days, 0, MAX_CLINK_DAYS);
  const digitCount = Math.max(String(cups).length, String(days).length);
  return {
    summary: buildSummaryLine(source),
    cups,
    days,
    numberSize: digitCount >= 7 ? 17 : digitCount >= 5 ? 21 : 26,
    brands: toCardLabelList(source.brands),
    tags: toCardLabelList(source.tags),
    temperature: {
      hot: safeNumber(temperature.hot, 0, MAX_CLINK_CUPS),
      ice: safeNumber(temperature.ice, 0, MAX_CLINK_CUPS),
      room: safeNumber(temperature.room, 0, MAX_CLINK_CUPS)
    }
  };
}

/* 小方角标签自动换行排布：返回若干行，每行里的标签已量好宽高。 */
function planCardChipRows(ctx, items, chipSize, chipPadY, contentWidth) {
  if (!items.length) return [];
  const lineHeight = Math.round(chipSize * 1.4);
  const innerMax = contentWidth - CARD_IMAGE_LAYOUT.chipPadX * 2;
  const rows = [];
  let row = { chips: [], width: 0, height: 0 };
  setCardFont(ctx, 400, chipSize);
  for (const label of items) {
    const rawWidth = ctx.measureText(label).width;
    const lines = rawWidth > innerMax ? wrapCardText(ctx, label, innerMax) : [label];
    const textWidth = Math.max(...lines.map(line => ctx.measureText(line).width));
    const chip = {
      lines,
      lineHeight,
      width: Math.min(contentWidth, textWidth + CARD_IMAGE_LAYOUT.chipPadX * 2),
      height: lines.length * lineHeight + chipPadY * 2
    };
    const nextWidth = row.chips.length ? row.width + CARD_IMAGE_LAYOUT.chipGap + chip.width : chip.width;
    if (row.chips.length && nextWidth > contentWidth) {
      rows.push(row);
      row = { chips: [chip], width: chip.width, height: chip.height };
    } else {
      row.chips.push(chip);
      row.width = nextWidth;
      row.height = Math.max(row.height, chip.height);
    }
  }
  if (row.chips.length) rows.push(row);
  return rows;
}

function measureCardImage(ctx, data, attempt) {
  const contentX = CARD_IMAGE_LAYOUT.margin + CARD_IMAGE_LAYOUT.padding;
  const contentWidth = CARD_IMAGE_LOGICAL_WIDTH - contentX * 2;
  const contentTop = contentX;
  const contentBottom = CARD_IMAGE_LOGICAL_HEIGHT - contentX;
  const labelLineHeight = Math.round(attempt.label * 1.45);
  const blocks = [];

  const brandmarkSize = Math.max(attempt.label, 13);
  blocks.push({ kind: 'top', height: Math.round(brandmarkSize * 1.45), brandmarkSize });

  setCardFont(ctx, 600, attempt.summary);
  const summaryLines = wrapCardText(ctx, data.summary, contentWidth);
  const summaryLineHeight = Math.round(attempt.summary * 1.45);
  blocks.push({
    kind: 'summary',
    height: summaryLines.length * summaryLineHeight,
    lines: summaryLines,
    lineHeight: summaryLineHeight
  });

  const numberLineHeight = Math.round(data.numberSize * 1.15);
  blocks.push({
    kind: 'numbers',
    height: 12 + numberLineHeight + 4 + labelLineHeight,
    padTop: 12,
    numberLineHeight,
    labelLineHeight
  });

  const chipGroups = [
    { kind: 'brands', title: '常喝品牌', items: data.brands, empty: '暂无品牌记录' },
    { kind: 'tags', title: '口味偏好', items: data.tags, empty: '暂无口味标签' }
  ];
  for (const group of chipGroups) {
    const rows = planCardChipRows(ctx, group.items, attempt.chip, attempt.chipPadY, contentWidth);
    const rowsHeight = rows.length
      ? rows.reduce((sum, row) => sum + row.height, 0) + CARD_IMAGE_LAYOUT.chipGap * (rows.length - 1)
      : labelLineHeight;
    blocks.push({
      kind: group.kind,
      title: group.title,
      empty: group.empty,
      rows,
      labelLineHeight,
      height: labelLineHeight + 6 + rowsHeight
    });
  }

  const tempRowHeight = 16;
  blocks.push({
    kind: 'temp',
    labelLineHeight,
    rowHeight: tempRowHeight,
    height: labelLineHeight + 8 + tempRowHeight * 3 + attempt.rowGap * 2
  });

  const bodyHeight = blocks.reduce((sum, block) => sum + block.height, 0) + attempt.gap * (blocks.length - 1);
  const footerHeight = 1 + CARD_IMAGE_LAYOUT.footerPadTop + CARD_IMAGE_LAYOUT.stampSize;
  return {
    attempt,
    blocks,
    contentX,
    contentWidth,
    contentTop,
    contentBottom,
    footerHeight,
    bodyHeight,
    bodyAvailable: contentBottom - contentTop - footerHeight - attempt.gap
  };
}

function planCardImage(ctx, data) {
  let chosen = null;
  for (const attempt of CARD_IMAGE_ATTEMPTS) {
    chosen = measureCardImage(ctx, data, attempt);
    if (chosen.bodyHeight <= chosen.bodyAvailable) return chosen;
  }
  /* 极端长标签仍超出版心：整体等比收紧一次（字号不低于 10 逻辑像素 = 30 实际像素）。 */
  const ratio = Math.max(0.8, chosen.bodyAvailable / Math.max(1, chosen.bodyHeight));
  if (ratio < 0.999) {
    const tight = chosen.attempt;
    const fallback = measureCardImage(ctx, data, {
      gap: Math.max(4, Math.round(tight.gap * ratio)),
      summary: Math.max(12, Math.round(tight.summary * ratio)),
      label: Math.max(10, Math.round(tight.label * ratio)),
      chip: Math.max(10, Math.round(tight.chip * ratio)),
      chipPadY: Math.max(2, Math.round(tight.chipPadY * ratio)),
      rowGap: Math.max(4, Math.round(tight.rowGap * ratio))
    });
    if (fallback.bodyHeight < chosen.bodyHeight) chosen = fallback;
  }
  return chosen;
}

function drawCardChipRows(ctx, plan, block, y) {
  const { attempt } = plan;
  let rowY = y;
  setCardFont(ctx, 400, attempt.chip);
  for (const row of block.rows) {
    let chipX = plan.contentX;
    for (const chip of row.chips) {
      traceRoundRect(ctx, chipX, rowY, chip.width, chip.height, CARD_IMAGE_LAYOUT.chipRadius);
      ctx.fillStyle = CARD_IMAGE_COLORS.chip;
      ctx.fill();
      ctx.fillStyle = CARD_IMAGE_COLORS.ink;
      chip.lines.forEach((line, index) => {
        ctx.fillText(line, chipX + CARD_IMAGE_LAYOUT.chipPadX, rowY + attempt.chipPadY + (index + 0.5) * chip.lineHeight);
      });
      chipX += chip.width + CARD_IMAGE_LAYOUT.chipGap;
    }
    rowY += row.height + CARD_IMAGE_LAYOUT.chipGap;
  }
}

function drawCardBlock(ctx, plan, data, role, block, y) {
  const { attempt, contentX, contentWidth } = plan;
  const contentRight = contentX + contentWidth;

  if (block.kind === 'top') {
    setCardFont(ctx, 600, block.brandmarkSize);
    ctx.fillStyle = CARD_IMAGE_COLORS.ink;
    ctx.fillText(CARD_IMAGE_BRANDMARK, contentX, y + block.height / 2);
    setCardFont(ctx, 400, attempt.label);
    ctx.fillStyle = CARD_IMAGE_COLORS.inkFaint;
    ctx.textAlign = 'right';
    ctx.fillText(role, contentRight, y + block.height / 2);
    ctx.textAlign = 'left';
    return;
  }

  if (block.kind === 'summary') {
    setCardFont(ctx, 600, attempt.summary);
    ctx.fillStyle = CARD_IMAGE_COLORS.ink;
    block.lines.forEach((line, index) => {
      ctx.fillText(line, contentX, y + (index + 0.5) * block.lineHeight);
    });
    return;
  }

  if (block.kind === 'numbers') {
    ctx.fillStyle = CARD_IMAGE_COLORS.hairline;
    ctx.fillRect(contentX, y, contentWidth, 1);
    const columnWidth = (contentWidth - CARD_IMAGE_LAYOUT.columnGap) / 2;
    const numberCenter = y + block.padTop + block.numberLineHeight / 2;
    const labelCenter = y + block.padTop + block.numberLineHeight + 4 + block.labelLineHeight / 2;
    const columns = [
      { value: String(data.cups), unit: '杯', label: '累计杯数' },
      { value: String(data.days), unit: '天', label: '记录天数' }
    ];
    columns.forEach((column, index) => {
      const columnX = contentX + index * (columnWidth + CARD_IMAGE_LAYOUT.columnGap);
      setCardFont(ctx, 600, data.numberSize);
      ctx.fillStyle = CARD_IMAGE_COLORS.ink;
      const metrics = measureTabularText(ctx, column.value);
      drawTabularText(ctx, column.value, columnX, numberCenter);
      setCardFont(ctx, 400, 13);
      ctx.fillStyle = CARD_IMAGE_COLORS.inkSoft;
      ctx.fillText(column.unit, columnX + metrics.width + 4, numberCenter);
      setCardFont(ctx, 400, attempt.label);
      ctx.fillStyle = CARD_IMAGE_COLORS.inkFaint;
      ctx.fillText(column.label, columnX, labelCenter);
    });
    return;
  }

  if (block.kind === 'brands' || block.kind === 'tags') {
    setCardFont(ctx, 400, attempt.label);
    ctx.fillStyle = CARD_IMAGE_COLORS.inkSoft;
    ctx.fillText(block.title, contentX, y + block.labelLineHeight / 2);
    if (block.rows.length) {
      drawCardChipRows(ctx, plan, block, y + block.labelLineHeight + 6);
      return;
    }
    ctx.fillStyle = CARD_IMAGE_COLORS.inkFaint;
    ctx.fillText(block.empty, contentX, y + block.labelLineHeight + 6 + block.labelLineHeight / 2);
    return;
  }

  if (block.kind === 'temp') {
    setCardFont(ctx, 400, attempt.label);
    ctx.fillStyle = CARD_IMAGE_COLORS.inkSoft;
    ctx.fillText('冷热偏好', contentX, y + block.labelLineHeight / 2);
    const trackX = contentX + CARD_IMAGE_LAYOUT.tempLabelWidth + CARD_IMAGE_LAYOUT.tempColumnGap;
    const trackWidth = Math.max(
      0,
      contentWidth - CARD_IMAGE_LAYOUT.tempLabelWidth - CARD_IMAGE_LAYOUT.tempCountWidth - CARD_IMAGE_LAYOUT.tempColumnGap * 2
    );
    const total = data.temperature.hot + data.temperature.ice + data.temperature.room;
    let rowY = y + block.labelLineHeight + 8;
    for (const row of CARD_IMAGE_TEMPERATURE_ROWS) {
      const count = data.temperature[row.key];
      const centerY = rowY + block.rowHeight / 2;
      setCardFont(ctx, 400, 13);
      ctx.fillStyle = CARD_IMAGE_COLORS.inkSoft;
      ctx.fillText(row.label, contentX, centerY);
      traceRoundRect(ctx, trackX, centerY - CARD_IMAGE_LAYOUT.trackHeight / 2, trackWidth, CARD_IMAGE_LAYOUT.trackHeight, 2);
      ctx.fillStyle = CARD_IMAGE_COLORS.track;
      ctx.fill();
      const percent = total > 0 ? Math.round((count / total) * 100) : 0;
      const fillWidth = count > 0 ? (Math.max(3, percent) / 100) * trackWidth : 0;
      if (fillWidth > 0) {
        traceRoundRect(ctx, trackX, centerY - CARD_IMAGE_LAYOUT.trackHeight / 2, fillWidth, CARD_IMAGE_LAYOUT.trackHeight, 2);
        ctx.fillStyle = row.color || CARD_IMAGE_COLORS.stamp;
        ctx.fill();
      }
      ctx.fillStyle = CARD_IMAGE_COLORS.ink;
      ctx.textAlign = 'right';
      ctx.fillText(`${count} 杯`, contentRight, centerY);
      ctx.textAlign = 'left';
      rowY += block.rowHeight + attempt.rowGap;
    }
  }
}

/* 底部：发丝线 + 12px 弱墨一行 + 右下角朱红圆印。 */
function drawCardFooter(ctx, plan) {
  const footerTop = plan.contentBottom - plan.footerHeight;
  ctx.fillStyle = CARD_IMAGE_COLORS.hairline;
  ctx.fillRect(plan.contentX, footerTop, plan.contentWidth, 1);
  const rowCenter = footerTop + 1 + CARD_IMAGE_LAYOUT.footerPadTop + CARD_IMAGE_LAYOUT.stampSize / 2;
  setCardFont(ctx, 400, 12);
  ctx.fillStyle = CARD_IMAGE_COLORS.inkFaint;
  ctx.fillText(CARD_IMAGE_FINEPRINT, plan.contentX, rowCenter);
  const centerX = plan.contentX + plan.contentWidth - CARD_IMAGE_LAYOUT.stampSize / 2;
  ctx.beginPath();
  ctx.arc(centerX, rowCenter, CARD_IMAGE_LAYOUT.stampSize / 2 - 1.5, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = CARD_IMAGE_COLORS.stamp;
  ctx.stroke();
  setCardFont(ctx, 600, 20);
  ctx.fillStyle = CARD_IMAGE_COLORS.stamp;
  /* 用字形墨迹盒做垂直居中：middle 基线按 em 盒居中，汉字会略偏上。 */
  const metrics = ctx.measureText(CARD_IMAGE_STAMP_CHAR);
  const ascent = Number.isFinite(metrics.actualBoundingBoxAscent) ? metrics.actualBoundingBoxAscent : 0;
  const descent = Number.isFinite(metrics.actualBoundingBoxDescent) ? metrics.actualBoundingBoxDescent : 0;
  const baseline = ascent || descent ? rowCenter + (ascent - descent) / 2 : rowCenter;
  ctx.textBaseline = ascent || descent ? 'alphabetic' : 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(CARD_IMAGE_STAMP_CHAR, centerX, baseline);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
}

/** 画一张 1080×1440 的竖版名片图。数据只来自传入的 profile 与 buildSummaryLine。 */
function drawCardImage(profile, role) {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_IMAGE_WIDTH;
  canvas.height = CARD_IMAGE_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d 不可用');
  const data = collectCardImageData(profile);
  const plan = planCardImage(ctx, data);

  ctx.setTransform(CARD_IMAGE_SCALE, 0, 0, CARD_IMAGE_SCALE, 0, 0);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = CARD_IMAGE_COLORS.paper;
  ctx.fillRect(0, 0, CARD_IMAGE_LOGICAL_WIDTH, CARD_IMAGE_LOGICAL_HEIGHT);

  const cardWidth = CARD_IMAGE_LOGICAL_WIDTH - CARD_IMAGE_LAYOUT.margin * 2;
  const cardHeight = CARD_IMAGE_LOGICAL_HEIGHT - CARD_IMAGE_LAYOUT.margin * 2;
  traceRoundRect(
    ctx,
    CARD_IMAGE_LAYOUT.margin + 0.5,
    CARD_IMAGE_LAYOUT.margin + 0.5,
    cardWidth - 1,
    cardHeight - 1,
    CARD_IMAGE_RADIUS
  );
  ctx.fillStyle = CARD_IMAGE_COLORS.card;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = CARD_IMAGE_COLORS.hairline;
  ctx.stroke();

  let y = plan.contentTop;
  for (const block of plan.blocks) {
    drawCardBlock(ctx, plan, data, role, block, y);
    y += block.height + plan.attempt.gap;
  }
  drawCardFooter(ctx, plan);
  return canvas;
}

function dataUrlToBlob(dataUrl) {
  const parts = String(dataUrl).split(',');
  const mimeMatch = /:(.*?);/.exec(parts[0] || '');
  const binary = atob(parts[1] || '');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mimeMatch ? mimeMatch[1] : 'image/png' });
}

/* token 输入规范化 */

/**
 * 支持完整 URL（含 #cup= 或 ?cup=）、裸 #cup=、cup= 前缀或纯 token。
 * 先截第一个 & 或 #，再 decodeURIComponent（若有 %），解码后再次截断 & / #。
 */
function cleanTokenSegment(value) {
  let text = String(value == null ? '' : value).trim();
  text = text.split(/[&#]/)[0];
  if (text.includes('%')) {
    try {
      text = decodeURIComponent(text).split(/[&#]/)[0];
    } catch (error) {
      /* 保留原文，交给 decodeClinkToken 报错。 */
    }
  }
  return text;
}

function normalizeTokenInput(value) {
  let raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  const hashIdx = raw.indexOf('#cup=');
  if (hashIdx !== -1) {
    return cleanTokenSegment(raw.slice(hashIdx + CLINK_HASH_PREFIX.length));
  }
  const queryMatch = raw.match(/[?&]cup=([^&#]*)/);
  if (queryMatch) return cleanTokenSegment(queryMatch[1]);
  if (raw.startsWith('#cup=')) return cleanTokenSegment(raw.slice(CLINK_HASH_PREFIX.length));
  if (raw.startsWith('#')) raw = raw.slice(1);
  if (raw.startsWith('cup=')) raw = raw.slice(4);
  return cleanTokenSegment(raw);
}

/* 工厂 */

export function createClinkView({
  dialog,
  panel,
  getRecords,
  showToast = defaultShowToast,
  copyToClipboard = defaultCopyToClipboard,
  onRequestRecord = null
} = {}) {
  if (!dialog || !panel) throw new TypeError('createClinkView 需要 dialog 与 panel 元素');
  if (!dialog.hasAttribute('aria-labelledby')) dialog.setAttribute('aria-labelledby', 'clinkTitle');

  const state = {
    mode: 'closed',
    renderId: 0,
    token: '',
    link: '',
    profile: null,
    compat: null,
    bound: false,
    destroyed: false
  };

  /* 只在内存中保存的「先去记一杯，稍后回看」好友 token；绝不持久化。 */
  let pendingFriendToken = '';
  /* 「保存图片」生成的下载用 object URL：下次打开 / 关闭 / 销毁时 revoke，不留引用。 */
  let imageObjectUrl = '';
  /* 已被用户主动关闭的好友 token：浏览器后退或初始 hash 不再自动弹出。 */
  const dismissedTokens = new Set();

  function readRecords() {
    try {
      const value = typeof getRecords === 'function' ? getRecords() : [];
      return Array.isArray(value) ? value : [];
    } catch (error) {
      return [];
    }
  }

  function isDialogOpen() {
    return !!(dialog.open || (typeof dialog.hasAttribute === 'function' && dialog.hasAttribute('open')));
  }

  function currentBase() {
    try {
      return String(window.location.href).split('#')[0];
    } catch (error) {
      return '';
    }
  }

  function replaceCurrentUrl(url) {
    try {
      if (window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState(window.history.state || null, '', url);
      }
    } catch (error) {
      /* 历史记录 API 不可用或被限制时不强求。 */
    }
  }

  /* 关闭后清理地址栏里的好友名片 hash；其它 hash（#journal 等）不动。 */
  function cleanupCupHash() {
    try {
      if (typeof window.location.hash === 'string' && window.location.hash.startsWith(CLINK_HASH_PREFIX)) {
        replaceCurrentUrl(window.location.pathname + window.location.search);
      }
    } catch (error) {
      /* ignore */
    }
  }

  /* 标记当前历史条目已展示过这个好友 token，供后退（popstate）识别。 */
  function markHistoryToken(token) {
    try {
      if (window.history && typeof window.history.replaceState === 'function'
        && window.location.hash === `${CLINK_HASH_PREFIX}${token}`) {
        const prev = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
        window.history.replaceState({ ...prev, __clinkToken: token }, '', window.location.href);
      }
    } catch (error) {
      /* ignore */
    }
  }

  function setHtml(html) {
    releaseImagePreview();
    state.renderId += 1;
    panel.innerHTML = html;
  }

  /* 清掉名片图预览块与 object URL（幂等）。 */
  function releaseImagePreview() {
    if (imageObjectUrl) {
      try { URL.revokeObjectURL(imageObjectUrl); } catch (error) { /* ignore */ }
      imageObjectUrl = '';
    }
    const blocks = panel.querySelectorAll('.clink-image-preview');
    for (const block of blocks) block.remove();
  }

  function openDialog() {
    if (!isDialogOpen()) openModal(dialog);
  }

  function releaseScrollLock() {
    /* dom.openModal 会给 <html> 加 modal-open 来锁滚动；关闭时如果没有别的 dialog 开着，
       顺手把这个页面级锁解开（其它 dialog 仍开着时不动它）。 */
    try {
      const root = document.documentElement;
      if (root.classList.contains('modal-open') && !document.querySelector('dialog[open]')) {
        root.classList.remove('modal-open');
      }
    } catch (error) {
      /* 解滚动锁失败不影响关闭。 */
    }
  }

  /* reset(options.rememberDismissal)：用户主动关闭好友名片时把 token 记入 dismissedTokens；
     内部切换视图（如 start-record 后 close）不需要额外关闭动作，直接走 close() 默认行为即可。 */
  function reset({ rememberDismissal = true } = {}) {
    const wasFriend = state.mode === 'friend';
    const previousToken = state.token;
    if (rememberDismissal && wasFriend && previousToken && !pendingFriendToken) {
      dismissedTokens.add(previousToken);
    }
    state.mode = 'closed';
    state.token = '';
    state.link = '';
    state.profile = null;
    state.compat = null;
    state.renderId += 1;
    releaseImagePreview();
    panel.innerHTML = '';
    cleanupCupHash();
    releaseScrollLock();
  }

  function open() {
    if (state.destroyed) return false;
    /* 自己主动打开名片时清掉待回看的 token，避免串台。 */
    pendingFriendToken = '';
    /* 自己的名片不写地址栏；若地址栏还挂着好友 token，先清掉以免混淆。 */
    cleanupCupHash();
    const myRecords = readRecords();
    const profile = buildClinkProfile(myRecords);
    if (profile.cups <= 0) {
      state.mode = 'empty';
      state.token = '';
      state.link = '';
      state.profile = null;
      state.compat = null;
      setHtml(renderEmptyHtml());
      openDialog();
      return false;
    }
    let token = '';
    let link = '';
    try {
      token = encodeClinkToken(profile);
      link = buildClinkUrl(currentBase(), token);
    } catch (error) {
      state.mode = 'error';
      state.token = '';
      state.link = '';
      state.profile = null;
      state.compat = null;
      setHtml(renderErrorHtml('名片暂时没能生成，请稍后再试'));
      openDialog();
      return false;
    }
    state.mode = 'own';
    state.token = token;
    state.link = link;
    state.profile = profile;
    state.compat = null;
    setHtml(renderOwnHtml(profile));
    openDialog();
    return true;
  }

  function openFromToken(tokenValue, { fromHash = false } = {}) {
    if (state.destroyed) return false;
    const token = normalizeTokenInput(tokenValue);
    if (!fromHash && token) dismissedTokens.delete(token);
    /* 同一张好友名片已经开着：不重绘，避免把刚复制的状态清掉。 */
    if (state.mode === 'friend' && state.token === token && state.profile && isDialogOpen()) return true;

    const decoded = decodeClinkToken(token);
    if (!decoded.ok) {
      state.mode = 'error';
      state.token = token;
      state.link = '';
      state.profile = null;
      state.compat = null;
      setHtml(renderErrorHtml(decoded.error));
      openDialog();
      return false;
    }

    const myRecords = readRecords();
    const compat = calcCompatibility(myRecords, decoded.profile);
    state.mode = 'friend';
    state.token = token;
    state.link = '';
    state.profile = decoded.profile;
    state.compat = compat;
    setHtml(renderFriendHtml(decoded.profile, compat));
    openDialog();
    if (fromHash) markHistoryToken(token);
    return true;
  }

  function close() {
    try {
      if (dialog.open || isDialogOpen()) {
        if (dialog.open) closeModal(dialog);
        else if (typeof dialog.removeAttribute === 'function') dialog.removeAttribute('open');
      }
    } catch (error) {
      if (typeof dialog.removeAttribute === 'function') dialog.removeAttribute('open');
    }
    reset();
  }

  /**
   * 从「去记一杯」流程恢复好友名片：本机已有记录时重新打开好友名片并算出合拍度。
   * 返回 true 表示已重新弹出；记录仍为空时保留 pendingFriendToken 返回 false。
   */
  function resumePendingFriend() {
    if (state.destroyed || !pendingFriendToken) return false;
    const token = pendingFriendToken;
    if (readRecords().length === 0) return false;
    pendingFriendToken = '';
    dismissedTokens.delete(token);
    return openFromToken(token);
  }

  function abandonPendingFriend() {
    pendingFriendToken = '';
  }

  function announce(message) {
    const live = panel.querySelector('[data-clink-live]');
    if (live) live.textContent = message;
  }

  function showFallback(link, hint) {
    const fallback = panel.querySelector('[data-clink-fallback]');
    if (!fallback) return;
    const label = fallback.querySelector('.clink-fallback-label');
    const input = fallback.querySelector('.clink-link-text');
    if (label) label.textContent = hint;
    fallback.hidden = false;
    if (input) {
      input.value = link;
      input.style.height = 'auto';
      const nextHeight = Math.min(220, Math.max(58, input.scrollHeight + 2));
      input.style.height = `${nextHeight}px`;
    }
    try {
      if (input) {
        input.focus({ preventScroll: true });
        input.select();
        input.setSelectionRange(0, link.length);
      }
    } catch (error) {
      /* 不能自动选中时，用户仍可长按 / 全选手动复制。 */
    }
  }

  function hideFallback() {
    const fallback = panel.querySelector('[data-clink-fallback]');
    if (!fallback) return;
    fallback.hidden = true;
    const input = fallback.querySelector('.clink-link-text');
    if (input) {
      input.value = '';
      input.style.height = '';
    }
  }

  async function handleCopy(action, button) {
    if (!button || button.dataset.clinkBusy === '1') return;
    const renderId = state.renderId;
    let link = '';
    let idleLabel = '';
    let doneText = '';
    let doneAnnounce = '';
    let fallbackHint = '';

    if (action === 'copy-own') {
      link = state.link;
      idleLabel = '复制名片链接';
      doneText = '已复制，发给朋友吧 ✓';
      doneAnnounce = '名片链接已复制，发给朋友碰个杯吧';
      fallbackHint = '复制没成功，长按或全选下面的链接手动复制：';
    } else if (action === 'copy-return') {
      const profile = buildClinkProfile(readRecords());
      if (profile.cups <= 0) {
        announce('先记一杯，才有自己的名片可以回敬');
        return;
      }
      try {
        link = buildClinkUrl(currentBase(), encodeClinkToken(profile));
      } catch (error) {
        announce('名片暂时没能生成，请稍后再试');
        return;
      }
      idleLabel = '复制我的名片回敬';
      doneText = '已复制，回敬给朋友吧 ✓';
      doneAnnounce = '你的名片链接已复制，回敬给朋友吧';
      fallbackHint = '回敬链接没自动复制成功，长按或全选下面的链接手动复制：';
    } else {
      return;
    }
    if (!link) return;

    button.dataset.clinkBusy = '1';
    button.setAttribute('aria-busy', 'true');
    let ok = false;
    try {
      ok = !!(await copyToClipboard(link));
    } catch (error) {
      ok = false;
    }
    delete button.dataset.clinkBusy;
    button.removeAttribute('aria-busy');
    /* 等待期间弹窗被关闭或重新渲染：不要动已经换掉的 DOM。 */
    if (state.renderId !== renderId || !isDialogOpen()) return;

    if (ok) {
      /* 复制反馈只落在按钮本身与 sr-only live 区：不弹顶部 toast / modal-toast 遮挡标题。 */
      const labelEl = button.querySelector('[data-clink-copy-label]');
      if (labelEl) labelEl.textContent = doneText;
      button.classList.add('is-copied');
      button.dataset.copied = 'true';
      hideFallback();
      announce(`${doneText}。${doneAnnounce}`);
    } else {
      /* 之前成功过、这次却没有复制成功：按钮回到未复制状态，避免状态说谎。 */
      button.classList.remove('is-copied');
      delete button.dataset.copied;
      const labelEl = button.querySelector('[data-clink-copy-label]');
      if (labelEl) labelEl.textContent = idleLabel;
      showFallback(link, fallbackHint);
      announce('复制没有成功，已显示可以手动复制的链接');
    }
  }

  async function handleShare(button) {
    if (!button || button.dataset.clinkBusy === '1') return;
    const link = state.link || (state.token ? buildClinkUrl(currentBase(), state.token) : '');
    if (!link || !canNativeShare()) return;
    const renderId = state.renderId;
    button.dataset.clinkBusy = '1';
    button.setAttribute('aria-busy', 'true');
    try {
      await navigator.share({ title: '碰杯名片', text: '来看看我的咖啡口味名片', url: link });
      if (state.renderId === renderId) announce('名片已分享');
    } catch (error) {
      if (error && error.name !== 'AbortError' && state.renderId === renderId) {
        showFallback(link, '系统分享未完成，可长按或全选下面的链接手动复制：');
        announce('系统分享未完成，已显示可手动复制的链接');
      }
    } finally {
      delete button.dataset.clinkBusy;
      button.removeAttribute('aria-busy');
    }
  }

  /* 把新生成的预览块滚进弹层可视区（只动弹层自身滚动，不滚页面）。 */
  function revealImagePreview(block) {
    try {
      const panelRect = panel.getBoundingClientRect();
      const blockRect = block.getBoundingClientRect();
      if (blockRect.bottom > panelRect.bottom) {
        panel.scrollTop += blockRect.bottom - panelRect.bottom + 8;
      }
    } catch (error) {
      /* 量不到位置时不影响图片本身。 */
    }
  }

  async function handleSaveImage(button) {
    if (!button || button.dataset.clinkBusy === '1') return;
    if (!state.profile || (state.mode !== 'own' && state.mode !== 'friend')) return;
    const renderId = state.renderId;
    const role = state.mode === 'own' ? '我的名片' : '好友名片';
    button.dataset.clinkBusy = '1';
    button.setAttribute('aria-busy', 'true');
    let dataUrl = '';
    let blob = null;
    try {
      const canvas = drawCardImage(state.profile, role);
      dataUrl = canvas.toDataURL('image/png');
      if (typeof canvas.toBlob === 'function') {
        blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      }
      if (!blob) blob = dataUrlToBlob(dataUrl);
    } catch (error) {
      dataUrl = '';
      blob = null;
    }
    delete button.dataset.clinkBusy;
    button.removeAttribute('aria-busy');
    /* 等待期间弹窗被关闭或重新渲染：不要动已经换掉的 DOM。 */
    if (state.renderId !== renderId || !isDialogOpen()) return;
    if (!dataUrl || !blob) {
      announce('名片图片没有生成成功，请稍后再试');
      return;
    }

    /* 幂等：先清掉旧预览块与旧 object URL，再插入新的，保证只有一个预览块。 */
    releaseImagePreview();
    const actions = panel.querySelector('.clink-actions');
    if (!actions) return;
    const block = document.createElement('div');
    block.className = 'clink-image-preview';
    const img = document.createElement('img');
    img.alt = '咖啡名片图片，可长按保存';
    img.width = CARD_IMAGE_WIDTH;
    img.height = CARD_IMAGE_HEIGHT;
    img.decoding = 'async';
    img.src = dataUrl;
    const hint = document.createElement('p');
    hint.className = 'clink-image-hint';
    hint.textContent = '长按图片保存，或点下面的下载';
    const link = document.createElement('a');
    link.className = 'clink-image-download';
    link.download = CARD_IMAGE_DOWNLOAD_NAME;
    try {
      imageObjectUrl = URL.createObjectURL(blob);
      link.href = imageObjectUrl;
    } catch (error) {
      imageObjectUrl = '';
      link.href = dataUrl;
    }
    block.append(img, hint, link);
    actions.insertAdjacentElement('afterend', block);
    announce('名片图片已生成');
    revealImagePreview(block);
    /* 图片解码完成后版式高度才最终确定，再对齐一次。 */
    img.addEventListener('load', () => revealImagePreview(block), { once: true });
  }

  function handleStartRecord() {
    if (state.mode !== 'friend' || !state.token) return;
    /* 暂存好友 token（仅内存），主动关闭名片（把当前好友加入 dismissedTokens，
       防止关闭/后退时又被自动弹回），然后打开记一杯表单。 */
    const token = state.token;
    close();
    pendingFriendToken = token;
    try {
      if (typeof onRequestRecord === 'function') {
        onRequestRecord();
        return;
      }
    } catch (error) {
      /* 回调异常时继续尝试默认入口。 */
    }
    try {
      if (window.CoffeeDiary && window.CoffeeDiary.entryForm
        && typeof window.CoffeeDiary.entryForm.open === 'function') {
        window.CoffeeDiary.entryForm.open();
      }
    } catch (error) {
      /* 打开表单失败不影响已关闭的名片状态。 */
    }
  }

  function handlePanelClick(event) {
    const origin = event.target && typeof event.target.closest === 'function' ? event.target : null;
    const trigger = origin ? origin.closest('[data-clink-close], [data-clink-action]') : null;
    if (!trigger || !panel.contains(trigger)) return;
    if (trigger.hasAttribute('data-clink-close')) {
      event.preventDefault();
      close();
      return;
    }
    const action = trigger.getAttribute('data-clink-action');
    if (action === 'copy-own' || action === 'copy-return') handleCopy(action, trigger);
    else if (action === 'share') handleShare(trigger);
    else if (action === 'save-image') handleSaveImage(trigger);
    else if (action === 'start-record') handleStartRecord();
  }

  function handleDialogClick(event) {
    if (event.target === dialog) close();
  }

  function handleDialogCancel(event) {
    event.preventDefault();
    close();
  }

  function handleDialogClose() {
    /* 原生 close 事件是排队派发的：如果弹窗在事件到达前又被 open()/openFromToken()
       打开（连续关闭再打开），这是上一条关闭事件，不能清掉新渲染出来的名片。 */
    if (isDialogOpen()) return;
    reset();
  }

  function openFromHashEvent(event, { isTraversal = false } = {}) {
    const hash = window.location.hash;
    if (typeof hash !== 'string' || !hash.startsWith(CLINK_HASH_PREFIX)) return false;
    const token = extractClinkToken(hash);

    /* 通过浏览器后退 / 前进（popstate）回到「之前已经展示过并标记过的历史条目」：
       用户已经离开过那张名片（如 A→B→关闭 B→后退 A），不自动重弹，
       并顺手把地址栏残留的 #cup= 清掉（在随后的 hashchange 之前完成）。
       新点链接产生的导航 history.state 为 null（未带 __clinkToken），照常打开。 */
    const isTaggedHistoryEntry = !!(isTraversal && event && event.state
      && typeof event.state === 'object'
      && Object.prototype.hasOwnProperty.call(event.state, '__clinkToken'));
    if (token && (dismissedTokens.has(token) || isTaggedHistoryEntry)) {
      cleanupCupHash();
      return false;
    }
    return openFromToken(token, { fromHash: true });
  }

  function handleHashChange() {
    if (state.destroyed) return;
    const hash = window.location.hash;
    if (typeof hash !== 'string' || !hash.startsWith(CLINK_HASH_PREFIX)) return;
    openFromHashEvent(null);
  }

  function handlePopState(event) {
    if (state.destroyed) return;
    const hash = window.location.hash;
    if (typeof hash !== 'string' || !hash.startsWith(CLINK_HASH_PREFIX)) return;
    openFromHashEvent(event, { isTraversal: true });
  }

  function autoOpenFromHash() {
    if (state.destroyed) return;
    try {
      if (isDialogOpen()) return;
      if (document.querySelector('dialog[open]')) return;
      const hash = window.location.hash;
      if (typeof hash !== 'string' || !hash.startsWith(CLINK_HASH_PREFIX)) return;
      openFromHashEvent(null);
    } catch (error) {
      /* 初始 hash 处理失败不阻塞页面。 */
    }
  }

  function bind() {
    if (state.bound || state.destroyed) return;
    state.bound = true;
    panel.addEventListener('click', handlePanelClick);
    dialog.addEventListener('click', handleDialogClick);
    dialog.addEventListener('close', handleDialogClose);
    dialog.addEventListener('cancel', handleDialogCancel);
    window.addEventListener('hashchange', handleHashChange);
    window.addEventListener('popstate', handlePopState);
  }

  function openFromLocationHash() {
    const hash = window.location.hash;
    if (typeof hash !== 'string' || !hash.startsWith(CLINK_HASH_PREFIX)) return false;
    const token = extractClinkToken(hash);
    if (dismissedTokens.has(token)) {
      cleanupCupHash();
      return false;
    }
    /* 即使是空 token（#cup=）也走 openFromToken，由它展示友好的读取失败提示。 */
    return openFromToken(token, { fromHash: true });
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    pendingFriendToken = '';
    panel.removeEventListener('click', handlePanelClick);
    dialog.removeEventListener('click', handleDialogClick);
    dialog.removeEventListener('close', handleDialogClose);
    dialog.removeEventListener('cancel', handleDialogCancel);
    window.removeEventListener('hashchange', handleHashChange);
    window.removeEventListener('popstate', handlePopState);
    state.bound = false;
    if (dialog.open) {
      try { closeModal(dialog); } catch (error) { /* ignore */ }
    }
    state.mode = 'closed';
    state.renderId += 1;
    releaseImagePreview();
    panel.innerHTML = '';
    cleanupCupHash();
    releaseScrollLock();
  }

  bind();

  /* 直接通过分享链接进入（#cup=...）时自动打开好友名片；lead 若自行路由也可调用
     openFromLocationHash() / openFromToken()，重复调用同一张名片是幂等的。 */
  if (typeof queueMicrotask === 'function') queueMicrotask(autoOpenFromHash);
  else Promise.resolve().then(autoOpenFromHash);

  return {
    open,
    openFromToken,
    openFromLocationHash,
    close,
    bind,
    destroy,
    resumePendingFriend,
    abandonPendingFriend,
    hasPendingFriend: () => !!pendingFriendToken
  };
}
