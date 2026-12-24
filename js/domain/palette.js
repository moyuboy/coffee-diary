/* 四字判词 · 纯领域规则（可解释的口味画像）
   - 只做计算：不碰 DOM、不读写 localStorage、不发请求、不看宿主时区、不用 Math.random、不读「现在」。
   - 四个维度各取多数方，凑成一枚四字判词（冷热 · 奶黑 · 甜苦 · 早晚）；
     任何一维平票或完全无法判断，就写「看不出」，不做性格评价、不做医疗结论。
   - 口径与 appearance.js 对齐：温度只认 热/冰，品类只认 奶咖/黑咖（琥珀与其他风味不计入分母）；
     时间一律按北京时间（getDateParts 内部使用 Asia/Shanghai）。
   - 返回值里只有计数与固定文案：金额、门店、订单号、备注、记录 ID 一律不出现。 */

import { getDateParts } from './format.js';
import { classifyCupBrew, classifyCupTemperature } from './appearance.js';

/* 至少 5 条有效记录才生成判词。 */
export const PALATE_MIN_SAMPLE = 5;

const UNDECIDED_LABEL = '看不出';
const NOT_READY_NOTE = '记录满 5 杯后生成判词';

const AXIS_DEFS = [
  { key: 'temp', label: '冷热', options: [{ value: 'ice', label: '冰' }, { value: 'hot', label: '热' }] },
  { key: 'base', label: '奶黑', options: [{ value: 'milk', label: '奶' }, { value: 'black', label: '黑' }] },
  { key: 'sweet', label: '甜苦', options: [{ value: 'sweet', label: '甜' }, { value: 'plain', label: '苦' }] },
  { key: 'hour', label: '早晚', options: [{ value: 'am', label: '早' }, { value: 'pm', label: '晚' }] }
];

function freezeAxis(def) {
  return Object.freeze({
    key: def.key,
    label: def.label,
    options: Object.freeze(def.options.map(option => Object.freeze({ value: option.value, label: option.label })))
  });
}

/* 四条轴的静态定义（顺序即判词顺序）；深冻结，调用方改不动规则。 */
export const PALATE_AXES = Object.freeze(AXIS_DEFS.map(freezeAxis));

/* ---------- 甜苦关键词表 ---------- */

/* 甜口：命中任一即算甜。 */
const SWEET_KEYWORDS = [
  '加糖', '少糖', '半糖', '微糖', '标准糖', '全糖', '焦糖', '糖浆',
  '风味糖浆', '甜蜜', '芝士', '奶盖', '布蕾', '焦糖玛奇朵'
];

/* 不甜：命中任一即算不甜。 */
const PLAIN_KEYWORDS = [
  '无糖', '不另外加糖', '不加糖', '零卡', '0糖', '零糖', '无糖浆', '去糖'
];

/* 关键词统一走同一套归一化（NFKC → 小写 → 去空白），与品名归一化口径一致。 */
function normalizeText(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  let text = String(value);
  try {
    text = text.normalize('NFKC');
  } catch (error) {
    /* 极端环境下 normalize 不可用时按原文继续。 */
  }
  return text.toLowerCase().replace(/[\s\u3000]+/g, '');
}

function sortByLengthDesc(list) {
  return [...list].sort((a, b) => b.length - a.length);
}

const SWEET_KEYS = sortByLengthDesc(SWEET_KEYWORDS.map(normalizeText).filter(Boolean));
const PLAIN_KEYS = sortByLengthDesc(PLAIN_KEYWORDS.map(normalizeText).filter(Boolean));

/* 供测试与界面核对的关键词表（只读）。 */
export const PALATE_SWEET_KEYWORDS = Object.freeze([...SWEET_KEYS]);
export const PALATE_PLAIN_KEYWORDS = Object.freeze([...PLAIN_KEYS]);

/* 甜苦只看 specs + 品名。
   先把「不甜」短语整段抹掉，再在剩余文本里找甜口词：
   这样「不另外加糖 / 不加糖 / 无糖浆」里的「加糖 / 糖浆」不会被误判成甜口；
   抹掉之后仍命中甜口词（同一杯既写了不加糖又写了焦糖）才算冲突，按规则不计入分母。 */
function classifySweet(item) {
  const parts = [];
  if (Array.isArray(item.specs)) {
    for (const spec of item.specs) {
      const text = normalizeText(spec);
      if (text) parts.push(text);
    }
  }
  const name = normalizeText(item.name);
  if (name) parts.push(name);
  if (parts.length === 0) return '';

  let residual = parts.join('|');
  let plainHit = false;
  for (const keyword of PLAIN_KEYS) {
    if (!residual.includes(keyword)) continue;
    plainHit = true;
    residual = residual.split(keyword).join('|');
  }

  let sweetHit = false;
  for (const keyword of SWEET_KEYS) {
    if (residual.includes(keyword)) {
      sweetHit = true;
      break;
    }
  }

  if (sweetHit && plainHit) return '';
  if (sweetHit) return 'sweet';
  if (plainHit) return 'plain';
  return '';
}

/* ---------- 时间 ---------- */

function safeDateParts(value) {
  try {
    return getDateParts(value);
  } catch (error) {
    return null;
  }
}

/* 早晚：按记录自身的下单时间换算北京时间，12 点前算早，其余算晚；无效时间不计入。 */
function classifyHour(record) {
  const parts = safeDateParts(record.orderedAt);
  if (!parts) return '';
  const hour = Number(parts.hour);
  if (!Number.isFinite(hour)) return '';
  return hour < 12 ? 'am' : 'pm';
}

/* ---------- 单条判定 ---------- */

/**
 * 判断一条记录在某条轴上的取值。
 * @param {'temp'|'base'|'sweet'|'hour'} axisKey 轴 key
 * @param {object} record 账本记录
 * @returns {string} 该轴两个取值之一；无法判断时返回 ''（不计入分母）
 */
export function classifyPalateAxis(axisKey, record) {
  if (!record || typeof record !== 'object') return '';
  const item = record.item && typeof record.item === 'object' ? record.item : null;

  if (axisKey === 'hour') return classifyHour(record);
  if (!item) return '';

  if (axisKey === 'temp') {
    const key = classifyCupTemperature(item.temperature);
    return key === 'ice' || key === 'hot' ? key : '';
  }
  if (axisKey === 'base') {
    const key = classifyCupBrew(item.name);
    return key === 'milk' || key === 'black' ? key : '';
  }
  if (axisKey === 'sweet') return classifySweet(item);
  return '';
}

/* ---------- 汇总 ---------- */

function isValidRecord(record) {
  if (!record || typeof record !== 'object') return false;
  if (!record.item) return false;
  if (typeof record.orderedAt !== 'string') return false;
  return Boolean(safeDateParts(record.orderedAt));
}

function buildAxis(def, records) {
  const [first, second] = def.options;
  let firstCount = 0;
  let secondCount = 0;
  let counted = 0;

  for (const record of records) {
    const value = classifyPalateAxis(def.key, record);
    if (value === first.value) {
      firstCount += 1;
      counted += 1;
    } else if (value === second.value) {
      secondCount += 1;
      counted += 1;
    }
  }

  let winner = '';
  if (firstCount > secondCount) winner = first.value;
  else if (secondCount > firstCount) winner = second.value;

  /* 平票时没有多数方：winnerCount/loserCount 仍按两个取值如实给出（前者取第一个取值）。 */
  const winnerIsSecond = winner === second.value;
  const winnerCount = winnerIsSecond ? secondCount : firstCount;
  const loserCount = winnerIsSecond ? firstCount : secondCount;
  const winnerLabel = winner === '' ? UNDECIDED_LABEL : (winnerIsSecond ? second.label : first.label);
  const loserLabel = winner === '' ? '' : (winnerIsSecond ? first.label : second.label);
  const ratio = counted ? winnerCount / counted : 0;

  let evidence;
  if (counted === 0) {
    evidence = `这杯数里看不出${def.label}`;
  } else if (winner === '') {
    evidence = `${counted} 杯里 ${firstCount} 杯${first.label}、${secondCount} 杯${second.label}`;
  } else {
    evidence = `${counted} 杯里 ${winnerCount} 杯${winnerLabel}`;
  }

  return {
    key: def.key,
    label: def.label,
    winner,
    winnerLabel,
    loserLabel,
    counted,
    winnerCount,
    loserCount,
    evidence,
    ratio
  };
}

/**
 * 由账本记录推导四字判词。
 * @param {Array<object>} records 账本记录（只读，不会被修改）
 * @returns {{ ready: boolean, sample: number,
 *   axes: Array<{ key: string, label: string, winner: string, winnerLabel: string, loserLabel: string,
 *     counted: number, winnerCount: number, loserCount: number, evidence: string, ratio: number }>,
 *   verdict: string, note: string }}
 * 未就绪（有效记录 < 5）时 axes 为空数组、verdict 为空串、note 为提示文案；
 * 就绪时 verdict 为四条轴的 winnerLabel 用 · 连接，note 为空串。空/畸形输入不抛错。
 */
export function calcPalate(records) {
  const list = Array.isArray(records) ? records : [];
  const valid = [];
  for (const record of list) {
    if (isValidRecord(record)) valid.push(record);
  }

  const sample = valid.length;
  if (sample < PALATE_MIN_SAMPLE) {
    return { ready: false, sample, axes: [], verdict: '', note: NOT_READY_NOTE };
  }

  const axes = PALATE_AXES.map(def => buildAxis(def, valid));
  const verdict = axes.map(axis => axis.winnerLabel).join('·');
  return { ready: true, sample, axes, verdict, note: '' };
}

export default { PALATE_MIN_SAMPLE, PALATE_AXES, classifyPalateAxis, calcPalate };
