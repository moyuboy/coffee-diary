/* 杯子主视觉视图：单色/双色器物线稿杯 + 翻面「今日一句」。
   只负责 #heroVisual 的渲染与交互；偏好读写走注入的 getPreferences / updatePreferences 或 services/preferences.js。
   事件委托只在工厂创建时绑定一次，render()/refresh() 重绘 innerHTML 后点击/键盘仍有效。 */
import { esc, formatMoney, getTodayDateKey, pad3 } from '../domain/format.js';
import {
  CUP_BREW_LABELS, CUP_TEMPERATURE_LABELS, CUP_TIME_LABELS,
  deriveCupLook, pickDailyQuote, resolveCupRings, resolveVessel, VESSEL_KEYS
} from '../domain/appearance.js';
import {
  loadPreferences, savePreferences as persistSavePreferences, updatePreferences as persistUpdatePreferences
} from '../services/preferences.js';
import { buildPixelCupSvg } from './pixel-art.js';

/* 暖纸手账 · 彩杯色板：奶白瓷杯 + 焦糖/砖红/松绿点缀 + 渐变咖啡液面，保留器物结构。 */
const PORCELAIN_FILL = '#FFFBF3';
const INK_STROKE = '#4A3323';
const GLASS_FILL = '#E6F2F4';
const SLEEVE_FILL = '#B96A43';
const LIQUID_COLORS = Object.freeze({
  milk: '#C98B52',
  black: '#4A2E1B',
  amber: '#D47A2C',
  other: '#B96D3A'
});

function porcelainCupInner({ liquid, steam, ice, id, accent = '#B84A2B', brew = 'milk' }) {
  const liquidMarkup = liquid
    ? `<ellipse cx="160" cy="85" rx="62" ry="10.5" fill="${liquid}"/>
       ${!ice && brew === 'milk' ? `<g class="cup-latte-art" fill="#F7E8CF" opacity=".95">
         <path d="M160 78 C153 76 150 81 160 87 C170 81 167 76 160 78 Z"/>
         <path d="M160 80 C144 76 142 87 160 91 C178 87 176 76 160 80 Z" fill="none" stroke="#F7E8CF" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M146 83 Q160 95 174 83" fill="none" stroke="#F7E8CF" stroke-width="2" stroke-linecap="round"/>
       </g>` : `<ellipse cx="142" cy="82" rx="16" ry="3" fill="#FFF3DC" opacity=".35"/>`}`
    : '';
  const iceMarkup = ice
    ? `<g class="cup-ice">
        <g transform="rotate(-13 136 84)">
          <rect x="121" y="73" width="29" height="24" rx="5" fill="#D8F0F6" fill-opacity=".78" stroke="#5E95A8" stroke-opacity=".45" stroke-width="1.2"/>
        </g>
        <g transform="rotate(12 184 84)">
          <rect x="170" y="74" width="28" height="23" rx="5" fill="#E6F6FB" fill-opacity=".8" stroke="#5E95A8" stroke-opacity=".45" stroke-width="1.2"/>
        </g>
      </g>`
    : '';
  const dewMarkup = ice
    ? `<g class="cup-dew" fill="#B7DFEA" stroke="#6BA7B9" stroke-width=".8" opacity=".85">
        <circle cx="108" cy="112" r="2.2"/><circle cx="114" cy="132" r="1.7"/><circle cx="106" cy="148" r="2.4"/>
        <circle cx="212" cy="118" r="2"/><circle cx="208" cy="138" r="2.3"/>
      </g>`
    : '';
  const steamMarkup = steam
    ? `<g class="steam" fill="none" stroke="#B88B66" stroke-width="2.2" stroke-linecap="round" opacity=".65">
        <path d="M138 54 C131 43 145 35 138 22"/>
        <path d="M181 56 C174 45 188 37 181 24"/>
        <path d="M160 50 C155 41 166 34 161 26" opacity=".55"/>
      </g>`
    : '';

  return `<defs><clipPath id="${id}-rimclip"><ellipse cx="160" cy="83" rx="71" ry="15"/></clipPath></defs>
      ${steamMarkup}
      <ellipse cx="160" cy="191" rx="106" ry="10" fill="#6B442B" opacity=".1"/>
      <ellipse cx="160" cy="183" rx="104" ry="12" fill="#F4E6D2" stroke="${INK_STROKE}" stroke-width="1.8"/>
      <ellipse cx="160" cy="182" rx="92" ry="9.5" fill="#FBF2E3" stroke="#D8BFA2" stroke-width="1"/>
      <path d="M229 106 C266 100 270 153 220 154" fill="none" stroke="${INK_STROKE}" stroke-width="13" stroke-linecap="round"/>
      <path d="M230 107 C258 103 261 146 222 147" fill="none" stroke="${PORCELAIN_FILL}" stroke-width="8.5" stroke-linecap="round"/>
      <path d="M87 83 C89 134 105 175 160 176 C215 175 231 134 233 83 Z" fill="${PORCELAIN_FILL}" stroke="${INK_STROKE}" stroke-width="1.8" stroke-linejoin="round"/>
      <path d="M94 122 Q160 138 226 122 L223 133 Q160 149 97 133 Z" fill="${accent}" opacity=".9"/>
      <path d="M108 95 C109 126 119 157 142 166" fill="none" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" opacity=".9"/>
      <ellipse cx="160" cy="83" rx="73" ry="16" fill="${accent}" stroke="${INK_STROKE}" stroke-width="1.6"/>
      <ellipse cx="160" cy="83" rx="65" ry="12.5" fill="#F6E5CF"/>
      ${liquidMarkup}
      ${iceMarkup}
      ${ice ? `<ellipse cx="160" cy="91" rx="56" ry="5.5" fill="${liquid}" opacity=".5"/>` : ''}
      ${dewMarkup}`;
}


/* 四件器物共用的暖陶杯碟与柔和落影。 */
const SAUCER_MARKUP = `<ellipse cx="160" cy="191" rx="106" ry="10" fill="#6B442B" opacity=".1"/>
      <ellipse cx="160" cy="183" rx="104" ry="12" fill="#F4E6D2" stroke="${INK_STROKE}" stroke-width="1.8"/>
      <ellipse cx="160" cy="182" rx="92" ry="9.5" fill="#FBF2E3" stroke="#D8BFA2" stroke-width="1"/>`;

/* 蒸汽：与瓷杯同一组曲线，按器物口沿高低整体上移（dy 为负）。 */
function steamMarkup(dy = 0) {
  const shift = dy ? ` transform="translate(0 ${dy})"` : '';
  return `<g class="steam" fill="none" stroke="#B88B66" stroke-width="2.2" stroke-linecap="round" opacity=".65"${shift}>
        <path d="M138 54 C131 43 145 35 138 22"/>
        <path d="M181 56 C174 45 188 37 181 24"/>
      </g>`;
}

/* 冰块：与瓷杯同一套淡蓝线稿，按器物液面位置摆放。 */
function iceMarkup(id, cubes) {
  if (!cubes || !cubes.length) return '';
  const body = cubes.map((cube, index) => {
    const [x, y, w, h, angle, cx, cy] = cube;
    const fill = index % 2 === 0 ? '#DCE9F0' : '#E3EEF4';
    return `<g transform="rotate(${angle} ${cx} ${cy})">
          <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="#DDF1F7" fill-opacity=".88" stroke="#5E95A8" stroke-opacity=".65" stroke-width="1.4"/>
          <path d="M${x + 5} ${y + 6}h${w - 14}" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" opacity=".85"/>
        </g>`;
  }).join('\n        ');
  return `<g class="cup-ice" clip-path="url(#${id}-rimclip)">
        ${body}
      </g>`;
}

/* 直身玻璃杯：无杯把、杯壁双线、可见液面与冰块。 */
function glassInner({ liquid, steam, ice, id }) {
  const fillLevelY = 98;
  const liquidBody = liquid
    ? `<path d="M114 ${fillLevelY} L118.5 171 Q160 183 201.5 171 L206 ${fillLevelY} Z" fill="${liquid}" fill-opacity=".88"/>
       <ellipse cx="160" cy="${fillLevelY}" rx="45" ry="7" fill="${liquid}"/>`
    : '';
  const liquidMarkup = liquid
    ? `<ellipse cx="136" cy="${fillLevelY - 1}" rx="10" ry="2.4" fill="#FFF3DC" opacity=".35"/>`
    : '';
  return `<defs><clipPath id="${id}-rimclip"><ellipse cx="160" cy="92" rx="42" ry="13"/></clipPath></defs>
      ${steam ? steamMarkup(-3) : ''}
      ${SAUCER_MARKUP}
      <path d="M110 80 L117 174 Q160 187 203 174 L210 80 Z" fill="${GLASS_FILL}" stroke="${INK_STROKE}" stroke-width="1.8" stroke-linejoin="round"/>
      <g clip-path="url(#${id}-glassbody)">${liquidBody}${ice ? iceMarkup(id, [[126, 79, 30, 27, -10, 141, 92], [164, 80, 30, 27, 9, 179, 93]]) : ''}</g>
      <path d="M119 92 L124 166" fill="none" stroke="#FFFFFF" stroke-width="3.5" stroke-linecap="round" opacity=".9"/>
      <path d="M116 84 L122 170 Q160 181 198 170 L204 84" fill="none" stroke="${INK_STROKE}" stroke-opacity=".2" stroke-width="1"/>
      <ellipse cx="160" cy="80" rx="50" ry="10" fill="${GLASS_FILL}" stroke="${INK_STROKE}" stroke-width="1.8"/>
      <ellipse cx="160" cy="81" rx="44" ry="8" fill="none" stroke="${INK_STROKE}" stroke-opacity=".35" stroke-width="1"/>
      <defs><clipPath id="${id}-glassbody"><path d="M110 80 L117 174 Q160 187 203 174 L210 80 Z"/></clipPath></defs>
      ${ice ? `<g class="cup-dew" fill="#8AC6D6" opacity=".75"><circle cx="115" cy="112" r="2"/><circle cx="121" cy="138" r="1.6"/><circle cx="205" cy="120" r="2.2"/><circle cx="198" cy="148" r="1.6"/></g>` : ''}
      ${liquidMarkup}`;
}

/* 分享壶：带壶嘴与细长把手。 */
function serverInner({ liquid, steam, ice, id }) {
  const liquidBody = liquid
    ? `<path d="M110 100 L104 156 C108 174 132 180 160 180 C188 180 212 174 216 156 L210 100 Q160 108 110 100 Z" fill="${liquid}" fill-opacity=".85"/>`
    : '';
  const liquidMarkup = liquid
    ? `<ellipse cx="160" cy="100" rx="40" ry="7" fill="${liquid}"/><ellipse cx="144" cy="100" rx="11" ry="2.2" fill="#FFF3DC" opacity=".3"/>`
    : '';
  return `<defs><clipPath id="${id}-rimclip"><ellipse cx="160" cy="96" rx="40" ry="12"/></clipPath></defs>
      ${steam ? steamMarkup(-10) : ''}
      ${SAUCER_MARKUP}
      <path d="M205 88 C240 84 248 138 214 150" fill="none" stroke="${INK_STROKE}" stroke-width="6" stroke-linecap="round"/>
      <path d="M118 72 C112 108 100 136 104 156 C108 174 132 180 160 180 C188 180 212 174 216 156 C220 136 208 108 202 72 Z" fill="#FFF9F0" stroke="${INK_STROKE}" stroke-width="1.8" stroke-linejoin="round"/>
      ${liquidBody}
      <path d="M122 86 C118 112 114 142 122 160" fill="none" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" opacity=".8"/>
      <path d="M120 73 L100 67 L111 89 Z" fill="${PORCELAIN_FILL}" stroke="${INK_STROKE}" stroke-width="1.8" stroke-linejoin="round"/>
      <ellipse cx="160" cy="72" rx="42" ry="8" fill="${PORCELAIN_FILL}" stroke="${INK_STROKE}" stroke-width="1.8"/>
      ${ice ? iceMarkup(id, [[128, 82, 28, 26, -10, 142, 95], [164, 83, 28, 26, 9, 178, 96]]) : ''}
      ${liquidMarkup}`;
}

/* 随行杯：带杯盖与杯套线；盖着盖子不冒蒸汽。 */
function tumblerInner({ liquid, steam, ice, id }) {
  const liquidMarkup = liquid
    ? `<path d="M117 98 L120 132 Q160 141 200 132 L203 98 Z" fill="${liquid}" fill-opacity=".85"/>`
    : '';
  return `<defs><clipPath id="${id}-rimclip"><ellipse cx="160" cy="90" rx="43" ry="11"/></clipPath></defs>
      ${SAUCER_MARKUP}
      <path d="M113 74 L119 174 Q160 187 201 174 L207 74 Z" fill="#EAF5F7" stroke="${INK_STROKE}" stroke-width="1.8" stroke-linejoin="round"/>
      ${liquidMarkup}
      <path d="M115 108 Q160 116 205 108 L202 150 Q160 158 118 150 Z" fill="${SLEEVE_FILL}" stroke="${INK_STROKE}" stroke-width="1.6" stroke-linejoin="round"/>
      <circle cx="160" cy="130" r="10" fill="#F8ECD9"/>
      <path d="M155 131h10" stroke="${SLEEVE_FILL}" stroke-width="2.5" stroke-linecap="round"/>
      <path d="M124 150 L129 168" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" opacity=".75"/>
      <path d="M151 58 L153 50 L167 50 L169 58 Z" fill="#5A3A28" stroke="${INK_STROKE}" stroke-width="1.5" stroke-linejoin="round"/>
      <path d="M109 74 L111 60 Q160 54 209 60 L211 74 Q160 80 109 74 Z" fill="#6E4934" stroke="${INK_STROKE}" stroke-width="1.8" stroke-linejoin="round"/>
      ${ice ? iceMarkup(id, [[126, 78, 30, 26, -10, 141, 91], [164, 79, 30, 26, 9, 179, 92]]) : ''}`;
}

const VESSEL_INNERS = Object.freeze({
  mug: porcelainCupInner,
  glass: glassInner,
  server: serverInner,
  tumbler: tumblerInner
});

/* 杯渍环：真的「咖啡渍色」圆环（偏棕的暖色半透明环），最多 3 圈，落在杯碟外沿。 */
const RING_OFFSETS = Object.freeze([3.5, 6.5, 9.5]);
const RING_OPACITIES = Object.freeze(['.24', '.2', '.16']);

function normalizeRingCount(value) {
  const count = Math.floor(Number(value));
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(3, count);
}

function normalizeVessel(value) {
  return VESSEL_KEYS.includes(value) ? value : 'mug';
}

function ringMarkup(rings) {
  if (!rings) return '';
  let markup = `<g class="cup-rings" fill="none" stroke="#9A643B" stroke-width="1.6">`;
  for (let index = 0; index < rings; index += 1) {
    const rx = 100 + RING_OFFSETS[index];
    const ry = 11 + RING_OFFSETS[index];
    markup += `<ellipse class="cup-ring" cx="160" cy="183" rx="${rx}" ry="${ry}" fill="none" stroke-opacity="${RING_OPACITIES[index]}"/>`;
  }
  return `${markup}</g>`;
}

/* 经典杯（cupVisual 关闭或温度 unknown 时回退）：热奶咖瓷白杯，无贴纸与光晕。 */
export const HERO_CUP_SVG = `
    <svg class="cup-svg cup-svg-classic" data-cup-temp="classic" viewBox="0 0 320 210" role="img" aria-label="经典热拿铁杯插画">
      ${porcelainCupInner({ liquid: LIQUID_COLORS.milk, steam: true, ice: false, id: 'heroClassic' })}
    </svg>`;

/**
 * 生成干净的器物线稿杯 SVG：按温度决定蒸汽/冰块，按品类决定液面颜色。
 * @param {object} look 一杯一相结果（温度非法/缺省时回退经典杯）
 * @param {number|string} [uid] 实例 id，用于 clipPath 去重
 * @param {{rings?: number, vessel?: string}} [options] 可选：杯渍环圈数（0–3）与器物（mug/glass/server/tumbler）；
 *   不传第三参时输出与旧版逐字节一致。
 */
export function buildCupSvg(look, uid = 1, options) {
  const rings = normalizeRingCount(options && options.rings);
  const vessel = normalizeVessel(options && options.vessel);
  /* 「我的配色」主题：把杯釉色交给 CSS 变量 --glaze；默认主题仍用原来的固定色，输出逐字节不变。 */
  const customGlaze = Boolean(options && options.customGlaze);
  const glaze = customGlaze ? 'var(--glaze, #B84A2B)' : undefined;
  const inner = VESSEL_INNERS[vessel];
  if (!look || (look.temperature !== 'hot' && look.temperature !== 'ice' && look.temperature !== 'room')) {
    if (!rings && vessel === 'mug' && !customGlaze) return HERO_CUP_SVG;
    return `
    <svg class="cup-svg cup-svg-classic" data-cup-temp="classic" viewBox="0 0 320 210" role="img" aria-label="经典热拿铁杯插画">
      ${ringMarkup(rings)}${inner({ liquid: LIQUID_COLORS.milk, steam: true, ice: false, id: 'heroClassic', ...(glaze ? { accent: glaze } : {}) })}
    </svg>`;
  }
  const temp = look.temperature;
  const brew = CUP_BREW_LABELS[look.brew] ? look.brew : 'other';
  const time = CUP_TIME_LABELS[look.time] ? look.time : 'day';
  const liquid = LIQUID_COLORS[brew] || LIQUID_COLORS.other;
  const isIce = temp === 'ice';
  const isHot = temp === 'hot';
  const id = `cup${String(uid).replace(/[^\w-]/g, '')}`;
  const ariaLabel = `一杯${CUP_TEMPERATURE_LABELS[temp]}${CUP_BREW_LABELS[brew]}`;

  return `
    <svg class="cup-svg cup-svg-dynamic cup-svg-${temp} cup-brew-${brew}" data-cup-temp="${temp}" data-cup-brew="${brew}" data-cup-time="${time}" viewBox="0 0 320 210" role="img" aria-label="${esc(ariaLabel)}">
      ${ringMarkup(rings)}${inner({ liquid, steam: isHot, ice: isIce, id, accent: glaze || (temp === 'ice' ? '#2E7E91' : temp === 'room' ? '#B88A44' : '#B84A2B'), brew })}
    </svg>`;
}

/* 空账本卡：传入哪张杯图就显示哪张；warm 用 HERO_CUP_SVG，输出与旧版逐字节一致。 */
function buildEmptyMarkup(art) {
  return `
        <div class="cup-card cup-card-empty">
          <div class="cup-empty-art">${art}</div>
          <h2>第一杯，还在路上</h2>
          <p>记下一杯，或导入订单截图，这里就会画出你的咖啡。</p>
        </div>`;
}

const EMPTY_HTML = buildEmptyMarkup(HERO_CUP_SVG);

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/* 把北京日期键格式化成签文卡上的日期；无效键返回空串。 */
export function formatQuoteDate(dateKey) {
  const match = DATE_KEY_RE.exec(String(dateKey == null ? '' : dateKey).trim());
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(date.getTime()) || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  const weekday = WEEKDAYS[date.getUTCDay()];
  return `${year}年${month}月${day}日 ${weekday}`;
}

function resolveSeq(record, list, seqMap) {
  let seq;
  if (seqMap && typeof seqMap.get === 'function') seq = Number(seqMap.get(record.id));
  else if (seqMap && typeof seqMap === 'object') seq = Number(seqMap[record.id]);
  if (!Number.isFinite(seq) || seq <= 0) seq = list.length;
  return Math.max(1, Math.floor(seq));
}

/**
 * 创建杯子视图。
 * @param {object} options
 * @param {HTMLElement|string} options.container  #heroVisual 元素或其 id
 * @param {() => object} [options.getPreferences] 读取偏好（外部传入时优先使用）
 * @param {(prefs: object) => any} [options.savePreferences] 保存偏好
 * @param {(patch: object) => any} [options.updatePreferences] 局部更新偏好（优先于 savePreferences）
 * @param {Date|number|string|(() => Date)} [options.now] 可注入的时钟（测试用）
 * @param {(ms: number) => any} [options.vibrate] 可注入的轻震反馈
 * @param {(dateKey: string) => void} [options.onQuoteSeen] 今日一句首次翻开后的回调
 * @returns {{ render(sortedDesc?: object[], seqMap?: Map|object): void, refresh(): void, destroy(): void, getLook(): object|null }}
 */
export function createCupView(options = {}) {
  const root = typeof options.container === 'string'
    ? (typeof document !== 'undefined' ? document.getElementById(options.container) : null)
    : options.container;
  if (!root || typeof root.querySelector !== 'function') {
    throw new TypeError('createCupView 需要一个有效的 container 元素');
  }

  const getPrefsOption = typeof options.getPreferences === 'function' ? options.getPreferences : null;
  const savePrefsOption = typeof options.savePreferences === 'function' ? options.savePreferences : null;
  const updatePrefsOption = typeof options.updatePreferences === 'function' ? options.updatePreferences : null;
  const onQuoteSeen = typeof options.onQuoteSeen === 'function' ? options.onQuoteSeen : null;
  const nowOption = options.now;
  const vibrateOption = typeof options.vibrate === 'function' ? options.vibrate : null;

  let uidSeed = Number.isInteger(options.instanceId) ? options.instanceId : 0;
  if (!uidSeed) {
    cupViewCounter += 1;
    uidSeed = cupViewCounter;
  }

  const state = {
    records: [],
    seqMap: null,
    look: null,
    quote: null,
    todayKey: '',
    flipped: false,
    persistedDate: ''
  };

  function currentNow() {
    if (typeof nowOption === 'function') {
      try { return nowOption(); } catch (error) { return new Date(); }
    }
    return nowOption === undefined || nowOption === null ? new Date() : nowOption;
  }

  function readPrefs() {
    try {
      const value = getPrefsOption ? getPrefsOption() : loadPreferences();
      return value && typeof value === 'object' ? value : {};
    } catch (error) {
      return {};
    }
  }

  function haptic() {
    try {
      if (vibrateOption) { vibrateOption(8); return; }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(8);
    } catch (error) { /* 忽略震动失败 */ }
  }

  function writeQuoteDate(todayKey, prefs) {
    const patch = { lastQuoteDate: todayKey };
    try {
      if (updatePrefsOption) { updatePrefsOption(patch); return; }
      if (savePrefsOption) { savePrefsOption({ ...prefs, ...patch }); return; }
      if (typeof persistUpdatePreferences === 'function') { persistUpdatePreferences(patch); return; }
      if (typeof persistSavePreferences === 'function') { persistSavePreferences({ ...prefs, ...patch }); }
    } catch (error) { /* 偏好不可写不影响看签 */ }
  }

  function markQuoteSeen() {
    const todayKey = state.todayKey;
    if (!todayKey) return;
    const prefs = readPrefs();
    if (prefs.lastQuoteDate === todayKey || state.persistedDate === todayKey) return;
    state.persistedDate = todayKey;
    try { if (onQuoteSeen) onQuoteSeen(todayKey); } catch (error) { /* 忽略回调异常 */ }
    writeQuoteDate(todayKey, prefs);
  }

  function syncFlipDom() {
    const stage = root.querySelector('.cup-stage');
    const button = root.querySelector('.cup-flip-btn');
    if (!stage || !button) return;
    const flipped = Boolean(state.flipped);
    stage.classList.toggle('is-flipped', flipped);
    button.setAttribute('aria-expanded', flipped ? 'true' : 'false');
    button.setAttribute('aria-label', flipped ? '翻回杯子，收起今日一句' : '翻开今日一句');
    const front = button.querySelector('.cup-face-front');
    const back = button.querySelector('.cup-face-back');
    if (front) front.setAttribute('aria-hidden', flipped ? 'true' : 'false');
    if (back) back.setAttribute('aria-hidden', flipped ? 'false' : 'true');
    const live = root.querySelector('.cup-quote-live');
    if (live) {
      const text = flipped && state.quote ? `今日一句：${state.quote.text}` : '';
      if (live.textContent !== text) live.textContent = text;
    }
  }

  function setFlipped(next) {
    if (!root.querySelector('.cup-flip-btn')) { state.flipped = false; return; }
    const target = Boolean(next);
    const was = state.flipped;
    state.flipped = target;
    syncFlipDom();
    if (target && !was) {
      haptic();
      markQuoteSeen();
    }
  }

  function buildRecordMarkup(record, list, seqMap) {
    const nowValue = currentNow();
    const todayKey = getTodayDateKey(nowValue);
    const prefs = readPrefs();
    const derived = deriveCupLook(record, nowValue);
    const cupVisualOn = prefs.cupVisual !== false;
    const isDynamic = cupVisualOn && derived.temperature !== 'unknown';
    /* 杯渍环与器物都按 render() 传入的全量记录判定，不只看最新一条。 */
    const rings = resolveCupRings(list);
    const vessel = resolveVessel(record, list);
    const quote = pickDailyQuote(todayKey);
    const mode = isDynamic ? 'dynamic' : 'classic';
    /* 像素咖啡屋：换一颗像素杯精灵；其他主题仍走原 buildCupSvg（默认 warm 输出逐字节不变）。 */
    const isPixel = prefs.theme === 'pixel';
    const cupOptions = { rings, vessel, customGlaze: prefs.theme === 'custom' };
    const svg = isPixel
      ? buildPixelCupSvg(isDynamic ? derived : null, uidSeed, { rings, vessel, mode })
      : (isDynamic
        ? buildCupSvg(derived, uidSeed, cupOptions)
        : buildCupSvg(null, uidSeed, cupOptions));
    const seqText = pad3(resolveSeq(record, list, seqMap));
    const item = record.item && typeof record.item === 'object' ? record.item : {};
    const totals = record.totals && typeof record.totals === 'object' ? record.totals : {};
    const specs = [item.temperature, ...(Array.isArray(item.specs) ? item.specs : [])]
      .map(s => String(s == null ? '' : s).trim())
      .filter(Boolean);
    const brandShop = [record.brand, record.shop].map(s => String(s == null ? '' : s).trim()).filter(Boolean).join(' · ');
    const quoteId = `cupQuote-${uidSeed}`;
    const quoteDate = formatQuoteDate(todayKey);

    state.records = list;
    state.seqMap = seqMap;
    state.look = { ...derived, mode, vessel, rings };
    state.quote = quote;
    state.todayKey = todayKey;

    return `
      <div class="cup-card cup-card-live" data-cup-mode="${mode}">
        <div class="cup-card-top">
          <span class="cup-badge">今日手账 · 最新一杯</span>
          <span class="cup-no">NO. ${seqText}</span>
        </div>
        <div class="cup-stage" data-cup-mode="${mode}" data-cup-temp="${isDynamic ? derived.temperature : 'classic'}" data-cup-brew="${isDynamic ? derived.brew : 'classic'}" data-cup-time="${isDynamic ? derived.time : 'classic'}" data-cup-vessel="${vessel}" data-cup-rings="${rings}">
          <button class="cup-flip-btn" type="button" aria-label="翻开今日一句" aria-expanded="false" aria-controls="${quoteId}">
            <span class="cup-flip-inner">
              <span class="cup-face cup-face-front" aria-hidden="false">
                ${svg}
              </span>
              <span class="cup-face cup-face-back" aria-hidden="true">
                <span class="cup-quote" id="${quoteId}" data-quote-id="${esc(quote.id)}" data-quote-date="${esc(todayKey)}">
                  <span class="cup-quote-head">
                    <span class="cup-quote-kicker">今日一句</span>
                    <time class="cup-quote-date" datetime="${esc(todayKey)}">${esc(quoteDate)}</time>
                  </span>
                  <span class="cup-quote-text">${esc(quote.text)}</span>
                </span>
              </span>
            </span>
          </button>
          <span class="cup-quote-live sr-only" aria-live="polite" role="status"></span>
        </div>
        <div class="cup-card-foot">
          <div class="cup-main">
            <p class="cup-brand">${esc(brandShop || '未填品牌')}</p>
            <h2 class="cup-title"><span class="cup-name">${esc(item.name || '咖啡')}</span>${item.size ? `<span class="cup-size">${esc(item.size)}</span>` : ''}</h2>
            ${specs.length ? `<p class="cup-specs">${esc(specs.join(' · '))}</p>` : ''}
          </div>
          <div class="cup-price"><span>实付</span><strong>¥${formatMoney(totals.paid)}</strong></div>
        </div>
      </div>`;
  }

  function render(sortedDesc, seqMap) {
    const list = Array.isArray(sortedDesc) ? sortedDesc.filter(record => record && typeof record === 'object') : [];
    const latest = list[0];
    if (!latest) {
      const prefs = readPrefs();
      state.records = [];
      state.seqMap = null;
      state.look = null;
      state.quote = null;
      state.todayKey = '';
      state.flipped = false;
      /* 空账本也给像素主题一张「开始画面」：经典热奶咖像素杯；其他主题仍用原线稿杯。 */
      root.innerHTML = prefs.theme === 'pixel'
        ? buildEmptyMarkup(buildPixelCupSvg(null, uidSeed, { rings: 0, vessel: 'mug', mode: 'classic' }))
        : prefs.theme === 'custom'
          ? buildEmptyMarkup(buildCupSvg(null, uidSeed, { rings: 0, vessel: 'mug', customGlaze: true }))
          : EMPTY_HTML;
      return;
    }
    root.innerHTML = buildRecordMarkup(latest, list, seqMap || null);
    syncFlipDom();
  }

  function refresh() {
    render(state.records, state.seqMap);
  }

  function onClick(event) {
    const target = event && event.target;
    const button = target && typeof target.closest === 'function' ? target.closest('.cup-flip-btn') : null;
    if (!button || (typeof root.contains === 'function' && !root.contains(button))) return;
    setFlipped(!state.flipped);
  }

  function onKeydown(event) {
    if (!event || event.key !== 'Escape' || !state.flipped) return;
    setFlipped(false);
    const button = root.querySelector('.cup-flip-btn');
    if (button && typeof button.focus === 'function') {
      try { button.focus({ preventScroll: true }); } catch (error) { /* 忽略 */ }
    }
  }

  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeydown);

  return {
    render,
    refresh,
    destroy() {
      root.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKeydown);
    },
    getLook() {
      return state.look ? { ...state.look } : null;
    }
  };
}

let cupViewCounter = 0;

export default createCupView;
