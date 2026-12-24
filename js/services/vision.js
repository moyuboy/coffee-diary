/* 识图 I/O 服务：AI 配置、图片预处理与模型请求（超时/重试/取消）。
   只负责浏览器存储、图片编码与网络请求；模型 JSON 解析、错误分类与提示文案在
   domain/vision-record.js。本模块不操作页面 DOM、不弹窗，也不读写账本或同步配置。 */
import {
  AI_CONFIG_KEY, VISION_PRESETS, PROVIDER_HELP,
  VISION_REQUEST_TIMEOUT_MS, VISION_MAX_RETRIES, VISION_RETRY_DEFAULT_DELAY_MS, VISION_MAX_RETRY_AFTER_MS,
  VISION_MAX_TOKENS, VISION_IMAGE_MAX_BYTES, VISION_IMAGE_TYPES, VISION_IMAGE_EXTENSIONS,
  VISION_IMAGE_FORMAT_MESSAGE, VISION_SYSTEM_PROMPT, VISION_USER_PROMPT
} from '../config.js';
import {
  createVisionError, isVisionCancelled, parseVisionCompletionPayload, visionErrorDetailFromPayload,
  buildVisionHttpError, parseRetryAfterMs, isRetryableVisionStatus
} from '../domain/vision-record.js';

export { VISION_PRESETS, PROVIDER_HELP };

/* ---------- 存储与 AI 配置 ---------- */

function defaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch (error) {
    return null;
  }
}

/* 显式传入 storage（包括 null）时按传入值使用；未传时才探测 window.localStorage。 */
function resolveStorage(storage) {
  return storage === undefined ? defaultStorage() : storage;
}

export function createDefaultAiConfig() {
  return { provider: 'openrouter', ...VISION_PRESETS.openrouter, apiKey: '', rememberKey: false };
}

/* 读取 AI 配置。兼容旧版没有 schema 字段的配置；只有 rememberKey === true 时才把已保存的
   apiKey 读入内存，其余情况一律返回空 Key，即使 localStorage 里残留 apiKey 也不使用。 */
export function loadAiConfig(storage) {
  const fallback = createDefaultAiConfig();
  const target = resolveStorage(storage);
  if (!target) return fallback;
  try {
    const raw = target.getItem(AI_CONFIG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    const provider = Object.prototype.hasOwnProperty.call(VISION_PRESETS, parsed.provider) ? parsed.provider : 'custom';
    const preset = VISION_PRESETS[provider];
    const endpoint = typeof parsed.endpoint === 'string' && parsed.endpoint.trim() ? parsed.endpoint.trim() : preset.endpoint;
    const savedModel = typeof parsed.model === 'string' ? parsed.model.trim() : preset.model;
    const model = endpoint === VISION_PRESETS.qwen.endpoint && savedModel === 'qwen-vl-plus'
      ? VISION_PRESETS.qwen.model
      : savedModel;
    return {
      provider,
      endpoint,
      model,
      apiKey: parsed.rememberKey === true && typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      rememberKey: Boolean(parsed.rememberKey)
    };
  } catch (error) {
    return fallback;
  }
}

/* 保存 AI 配置到 AI_CONFIG_KEY（只写这一个 key）。未勾选「记住」或 Key 为空时，不把 Key 写入
   存储；之前保存过的 Key 会被本次写入覆盖掉。返回是否写入成功。 */
export function saveAiConfig(config, storage) {
  const target = resolveStorage(storage);
  if (!target || !config || typeof config !== 'object') return false;
  const rememberKey = Boolean(config.rememberKey);
  const stored = {
    provider: config.provider,
    endpoint: config.endpoint,
    model: config.model,
    rememberKey
  };
  if (rememberKey && typeof config.apiKey === 'string' && config.apiKey) stored.apiKey = config.apiKey;
  try {
    target.setItem(AI_CONFIG_KEY, JSON.stringify(stored));
    return true;
  } catch (error) {
    /* 配置保存失败时不影响本次会话使用 */
    return false;
  }
}

/* 取消记住、切换服务商或修改接口地址时，立即抹掉本机配置里的旧 Key，保留 provider/endpoint/model。
   返回是否真的移除了一个已保存的 apiKey（没有可清除的 Key 时返回 false）。 */
export function forgetSavedAiKey(storage) {
  const target = resolveStorage(storage);
  if (!target) return false;
  let parsed = null;
  try {
    const raw = target.getItem(AI_CONFIG_KEY);
    if (!raw) return false;
    parsed = JSON.parse(raw);
  } catch (error) {
    /* JSON 损坏时也尽力 removeItem，避免残留。 */
    try { target.removeItem(AI_CONFIG_KEY); } catch (removeError) { /* 忽略 */ }
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const hadKey = Object.prototype.hasOwnProperty.call(parsed, 'apiKey');
  if (parsed.rememberKey !== true && !hadKey) return false;

  /* 先直接 removeItem（配额满 setItem 抛错时 removeItem 往往仍能成功），
     再 best-effort 写回不含 apiKey 的配置；setItem 失败也不会让 Key 复活。 */
  let removed = true;
  try {
    target.removeItem(AI_CONFIG_KEY);
  } catch (error) {
    removed = false;
  }
  const clean = {
    provider: typeof parsed.provider === 'string' ? parsed.provider : 'openrouter',
    endpoint: typeof parsed.endpoint === 'string' ? parsed.endpoint : '',
    model: typeof parsed.model === 'string' ? parsed.model : '',
    rememberKey: false
  };
  try {
    target.setItem(AI_CONFIG_KEY, JSON.stringify(clean));
  } catch (error) { /* setItem 失败也没关系：removeItem 已经把 Key 删了 */ }

  if (!removed) {
    /* removeItem 抛错（如 SecurityError）时复核存储里是否仍有 Key，如实返回是否清干净。 */
    try {
      const rawAfter = target.getItem(AI_CONFIG_KEY);
      if (rawAfter) {
        const after = JSON.parse(rawAfter);
        if (after && (Object.prototype.hasOwnProperty.call(after, 'apiKey') || after.rememberKey === true)) return false;
      }
    } catch (error) { return false; }
  }
  return hadKey;
}

/* 允许使用明文 http 的本机回环主机（WHATWG URL 的 hostname：IPv6 带方括号、已转小写）。 */
const VISION_LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const VISION_ENDPOINT_SCHEME_MESSAGE = 'API 地址需要以 https:// 开头（仅本机 localhost、127.0.0.1 或 [::1] 可使用 http://）';
const VISION_ENDPOINT_INSECURE_MESSAGE = '为保证 API Key 安全，API 地址必须使用 https://；只有本机 localhost、127.0.0.1 或 [::1] 可以使用 http://';

/* 校验识图配置；通过返回空字符串，否则返回可直接展示的中文错误。
   requestVisionCompletion 会把 API Key 放进 Authorization 头发给 endpoint，因此只允许 https；
   仅本机回环地址 localhost / 127.0.0.1 / [::1] 例外允许 http（保留 http://localhost:11434 预设）。 */
export function validateVisionConfig(config) {
  if (!config || typeof config !== 'object') return '请填写 API 地址';
  const endpoint = typeof config.endpoint === 'string' ? config.endpoint : '';
  const model = typeof config.model === 'string' ? config.model : '';
  const apiKey = typeof config.apiKey === 'string' ? config.apiKey : '';
  if (!endpoint) return '请填写 API 地址';
  if (!/^https?:\/\//i.test(endpoint)) return VISION_ENDPOINT_SCHEME_MESSAGE;
  let url;
  try {
    url = new URL(endpoint);
    if (!url.hostname) return 'API 地址格式不正确';
  } catch (error) {
    return 'API 地址格式不正确';
  }
  const isHttps = url.protocol === 'https:';
  const isLocalHttp = url.protocol === 'http:' && VISION_LOCAL_HTTP_HOSTS.has(url.hostname);
  if (!isHttps && !isLocalHttp) return VISION_ENDPOINT_INSECURE_MESSAGE;
  if (!model) return '请填写模型名称或推理接入点 ID';
  if (!apiKey && config.provider !== 'local' && config.provider !== 'custom') {
    return '请填写当前服务商的 API Key';
  }
  if (endpoint === VISION_PRESETS.qwen.endpoint) {
    if (apiKey.startsWith('sk-sp-')) return '当前地址需要北京地域的百炼按量计费 API Key。套餐 Key 请使用订阅控制台显示的专属 OpenAI 兼容地址。';
    if (model === 'qwen-vl-plus') return `百炼模型 qwen-vl-plus 已下线，请将模型名称改为 ${VISION_PRESETS.qwen.model}。`;
  }
  return '';
}

/* ---------- 图片类型与预处理 ---------- */

export function createVisionImageError(message) {
  const error = new Error(message);
  error.code = 'VISION_IMAGE_ERROR';
  return error;
}

/* 只接受 PNG / JPG / WebP。MIME 明确时以 MIME 为准；MIME 为空或 application/octet-stream
   （部分手机/剪贴板来源）时才用扩展名兜底。HEIC、GIF 等一律返回空字符串。 */
export function getVisionImageType(file) {
  if (!file) return '';
  const mime = String(file.type || '').split(';')[0].trim().toLowerCase();
  if (mime && mime !== 'application/octet-stream') return VISION_IMAGE_TYPES[mime] ? mime : '';
  const name = String(file.name || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  const extension = dot >= 0 ? name.slice(dot + 1) : '';
  return VISION_IMAGE_EXTENSIONS[extension] || '';
}

export const MAX_IMAGE_PIXELS = 40000000;
export const MAX_IMAGE_SIDE = 32768;
export const VISION_RESPONSE_MAX_BYTES = 4 * 1024 * 1024;

function assertImageDimensionsAllowed(width, height) {
  if (!width || !height || width <= 0 || height <= 0) return;
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS) {
    throw createVisionImageError('图片像素过大，请先裁剪或压缩后再上传');
  }
}

/* 只读取文件前 64KB 解析 PNG / JPEG / WebP 头部宽高（不解码全图，防小体积解压炸弹）。
   解析不出时返回 null（由调用方在 Image 解码后再兜底检查 naturalWidth×naturalHeight）。 */
export async function readImageDimensionsHeader(file) {
  if (!file || typeof file.slice !== 'function') return null;
  let buffer;
  try {
    buffer = await file.slice(0, 65536).arrayBuffer();
  } catch (error) {
    return null;
  }
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 4) return null;
  const view = new DataView(buffer);
  const ascii = (start, len) => {
    let out = '';
    for (let i = 0; i < len && start + i < bytes.length; i += 1) out += String.fromCharCode(bytes[start + i]);
    return out;
  };
  try {
    /* PNG：89 50 4E 47 签名 + IHDR，偏移 16 大端 width / 20 大端 height */
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47
      && bytes.length >= 24 && ascii(12, 4) === 'IHDR') {
      return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
    }
    /* JPEG：FF D8 后遍历 marker 找 SOF 段（跳过 C4/C8/CC 非 SOF） */
    if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
      const sofMarkers = new Set([0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF]);
      let offset = 2;
      while (offset + 3 < bytes.length) {
        if (bytes[offset] !== 0xFF) { offset += 1; continue; }
        while (offset < bytes.length && bytes[offset] === 0xFF) offset += 1;
        if (offset >= bytes.length) break;
        const marker = bytes[offset];
        offset += 1;
        if (marker === 0xD8 || (marker >= 0xD0 && marker <= 0xD7) || marker === 0x01) continue;
        if (marker === 0xD9 || marker === 0xDA) break;
        if (offset + 2 > bytes.length) break;
        const segmentLength = view.getUint16(offset, false);
        if (segmentLength < 2) break;
        if (sofMarkers.has(marker) && offset + 7 <= bytes.length) {
          const height = view.getUint16(offset + 3, false);
          const width = view.getUint16(offset + 5, false);
          return { width, height };
        }
        offset += segmentLength;
      }
      return null;
    }
    /* WebP：RIFF....WEBP，再按 VP8X / VP8 / VP8L 子块解析 */
    if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' && bytes.length >= 30) {
      const chunkType = ascii(12, 4);
      if (chunkType === 'VP8X') {
        const width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16);
        const height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16);
        return { width, height };
      }
      if (chunkType === 'VP8 ' && bytes[23] === 0x9D && bytes[24] === 0x01 && bytes[25] === 0x2A) {
        return { width: view.getUint16(26, true) & 0x3FFF, height: view.getUint16(28, true) & 0x3FFF };
      }
      if (chunkType === 'VP8L' && bytes[20] === 0x2F) {
        const bits = view.getUint32(21, true);
        return { width: (bits & 0x3FFF) + 1, height: ((bits >>> 14) & 0x3FFF) + 1 };
      }
    }
  } catch (error) {
    return null;
  }
  return null;
}

/* 带 4MB 字节上限地读取响应体：优先 content-length 预检 + body.getReader() 流式累计；
   极简 mock 无 getReader 时回退 response.text() 后按长度兜底。 */
async function readVisionResponseText(response) {
  const contentLength = response && response.headers && typeof response.headers.get === 'function'
    ? Number(response.headers.get('content-length'))
    : NaN;
  if (Number.isFinite(contentLength) && contentLength > VISION_RESPONSE_MAX_BYTES) {
    if (response.body && typeof response.body.cancel === 'function') {
      try { await response.body.cancel(); } catch (error) { /* 忽略取消失败 */ }
    }
    throw createVisionError('模型返回内容过大，已停止读取', 'VISION_BAD_RESPONSE');
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let totalBytes = 0;
    let text = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value || 0);
        totalBytes += chunk.byteLength;
        if (totalBytes > VISION_RESPONSE_MAX_BYTES) {
          try { await reader.cancel(); } catch (error) { /* 忽略 cancel 失败 */ }
          throw createVisionError('模型返回内容过大，已停止读取', 'VISION_BAD_RESPONSE');
        }
        text += decoder.decode(chunk, { stream: true });
      }
      text += decoder.decode();
      return text;
    } finally {
      try { reader.releaseLock(); } catch (error) { /* 已释放 */ }
    }
  }
  const text = await response.text();
  if (text && text.length > 4500000) {
    throw createVisionError('模型返回内容过大，已停止读取', 'VISION_BAD_RESPONSE');
  }
  return text;
}

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(createVisionImageError('无法读取这张图片，请换一张有效的 PNG / JPG / WebP 图片'));
    image.src = url;
  });
}

function encodeVisionImage(image, sourceX, sourceY, sourceWidth, sourceHeight, width, height) {
  try {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      throw createVisionImageError('图片尺寸无效，请换一张 PNG / JPG / WebP 图片');
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas context unavailable');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    if (!dataUrl || dataUrl.indexOf('data:image/') !== 0) throw new Error('canvas encode failed');
    return dataUrl;
  } catch (error) {
    if (error && error.code === 'VISION_IMAGE_ERROR') throw error;
    throw createVisionImageError('浏览器处理这张图片时出错，请换一张 PNG / JPG / WebP 图片，或先压缩后再试');
  }
}

/* 归一化裁剪框：{ x, y, width, height } 相对原图、归一化 0–1、左上角原点。
   非对象、任一坐标不是有限数字、宽高 ≤ 0、越界（负数或超出整图）一律返回 null，调用方按「不裁剪」处理。 */
export function normalizeCrop(crop) {
  if (!crop || typeof crop !== 'object' || Array.isArray(crop)) return null;
  const { x, y, width, height } = crop;
  const values = [x, y, width, height];
  if (!values.every(value => typeof value === 'number' && Number.isFinite(value))) return null;
  if (width <= 0 || height <= 0) return null;
  if (x < 0 || y < 0) return null;
  /* 允许 1e-6 量级的浮点误差，避免 0.1 + 0.9 !== 1 这类误判。 */
  const epsilon = 1e-6;
  if (x + width > 1 + epsilon || y + height > 1 + epsilon) return null;
  return { x, y, width, height };
}

/* 把归一化裁剪框落到原图像素上；不裁剪或框住整图时返回整图矩形（cropped=false）。 */
function resolveCropSource(crop, fullWidth, fullHeight) {
  if (!crop) return { x: 0, y: 0, width: fullWidth, height: fullHeight, cropped: false };
  const x = Math.min(fullWidth - 1, Math.max(0, Math.round(crop.x * fullWidth)));
  const y = Math.min(fullHeight - 1, Math.max(0, Math.round(crop.y * fullHeight)));
  const right = Math.min(fullWidth, Math.max(x + 1, Math.round((crop.x + crop.width) * fullWidth)));
  const bottom = Math.min(fullHeight, Math.max(y + 1, Math.round((crop.y + crop.height) * fullHeight)));
  const width = Math.max(1, right - x);
  const height = Math.max(1, bottom - y);
  const cropped = !(x === 0 && y === 0 && width === fullWidth && height === fullHeight);
  return { x, y, width, height, cropped };
}

/* 用浏览器 Image + canvas 预处理截图：
   - 可选 options.crop（相对原图的归一化 0–1 坐标）在缩放与长图分段之前生效；裁剪无效时等同不传。
   - 普通图：长边压到 2048，编码一次 JPEG（0.86）。
   - 长截图（高 >= 宽 2.5 倍且高 > 2048）：按旧逻辑直接从原图裁切编码重叠的 direct tiles（最多 6 段），
     再单独生成一张长边 480 的小预览；不会先把整张长图编码再丢弃。
   返回 { dataUrl, imageDataUrls, originalWidth, originalHeight, bytes, cropped, sentWidth, sentHeight }，
   失败抛 VISION_IMAGE_ERROR。originalWidth/originalHeight 始终是原图尺寸；sentWidth/sentHeight 是实际
   发送的像素尺寸（单图为编码尺寸，长图分段时为整段缩放后的尺寸）。 */
export async function prepareImagePayload(file, options = {}) {
  if (!file) throw createVisionImageError('请选择一张订单截图');
  if (!getVisionImageType(file)) throw createVisionImageError(VISION_IMAGE_FORMAT_MESSAGE);
  if (Number(file.size) > VISION_IMAGE_MAX_BYTES) {
    throw createVisionImageError('图片超过 15 MB，请压缩或裁剪后再上传');
  }
  const crop = normalizeCrop(options && typeof options === 'object' && !Array.isArray(options) ? options.crop : null);
  /* 全量解码前先读头部尺寸拦截像素炸弹（如 30000×30000 纯色 PNG）。 */
  const header = await readImageDimensionsHeader(file);
  if (header) assertImageDimensionsAllowed(header.width, header.height);
  let objectUrl = '';
  try {
    objectUrl = URL.createObjectURL(file);
    const image = await loadImageElement(objectUrl);
    const originalWidth = image.naturalWidth || image.width;
    const originalHeight = image.naturalHeight || image.height;
    if (!originalWidth || !originalHeight) throw createVisionImageError('图片尺寸无效，请换一张 PNG / JPG / WebP 图片');
    assertImageDimensionsAllowed(originalWidth, originalHeight);
    /* 裁剪后的区域是后续缩放与分段计算的基准；不裁剪时就是整图，调用参数与旧版逐项相同。 */
    const source = resolveCropSource(crop, originalWidth, originalHeight);
    const sourceX = source.x;
    const sourceY = source.y;
    const sourceWidth = source.width;
    const sourceHeight = source.height;
    const maxSide = 2048;
    const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    let dataUrl = '';
    let imageDataUrls = [];
    let sentWidth = width;
    let sentHeight = height;

    if (sourceHeight >= sourceWidth * 2.5 && sourceHeight > maxSide) {
      const overlap = 96;
      const maxTiles = 6;
      const tileScale = Math.min(1, 1200 / sourceWidth, (maxTiles * (maxSide - overlap) + overlap) / sourceHeight);
      const scaledHeight = Math.floor(sourceHeight * tileScale);
      if (scaledHeight > maxSide) {
        const tileWidth = Math.max(1, Math.round(sourceWidth * tileScale));
        const tileCount = Math.ceil((scaledHeight - overlap) / (maxSide - overlap));
        const step = Math.ceil((scaledHeight - overlap) / tileCount);
        for (let top = 0; top < scaledHeight - overlap; top += step) {
          const tileHeight = Math.min(step + overlap, scaledHeight - top);
          imageDataUrls.push(encodeVisionImage(image, sourceX, sourceY + top / tileScale, sourceWidth, tileHeight / tileScale, tileWidth, tileHeight));
        }
        sentWidth = tileWidth;
        sentHeight = scaledHeight;
        /* 分段图只生成一张小预览图，不再先整张编码再丢弃重编码。 */
        const previewScale = Math.min(1, 480 / Math.max(sourceWidth, sourceHeight));
        const previewWidth = Math.max(1, Math.round(sourceWidth * previewScale));
        const previewHeight = Math.max(1, Math.round(sourceHeight * previewScale));
        dataUrl = encodeVisionImage(image, sourceX, sourceY, sourceWidth, sourceHeight, previewWidth, previewHeight);
      }
    }
    if (!imageDataUrls.length) {
      dataUrl = encodeVisionImage(image, sourceX, sourceY, sourceWidth, sourceHeight, width, height);
      imageDataUrls = [dataUrl];
      sentWidth = width;
      sentHeight = height;
    }

    const bytes = imageDataUrls.reduce((total, url) => total + Math.round((url.length - url.indexOf(',') - 1) * 3 / 4), 0);
    return { dataUrl, imageDataUrls, originalWidth, originalHeight, bytes, cropped: source.cropped, sentWidth, sentHeight };
  } catch (error) {
    if (error && error.code === 'VISION_IMAGE_ERROR') throw error;
    throw createVisionImageError('图片处理失败，请确认是有效的 PNG / JPG / WebP 图片后重试');
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/* ---------- 请求超时/重试的异步 helpers ---------- */

function timersOf(timers) {
  const source = timers || {};
  return {
    setTimeout: typeof source.setTimeout === 'function' ? source.setTimeout : globalThis.setTimeout.bind(globalThis),
    clearTimeout: typeof source.clearTimeout === 'function' ? source.clearTimeout : globalThis.clearTimeout.bind(globalThis)
  };
}

/* 可取消的等待：用于 429/502/503/504 重试前等待 Retry-After（或默认延迟）。取消时抛 VISION_CANCELLED。 */
export function waitForVisionRetry(ms, signal, timers = {}) {
  const { setTimeout: setT, clearTimeout: clearT } = timersOf(timers);
  return new Promise((resolve, reject) => {
    const cancel = () => createVisionError('已取消识图', 'VISION_CANCELLED', 'VisionCancelledError');
    if (signal && signal.aborted) {
      reject(cancel());
      return;
    }
    let timer = null;
    const onAbort = () => {
      if (timer !== null) clearT(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(cancel());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setT(() => {
      timer = null;
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
  });
}

/* 单次尝试的 AbortController：用户取消会中止请求；单次超时也会中止并标记 timedOut。 */
export function createVisionAttempt(userSignal, timeoutMs = VISION_REQUEST_TIMEOUT_MS, timers = {}) {
  const { setTimeout: setT, clearTimeout: clearT } = timersOf(timers);
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;
  const onAbort = () => controller.abort();
  if (userSignal) {
    if (userSignal.aborted) controller.abort();
    else userSignal.addEventListener('abort', onAbort, { once: true });
  }
  timer = setT(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup() {
      if (timer !== null) clearT(timer);
      if (userSignal) userSignal.removeEventListener('abort', onAbort);
    }
  };
}

/* ---------- 模型请求 ---------- */

function defaultFetchImpl() {
  if (typeof window !== 'undefined' && typeof window.fetch === 'function') return window.fetch.bind(window);
  if (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
  return null;
}

/* options.retryDelay：可选 number 或 ({ attempt, status }) => number，仅在响应没有可用的
   Retry-After 时作为重试等待毫秒数（默认 VISION_RETRY_DEFAULT_DELAY_MS），主要便于测试。 */
function resolveRetryDelay(option, info) {
  if (typeof option === 'number' && Number.isFinite(option)) return Math.max(0, option);
  if (typeof option === 'function') {
    try {
      const value = Number(option(info));
      if (Number.isFinite(value)) return Math.max(0, value);
    } catch (error) {
      /* 自定义延迟计算失败时回退到默认延迟 */
    }
  }
  return VISION_RETRY_DEFAULT_DELAY_MS;
}

function createIdempotencyKey() {
  try {
    const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID();
  } catch (error) { /* 回退随机串 */ }
  return 'vision-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

/* 请求 OpenAI 兼容的 chat/completions 识图接口。
   - 单次尝试（含读取响应体）最长 timeoutMs（默认 75s），与用户取消 signal 区分；
   - 仅 429/502/503/504 最多重试一次（VISION_MAX_RETRIES，500 不重试避免重复计费），带同一 Idempotency-Key；
     Retry-After 支持秒数/HTTP 日期并封顶 30s；redirect:'error' 禁止跨源重定向转发截图，credentials:'omit'；
   - 返回 { answer, finishReason, refusal, reasoning, elapsedMs }，失败抛 VisionError。
   可注入 options.fetchImpl / options.fetch、options.setTimeout / options.clearTimeout、
   options.retryDelay、options.waitForRetry、options.onRetry、options.timeoutMs、options.maxRetries、
   options.maxRetryAfterMs。 */
export async function requestVisionCompletion(config, imageDataUrls, signal, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = 'Bearer ' + config.apiKey;
  /* 整次 requestVisionCompletion（含其内部重试）共用同一个 Idempotency-Key，供网关幂等去重。 */
  headers['Idempotency-Key'] = createIdempotencyKey();
  const images = Array.isArray(imageDataUrls) ? imageDataUrls : [];
  const prompt = images.length > 1
    ? VISION_USER_PROMPT + '\n这些图片是同一张订单截图从上往下截取的连续片段，相邻片段有重叠。请合并识别，重叠的内容只计算一次。'
    : VISION_USER_PROMPT;
  const payload = {
    model: config.model,
    stream: false,
    max_tokens: VISION_MAX_TOKENS,
    messages: [
      { role: 'system', content: VISION_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          ...images.map(url => ({ type: 'image_url', image_url: { url } }))
        ]
      }
    ]
  };
  if (config.endpoint === VISION_PRESETS.qwen.endpoint && config.model === VISION_PRESETS.qwen.model) {
    payload.enable_thinking = false;
  }
  /* 保守策略：只设 max_tokens，不强制 response_format，避免不支持 json_object 的网关直接报错；
     返回内容由 extractJsonObject 做多对象/解释文字/代码块的容错提取。 */
  const timeoutMs = options.timeoutMs == null ? VISION_REQUEST_TIMEOUT_MS : options.timeoutMs;
  const maxRetries = options.maxRetries == null ? VISION_MAX_RETRIES : options.maxRetries;
  const maxRetryAfterMs = options.maxRetryAfterMs == null ? VISION_MAX_RETRY_AFTER_MS : options.maxRetryAfterMs;
  const fetchImpl = options.fetchImpl || options.fetch || defaultFetchImpl();
  if (typeof fetchImpl !== 'function') {
    throw createVisionError('当前环境不支持网络请求，无法识图', 'VISION_NO_FETCH');
  }
  const timers = timersOf(options);
  const waitImpl = typeof options.waitForRetry === 'function'
    ? options.waitForRetry
    : (ms, sig) => waitForVisionRetry(ms, sig, timers);
  const onRetry = typeof options.onRetry === 'function' ? options.onRetry : null;
  const startedAt = Date.now();
  let data = null;
  for (let attempt = 0; ; attempt += 1) {
    if (signal && signal.aborted) throw createVisionError('已取消识图', 'VISION_CANCELLED', 'VisionCancelledError');
    const attemptControl = createVisionAttempt(signal, timeoutMs, timers);
    let response;
    let rawText;
    try {
      response = await fetchImpl(config.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        redirect: 'error',
        credentials: 'omit',
        signal: attemptControl.signal
      });
      try {
        rawText = await readVisionResponseText(response);
      } catch (bodyError) {
        if (!response.ok && bodyError && bodyError.code === 'VISION_BAD_RESPONSE') {
          /* HTTP 错误响应体超大时只丢弃 detail，保留状态码的重试与报错分类。 */
          rawText = '';
        } else {
          throw bodyError;
        }
      }
    } catch (error) {
      if (attemptControl.timedOut()) {
        throw createVisionError(
          `识图超时：模型或网络在 ${Math.round(timeoutMs / 1000)} 秒内没有完成响应。请检查网络后重试，或更换更快的视觉模型。`,
          'VISION_TIMEOUT',
          'VisionTimeoutError'
        );
      }
      if ((signal && signal.aborted) || isVisionCancelled(error)) {
        throw createVisionError('已取消识图', 'VISION_CANCELLED', 'VisionCancelledError');
      }
      if (error && error.code === 'VISION_BAD_RESPONSE') throw error;
      throw createVisionError('请求没有发出去或响应中断：请检查网络、API 地址，或服务商是否允许浏览器跨域（CORS）调用。', 'VISION_NETWORK');
    } finally {
      attemptControl.cleanup();
    }
    data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch (error) {
      data = null;
    }
    if (!response.ok) {
      const detail = visionErrorDetailFromPayload(data, rawText);
      if (isRetryableVisionStatus(response.status) && attempt < maxRetries) {
        const rawRetryAfter = response.headers && typeof response.headers.get === 'function'
          ? response.headers.get('Retry-After')
          : null;
        const parsedRetryAfter = parseRetryAfterMs(rawRetryAfter, maxRetryAfterMs);
        const waitMs = parsedRetryAfter == null
          ? resolveRetryDelay(options.retryDelay, { attempt: attempt + 1, status: response.status })
          : parsedRetryAfter;
        if (onRetry) onRetry({ attempt: attempt + 1, status: response.status, waitMs, phase: 'wait' });
        try {
          await waitImpl(waitMs, signal);
        } catch (error) {
          if ((signal && signal.aborted) || isVisionCancelled(error)) {
            throw createVisionError('已取消识图', 'VISION_CANCELLED', 'VisionCancelledError');
          }
          throw error;
        }
        if (onRetry) onRetry({ attempt: attempt + 1, status: response.status, waitMs: 0, phase: 'start' });
        continue;
      }
      throw createVisionError(buildVisionHttpError(response.status, detail, config, attempt > 0), 'VISION_HTTP_' + response.status);
    }
    if (!data) throw createVisionError('接口返回的内容不是有效 JSON，请检查 API 地址或稍后重试', 'VISION_BAD_RESPONSE');
    break;
  }
  const parsed = parseVisionCompletionPayload(data);
  return { ...parsed, elapsedMs: Date.now() - startedAt };
}
