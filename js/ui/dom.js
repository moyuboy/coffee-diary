import { esc } from '../domain/format.js';

export { esc };

export const X_ICON = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
export const ARROW_ICON = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const CLOCK_ICON = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="1.6"/><path d="M12 7.5v4.8l3 1.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const MINI_CUP_SVG = '<svg viewBox="0 0 96 96" aria-hidden="true" focusable="false"><use href="#miniCupSymbol"></use></svg>';

export const $ = (id) => document.getElementById(id);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

let toastTimer = null;
let modalToastTimer = null;

function getOpenDialog() {
  return typeof document !== 'undefined' ? document.querySelector('dialog[open]') : null;
}

function hideModalToasts(except = null) {
  if (typeof document === 'undefined') return;
  for (const el of document.querySelectorAll('.modal-toast.is-visible')) {
    if (el !== except) el.classList.remove('is-visible');
  }
}

/* 原生 <dialog> 在 top layer，普通 body 下的 #toast 会被遮罩盖住；
   因此同时把同一句提示放进当前打开 dialog 的内部浮层，保证手机上看得到。 */
function showModalToast(message, duration) {
  const dialog = getOpenDialog();
  hideModalToasts();
  if (!dialog) return;
  let box = dialog.querySelector(':scope > .modal-toast');
  if (!box) {
    box = document.createElement('div');
    box.className = 'modal-toast';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    box.setAttribute('aria-atomic', 'true');
  }
  dialog.appendChild(box);
  box.textContent = message;
  box.classList.add('is-visible');
  window.clearTimeout(modalToastTimer);
  modalToastTimer = window.setTimeout(() => box.classList.remove('is-visible'), duration);
}

export function showToast(message, durationMs = null) {
  const duration = durationMs != null ? durationMs : Math.min(6500, Math.max(2600, String(message).length * 75));
  const toast = $('toast');
  if (toast) {
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), duration);
  showModalToast(message, duration);
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('close', (event) => {
    const dialog = event.target;
    if (dialog && dialog.querySelectorAll) {
      for (const box of dialog.querySelectorAll('.modal-toast')) box.classList.remove('is-visible');
    }
  }, true);
}

export function openModal(dialog) {
  if (!dialog || dialog.open) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  document.documentElement.classList.add('modal-open');
}

export function closeModal(dialog) {
  if (!dialog || !dialog.open) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (error) {
    /* fall through to legacy copy */
  }
  try {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    const ok = document.execCommand('copy');
    helper.remove();
    return ok;
  } catch (error) {
    return false;
  }
}

export function downloadText(filename, text, type = 'text/plain;charset=utf-8') {
  const blob = text instanceof Blob ? text : new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
