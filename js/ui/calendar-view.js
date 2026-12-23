/**
 * 月历 · 视图（「白页墨字 · 一枚朱印」）
 *
 * 用法：
 *   const calendar = createCalendarView({
 *     mount: document.getElementById('calendarMount'),
 *     onSelectDay: (dateKey) => { ... },        // 点击有杯印的日期；是否取消选中由 app 决定
 *     now: () => new Date()                      // 可注入时钟，默认系统时间
 *   });
 *   calendar.render(records, selectedDayKey);    // 账本变化后全量重绘本视图
 *   calendar.setSelectedDay(dateKey);            // 仅切换选中环 / aria-pressed / 提示文字（不重建 innerHTML）
 *   calendar.goToCurrentMonth();                 // 回到北京时间本月
 *   calendar.destroy();                          // 解绑事件并移除自己的卡片
 */
import {
  buildMonthCalendar,
  getLatestRecordMonth,
  getTodayParts,
  shiftMonth,
  WEEKDAY_HEADERS
} from '../domain/calendar.js';
import { esc, formatMoney, getDateKey, toCents } from '../domain/format.js';

const CHEVRON_LEFT = '<svg class="cal-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M10 3.2 5.2 8l4.8 4.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHEVRON_RIGHT = '<svg class="cal-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="m6 3.2 4.8 4.8L6 12.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let instanceSeq = 0;

/** 杯数展示：整数原样，非整数最多保留两位小数。 */
function formatCups(cups) {
  const num = Number(cups);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
}

function monthKeyOf(year, month) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** 日期的无障碍描述：日期、星期、杯数、实付。 */
function buildDayAriaLabel(cell, isToday) {
  const todayNote = isToday ? '，今天' : '';
  return `${cell.year}年${cell.month}月${cell.day}日 ${cell.weekday}${todayNote}，${formatCups(cell.cups)} 杯，实付 ¥${formatMoney(cell.paid)}`;
}

/** 单日格子：有记录 → button（可筛选，正圆印章）；无记录 → 安静数字。 */
function renderDayCell(cell, todayKey, selectedDayKey) {
  if (!cell) return '<span class="cal-day cal-day-pad" aria-hidden="true"></span>';
  const isToday = cell.dateKey === todayKey;
  const dayNumber = `<span class="cal-num">${esc(cell.day)}</span>`;

  if (!cell.lit) {
    const classes = ['cal-day', 'cal-day-unlit'];
    if (isToday) classes.push('is-today');
    return `<span class="${classes.join(' ')}" aria-hidden="true">${dayNumber}</span>`;
  }

  const isSelected = cell.dateKey === selectedDayKey;
  const level = cell.level >= 1 ? Math.min(cell.level, 3) : 1;
  const classes = ['cal-day', 'cal-day-lit', `cal-level-${level}`];
  if (isToday) classes.push('is-today');
  if (isSelected) classes.push('is-selected');
  const ariaLabel = buildDayAriaLabel(cell, isToday);
  return `<button type="button" class="${classes.join(' ')}" data-date-key="${esc(cell.dateKey)}" aria-pressed="${isSelected ? 'true' : 'false'}" aria-label="${esc(ariaLabel)}">${dayNumber}</button>`;
}

function buildTipText(selectedCell, fallbackKey) {
  if (selectedCell) {
    return `已选 ${selectedCell.month}月${selectedCell.day}日 · 再点一次取消`;
  }
  if (fallbackKey && /^\d{4}-\d{2}-\d{2}$/.test(fallbackKey)) {
    const [, m, d] = fallbackKey.split('-').map(Number);
    return `已选 ${m}月${d}日 · 再点一次取消`;
  }
  return '点有杯印的日子筛选';
}

function renderEmptyState(latestMonth, viewYear, viewMonth) {
  const latestExists = !!latestMonth;
  const latestIsSameMonth = latestExists && latestMonth.year === viewYear && latestMonth.month === viewMonth;
  const latestLabel = latestExists
    ? (latestMonth.label || `${latestMonth.year}年${latestMonth.month}月`)
    : '';
  const jumpMarkup = latestExists && !latestIsSameMonth
    ? `<button type="button" class="cal-empty-action" data-action="latest-month">回到最近有记录月份（${esc(latestLabel)}）</button>`
    : '';
  return `
    <div class="cal-empty">
      <p class="cal-empty-title">本月还没有记录</p>
      ${jumpMarkup}
    </div>`;
}

function buildMarkup(view) {
  const { uid, month, todayKey, selectedDayKey, latestMonth } = view;
  const summary = month.summary;
  const monthLabel = esc(month.label);
  const isEmpty = !month.hasRecords;
  const selectedCell = month.days.find(cell => cell.lit && cell.dateKey === selectedDayKey) || null;

  const weekdayMarkup = WEEKDAY_HEADERS.map((label, index) => (
    `<span class="cal-weekday${index >= 5 ? ' is-weekend' : ''}" aria-hidden="true">${esc(label)}</span>`
  )).join('');

  const weeksMarkup = month.weeks.map(week => (
    `<div class="cal-week">${week.map(cell => renderDayCell(cell, todayKey, selectedDayKey)).join('')}</div>`
  )).join('');

  const tipMarkup = esc(buildTipText(selectedCell, ''));
  const tipClass = selectedCell ? 'cal-tip is-active' : 'cal-tip';

  return `
<section class="cal-card" data-cal-root="${uid}" aria-labelledby="cal-title-${uid}">
  <header class="cal-head">
    <h2 class="cal-title" id="cal-title-${uid}">月历</h2>
    <div class="cal-summary">
      <p class="cal-summary-line">本月点亮 ${esc(formatCups(summary.litDays))} 天 · ${esc(formatCups(summary.cups))} 杯 · ¥${esc(formatMoney(summary.paid))}</p>
    </div>
  </header>

  <div class="cal-toolbar">
    <button type="button" class="cal-nav-btn cal-nav-prev" data-action="prev-month" aria-label="上一月">${CHEVRON_LEFT}</button>
    <div class="cal-month-wrap">
      <h3 class="cal-month" id="cal-month-${uid}">${monthLabel}</h3>
      <button type="button" class="cal-jump" data-action="current-month">回本月</button>
    </div>
    <button type="button" class="cal-nav-btn cal-nav-next" data-action="next-month" aria-label="下一月">${CHEVRON_RIGHT}</button>
  </div>

  <div class="cal-grid" role="group" aria-label="${monthLabel}月历，每周从周一开始">
    <div class="cal-weekdays">${weekdayMarkup}</div>
    <div class="cal-weeks">${weeksMarkup}</div>
  </div>
  ${isEmpty ? renderEmptyState(latestMonth, month.year, month.month) : ''}
  <footer class="cal-foot">
    <p class="cal-legend">浅色 1 杯 · 中色 2 杯 · 深色 3 杯以上</p>
    <p class="${tipClass}" aria-live="polite" aria-atomic="true">${tipMarkup}</p>
  </footer>
</section>`;
}

/**
 * @param {{
 *   mount: HTMLElement,
 *   onSelectDay?: (dateKey: string) => void,
 *   now?: () => (Date|string|number)
 * }} options
 */
export function createCalendarView({ mount, onSelectDay, now = () => new Date() } = {}) {
  if (!mount || typeof mount.querySelectorAll !== 'function' || typeof mount.addEventListener !== 'function') {
    throw new TypeError('createCalendarView：需要提供有效的 mount 元素');
  }
  if (typeof now !== 'function') {
    throw new TypeError('createCalendarView：now 必须是返回时间的函数');
  }

  const uid = ++instanceSeq;
  const listeners = [];

  function currentParts() {
    let raw;
    try {
      raw = now();
    } catch (error) {
      raw = new Date();
    }
    const parts = getTodayParts(raw);
    if (parts) return parts;
    const fallback = getTodayParts(new Date());
    return fallback || { year: 1970, month: 1, day: 1, dateKey: '', weekday: '周四' };
  }

  const initial = currentParts();
  const state = {
    year: initial.year,
    month: initial.month,
    records: [],
    selectedDayKey: '',
    destroyed: false
  };

  /* 最近有记录月份的轻量缓存：records 数组引用未变时不重复扫描全账本。 */
  let cachedLatestSource = null;
  let cachedLatestMonth = null;
  function latestRecordMonthCached() {
    if (state.records !== cachedLatestSource) {
      cachedLatestSource = state.records;
      cachedLatestMonth = getLatestRecordMonth(state.records);
    }
    return cachedLatestMonth;
  }

  function captureFocus() {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (!active || !active.dataset || typeof mount.contains !== 'function' || !mount.contains(active)) return null;
    if (active.dataset.action) return { type: 'action', action: active.dataset.action };
    if (active.dataset.dateKey) return { type: 'day', dateKey: active.dataset.dateKey };
    return null;
  }

  function restoreFocus(focusInfo) {
    if (!focusInfo) return;
    let target = null;
    if (focusInfo.type === 'action') {
      target = Array.from(mount.querySelectorAll('[data-action]')).find(el => el.dataset.action === focusInfo.action) || null;
      if (!target && focusInfo.action === 'latest-month') {
        target = Array.from(mount.querySelectorAll('[data-action]')).find(el => el.dataset.action === 'prev-month') || null;
      }
    } else if (focusInfo.type === 'day') {
      target = Array.from(mount.querySelectorAll('button[data-date-key]')).find(el => el.dataset.dateKey === focusInfo.dateKey) || null;
    }
    if (target && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch (error) {
        target.focus();
      }
    }
  }

  function paint() {
    if (state.destroyed) return;
    /* 切月 / 回本月时，若已选日期不在当前查看月份内，清空内部选中键，避免跨月残留 is-selected。 */
    if (state.selectedDayKey && state.selectedDayKey.slice(0, 7) !== monthKeyOf(state.year, state.month)) {
      state.selectedDayKey = '';
    }
    const focusInfo = captureFocus();
    const today = currentParts();
    const month = buildMonthCalendar(state.records, state.year, state.month);
    const latestMonth = latestRecordMonthCached();
    mount.innerHTML = buildMarkup({
      uid,
      month,
      todayKey: today.dateKey,
      selectedDayKey: state.selectedDayKey,
      latestMonth
    });
    restoreFocus(focusInfo);
  }

  /** 切到指定年月（越界自动规整），仅重绘本视图。 */
  function goToMonth(year, month) {
    if (state.destroyed) return;
    const next = shiftMonth(year, month, 0);
    state.year = next.year;
    state.month = next.month;
    paint();
  }

  /** 回到北京时间「现在」所在的月份，仅重绘本视图。 */
  function goToCurrentMonth() {
    if (state.destroyed) return;
    const today = currentParts();
    state.year = today.year;
    state.month = today.month;
    paint();
  }

  /**
   * 渲染账本与选中状态（全量重建本视图 innerHTML）。
   */
  function render(records = [], selectedDayKey = '') {
    if (state.destroyed) return;
    state.records = Array.isArray(records) ? records : [];
    state.selectedDayKey = typeof selectedDayKey === 'string' ? selectedDayKey.trim() : '';
    paint();
  }

  /**
   * 仅更新选中态：只切换已渲染格子的 .is-selected、aria-pressed 与底部提示文字，不重建 innerHTML。
   * @param {string} [selectedDayKey='']
   */
  function setSelectedDay(selectedDayKey = '') {
    if (state.destroyed) return;
    const key = typeof selectedDayKey === 'string' ? selectedDayKey.trim() : '';
    state.selectedDayKey = key;

    const buttons = mount.querySelectorAll('.cal-day[data-date-key]');
    for (const el of buttons) {
      const isSelected = Boolean(key) && el.dataset.dateKey === key;
      el.classList.toggle('is-selected', isSelected);
      el.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    }

    const tipEl = mount.querySelector('.cal-tip');
    if (tipEl) {
      let text = '点有杯印的日子筛选';
      let active = false;
      if (key) {
        const month = buildMonthCalendar(state.records, state.year, state.month);
        const selectedCell = month.days.find(cell => cell.lit && cell.dateKey === key) || null;
        if (selectedCell) {
          text = buildTipText(selectedCell, '');
          active = true;
        } else {
          /* 若 key 不在当前月矩阵，尝试从全账本汇总当日杯数与实付。 */
          let cups = 0;
          let paidCents = 0;
          let found = false;
          for (const record of state.records) {
            if (!record || typeof record !== 'object') continue;
            const recKey = getDateKey(record.orderedAt);
            if (recKey !== key) continue;
            found = true;
            const q = Number(record.item && record.item.quantity);
            if (Number.isFinite(q) && q > 0) cups += q;
            const c = toCents(record.totals && record.totals.paid);
            if (Number.isFinite(c)) paidCents += c;
          }
          if (found) {
            text = buildTipText({ month: Number(key.slice(5, 7)), day: Number(key.slice(8, 10)), cups, paid: paidCents / 100 }, '');
            active = true;
          } else {
            text = buildTipText(null, key);
            active = Boolean(text && text.startsWith('已选'));
          }
        }
      }
      tipEl.textContent = text;
      tipEl.classList.toggle('is-active', active);
    }
  }

  /** 当前展示年月（副本）。 */
  function getViewMonth() {
    return { year: state.year, month: state.month };
  }

  function handleClick(event) {
    if (state.destroyed) return;
    const rawTarget = event && event.target;
    const target = rawTarget && typeof rawTarget.closest === 'function' ? rawTarget : null;
    if (!target || (typeof mount.contains === 'function' && !mount.contains(target))) return;

    const actionEl = target.closest('[data-action]');
    if (actionEl && (!mount.contains || mount.contains(actionEl))) {
      const action = actionEl.dataset.action;
      if (action === 'prev-month') {
        const next = shiftMonth(state.year, state.month, -1);
        state.year = next.year;
        state.month = next.month;
        paint();
      } else if (action === 'next-month') {
        const next = shiftMonth(state.year, state.month, 1);
        state.year = next.year;
        state.month = next.month;
        paint();
      } else if (action === 'current-month') {
        goToCurrentMonth();
      } else if (action === 'latest-month') {
        const latest = latestRecordMonthCached();
        if (latest) {
          state.year = latest.year;
          state.month = latest.month;
          paint();
        }
      }
      return;
    }

    const dayEl = target.closest('button[data-date-key]');
    if (dayEl && (!mount.contains || mount.contains(dayEl))) {
      const dateKey = dayEl.dataset.dateKey || '';
      if (dateKey && typeof onSelectDay === 'function') onSelectDay(dateKey);
    }
  }

  mount.addEventListener('click', handleClick);
  listeners.push(['click', handleClick]);

  // 首帧先画出当前月空态，随后 app 调用 render(records) 填充数据。
  paint();

  return {
    render,
    setSelectedDay,
    goToCurrentMonth,
    goToMonth,
    getViewMonth,
    /** 解绑事件并移除本实例渲染的卡片；销毁后 render / 切月方法均为空操作。 */
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      for (const [type, handler] of listeners) mount.removeEventListener(type, handler);
      listeners.length = 0;
      const root = mount.querySelector(`[data-cal-root="${uid}"]`);
      if (root && root.parentNode) root.parentNode.removeChild(root);
    }
  };
}

export default createCalendarView;
