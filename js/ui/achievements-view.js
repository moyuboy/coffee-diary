/* 印章墙视图（「白页墨字 · 一枚朱印」两级结构）
   - 只负责把纯领域结果画到 #achievementsMount 上；只写 DOM 与本地偏好，不碰账本、备份、同步。
   - 「已提示过的印章 ID」存在 preferences 的 seenAchievements：首次静默记为已看，
     之后仅在 announce=true 时对新解锁的印章调用 onUnlocked（最多同时提示 2 枚），
     并立刻把所有已解锁 ID 记为已看。
   - 头部只给「已收集 N / 12」与一行「累计 X 天 · 最长连记 Y 天」，不展示「当前连续」。
   - 只记账开关（preferences.gamification === false）：不渲染印章、不提示、不读不写 seenAchievements，
     只留一行收起提示；render 仍返回 calcAchievements 的完整结果。
   - DOM 契约：#achievementsMount 内恒有 12 个 .ach-card，已解锁带 .is-unlocked；
     已解锁与非隐藏锁定项 data-ach-id 为真实 id，未解锁隐藏项 data-ach-id 用 hidden-1 / hidden-2 占位，
     界面只显示「隐藏印章」与含蓄线索，不泄露真实名称与 id。 */

import { calcAchievements, getNewlyUnlocked } from '../domain/achievements.js';
import { esc, formatMoney } from '../domain/format.js';
import * as preferencesModule from '../services/preferences.js';
import { buildPixelStampSvg } from './pixel-art.js';

const MAX_ANNOUNCE = 2;
const MASKED_NAME = '隐藏印章';
const OFF_TEXT = '印章先收进盒子里了。想盖章的时候，去「手账设置」打开就好。';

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
    if (outcome && typeof outcome.then === 'function') outcome.then(() => {}, () => {});
    return true;
  } catch (error) {
    return false;
  }
}

/* ---------- 文案与渲染 ---------- */

function formatYuan(value) {
  return formatMoney(value).replace(/\.00$/, '');
}

function formatProgress(entry) {
  if (entry.unit === '元') {
    return `¥${formatYuan(entry.current)} / ¥${formatYuan(entry.target)}`;
  }
  return `${entry.current} / ${entry.target} ${entry.unit}`;
}

/* 已收集：warm 保持 64px 双环朱红圆章；像素咖啡屋改用 buildPixelStampSvg 的 8-bit 方章。 */
function renderUnlockedCard(entry, freshIds, isPixel = false) {
  const classes = ['ach-card', 'is-unlocked'];
  if (freshIds.has(entry.id)) classes.push('is-fresh');
  const icon = entry.icon || '印';
  const ariaLabel = `${entry.name}，已解锁。${entry.description}`;
  const stampInner = isPixel
    ? buildPixelStampSvg(icon)
    : `<svg class="ach-stamp-svg" viewBox="0 0 72 72">
          <circle class="ach-stamp-outer" cx="36" cy="36" r="33" fill="none" stroke="currentColor" stroke-width="2.8"/>
          <circle class="ach-stamp-inner" cx="36" cy="36" r="26" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.4 2.2"/>
          <text x="36" y="45" text-anchor="middle" class="ach-stamp-svg-text" fill="currentColor">${esc(icon)}</text>
        </svg>`;
  return `<li class="${classes.join(' ')}" data-ach-id="${esc(entry.id)}" data-state="unlocked" aria-label="${esc(ariaLabel)}">
      <span class="ach-stamp${isPixel ? ' ach-stamp-pixel' : ''}" aria-hidden="true">
        ${stampInner}
      </span>
      <span class="ach-name">${esc(entry.name)}</span>
    </li>`;
}

/* 待解锁：暖白清单卡（序号圆环 + 名称/条件 + 右侧进度与小进度条）。 */
function renderLockedCard(entry, index, domId) {
  const masked = Boolean(entry.hidden);
  const displayName = masked ? MASKED_NAME : entry.name;
  const progressText = formatProgress(entry);
  const detailText = masked ? entry.hint : entry.description;
  const classes = ['ach-card', 'is-locked'];
  if (masked) classes.push('is-masked');
  const ariaLabel = masked
    ? `隐藏印章，未解锁。${entry.hint || ''} 进度 ${progressText}`
    : `${entry.name}，未解锁。${entry.description} 进度 ${progressText}`;
  const seq = String(index + 1).padStart(2, '0');
  const ratio = entry.target > 0 ? Math.max(0, Math.min(100, Math.round((entry.current / entry.target) * 100))) : 0;

  return `<li class="${classes.join(' ')}" data-ach-id="${esc(domId)}" data-state="locked" aria-label="${esc(ariaLabel)}">
      <span class="ach-order" aria-hidden="true"><span>${esc(seq)}</span></span>
      <span class="ach-body">
        <span class="ach-name">${esc(displayName)}</span>
        ${detailText ? `<span class="ach-desc${masked ? ' is-hint' : ''}">${esc(detailText)}</span>` : ''}
      </span>
      <span class="ach-progress-wrap">
        <span class="ach-progress" aria-hidden="true">${esc(progressText)}</span>
        <span class="ach-mini-track" aria-hidden="true"><span class="ach-mini-fill" style="width:${ratio}%"></span></span>
      </span>
    </li>`;
}

function buildMarkup(result, freshIds, isPixel = false) {
  const { list, unlockedCount, total } = result;
  const unlocked = list.filter(entry => entry.unlocked);
  let hiddenCounter = 0;
  const domIdByEntry = new Map();
  for (const entry of list) {
    if (entry.hidden && !entry.unlocked) {
      hiddenCounter += 1;
      domIdByEntry.set(entry, `hidden-${hiddenCounter}`);
    } else {
      domIdByEntry.set(entry, entry.id);
    }
  }

  const unlockedMarkup = unlocked.length > 0
    ? `<div class="ach-group ach-group-unlocked">
        <h3 class="ach-group-title">已收集</h3>
        <ul class="ach-unlocked-grid" aria-label="已收集印章">
          ${unlocked.map(entry => renderUnlockedCard(entry, freshIds, isPixel)).join('\n          ')}
        </ul>
      </div>`
    : '';

  let lockedIndex = 0;
  const lockedCards = list
    .map(entry => (entry.unlocked ? '' : renderLockedCard(entry, lockedIndex++, domIdByEntry.get(entry))))
    .filter(Boolean)
    .join('\n        ');

  const lockedMarkup = lockedCards
    ? `<div class="ach-group ach-group-locked">
        <h3 class="ach-group-title">待解锁</h3>
        <ul class="ach-locked-list" aria-label="待解锁印章">
          ${lockedCards}
        </ul>
      </div>`
    : '';

  const streakLine = buildStreakLine(result.streak);
  const introLine = unlockedCount === 0
    ? '记下的每一杯，都会攒成一枚小小的印章。'
    : unlockedCount >= total
      ? '十二枚都集齐了，这本手账已经很有分量。'
      : `已经集到 ${unlockedCount} 枚，下一枚也快了。`;

  return `<section class="ach" aria-labelledby="achTitle">
    <header class="ach-head${streakLine ? ' has-streak' : ''}">
      <div class="ach-title-block">
        <h2 class="ach-title" id="achTitle">印章收集册</h2>
        <p class="ach-subline">${esc(introLine)}</p>
      </div>
      <span class="ach-tally-line">已收集 <strong class="ach-tally-num">${unlockedCount}</strong><span class="ach-tally-total">/ ${total}</span></span>
    </header>
    ${streakLine}
    ${unlockedMarkup}
    ${lockedMarkup}
  </section>`;
}

/* 累计 + 最长连记一行（12px 弱墨）；没有记录日时不显示，也不展示「当前连续」这类制造压力的口径。 */
function buildStreakLine(streak) {
  const totalDays = Number(streak && streak.totalDays);
  const longestStreak = Number(streak && streak.longestStreak);
  if (!Number.isFinite(totalDays) || totalDays <= 0) return '';
  const longest = Number.isFinite(longestStreak) && longestStreak > 0 ? longestStreak : 0;
  return `<p class="ach-streak-line">账本里留下了 ${esc(totalDays)} 天的记录，最长连着记了 ${esc(longest)} 天</p>`;
}

/* 只记账开关关闭时：一行收起提示，不渲染任何印章，不带图标、动效与按钮。 */
function buildOffMarkup() {
  return `<section class="ach ach-off-wrap">
    <p class="ach-off">${esc(OFF_TEXT)}</p>
  </section>`;
}

/**
 * 创建印章墙视图。
 * @param {object} options
 * @param {Element} options.mount 挂载容器（#achievementsMount）
 * @param {(newList: Array<object>) => void} [options.onUnlocked] 新解锁提示回调，收到本次应提示的印章（去重，最多 2 枚）
 * @param {object} [options.preferencesApi] 可注入的偏好 API（默认使用 services/preferences.js）
 * @returns {{ render: (records: Array<object>, options?: { announce?: boolean }) => object }}
 */
export function createAchievementsView({ mount, onUnlocked, preferencesApi } = {}) {
  const api = resolvePreferencesApi(preferencesApi);
  const memorySeen = new Set();

  function render(records, options = {}) {
    const { announce = true } = options && typeof options === 'object' ? options : {};
    const result = calcAchievements(records);
    if (!mount || typeof mount !== 'object') return result;

    const loadedPrefs = readPersistedPreferences(api);
    /* 主题只影响已解锁印章的画法，不改变解锁、已看记录或提示逻辑。 */
    const isPixel = loadedPrefs.theme === 'pixel';

    /* 只记账开关关闭：不渲染印章、不提示、不读不写 seenAchievements（关闭期间解锁的印章重新打开后不集中补弹）。 */
    if (loadedPrefs.gamification === false) {
      mount.innerHTML = buildOffMarkup();
      return result;
    }

    const persistedSeen = normalizeSeen(loadedPrefs.seenAchievements);
    const seenUnion = new Set([...persistedSeen, ...memorySeen]);
    const newlyUnlocked = getNewlyUnlocked(seenUnion, result);

    const announced = announce ? newlyUnlocked.slice(0, MAX_ANNOUNCE) : [];
    const freshIds = new Set(announced.map(entry => entry.id));

    mount.innerHTML = buildMarkup(result, freshIds, isPixel);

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
