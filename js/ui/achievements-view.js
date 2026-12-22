/* 咖啡印章成就墙视图
   - 只负责把纯领域结果画到 #achievementsMount 上；只写 DOM 与本地偏好，不碰账本、备份、同步。
   - 「已提示过的印章 ID」存在 preferences 的 seenAchievements：首次静默记为已看，
     之后仅在 announce=true 时对新解锁的印章调用 onUnlocked（最多同时提示 2 枚），
     并立刻把所有已解锁 ID 记为已看，避免重复弹提示或跨标签/重载后重复提示。
   - 隐藏印章锁定中只显示领域层给出的「？？？」与提示语，不读取也不展示真实名称/描述。 */

import { calcAchievements, getNewlyUnlocked } from '../domain/achievements.js';
import { esc, formatMoney } from '../domain/format.js';
import * as preferencesModule from '../services/preferences.js';

const MAX_ANNOUNCE = 2;

/* 每枚已盖下的印章轻微歪一点，更像手盖的；角度固定模式保证多次渲染结果一致。 */
const STAMP_TILTS = [-4, 3, -2.4, 4.2, -3.2, 2.4, -4.4, 2.8, -2.6, 3.6, -3.8, 2.2];

const STATE_LABELS = {
  unlocked: '已盖章',
  locked: '待盖章',
  masked: '隐藏款'
};

/* ---------- 偏好适配（支持注入；任何存储异常都静默降级为内存已看） ---------- */

function resolvePreferencesApi(injected) {
  const source = injected || preferencesModule;
  const pick = (...names) => {
    for (const name of names) {
      if (source && typeof source[name] === 'function') return source[name].bind(source);
      if (source && source.default && typeof source.default[name] === 'function') {
        return source.default[name].bind(source.default);
      }
    }
    return null;
  };
  return {
    load: pick('loadPreferences', 'getPreferences', 'load'),
    update: pick('updatePreferences', 'update'),
    save: pick('savePreferences', 'save')
  };
}

function normalizeSeen(value) {
  const iterable = value instanceof Set ? value : (Array.isArray(value) ? value : []);
  const seen = new Set();
  const out = [];
  for (const raw of iterable) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function readPersistedPreferences(api) {
  if (!api.load) return {};
  try {
    const prefs = api.load();
    return prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
  } catch (error) {
    return {};
  }
}

function persistSeen(api, loadedPrefs, nextSeen) {
  try {
    let outcome;
    if (api.update) outcome = api.update({ seenAchievements: nextSeen });
    else if (api.save) outcome = api.save({ ...loadedPrefs, seenAchievements: nextSeen });
    else return false;
    /* 偏好服务是同步的；若注入的是异步实现，安静吞掉拒绝，不让成就墙渲染失败。 */
    if (outcome && typeof outcome.then === 'function') outcome.then(() => {}, () => {});
    return true;
  } catch (error) {
    return false;
  }
}

/* ---------- 文案与标记 ---------- */

function formatYuan(value) {
  return formatMoney(value).replace(/\.00$/, '');
}

function formatProgress(entry) {
  if (entry.unit === '元') {
    return `¥${formatYuan(entry.current)} / ¥${formatYuan(entry.target)}`;
  }
  return `${entry.current} / ${entry.target} ${entry.unit}`;
}

function glyphLength(text) {
  return Array.from(String(text == null ? '' : text)).length;
}

function renderCard(entry, index, freshIds) {
  const unlocked = Boolean(entry.unlocked);
  const masked = !unlocked && Boolean(entry.hidden);
  const tilt = STAMP_TILTS[index % STAMP_TILTS.length];
  const progressText = formatProgress(entry);
  const percent = Math.max(0, Math.min(100, Math.round((Number(entry.progress) || 0) * 100)));
  const stateLabel = unlocked ? STATE_LABELS.unlocked : (masked ? STATE_LABELS.masked : STATE_LABELS.locked);
  const icon = masked ? '？' : entry.icon;
  const mark = masked ? '？？？' : entry.mark;
  const displayDescription = masked ? entry.hint : entry.description;

  const classes = ['ach-card', unlocked ? 'is-unlocked' : 'is-locked'];
  if (masked) classes.push('is-masked');
  if (freshIds.has(entry.id)) classes.push('is-fresh');

  let ariaLabel;
  if (masked) {
    ariaLabel = `隐藏印章，未解锁。${entry.hint} 进度 ${progressText}。`;
  } else {
    ariaLabel = `${entry.name}，${unlocked ? '已解锁' : '未解锁'}。${entry.description} 进度 ${progressText}。`;
  }

  return `<li class="${classes.join(' ')}" data-ach-id="${esc(entry.id)}" data-state="${unlocked ? 'unlocked' : 'locked'}" data-tier="${esc(entry.tier)}" tabindex="0" aria-label="${esc(ariaLabel)}" style="--ach-tilt:${tilt}deg;--ach-fill:${percent}%">
        <span class="ach-stamp" aria-hidden="true">
          <span class="ach-stamp-glyph${glyphLength(icon) > 1 ? ' is-wide' : ''}">${esc(icon)}</span>
          <span class="ach-stamp-mark">${esc(mark)}</span>
        </span>
        <span class="ach-body">
          <h3 class="ach-name">${esc(entry.name)}</h3>
          <span class="ach-desc${masked ? ' is-hint' : ''}">${esc(displayDescription)}</span>
        </span>
        <span class="ach-foot" aria-hidden="true">
          <span class="ach-state">${esc(stateLabel)}</span>
          <span class="ach-progress">${esc(progressText)}</span>
        </span>
        <span class="ach-bar" aria-hidden="true"><i></i></span>
      </li>`;
}

function buildMarkup(result, freshIds) {
  const { list, unlockedCount, total } = result;
  const percent = total > 0 ? Math.round((unlockedCount / total) * 100) : 0;
  const cards = list.map((entry, index) => renderCard(entry, index, freshIds)).join('\n      ');

  const emptyNote = unlockedCount === 0
    ? `<p class="ach-empty" role="note"><span class="ach-empty-mark" aria-hidden="true">＋</span><span>收藏册还是空白页。先记下第一杯，第一枚印章就会落下来。</span></p>`
    : '';

  return `<section class="ach" aria-labelledby="achTitle">
    <header class="ach-head">
      <div class="ach-heading">
        <p class="ach-kicker">咖啡印章 <span class="ach-kicker-en" lang="en">COFFEE SEALS</span></p>
        <h2 class="ach-title" id="achTitle">盖章收藏册</h2>
        <p class="ach-lede">喝过的每一杯，都会在纸上落一枚印。常回来翻翻。</p>
      </div>
      <div class="ach-tally" role="group" aria-label="印章收集进度">
        <p class="ach-tally-line"><span class="ach-tally-label">已收集</span><strong class="ach-tally-num">${unlockedCount}</strong><span class="ach-tally-total">/ ${total}</span></p>
        <div class="ach-meter" role="progressbar" aria-label="解锁进度" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${unlockedCount}" aria-valuetext="已收集 ${unlockedCount} / ${total} 枚印章"><span style="width:${percent}%"></span></div>
      </div>
    </header>
    ${emptyNote}
    <ul class="ach-grid" aria-label="咖啡印章列表，共 ${total} 枚，已收集 ${unlockedCount} 枚">
      ${cards}
    </ul>
    <p class="ach-footnote">印章由账本实时推算；已看记录只存在这台设备的本地偏好里，不进账本、备份与同步。</p>
  </section>`;
}

/**
 * 创建咖啡印章墙视图。
 * @param {object} options
 * @param {Element} options.mount 挂载容器（#achievementsMount）
 * @param {(newList: Array<object>) => void} [options.onUnlocked] 新解锁提示回调，收到本次应提示的印章（去重，最多 2 枚）
 * @param {object} [options.preferencesApi] 可注入的偏好 API（默认使用 services/preferences.js）
 * @returns {{ render: (records: Array<object>, options?: { announce?: boolean }) => object }}
 */
export function createAchievementsView({ mount, onUnlocked, preferencesApi } = {}) {
  const api = resolvePreferencesApi(preferencesApi);
  /* 本视图实例已见过的 ID：即使本地存储写入失败或多标签页读到旧值，本次会话也不会重复提示。 */
  const memorySeen = new Set();

  function render(records, options = {}) {
    const { announce = true } = options && typeof options === 'object' ? options : {};
    const result = calcAchievements(records);
    if (!mount || typeof mount !== 'object') return result;

    const loadedPrefs = readPersistedPreferences(api);
    const persistedSeen = normalizeSeen(loadedPrefs.seenAchievements);
    const seenUnion = new Set([...persistedSeen, ...memorySeen]);
    const newlyUnlocked = getNewlyUnlocked(seenUnion, result);

    /* 只有显式 announce 才提示；首次渲染由 app 传 announce:false 静默记为已看。 */
    const announced = announce ? newlyUnlocked.slice(0, MAX_ANNOUNCE) : [];
    const freshIds = new Set(announced.map(entry => entry.id));

    mount.innerHTML = buildMarkup(result, freshIds);

    /* 所有当前已解锁的 ID 都并入已看集合（包括超出提示上限、没弹出来的那些）。 */
    const nextSeen = [...seenUnion];
    for (const id of result.unlockedIds) {
      if (!seenUnion.has(id)) {
        seenUnion.add(id);
        nextSeen.push(id);
      }
    }
    for (const id of nextSeen) memorySeen.add(id);
    if (nextSeen.length !== persistedSeen.length) {
      persistSeen(api, loadedPrefs, nextSeen);
    }

    if (announced.length > 0 && typeof onUnlocked === 'function') {
      try {
        onUnlocked(announced);
      } catch (error) {
        /* 提示失败不能影响印章墙与已看记录。 */
      }
    }
    return result;
  }

  return { render };
}

export default createAchievementsView;
