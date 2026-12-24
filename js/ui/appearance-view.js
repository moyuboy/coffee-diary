/* 外观设置视图：四季点缀色偏好 + 「杯子插画随温度与品类变化」开关。
   - 绑定 #seasonSelect（auto/spring/summer/autumn/winter）与 #cupVisualToggle（默认勾选）。
   - 读写一律走注入的偏好函数或 services/preferences.js；UI 层绝不直接访问 window.localStorage。
   - apply() 只改 html[data-season]、<meta name="theme-color">（恒为 #F5F4F1）与控件选中态。
   - 存储不可用（隐私模式 / setItem 静默失败）时以内存 state 为主：用 lastLocalCommit 标记最近一次本地提交，
     后续 refresh() 若发现持久化值与 lastLocalCommit 不一致，说明尚未落盘，保留内存值不回退默认值。 */
import {
  SEASONS, SEASON_OPTIONS,
  normalizeSeasonPreference, resolveSeason
} from '../domain/appearance.js';
import { PREFERENCES_STORAGE_KEY, loadPreferences, updatePreferences } from '../services/preferences.js';

const DEFAULT_AUTO_LABEL = '自动（随月份）';

function resolveElement(candidate, doc, fallbackId) {
  if (candidate === null) return null;
  if (typeof candidate === 'string') {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return candidate.startsWith('#') || /[.\s\[:]/.test(candidate)
      ? doc.querySelector(candidate)
      : (typeof doc.getElementById === 'function' ? doc.getElementById(candidate) : doc.querySelector(`#${candidate}`));
  }
  if (candidate && typeof candidate === 'object') return candidate;
  if (doc && typeof doc.getElementById === 'function') return doc.getElementById(fallbackId);
  return null;
}

/**
 * 创建外观设置视图。
 * @param {object} [options]
 * @param {HTMLSelectElement|string|null} [options.selectEl] 季节下拉框；省略时取 document 的 #seasonSelect
 * @param {HTMLInputElement|HTMLElement|string|null} [options.toggleEl] 杯子插画开关；省略时取 document 的 #cupVisualToggle
 * @param {(change: object) => void} [options.onChange] 用户改季节/开关后调用，参数含 { season, preference, cupVisual, label, themeColor, source }
 * @param {Document} [options.documentRef=document] 可注入的 document
 * @param {HTMLMetaElement|string} [options.metaThemeColor] 可注入的 theme-color meta
 * @param {Date|number|string|(() => Date)} [options.now] 可注入时钟（测试跨季用）
 * @param {{ get: Function, update?: Function }} [options.preferences] 可注入的偏好仓库（测试用）
 * @param {() => object} [options.getPreferences] 可注入的读取函数
 * @param {(patch: object) => object} [options.updatePreferences] 可注入的局部更新函数
 * @param {(prefs: object) => object} [options.savePreferences] 可注入的整体保存函数（无 update 时使用）
 * @returns {{ init(): object, apply(): object, refresh(): object, getResolvedSeason(): string, getPreference(): string,
 *            getState(): object, getPreferences(): { season: string, cupVisual: boolean }, setSeason(value: string): object, setCupVisual(value: boolean): object, destroy(): void }}
 */
export function createAppearanceView(options = {}) {
  const doc = options.documentRef !== undefined
    ? options.documentRef
    : (typeof document !== 'undefined' ? document : null);
  const selectEl = resolveElement(options.selectEl, doc, 'seasonSelect');
  const toggleEl = resolveElement(options.toggleEl, doc, 'cupVisualToggle');
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  const metaOption = options.metaThemeColor;
  const nowOption = options.now;
  const prefsStore = options.preferences && typeof options.preferences === 'object' ? options.preferences : null;
  const getPrefsOption = typeof options.getPreferences === 'function'
    ? options.getPreferences
    : (prefsStore && typeof prefsStore.get === 'function' ? prefsStore.get.bind(prefsStore) : null);
  const updatePrefsOption = typeof options.updatePreferences === 'function'
    ? options.updatePreferences
    : (prefsStore && typeof prefsStore.update === 'function' ? prefsStore.update.bind(prefsStore) : null);
  const savePrefsOption = typeof options.savePreferences === 'function' ? options.savePreferences : null;
  let destroyed = false;

  /* 找出真正承载选中态的 checkbox：可能是 #cupVisualToggle 本身，也可能是其内部 input。 */
  const toggleInput = (() => {
    if (!toggleEl) return null;
    const tag = String(toggleEl.tagName || '').toUpperCase();
    if (tag === 'INPUT') return toggleEl;
    if (typeof toggleEl.querySelector === 'function') return toggleEl.querySelector('input[type="checkbox"]');
    return null;
  })();

  let state = { season: 'auto', cupVisual: true };
  let lastLocalCommit = null;

  function currentNow() {
    if (typeof nowOption === 'function') {
      try { return nowOption(); } catch (error) { return new Date(); }
    }
    return nowOption === undefined || nowOption === null ? new Date() : nowOption;
  }

  function normalize(raw) {
    const value = raw && typeof raw === 'object' ? raw : {};
    return {
      season: normalizeSeasonPreference(value.season),
      cupVisual: value.cupVisual !== false
    };
  }

  function loadFromSource() {
    try {
      const raw = getPrefsOption ? getPrefsOption() : loadPreferences();
      return raw && typeof raw === 'object' ? { ...raw } : {};
    } catch (error) {
      return {};
    }
  }

  function readMetaElement() {
    if (metaOption && typeof metaOption === 'object' && typeof metaOption.setAttribute === 'function') return metaOption;
    if (!doc || typeof doc.querySelector !== 'function') return null;
    if (typeof metaOption === 'string') {
      const given = doc.querySelector(metaOption);
      if (given) return given;
    }
    let meta = doc.querySelector('meta[name="theme-color"]');
    if (!meta && typeof doc.createElement === 'function' && doc.head && typeof doc.head.appendChild === 'function') {
      meta = doc.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      meta.setAttribute('content', '#F5F4F1');
      doc.head.appendChild(meta);
    }
    return meta;
  }

  /* 补齐「自动（随月份）+ 春/夏/秋/冬」选项，并统一非 auto 选项文案（防止 index.html 残留旧「春樱/夏冰蓝」）。 */
  function ensureSeasonOptions() {
    if (!selectEl) return;
    const tag = String(selectEl.tagName || '').toUpperCase();
    if (tag !== 'SELECT') return;
    const canCreate = doc && typeof doc.createElement === 'function' && typeof selectEl.appendChild === 'function';
    const existing = new Map();
    const currentOptions = selectEl.options
      ? Array.from(selectEl.options)
      : (typeof selectEl.querySelectorAll === 'function' ? Array.from(selectEl.querySelectorAll('option')) : []);
    for (const option of currentOptions) existing.set(String(option.value), option);

    for (const item of SEASON_OPTIONS) {
      let option = existing.get(item.value);
      if (!option && canCreate) {
        option = doc.createElement('option');
        option.value = item.value;
        selectEl.appendChild(option);
        existing.set(item.value, option);
      }
      if (option) {
        option.textContent = item.value === 'auto' ? DEFAULT_AUTO_LABEL : item.label;
      }
    }
  }

  function syncControls() {
    ensureSeasonOptions();
    if (selectEl) {
      const tag = String(selectEl.tagName || '').toUpperCase();
      if (tag === 'SELECT' || 'value' in selectEl) {
        try { selectEl.value = state.season; } catch (error) { /* 只读/自定义控件忽略 */ }
        if ('value' in selectEl && selectEl.value !== state.season) {
          try { selectEl.value = 'auto'; } catch (error) { /* 忽略 */ }
        }
      }
      if (tag === 'SELECT') {
        const opts = selectEl.options
          ? Array.from(selectEl.options)
          : (typeof selectEl.querySelectorAll === 'function' ? Array.from(selectEl.querySelectorAll('option')) : []);
        const autoOpt = opts.find(o => String(o.value) === 'auto');
        if (autoOpt) {
          const currentLabel = SEASONS[getResolvedSeason()].label;
          autoOpt.textContent = state.season === 'auto'
            ? `自动（当前：${currentLabel}）`
            : DEFAULT_AUTO_LABEL;
        }
      }
      const seasonNoteEl = doc && typeof doc.getElementById === 'function' ? doc.getElementById('seasonNote') : null;
      if (seasonNoteEl) {
        seasonNoteEl.textContent = SEASONS[getResolvedSeason()]?.tagline || '';
      }
      if (typeof selectEl.setAttribute === 'function') selectEl.setAttribute('data-season-preference', state.season);
    }
    if (toggleInput) {
      try { toggleInput.checked = state.cupVisual; } catch (error) { /* 忽略 */ }
      if (toggleEl !== toggleInput && typeof toggleEl.setAttribute === 'function') {
        toggleEl.setAttribute('data-checked', state.cupVisual ? 'true' : 'false');
      }
    } else if (toggleEl) {
      if (typeof toggleEl.setAttribute === 'function') toggleEl.setAttribute('aria-checked', state.cupVisual ? 'true' : 'false');
      if (toggleEl.classList) toggleEl.classList.toggle('is-on', state.cupVisual);
      if (typeof toggleEl.checked === 'boolean') toggleEl.checked = state.cupVisual;
    }
  }

  function computeState() {
    const seasonKey = resolveSeason(state.season, currentNow());
    const meta = SEASONS[seasonKey];
    return {
      preference: state.season,
      season: seasonKey,
      label: meta.label,
      themeColor: meta.themeColor,
      cupVisual: state.cupVisual
    };
  }

  /* 把当前偏好落到 DOM：html[data-season] + meta[name=theme-color] + 控件选中态。 */
  function apply() {
    const snapshot = computeState();
    const rootEl = doc && doc.documentElement;
    if (rootEl && typeof rootEl.setAttribute === 'function') {
      rootEl.setAttribute('data-season', snapshot.season);
    }
    const metaEl = readMetaElement();
    if (metaEl) metaEl.setAttribute('content', snapshot.themeColor);
    syncControls();
    return snapshot;
  }

  function writePrefs(stored, patch, merged) {
    try {
      if (updatePrefsOption) { updatePrefsOption(patch); return; }
      if (savePrefsOption) { savePrefsOption(merged); return; }
      if (typeof updatePreferences === 'function') { updatePreferences(patch); return; }
    } catch (error) { /* 存储不可写：保留内存态，不打断交互 */ }
  }

  function commit(patch, source) {
    const previous = { ...state };
    const stored = loadFromSource();
    /* season 与 cupVisual 以当前内存 state 为底合并，避免存储不可读/不可写时另一字段回退默认。 */
    const merged = { ...stored, season: state.season, cupVisual: state.cupVisual, ...patch };
    state = normalize(merged);
    writePrefs(stored, patch, { ...merged, season: state.season, cupVisual: state.cupVisual });
    lastLocalCommit = { ...state };
    const snapshot = apply();
    const change = { ...snapshot, source };
    if (onChange) onChange(change);
    return {
      ...change,
      previousPreference: previous.season,
      previousResolved: resolveSeason(previous.season, currentNow()),
      changed: previous.season !== state.season || previous.cupVisual !== state.cupVisual
    };
  }

  function handleSeasonChange(event) {
    const target = event && event.target && 'value' in event.target ? event.target : selectEl;
    const raw = target && 'value' in target ? target.value : '';
    const next = normalizeSeasonPreference(raw);
    if (next === state.season) {
      apply();
      return;
    }
    commit({ season: next }, 'season');
  }

  function handleToggleChange() {
    const next = toggleInput ? Boolean(toggleInput.checked) : !state.cupVisual;
    if (next === state.cupVisual) {
      apply();
      return;
    }
    commit({ cupVisual: next }, 'cupVisual');
  }

  function handleCustomToggleClick() {
    commit({ cupVisual: !state.cupVisual }, 'cupVisual');
  }

  function handleCustomToggleKeydown(event) {
    if (!event || (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar')) return;
    event.preventDefault();
    handleCustomToggleClick();
  }

  const listeners = [];
  function listen(el, type, handler) {
    if (!el || typeof el.addEventListener !== 'function') return;
    el.addEventListener(type, handler);
    listeners.push([el, type, handler]);
  }

  /* 多标签页：另一页真的写入了偏好 key（event.newValue 非空）时，说明外部已有持久化版本，清内存覆盖标记并重读。
     event.key === null（clear）或 newValue 为空时不轻易覆盖本页尚未落盘的内存态（仅在没有 lastLocalCommit 时重读）。 */
  const windowScope = typeof window !== 'undefined' ? window : null;
  function handleStorageEvent(event) {
    if (destroyed || !event) return;
    if (event.key !== null && event.key !== PREFERENCES_STORAGE_KEY) return;
    const isRealExternalWrite = event.key === PREFERENCES_STORAGE_KEY && event.newValue != null && event.newValue !== '';
    if (isRealExternalWrite) {
      lastLocalCommit = null;
    } else if (lastLocalCommit) {
      return;
    }
    const before = `${state.season}|${state.cupVisual}`;
    const snapshot = refresh();
    const after = `${state.season}|${state.cupVisual}`;
    if (after !== before && onChange) onChange({ ...snapshot, source: 'storage', changed: true });
  }
  if (windowScope && typeof windowScope.addEventListener === 'function') {
    windowScope.addEventListener('storage', handleStorageEvent);
    listeners.push([windowScope, 'storage', handleStorageEvent]);
  }

  function init() {
    if (destroyed) return computeState();
    ensureSeasonOptions();
    state = normalize(loadFromSource());
    lastLocalCommit = null;
    return apply();
  }

  /* refresh()：外部改过偏好后重新读取并应用；若上次本地提交尚未落盘（隐私模式/写失败），保留内存态。 */
  function refresh() {
    if (destroyed) return computeState();
    const loaded = normalize(loadFromSource());
    if (lastLocalCommit) {
      const persistedMatches = loaded.season === lastLocalCommit.season && loaded.cupVisual === lastLocalCommit.cupVisual;
      if (persistedMatches) {
        lastLocalCommit = null;
        state = loaded;
      }
      // 不一致且 lastLocalCommit 非空：说明写不进去，保留内存 state 不回退。
    } else {
      state = loaded;
    }
    return apply();
  }

  function setSeason(value) {
    const next = normalizeSeasonPreference(value);
    if (next === state.season) return apply();
    return commit({ season: next }, 'api');
  }

  function setCupVisual(value) {
    const next = value !== false;
    if (next === state.cupVisual) return apply();
    return commit({ cupVisual: next }, 'api');
  }

  function getResolvedSeason() {
    return resolveSeason(state.season, currentNow());
  }

  function getPreference() {
    return state.season;
  }

  function getState() {
    return computeState();
  }

  function getPreferences() {
    return { season: state.season, cupVisual: state.cupVisual };
  }

  function destroy() {
    destroyed = true;
    for (const [el, type, handler] of listeners.splice(0)) {
      try { el.removeEventListener(type, handler); } catch (error) { /* 忽略 */ }
    }
  }

  /* 构造时即绑定控件、补齐选项并应用首次季节；构造阶段不调用 onChange。 */
  ensureSeasonOptions();
  state = normalize(loadFromSource());
  apply();
  listen(selectEl, 'change', handleSeasonChange);
  if (toggleInput) {
    listen(toggleInput, 'change', handleToggleChange);
  } else if (toggleEl) {
    listen(toggleEl, 'click', handleCustomToggleClick);
    const tag = String(toggleEl.tagName || '').toUpperCase();
    if (tag !== 'BUTTON' && tag !== 'INPUT') listen(toggleEl, 'keydown', handleCustomToggleKeydown);
  }

  return {
    init,
    apply,
    refresh,
    getResolvedSeason,
    getPreference,
    getState,
    getPreferences,
    setSeason,
    setCupVisual,
    destroy
  };
}

export default createAppearanceView;
