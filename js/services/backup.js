/* 备份导出/导入纯逻辑：不读写 localStorage、不操作 DOM（文件读取与下载由调用方 / ui/dom 处理）。
   - 导出：buildBackupPayload(records, now = new Date(), options = {}) → version: 2, schemaVersion: 2
     有损读取时传 options.lossy=true（或 options.loadIssue）→ payload.recovery = 'valid-records-only'。
   - 导入解析：parseBackupText(text, options) → { ok, ... }，校验 2 MB 上限、JSON、version/schemaVersion 与记录条数上限。
   - 校验（不抛错）：validateBackupPayload(payload, options)；校验（抛 BackupError）：assertBackupPayload(payload, options)。
     兼容旧 version: 1、无版本对象与纯记录数组；拒绝未来版本。记录本身在 planImport 中逐条按 isValidRecord 校验。
   - 合并计划：planImport(incoming, existingRecords) → { added, overwritten, skipped, invalidCount, duplicateCount,
     additions, replacements, nextRecords, changed, requiresConfirmation }，不直接写入任何存储。 */
import { SCHEMA_VERSION, MAX_IMPORT_RECORDS } from '../config.js';
import { isValidRecord, normalizeRecord } from '../domain/records.js';
import { sortRecords, getDateParts } from '../domain/format.js';

export const BACKUP_APP = '一杯志';
export const BACKUP_VERSION = 2;
export const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
export const MAX_BACKUP_RECORDS = MAX_IMPORT_RECORDS;
export const RECOVERY_MARKER = 'valid-records-only';

export class BackupError extends Error {
  constructor(message, code = 'BACKUP_ERROR') {
    super(message);
    this.name = 'BackupError';
    this.code = code;
  }
}

function toIsoString(now) {
  const date = now instanceof Date ? now : new Date(now);
  const time = date.getTime();
  if (!Number.isFinite(time)) throw new RangeError('备份时间无效，无法生成导出时间。');
  return date.toISOString();
}

/* 导出时间戳（北京时间 YYYYMMDD），用于备份/原始数据文件名。 */
export function getExportStamp(now = new Date()) {
  try {
    const parts = getDateParts(toIsoString(now));
    return parts ? `${parts.year}${parts.month}${parts.day}` : 'data';
  } catch (error) {
    return 'data';
  }
}

export function getBackupFilename(now = new Date()) {
  return `coffee-diary-backup-${getExportStamp(now)}.json`;
}

export function getRawRecoveryFilename(now = new Date()) {
  return `coffee-diary-raw-recovery-${getExportStamp(now)}.txt`;
}

/* 组装备份对象。records 默认按时间升序导出（与旧版 exportBackup 一致）；options.sort 可传 'desc' / 'none'。
   有损读取时传 { lossy: true }（或 { loadIssue }）会在 payload 中带 recovery 说明，调用方另用 rawText() 导出原文。 */
export function buildBackupPayload(records, now = new Date(), options = {}) {
  if (!Array.isArray(records)) throw new TypeError('buildBackupPayload(records) 需要记录数组。');
  const opts = options && typeof options === 'object' ? options : {};
  const exportedAt = toIsoString(now);
  let exportedRecords;
  if (opts.sort === 'none') exportedRecords = records.slice();
  else exportedRecords = sortRecords(records, opts.sort === 'desc' ? 'desc' : 'asc');
  const payload = {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    schemaVersion: SCHEMA_VERSION,
    exportedAt,
    records: exportedRecords
  };
  const lossy = opts.lossy === true
    || opts.recovery === true || opts.recovery === RECOVERY_MARKER
    || (opts.loadIssue != null && opts.loadIssue !== false)
    || (typeof opts.kind === 'string' && !!opts.kind);
  if (lossy) {
    payload.recovery = RECOVERY_MARKER;
  }
  return payload;
}

export function serializeBackup(payload) {
  return JSON.stringify(payload, null, 2);
}

function failure(code, error, extra = {}) {
  return {
    ok: false, code, error,
    format: '', version: null, schemaVersion: null,
    payload: null, incoming: null,
    ...extra
  };
}

/* 旧版对 version / schemaVersion 的兼容校验：缺省或 1 均兼容，必须为正整数且不高于当前 SCHEMA_VERSION。 */
function versionErrorOf(payload) {
  if (Array.isArray(payload) || !payload || typeof payload !== 'object') return { code: '', error: '' };
  for (const key of ['schemaVersion', 'version']) {
    const value = payload[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      return { code: 'INVALID_VERSION', error: `备份文件的 ${key} 无效，无法导入。` };
    }
    if (value > SCHEMA_VERSION) {
      return {
        code: 'FUTURE_VERSION',
        error: `备份文件来自更新版本（${key} ${value}），当前页面最高支持 ${SCHEMA_VERSION}，请更新页面后再导入。`
      };
    }
  }
  return { code: '', error: '' };
}

export function backupVersionError(payload) {
  return versionErrorOf(payload).error;
}

function backupFormatOf(payload, incoming) {
  if (Array.isArray(payload)) return 'array';
  const highest = Math.max(
    typeof payload.version === 'number' ? payload.version : 0,
    typeof payload.schemaVersion === 'number' ? payload.schemaVersion : 0
  );
  if (highest >= BACKUP_VERSION) return 'v2';
  if (highest === 1) return 'v1';
  return incoming.length ? 'unversioned' : 'empty';
}

function countError(incomingLength, maxRecords) {
  return `备份文件包含 ${incomingLength} 条记录，超过单次导入上限 ${maxRecords} 条，请拆分后再导入`;
}

/* 校验已解析的备份对象/数组；不抛异常、不修改 payload。 */
export function validateBackupPayload(payload, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxRecords = Number.isInteger(opts.maxRecords) && opts.maxRecords >= 0 ? opts.maxRecords : MAX_BACKUP_RECORDS;
  const versionError = versionErrorOf(payload);
  if (versionError.error) return failure(versionError.code, versionError.error);
  let incoming = null;
  if (Array.isArray(payload)) incoming = payload;
  else if (payload && typeof payload === 'object' && Array.isArray(payload.records)) incoming = payload.records;
  if (!incoming) return failure('MISSING_RECORDS', '备份文件里没有找到记录列表');
  if (incoming.length > maxRecords) {
    return failure('TOO_MANY_RECORDS', countError(incoming.length, maxRecords), {
      format: Array.isArray(payload) ? 'array' : backupFormatOf(payload, incoming)
    });
  }
  const format = backupFormatOf(payload, incoming);
  return {
    ok: true, code: '', error: '',
    format,
    version: Array.isArray(payload) || payload.version == null ? null : payload.version,
    schemaVersion: Array.isArray(payload) || payload.schemaVersion == null ? null : payload.schemaVersion,
    payload,
    incoming
  };
}

/* 校验失败时抛出 BackupError（带 code），成功返回校验结果。 */
export function assertBackupPayload(payload, options = {}) {
  const checked = validateBackupPayload(payload, options);
  if (!checked.ok) throw new BackupError(checked.error, checked.code);
  return checked;
}

function utf8ByteLength(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  try {
    return unescape(encodeURIComponent(text)).length;
  } catch (error) {
    return text.length;
  }
}

/* 解析并校验备份文件文本；不抛异常，返回 { ok, error, code, format, version, schemaVersion, payload, incoming }。 */
export function parseBackupText(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes >= 0 ? opts.maxBytes : MAX_BACKUP_BYTES;
  if (typeof text !== 'string') return failure('PARSE_ERROR', '无法读取这个备份文件，请确认是 JSON 格式');
  const byteLength = typeof opts.byteLength === 'number' ? opts.byteLength : utf8ByteLength(text);
  if (byteLength > maxBytes) return failure('FILE_TOO_LARGE', '备份文件过大（超过 2 MB），无法导入');
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    return failure('PARSE_ERROR', '无法读取这个备份文件，请确认是 JSON 格式');
  }
  return validateBackupPayload(payload, opts);
}

/* 生成导入计划：逐条用 domain 的 isValidRecord（字段长度、金额上限/等式、数量 1–999）校验并按 id 合并。
   不读取或写入 localStorage；由调用方在用户确认后把 nextRecords 交给 storage.replaceState()。
   - 覆盖：与 existingRecords 同编号的有效记录（以备份版本替换本机版本）。
   - 跳过：无效记录（invalidCount）+ 备份文件内重复编号的后出现记录（duplicateCount；同编号首条有效记录才计入新增/覆盖）。
   - requiresConfirmation 与旧版一致：存在覆盖或跳过时需要确认；changed 表示至少有新增或覆盖。 */
export function planImport(incoming, existingRecords = [], options = {}) {
  if (!Array.isArray(incoming)) throw new TypeError('planImport(incoming, existingRecords) 需要传入备份中的记录数组。');
  if (!Array.isArray(existingRecords)) throw new TypeError('planImport(incoming, existingRecords) 需要传入本机已有记录数组。');
  const existing = existingRecords.slice();
  const existingIds = new Set();
  for (const record of existing) {
    if (record && typeof record === 'object' && typeof record.id === 'string') existingIds.add(record.id);
  }
  const seenIncoming = new Set();
  const additions = [];
  const replacements = [];
  let invalidCount = 0;
  let duplicateCount = 0;
  for (const raw of incoming) {
    if (!isValidRecord(raw)) {
      invalidCount += 1;
      continue;
    }
    const record = normalizeRecord(raw, raw.source === 'ai' ? 'ai' : 'manual');
    if (seenIncoming.has(record.id)) {
      duplicateCount += 1;
      continue;
    }
    seenIncoming.add(record.id);
    if (existingIds.has(record.id)) replacements.push(record);
    else additions.push(record);
  }
  const nextRecords = existing.slice();
  for (const record of replacements) {
    const index = nextRecords.findIndex(item => item && item.id === record.id);
    if (index >= 0) nextRecords[index] = record;
    else nextRecords.push(record);
  }
  for (const record of additions) {
    if (!nextRecords.some(item => item && item.id === record.id)) nextRecords.push(record);
  }
  const added = additions.length;
  const overwritten = replacements.length;
  const skipped = invalidCount + duplicateCount;
  const changed = added + overwritten > 0;
  const requiresConfirmation = overwritten > 0 || skipped > 0;
  const result = {
    ok: true,
    added, overwritten, skipped, invalidCount, duplicateCount,
    additions, replacements, nextRecords,
    changed, requiresConfirmation,
    format: '',
    error: ''
  };
  if (options && typeof options === 'object' && typeof options.format === 'string' && options.format) result.format = options.format;
  return result;
}

/* 旧版导入确认文案（覆盖/跳过时在 window.confirm 中展示）。 */
export function describeImportPlan(plan) {
  if (!plan || typeof plan !== 'object') return '';
  const added = Number(plan.added) || 0;
  const overwritten = Number(plan.overwritten) || 0;
  const skipped = Number(plan.skipped) || 0;
  const lines = [`导入预览：新增 ${added} 条，覆盖 ${overwritten} 条，跳过 ${skipped} 条（无效或文件内重复）。`];
  if (overwritten > 0) lines.push('覆盖会用备份文件中的版本替换本机同编号记录。');
  if (skipped > 0) lines.push('无效或文件内重复的记录会被跳过，不会写入。');
  lines.push('是否继续导入？');
  return lines.join('\n');
}
