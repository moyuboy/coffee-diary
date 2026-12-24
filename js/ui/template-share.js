/* ==========================================================================
   一杯志 · 同款空白手账分享（UI 组件）
   createTemplateShare({ trigger, onApplied, onRequestRecord, getRecordCount, showToast })
     → { open(), close(), checkIncoming(), destroy(), getState() }

   两个视图共用一个原生 <dialog id="starterTemplateDialog">：
   · 赠送（open）：预览当前主题 + 可选寄语 → 复制 `location.origin + pathname + search + #starter=code`
   · 接收（checkIncoming）：只认 `#starter=`，展示朋友送来的主题 / 寄语；
       套用只写偏好（theme / customPalette / customPaletteName），绝不触碰账本 key。
   所有动态文本只经 textContent 写入；写入行内样式的色值仅接受合法十六进制。
   ========================================================================== */
import {
  TEMPLATE_MAX_MESSAGE,
  buildTemplateHash,
  countTemplateMessage,
  isStarterHash,
  parseTemplateHash
} from '../domain/handbook-template.js';
import { loadPreferences, updatePreferences } from '../services/preferences.js';
import { getThemeMeta, normalizeCustomPalette, resolveThemeAppearance } from '../domain/themes.js';
import { X_ICON, closeModal, copyToClipboard, openModal, showToast as defaultShowToast } from './dom.js';

const DIALOG_ID = 'starterTemplateDialog';
const COPY_RESET_MS = 2600;
const REQUEST_RECORD_DELAY_MS = 80;

/* 仅作为 resolveThemeAppearance 不可用时的兜底，全部是暖纸原版色值。 */
const FALLBACK_COLORS = Object.freeze({
  paper: '#FBF6ED',
  paperLight: '#FFFDF8',
  ink: '#2F2117',
  inkSoft: '#5B493C',
  inkFaint: '#7B6959',
  accent: '#C05A24',
  accentInk: '#9E4719',
  accentSoft: '#F7E6D5',
  stamp: '#B63A21'
});
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const PALETTE_SLOTS = ['paper', 'accent', 'cup', 'stamp'];

/* 静态装饰图形（不含任何用户输入）。 */
const CUP_ART = [
  '<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true" focusable="false">',
  '<path d="M12 29h31v12a13 13 0 0 1-13 13h-5a13 13 0 0 1-13-13V29Z" fill="currentColor" fill-opacity=".13" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/>',
  '<path d="M43 32h4.6a6.8 6.8 0 0 1 0 13.6H43" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  '<path d="M11 59h35" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  '<path d="M22 23c-2.4-2.6 2.4-4.6 0-7.6M32 23c-2.4-2.6 2.4-4.6 0-7.6M42 23c-2.4-2.6 2.4-4.6 0-7.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity=".62"/>',
  '</svg>'
].join('');

const PRIVACY_ICON = [
  '<svg class="starter-privacy-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">',
  '<rect x="5" y="10.5" width="14" height="10" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.7"/>',
  '<path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  '<circle cx="12" cy="15.5" r="1.2" fill="currentColor"/>',
  '</svg>'
].join('');

const SHELL_HTML = [
  '<div class="starter-panel">',
  '  <header class="starter-head">',
  '    <div class="starter-head-copy">',
  '      <h2 class="starter-title" id="starterDialogTitle"></h2>',
  '      <p class="starter-sub" id="starterDialogSub"></p>',
  '    </div>',
  '    <button type="button" class="dialog-close starter-close-x" id="starterCloseBtn" aria-label="关闭">',
  X_ICON,
  '    </button>',
  '  </header>',
  '  <div class="starter-body">',
  '    <div class="starter-preview-slot" id="starterPreviewSlot"></div>',
  '    <section class="starter-view starter-compose" id="starterComposeView" aria-label="赠送同款手账">',
  '      <div class="starter-field">',
  '        <label class="starter-label" for="starterMessageInput">写一句开账寄语（可选）</label>',
  `        <textarea class="starter-textarea" id="starterMessageInput" maxlength="${TEMPLATE_MAX_MESSAGE}" rows="2" placeholder="例如：慢慢喝，慢慢记。" autocomplete="off" aria-describedby="starterMessageCount"></textarea>`,
  '        <div class="starter-field-foot">',
  `          <span class="starter-count" id="starterMessageCount" aria-live="polite">0/${TEMPLATE_MAX_MESSAGE}</span>`,
  '        </div>',
  '      </div>',
  `      <p class="starter-privacy">${PRIVACY_ICON}<span>只带上主题和这句寄语，不会带上你的任何记录、金额或门店。</span></p>`,
  '      <p class="starter-status" id="starterCopyStatus" role="status" aria-live="polite" hidden></p>',
  '      <div class="starter-fallback" id="starterFallback" hidden>',
  '        <label class="starter-fallback-label" for="starterLinkFallback">长按或全选下面的链接，手动复制：</label>',
  '        <textarea class="starter-link-fallback" id="starterLinkFallback" rows="3" readonly spellcheck="false"></textarea>',
  '      </div>',
  '    </section>',
  '    <section class="starter-view starter-receive" id="starterReceiveView" aria-label="收下同款手账" hidden>',
  '      <p class="starter-retain-note" id="starterRetainNote"></p>',
  '    </section>',
  '  </div>',
  '  <footer class="starter-actions starter-compose-actions" id="starterComposeActions">',
  '    <button type="button" class="starter-btn starter-btn-primary" id="starterCopyLinkBtn">复制模板链接</button>',
  '    <button type="button" class="starter-btn starter-btn-secondary starter-close-btn" id="starterCloseComposeBtn">关闭</button>',
  '  </footer>',
  '  <footer class="starter-actions starter-receive-actions" id="starterReceiveActions" hidden>',
  '    <button type="button" class="starter-btn starter-btn-primary" id="starterApplyBtn">套用同款主题，开始记录</button>',
  '    <button type="button" class="starter-btn starter-btn-secondary starter-dismiss-btn" id="starterDismissBtn">先看看，暂不套用</button>',
  '  </footer>',
  '</div>'
].join('\n');

function hasOpenDialog() {
  return !!document.querySelector('dialog[open]');
}

function releaseModalClass() {
  if (!hasOpenDialog()) document.documentElement.classList.remove('modal-open');
}

function safeColor(value, fallback) {
  return typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim() : fallback;
}

/* 取主题最终外观：颜色只接受十六进制，名称只当纯文本。 */
function resolvePreviewAppearance(theme, customPalette, customPaletteName, fallbackCustomName = '朋友的配色') {
  const themeId = typeof theme === 'string' && theme ? theme : 'warm';
  let appearance = null;
  try {
    appearance = resolveThemeAppearance({
      theme: themeId,
      customPalette,
      customPaletteName: typeof customPaletteName === 'string' ? customPaletteName : ''
    });
  } catch (error) {
    appearance = null;
  }
  const palette = appearance && appearance.palette && typeof appearance.palette === 'object' ? appearance.palette : {};
  const colors = {};
  for (const key of Object.keys(FALLBACK_COLORS)) colors[key] = safeColor(palette[key], FALLBACK_COLORS[key]);

  let name = '';
  if (themeId === 'custom') {
    const explicit = typeof customPaletteName === 'string' ? customPaletteName.trim() : '';
    name = explicit || fallbackCustomName;
  } else {
    if (appearance && typeof appearance.name === 'string' && appearance.name.trim()) {
      name = appearance.name.trim();
    } else {
      try {
        const meta = getThemeMeta(themeId);
        if (meta && typeof meta.name === 'string' && meta.name.trim()) name = meta.name.trim();
      } catch (error) {
        name = '';
      }
    }
    if (!name) name = '同款手账主题';
  }
  return { name, colors };
}

function setText(node, text) {
  if (node) node.textContent = text == null ? '' : String(text);
}

/* 空白手账封面预览：纯 DOM 构建，动态内容全部走 textContent。 */
function buildPreview(mode, { name, colors, message }) {
  const preview = document.createElement('div');
  preview.id = 'starterPreview';
  preview.className = 'starter-preview';
  preview.dataset.mode = mode;
  preview.setAttribute('role', 'group');
  preview.setAttribute('aria-label', '同款手账封面预览');

  const styleVars = {
    '--starter-paper': colors.paper,
    '--starter-paper-light': colors.paperLight,
    '--starter-ink': colors.ink,
    '--starter-ink-soft': colors.inkSoft,
    '--starter-ink-faint': colors.inkFaint,
    '--starter-accent': colors.accent,
    '--starter-accent-ink': colors.accentInk,
    '--starter-accent-soft': colors.accentSoft,
    '--starter-stamp': colors.stamp
  };
  for (const [key, value] of Object.entries(styleVars)) preview.style.setProperty(key, value);

  const book = document.createElement('div');
  book.className = 'starter-book';

  const top = document.createElement('div');
  top.className = 'starter-book-top';
  const kicker = document.createElement('span');
  kicker.className = 'starter-book-kicker';
  kicker.textContent = mode === 'receive' ? '朋友的推荐' : '同款主题';
  const seal = document.createElement('span');
  seal.className = 'starter-seal';
  seal.setAttribute('aria-hidden', 'true');
  seal.textContent = mode === 'receive' ? '礼' : '赠';
  top.append(kicker, seal);

  const main = document.createElement('div');
  main.className = 'starter-book-main';
  const copy = document.createElement('div');
  copy.className = 'starter-book-copy';
  const nameEl = document.createElement('p');
  nameEl.className = 'starter-book-name';
  nameEl.textContent = name;
  const line = document.createElement('p');
  line.className = 'starter-book-line';
  line.textContent = mode === 'receive'
    ? '一本同款咖啡手账 · 从你的第一杯写起'
    : '一本空白的咖啡手账 · 等你写下第一杯';
  copy.append(nameEl, line);
  const cup = document.createElement('span');
  cup.className = 'starter-book-cup';
  cup.setAttribute('aria-hidden', 'true');
  cup.innerHTML = CUP_ART; /* 静态常量图形，无动态数据 */
  main.append(copy, cup);

  const dots = document.createElement('div');
  dots.className = 'starter-dots';
  dots.setAttribute('role', 'img');
  dots.setAttribute('aria-label', '主题配色色点');
  const dotDefs = [
    ['paper', '纸色'],
    ['cover', '封面'],
    ['accent', '主色'],
    ['stamp', '印章'],
    ['ink', '墨色']
  ];
  for (const [key, label] of dotDefs) {
    const dot = document.createElement('span');
    dot.className = `starter-dot starter-dot-${key}`;
    dot.setAttribute('aria-hidden', 'true');
    dot.title = label;
    dots.appendChild(dot);
  }
  book.append(top, main, dots);
  preview.appendChild(book);

  if (mode === 'receive' && message) {
    const quote = document.createElement('blockquote');
    quote.className = 'starter-quote';
    quote.id = 'starterQuote';
    const label = document.createElement('span');
    label.className = 'starter-quote-label';
    label.textContent = 'TA 的寄语';
    const text = document.createElement('p');
    text.className = 'starter-quote-text';
    text.id = 'starterQuoteText';
    text.textContent = message; /* 永远纯文本：HTML 标签只作为字符显示 */
    quote.append(label, text);
    preview.appendChild(quote);
  }
  return preview;
}

/**
 * 创建同款手账分享组件。
 * @param {object} [options]
 * @param {HTMLElement|null} [options.trigger] 默认 #starterTemplateBtn
 * @param {(info: object) => void} [options.onApplied] 对方套用成功后调用（主题已写入偏好、hash 已清理、弹窗已关闭）
 * @param {() => void} [options.onRequestRecord] 套用后约 80ms 调用（用于打开「记一杯」表单）
 * @param {() => number} [options.getRecordCount] 接收弹窗里用于提示已有记录数
 * @param {(message: string) => void} [options.showToast] 主题保存异常时的轻提示
 */
export function createTemplateShare(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const noopState = Object.freeze({ open: false, mode: null, hasIncoming: false, pendingHash: false, copied: false, destroyed: true });
  if (typeof document === 'undefined') {
    return { open() {}, close() {}, checkIncoming() { return false; }, destroy() {}, getState() { return { ...noopState }; } };
  }

  const notify = typeof opts.showToast === 'function' ? opts.showToast : defaultShowToast;
  const triggerEl = opts.trigger !== undefined
    ? opts.trigger
    : document.getElementById('starterTemplateBtn');

  let destroyed = false;
  let dialog = null;
  let els = null;
  let mode = null;
  let incoming = null;
  let pendingHash = false;
  let applying = false;
  let copying = false;
  let copied = false;
  let copyRequestId = 0;
  let copyResetTimer = null;
  let requestRecordTimer = null;
  const controller = new AbortController();
  const { signal } = controller;

  /* ---------- 小工具 ---------- */
  function clearCopyTimer() {
    if (copyResetTimer !== null) {
      window.clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
  }

  function clearRequestTimer() {
    if (requestRecordTimer !== null) {
      window.clearTimeout(requestRecordTimer);
      requestRecordTimer = null;
    }
  }

  /* 只清 `#starter=`：保留 pathname + search，绝不动 `#cup=` 等其他 hash。 */
  function clearStarterHash() {
    if (typeof location === 'undefined') return;
    if (!isStarterHash(location.hash || '')) return;
    const url = `${location.pathname}${location.search}`;
    try {
      history.replaceState(null, '', url);
    } catch (error) {
      try {
        location.hash = '';
      } catch (ignored) {
        /* ignore */
      }
    }
  }

  function setView(view) {
    if (!els) return;
    els.composeView.hidden = view !== 'compose';
    els.receiveView.hidden = view !== 'receive';
    els.composeActions.hidden = view !== 'compose';
    els.receiveActions.hidden = view !== 'receive';
  }

  function resetCopyFeedback() {
    if (!els) return;
    clearCopyTimer();
    copyRequestId += 1; /* 使仍在等待剪贴板结果的旧请求失效 */
    copying = false;
    copied = false;
    els.copyBtn.classList.remove('is-copied');
    els.copyBtn.textContent = '复制模板链接';
    els.copyBtn.disabled = false;
    els.copyBtn.removeAttribute('aria-busy');
    els.status.hidden = true;
    els.status.textContent = '';
    delete els.status.dataset.tone;
    els.fallback.hidden = true;
    els.fallbackInput.value = '';
  }

  function showCopyFailure(link, message) {
    if (!els) return;
    resetCopyFeedback();
    els.status.hidden = false;
    els.status.dataset.tone = 'error';
    els.status.textContent = message;
    if (link) {
      els.fallback.hidden = false;
      els.fallbackInput.value = link;
      try {
        els.fallbackInput.focus({ preventScroll: true });
        els.fallbackInput.select();
      } catch (error) {
        /* ignore */
      }
    }
  }

  /* ---------- 视图渲染 ---------- */
  function renderCompose() {
    let prefs = null;
    try {
      prefs = loadPreferences();
    } catch (error) {
      prefs = null;
    }
    const safePrefs = prefs && typeof prefs === 'object' ? prefs : {};
    const theme = typeof safePrefs.theme === 'string' ? safePrefs.theme : 'warm';
    const appearance = resolvePreviewAppearance(
      theme,
      safePrefs.customPalette,
      safePrefs.customPaletteName,
      '我的配色'
    );

    setText(els.title, '送朋友一本同款手账');
    setText(els.sub, '把自己喜欢的主题分享出去，对方会从自己的第一杯开始记录。');
    setView('compose');
    els.previewSlot.replaceChildren(buildPreview('compose', {
      name: appearance.name,
      colors: appearance.colors
    }));

    els.messageInput.value = '';
    setText(els.messageCount, `0/${TEMPLATE_MAX_MESSAGE}`);
    resetCopyFeedback();
  }

  function renderReceive(payload) {
    const appearance = resolvePreviewAppearance(
      payload.theme,
      payload.customPalette,
      payload.paletteName,
      '朋友的配色'
    );
    setText(els.title, '朋友送你一本同款手账');
    setText(els.sub, 'TA 把喜欢的主题分享给了你。');
    setView('receive');
    els.previewSlot.replaceChildren(buildPreview('receive', {
      name: appearance.name,
      colors: appearance.colors,
      message: payload.message || ''
    }));

    let recordCount = 0;
    if (typeof opts.getRecordCount === 'function') {
      try {
        const raw = Number(opts.getRecordCount());
        if (Number.isFinite(raw) && raw > 0) recordCount = Math.floor(raw);
      } catch (error) {
        recordCount = 0;
      }
    }
    els.retainNote.dataset.hasRecords = recordCount > 0 ? 'true' : 'false';
    setText(
      els.retainNote,
      recordCount > 0
        ? `套用只会换主题外观，你已有的 ${recordCount} 条记录都会保留。`
        : '套用后就是一本同款空白手账，从你的第一杯开始。'
    );
    els.applyBtn.disabled = false;
    els.applyBtn.removeAttribute('aria-busy');
    els.dismissBtn.disabled = false;
  }

  /* ---------- 动作 ---------- */
  function open() {
    if (destroyed || !dialog) return;
    mode = 'compose';
    incoming = null;
    applying = false;
    copying = false;
    renderCompose();
    if (!dialog.open) openModal(dialog);
  }

  /* 关闭（X / 次按钮 / 遮罩 / Escape）：处于未处理的 #starter= 收礼状态时视为「暂不套用」。 */
  function requestClose() {
    if (!dialog) return;
    clearCopyTimer();
    if (pendingHash) {
      pendingHash = false;
      clearStarterHash();
    }
    incoming = null;
    closeModal(dialog);
    releaseModalClass();
  }

  function close() {
    if (destroyed || !dialog) return;
    if (dialog.open) {
      requestClose();
      return;
    }
    pendingHash = false;
    incoming = null;
    mode = null;
  }

  function handleDialogClick(event) {
    if (destroyed) return;
    if (event.target === dialog) requestClose();
  }

  function handleDialogClosed() {
    clearCopyTimer();
    if (pendingHash) {
      pendingHash = false;
      clearStarterHash();
    }
    incoming = null;
    mode = null;
    applying = false;
    copying = false;
    copied = false;
    releaseModalClass();
  }

  function handleCloseClick(event) {
    if (destroyed) return;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    requestClose();
  }

  function handleDismiss() {
    if (destroyed || applying) return;
    requestClose();
  }

  function handleTriggerClick(event) {
    if (destroyed) return;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    open();
  }

  function handleMessageInput() {
    if (destroyed || !els) return;
    setText(els.messageCount, `${countTemplateMessage(els.messageInput.value)}/${TEMPLATE_MAX_MESSAGE}`);
    /* 寄语改动后，旧的「已复制 / 失败兜底」状态不再对应当前内容，收起并复位。 */
    resetCopyFeedback();
  }

  async function handleCopy() {
    if (destroyed || copying || !els) return;
    copying = true;
    const requestId = (copyRequestId += 1);
    clearCopyTimer();
    const button = els.copyBtn;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');

    let hash = '';
    try {
      const prefs = loadPreferences();
      hash = buildTemplateHash(prefs, { message: els.messageInput.value });
    } catch (error) {
      hash = '';
    }
    /* 只分享站点路径 + #starter=hash，不携带当前页的 utm / 会话 token / 其他查询参数。 */
    const link = hash ? `${location.origin}${location.pathname}${hash}` : '';
    if (!link) {
      copying = false;
      showCopyFailure('', '没能生成链接，请稍后再试。');
      return;
    }

    let ok = false;
    try {
      ok = await copyToClipboard(link);
    } catch (error) {
      ok = false;
    }
    copying = false;
    if (destroyed || !els || requestId !== copyRequestId) return;
    if (ok) {
      copied = true;
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.classList.add('is-copied');
      button.textContent = '已复制，发给朋友吧 ✓';
      els.fallback.hidden = true;
      els.fallbackInput.value = '';
      els.status.hidden = false;
      els.status.dataset.tone = 'success';
      els.status.textContent = '链接已复制，发给朋友就能开一本同款手账';
      copyResetTimer = window.setTimeout(() => {
        copyResetTimer = null;
        if (destroyed || !els) return;
        copied = false;
        els.copyBtn.classList.remove('is-copied');
        els.copyBtn.textContent = '复制模板链接';
      }, COPY_RESET_MS);
      return;
    }
    showCopyFailure(link, '没能自动复制，请手动复制下面的链接。');
  }

  function handleApply() {
    if (destroyed || applying || !dialog || mode !== 'receive' || !incoming) return;
    const payload = incoming;
    applying = true;
    els.applyBtn.disabled = true;
    els.applyBtn.setAttribute('aria-busy', 'true');

    const isCustom = payload.theme === 'custom';
    let palette = null;
    const patch = { theme: payload.theme };
    if (isCustom) {
      try {
        palette = normalizeCustomPalette(payload.customPalette);
      } catch (error) {
        palette = null;
      }
      if (!palette || typeof palette !== 'object') {
        try {
          palette = normalizeCustomPalette(undefined);
        } catch (error) {
          palette = null;
        }
      }
      if (!palette || typeof palette !== 'object') {
        applying = false;
        els.applyBtn.disabled = false;
        els.applyBtn.removeAttribute('aria-busy');
        notify('主题没能保存，请稍后再试。');
        return;
      }
      const safePalette = {};
      for (const slot of PALETTE_SLOTS) safePalette[slot] = palette[slot];
      palette = safePalette;
      patch.customPalette = { ...palette };
      patch.customPaletteName = payload.paletteName || '朋友的配色';
    }

    try {
      updatePreferences(patch);
    } catch (error) {
      /* 读回校验会兜底 */
    }
    let savedPrefs = null;
    try {
      savedPrefs = loadPreferences();
    } catch (error) {
      savedPrefs = null;
    }
    const themeSaved = !!savedPrefs && savedPrefs.theme === payload.theme;
    const paletteSaved = !isCustom || (!!savedPrefs && !!savedPrefs.customPalette
      && PALETTE_SLOTS.every(slot => savedPrefs.customPalette[slot] === palette[slot]));
    if (!themeSaved || !paletteSaved) {
      applying = false;
      els.applyBtn.disabled = false;
      els.applyBtn.removeAttribute('aria-busy');
      notify('主题没能保存，请检查浏览器的存储权限后再试。');
      return;
    }

    pendingHash = false;
    clearStarterHash();
    closeModal(dialog);
    releaseModalClass();
    incoming = null;
    mode = null;
    applying = false;

    const appliedInfo = {
      theme: payload.theme,
      customPalette: isCustom ? { ...palette } : null,
      paletteName: isCustom ? (payload.paletteName || '朋友的配色') : '',
      message: payload.message || '',
      source: 'starter'
    };
    if (typeof opts.onApplied === 'function') {
      try {
        opts.onApplied(appliedInfo);
      } catch (error) {
        notify('同款主题已套用，但页面更新遇到问题，刷新即可恢复。');
      }
    }
    if (typeof opts.onRequestRecord === 'function') {
      clearRequestTimer();
      requestRecordTimer = window.setTimeout(() => {
        requestRecordTimer = null;
        if (destroyed) return;
        try {
          opts.onRequestRecord();
        } catch (error) {
          notify('同款主题已套用，点「记一杯」就能写下第一杯。');
        }
      }, REQUEST_RECORD_DELAY_MS);
    }
  }

  /**
   * 检查 location.hash 是否携带 `#starter=...`。
   * 非法：清理 hash 并返回 false；合法：打开展示 / 套用弹窗并返回 true。
   * 对 `#cup=` 等其他 hash 完全不处理。重复调用幂等（已清 hash 后不再弹出）。
   */
  function checkIncoming() {
    if (destroyed || !dialog) return false;
    const rawHash = typeof location !== 'undefined' ? String(location.hash || '') : '';
    if (!isStarterHash(rawHash)) return false;
    const payload = parseTemplateHash(rawHash);
    if (!payload) {
      clearStarterHash();
      return false;
    }
    mode = 'receive';
    incoming = payload;
    pendingHash = true;
    applying = false;
    copying = false;
    clearCopyTimer();
    renderReceive(payload);
    if (!dialog.open) openModal(dialog);
    return true;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearCopyTimer();
    clearRequestTimer();
    /* 尚未处理的收礼 hash：销毁等同放弃收礼，清掉以免刷新后反复弹出。 */
    if (pendingHash) {
      pendingHash = false;
      clearStarterHash();
    }
    copyRequestId += 1;
    try {
      controller.abort();
    } catch (error) {
      /* ignore */
    }
    if (triggerEl && typeof triggerEl.removeEventListener === 'function') {
      triggerEl.removeEventListener('click', handleTriggerClick);
    }
    if (dialog) {
      try {
        if (dialog.open) closeModal(dialog);
      } catch (error) {
        /* ignore */
      }
      if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
    }
    releaseModalClass();
    dialog = null;
    els = null;
    pendingHash = false;
    incoming = null;
    mode = null;
    applying = false;
    copying = false;
    copied = false;
  }

  function getState() {
    return {
      open: !!(dialog && dialog.open),
      mode,
      hasIncoming: !!incoming,
      pendingHash,
      copied,
      destroyed
    };
  }

  /* ---------- 构建与绑定 ---------- */
  // 同一 id 只保留一个：若有旧的残留节点，先关闭并移除。
  const stale = document.getElementById(DIALOG_ID);
  if (stale && stale.parentNode) {
    try {
      if (stale.open && typeof stale.close === 'function') stale.close();
    } catch (error) {
      /* ignore */
    }
    stale.parentNode.removeChild(stale);
  }

  dialog = document.createElement('dialog');
  dialog.id = DIALOG_ID;
  dialog.className = 'starter-dialog';
  dialog.setAttribute('aria-labelledby', 'starterDialogTitle');
  dialog.innerHTML = SHELL_HTML; /* 纯静态结构，X_ICON 为静态常量 */
  document.body.appendChild(dialog);

  els = {
    title: dialog.querySelector('#starterDialogTitle'),
    sub: dialog.querySelector('#starterDialogSub'),
    closeBtn: dialog.querySelector('#starterCloseBtn'),
    previewSlot: dialog.querySelector('#starterPreviewSlot'),
    composeView: dialog.querySelector('#starterComposeView'),
    receiveView: dialog.querySelector('#starterReceiveView'),
    composeActions: dialog.querySelector('#starterComposeActions'),
    receiveActions: dialog.querySelector('#starterReceiveActions'),
    messageInput: dialog.querySelector('#starterMessageInput'),
    messageCount: dialog.querySelector('#starterMessageCount'),
    status: dialog.querySelector('#starterCopyStatus'),
    fallback: dialog.querySelector('#starterFallback'),
    fallbackInput: dialog.querySelector('#starterLinkFallback'),
    copyBtn: dialog.querySelector('#starterCopyLinkBtn'),
    closeComposeBtn: dialog.querySelector('#starterCloseComposeBtn'),
    applyBtn: dialog.querySelector('#starterApplyBtn'),
    dismissBtn: dialog.querySelector('#starterDismissBtn'),
    retainNote: dialog.querySelector('#starterRetainNote')
  };

  dialog.addEventListener('click', handleDialogClick, { signal });
  dialog.addEventListener('close', handleDialogClosed, { signal });
  els.closeBtn.addEventListener('click', handleCloseClick, { signal });
  els.closeComposeBtn.addEventListener('click', handleCloseClick, { signal });
  els.dismissBtn.addEventListener('click', handleDismiss, { signal });
  els.applyBtn.addEventListener('click', handleApply, { signal });
  els.copyBtn.addEventListener('click', handleCopy, { signal });
  els.messageInput.addEventListener('input', handleMessageInput, { signal });
  if (triggerEl && typeof triggerEl.addEventListener === 'function') {
    triggerEl.addEventListener('click', handleTriggerClick, { signal });
  }

  return { open, close, checkIncoming, destroy, getState };
}

export default createTemplateShare;
