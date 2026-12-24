/* 节令限定彩蛋 · 纯规则层。
   不碰页面节点、本地存储与网络；所有函数确定性、无副作用、不修改入参（只读取入参与系统时钟）。
   API：
     FESTIVALS                         冻结的节令节点列表（按下文顺序）
     FESTIVAL_MOTIFS                   冻结的 motif id 列表
     getActiveFestival(now)            按北京时间自然日命中的节点或 null（日期表节点优先）
     getFestivalById(id)               节点或 null
     formatFestivalDate(node, now)     展示用公历短标签（不写农历，避免换算争议）
     getFestivalDateLabel              同 formatFestivalDate
     normalizeFestivalSeen(value)      清洗为去重、≤24 条的字符串数组（返回新数组）
     markFestivalSeen(seen, id)        追加一个已知节令 id（返回新数组）
     getMotifSvg(motifId)              确定性内联 SVG 字符串，无外链、无 emoji
   日期口径：
     - monthsDays: [[月, 日], ...] 为公历锚点；windowDays 为每个锚点前后各放宽的自然日数
       （默认 0）。跨年由「锚点年前后各一年」的自然日序号比较处理，12/31–1/1 这类跨年窗口无需特殊分支。
     - dates: 硬编码的公历日期表（农历节日的公历落点，只覆盖表内年份；表外年份不命中）。
       dates 节点在命中判断时优先于 monthsDays 节点。 */

import { getDateParts } from './format.js';

export const MAX_FESTIVAL_SEEN = 24;

const FESTIVAL_ID_PATTERN = /^[a-z0-9-]{1,32}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86400000;

/* ---------- 北京时间自然日的小工具 ---------- */

function toDayNumber(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return Math.round(time / DAY_MS);
}

/* 取 now 的北京时间年月日数字；无效输入（含 NaN Date、空值、带时间的无时区字符串）返回 null，不抛错。
   另外宽容一种无歧义写法：纯日期 YYYY-MM-DD 直接视为北京自然日（不经过主机时区）。 */
function beijingYmd(now) {
  let parts;
  try {
    parts = getDateParts(now);
  } catch (error) {
    return null;
  }
  if (!parts) {
    if (typeof now !== 'string') return null;
    const match = DATE_PATTERN.exec(now);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (toDayNumber(year, month, day) === null) return null;
    return { year, month, day };
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  if (toDayNumber(year, month, day) === null) return null;
  return { year, month, day };
}

/* ---------- 文案与节点 ---------- */

const RAW_FESTIVALS = [
  {
    id: 'lichun',
    name: '立春 · 春信',
    kind: 'solar',
    monthsDays: [[2, 4]],
    windowDays: 1,
    motif: 'spring',
    tagline: '立春了，第一口暖意留给自己',
    note: '风还凉，手里的热美式别急着喝完。'
  },
  {
    id: 'duanwu',
    name: '端午 · 艾叶',
    kind: 'festival',
    dates: ['2025-05-31', '2026-06-19', '2027-06-09', '2028-05-28'],
    windowDays: 0,
    motif: 'leaf',
    tagline: '粽叶香里，冰美式也过端午',
    note: '门边挂一束艾草，粽子和冰美式一起上桌。'
  },
  {
    id: 'xiazhi',
    name: '夏至 · 昼长',
    kind: 'solar',
    monthsDays: [[6, 21]],
    windowDays: 1,
    motif: 'summer',
    tagline: '白昼最长，冰杯里加满冰块',
    note: '太阳落得晚，冷萃在杯壁上挂一层水珠。'
  },
  {
    id: 'zhongqiu',
    name: '中秋 · 桂月',
    kind: 'festival',
    dates: ['2025-10-06', '2026-09-25', '2027-09-15', '2028-10-03'],
    windowDays: 0,
    motif: 'moon',
    tagline: '月亮圆了，分一杯给赏月的人',
    note: '小饼掰一半，桂花拿铁留一口给月亮。'
  },
  {
    id: 'dongzhi',
    name: '冬至 · 夜长',
    kind: 'solar',
    monthsDays: [[12, 22]],
    windowDays: 1,
    motif: 'winter',
    tagline: '冬至了，捧住眼前这杯暖的',
    note: '天黑得最早，一碗热的，手边再捧一杯。'
  },
  {
    id: 'shengdan',
    name: '圣诞 · 肉桂',
    kind: 'festival',
    /* 平安夜与圣诞日两天；固定公历，不含元旦。 */
    monthsDays: [[12, 24], [12, 25]],
    windowDays: 0,
    motif: 'cookie',
    tagline: '圣诞夜，给自己热一杯带肉桂香的',
    note: '街上亮起彩灯，杯口撒一点肉桂粉。'
  },
  {
    id: 'xinnian',
    name: '新岁 · 启页',
    kind: 'festival',
    /* 12/31 与次年 1/1 两天，跨年由自然日算法衔接。 */
    monthsDays: [[12, 31], [1, 1]],
    windowDays: 0,
    motif: 'fireworks',
    tagline: '今年最后一杯，明年的第一杯',
    note: '旧页翻过去，新一本从明早第一杯写起。'
  }
];

function deepFreezeFestival(node) {
  if (Array.isArray(node.monthsDays)) {
    node.monthsDays = Object.freeze(node.monthsDays.map(pair => Object.freeze([...pair])));
  }
  if (Array.isArray(node.dates)) node.dates = Object.freeze([...node.dates]);
  return Object.freeze(node);
}

/* 冻结的节令列表：顺序即同日命中时的优先级（同日多中取先；日期表节点整体先于公历锚点节点）。 */
export const FESTIVALS = Object.freeze(RAW_FESTIVALS.map(deepFreezeFestival));

const FESTIVAL_BY_ID = new Map(FESTIVALS.map(node => [node.id, node]));

/* ---------- motif：小而精致的内联 SVG（仅几何描边 / 实心点，currentColor 取主题点缀色） ---------- */

const SVG_OPEN = '<svg class="festival-motif-svg" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">';
const STROKE = 'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';

const MOTIF_SVG = Object.freeze({
  /* 立春：抽芽的嫩枝，两片叶 + 一粒芽 */
  spring: [
    SVG_OPEN,
    `<g ${STROKE}>`,
    '<path d="M16 27.5V11.5"/>',
    '<path d="M16 21.2c-4.8-.3-7.8-3-8.2-7 4.7-.1 7.9 2.6 8.2 7Z"/>',
    '<path d="M16 17c.3-4.4 3.2-7 8-7.2-.1 4.6-2.9 7.1-8 7.2Z"/>',
    '<path d="M11.6 27.5h8.8"/>',
    '<circle cx="16" cy="7.4" r="2.5"/>',
    '</g>',
    '<circle cx="21.6" cy="5" r=".9" fill="currentColor"/>',
    '</svg>'
  ].join(''),
  /* 端午：一只系绳的粽子，顶上有两片叶梢 */
  leaf: [
    SVG_OPEN,
    `<g ${STROKE}>`,
    '<path d="M16 7.2 26.4 24.6H5.6L16 7.2Z"/>',
    '<path d="M16 7.2c-2.8-2-5.8-1.8-8 .6M16 7.2c2.8-1.6 5.8-1.3 8.2 1.2"/>',
    '<path d="M10.6 16.6c3.3 1.4 7.4 1.5 11.2.3"/>',
    '<path d="M16 7.2c-2.2 4.6-3.2 10-2.6 17.2"/>',
    '</g>',
    '<circle cx="21.2" cy="17.2" r="1.1" fill="currentColor"/>',
    '</svg>'
  ].join(''),
  /* 夏至：八芒小太阳 */
  summer: [
    SVG_OPEN,
    `<g ${STROKE}>`,
    '<circle cx="16" cy="16" r="5.4"/>',
    '<path d="M16 3.2v3.6M16 25.2v3.6M3.2 16h3.6M25.2 16h3.6M6.9 6.9l2.6 2.6M22.5 22.5l2.6 2.6M25.1 6.9l-2.6 2.6M9.5 22.5l-2.6 2.6"/>',
    '</g>',
    '<circle cx="16" cy="16" r="1.6" fill="currentColor"/>',
    '</svg>'
  ].join(''),
  /* 中秋：一弯桂月与三点碎星 */
  moon: [
    SVG_OPEN,
    `<g ${STROKE}>`,
    '<path d="M20.6 4.8a11 11 0 1 0 6.6 16.9 9.3 9.3 0 0 1-6.6-16.9Z"/>',
    '</g>',
    '<path d="M24.4 7.6c.4 1.9 1.1 2.6 3 3-1.9.4-2.6 1.1-3 3-.4-1.9-1.1-2.6-3-3 1.9-.4 2.6-1.1 3-3Z" fill="currentColor"/>',
    '<circle cx="25.2" cy="17.4" r=".9" fill="currentColor"/>',
    '<circle cx="21.4" cy="21.2" r=".7" fill="currentColor"/>',
    '</svg>'
  ].join(''),
  /* 冬至：六出雪花 */
  winter: [
    SVG_OPEN,
    `<g ${STROKE}>`,
    '<path d="M16 3.4v25.2M5.1 9.7l21.8 12.6M26.9 9.7 5.1 22.3"/>',
    '<path d="m13.5 6.1 2.5 2.5 2.5-2.5M13.5 25.9l2.5-2.5 2.5 2.5M7.2 12.5l3.1-.9-.9-3.1M24.8 19.5l-3.1.9.9 3.1M7.2 19.5l3.1.9-.9 3.1M24.8 12.5l-3.1-.9.9-3.1"/>',
    '</g>',
    '<circle cx="16" cy="16" r="1.7" fill="currentColor"/>',
    '</svg>'
  ].join(''),
  /* 圣诞：一块带糖霜点的星形姜饼 */
  cookie: [
    SVG_OPEN,
    `<g ${STROKE}>`,
    '<path d="M16 4.4 19.1 12 27.2 12.6 20.9 17.9 22.8 25.9 16 21.6 9.2 25.9 11.1 17.9 4.8 12.6 12.9 12 16 4.4Z"/>',
    '</g>',
    '<circle cx="16" cy="12.4" r="1.15" fill="currentColor"/>',
    '<circle cx="13" cy="17.8" r=".95" fill="currentColor"/>',
    '<circle cx="19" cy="17.8" r=".95" fill="currentColor"/>',
    '</svg>'
  ].join(''),
  /* 新岁：一簇小焰火与两点余星 */
  fireworks: [
    SVG_OPEN,
    `<g ${STROKE}>`,
    '<path d="M16 4.6v5.2M16 22.2v5.2M4.6 16h5.2M22.2 16h5.2M8 8l3.7 3.7M20.3 20.3 24 24M24 8l-3.7 3.7M11.7 20.3 8 24"/>',
    '</g>',
    '<path d="M16 12.6 19.4 16 16 19.4 12.6 16 16 12.6Z" fill="currentColor"/>',
    '<circle cx="25.6" cy="5.6" r="1" fill="currentColor"/>',
    '<circle cx="6.2" cy="25.2" r=".8" fill="currentColor"/>',
    '</svg>'
  ].join('')
});

export const FESTIVAL_MOTIFS = Object.freeze(Object.keys(MOTIF_SVG));

/* motif 内联 SVG；未知或非法入参返回空字符串（不抛错）。 */
export function getMotifSvg(motifId) {
  if (typeof motifId !== 'string') return '';
  return Object.prototype.hasOwnProperty.call(MOTIF_SVG, motifId) ? MOTIF_SVG[motifId] : '';
}

/* ---------- 查询 ---------- */

export function getFestivalById(id) {
  if (typeof id !== 'string') return null;
  const key = id.trim();
  if (!FESTIVAL_ID_PATTERN.test(key)) return null;
  return FESTIVAL_BY_ID.get(key) || null;
}

function spanOf(festival) {
  const raw = Number(festival && festival.windowDays);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(366, Math.floor(raw));
}

function festivalMatches(festival, year, targetDay) {
  const span = spanOf(festival);
  if (Array.isArray(festival.dates) && festival.dates.length > 0) {
    for (const text of festival.dates) {
      const match = DATE_PATTERN.exec(String(text));
      if (!match) continue;
      const anchor = toDayNumber(Number(match[1]), Number(match[2]), Number(match[3]));
      if (anchor !== null && Math.abs(targetDay - anchor) <= span) return true;
    }
    return false;
  }
  if (Array.isArray(festival.monthsDays) && festival.monthsDays.length > 0) {
    /* 前后各看一年，跨年窗口（12/31–1/1、或锚点加减 window 跨年）自然命中。 */
    for (const pair of festival.monthsDays) {
      const anchorMonth = Number(pair && pair[0]);
      const anchorDay = Number(pair && pair[1]);
      for (const anchorYear of [year - 1, year, year + 1]) {
        const anchor = toDayNumber(anchorYear, anchorMonth, anchorDay);
        if (anchor !== null && Math.abs(targetDay - anchor) <= span) return true;
      }
    }
  }
  return false;
}

/* 命中的节令节点（冻结对象）或 null。now 可为 Date / 有限时间戳 / 带时区的 ISO 字符串 / 纯日期 YYYY-MM-DD；
   非法值安静返回 null。 */
export function getActiveFestival(now = new Date()) {
  const ymd = beijingYmd(now);
  if (!ymd) return null;
  const targetDay = toDayNumber(ymd.year, ymd.month, ymd.day);
  if (targetDay === null) return null;
  /* 两轮：先日期表（dates）节点，后公历锚点（monthsDays）节点；各自按 FESTIVALS 顺序取第一个命中。 */
  for (const datedPass of [true, false]) {
    for (const festival of FESTIVALS) {
      const dated = Array.isArray(festival.dates) && festival.dates.length > 0;
      if (dated !== datedPass) continue;
      if (festivalMatches(festival, ymd.year, targetDay)) return festival;
    }
  }
  return null;
}

/* ---------- 公历短标签 ---------- */

function formatMonthDay(month, day) {
  return `${month} 月 ${day} 日`;
}

/* 标签只写公历：固定锚点节点给「M 月 D–D 日」这类短窗；日期表节点在参考年有落点时给「YYYY 年 M 月 D 日」，
   表外年份如实返回「2025–2028 年有载」，不猜测农历、不显示不准确的日期。 */
export function formatFestivalDate(festival, now) {
  const node = getFestivalById(festival && festival.id);
  if (!node) return '';
  const span = spanOf(node);
  if (Array.isArray(node.dates) && node.dates.length > 0) {
    let refYear = 2026;
    if (now === undefined) {
      const today = beijingYmd(new Date());
      if (today) refYear = today.year;
    } else {
      const ymd = beijingYmd(now);
      if (ymd) refYear = ymd.year;
    }
    for (const text of node.dates) {
      const match = DATE_PATTERN.exec(String(text));
      if (match && Number(match[1]) === refYear) {
        return `${refYear} 年 ${formatMonthDay(Number(match[2]), Number(match[3]))}`;
      }
    }
    const years = node.dates.map(text => Number(String(text).slice(0, 4))).filter(Number.isFinite);
    if (!years.length) return '';
    const first = Math.min(...years);
    const last = Math.max(...years);
    return first === last ? `${first} 年有载` : `${first}–${last} 年有载`;
  }
  if (!Array.isArray(node.monthsDays) || !node.monthsDays.length) return '';
  const anchors = node.monthsDays;
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  const refYear = 2026;
  const start = new Date(Date.UTC(refYear, Number(first[0]) - 1, Number(first[1])));
  const wraps = Number(last[0]) < Number(first[0]) || (Number(last[0]) === Number(first[0]) && Number(last[1]) < Number(first[1]));
  const end = new Date(Date.UTC(refYear + (wraps ? 1 : 0), Number(last[0]) - 1, Number(last[1])));
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return '';
  start.setUTCDate(start.getUTCDate() - span);
  end.setUTCDate(end.getUTCDate() + span);
  const sm = start.getUTCMonth() + 1, sd = start.getUTCDate();
  const em = end.getUTCMonth() + 1, ed = end.getUTCDate();
  if (sm === em && sd === ed) return formatMonthDay(sm, sd);
  if (sm === em) return `${sm} 月 ${sd}–${ed} 日`;
  return `${formatMonthDay(sm, sd)} – ${formatMonthDay(em, ed)}`;
}

export const getFestivalDateLabel = formatFestivalDate;

/* ---------- 已收下清单 ---------- */

/* 清洗为去重后的 id 数组（返回新数组、不改入参）：只保留字符串、去首尾空白、符合 id 形状，
   保持首次出现的顺序，最多 24 条。不校验是否为当前已知节令，以便与偏好层的清洗口径一致。 */
export function normalizeFestivalSeen(value) {
  const out = [];
  if (!Array.isArray(value)) return out;
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!FESTIVAL_ID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_FESTIVAL_SEEN) break;
  }
  return out;
}

/* 追加一个节令 id：id 必须是 FESTIVALS 里的已知节点，否则原样返回清洗后的新数组；
   已有则不变；新 id 放在末尾，超过 24 条时保留最近的 24 条。绝不修改入参。 */
export function markFestivalSeen(seen, id) {
  const list = normalizeFestivalSeen(seen);
  const node = getFestivalById(id);
  if (!node) return list;
  if (list.includes(node.id)) return list;
  list.push(node.id);
  return list.length > MAX_FESTIVAL_SEEN ? list.slice(list.length - MAX_FESTIVAL_SEEN) : list;
}

export default {
  FESTIVALS,
  FESTIVAL_MOTIFS,
  getActiveFestival,
  getFestivalById,
  formatFestivalDate,
  getFestivalDateLabel,
  normalizeFestivalSeen,
  markFestivalSeen,
  getMotifSvg
};
