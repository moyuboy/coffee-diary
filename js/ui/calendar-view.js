/**
 * 杯印月历 · 视图
 *
 * 用法：
 *   const calendar = createCalendarView({
 *     mount: document.getElementById('calendarMount'),
 *     onSelectDay: (dateKey) => { ... },        // 点击有杯印的日期；是否取消选中由 app 决定
 *     now: () => new Date()                      // 可注入时钟，默认系统时间
 *   });
 *   calendar.render(records, selectedDayKey);    // 账本变化或选中日变化后调用
 *   calendar.goToCurrentMonth();                 // 回到北京时间本月
 *   calendar.destroy();                          // 解绑事件并移除自己的卡片
 *
 * 视图只负责展示：当前展示年月由视图自己管理；is-selected 只读取 render 传入的 selectedDayKey，
 * 点击日期只调用 onSelectDay(dateKey)，不自行改动选中状态，也不触发全页渲染。
 */
import {
  buildMonthCalendar,
  getLatestRecordMonth,
  getTodayParts,
  shiftMonth,
  WEEKDAY_HEADERS
} from '../domain/calendar.js';
import { formatMoney } from '../domain/format.js';
import { esc } from './dom.js';

const CHEVRON_LEFT = '<svg class="cal-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M10 3.2 5.2 8l4.8 4.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHEVRON_RIGHT = '<svg class="cal-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="m6 3.2 4.8 4.8L6 12.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const RESET_ICON = '<svg class="cal-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M13.2 6.4A5.4 5.4 0 1 0 13 9.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M13.2 2.8v3.7H9.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BACK_ICON = '<svg class="cal-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M13 8H3.4M7.2 3.8 3 8l4.2 4.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CUP_STAMP_ICON = '<svg class="cal-cup-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5.6 9.4h10.2v4.8a4.4 4.4 0 0 1-4.4 4.4H10a4.4 4.4 0 0 1-4.4-4.4V9.4Z" fill="currentColor"/><path d="M15.8 10.7h1.3a2.7 2.7 0 0 1 0 5.4h-1.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M8.6 6.6c-.8-1 .8-1.7 0-2.9M11.8 6.6c-.8-1 .8-1.7 0-2.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".72"/><path d="M4.6 20.4h12.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

let instanceSeq = 0;

/** 杯数展示：整数原样，非整数最多保留两位小数。 */
function formatCups(cups) {
  const num = Number(cups);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
}

/** 日期的无障碍描述：日期、星期、杯数、实付（动态部分调用方仍需 esc）。 */
function buildDayAriaLabel(cell, isToday) {
  const todayNote = isToday ? '（今天）' : '';
  return `${cell.year}年${cell.month}月${cell.day}日 ${cell.weekday}${todayNote}，${formatCups(cell.cups)} 杯，实付 ¥${formatMoney(cell.paid)}`;
}

/** 单日格子：有记录 → button（可筛选）；无记录 → 不可聚焦的 span（对读屏隐藏，信息由按钮承担）。 */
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
  // 点亮但 cups 不足 1 的异常记录按最浅一级呈现，避免出现无样式的空白格。
  const level = cell.level >= 1 ? Math.min(cell.level, 3) : 1;
  const classes = ['cal-day', 'cal-day-lit', `cal-level-${level}`];
  if (isToday) classes.push('is-today');
  if (isSelected) classes.push('is-selected');
  const ariaLabel = buildDayAriaLabel(cell, isToday);
  return `<button type="button" class="${classes.join(' ')}" data-date-key="${esc(cell.dateKey)}" aria-pressed="${isSelected ? 'true' : 'false'}" aria-label="${esc(ariaLabel)}">${dayNumber}<span class="cal-stamp" aria-hidden="true">${CUP_STAMP_ICON}<span class="cal-count">×${esc(formatCups(cell.cups))}</span></span></button>`;
}

function renderEmptyState(monthLabel, latestMonth, viewYear, viewMonth) {
  const latestExists = !!latestMonth;
  const latestIsSameMonth = latestExists && latestMonth.year === viewYear && latestMonth.month === viewMonth;
  const latestLabel = latestExists
    ? (latestMonth.label || `${latestMonth.year}年${latestMonth.month}月`)
    : '';
  const jumpMarkup = latestExists && !latestIsSameMonth
    ? `<button type="button" class="cal-empty-action" data-action="latest-month">${BACK_ICON}<span>回到最近有记录月份</span><span class="cal-empty-month">${esc(latestLabel)}</span></button>`
    : '';
  return `
    <div class="cal-empty">
      <span class="cal-empty-mark" aria-hidden="true">${CUP_STAMP_ICON}</span>
      <p class="cal-empty-title">这个月还没盖章，去记第一杯</p>
      <p class="cal-empty-hint">挑一杯喜欢的咖啡记下来，让第一枚杯印落在这里。</p>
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

  const tipMarkup = selectedCell
    ? `已选 ${esc(selectedCell.month)}月${esc(selectedCell.day)}日 · 再点一次取消筛选`
    : '点有杯印的日子，只看那天';
  const tipClass = selectedCell ? 'cal-tip is-active' : 'cal-tip';

  return `
<section class="cal-card" data-cal-root="${uid}" aria-labelledby="cal-title-${uid}">
  <span class="cal-tape" aria-hidden="true"></span>
  <header class="cal-masthead">
    <div class="cal-masthead-copy">
      <p class="cal-kicker"><span class="cal-kicker-mark" aria-hidden="true"></span>每月一页 · 杯印手账</p>
      <h2 class="cal-title" id="cal-title-${uid}">杯印月历</h2>
    </div>
    <div class="cal-seal" aria-hidden="true">
      <span class="cal-seal-top">CUP STAMP</span>
      <strong class="cal-seal-word">杯印</strong>
      <span class="cal-seal-bottom">MONTHLY</span>
    </div>
  </header>
  <p class="cal-subtitle">每一枚小杯印，都是认真喝过的证据。</p>

  <div class="cal-summary" role="status" aria-live="polite" aria-atomic="true">
    <span class="cal-summary-label">本月小结<small>Monthly note</small></span>
    <p class="cal-summary-line">点亮 <b>${esc(formatCups(summary.litDays))}</b> 天 <i aria-hidden="true">·</i> <b>${esc(formatCups(summary.cups))}</b> 杯 <i aria-hidden="true">·</i> <span class="cal-yen">¥</span><b>${esc(formatMoney(summary.paid))}</b></p>
  </div>

  <div class="cal-toolbar">
    <button type="button" class="cal-nav-btn cal-nav-prev" data-action="prev-month" aria-label="上一月">${CHEVRON_LEFT}<span>上一月</span></button>
    <div class="cal-month-wrap">
      <h3 class="cal-month" id="cal-month-${uid}" aria-live="polite" aria-atomic="true">${monthLabel}</h3>
      <button type="button" class="cal-jump" data-action="current-month">${RESET_ICON}<span>回本月</span></button>
    </div>
    <button type="button" class="cal-nav-btn cal-nav-next" data-action="next-month" aria-label="下一月"><span>下一月</span>${CHEVRON_RIGHT}</button>
  </div>

  <div class="cal-grid" role="group" aria-label="${monthLabel}杯印日历，每周从周一开始">
    <div class="cal-weekdays">${weekdayMarkup}</div>
    <div class="cal-weeks">${weeksMarkup}</div>
  </div>
  ${isEmpty ? renderEmptyState(month.label, latestMonth, month.year, month.month) : ''}
  <footer class="cal-foot">
    <div class="cal-legend">
      <span class="cal-legend-title">杯印深浅</span>
      <span class="cal-legend-item"><i class="cal-swatch cal-swatch-1" aria-hidden="true"></i>1 杯</span>
      <span class="cal-legend-item"><i class="cal-swatch cal-swatch-2" aria-hidden="true"></i>2 杯</span>
      <span class="cal-legend-item"><i class="cal-swatch cal-swatch-3" aria-hidden="true"></i>3 杯+</span>
    </div>
    <p class="${tipClass}" aria-live="polite">${tipMarkup}</p>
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
      // “回到最近有记录月份”按钮在离开空月后会消失，把焦点交给仍在的“上一月”。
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
    const focusInfo = captureFocus();
    const today = currentParts();
    const month = buildMonthCalendar(state.records, state.year, state.month);
    const latestMonth = getLatestRecordMonth(state.records);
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
   * 渲染账本与选中状态。
   * @param {Array} [records=[]] 完整账本（建议始终传未按日期筛选的全量记录，杯印才不会随筛选消失）
   * @param {string} [selectedDayKey=''] 当前选中的北京时间日期键（YYYY-MM-DD），用于 is-selected / aria-pressed
   */
  function render(records = [], selectedDayKey = '') {
    if (state.destroyed) return;
    state.records = Array.isArray(records) ? records : [];
    state.selectedDayKey = typeof selectedDayKey === 'string' ? selectedDayKey : '';
    paint();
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
        const latest = getLatestRecordMonth(state.records);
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
