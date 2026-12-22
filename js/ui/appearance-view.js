/* 外观设置视图：四季纸偏好 + 「让杯子随咖啡变化」开关。
   - 绑定 #seasonSelect（auto/spring/summer/autumn/winter）与 #cupVisualToggle（默认勾选）。
   - 读取/写入走 services/preferences.js 的本地偏好（独立 key，不进账本/备份/同步）。
   - apply() 只改 html[data-season] 与 <meta name="theme-color">；自动季节按当前北京时间解析。
   - 存储不可用时保留内存态，当前会话照常切换，不抛错。 */
import {
  SEASONS, SEASON_KEYS, SEASON_OPTIONS,
  normalizeSeasonPreference, resolveSeason
} from '../domain/appearance.js';
import { PREFERENCES_STORAGE_KEY, loadPreferences, updatePreferences } from '../services/preferences.js';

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

function probeLocalStorage() {
  try {
    const scope = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
    const storage = scope && scope.localStorage;
    if (!storage || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') return false;
    const probe = '__coffee_diary_preferences_probe__';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * 创建外观设置视图。
 * @param {object} [options]
 * @param {HTMLSelectElement|string|null} [options.selectEl] 季节下拉框；省略时取 document 的 #seasonSelect
 * @param {HTMLInputElement|HTMLElement|string|null} [options.toggleEl] 杯子动态开关；省略时取 document 的 #cupVisualToggle
 * @param {(change: object) => void} [options.onChange] 用户改季节/开关后调用，参数为 { season, preference, cupVisual, label, themeColor, source }
 * @param {Document} [options.documentRef=document] 可注入的 document
 * @param {HTMLMetaElement|string} [options.metaThemeColor] 可注入的 theme-color meta（缺省自动查找/创建）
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
  const injectedPrefs = Boolean(getPrefsOption || updatePrefsOption || savePrefsOption);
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

  function storageUsable() {
    if (injectedPrefs) return true;
    return probeLocalStorage();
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
      meta.setAttribute('content', SEASONS.spring.themeColor);
      doc.head.appendChild(meta);
    }
    return meta;
  }

  /* 下拉框为空时补齐「自动 + 四季」选项；已有选项时只补缺失项，不覆盖 lead 写好的文案。 */
  function ensureSeasonOptions() {
    if (!selectEl) return;
    const tag = String(selectEl.tagName || '').toUpperCase();
    if (tag !== 'SELECT' || typeof doc.createElement !== 'function' || !selectEl.appendChild) return;
    const existing = new Set();
    const options = selectEl.options ? Array.from(selectEl.options) : Array.from(selectEl.querySelectorAll ? selectEl.querySelectorAll('option') : []);
    for (const option of options) existing.add(String(option.value));
    if (options.length === 0) {
      for (const item of SEASON_OPTIONS) {
        const option = doc.createElement('option');
        option.value = item.value;
        option.textContent = item.label;
        selectEl.appendChild(option);
      }
      return;
    }
    for (const item of SEASON_OPTIONS) {
      if (existing.has(item.value)) continue;
      const option = doc.createElement('option');
      option.value = item.value;
      option.textContent = item.label;
      selectEl.appendChild(option);
    }
  }

  function syncControls() {
    if (selectEl) {
      const tag = String(selectEl.tagName || '').toUpperCase();
      if (tag === 'SELECT' || 'value' in selectEl) {
        try { selectEl.value = state.season; } catch (error) { /* 只读/自定义控件忽略 */ }
        // 个别自定义控件不接受任意 value：回退到 auto 保证显示与状态一致。
        if ('value' in selectEl && selectEl.value !== state.season) {
          try { selectEl.value = 'auto'; } catch (error) { /* 忽略 */ }
        }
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
    if (rootEl) {
      if (rootEl.dataset) rootEl.dataset.season = snapshot.season;
      if (typeof rootEl.setAttribute === 'function') rootEl.setAttribute('data-season', snapshot.season);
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
      if (typeof loadPreferences === 'function') { /* 无写入通道：仅内存态 */ }
    } catch (error) { /* 存储不可写：保留内存态，不打断交互 */ }
  }

  function commit(patch, source) {
    const previous = { ...state };
    const stored = loadFromSource();
    const merged = { ...stored, season: state.season, cupVisual: state.cupVisual, ...patch };
    state = normalize(merged);
    writePrefs(stored, patch, { ...merged, season: state.season, cupVisual: state.cupVisual });
    const snapshot = apply();
    const change = { ...snapshot, source };
    if (onChange) onChange(change);
    return { ...change, previousPreference: previous.season, previousResolved: resolveSeason(previous.season, currentNow()), changed: previous.season !== state.season || previous.cupVisual !== state.cupVisual };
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
    const next = !state.cupVisual;
    commit({ cupVisual: next }, 'cupVisual');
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

  /* 多标签页：另一页改了季节/开关时，偏好 key 的 storage 事件会在本页触发。
     视图自己重读偏好并重新 apply（data-season / theme-color / 控件），有变化再通知组合根刷新杯子。 */
  const windowScope = typeof window !== 'undefined' ? window : null;
  function handleStorageEvent(event) {
    if (destroyed || !event) return;
    if (event.key !== null && event.key !== PREFERENCES_STORAGE_KEY) return;
    const before = `${state.season}|${state.cupVisual}`;
    const snapshot = refresh();
    const after = `${state.season}|${state.cupVisual}`;
    if (after !== before && onChange) onChange({ ...snapshot, source: 'storage', changed: true });
  }
  if (windowScope && typeof windowScope.addEventListener === 'function') {
    windowScope.addEventListener('storage', handleStorageEvent);
    listeners.push([windowScope, 'storage', handleStorageEvent]);
  }

  /* init() 可重复调用：重新同步偏好来源与控件、应用季节；不会触发 onChange。 */
  function init() {
    if (destroyed) return computeState();
    ensureSeasonOptions();
    state = normalize(loadFromSource());
    return apply();
  }

  /* refresh()：外部（其它标签页/数据面板）改过偏好后重新读取并应用；存储不可用时保持内存态。 */
  function refresh() {
    if (destroyed) return computeState();
    if (storageUsable()) state = normalize(loadFromSource());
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

  /* 只含本视图负责的两个偏好字段（会反映存储不可用时的内存态）。
     cup-view 的 getPreferences 可写成 () => ({ ...loadPreferences(), ...appearance.getPreferences() })，
     这样即使 localStorage 被禁用，切换「让杯子随咖啡变化」也能立刻作用到首页杯子。 */
  function getPreferences() {
    return { season: state.season, cupVisual: state.cupVisual };
  }

  function destroy() {
    destroyed = true;
    for (const [el, type, handler] of listeners.splice(0)) {
      try { el.removeEventListener(type, handler); } catch (error) { /* 忽略 */ }
    }
  }

  /* 构造时即绑定控件、补齐选项并应用首次季节，避免 lead 忘记调用 init() 时页面停在无主题状态。
     注意：构造阶段不调用 onChange，便于组合根先建好所有视图。 */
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
