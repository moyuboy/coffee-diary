/* 碰杯名片 · 视图层
 *
 * 对外只暴露 createClinkView 工厂（外加从领域层转出的 extractClinkToken 方便路由）。
 * 好友名片只存在于本视图内存与弹窗 DOM 中：不写账本、偏好、备份或同步。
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

const EMPTY_ART = `<svg class="clink-state-art" viewBox="0 0 140 120" aria-hidden="true" focusable="false">
  <circle cx="70" cy="58" r="46" fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="2 5" opacity=".45"/>
  <ellipse cx="70" cy="91" rx="36" ry="6" fill="currentColor" opacity=".08"/>
  <path d="M42 52h48v13a19 19 0 0 1-19 19h-10a19 19 0 0 1-19-19V52Z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M90 56h5a8.5 8.5 0 0 1 0 17h-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
  <path d="M56 43c0-3 3-4 3-7.5M66 43c0-3 3-4 3-7.5M76 43c0-3 3-4 3-7.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity=".6"/>
  <path d="M52 62c5 6 11 8 18 8s13-2 18-8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".5"/>
  <path d="M24 28l4-7M112 26l6-5M118 74h8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity=".45"/>
</svg>`;

const ERROR_ART = `<svg class="clink-state-art" viewBox="0 0 140 120" aria-hidden="true" focusable="false">
  <circle cx="70" cy="58" r="46" fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="2 5" opacity=".45"/>
  <g transform="rotate(-32 70 60)" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
    <path d="M51 43H40a17 17 0 0 0 0 34h12"/>
    <path d="M89 43h11a17 17 0 0 1 0 34H88"/>
    <path d="M60 60h9M73 60h8" opacity=".45"/>
    <path d="M68 38l3 7M68 82l3-7" opacity=".6"/>
  </g>
  <path d="M28 30l5 6M112 31l-5 4M119 77h-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity=".45"/>
</svg>`;

const STAMP_SVG = `<svg class="clink-stamp" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
  <defs><path id="clinkStampArc" d="M60 60 m -43 0 a 43 43 0 1 1 86 0 a 43 43 0 1 1 -86 0"></path></defs>
  <circle cx="60" cy="60" r="56" fill="none" stroke="currentColor" stroke-width="1.1" opacity=".75"></circle>
  <circle cx="60" cy="60" r="50" fill="none" stroke="currentColor" stroke-width=".7" stroke-dasharray="1 3.4" opacity=".8"></circle>
  <text class="clink-stamp-text"><textPath href="#clinkStampArc" startOffset="0">CHEERS · 碰个杯 · COFFEE CLINK ·</textPath></text>
  <g fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M46 52h28v10.5a12 12 0 0 1-12 12h-4a12 12 0 0 1-12-12V52Z" fill="currentColor" fill-opacity=".12"></path>
    <path d="M74 55.5h4.2a5 5 0 0 1 0 10H74"></path>
    <path d="M52 46.5c0-2 2-3 2-5.2M61 46.5c0-2 2-3 2-5.2"></path>
  </g>
  <path d="M42 82h36" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".7"></path>
  <text x="60" y="97" text-anchor="middle" class="clink-stamp-caption">碰 杯</text>
</svg>`;

/* ---------- 静态渲染片段（动态值全部 esc / 数值钳制） ---------- */

function safeNumber(value, min, max, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function percentWidth(value, max) {
  const safe = safeNumber(value, 0, max, 0);
  return Math.round((safe / max) * 1000) / 10;
}

function renderHeader(title, subtitle = '') {
  return `<div class="clink-head">
    <div class="clink-head-copy">
      <p class="clink-kicker"><span class="clink-kicker-dot" aria-hidden="true"></span>CLINK · 碰杯名片</p>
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
    const width = row.count > 0 ? Math.max(4, percent) : 0;
    return `<li class="clink-temp-row">
      <span class="clink-temp-label">${row.label}</span>
      <span class="clink-temp-track" aria-hidden="true"><i class="clink-temp-fill is-${row.key}" style="width:${width}%"></i></span>
      <span class="clink-temp-count">${safeNumber(row.count, 0, MAX_CLINK_CUPS)}<small>杯</small></span>
    </li>`;
  }).join('');
  const note = total > 0 ? '' : '<p class="clink-temp-note">这几杯忘了写冷热，温度条先空着。</p>';
  return `<ul class="clink-temp-bars" aria-label="冷热偏好：热 ${safeNumber(temperature.hot, 0, MAX_CLINK_CUPS)} 杯，冰 ${safeNumber(temperature.ice, 0, MAX_CLINK_CUPS)} 杯，常温 ${safeNumber(temperature.room, 0, MAX_CLINK_CUPS)} 杯">${bars}</ul>${note}`;
}

function renderCard(profile, mode) {
  const isOwn = mode === 'own';
  const title = isOwn ? '一位咖啡同好<br><em>邀你碰一杯</em>' : '一位咖啡同好<br><em>递来碰杯邀请</em>';
  const role = isOwn ? '我的名片' : '好友名片';
  const cups = safeNumber(profile.cups, 0, MAX_CLINK_CUPS);
  const days = safeNumber(profile.days, 0, MAX_CLINK_DAYS);
  const digitCount = Math.max(String(cups).length, String(days).length);
  const numbersClass = digitCount >= 7 ? ' is-wide' : digitCount >= 5 ? ' is-long' : '';
  return `<article class="clink-card" aria-label="${isOwn ? '我的碰杯名片预览' : '好友的碰杯名片'}">
    <div class="clink-card-top">
      <div class="clink-card-brand">
        <span class="clink-card-brandmark">一杯志</span>
        <span class="clink-card-edition">VOL. 01 · CLINK INVITATION</span>
      </div>
      <span class="clink-card-role">${role}</span>
    </div>
    <div class="clink-card-hero">
      <div class="clink-card-copy">
        <p class="clink-card-overline">A CUP OF COFFEE, A KIND OF HELLO</p>
        <h3 class="clink-card-title">${title}</h3>
        <p class="clink-card-line">不问名字，先看杯单里的默契。</p>
      </div>
      ${STAMP_SVG}
    </div>
    <dl class="clink-card-numbers${numbersClass}">
      <div>
        <dt>喝过的咖啡</dt>
        <dd><strong>${cups}</strong><small>杯</small></dd>
      </div>
      <div>
        <dt>有咖啡的日子</dt>
        <dd><strong>${days}</strong><small>天</small></dd>
      </div>
    </dl>
    <div class="clink-card-divider" aria-hidden="true"><span></span><i>◆</i><span></span></div>
    <section class="clink-card-block" aria-label="常喝品牌">
      <h4 class="clink-card-label"><span>常喝品牌</span><small>BRANDS I TRUST</small></h4>
      <ul class="clink-card-chips">${renderChips(profile.brands, 'clink-card-chip-brand', '还没留下品牌印记')}</ul>
    </section>
    <section class="clink-card-block" aria-label="口味印章">
      <h4 class="clink-card-label"><span>口味印章</span><small>TASTE NOTES</small></h4>
      <ul class="clink-card-chips">${renderChips(profile.tags, 'clink-card-chip-tag', '口味印章还没盖下')}</ul>
    </section>
    <section class="clink-card-block clink-card-temp" aria-label="冷热偏好">
      <h4 class="clink-card-label"><span>冷热偏好</span><small>TEMPERATURE</small></h4>
      ${renderTemperature(profile)}
    </section>
    <footer class="clink-card-foot">
      <span class="clink-card-fineprint">仅含杯数、品牌、口味与冷热 · 不印金额与门店</span>
      <span class="clink-card-bars" aria-hidden="true"></span>
    </footer>
  </article>`;
}

function verdictFor(label) {
  switch (label) {
    case '灵魂搭子': return '杯单几乎写成同一页，立刻约一杯吧。';
    case '很合拍': return '口味大方向一致，碰杯不容易冷场。';
    case '偶尔同频': return '有交集也有小偏好，慢慢喝总会撞上。';
    default: return '各喝各的，下一杯也许就会同频。';
  }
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
      <p class="clink-kicker">COMPATIBILITY · 合拍度</p>
      <h3 class="clink-match-title" id="clinkMatchTitle">先记几杯，再来算合拍度</h3>
      <p class="clink-match-empty-copy">本机还没有咖啡记录。等你记过几杯，再打开这张名片，就能看到你们的共同品牌、共同口味与合拍分数。</p>
    </section>`;
  }

  const score = safeNumber(compat.score, 0, 100);
  const label = String(compat.label || '各喝各的');
  const breakdown = compat.breakdown || { brands: 0, tags: 0, temperature: 0 };
  const myCups = safeNumber(compat.myCups, 0, MAX_CLINK_CUPS);
  const friendCups = safeNumber(compat.friendCups, 0, MAX_CLINK_CUPS);
  const ringDegrees = Math.round(score * 3.6);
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
      <b class="clink-match-bar-value">${formatPoints(value)}<small> / ${row.max}</small></b>
    </li>`;
  }).join('');

  return `<section class="clink-match" aria-labelledby="clinkMatchTitle">
    <div class="clink-match-head">
      <p class="clink-kicker">COMPATIBILITY · 合拍度</p>
      <h3 class="clink-match-title" id="clinkMatchTitle">你们的咖啡合拍度</h3>
    </div>
    <div class="clink-match-top">
      <div class="clink-score-ring" style="--clink-score-deg:${ringDegrees}deg" role="img" aria-label="合拍度 ${score} 分，满分 100 分">
        <div class="clink-score-ring-inner"><strong>${score}</strong><span>/ 100</span></div>
      </div>
      <div class="clink-match-verdict">
        <span class="clink-match-badge">${esc(label)}</span>
        <p class="clink-match-quote">${esc(verdictFor(label))}</p>
        <p class="clink-match-cups">你 ${myCups} 杯 <i aria-hidden="true">×</i> TA ${friendCups} 杯</p>
      </div>
    </div>
    <ul class="clink-match-bars" aria-label="合拍度分项">${bars}</ul>
    <div class="clink-shared">
      ${renderSharedBlock('共同品牌', compat.sharedBrands, 'brand', '还没有撞上同一个品牌')}
      ${renderSharedBlock('共同口味', compat.sharedTags, 'tag', '口味各有所爱，也各有各的好')}
    </div>
    <p class="clink-algo">合拍度 = 品牌默契（${CLINK_WEIGHTS.brands}）+ 口味同频（${CLINK_WEIGHTS.tags}）+ 冷热相近（${CLINK_WEIGHTS.temperature}）。共有越多、比例越接近，分数越高；只在你的浏览器本地计算，仅供娱乐。</p>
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

function renderEmptyHtml() {
  return `${renderHeader('先记一杯，再来碰杯', '碰杯名片是从你的咖啡记录里长出来的。记下第一杯，就有一张可以递给朋友的邀请函。')}
    <div class="clink-state clink-empty">
      ${EMPTY_ART}
      <p class="clink-state-copy">不用暴露金额和门店，只分享杯数、常喝品牌、口味印章与冷热偏好。</p>
      <div class="clink-actions clink-actions-single">
        <button type="button" class="btn-solid clink-btn clink-primary" data-clink-close>知道了</button>
      </div>
    </div>`;
}

function renderErrorHtml(detail) {
  return `${renderHeader('这张名片没读出来')}
    <div class="clink-state clink-error-state" role="alert">
      ${ERROR_ART}
      <p class="clink-state-copy">可能是链接被截断了，或者复制时混进了别的字符。请让朋友重新发一次完整的名片链接。</p>
      <p class="clink-error-detail">${esc(detail || '名片内容无法识别')}</p>
      <div class="clink-actions clink-actions-single">
        <button type="button" class="btn-solid clink-btn clink-primary" data-clink-close>知道了</button>
      </div>
    </div>`;
}

function renderOwnHtml(profile, link) {
  return `${renderHeader('我的碰杯名片', '把喝过的日子，折成一张邀请函。')}
    ${renderCard(profile, 'own')}
    <div class="clink-actions">
      <button type="button" class="btn-solid clink-btn clink-primary" data-clink-action="copy-own" data-clink-copy>
        ${COPY_ICON}<span data-clink-copy-label>复制名片链接</span>
      </button>
      <button type="button" class="btn-outline clink-btn clink-secondary" data-clink-close>关闭</button>
    </div>
    <p class="clink-privacy"><strong>只分享这张名片：</strong>杯数、常喝品牌、口味印章和冷热偏好。不含金额、门店、平台、订单号、备注或记录 ID；链接只复制，不会改动你的账本。名片链接可被转发，拿到链接的人都能看到这些摘要。</p>
    ${renderFallback()}
    ${renderLive()}`;
}

function renderFriendHtml(profile, compat) {
  const canReturn = !!(compat && compat.available);
  return `${renderHeader('好友的碰杯名片', '有人递来咖啡名片，看看你们合不合拍。')}
    ${renderCard(profile, 'friend')}
    ${renderMatch(compat)}
    <p class="clink-disclaimer">合拍度仅供娱乐；好友名片可被转发或伪造，请仅当作口味参考。</p>
    <div class="clink-actions">
      ${canReturn ? `<button type="button" class="btn-solid clink-btn clink-primary" data-clink-action="copy-return" data-clink-copy>
        ${COPY_ICON}<span data-clink-copy-label>复制我的名片回敬</span>
      </button>` : ''}
      <button type="button" class="btn-outline clink-btn clink-secondary" data-clink-close>关闭</button>
    </div>
    <p class="clink-privacy"><strong>好友名片只读：</strong>它只停在这个弹窗里，不会被写进你的账本、偏好、备份或同步。关闭后会顺手把地址栏里的好友链接清掉。</p>
    ${canReturn ? renderFallback() : ''}
    ${renderLive()}`;
}

/* ---------- 工厂 ---------- */

export function createClinkView({
  dialog,
  panel,
  getRecords,
  showToast = defaultShowToast,
  copyToClipboard = defaultCopyToClipboard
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

  function readRecords() {
    try {
      const value = typeof getRecords === 'function' ? getRecords() : [];
      return Array.isArray(value) ? value : [];
    } catch (error) {
      return [];
    }
  }

  function notify(message) {
    try {
      if (typeof showToast === 'function') showToast(message);
    } catch (error) {
      /* toast 只是锦上添花，失败不影响复制与关闭。 */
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

  /* 关闭后清理地址栏里的好友名片 hash；其它 hash（#journal 等）不动。 */
  function cleanupCupHash() {
    try {
      if (typeof window.location.hash === 'string' && window.location.hash.startsWith(CLINK_HASH_PREFIX)
        && window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    } catch (error) {
      /* 历史记录 API 不可用或被限制时不强求。 */
    }
  }

  function setHtml(html) {
    state.renderId += 1;
    panel.innerHTML = html;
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

  function reset() {
    state.mode = 'closed';
    state.token = '';
    state.link = '';
    state.profile = null;
    state.compat = null;
    state.renderId += 1;
    panel.innerHTML = '';
    cleanupCupHash();
    releaseScrollLock();
  }

  function open() {
    if (state.destroyed) return false;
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
    setHtml(renderOwnHtml(profile, link));
    openDialog();
    return true;
  }

  function normalizeTokenInput(value) {
    let raw = typeof value === 'string' ? value.trim() : '';
    if (raw.startsWith('#')) raw = raw.slice(1);
    if (raw.startsWith('cup=')) raw = raw.slice(4);
    const amp = raw.indexOf('&');
    if (amp !== -1) raw = raw.slice(0, amp);
    return raw;
  }

  function openFromToken(tokenValue) {
    if (state.destroyed) return false;
    const token = normalizeTokenInput(tokenValue);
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
    let successToast = '';
    let fallbackHint = '';

    if (action === 'copy-own') {
      link = state.link;
      idleLabel = '复制名片链接';
      doneText = '已复制，发给朋友吧 ✓';
      successToast = '名片链接已复制，发给朋友碰个杯吧';
      fallbackHint = '复制没成功，长按或全选下面的链接手动复制：';
    } else if (action === 'copy-return') {
      const profile = buildClinkProfile(readRecords());
      if (profile.cups <= 0) {
        notify('先记一杯，才有自己的名片可以回敬');
        return;
      }
      try {
        link = buildClinkUrl(currentBase(), encodeClinkToken(profile));
      } catch (error) {
        notify('名片暂时没能生成，请稍后再试');
        return;
      }
      idleLabel = '复制我的名片回敬';
      doneText = '已复制，回敬给朋友吧 ✓';
      successToast = '你的名片链接已复制，回敬给朋友吧';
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
      const labelEl = button.querySelector('[data-clink-copy-label]');
      if (labelEl) labelEl.textContent = doneText;
      button.classList.add('is-copied');
      button.dataset.copied = 'true';
      hideFallback();
      announce(`${doneText}。${successToast}`);
      notify(successToast);
    } else {
      /* 之前成功过、这次却没有复制成功：按钮回到未复制状态，避免状态说谎。 */
      button.classList.remove('is-copied');
      delete button.dataset.copied;
      const labelEl = button.querySelector('[data-clink-copy-label]');
      if (labelEl) labelEl.textContent = idleLabel;
      showFallback(link, fallbackHint);
      announce('复制没有成功，已显示可以手动复制的链接');
      notify('复制没有成功，请长按下方链接手动复制');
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
  }

  function handleDialogClick(event) {
    if (event.target === dialog) close();
  }

  function handleDialogClose() {
    /* 原生 close 事件是排队派发的：如果弹窗在事件到达前又被 open()/openFromToken()
       打开（连续关闭再打开），这是上一条关闭事件，不能清掉新渲染出来的名片。 */
    if (isDialogOpen()) return;
    reset();
  }

  function handleHashChange() {
    if (state.destroyed) return;
    const hash = window.location.hash;
    if (typeof hash !== 'string' || !hash.startsWith(CLINK_HASH_PREFIX)) return;
    openFromToken(extractClinkToken(hash));
  }

  function autoOpenFromHash() {
    if (state.destroyed) return;
    try {
      if (isDialogOpen()) return;
      if (document.querySelector('dialog[open]')) return;
      const hash = window.location.hash;
      if (typeof hash !== 'string' || !hash.startsWith(CLINK_HASH_PREFIX)) return;
      openFromToken(extractClinkToken(hash));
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
    window.addEventListener('hashchange', handleHashChange);
  }

  function openFromLocationHash() {
    const hash = window.location.hash;
    if (typeof hash !== 'string' || !hash.startsWith(CLINK_HASH_PREFIX)) return false;
    /* 即使是空 token（#cup=）也走 openFromToken，由它展示友好的读取失败提示。 */
    return openFromToken(extractClinkToken(hash));
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    panel.removeEventListener('click', handlePanelClick);
    dialog.removeEventListener('click', handleDialogClick);
    dialog.removeEventListener('close', handleDialogClose);
    window.removeEventListener('hashchange', handleHashChange);
    state.bound = false;
    if (dialog.open) {
      try { closeModal(dialog); } catch (error) { /* ignore */ }
    }
    state.mode = 'closed';
    state.renderId += 1;
    panel.innerHTML = '';
    cleanupCupHash();
    releaseScrollLock();
    state.bound = false;
  }

  bind();

  /* 直接通过分享链接进入（#cup=...）时自动打开好友名片；lead 若自行路由也可调用
     openFromLocationHash() / openFromToken()，重复调用同一张名片是幂等的。 */
  if (typeof queueMicrotask === 'function') queueMicrotask(autoOpenFromHash);
  else Promise.resolve().then(autoOpenFromHash);

  return { open, openFromToken, openFromLocationHash, close, bind, destroy };
}
