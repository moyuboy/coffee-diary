/* 杯子主视觉视图：单色/双色器物线稿杯 + 翻面「今日一句」。
   只负责 #heroVisual 的渲染与交互；偏好读写走注入的 getPreferences / updatePreferences 或 services/preferences.js。
   事件委托只在工厂创建时绑定一次，render()/refresh() 重绘 innerHTML 后点击/键盘仍有效。 */
import { esc, formatMoney, getTodayDateKey, pad3 } from '../domain/format.js';
import {
  CUP_BREW_LABELS, CUP_TEMPERATURE_LABELS, CUP_TIME_LABELS,
  deriveCupLook, pickDailyQuote
} from '../domain/appearance.js';
import {
  loadPreferences, savePreferences as persistSavePreferences, updatePreferences as persistUpdatePreferences
} from '../services/preferences.js';

/* 器物线稿色板：奶油瓷白杯身 + 主墨描边，液面颜色区分奶咖 / 黑咖 / 琥珀。 */
const PORCELAIN_FILL = '#F3EFE8';
const INK_STROKE = '#221B16';
const LIQUID_COLORS = Object.freeze({
  milk: '#C49A6C',
  black: '#4A2E1B',
  amber: '#C97B3D',
  other: '#B8895A'
});

function porcelainCupInner({ liquid, steam, ice, id }) {
  const liquidMarkup = liquid
    ? `<ellipse cx="160" cy="85" rx="64" ry="11" fill="${liquid}"/>`
    : '';
  const iceMarkup = ice
    ? `<g class="cup-ice" clip-path="url(#${id}-rimclip)">
        <g transform="rotate(-12 136 78)">
          <rect x="120" y="63" width="31" height="29" rx="5" fill="#DCE9F0" fill-opacity=".82" stroke="#6B8796" stroke-opacity=".5" stroke-width="1.2"/>
        </g>
        <g transform="rotate(11 183 80)">
          <rect x="167" y="65" width="30" height="28" rx="5" fill="#E3EEF4" fill-opacity=".82" stroke="#6B8796" stroke-opacity=".5" stroke-width="1.2"/>
        </g>
      </g>`
    : '';
  const steamMarkup = steam
    ? `<g class="steam" fill="none" stroke="${INK_STROKE}" stroke-width="1.5" stroke-linecap="round" opacity=".3">
        <path d="M138 54 C131 43 145 35 138 22"/>
        <path d="M181 56 C174 45 188 37 181 24"/>
      </g>`
    : '';

  return `<defs><clipPath id="${id}-rimclip"><ellipse cx="160" cy="83" rx="71" ry="15"/></clipPath></defs>
      ${steamMarkup}
      <ellipse cx="160" cy="187" rx="104" ry="9" fill="${INK_STROKE}" opacity=".06"/>
      <ellipse cx="160" cy="183" rx="100" ry="11" fill="#FFFFFF" stroke="${INK_STROKE}" stroke-width="1.7"/>
      <ellipse cx="160" cy="182" rx="72" ry="6.5" fill="#F3EFE8" stroke="${INK_STROKE}" stroke-opacity=".22" stroke-width="1"/>
      <path d="M229 106 C266 100 270 153 220 154" fill="none" stroke="${INK_STROKE}" stroke-width="12" stroke-linecap="round"/>
      <path d="M230 107 C258 103 261 146 222 147" fill="none" stroke="${PORCELAIN_FILL}" stroke-width="8" stroke-linecap="round"/>
      <path d="M87 83 C89 134 105 175 160 176 C215 175 231 134 233 83 Z" fill="${PORCELAIN_FILL}" stroke="${INK_STROKE}" stroke-width="1.8" stroke-linejoin="round"/>
      <ellipse cx="160" cy="83" rx="73" ry="16" fill="${PORCELAIN_FILL}" stroke="${INK_STROKE}" stroke-width="1.8"/>
      ${liquidMarkup}
      ${iceMarkup}`;
}

/* 经典杯（cupVisual 关闭或温度 unknown 时回退）：热奶咖瓷白杯，无贴纸与光晕。 */
export const HERO_CUP_SVG = `
    <svg class="cup-svg cup-svg-classic" data-cup-temp="classic" viewBox="0 0 320 210" role="img" aria-label="经典热拿铁杯插画">
      ${porcelainCupInner({ liquid: LIQUID_COLORS.milk, steam: true, ice: false, id: 'heroClassic' })}
    </svg>`;

/** 生成干净的器物线稿杯 SVG：按温度决定蒸汽/冰块，按品类决定液面颜色。 */
export function buildCupSvg(look, uid = 1) {
  if (!look || (look.temperature !== 'hot' && look.temperature !== 'ice' && look.temperature !== 'room')) {
    return HERO_CUP_SVG;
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
      ${porcelainCupInner({ liquid, steam: isHot, ice: isIce, id })}
    </svg>`;
}

const EMPTY_HTML = `
        <div class="cup-card cup-card-empty">
          <h2>还没有咖啡记录</h2>
          <p>记下第一杯后，这里会画出你的杯子。</p>
        </div>`;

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
    const svg = isDynamic ? buildCupSvg(derived, uidSeed) : HERO_CUP_SVG;
    const quote = pickDailyQuote(todayKey);
    const mode = isDynamic ? 'dynamic' : 'classic';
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
    state.look = { ...derived, mode };
    state.quote = quote;
    state.todayKey = todayKey;

    return `
      <div class="cup-card cup-card-live" data-cup-mode="${mode}">
        <div class="cup-card-top">
          <span class="cup-badge">最新一杯</span>
          <span class="cup-no">NO. ${seqText}</span>
        </div>
        <div class="cup-stage" data-cup-mode="${mode}" data-cup-temp="${isDynamic ? derived.temperature : 'classic'}" data-cup-brew="${isDynamic ? derived.brew : 'classic'}" data-cup-time="${isDynamic ? derived.time : 'classic'}">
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
      state.records = [];
      state.seqMap = null;
      state.look = null;
      state.quote = null;
      state.todayKey = '';
      state.flipped = false;
      root.innerHTML = EMPTY_HTML;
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
