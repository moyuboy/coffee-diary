/* 个性化外观的纯领域规则：四季纸、一杯一相（温度 × 品类 × 北京时间时段）、杯底有字（每日咖啡签）。
   只做计算：不碰 DOM、不读写 localStorage、不发请求、不看宿主时区。
   所有时间判断统一按北京时间（UTC+8，无夏令时）换算，与 format.js 的 Asia/Shanghai 口径一致。 */
import { getTodayDateKey } from './format.js';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/* ---------- 四季纸 ---------- */

/* 四季主题元数据。themeColor 与 styles/features/personalization.css 的 --paper 一一对应，
   由 appearance-view 写入 <meta name="theme-color">。 */
export const SEASONS = Object.freeze({
  spring: Object.freeze({
    key: 'spring', label: '春樱', months: Object.freeze([3, 4, 5]),
    themeColor: '#F6E9E4', tagline: '樱花落在奶泡上'
  }),
  summer: Object.freeze({
    key: 'summer', label: '夏冰蓝', months: Object.freeze([6, 7, 8]),
    themeColor: '#E6EFF2', tagline: '冰块碰响玻璃杯'
  }),
  autumn: Object.freeze({
    key: 'autumn', label: '秋栗', months: Object.freeze([9, 10, 11]),
    themeColor: '#F3E7D2', tagline: '栗子香漫过纸页'
  }),
  winter: Object.freeze({
    key: 'winter', label: '冬松绿', months: Object.freeze([12, 1, 2]),
    themeColor: '#E6ECE4', tagline: '松枝替杯子挡风'
  })
});

export const SEASON_KEYS = Object.freeze(['spring', 'summer', 'autumn', 'winter']);

/* 供设置下拉框使用的顺序选项：自动 + 四季。 */
export const SEASON_OPTIONS = Object.freeze([
  Object.freeze({ value: 'auto', label: '自动' }),
  ...SEASON_KEYS.map(key => Object.freeze({ value: key, label: SEASONS[key].label }))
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

/* 约 40 条原创中文短签：温柔、生活化、和咖啡有关；不写运势、健康或理财建议。
   同一天固定取同一条，跨天按日期键稳定变化。 */
export const DAILY_QUOTES = Object.freeze([
  Object.freeze({ id: 'q01', text: '今天也辛苦了，先喝一口，再慢慢说。' }),
  Object.freeze({ id: 'q02', text: '杯子空下来的时候，心里可以装满一点风。' }),
  Object.freeze({ id: 'q03', text: '苦一点没关系，回甘正在路上。' }),
  Object.freeze({ id: 'q04', text: '把还没睡醒的那部分，交给这杯热的。' }),
  Object.freeze({ id: 'q05', text: '日子不用太满，八分满的杯子刚好端稳。' }),
  Object.freeze({ id: 'q06', text: '冰块会化，愿你今天的眉头也松一松。' }),
  Object.freeze({ id: 'q07', text: '奶泡轻轻一碰就散，好心情可以留久一点。' }),
  Object.freeze({ id: 'q08', text: '慢慢喝，时间不会因为你坐下来就走得更快。' }),
  Object.freeze({ id: 'q09', text: '你认真生活的样子，比任何拉花都好看。' }),
  Object.freeze({ id: 'q10', text: '先照顾好手里这一杯，再去照顾世界。' }),
  Object.freeze({ id: 'q11', text: '有些答案不在杯底，在你肯停下来那一刻。' }),
  Object.freeze({ id: 'q12', text: '咖啡豆走了很远的路，才刚好遇见今天的你。' }),
  Object.freeze({ id: 'q13', text: '允许自己平凡，像一杯白水，也温温柔柔。' }),
  Object.freeze({ id: 'q14', text: '忙的时候别忘了，你也是个需要被哄的大人。' }),
  Object.freeze({ id: 'q15', text: '今天的花开不开都好，杯子先替你暖手。' }),
  Object.freeze({ id: 'q16', text: '把今天的烦恼搅一搅，让它们沉下去。' }),
  Object.freeze({ id: 'q17', text: '一口苦，一口甜，日子本来就是拼着喝的。' }),
  Object.freeze({ id: 'q18', text: '玻璃杯里的冰会响，你的好心情也会。' }),
  Object.freeze({ id: 'q19', text: '不用每一天都紧绷，偶尔在阳光里发会儿呆。' }),
  Object.freeze({ id: 'q20', text: '你是自己的常客，别怠慢了自己。' }),
  Object.freeze({ id: 'q21', text: '杯底没有大道理，只有一句：今天也谢谢你。' }),
  Object.freeze({ id: 'q22', text: '热饮要趁热，拥抱要趁现在。' }),
  Object.freeze({ id: 'q23', text: '把步子放慢一点，香气才追得上你。' }),
  Object.freeze({ id: 'q24', text: '没关系的，杯沿磕了一个小口，也还能装下月亮。' }),
  Object.freeze({ id: 'q25', text: '今天的你，值得一杯认真冲泡的咖啡。' }),
  Object.freeze({ id: 'q26', text: '心情潮潮的时候，就去晒一晒午后的太阳。' }),
  Object.freeze({ id: 'q27', text: '慢慢来，豆子也是熬过了烘焙才这么香的。' }),
  Object.freeze({ id: 'q28', text: '别急着喝完，中途发呆也是一种正事。' }),
  Object.freeze({ id: 'q29', text: '你可能不知道，有人路过你的生活，闻到了香气。' }),
  Object.freeze({ id: 'q30', text: '今天的风很轻，适合把眉头松开一点。' }),
  Object.freeze({ id: 'q31', text: '生活偶尔酸涩，就当是一杯没加糖的手冲。' }),
  Object.freeze({ id: 'q32', text: '记得给自己留一口，最后一口最甜。' }),
  Object.freeze({ id: 'q33', text: '认真听杯子里的声音，那是生活在轻轻回应你。' }),
  Object.freeze({ id: 'q34', text: '不必成为别人的特调，你做原味就很好。' }),
  Object.freeze({ id: 'q35', text: '世界很大，你只要握得住眼前这一杯就好。' }),
  Object.freeze({ id: 'q36', text: '今晚的月亮，替我把晚安放在你的杯垫上。' }),
  Object.freeze({ id: 'q37', text: '你已经做得很好了，剩下的交给时间。' }),
  Object.freeze({ id: 'q38', text: '糖不必加太多，甜也不必向谁证明。' }),
  Object.freeze({ id: 'q39', text: '今天的咖啡签，写的是：你值得被温柔对待。' }),
  Object.freeze({ id: 'q40', text: '明天的太阳会照常升起，这杯先陪你到今天。' })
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
