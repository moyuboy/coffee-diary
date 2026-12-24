/* 节令限定彩蛋 · 视图层。
   用法：
     const festivalView = createFestivalView({ mount: document.getElementById('festivalMount'), now, onChange });
     festivalView.render() / refresh()   重读偏好并按当前 now 重绘小笺与入口
     festivalView.openCollection()       打开「节令限定册」弹窗（静音后仍可由 API 打开）
     festivalView.destroy()              解绑、清空自己创建的弹窗与根节点 data-festival
   约定：
     - 只读写偏好的 festivalSeen / festivalMuted 两个字段；偏好不可用时安静降级，不抛错。
     - 不改账本、不发请求、不碰 hash/query；其他字段与弹层由各自模块负责。
     - now 可注入 Date / 时间戳 / ISO 字符串 / 返回它们的函数，每次 render 现取。 */

import {
  FESTIVALS,
  formatFestivalDate,
  getActiveFestival,
  getMotifSvg,
  markFestivalSeen,
  normalizeFestivalSeen
} from '../domain/festival.js';
import { loadPreferences, updatePreferences } from '../services/preferences.js';
import { closeModal, esc, openModal } from './dom.js';

const DIALOG_ID = 'festivalAlbumDialog';
const MUTE_LABEL = '不再显示节令小笺';
const ALBUM_GLYPH = '<svg class="festival-archive-svg" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true" focusable="false">'
  + '<path d="M3.5 2.5h9v11L8 10.9 3.5 13.5v-11Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>'
  + '</svg>';

/* 无效 now：只有缺省才回退系统时间；显式传入的非法值交给域函数安静返回 null。 */
function resolveNow(source) {
  let raw;
  if (typeof source === 'function') {
    try {
      raw = source();
    } catch (error) {
      raw = null;
    }
  } else {
    raw = source;
  }
  if (raw === undefined || raw === null || raw === '') raw = new Date();
  return raw;
}

function readPrefsSafely() {
  try {
    const prefs = loadPreferences();
    if (prefs && typeof prefs === 'object') return prefs;
  } catch (error) {
    /* 偏好读取失败：按默认值继续，不打断首页。 */
  }
  return { festivalSeen: [], festivalMuted: false };
}

function writePrefsSafely(patch) {
  try {
    updatePreferences(patch);
    return true;
  } catch (error) {
    return false;
  }
}

function focusSafely(element) {
  if (!element || typeof element.focus !== 'function') return;
  try {
    element.focus({ preventScroll: true });
  } catch (error) {
    try { element.focus(); } catch (ignored) { /* 焦点恢复失败不影响状态 */ }
  }
}

function isUsableMount(node) {
  return !!node
    && typeof node === 'object'
    && typeof node.addEventListener === 'function'
    && typeof node.removeEventListener === 'function'
    && typeof node.querySelector === 'function';
}

function createDisabledView() {
  return Object.freeze({
    render() { return null; },
    refresh() { return null; },
    openCollection() { return false; },
    closeCollection() { return false; },
    destroy() {}
  });
}

/**
 * @param {{
 *   mount?: HTMLElement | null,
 *   now?: Date | string | number | (() => (Date | string | number)),
 *   onChange?: (detail: { festival: string, source: 'collect' }) => void
 * }} [options]
 */
export function createFestivalView(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const mount = opts.mount;
  if (!isUsableMount(mount)) return createDisabledView();

  const nowSource = opts.now;
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
  const doc = mount.ownerDocument || (typeof document !== 'undefined' ? document : null);

  let destroyed = false;
  let dialog = null;

  function rootEl() {
    return doc && doc.documentElement ? doc.documentElement : null;
  }

  function clearMount() {
    mount.innerHTML = '';
  }

  function setMountHidden(hidden) {
    mount.hidden = Boolean(hidden);
    if (mount.style) mount.style.display = hidden ? 'none' : '';
  }

  function clearFestivalAttribute() {
    const root = rootEl();
    if (root && root.dataset) {
      try { delete root.dataset.festival; } catch (error) { root.removeAttribute('data-festival'); }
    }
  }

  function syncModalOpenClass() {
    const root = rootEl();
    if (!root || !doc.querySelector) return;
    if (!doc.querySelector('dialog[open]')) root.classList.remove('modal-open');
  }

  function updateAlbumTriggers(expanded) {
    if (typeof mount.querySelectorAll !== 'function') return;
    for (const trigger of mount.querySelectorAll('[aria-haspopup="dialog"]')) {
      trigger.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
  }

  function albumExpandedAttr() {
    return dialog && dialog.open ? 'true' : 'false';
  }

  /* ---------- 小笺与入口 ---------- */

  function renderStrip(active, collected, collectedCount) {
    const motif = getMotifSvg(active.motif);
    const albumButton = collectedCount > 0
      ? `<button class="festival-open-album" type="button" aria-haspopup="dialog" aria-expanded="${albumExpandedAttr()}">`
        + `<span class="festival-open-album-text">限定册 · ${collectedCount}</span></button>`
      : '';
    const collectButton = collected
      ? `<button class="festival-collect-btn is-collected" type="button" data-festival-id="${esc(active.id)}" aria-disabled="true">已收下 ✓</button>`
      : `<button class="festival-collect-btn" type="button" data-festival-id="${esc(active.id)}">收下</button>`;
    return [
      `<section class="festival-strip" data-festival-id="${esc(active.id)}" data-motif="${esc(active.motif)}" aria-label="节令小笺：${esc(active.name)}">`,
      `<span class="festival-motif" aria-hidden="true">${motif}</span>`,
      '<div class="festival-copy">',
      `<p class="festival-eyebrow"><span class="festival-eyebrow-label">节令小笺</span><span class="festival-eyebrow-sep" aria-hidden="true">·</span><span class="festival-name">${esc(active.name)}</span></p>`,
      `<p class="festival-tagline">${esc(active.tagline)}</p>`,
      '</div>',
      `<div class="festival-actions">${collectButton}`,
      `<button class="festival-mute-btn" type="button" aria-label="${MUTE_LABEL}" title="${MUTE_LABEL}"><span aria-hidden="true">×</span></button></div>`,
      albumButton,
      '</section>'
    ].join('');
  }

  function renderArchiveTab(count) {
    return `<button class="festival-archive-tab" type="button" aria-haspopup="dialog" aria-expanded="${albumExpandedAttr()}">`
      + `<span class="festival-archive-glyph" aria-hidden="true">${ALBUM_GLYPH}</span>`
      + `<span class="festival-archive-text">节令限定册 · 已收 <strong class="festival-count">${count}</strong> 枚</span>`
      + '</button>';
  }

  /* 重读偏好并按 now 重绘；返回当前命中的节令对象或 null。 */
  function render() {
    if (destroyed) return null;
    const prefs = readPrefsSafely();
    const muted = prefs.festivalMuted === true;
    const seen = normalizeFestivalSeen(prefs.festivalSeen);
    const seenSet = new Set(seen);
    const collectedIds = FESTIVALS.filter(node => seenSet.has(node.id)).map(node => node.id);
    const count = collectedIds.length;
    const nowValue = resolveNow(nowSource);
    const active = muted ? null : getActiveFestival(nowValue);

    if (active) {
      const root = rootEl();
      if (root && root.dataset) root.dataset.festival = active.id;
      mount.innerHTML = renderStrip(active, seenSet.has(active.id), count);
      setMountHidden(false);
    } else {
      clearFestivalAttribute();
      if (!muted && count > 0) {
        mount.innerHTML = renderArchiveTab(count);
        setMountHidden(false);
      } else {
        clearMount();
        setMountHidden(true);
      }
    }

    /* 限定册开着时（例如外部改了偏好再 refresh）同步内容，不让已收状态滞后。 */
    if (dialog && dialog.open) refreshAlbum(nowValue, prefs);
    return active;
  }

  /* ---------- 限定册弹窗 ---------- */

  function buildAlbumMarkup(prefs, nowValue) {
    const seen = normalizeFestivalSeen(prefs && prefs.festivalSeen);
    const seenSet = new Set(seen);
    let collectedCount = 0;
    const cards = FESTIVALS.map(node => {
      const collected = seenSet.has(node.id);
      if (collected) collectedCount += 1;
      const dateLabel = formatFestivalDate(node, nowValue);
      const motif = getMotifSvg(node.motif);
      const state = collected ? '已收下' : '待遇到';
      const body = collected
        ? `<p class="festival-album-tagline">${esc(node.tagline)}</p><p class="festival-album-note">${esc(node.note)}</p>`
        : '<p class="festival-album-hint">遇到这个日子时可以收下。</p>';
      return `<li class="festival-album-card ${collected ? 'is-collected' : 'is-locked'}" data-festival-id="${esc(node.id)}">`
        + `<div class="festival-album-card-top"><span class="festival-album-motif" aria-hidden="true">${motif}</span><span class="festival-album-state">${state}</span></div>`
        + `<h3 class="festival-album-name">${esc(node.name)}</h3>`
        + `<p class="festival-album-date">${esc(dateLabel)}</p>`
        + `${body}</li>`;
    }).join('');
    return [
      '<div class="festival-album-panel">',
      '<header class="festival-album-head">',
      '<div class="festival-album-titlebar">',
      '<h2 class="festival-album-title" id="festivalAlbumTitle">节令限定册</h2>',
      '<span class="festival-album-seal" aria-hidden="true">笺</span>',
      '</div>',
      '<p class="festival-album-sub" id="festivalAlbumSub">在节气或节日里收下的小笺，会留在这里。</p>',
      '</header>',
      '<div class="festival-album-body" tabindex="0" role="region" aria-label="节令小笺列表">',
      `<p class="festival-album-tally">已收下 <strong>${collectedCount}</strong> / ${FESTIVALS.length} 枚</p>`,
      `<ul class="festival-album-grid" aria-label="全部节令小笺">${cards}</ul>`,
      '</div>',
      '<footer class="festival-album-foot"><button class="festival-album-close" type="button" autofocus>合上限定册</button></footer>',
      '</div>'
    ].join('');
  }

  function refreshAlbum(nowValue, prefs) {
    if (!dialog) return;
    const active = doc.activeElement;
    const hadFocusInside = !!(active && dialog.contains(active));
    const focusWasClose = hadFocusInside && active.classList && active.classList.contains('festival-album-close');
    const focusWasBody = hadFocusInside && active.classList && active.classList.contains('festival-album-body');
    dialog.innerHTML = buildAlbumMarkup(prefs, nowValue);
    if (focusWasClose) focusSafely(dialog.querySelector('.festival-album-close'));
    else if (focusWasBody) focusSafely(dialog.querySelector('.festival-album-body'));
  }

  function handleDialogClick(event) {
    if (destroyed || !dialog) return;
    const target = event.target;
    if (target === dialog) {
      /* 原生 dialog 的遮罩点击目标就是 dialog 本身（面板在子元素里）。 */
      closeAlbum();
      return;
    }
    if (target && typeof target.closest === 'function' && target.closest('.festival-album-close')) closeAlbum();
  }

  function handleDialogClose(event) {
    if (event && event.target !== dialog) return;
    syncModalOpenClass();
    updateAlbumTriggers(false);
  }

  function ensureDialog() {
    if (dialog && dialog.isConnected) return dialog;
    if (!doc || !doc.body) return null;
    dialog = doc.createElement('dialog');
    dialog.id = DIALOG_ID;
    dialog.className = 'festival-album-dialog';
    dialog.setAttribute('aria-labelledby', 'festivalAlbumTitle');
    dialog.setAttribute('aria-describedby', 'festivalAlbumSub');
    dialog.addEventListener('click', handleDialogClick);
    dialog.addEventListener('close', handleDialogClose);
    doc.body.appendChild(dialog);
    return dialog;
  }

  function openCollection() {
    if (destroyed) return false;
    const el = ensureDialog();
    if (!el) return false;
    const prefs = readPrefsSafely();
    const nowValue = resolveNow(nowSource);
    const wasOpen = el.open === true;
    el.innerHTML = buildAlbumMarkup(prefs, nowValue);
    if (!el.open) {
      try {
        openModal(el);
      } catch (error) {
        /* 已有别的模态弹层等极端情况：放弃打开，不抛错、不留半开状态。 */
        return false;
      }
    } else if (wasOpen) {
      focusSafely(el.querySelector('.festival-album-close'));
    }
    updateAlbumTriggers(true);
    return true;
  }

  function closeAlbum() {
    if (!dialog) return false;
    let closed = false;
    try {
      closeModal(dialog);
      closed = true;
    } catch (error) {
      closed = false;
    }
    syncModalOpenClass();
    updateAlbumTriggers(false);
    return closed;
  }

  /* ---------- 小笺交互 ---------- */

  function collect(button) {
    const prefs = readPrefsSafely();
    if (prefs.festivalMuted === true) return;
    const nowValue = resolveNow(nowSource);
    const active = getActiveFestival(nowValue);
    if (!active) return;
    const clickedId = button && button.dataset ? button.dataset.festivalId : '';
    if (clickedId && clickedId !== active.id) return;
    const seen = normalizeFestivalSeen(prefs.festivalSeen);
    if (seen.includes(active.id)) return;
    const next = markFestivalSeen(seen, active.id);
    writePrefsSafely({ festivalSeen: next });
    const hadFocus = !!(button && doc.activeElement === button);
    render();
    if (hadFocus) focusSafely(mount.querySelector('.festival-collect-btn'));
    if (onChange) {
      try { onChange({ festival: active.id, source: 'collect' }); } catch (error) { /* 回调异常不影响小笺 */ }
    }
  }

  function mute() {
    writePrefsSafely({ festivalMuted: true });
    render();
  }

  function handleMountClick(event) {
    if (destroyed || !event) return;
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest('button');
    if (!button) return;
    if (typeof mount.contains === 'function' && !mount.contains(button)) return;
    if (button.classList.contains('festival-collect-btn')) {
      collect(button);
    } else if (button.classList.contains('festival-mute-btn')) {
      mute();
    } else if (button.classList.contains('festival-open-album') || button.classList.contains('festival-archive-tab')) {
      openCollection();
    }
  }

  mount.addEventListener('click', handleMountClick);

  function refresh() {
    if (destroyed) return null;
    return render();
  }

  function closeCollection() {
    return closeAlbum();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    try { mount.removeEventListener('click', handleMountClick); } catch (error) { /* ignore */ }
    clearMount();
    setMountHidden(true);
    clearFestivalAttribute();
    if (dialog) {
      try {
        dialog.removeEventListener('click', handleDialogClick);
        dialog.removeEventListener('close', handleDialogClose);
      } catch (error) { /* ignore */ }
      if (dialog.open) {
        try { closeModal(dialog); } catch (error) { /* ignore */ }
      }
      if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
      dialog = null;
    }
    syncModalOpenClass();
  }

  /* 构造时自动渲染一次。 */
  render();

  return {
    render,
    refresh,
    openCollection,
    closeCollection,
    destroy
  };
}

export default createFestivalView;
