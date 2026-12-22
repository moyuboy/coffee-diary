/* 一杯志 · 组合根
 * 这里只做依赖装配、共享 UI 状态和跨模块事件接线；
 * 业务规则在 domain/，存储与外部 I/O 在 services/，DOM 视图在 ui/。
 */
import { $, $$, showToast, copyToClipboard } from './ui/dom.js';
import { sortRecords } from './domain/format.js';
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

const store = createStorageService();
const syncService = createSyncService({ storage: store.storage ?? null });
/* 只初始化一次；旧版自动保存的同步 Token 会在启动时迁入会话内存并从 localStorage 移出。 */
syncService.initConfig();

const uiState = { temp: 'all', query: '', dateKey: '' };
const searchInput = $('searchInput');
const searchClear = $('searchClear');
const tempFilters = $('tempFilters');
const activeDateBar = $('activeDateBar');
const activeDateText = $('activeDateText');
let searchTimer = null;

/* 记录保存后，entry-form / vision-dialog / data-panel 都会调用各自的通知函数。
   把“新解锁印章”并入同一次提示，避免连续 toast 互相覆盖。 */
let pendingUnlockNames = [];
let unlockToastTimer = null;
let cupView = null;

function flushUnlockToast() {
  if (!pendingUnlockNames.length) return;
  const names = pendingUnlockNames.splice(0);
  if (unlockToastTimer !== null) {
    window.clearTimeout(unlockToastTimer);
    unlockToastTimer = null;
  }
  showToast(`新印章已盖下：${names.map(name => `「${name}」`).join('、')}`);
}

function notifyWithUnlocks(message) {
  if (unlockToastTimer !== null) {
    window.clearTimeout(unlockToastTimer);
    unlockToastTimer = null;
  }
  const names = pendingUnlockNames.splice(0);
  const suffix = names.length ? ` · 新印章：${names.map(name => `「${name}」`).join('、')}` : '';
  showToast(`${message}${suffix}`);
}

function handleUnlocked(list) {
  const names = (Array.isArray(list) ? list : []).map(item => item && item.name).filter(Boolean);
  if (!names.length) return;
  pendingUnlockNames.push(...names);
  if (unlockToastTimer === null) {
    /* 如果宿主紧接着会调用 notifyWithUnlocks，则会取消这个兜底定时器并合并文案。 */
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
  onChange: () => {
    if (cupView) cupView.refresh();
  }
});

cupView = createCupView({ container: $('heroVisual') });

const calendarView = createCalendarView({
  mount: $('calendarMount'),
  onSelectDay: (dateKey) => {
    if (!dateKey) return;
    uiState.dateKey = uiState.dateKey === dateKey ? '' : dateKey;
    refreshTimeline();
    calendarView.render(store.getRecords(), uiState.dateKey || '');
    /* 月历现在在时间线下方：选中某天自动回到筛选条/时间线，避免点了却看不到结果。 */
    if (uiState.dateKey && window.innerWidth <= 760) {
      const bar = $('activeDateBar') || $('recordFilters');
      if (bar) {
        const targetKey = uiState.dateKey;
        window.setTimeout(() => {
          if (uiState.dateKey === targetKey) {
            const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            bar.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
          }
        }, 40);
      }
    }
  }
});
/* 切换月历展示月份时清掉跨月选中日，避免时间线仍被筛选而月历里看不到选中提示。 */
$('calendarMount').addEventListener('click', (event) => {
  const action = event.target.closest('[data-action]');
  if (!action || !uiState.dateKey) return;
  if (!['prev-month', 'next-month', 'current-month', 'latest-month'].includes(action.dataset.action)) return;
  uiState.dateKey = '';
  refreshTimeline();
});

const achievementsView = createAchievementsView({
  mount: $('achievementsMount'),
  onUnlocked: handleUnlocked
});

const clinkView = createClinkView({
  dialog: $('clinkDialog'),
  panel: $('clinkPanel'),
  getRecords: () => store.getRecords()
});

const entryForm = createEntryForm({
  storage: store,
  notify: notifyWithUnlocks,
  onSaved: () => {
    resetFilters();
    dataPanel.noteLocalRecordsChanged();
    renderAllViews({ announce: true });
  }
});

const visionDialog = createVisionDialog({
  store,
  showToast: notifyWithUnlocks,
  onSaved: () => {
    resetFilters();
    dataPanel.noteLocalRecordsChanged();
    renderAllViews({ announce: true });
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
    resetFilters();
    renderAllViews({ announce: true });
  }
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
  renderer.updateFiltersUI(records, uiState);
  renderer.renderTimeline(sortedDesc, seqMap, uiState);
  syncFilterChrome();
}

/* 搜索清空按钮与日期筛选提示条独立于 #timeline 渲染，保持键盘/读屏可达。 */
function syncFilterChrome() {
  if (searchClear && searchInput) searchClear.hidden = searchInput.value.length === 0;
  if (!activeDateBar || !activeDateText) return;
  const hasDay = Boolean(uiState.dateKey);
  activeDateBar.hidden = !hasDay;
  if (hasDay) {
    const [, month, day] = uiState.dateKey.split('-').map(Number);
    activeDateText.textContent = `只看 ${month} 月 ${day} 日的记录`;
  } else {
    activeDateText.textContent = '';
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
  dataPanel.updateDataStatus();
  syncFilterChrome();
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

/* 软键盘弹出时把正在编辑的输入框滚进可视区，避免底部 sticky 操作栏或键盘挡住。 */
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
      const rect = active.getBoundingClientRect();
      const vvTop = window.visualViewport.offsetTop;
      const vvBottom = vvTop + window.visualViewport.height;
      const safeBottom = vvBottom - 76;
      if (rect.bottom > safeBottom || rect.top < vvTop + 68) {
        const offset = rect.top - (vvTop + 92);
        const panel = dialog.querySelector('.entry-form, .dialog-panel, .vision-panel, .clink-panel');
        if (panel) panel.scrollTop += offset;
        else window.scrollBy({ top: offset });
      }
    });
  };
  window.visualViewport.addEventListener('resize', onViewportChange);
}

let returnFocusTarget = null;
document.addEventListener('click', (event) => {
  const trigger = event.target && event.target.closest
    ? event.target.closest('#addRecordBtn, #visionBtn, #heroVisionBtn, #openSyncBtn, #clinkBtn, #emptyAddBtn, #emptyVisionBtn')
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

tempFilters.addEventListener('click', (event) => {
  const button = event.target.closest('.chip');
  if (!button) return;
  uiState.temp = button.dataset.temp || 'all';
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
    calendarView.render(store.getRecords(), '');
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

// 所有原生 dialog 关闭后，在没有其他弹层时解除页面滚动锁。
for (const dialog of $$('dialog')) {
  dialog.addEventListener('close', () => {
    if (!document.querySelector('dialog[open]')) {
      document.documentElement.classList.remove('modal-open');
      restoreFocusAfterRender(returnFocusTarget);
    }
  });
}

/* ---------- 手机底部导航与离屏动画 ---------- */

const mobileTabs = $$('.mobile-tabbar .mobile-tab');
if (mobileTabs.length) {
  const targets = mobileTabs
    .map(link => ({ link, section: document.getElementById(link.dataset.tab || '') }))
    .filter(item => item.section);
  let activeTabKey = 'top';

  function setActiveTab(key) {
    if (key === activeTabKey) return;
    activeTabKey = key;
    for (const link of mobileTabs) {
      if (link.dataset.tab === key) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  function updateActiveTab() {
    if (!document.documentElement.classList.contains('modal-open')) {
      const headerH = document.querySelector('.site-header')?.offsetHeight || 60;
      const nearBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 24;
      if (nearBottom && targets.length) {
        const lastTarget = targets[targets.length - 1];
        setActiveTab(lastTarget.link.dataset.tab);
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
  }

  for (const link of mobileTabs) {
    link.addEventListener('click', () => {
      if (link.dataset.tab) setActiveTab(link.dataset.tab);
    });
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

/* 杯子滚出屏幕后暂停蒸汽/印章/星月动画，减少手机 GPU 耗电。 */
if ('IntersectionObserver' in window) {
  const heroVisual = $('heroVisual');
  if (heroVisual) {
    const cupObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        heroVisual.classList.toggle('is-offscreen', !entry.isIntersecting);
      }
    }, { rootMargin: '80px' });
    cupObserver.observe(heroVisual);
  }
}

// 多标签页：账本或行为偏好更新时，data-panel 负责账本重载并通知 app 重绘；偏好由视图自身读取。
window.addEventListener('storage', (event) => {
  if (event.key === 'coffee-diary-preferences-v1') {
    if (typeof appearanceView.refresh === 'function') appearanceView.refresh();
    if (cupView) cupView.refresh();
    return;
  }
  dataPanel.handleStorageEvent(event);
});

/* ---------- 初始化 ---------- */
renderAllViews({ announce: false });

/* 暴露只读调试/扩展入口，供测试和以后维护使用（不属于业务存储接口）。 */
window.CoffeeDiary = Object.freeze({
  version: 2,
  store,
  syncService,
  dataPanel,
  renderer,
  cupView,
  calendarView,
  achievementsView,
  appearanceView,
  clinkView,
  entryForm,
  visionDialog,
  getRecords: () => store.getRecords(),
  getState: () => ({ ...uiState })
});
