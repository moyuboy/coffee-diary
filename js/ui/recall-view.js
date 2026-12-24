/**
 * 时间回顾 · 视图（「去年今天」小卡 + 「每月一句」）
 *
 * 用法：
 *   const recall = createRecallView({
 *     mount: document.getElementById('recallMount'),             // 记录列表上方的空容器
 *     monthNoteMount: document.getElementById('monthNoteMount'), // 月历区块下方的空容器（可省略）
 *     onJumpToDate: (dateKey) => { ... },                        // 点「看那天」；不传则不渲染按钮
 *     now: () => new Date()                                      // 可注入时钟，默认系统时间
 *   });
 *   recall.render(records);                        // 每月一句用 now 的北京时间年月
 *   recall.render(records, { year, month });       // 每月一句跟随月历当前查看的月份
 *   recall.destroy();                              // 解绑事件并清空自己渲染的内容
 *
 * 约定：
 *   - 只在 mount / monthNoteMount 内部创建节点，动态文本一律走 textContent，不拼 innerHTML；
 *   - 事件只在 mount 上委托绑定一次，render 可重复调用而不重复绑定，destroy 解绑；
 *   - 不显示金额 / 门店 / 订单号 / 备注（文案由 domain/recall.js 保证）。
 */
import { findMemoryRecord, formatMemoryLine, buildMonthNote } from '../domain/recall.js';
import { getDateParts } from '../domain/format.js';

const MOUNT_CLASS = 'recall-mount';
const NOTE_MOUNT_CLASS = 'mnote-mount';

function isElement(node) {
  return !!node
    && typeof node === 'object'
    && typeof node.appendChild === 'function'
    && typeof node.addEventListener === 'function';
}

/** now 既可以是函数（每次 render 现取），也可以是固定值；非法时回退到系统时间。 */
function resolveNow(now) {
  let raw;
  if (typeof now === 'function') {
    try {
      raw = now();
    } catch (error) {
      raw = null;
    }
  } else {
    raw = now;
  }
  if (raw === null || raw === undefined || raw === '') raw = new Date();
  return raw;
}

/** now 的北京时间年月；无效时返回 null（此时每月一句按「不输出无记录天数行」处理）。 */
function currentYearMonth(now) {
  try {
    const parts = getDateParts(now);
    if (!parts) return null;
    const year = Number(parts.year);
    const month = Number(parts.month);
    if (!Number.isFinite(year) || !Number.isFinite(month)) return null;
    return { year, month };
  } catch (error) {
    return null;
  }
}

function clearMount(mount) {
  if (!mount) return;
  if (typeof mount.replaceChildren === 'function') mount.replaceChildren();
  else mount.textContent = '';
}

/** hidden 属性 + 类名 + 内联 display 三重保险，避免外部样式把空容器重新显示出来。 */
function setHidden(mount, hidden) {
  if (!mount) return;
  mount.hidden = Boolean(hidden);
  if (mount.style && typeof mount.style.display === 'string') {
    mount.style.display = hidden ? 'none' : '';
  }
}

/**
 * @param {{
 *   mount: HTMLElement,
 *   monthNoteMount?: HTMLElement,
 *   onJumpToDate?: (dateKey: string) => void,
 *   now?: (() => (Date|string|number)) | (Date|string|number)
 * }} options
 */
export function createRecallView(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const mount = opts.mount;
  if (!isElement(mount)) {
    throw new TypeError('createRecallView：需要提供有效的 mount 元素');
  }
  const monthNoteMount = isElement(opts.monthNoteMount) ? opts.monthNoteMount : null;
  const onJumpToDate = typeof opts.onJumpToDate === 'function' ? opts.onJumpToDate : null;
  const nowSource = opts.now;

  let destroyed = false;
  let currentDateKey = '';

  mount.classList.add(MOUNT_CLASS);
  if (monthNoteMount) monthNoteMount.classList.add(NOTE_MOUNT_CLASS);

  function handleClick(event) {
    if (destroyed || !onJumpToDate) return;
    const target = event && event.target;
    if (!target || typeof target.closest !== 'function') return;
    if (typeof mount.contains === 'function' && !mount.contains(target)) return;
    const button = target.closest('button[data-recall-jump]');
    if (!button) return;
    if (typeof mount.contains === 'function' && !mount.contains(button)) return;
    if (!currentDateKey) return;
    onJumpToDate(currentDateKey);
  }

  mount.addEventListener('click', handleClick);

  function renderMemory(records, nowValue) {
    const memory = findMemoryRecord(records, nowValue);
    if (!memory) {
      currentDateKey = '';
      clearMount(mount);
      setHidden(mount, true);
      return null;
    }

    const line = formatMemoryLine(memory);
    currentDateKey = memory.dateKey;

    const doc = mount.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const card = doc.createElement('div');
    card.className = 'recall-card';

    const paragraph = doc.createElement('p');
    paragraph.className = 'recall-line';
    /* 把「去年今天 时间」与后面的「品牌 品名 · 温度 · 杯型」拆成两个可控制换行的片段：
       textContent 与 formatMemoryLine 完全一致；窄屏（≤350px）由 CSS 分成两行并隐藏分隔点，
       避免在 320px 下把英文品牌名和品名从中间拆开，也避免第二行以分隔符开头。 */
    const splitAt = line.indexOf(' · ');
    const whenSpan = doc.createElement('span');
    whenSpan.className = 'recall-when';
    if (splitAt > 0) {
      whenSpan.textContent = line.slice(0, splitAt);
      paragraph.appendChild(whenSpan);
      const sep = doc.createElement('span');
      sep.className = 'recall-sep';
      sep.textContent = ' · ';
      const restSpan = doc.createElement('span');
      restSpan.className = 'recall-rest';
      restSpan.textContent = line.slice(splitAt + 3);
      paragraph.append(sep, restSpan);
    } else {
      whenSpan.textContent = line;
      paragraph.appendChild(whenSpan);
    }
    card.appendChild(paragraph);

    if (onJumpToDate) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'recall-jump';
      button.setAttribute('data-recall-jump', memory.dateKey);
      button.textContent = '看那天';
      card.appendChild(button);
    }

    clearMount(mount);
    mount.appendChild(card);
    setHidden(mount, false);
    return memory;
  }

  function renderMonthNote(records, view, nowValue) {
    if (!monthNoteMount) return [];
    const yearMonth = view && Number.isFinite(Number(view.year)) && Number.isFinite(Number(view.month))
      ? { year: Math.trunc(Number(view.year)), month: Math.trunc(Number(view.month)) }
      : currentYearMonth(nowValue);
    if (!yearMonth) {
      clearMount(monthNoteMount);
      setHidden(monthNoteMount, true);
      return [];
    }

    const lines = buildMonthNote(records, yearMonth.year, yearMonth.month, nowValue);
    if (!lines.length) {
      clearMount(monthNoteMount);
      setHidden(monthNoteMount, true);
      return lines;
    }

    const doc = monthNoteMount.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const list = doc.createElement('ul');
    list.className = 'mnote-list';
    for (const text of lines) {
      const item = doc.createElement('li');
      item.className = 'mnote-line';
      item.textContent = text;
      list.appendChild(item);
    }

    clearMount(monthNoteMount);
    monthNoteMount.appendChild(list);
    setHidden(monthNoteMount, false);
    return lines;
  }

  return {
    /**
     * 重绘本视图。
     * @param {Array} records 账本记录
     * @param {{ year?: number, month?: number }} [view] 月历当前查看的年月；缺省用 now 的北京时间年月
     */
    render(records = [], view = {}) {
      if (destroyed) return;
      const list = Array.isArray(records) ? records : [];
      const nowValue = resolveNow(nowSource);
      renderMemory(list, nowValue);
      renderMonthNote(list, view && typeof view === 'object' ? view : {}, nowValue);
    },
    /** 解绑事件并清空自己渲染的内容；销毁后 render 为空操作。 */
    destroy() {
      if (destroyed) return;
      destroyed = true;
      mount.removeEventListener('click', handleClick);
      currentDateKey = '';
      clearMount(mount);
      setHidden(mount, true);
      mount.classList.remove(MOUNT_CLASS);
      if (monthNoteMount) {
        clearMount(monthNoteMount);
        setHidden(monthNoteMount, true);
        monthNoteMount.classList.remove(NOTE_MOUNT_CLASS);
      }
    }
  };
}

export default createRecallView;
