/* 全局常量：存储键、模型预设、提示词与内置演示记录。 */
export const TZ = 'Asia/Shanghai';
export const STORAGE_KEY = 'coffee-diary-v1';
export const AI_CONFIG_KEY = 'coffee-diary-ai-config-v1';
export const SYNC_STATE_KEY = 'coffee-diary-github-sync-v1';
export const SYNC_CONFIG_KEY = 'coffee-diary-github-sync-config-v1';
export const PREFERENCES_KEY = 'coffee-diary-preferences-v1';
/* 本地状态与备份文件的结构版本；GitHub 上的 ledger.json 仍保持 version: 1，双向兼容旧账本。 */
export const SCHEMA_VERSION = 2;
export const MAX_AMOUNT = 99999;
export const MAX_QUANTITY = 999;
export const MAX_IMPORT_RECORDS = 5000;
/* 与手写表单、识图整理时的限制保持一致（取两者较宽的值，避免现有正常记录被判无效）。 */
export const TEXT_LIMITS = Object.freeze({
  id: 80, brand: 60, shop: 60, platform: 40, fulfillment: 40, status: 30,
  deliveryNote: 40, remark: 160, name: 60, size: 20, temperature: 10,
  spec: 40, specs: 64, orderedAt: 40
});
export const SEARCH_DEBOUNCE_MS = 150;

export const VISION_PRESETS = {
  openrouter: {
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'google/gemma-4-31b-it:free'
  },
  qwen: {
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.6-plus'
  },
  openai: {
    endpoint: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4.1-mini'
  },
  zhipu: {
    endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    model: 'glm-4.6v-flash'
  },
  doubao: {
    endpoint: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    model: ''
  },
  local: {
    endpoint: 'http://localhost:11434/v1/chat/completions',
    model: ''
  },
  custom: {
    endpoint: '',
    model: ''
  }
};

export const PROVIDER_HELP = {
  openrouter: {
    note: '使用 OpenRouter Key 调用免费模型。',
    key: 'https://openrouter.ai/settings/keys',
    usage: ['查 OpenRouter 额度', 'https://openrouter.ai/settings/credits'],
    hint: '免费模型会轮换。如果当前模型不可用，可改为备用免费模型或 openrouter/free。'
  },
  qwen: {
    note: '默认地址使用北京地域的按量计费 Key。',
    key: 'https://bailian.console.aliyun.com/?apiKey=1#/api-key',
    usage: ['查百炼额度', 'https://bailian.console.aliyun.com/cn-beijing/costing-balance/free-quota'],
    hint: '套餐 Key 需配合订阅控制台显示的专属地址和支持图片的模型。'
  },
  zhipu: {
    note: '智谱官方接口可能限制浏览器跨域直连；若报 CORS 错误，请改用 OpenRouter 或自建网关。',
    key: 'https://open.bigmodel.cn/usercenter/apikeys'
  },
  openai: { key: 'https://platform.openai.com/api-keys' },
  doubao: { key: 'https://console.volcengine.com/ark', hint: '模型名称可填写视觉推理接入点 ID（ep-…）。' },
  local: { note: '按本机服务或自建网关的要求填写 Key。' }
};

/* 识图请求策略：超时覆盖单次请求（含读取响应体），429/5xx 只重试一次。 */
export const VISION_REQUEST_TIMEOUT_MS = 75000;
export const VISION_MAX_RETRIES = 1;
export const VISION_RETRY_DEFAULT_DELAY_MS = 1200;
export const VISION_MAX_RETRY_AFTER_MS = 30000;
export const VISION_MAX_TOKENS = 2048;
export const VISION_IMAGE_MAX_BYTES = 15 * 1024 * 1024;
export const VISION_IMAGE_TYPES = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/webp': 'webp'
});
export const VISION_IMAGE_EXTENSIONS = Object.freeze({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' });
export const VISION_IMAGE_FORMAT_MESSAGE = '仅支持 PNG / JPG / WebP 图片；HEIC、GIF 等格式请先在手机相册中转为 JPG，或重新截图后再上传';

export const VISION_SYSTEM_PROMPT = '你是一个严谨的中文咖啡订单 OCR 助手。你的任务是从订单截图里提取信息，并严格按指定 JSON 格式输出；只输出 JSON，不要输出解释、Markdown 代码块或多余文字。不要识别或输出收货人姓名、收货地址、手机号等隐私信息。';
export const VISION_USER_PROMPT = `请识别这张咖啡订单截图并输出一个 JSON 对象。字段结构如下（金额单位为元，纯数字，保留两位小数）：
{
  "id": "订单号，只保留数字和字母；没有则空字符串",
  "orderedAt": "带 +08:00 时区的 ISO 时间，如 2026-12-15T09:18:16+08:00；没有则空字符串",
  "brand": "咖啡品牌，如 瑞幸咖啡；没有则空字符串",
  "shop": "门店名，如 三鲁公路店；没有则空字符串",
  "platform": "下单平台，如 闪购、美团、饿了么；没有则空字符串",
  "fulfillment": "配送方式，如 商家自配送、平台配送；没有则空字符串",
  "status": "订单状态，如 已送达；没有则空字符串",
  "deliveryNote": "送达时间说明，如 尽快送达；没有则空字符串",
  "item": {
    "name": "咖啡名称，不要带杯型后缀",
    "size": "杯型，如 大杯、中杯；没有则空字符串",
    "temperature": "只能是 热、冰、常温 或空字符串",
    "specs": ["不另外加糖", "鲜牛奶"],
    "quantity": 1,
    "originalPrice": 0,
    "paidPrice": 0
  },
  "fees": { "packaging": 0, "deliveryOriginal": 0, "deliveryPaid": 0 },
  "discounts": { "item": 0, "delivery": 0, "coupon": 0 },
  "totals": { "original": 0, "discount": 0, "paid": 0 },
  "remark": "备注；没有则空字符串"
}
识别与计算要求：
1. 只提取截图真实出现的信息，不要编造；看不清的字符串留空。
2. 字段含义：item.originalPrice 是商品原价（不含打包费与配送费）；item.paidPrice 是商品实付；fees.packaging 是打包费；fees.deliveryOriginal 是配送费原价；fees.deliveryPaid 是配送费实付；discounts.item 是商品优惠；discounts.delivery 是配送费优惠；discounts.coupon 是红包/抵用券；totals.original 是总价；totals.discount 是总优惠；totals.paid 是实付合计。
3. 金额必须同时满足：
   totals.original = item.originalPrice + fees.packaging + fees.deliveryOriginal
   totals.discount = discounts.item + discounts.delivery + discounts.coupon
   totals.paid = totals.original - totals.discount = item.paidPrice + fees.packaging + fees.deliveryPaid
   fees.deliveryPaid = fees.deliveryOriginal - discounts.delivery
   item.paidPrice = item.originalPrice - discounts.item - discounts.coupon
4. 截图没有打包费或配送费时，对应费用填 0；没有某项优惠时，对应优惠填 0。如果截图只给出“实付”而没有拆分，按总价、总优惠和已知费用推算；无法拆分时，把打包费、配送费及其优惠都填 0，令 item.originalPrice = totals.original、discounts.coupon = totals.discount、item.paidPrice = totals.paid，保证等式成立。
5. orderedAt 只看到分钟就补全为 :00；年份不要猜。
6. item.specs 保留截图中除杯型和温度以外的规格/口味，每个规格单独一项；temperature 单独填写。
7. 不要输出收货地址、收货人、手机号。`;

/* 旧版内置的截图记录：仅用于把旧浏览器里的本地数据一次性迁入普通记录（manualRecords）。
   新版本不再在每次打开时自动补回这些记录，所有记录都可编辑、删除并随 GitHub 账本同步。 */
export const COFFEE_RECORDS = [
  {
    id: 'DEMO-ORDER-0001',
    source: 'seed',
    orderedAt: '2026-12-15T09:18:16.820+08:00',
    brand: '瑞幸咖啡',
    shop: '三鲁公路店',
    platform: '闪购',
    fulfillment: '商家自配送',
    status: '已送达',
    deliveryNote: '尽快送达',
    item: {
      name: '丝绒拿铁',
      size: '大杯',
      temperature: '热',
      specs: ['不另外加糖', '意式拼配', '默认浓度', '鲜牛奶'],
      quantity: 1,
      originalPrice: 25,
      paidPrice: 12.9
    },
    fees: { packaging: 1, deliveryOriginal: 6, deliveryPaid: 0.5 },
    discounts: { item: 5.1, delivery: 5.5, coupon: 7 },
    totals: { original: 32, discount: 17.6, paid: 14.4 },
    remark: '依据餐量提供餐具'
  }
];

export const SEED_IDS = new Set(COFFEE_RECORDS.map(record => record.id));
/* 旧版内置记录的订单号曾出现在公开源码里，现已替换为虚构的演示编号，源码中不再保留旧号码。
   为了让旧浏览器里以旧订单号为 key 的 seedOverrides 仍能一次性迁移，这里只保存旧号码的
   64 位 FNV-1a 指纹（不可读），运行时对新旧候选 key 做同样的哈希即可对上号。 */
export const LEGACY_SEED_IDS = new Map([
  ['a893fedc311bbc02', 'DEMO-ORDER-0001']
]);

export function legacySeedIdFor(key) {
  const text = String(key == null ? '' : key);
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return LEGACY_SEED_IDS.get(hash.toString(16).padStart(16, '0')) || '';
}
