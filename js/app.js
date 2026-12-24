/* 一杯志 · 组合根
 * 这里只做依赖装配、共享 UI 状态和跨模块事件接线；
 * 业务规则在 domain/，存储与外部 I/O 在 services/，DOM 视图在 ui/。
 */
import { $, $$, showToast, copyToClipboard } from './ui/dom.js';
import { sortRecords, getDateKey, getTodayDateKey } from './domain/format.js';
import { buildEcho } from './domain/echo.js';
import { SEARCH_DEBOUNCE_MS } from './config.js';
import { createStorageService } from './services/storage.js';
import { createSyncService } from './services/sync.js';
import { createRenderer, buildSeqMap } from './ui/render.js';
import { createEntryForm } from './ui/entry-form.js';
import { createVisionDialog } from './ui/vision-dialog.js';
import { createDataPanel } from './ui/data-panel.js';
import { createCupView } from './ui/cup-view.js';
import { createAppearanceView } from './ui/appearance-view.js';
import { createCalendarView } from './ui/calendar-view.js';
import { createAchievementsView } from './ui/achievements-view.js';
import { createClinkView } from './ui/clink-view.js';
import { createPalateView } from './ui/palette-view.js';
import { createRecallView } from './ui/recall-view.js';
import { createThemeView } from './ui/theme-view.js';
import { createFestivalView } from './ui/festival-view.js';
import { createTemplateShare } from './ui/template-share.js';
import { createShareStudio } from './ui/share-studio.js';
import { resolveThemeAppearance } from './domain/themes.js';
import { loadPreferences, updatePreferences } from './services/preferences.js';

const store = createStorageService();
/* syncService 不显式绑死 store.storage：存储写探针失败时仍需能清理旧 Token。 */
const syncService = createSyncService();
syncService.initConfig();

const uiState = { temp: 'all', query: '', dateKey: '' };
const searchInput = $('searchInput');
const searchClear = $('searchClear');
const tempFilters = $('tempFilters');
const activeDateBar = $('activeDateBar');
const activeDateText = $('activeDateText');
const dailyNudge = $('dailyNudge');
const dailyNudgeText = $('dailyNudgeText');
const dailyNudgeClose = $('dailyNudgeClose');
const gamificationToggle = $('gamificationToggle');
let searchTimer = null;

/* 记录保存后，把新解锁印章并入同一次提示，避免连续 toast 互相覆盖。 */
let pendingUnlockNames = [];
let unlockToastTimer = null;
/* 入账回声：保存成功时由 domain/echo.js 生成的一句事实短句，拼接在成功提示末尾。 */
let pendingEcho = '';
let cupView = null;
let themeView = null;
let festivalView = null;

function prefersReducedMotion() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function flushUnlockToast() {
  if (!pendingUnlockNames.length) return;
  const names = pendingUnlockNames.splice(0);
  const echo = pendingEcho;
  pendingEcho = '';
  if (unlockToastTimer !== null) {
    window.clearTimeout(unlockToastTimer);
    unlockToastTimer = null;
  }
  const parts = [`新印章：${names.map(name => `「${name}」`).join('、')}`];
  if (echo) parts.push(echo);
  showToast(parts.join(' · '));
}

function notifyWithUnlocks(message) {
  if (unlockToastTimer !== null) {
    window.clearTimeout(unlockToastTimer);
    unlockToastTimer = null;
  }
  const names = pendingUnlockNames.splice(0);
  const echo = pendingEcho;
  pendingEcho = '';
  const parts = [];
  if (names.length) parts.push(`新印章：${names.map(name => `「${name}」`).join('、')}`);
  if (echo) parts.push(echo);
  showToast(parts.length ? `${message} · ${parts.join(' · ')}` : message);
}

function handleUnlocked(list) {
  const names = (Array.isArray(list) ? list : []).map(item => item && item.name).filter(Boolean);
  if (!names.length) return;
  pendingUnlockNames.push(...names);
  if (unlockToastTimer === null) {
    unlockToastTimer = window.setTimeout(() => {
      unlockToastTimer = null;
      flushUnlockToast();
    }, 60);
  }
}

const renderer = createRenderer({
  documentRef: document,
  getUiState: () => uiState,
  getRecords: () => store.getRecords()
});

const appearanceView = createAppearanceView({
  selectEl: $('seasonSelect'),
  toggleEl: $('cupVisualToggle'),
  onChange: (change) => {
    if (themeView && (!change || change.source === 'season')) themeView.apply();
    if (cupView && (!change || change.source !== 'season')) cupView.refresh();
  }
});

cupView = createCupView({
  container: $('heroVisual'),
  getPreferences: () => ({ ...loadPreferences(), ...appearanceView.getPreferences() })
});

const calendarView = createCalendarView({
  mount: $('calendarMount'),
  onSelectDay: (dateKey) => {
    if (!dateKey) return;
    uiState.dateKey = uiState.dateKey === dateKey ? '' : dateKey;
    refreshTimeline();
    if (typeof calendarView.setSelectedDay === 'function') {
      calendarView.setSelectedDay(uiState.dateKey || '');
    } else {
      calendarView.render(store.getRecords(), uiState.dateKey || '');
    }
    /* 手机上月历在列表下方：选中后回到列表顶部看清筛选结果（瞬时滚动，避免几千像素平滑穿越）。 */
    if (uiState.dateKey && window.innerWidth <= 760) {
      const bar = $('activeDateBar') || $('recordFilters');
      if (bar) {
        window.setTimeout(() => {
          if (!uiState.dateKey) return;
          const headerH = document.querySelector('.site-header')?.offsetHeight || 64;
          const top = Math.max(0, bar.getBoundingClientRect().top + window.scrollY - headerH - 12);
          window.scrollTo({ top, behavior: 'auto' });
        }, 20);
      }
    }
  }
});

const palateView = createPalateView({ mount: $('paletteMount') });

const recallView = createRecallView({
  mount: $('recallMount'),
  monthNoteMount: $('monthNoteMount'),
  onJumpToDate: (dateKey) => {
    if (!dateKey) return;
    uiState.dateKey = dateKey;
    refreshTimeline();
    const [year, month] = dateKey.split('-').map(Number);
    if (Number.isFinite(year) && Number.isFinite(month) && typeof calendarView.goToMonth === 'function') {
      calendarView.goToMonth(year, month);
    }
    if (typeof calendarView.setSelectedDay === 'function') calendarView.setSelectedDay(dateKey);
    else calendarView.render(store.getRecords(), dateKey);
    syncMonthNote();
    const bar = $('activeDateBar') || $('recordFilters');
    if (bar) {
      const headerH = document.querySelector('.site-header')?.offsetHeight || 64;
      const top = Math.max(0, bar.getBoundingClientRect().top + window.scrollY - headerH - 12);
      window.scrollTo({ top, behavior: 'auto' });
    }
  }
});

function currentCalendarMonth() {
  const view = typeof calendarView.getViewMonth === 'function' ? calendarView.getViewMonth() : null;
  return view && Number.isFinite(Number(view.year)) && Number.isFinite(Number(view.month))
    ? { year: Number(view.year), month: Number(view.month) }
    : {};
}

function syncMonthNote() {
  if (typeof recallView.render !== 'function') return;
  recallView.render(store.getRecords(), currentCalendarMonth());
}

/* 月历内部切月时同步清掉跨月日期筛选并刷新每月一句；捕获阶段先于视图自身处理。 */
$('calendarMount').addEventListener('click', (event) => {
  const action = event.target.closest('[data-action]');
  if (!action) return;
  if (!['prev-month', 'next-month', 'current-month', 'latest-month'].includes(action.dataset.action)) return;
  if (uiState.dateKey) {
    uiState.dateKey = '';
    refreshTimeline();
  }
  window.setTimeout(syncMonthNote, 0);
}, true);

const achievementsView = createAchievementsView({
  mount: $('achievementsMount'),
  onUnlocked: handleUnlocked
});

/* 主题切换后：首页杯子的像素/彩杯渲染、印章（像素方章）随主题重绘。 */
function refreshThemeDependentViews() {
  if (cupView) cupView.refresh();
  achievementsView.render(store.getRecords(), { announce: false });
}

themeView = createThemeView({
  mount: $('themePickerMount'),
  onChange: () => {
    refreshThemeDependentViews();
  }
});

festivalView = createFestivalView({
  mount: $('festivalMount')
});

const clinkView = createClinkView({
  dialog: $('clinkDialog'),
  panel: $('clinkPanel'),
  getRecords: () => store.getRecords(),
  onRequestRecord: () => {
    window.setTimeout(() => entryForm.open(), 60);
  }
});

const entryForm = createEntryForm({
  storage: store,
  notify: notifyWithUnlocks,
  onSaved: (payload = {}) => {
    const { edited, created, record } = payload;
    if (created && record && record.id) {
      pendingEcho = buildEcho(record, store.getRecords().filter(item => item && item.id !== record.id));
    }
    /* 新增时若当前筛选看不到新记录再清筛选；编辑已有记录时保留用户当前筛选。 */
    if (!edited) resetFilters();
    dataPanel.noteLocalRecordsChanged();
    renderAllViews({ announce: true });
    if (typeof clinkView.resumePendingFriend === 'function') {
      window.setTimeout(() => clinkView.resumePendingFriend(), 80);
    }
  }
});

const visionDialog = createVisionDialog({
  store,
  showToast: notifyWithUnlocks,
  onSaved: (record) => {
    if (record && record.id) {
      pendingEcho = buildEcho(record, store.getRecords().filter(item => item && item.id !== record.id));
    }
    resetFilters();
    dataPanel.noteLocalRecordsChanged();
    renderAllViews({ announce: true });
    if (typeof clinkView.resumePendingFriend === 'function') {
      window.setTimeout(() => clinkView.resumePendingFriend(), 80);
    }
  },
  onManualEntry: () => {
    entryForm.open();
  },
  onDraftFallback: (draft) => {
    entryForm.openFromVisionDraft(draft);
  }
});

const dataPanel = createDataPanel({
  store,
  syncService,
  showToast: notifyWithUnlocks,
  onRecordsChanged: () => {
    renderAllViews({ announce: true });
  }
});

const starterTemplate = createTemplateShare({
  trigger: $('starterTemplateBtn'),
  onApplied: () => {
    themeView.refresh();
    refreshThemeDependentViews();
  },
  onRequestRecord: () => {
    entryForm.open();
  },
  getRecordCount: () => store.getRecords().length
});

const shareStudio = createShareStudio({
  trigger: $('shareStudioBtn'),
  getRecords: () => store.getRecords(),
  getPreferences: loadPreferences,
  getAppearance: () => resolveThemeAppearance(loadPreferences()),
  openRecordForm: () => entryForm.open()
});

function cancelPendingSearch() {
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
    searchTimer = null;
  }
}

function resetFilters() {
  cancelPendingSearch();
  uiState.temp = 'all';
  uiState.query = '';
  uiState.dateKey = '';
  if (searchInput) searchInput.value = '';
  if (searchClear) searchClear.hidden = true;
}

function refreshTimeline() {
  const records = store.getRecords();
  const sortedDesc = sortRecords(records, 'desc');
  const seqMap = buildSeqMap(sortedDesc);
  renderer.renderTimeline(sortedDesc, seqMap, uiState);
  syncFilterChrome();
}

function isFilteredNow() {
  return uiState.temp !== 'all' || uiState.query.trim() !== '' || Boolean(uiState.dateKey);
}

/* 今日轻提示：只在打开页面且今天还没有记录时出现；关闭后本机永不再出现，不发系统推送。 */
function syncNudge() {
  if (!dailyNudge) return;
  const prefs = loadPreferences();
  const today = getTodayDateKey(new Date());
  const hasToday = store.getRecords().some(record => record && getDateKey(record.orderedAt) === today);
  dailyNudge.hidden = !(prefs.gamification !== false && prefs.dailyNudge !== false && !hasToday);
}

/* 同步筛选条、日期提示条与空状态文案（未筛选时不显示无意义的“清除筛选”）。 */
function syncFilterChrome() {
  const records = store.getRecords();
  if (tempFilters) {
    tempFilters.querySelectorAll('.chip').forEach(chip => {
      chip.setAttribute('aria-pressed', String((chip.dataset.temp || 'all') === uiState.temp));
    });
  }
  if (searchClear && searchInput) searchClear.hidden = searchInput.value.length === 0;
  if (activeDateBar && activeDateText) {
    const hasDay = Boolean(uiState.dateKey);
    activeDateBar.hidden = !hasDay;
    if (hasDay) {
      const [, month, day] = uiState.dateKey.split('-').map(Number);
      activeDateText.textContent = `只看 ${month} 月 ${day} 日的记录`;
    } else {
      activeDateText.textContent = '';
    }
  }
  const filtered = isFilteredNow();
  const clearBtn = $('clearFilters');
  if (clearBtn) clearBtn.hidden = !filtered;
  const emptyTitle = $('emptyStateTitle');
  const emptyText = $('emptyStateText');
  const timeline = $('timeline');
  const isEmpty = !timeline || timeline.querySelectorAll('.entry-card').length === 0;
  if (isEmpty && emptyTitle && emptyText) {
    if (filtered) {
      emptyTitle.textContent = '没有符合条件的记录';
      emptyText.textContent = '换个温度、日期或关键词试试。';
    } else if (records.length === 0) {
      emptyTitle.textContent = '还没有咖啡记录';
      emptyText.textContent = '记下第一杯，或导入订单截图自动识别。';
    } else {
      emptyTitle.textContent = '没有显示的记录';
      emptyText.textContent = '清除筛选条件查看全部记录。';
    }
  }
}

function renderAllViews({ announce = false, reset = false } = {}) {
  cancelPendingSearch();
  if (reset) resetFilters();
  const records = store.getRecords();
  const result = renderer.renderAll(records, uiState);
  cupView.render(result.sortedDesc, result.seqMap);
  calendarView.render(records, uiState.dateKey || '');
  achievementsView.render(records, { announce });
  palateView.render(records);
  recallView.render(records, currentCalendarMonth());
  dataPanel.updateDataStatus();
  syncFilterChrome();
  syncNudge();
}

function handleCopyButton(button) {
  copyToClipboard(button.dataset.copy || '').then((ok) => {
    if (!button.isConnected) return;
    button.textContent = ok ? '已复制' : '复制失败';
    button.classList.toggle('is-copied', ok);
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.textContent = '复制';
      button.classList.remove('is-copied');
    }, 1600);
  });
}

/* 重绘时间线会销毁原按钮；弹窗关闭后若焦点落回 body 或原按钮已脱离文档，交还给固定入口。 */
function restoreFocusAfterRender(preferred) {
  window.setTimeout(() => {
    if (document.querySelector('dialog[open]')) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement && active.isConnected) return;
    const target = preferred || $('addRecordBtn');
    if (target && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
    }
  }, 0);
}

/* 软键盘弹出时把正在编辑的输入框滚进可视区，避开固定底部操作栏。 */
if (window.visualViewport) {
  let vvRaf = null;
  const onViewportChange = () => {
    if (vvRaf !== null) window.cancelAnimationFrame(vvRaf);
    vvRaf = window.requestAnimationFrame(() => {
      vvRaf = null;
      const dialog = document.querySelector('dialog[open]');
      if (!dialog) return;
      const active = document.activeElement;
      if (!active || !dialog.contains(active)) return;
      if (!/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
      const scroller = dialog.querySelector('.dialog-scroll, .entry-form, .dialog-panel, .vision-panel, .clink-panel') || dialog;
      if (scroller !== dialog) {
        const sRect = scroller.getBoundingClientRect();
        const aRect = active.getBoundingClientRect();
        if (aRect.bottom > sRect.bottom - 12) scroller.scrollTop += (aRect.bottom - sRect.bottom + 24);
        else if (aRect.top < sRect.top + 12) scroller.scrollTop -= (sRect.top - aRect.top + 24);
      }
    });
  };
  window.visualViewport.addEventListener('resize', onViewportChange);
}

let returnFocusTarget = null;
document.addEventListener('click', (event) => {
  const trigger = event.target && event.target.closest
    ? event.target.closest('#addRecordBtn, #visionBtn, #heroVisionBtn, #openSyncBtn, #clinkBtn, #quickClinkBtn, #emptyAddBtn, #emptyVisionBtn')
    : null;
  if (trigger) returnFocusTarget = trigger;
}, true);

/* ---------- 页面静态事件 ---------- */

$('addRecordBtn').addEventListener('click', () => entryForm.open());
$('emptyAddBtn').addEventListener('click', () => entryForm.open());

for (const id of ['visionBtn', 'heroVisionBtn', 'emptyVisionBtn']) {
  const button = $(id);
  if (button) button.addEventListener('click', () => visionDialog.open());
}

$('clinkBtn').addEventListener('click', () => clinkView.open());
const quickClinkBtn = $('quickClinkBtn');
if (quickClinkBtn) quickClinkBtn.addEventListener('click', () => clinkView.open());

if (dailyNudgeText) dailyNudgeText.addEventListener('click', () => entryForm.open());
if (dailyNudgeClose) {
  dailyNudgeClose.addEventListener('click', () => {
    updatePreferences({ dailyNudge: false });
    if (dailyNudge) dailyNudge.hidden = true;
  });
}

if (gamificationToggle) {
  gamificationToggle.checked = loadPreferences().gamification !== false;
  gamificationToggle.addEventListener('change', () => {
    updatePreferences({ gamification: gamificationToggle.checked });
    pendingUnlockNames = [];
    pendingEcho = '';
    renderAllViews({ announce: false });
  });
}

tempFilters.addEventListener('click', (event) => {
  const button = event.target.closest('.chip');
  if (!button) return;
  const nextTemp = button.dataset.temp || 'all';
  if (nextTemp === uiState.temp) return;
  uiState.temp = nextTemp;
  refreshTimeline();
});

searchInput.addEventListener('input', (event) => {
  if (event && event.isComposing) return;
  uiState.query = searchInput.value;
  syncFilterChrome();
  cancelPendingSearch();
  if (!uiState.query.trim()) {
    refreshTimeline();
    return;
  }
  searchTimer = window.setTimeout(() => {
    searchTimer = null;
    refreshTimeline();
  }, SEARCH_DEBOUNCE_MS);
});

searchInput.addEventListener('compositionend', () => {
  uiState.query = searchInput.value;
  syncFilterChrome();
  cancelPendingSearch();
  searchTimer = window.setTimeout(() => {
    searchTimer = null;
    refreshTimeline();
  }, SEARCH_DEBOUNCE_MS);
});

searchInput.addEventListener('search', () => {
  if (searchInput.value !== '') return;
  cancelPendingSearch();
  uiState.query = '';
  refreshTimeline();
});

if (searchClear) {
  searchClear.addEventListener('click', () => {
    cancelPendingSearch();
    uiState.query = '';
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus({ preventScroll: true });
    }
    refreshTimeline();
  });
}

const activeDateClear = $('activeDateClear');
if (activeDateClear) {
  activeDateClear.addEventListener('click', () => {
    uiState.dateKey = '';
    refreshTimeline();
    if (typeof calendarView.setSelectedDay === 'function') calendarView.setSelectedDay('');
    else calendarView.render(store.getRecords(), '');
  });
}

$('clearFilters').addEventListener('click', () => {
  resetFilters();
  renderAllViews({ announce: false });
});

// 时间线中的记录卡片：打开明细弹层
$('timeline').addEventListener('click', (event) => {
  const button = event.target.closest('[data-entry-id]');
  if (!button) return;
  renderer.openOrderDialog(button.dataset.entryId, store.getRecords());
});

const orderDialog = $('orderDialog');
orderDialog.addEventListener('click', (event) => {
  if (event.target === orderDialog) {
    renderer.closeOrderDialog();
    return;
  }
  const closeButton = event.target.closest('[data-close-dialog]');
  if (closeButton) {
    renderer.closeOrderDialog();
    return;
  }
  const copyButton = event.target.closest('[data-copy]');
  if (copyButton) {
    handleCopyButton(copyButton);
    return;
  }
  const editButton = event.target.closest('[data-edit-record]');
  if (editButton) {
    const id = editButton.dataset.editRecord;
    renderer.closeOrderDialog();
    const record = store.getRecord(id);
    if (record) window.setTimeout(() => entryForm.open(record), 60);
    return;
  }
  const deleteButton = event.target.closest('[data-delete-record]');
  if (deleteButton) {
    const id = deleteButton.dataset.deleteRecord;
    const record = store.getRecord(id);
    if (!record) return;
    const ok = window.confirm(`删除「${record.item.name}」这条记录？\n删除后无法恢复，建议先导出备份。`);
    if (!ok) return;
    const result = store.removeRecord(id);
    if (!result || !result.ok) {
      showToast((result && result.error) || '删除失败，请稍后重试');
      return;
    }
    renderer.closeOrderDialog();
    dataPanel.noteLocalRecordsChanged();
    renderAllViews({ announce: true });
    showToast(result.saved ? '已删除这条记录' : '已删除，但本地存储不可用');
  }
});

const entryDialog = $('entryDialog');
entryDialog.addEventListener('click', (event) => {
  if (event.target === entryDialog) entryForm.close();
});

// 所有原生 dialog 关闭后，在没有其他弹层时解除页面滚动锁并归还焦点。
for (const dialog of $$('dialog')) {
  dialog.addEventListener('close', () => {
    if (!document.querySelector('dialog[open]')) {
      document.documentElement.classList.remove('modal-open');
      restoreFocusAfterRender(returnFocusTarget);
    }
  });
}

/* ---------- 导航跳转与底部导航高亮 ----------
 * 手机长页面不用跨几千像素平滑滚动，改用瞬时定位 + 下一帧高亮锁定，杜绝高亮连跳。 */
const mobileTabs = $$('.mobile-tabbar .mobile-tab');
if (mobileTabs.length) {
  const targets = mobileTabs
    .map(link => ({ link, section: document.getElementById(link.dataset.tab || '') }))
    .filter(item => item.section);
  let activeTabKey = 'top';
  let lockedTabKey = '';
  let lockTimer = null;

  function setActiveTab(key) {
    if (key === activeTabKey) return;
    activeTabKey = key;
    for (const link of mobileTabs) {
      if (link.dataset.tab === key) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  function scrollToSection(key) {
    const item = targets.find(entry => entry.link.dataset.tab === key);
    if (!item) return;
    const headerH = document.querySelector('.site-header')?.offsetHeight || 60;
    const top = key === 'top'
      ? 0
      : Math.max(0, item.section.getBoundingClientRect().top + window.scrollY - headerH - 12);
    lockedTabKey = key;
    if (lockTimer !== null) window.clearTimeout(lockTimer);
    window.scrollTo({ top, behavior: 'instant' });
    setActiveTab(key);
    lockTimer = window.setTimeout(() => {
      lockedTabKey = '';
      lockTimer = null;
    }, 700);
  }

  for (const link of mobileTabs) {
    link.addEventListener('click', (event) => {
      const key = link.dataset.tab;
      if (!key) return;
      event.preventDefault();
      try { history.replaceState(null, '', link.getAttribute('href') || '#'); } catch (error) { /* ignore */ }
      scrollToSection(key);
    });
  }

  function updateActiveTab() {
    if (lockedTabKey || document.documentElement.classList.contains('modal-open')) return;
    const headerH = document.querySelector('.site-header')?.offsetHeight || 60;
    const nearBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 24;
    if (nearBottom && targets.length) {
      setActiveTab(targets[targets.length - 1].link.dataset.tab);
      return;
    }
    const probeY = window.scrollY + headerH + Math.min(window.innerHeight * 0.3, 220);
    let current = targets[0];
    for (const item of targets) {
      const top = item.section.getBoundingClientRect().top + window.scrollY;
      if (top <= probeY + 4) current = item;
    }
    if (current) setActiveTab(current.link.dataset.tab);
  }

  let scrollTicking = false;
  window.addEventListener('scroll', () => {
    if (scrollTicking) return;
    scrollTicking = true;
    window.requestAnimationFrame(() => {
      scrollTicking = false;
      updateActiveTab();
    });
  }, { passive: true });
  updateActiveTab();
}

/* 杯子滚出屏幕后暂停蒸汽等动画，减少手机耗电。 */
if ('IntersectionObserver' in window) {
  const heroVisual = $('heroVisual');
  if (heroVisual) {
    const cupObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) heroVisual.classList.toggle('is-offscreen', !entry.isIntersecting);
    }, { rootMargin: '80px' });
    cupObserver.observe(heroVisual);
  }
}

/* 多标签页：appearanceView 自己监听偏好 storage 事件并触发 onChange，这里不重复刷新杯子。 */
window.addEventListener('storage', (event) => {
  if (event.key === 'coffee-diary-preferences-v1') return;
  dataPanel.handleStorageEvent(event);
});

/* ---------- 初始化 ---------- */
renderAllViews({ announce: false });
starterTemplate.checkIncoming();

/* 暴露扩展入口供自动化测试与维护使用；getRecords 返回深拷贝快照避免外部直接改脏内存。 */
window.CoffeeDiary = Object.freeze({
  version: 2,
  store,
  syncService,
  dataPanel,
  cupView,
  calendarView,
  achievementsView,
  appearanceView,
  themeView,
  festivalView,
  starterTemplate,
  shareStudio,
  clinkView,
  entryForm,
  visionDialog,
  getRecords: () => JSON.parse(JSON.stringify(store.getRecords())),
  getState: () => ({ ...uiState })
});
