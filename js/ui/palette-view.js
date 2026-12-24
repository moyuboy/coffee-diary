/* 四字判词视图：把 domain/palette.js 的结果画进 lead 提供的空容器。
   - 只渲染内部内容：不输出标题（h2/h3 由 index.html 里的「口味判词」提供）。
   - 所有动态文本一律走 textContent，不拼 HTML；不碰账本、存储、网络。
   - 事件只在 mount 内部绑定：任何时刻最多一个 click 监听，render 重建前先解绑旧节点，destroy() 解绑并移除自己的根节点。
   - 展开/收起同时改 aria-expanded 与 hidden；CSS 里本来就没有动画，prefers-reduced-motion 下天然无动效。 */

import { calcPalate } from '../domain/palette.js';

const AXES_ID = 'palAxes';
const FALLBACK_NOTE = '记录满 5 杯后生成判词';
const FOOT_TEXT = '由本机记录统计，仅供参考';

function resolveMount(mount) {
  if (!mount) return null;
  if (typeof mount === 'string') {
    if (typeof document === 'undefined') return null;
    try {
      return document.querySelector(mount);
    } catch (error) {
      return null;
    }
  }
  return typeof mount === 'object' ? mount : null;
}

function createElement(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function toPercent(ratio) {
  const value = Number(ratio);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(100, Math.round(value * 100));
}

function buildAxisRow(axis) {
  const row = createElement('div', 'pal-axis');
  row.appendChild(createElement('span', 'pal-axis-label', axis.label));

  const track = createElement('span', 'pal-axis-track');
  const fill = createElement('span', 'pal-axis-fill');
  fill.style.width = `${toPercent(axis.ratio)}%`;
  track.appendChild(fill);
  row.appendChild(track);

  row.appendChild(createElement('span', 'pal-axis-evidence', axis.evidence));
  return row;
}

/**
 * 创建四字判词视图。
 * @param {object} [options]
 * @param {Element|string} [options.mount] 挂载容器（lead 在 index.html 里提供的空容器）
 * @returns {{ render: (records: Array<object>) => object|null, destroy: () => void }}
 */
export function createPalateView({ mount } = {}) {
  const host = resolveMount(mount);
  let root = null;
  let toggleButton = null;
  let axesBox = null;
  let expanded = false;
  let destroyed = false;

  function syncExpanded() {
    if (!toggleButton || !axesBox) return;
    toggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    axesBox.hidden = !expanded;
  }

  function handleToggle() {
    expanded = !expanded;
    syncExpanded();
  }

  function detach() {
    if (toggleButton) {
      toggleButton.removeEventListener('click', handleToggle);
      toggleButton = null;
    }
    axesBox = null;
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
  }

  function render(records) {
    const result = calcPalate(records);
    if (destroyed || !host || typeof document === 'undefined') return result;

    detach();

    const next = createElement('div', 'pal');
    if (!result.ready) {
      next.appendChild(createElement('p', 'pal-note', result.note || FALLBACK_NOTE));
    } else {
      const button = createElement('button', 'pal-verdict');
      button.type = 'button';
      button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      button.setAttribute('aria-controls', AXES_ID);
      button.appendChild(createElement('span', 'pal-verdict-text', result.verdict));

      const axes = createElement('div', 'pal-axes');
      axes.id = AXES_ID;
      axes.hidden = !expanded;
      for (const axis of result.axes) axes.appendChild(buildAxisRow(axis));

      next.appendChild(button);
      next.appendChild(axes);
      next.appendChild(createElement('p', 'pal-foot', FOOT_TEXT));

      toggleButton = button;
      axesBox = axes;
      button.addEventListener('click', handleToggle);
    }

    root = next;
    host.appendChild(next);
    return result;
  }

  function destroy() {
    destroyed = true;
    detach();
  }

  return { render, destroy };
}

export default createPalateView;
