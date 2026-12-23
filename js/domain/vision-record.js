import {
  MAX_AMOUNT, MAX_QUANTITY, VISION_PRESETS,
  VISION_MAX_RETRY_AFTER_MS, VISION_RETRY_DEFAULT_DELAY_MS
} from '../config.js';
import { toCents, sanitizeText, sanitizeOrderId, parseMoneyLoose, normalizeTemperature } from './format.js';
import { validateRecord, normalizeVisionOrderedAt, parseSpecs } from './records.js';

export const MAX_VISION_TEXT_CHARS = 524288;

export function simplifyVisionRecord(record) {
  let paid = toCents(record.totals.paid) > 0 ? toCents(record.totals.paid) : null;
  if (paid === null && toCents(record.item.paidPrice) > 0) paid = toCents(record.item.paidPrice);
  if (paid === null) return null;
  let original = toCents(record.totals.original);
  if (original <= 0) {
    original = toCents(record.item.originalPrice) + toCents(record.fees.packaging) + toCents(record.fees.deliveryOriginal);
  }
  if (original <= 0 || original < paid) original = paid;
  const discount = original - paid;
  const candidate = {
    ...record,
    source: 'ai',
    fees: { packaging: 0, deliveryOriginal: 0, deliveryPaid: 0 },
    discounts: { item: 0, delivery: 0, coupon: discount / 100 },
    item: {
      ...record.item,
      quantity: Number.isInteger(record.item.quantity) && record.item.quantity > 0 ? record.item.quantity : 1,
      size: record.item.size || '',
      temperature: record.item.temperature || '',
      originalPrice: original / 100,
      paidPrice: paid / 100
    },
    totals: { original: original / 100, discount: discount / 100, paid: paid / 100 }
  };
  return validateRecord(candidate).length ? null : candidate;
}

export function normalizeVisionRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('模型返回的内容不是有效的 JSON 对象');
  }
  const plainObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const itemRaw = plainObject(raw.item);
  const feesRaw = plainObject(raw.fees);
  const discountsRaw = plainObject(raw.discounts);
  const totalsRaw = plainObject(raw.totals);

  /* 非空但格式不可靠的金额（如 "20元(券后12)" / "abc" / "1e2"）绝不静默按 0 再 simplify 凑等式。 */
  const providedAmountFields = [
    [totalsRaw, 'paid'], [itemRaw, 'paidPrice'], [totalsRaw, 'original'], [itemRaw, 'originalPrice'],
    [feesRaw, 'packaging'], [feesRaw, 'deliveryOriginal'], [feesRaw, 'deliveryPaid'],
    [discountsRaw, 'item'], [discountsRaw, 'delivery'], [discountsRaw, 'coupon'], [totalsRaw, 'discount']
  ];
  for (const [container, key] of providedAmountFields) {
    if (!Object.prototype.hasOwnProperty.call(container, key)) continue;
    const value = container[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    if (parseMoneyLoose(value) === null) {
      throw new Error('模型返回的金额格式无法可靠识别，请手动核对后填写');
    }
  }
  const amount = value => {
    const parsed = parseMoneyLoose(value);
    return parsed === null ? 0 : parsed;
  };

  const name = sanitizeText(itemRaw.name, 60);
  const orderedAt = normalizeVisionOrderedAt(raw.orderedAt);
  const temperature = normalizeTemperature(itemRaw.temperature);
  let specs = Array.isArray(itemRaw.specs)
    ? itemRaw.specs.map(spec => sanitizeText(spec, 40)).filter(Boolean)
    : parseSpecs(itemRaw.specs);
  specs = [...new Set(specs)].filter(spec => spec !== temperature).slice(0, 12);
  const quantityNumber = Number(itemRaw.quantity);
  const quantity = Number.isInteger(quantityNumber) && quantityNumber > 0 && quantityNumber <= MAX_QUANTITY ? quantityNumber : 1;

  let id = sanitizeOrderId(raw.id);
  if (!id) id = 'ai-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);

  let record = {
    id,
    source: 'ai',
    orderedAt,
    brand: sanitizeText(raw.brand, 60) || '未知品牌',
    shop: sanitizeText(raw.shop, 60),
    platform: sanitizeText(raw.platform, 40),
    fulfillment: sanitizeText(raw.fulfillment, 40),
    status: sanitizeText(raw.status, 30),
    deliveryNote: sanitizeText(raw.deliveryNote, 40),
    item: {
      name,
      size: sanitizeText(itemRaw.size, 20),
      temperature,
      specs,
      quantity,
      originalPrice: amount(itemRaw.originalPrice),
      paidPrice: amount(itemRaw.paidPrice)
    },
    fees: {
      packaging: amount(feesRaw.packaging),
      deliveryOriginal: amount(feesRaw.deliveryOriginal),
      deliveryPaid: amount(feesRaw.deliveryPaid)
    },
    discounts: {
      item: amount(discountsRaw.item),
      delivery: amount(discountsRaw.delivery),
      coupon: amount(discountsRaw.coupon)
    },
    totals: {
      original: amount(totalsRaw.original),
      discount: amount(totalsRaw.discount),
      paid: amount(totalsRaw.paid)
    },
    remark: sanitizeText(raw.remark, 160)
  };

  const amountValues = [
    record.item.originalPrice, record.item.paidPrice,
    record.fees.packaging, record.fees.deliveryOriginal, record.fees.deliveryPaid,
    record.discounts.item, record.discounts.delivery, record.discounts.coupon,
    record.totals.original, record.totals.discount, record.totals.paid
  ];
  if (amountValues.some(value => value > MAX_AMOUNT)) {
    throw new Error('识别出的金额超过单项上限 ¥99,999，请核对截图或改用手动填写。');
  }

  const hasAnyAmount = [record.totals.paid, record.item.paidPrice, record.totals.original, record.item.originalPrice]
    .some(value => toCents(value) > 0);
  if (!hasAnyAmount) {
    throw new Error('模型没有识别出有效金额，请重试或改用手动填写');
  }

  let simplified = false;
  if (validateRecord(record).length) {
    const fallback = simplifyVisionRecord(record);
    if (!fallback) {
      throw new Error('模型返回的金额不一致（' + validateRecord(record).join('；') + '），请重新识别或改用手动填写。');
    }
    record = fallback;
    simplified = true;
  }
  return { record, simplified };
}

/* 单次线性栈扫描 O(n)：只收集“顶层平衡块”，忽略字符串内部的花括号，最多前 64 个候选、输入截到 512KB。 */
export function collectJsonObjectCandidates(text) {
  const source = String(text == null ? '' : text).slice(0, MAX_VISION_TEXT_CHARS);
  const found = [];
  const stack = [];
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length && found.length < 64; index += 1) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') {
      stack.push(index);
    } else if (char === '}' && stack.length > 0) {
      const start = stack.pop();
      if (stack.length === 0) {
        try {
          const value = JSON.parse(source.slice(start, index + 1));
          if (value && typeof value === 'object' && !Array.isArray(value)) found.push(value);
        } catch (error) {
          /* 当前顶层块不是完整 JSON，继续扫后面的顶层块 */
        }
      }
    }
  }
  return found;
}

export function scoreVisionJsonCandidate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
  let score = 0;
  if (Object.prototype.hasOwnProperty.call(value, 'item')) {
    const item = value.item;
    const isItemObject = item && typeof item === 'object' && !Array.isArray(item);
    /* item 必须是普通对象且含 name 或金额字段才给 5 分，否则只给少量兼容分。 */
    if (isItemObject && (typeof item.name === 'string' || 'paidPrice' in item || 'originalPrice' in item)) score += 5;
    else score += 1;
  }
  if (Object.prototype.hasOwnProperty.call(value, 'totals')
    && value.totals && typeof value.totals === 'object' && !Array.isArray(value.totals)) {
    score += 3;
  }
  for (const key of ['brand', 'shop', 'orderedAt', 'id', 'paid', 'paidPrice', 'originalPrice']) {
    if (Object.prototype.hasOwnProperty.call(value, key) && typeof value[key] !== 'object') score += 1;
  }
  return score;
}

function isNonArrayObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/* 内层回退只在单个失败块内有预算地尝试（不超过 16 个内层起点），避免嵌套 O(n²)。 */
function collectBoundedInnerObjects(source, maxStarts = 16) {
  const found = [];
  let starts = 0;
  for (let start = 0; start < source.length && starts < maxStarts && found.length < 32; start += 1) {
    if (source[start] !== '{') continue;
    starts += 1;
    const stack = [start];
    let inString = false;
    let escaped = false;
    let closedEnd = -1;
    for (let i = start; i < source.length; i += 1) {
      const ch = source[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') stack.push(i);
      else if (ch === '}') {
        stack.pop();
        if (!stack.length) { closedEnd = i; break; }
      }
    }
    if (closedEnd === -1) continue;
    try {
      const value = JSON.parse(source.slice(start, closedEnd + 1));
      if (isNonArrayObject(value)) found.push(value);
    } catch (error) { /* 继续 */ }
  }
  return found;
}

export function extractJsonObject(text) {
  const raw = String(text == null ? '' : text).slice(0, MAX_VISION_TEXT_CHARS).replace(/^\uFEFF/, '').trim();
  if (!raw) throw new Error('模型返回的内容为空，请重新尝试或返回重试');

  /* 1) 最快最准：整段或去围栏后的纯 JSON 且像订单对象。 */
  try {
    const whole = JSON.parse(raw);
    if (isNonArrayObject(whole) && scoreVisionJsonCandidate(whole) > 0) return whole;
  } catch (error) { /* 非纯 JSON */ }
  const unfenced = raw.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '').trim();
  if (unfenced && unfenced !== raw) {
    try {
      const whole = JSON.parse(unfenced);
      if (isNonArrayObject(whole) && scoreVisionJsonCandidate(whole) > 0) return whole;
    } catch (error) { /* 去围栏后仍非纯 JSON */ }
  }

  /* 2) 代码块优先于正文混合提取；收集顺序即同分优先级。 */
  const fencedSources = [];
  for (const match of raw.matchAll(/```[ \t]*(?:json)?[ \t]*\r?\n?([\s\S]*?)```/gi)) {
    if (match[1] && match[1].trim()) fencedSources.push(match[1].trim().slice(0, MAX_VISION_TEXT_CHARS));
  }
  const sources = [...fencedSources];
  if (unfenced && unfenced !== raw && !fencedSources.includes(unfenced)) sources.push(unfenced);
  sources.push(raw);

  const candidates = [];
  const seen = new Set();
  const pushCandidate = value => {
    if (!isNonArrayObject(value) || seen.has(value)) return;
    seen.add(value);
    candidates.push(value);
  };
  for (const source of sources) {
    if (candidates.length >= 64) break;
    try {
      const whole = JSON.parse(source);
      if (isNonArrayObject(whole)) { pushCandidate(whole); continue; }
    } catch (error) {
      /* 不是纯 JSON，继续从混合文本里提取顶层对象 */
    }
    const topBlocks = collectJsonObjectCandidates(source);
    for (const candidate of topBlocks) {
      if (candidates.length >= 64) break;
      pushCandidate(candidate);
      /* 若顶层块只是包装对象，少量有预算地补充其内部订单候选供打分比较。 */
      if (scoreVisionJsonCandidate(candidate) === 0 && candidates.length < 16) {
        for (const inner of collectBoundedInnerObjects(JSON.stringify(candidate), 8)) pushCandidate(inner);
      }
    }
  }
  if (!candidates.length) {
    if (!raw.includes('{')) throw new Error('模型返回的内容不是 JSON 格式，请重新尝试或返回重试');
    throw new Error('模型返回的 JSON 无法解析，请重新尝试或返回重试（可能是输出被截断或夹带了非 JSON 字符）');
  }
  let best = null;
  let bestScore = -1;
  for (const candidate of candidates) {
    const score = scoreVisionJsonCandidate(candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  if (!best) best = candidates[0];
  return best;
}

export function createVisionError(message, code, name) {
  const error = new Error(message);
  if (code) error.code = code;
  if (name) error.name = name;
  return error;
}

export function isVisionCancelled(error) {
  return Boolean(error && (error.code === 'VISION_CANCELLED' || error.name === 'AbortError'));
}

export function isVisionTimeout(error) {
  return Boolean(error && (error.code === 'VISION_TIMEOUT' || error.name === 'VisionTimeoutError'));
}

export function visionContentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => {
    if (typeof part === 'string') return part;
    if (!part || typeof part !== 'object') return '';
    if (typeof part.text === 'string') return part.text;
    if (part.text && typeof part.text === 'object' && typeof part.text.value === 'string') return part.text.value;
    if (typeof part.content === 'string') return part.content;
    return '';
  }).join('');
}

export function visionReasoningToText(message, choice) {
  const values = [
    message && message.reasoning,
    message && message.reasoning_content,
    message && message.thinking,
    choice && choice.reasoning,
    choice && choice.reasoning_content
  ];
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
    if (Array.isArray(value)) {
      const text = value.map(part => typeof part === 'string' ? part : (part && (part.text || part.summary)) || '').join('');
      if (text.trim()) return text;
    }
  }
  const details = message && message.reasoning_details;
  if (Array.isArray(details)) {
    const text = details.map(part => part && typeof part === 'object' ? (part.text || part.summary || '') : '').join('');
    if (text.trim()) return text;
  }
  return '';
}

export function visionRefusalToText(message, choice) {
  for (const value of [message && message.refusal, choice && choice.refusal]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (value && typeof value === 'object') {
      const text = value.message || value.reason || value.text;
      if (typeof text === 'string' && text.trim()) return text.trim();
    }
  }
  return '';
}

export function parseVisionCompletionPayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw createVisionError('接口返回的内容不是有效 JSON，请检查 API 地址或稍后重试', 'VISION_BAD_RESPONSE');
  }
  if (data.error) {
    const detail = typeof data.error === 'string' ? data.error : (data.error.message || data.error.code || '未知错误');
    throw createVisionError('模型服务返回错误：' + String(detail).slice(0, 300), 'VISION_API_ERROR');
  }
  if (!Array.isArray(data.choices) || !data.choices[0]) {
    throw createVisionError('接口没有返回 choices 识别结果，可能模型或接口不兼容。请检查 API 地址和模型名称后重试。', 'VISION_BAD_RESPONSE');
  }
  const choice = data.choices[0];
  const message = choice && choice.message && typeof choice.message === 'object' ? choice.message : {};
  const rawFinishReason = choice.finish_reason != null ? choice.finish_reason : choice.finishReason;
  const finishReason = rawFinishReason == null ? '' : String(rawFinishReason).toLowerCase();
  const refusal = visionRefusalToText(message, choice);
  const reasoning = visionReasoningToText(message, choice);
  let answer = visionContentToText(message.content);
  if (!answer.trim() && typeof data.output_text === 'string') answer = data.output_text;
  answer = answer.trim();
  if (refusal || finishReason === 'refusal') {
    const detail = refusal ? '：' + refusal.slice(0, 180) : '';
    throw createVisionError(`模型拒绝了本次识图请求（finish_reason=${finishReason || 'refusal'}）${detail}。请返回重试、裁剪截图，或更换支持图片识别的模型。`, 'VISION_REFUSAL');
  }
  if (finishReason === 'content_filter') {
    throw createVisionError('模型因内容安全策略停止输出（finish_reason=content_filter），没有给出完整识别结果。请裁剪掉无关内容后重试，或更换视觉模型。', 'VISION_CONTENT_FILTER');
  }
  if (finishReason === 'length') {
    const reasonNote = reasoning ? '，输出上限可能被推理过程占用' : '';
    throw createVisionError(`模型输出达到长度上限（finish_reason=length${reasonNote}），识别结果不完整。请返回重试，或更换输出更稳定的视觉模型。`, 'VISION_TRUNCATED');
  }
  if (finishReason === 'error') {
    throw createVisionError('模型服务在生成过程中出错（finish_reason=error），请稍后重试或更换模型。', 'VISION_FINISH_ERROR');
  }
  if (!answer) {
    if (reasoning) {
      throw createVisionError(`模型只返回了推理过程，没有给出最终 JSON${finishReason ? '（finish_reason=' + finishReason + '）' : ''}。请返回重试，或更换支持 JSON 输出的视觉模型。`, 'VISION_REASONING_ONLY');
    }
    if (finishReason === 'tool_calls') {
      throw createVisionError('模型尝试调用工具，没有直接返回 JSON（finish_reason=tool_calls）。请返回重试，或更换支持图片输入和 JSON 输出的视觉模型。', 'VISION_TOOL_CALLS');
    }
    throw createVisionError(`模型没有返回识别内容${finishReason ? '（finish_reason=' + finishReason + '）' : ''}，请确认使用支持图片输入的视觉模型后重试。`, 'VISION_EMPTY');
  }
  return { answer, finishReason, refusal, reasoning };
}

export function visionErrorDetailFromPayload(data, rawText = '') {
  let detail = '';
  if (data && data.error) {
    detail = typeof data.error === 'string' ? data.error : (data.error.message || data.error.code || '');
  } else if (data && (data.message || data.msg)) {
    detail = data.message || data.msg;
  } else if (data && data.detail) {
    detail = typeof data.detail === 'string' ? data.detail : (data.detail.message || '');
  }
  if (!detail) detail = rawText || '';
  return String(detail).replace(/\s+/g, ' ').trim().slice(0, 300);
}

export function buildVisionHttpError(status, detail, config, retried = false) {
  let friendly = `接口返回 ${status}`;
  if (status === 401 || status === 403) {
    friendly += '（API Key 无效，或当前 Key 没有该模型的权限，请检查 API Key 和服务商设置）';
  } else if (status === 404) {
    friendly += config.endpoint === VISION_PRESETS.qwen.endpoint
      ? '（请检查百炼模型名称、开通状态和北京地域 Key 权限）'
      : '（接口地址或模型不可用，请检查 API 地址、模型名称/接入点 ID，或更换可用模型）';
  } else if (status === 429) {
    friendly += retried
      ? '（请求过于频繁或额度不足，已自动重试一次仍失败，请稍后重试或更换模型）'
      : '（请求过于频繁或额度不足，请稍后重试或更换模型）';
  } else if (status >= 500 && status <= 599) {
    friendly += retried
      ? '（服务商暂时不可用，已自动重试一次仍失败，请稍后重试）'
      : '（服务商暂时不可用，请稍后重试）';
  } else if (status === 400) {
    if (/model|模型|not found|unavailable|not available|deprecated|does not exist/i.test(detail)) {
      friendly += '（模型名称可能不可用或已下线，请检查模型名称/接入点，或更换视觉模型）';
    } else if (/image|vision|multimodal|unsupported/i.test(detail)) {
      friendly += '（当前模型或接口可能不支持图片输入，请更换支持识图的视觉模型）';
    } else {
      friendly += '（请求参数可能不被当前模型支持，请检查模型与接口设置）';
    }
  } else if (status === 413) {
    friendly += '（请求内容过大，请裁剪截图或降低图片尺寸后重试）';
  }
  return friendly + (detail ? '：' + detail : '');
}

export function parseRetryAfterMs(value, maxMs = VISION_MAX_RETRY_AFTER_MS) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    return Math.min(maxMs, Math.max(0, Math.ceil(Number(text) * 1000)));
  }
  const timestamp = Date.parse(text);
  if (Number.isFinite(timestamp)) return Math.min(maxMs, Math.max(0, timestamp - Date.now()));
  return null;
}

export function getVisionRetryDelayMs(headers, maxMs = VISION_MAX_RETRY_AFTER_MS) {
  const raw = headers && typeof headers.get === 'function' ? headers.get('Retry-After') : null;
  const parsed = parseRetryAfterMs(raw, maxMs);
  return parsed == null ? VISION_RETRY_DEFAULT_DELAY_MS : parsed;
}

export function isRetryableVisionStatus(status) {
  /* 只对限流与明确网关/服务暂不可用状态重试；500 可能已执行推理，不重试以避免重复计费。 */
  return status === 429 || status === 502 || status === 503 || status === 504;
}
