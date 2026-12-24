/* 个性化外观的纯领域规则：四季纸、一杯一相（温度 × 品类 × 北京时间时段）、杯底有字（每日咖啡签）。
   只做计算：不碰 DOM、不读写 localStorage、不发请求、不看宿主时区。
   所有时间判断统一按北京时间（UTC+8，无夏令时）换算，与 format.js 的 Asia/Shanghai 口径一致。 */
import { getTodayDateKey } from './format.js';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/* ---------- 四季纸 ---------- */

/* 四季主题元数据：四季只换点缀色（accent / accentInk / soft），不换纸底。
   themeColor 四季统一为纸底 #F5F4F1，由 appearance-view 写入 <meta name="theme-color">。
   印章朱红固定为 #B43B22，不随季节变化。 */
export const SEASONS = Object.freeze({
  spring: Object.freeze({
    key: 'spring', label: '春', shortLabel: '春', months: Object.freeze([3, 4, 5]),
    themeColor: '#FAF1EE', paper: '#FAF1EE', paperLight: '#FFFDFB',
    accent: '#C2464B', accentInk: '#A6373D', soft: '#F8E3E4',
    tagline: '春暖花开，适合点一杯带花香的'
  }),
  summer: Object.freeze({
    key: 'summer', label: '夏', shortLabel: '夏', months: Object.freeze([6, 7, 8]),
    themeColor: '#EFF6F4', paper: '#EFF6F4', paperLight: '#FFFFFF',
    accent: '#23778A', accentInk: '#1C616F', soft: '#DFF0F2',
    tagline: '盛夏蝉鸣，冰块碰着杯壁叮当作响'
  }),
  autumn: Object.freeze({
    key: 'autumn', label: '秋', shortLabel: '秋', months: Object.freeze([9, 10, 11]),
    themeColor: '#FAF3E7', paper: '#FAF3E7', paperLight: '#FFFCF6',
    accent: '#C05A24', accentInk: '#9E4719', soft: '#F7E6D5',
    tagline: '桂香栗子熟了，该喝一杯热拿铁'
  }),
  winter: Object.freeze({
    key: 'winter', label: '冬', shortLabel: '冬', months: Object.freeze([12, 1, 2]),
    themeColor: '#F3F3EC', paper: '#F3F3EC', paperLight: '#FFFDF7',
    accent: '#356B50', accentInk: '#2B5941', soft: '#E3EFE6',
    tagline: '天冷了，捧一杯热手冲暖手'
  })
});

export const SEASON_KEYS = Object.freeze(['spring', 'summer', 'autumn', 'winter']);

/* 供设置下拉框使用的顺序选项：自动 + 四季。 */
export const SEASON_OPTIONS = Object.freeze([
  Object.freeze({ value: 'auto', label: '自动（随月份）' }),
  ...SEASON_KEYS.map(key => Object.freeze({ value: key, label: SEASONS[key].label + ' · ' + (key === 'spring' ? '山茶红' : key === 'summer' ? '青瓷蓝' : key === 'autumn' ? '栗橙' : '松针绿') }))
]);

export function isSeasonKey(value) {
  return typeof value === 'string' && SEASON_KEYS.includes(value);
}

export function isAutoSeasonPreference(preference) {
  return normalizeSeasonPreference(preference) === 'auto';
}

/* 把偏好值规整为 'auto' 或合法季节 key；非法/空值/非字符串一律回退 'auto'。 */
export function normalizeSeasonPreference(preference) {
  if (typeof preference !== 'string') return 'auto';
  const value = preference.trim().toLowerCase();
  return SEASON_KEYS.includes(value) ? value : 'auto';
}

/* 统一取出北京时间的月/日/时。入参容忍：Date、时间戳、ISO 字符串、format.getDateParts() 的 parts 对象、
   只有 month/hour 的普通对象（month 为 1–12）。无效输入回退到当前时刻。 */
export function getBeijingTimeParts(nowOrParts = new Date()) {
  if (nowOrParts && typeof nowOrParts === 'object' && !(nowOrParts instanceof Date)) {
    const monthNumber = Number(nowOrParts.month);
    const hasMonth = Number.isFinite(monthNumber) && monthNumber >= 1 && monthNumber <= 12;
    const hourRaw = nowOrParts.hour;
    const hasHour = hourRaw !== undefined && hourRaw !== null && hourRaw !== '' && Number.isFinite(Number(hourRaw));
    if (hasMonth || hasHour) {
      const nowShifted = new Date(Date.now() + BEIJING_OFFSET_MS);
      const yearNumber = Number(nowOrParts.year);
      const dayNumber = Number(nowOrParts.day);
      const hourNumber = hasHour ? Number(hourRaw) : 0;
      return {
        year: Number.isFinite(yearNumber) ? Math.trunc(yearNumber) : (hasMonth ? 1970 : nowShifted.getUTCFullYear()),
        month: hasMonth ? Math.trunc(monthNumber) : nowShifted.getUTCMonth() + 1,
        day: Number.isFinite(dayNumber) && dayNumber >= 1 && dayNumber <= 31 ? Math.trunc(dayNumber) : (hasMonth ? 1 : nowShifted.getUTCDate()),
        hour: ((Math.trunc(hourNumber) % 24) + 24) % 24,
        minute: 0
      };
    }
  }
  let date;
  if (nowOrParts instanceof Date) date = nowOrParts;
  else if (nowOrParts === undefined || nowOrParts === null) date = new Date();
  else date = new Date(nowOrParts);
  if (Number.isNaN(date.getTime())) date = new Date();
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes()
  };
}

/* 北京时间月份 → 季节：3–5 春、6–8 夏、9–11 秋、12–2 冬。 */
export function getSeasonForDate(nowOrParts = new Date()) {
  const { month } = getBeijingTimeParts(nowOrParts);
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

/* 偏好 'auto'（或任何非法值）按当前北京时间自动选季；合法季节 key 固定该季。返回季节 key。 */
export function resolveSeason(preference = 'auto', now = new Date()) {
  const normalized = normalizeSeasonPreference(preference);
  return normalized === 'auto' ? getSeasonForDate(now) : normalized;
}

/* 取季节元数据；传入 'auto'/非法值/空值则按 now 解析。 */
export function getSeasonMeta(seasonOrPreference = 'auto', now = new Date()) {
  return SEASONS[resolveSeason(seasonOrPreference, now)];
}

/* ---------- 一杯一相 ---------- */

export const CUP_TEMPERATURE_KEYS = Object.freeze(['hot', 'ice', 'room', 'unknown']);
export const CUP_BREW_KEYS = Object.freeze(['milk', 'black', 'amber', 'other']);
export const CUP_TIME_KEYS = Object.freeze(['morning', 'day', 'dusk', 'night']);

/* 展示文案：杯子 aria-label、签文卡与调试都用这一份。 */
export const CUP_TEMPERATURE_LABELS = Object.freeze({ hot: '热', ice: '冰', room: '常温', unknown: '' });
export const CUP_BREW_LABELS = Object.freeze({ milk: '奶咖', black: '黑咖', amber: '琥珀特调', other: '风味咖啡' });
export const CUP_TIME_LABELS = Object.freeze({ morning: '晨光', day: '日间', dusk: '暮色', night: '夜色' });

/* 温度：只认「热 / 冰 / 常温」，其余（含空值、数字、没填）都归 unknown，由视图回退经典杯。 */
const TEMPERATURE_KEY_MAP = Object.freeze({ 热: 'hot', 冰: 'ice', 常温: 'room' });

export function classifyCupTemperature(value) {
  if (typeof value !== 'string') return 'unknown';
  return TEMPERATURE_KEY_MAP[value.trim()] || 'unknown';
}

/* 品类判定顺序（2026-12 评审调整）：先奶咖，再琥珀类（果/茶/气泡/特调，且不含奶咖词），最后黑咖。
   - 奶咖优先：「抹茶拿铁 / 苹果拿铁 / 意式拿铁 / 丝绒拿铁 / 生椰拿铁 / 燕麦拿铁」都归 milk；
     「橙C美式」不含奶咖词 → 继续走琥珀；「冰美式」不含奶咖/琥珀词 → black。
   - 琥珀类覆盖带「美式」的果咖/特调：「橙C美式 / 柠檬美式 / 西柚美式 / 气泡美式 / 汤力美式」→ amber。
   - 黑咖包括美式/黑咖/冷萃/浓缩/意式（“意式拿铁”已被奶咖优先截走，“意式浓缩”仍为 black）。 */
const MILK_PATTERN = /拿铁|澳白|卡布|摩卡|玛奇朵|生椰|厚乳|鲜奶|奶|馥芮白|澳瑞白|dirty|latte|flat\s*white|cappuccino|mocha|macchiato|breve|cortado|milk/i;
const AMBER_PATTERN = /橙|柚|柠|果|茶|气泡|特调|汤力|琥珀|orange|yuzu|lemon|peach|grapefruit|citrus|\btea\b|tonic|sparkling|fruit|amber/i;
const BLACK_PATTERN = /美式|黑咖|冷萃|浓缩|意式|americano|espresso|cold\s*brew|drip/i;

export function classifyCupBrew(name) {
  if (typeof name !== 'string' && typeof name !== 'number') return 'other';
  const text = String(name == null ? '' : name).trim();
  if (!text) return 'other';
  if (MILK_PATTERN.test(text)) return 'milk';
  if (AMBER_PATTERN.test(text)) return 'amber';
  if (BLACK_PATTERN.test(text)) return 'black';
  return 'other';
}

/* 北京时间时段：5–10 晨、11–16 日、17–19 暮，其余（20–23、0–4）夜。 */
export function classifyCupTime(nowOrParts = new Date()) {
  const { hour } = getBeijingTimeParts(nowOrParts);
  if (hour >= 5 && hour <= 10) return 'morning';
  if (hour >= 11 && hour <= 16) return 'day';
  if (hour >= 17 && hour <= 19) return 'dusk';
  return 'night';
}

/* 一杯一相：由最新一条记录推导杯子的温度、品类、时段与一句中文描述。任何字段缺失都不抛错。 */
export function deriveCupLook(record, now = new Date()) {
  const item = record && typeof record === 'object' && record.item && typeof record.item === 'object' ? record.item : {};
  const temperature = classifyCupTemperature(item.temperature);
  const brew = classifyCupBrew(item.name);
  const time = classifyCupTime(now);
  const tempWord = CUP_TEMPERATURE_LABELS[temperature] || '';
  const label = `${CUP_TIME_LABELS[time]} · ${tempWord}${CUP_BREW_LABELS[brew]}`;
  return { temperature, brew, time, label };
}

/* ---------- 杯底有字 ---------- */

/* 40 条咖啡馆黑板短句：具体、松弛、带咖啡风味或日常画面，不说教、不灌鸡汤。
   同一天固定取同一条，跨天按日期键稳定变化。 */
export const DAILY_QUOTES = Object.freeze([
  Object.freeze({ id: 'q01', text: '今天适合慢慢喝完这一杯。' }),
  Object.freeze({ id: 'q02', text: '冰块的清脆声，比闹钟好听。' }),
  Object.freeze({ id: 'q03', text: '奶泡还厚，先别急着搅开。' }),
  Object.freeze({ id: 'q04', text: '窗外有点风，冰美式刚好。' }),
  Object.freeze({ id: 'q05', text: '周三的下午，交给一杯拿铁。' }),
  Object.freeze({ id: 'q06', text: '热美式端上来，手心里先暖了。' }),
  Object.freeze({ id: 'q07', text: '豆子磨开的一瞬间，香气就到了。' }),
  Object.freeze({ id: 'q08', text: '这一杯少冰，可以走得慢一点。' }),
  Object.freeze({ id: 'q09', text: '雨天适合坐在店里，听磨豆机响。' }),
  Object.freeze({ id: 'q10', text: '浓缩刚萃好，油脂还亮着。' }),
  Object.freeze({ id: 'q11', text: '抹茶拿铁的颜色，像春天的叶子。' }),
  Object.freeze({ id: 'q12', text: '喝完这杯，再回去看那张表格。' }),
  Object.freeze({ id: 'q13', text: '咖啡放凉一点，酸香会更明显。' }),
  Object.freeze({ id: 'q14', text: '杯垫吸了一小圈水，擦掉就好。' }),
  Object.freeze({ id: 'q15', text: '太阳晒在桌面上，杯沿也是暖的。' }),
  Object.freeze({ id: 'q16', text: '燕麦奶把苦味磨得柔和了一点。' }),
  Object.freeze({ id: 'q17', text: '袋里最后两颗咖啡豆，留到明早磨。' }),
  Object.freeze({ id: 'q18', text: '冰球在杯里慢慢转，不赶时间。' }),
  Object.freeze({ id: 'q19', text: '早高峰过了，店里终于安静下来。' }),
  Object.freeze({ id: 'q20', text: '深烘的烟感，像刚熄灭的木炭。' }),
  Object.freeze({ id: 'q21', text: '吸管插到底，先喝到最下面一层。' }),
  Object.freeze({ id: 'q22', text: '桂花落在杯边，是秋天的味道。' }),
  Object.freeze({ id: 'q23', text: '点单不用想太久，常喝的那杯就不错。' }),
  Object.freeze({ id: 'q24', text: '一杯下肚，窗外的车声也清楚了。' }),
  Object.freeze({ id: 'q25', text: '柠檬片压一压，酸味就出来了。' }),
  Object.freeze({ id: 'q26', text: '刚冲好的手冲，闻得到柑橘香。' }),
  Object.freeze({ id: 'q27', text: '杯壁上的水汽，顺着手指滑下去。' }),
  Object.freeze({ id: 'q28', text: '下班路上这一杯，把白天收个尾。' }),
  Object.freeze({ id: 'q29', text: '今天的奶泡打得刚好，不厚不薄。' }),
  Object.freeze({ id: 'q30', text: '不另外加糖，豆子本身的甜就够了。' }),
  Object.freeze({ id: 'q31', text: '冷萃在冰箱里躺了一夜，现在刚好。' }),
  Object.freeze({ id: 'q32', text: '咖啡勺碰到杯沿，叮的一声。' }),
  Object.freeze({ id: 'q33', text: '午后的光斜进来，照在杯口上。' }),
  Object.freeze({ id: 'q34', text: '盖上盖子出门，边走边喝。' }),
  Object.freeze({ id: 'q35', text: '新换的豆子带一点果酸，很清爽。' }),
  Object.freeze({ id: 'q36', text: '热拿铁晃了一下，还好没洒出来。' }),
  Object.freeze({ id: 'q37', text: '剩下最后几口，配小块饼干刚好。' }),
  Object.freeze({ id: 'q38', text: '今天没下雨，坐在外摆位喝一杯。' }),
  Object.freeze({ id: 'q39', text: '浓缩兑上冰水，香气往上冒。' }),
  Object.freeze({ id: 'q40', text: '喝完这一杯，杯子留在桌上就好。' })
]);

/* FNV-1a 32 位散列：对日期键稳定、跨端一致，不依赖 Math.random 或本地时区。 */
export function hashDateKey(dateKey) {
  const text = String(dateKey == null ? '' : dateKey);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/* 取某天的咖啡签：dateKey 形如 'YYYY-MM-DD'（北京时间）；空值兜底为今天（北京时间）。
   返回新对象 { id, text }，调用方改动不会污染表。 */
export function pickDailyQuote(dateKey) {
  const raw = typeof dateKey === 'string' ? dateKey.trim() : (dateKey == null ? '' : String(dateKey).trim());
  const key = raw || getTodayDateKey();
  const index = hashDateKey(key) % DAILY_QUOTES.length;
  const quote = DAILY_QUOTES[index];
  return { id: quote.id, text: quote.text };
}

/* 只要签文文本时的便捷函数。 */
export function getQuoteText(dateKey) {
  return pickDailyQuote(dateKey).text;
}

/* ---------- 杯渍环 + 器物解锁 ---------- */
/* 纯计算：只读记录里的 item.quantity / item.name / item.temperature，不碰 DOM、不看时区。 */

export const VESSEL_KEYS = Object.freeze(['mug', 'glass', 'server', 'tumbler']);

export const VESSEL_LABELS = Object.freeze({
  mug: '瓷杯',
  glass: '玻璃杯',
  server: '分享壶',
  tumbler: '随行杯'
});

/* 解锁门槛：冷萃类品名累计 ≥5 杯、手冲类品名累计 ≥3 杯、冰饮累计 ≥20 杯。 */
export const VESSEL_UNLOCK_THRESHOLDS = Object.freeze({ glass: 5, server: 3, tumbler: 20 });

const GLASS_KEYWORDS = Object.freeze(['冷萃', '冷萃咖啡', '冷萃拿铁', '冷泡']);
const SERVER_KEYWORDS = Object.freeze(['手冲', '单品', '滴滤', '挂耳', '手冲咖啡']);

/* 品名归一：NFKC + 小写 + 去掉全部空白，命中任一关键词即算。 */
function normalizeName(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  let text = String(value);
  try { text = text.normalize('NFKC'); } catch (error) { /* 无 normalize 的环境按原文匹配 */ }
  return text.toLowerCase().replace(/\s+/g, '');
}

const GLASS_KEYWORDS_NORM = Object.freeze(GLASS_KEYWORDS.map(normalizeName));
const SERVER_KEYWORDS_NORM = Object.freeze(SERVER_KEYWORDS.map(normalizeName));

function matchesKeyword(text, keywords) {
  if (!text) return false;
  return keywords.some(keyword => keyword && text.includes(keyword));
}

function toRecordList(allRecords) {
  if (!Array.isArray(allRecords)) return [];
  return allRecords.filter(record => record && typeof record === 'object' && !Array.isArray(record));
}

function recordItem(record) {
  return record && typeof record.item === 'object' && record.item !== null && !Array.isArray(record.item)
    ? record.item
    : {};
}

/* 单条记录的杯数：只认正整数 quantity，其余（缺省、布尔、0、负数、小数、非数字）一律按 1 杯计。 */
function recordCups(record) {
  const raw = recordItem(record).quantity;
  if (typeof raw === 'boolean') return 1;
  const quantity = Number(raw);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
}

function isIceRecord(record) {
  return classifyCupTemperature(recordItem(record).temperature) === 'ice';
}

/** 账本累计杯数：Σ item.quantity（非法值按 1 杯）。空账本/非法入参返回 0。 */
export function countLedgerCups(allRecords) {
  let cups = 0;
  for (const record of toRecordList(allRecords)) cups += recordCups(record);
  return cups;
}

/** 杯渍环圈数：≥10 杯 1 圈、≥50 杯 2 圈、≥100 杯 3 圈（封顶 3）；空账本 0 圈。 */
export function resolveCupRings(allRecords) {
  const cups = countLedgerCups(allRecords);
  if (cups >= 100) return 3;
  if (cups >= 50) return 2;
  if (cups >= 10) return 1;
  return 0;
}

/** 各器物当前累计杯数：glass/server 按品名关键词，tumbler 按冰饮，mug 为不属前三类的其余记录。 */
export function countVesselUnlocks(allRecords) {
  const counts = { glass: 0, server: 0, tumbler: 0, mug: 0 };
  for (const record of toRecordList(allRecords)) {
    const cups = recordCups(record);
    const name = normalizeName(recordItem(record).name);
    const isGlass = matchesKeyword(name, GLASS_KEYWORDS_NORM);
    const isServer = matchesKeyword(name, SERVER_KEYWORDS_NORM);
    const isIce = isIceRecord(record);
    if (isGlass) counts.glass += cups;
    if (isServer) counts.server += cups;
    if (isIce) counts.tumbler += cups;
    if (!isGlass && !isServer && !isIce) counts.mug += cups;
  }
  return counts;
}

/**
 * 由最新一条记录决定「想用什么器物」，再用全量记录判断是否已解锁；未解锁一律回退 'mug'。
 * 优先级：冷萃类品名 → glass；手冲类品名 → server；温度为冰 → tumbler；其余 → mug。
 * @param {object} record 最新一条记录
 * @param {object[]} allRecords 全量记录（用于解锁判定）
 * @returns {'mug'|'glass'|'server'|'tumbler'}
 */
export function resolveVessel(record, allRecords) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return 'mug';
  const item = recordItem(record);
  const name = normalizeName(item.name);
  let wanted = 'mug';
  if (matchesKeyword(name, GLASS_KEYWORDS_NORM)) wanted = 'glass';
  else if (matchesKeyword(name, SERVER_KEYWORDS_NORM)) wanted = 'server';
  else if (classifyCupTemperature(item.temperature) === 'ice') wanted = 'tumbler';
  if (wanted === 'mug') return 'mug';
  const counts = countVesselUnlocks(allRecords);
  return counts[wanted] >= VESSEL_UNLOCK_THRESHOLDS[wanted] ? wanted : 'mug';
}
