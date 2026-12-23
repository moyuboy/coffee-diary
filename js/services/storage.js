/* 账本本地存储服务：不操作 DOM，只封装 localStorage 账本与只读保护。
   本地账本 key 仍为 coffee-diary-v1，当前 schemaVersion: 2；兼容旧无版本 / v1 结构。
   数据异常（parse / shape / future-version / lossy / read-failed）时进入「只读保护」：
   原始 localStorage 原文保留不动（rawText() 可取回），persist()/replaceState() 等写操作一律拒绝，
   由调用方暂停同步/导入并引导用户导出原始数据或显式 resetLocalData()。

   API（class LedgerStorage；createStorageService(options) / createLedgerStorage(options) 返回实例）：
   构造选项：{ storage?, probe?, autoLoad?, now?, seedRecords?, syncStateKey? }
     - storage: 注入 Storage 兼容对象（null 显式表示无存储）；省略时自动检测 window.localStorage
     - probe: 默认 true，注入的 storage 也会做一次写/删探针；false 时只检查方法存在
     - autoLoad: 默认 true，构造时调用 load()（含旧版种子迁移）
     - now: () => Date，用于 getStatus() 的 loadedAt / savedAt（便于测试）
     - seedRecords: 覆盖内置 COFFEE_RECORDS（便于测试）
   属性：loadIssue（完整 issue 含 raw，或 null）、schemaUpgradePending、storageOK、hasStorage、storage
   读取：readLocalState()（纯读取，不写不改变实例）、load()/init()、getRecords()/getEffectiveRecords()、getRecord(id)、
         readRaw()、rawText()、getLoadIssue()（不含 raw 的副本）、getStatus()、isReadOnly()
   写入：persist()、replaceState(records, { persist })/replaceRecords(...)、addRecord(record, { persist })、
         updateRecord(record, { persist })、upsertRecord(record, { persist })、removeRecord(id, { persist })/deleteRecord(...)
   重置：resetLocalData() → { ok, saved, storageOK, clearedBaseline, error? }（清主账本与同步基线，不动同步 Token 配置/偏好/AI 配置）
   多标签：handleStorageEvent(event) → { handled:false } 或 { handled:true, issue, records, storageOK }

   写入方法约定：
   - persist() 返回 boolean（是否真正写入成功）；有 loadIssue 或没有 storage 时返回 false 且不写。
   - 单条记录方法返回 { ok, saved, readOnly, reason?, error?, record? }：ok 表示内存状态是否已变更/可变更，
     saved 表示是否已成功写入 localStorage；只读保护时返回 { ok:false, saved:false, readOnly:true } 且不改内存。
   - replaceState 输入非法记录/重复编号会抛 Error（编程错误），只读保护时返回 { ok:false, saved:false, readOnly:true }。 */
import { STORAGE_KEY, SYNC_STATE_KEY, SCHEMA_VERSION, COFFEE_RECORDS, legacySeedIdFor } from '../config.js';
import { isValidRecord, normalizeRecord } from '../domain/records.js';

export const STORAGE_PROBE_KEY = '__coffee_diary_probe__';
export const LEDGER_KEY = STORAGE_KEY;

/* 全新的本地状态：无记录，且不再自动补回内置演示记录。 */
export function emptyLocalState() {
  return { schemaVersion: SCHEMA_VERSION, manualRecords: [], seedMigrated: true };
}

function hasStorageShape(storage) {
  return !!storage
    && typeof storage.getItem === 'function'
    && typeof storage.setItem === 'function'
    && typeof storage.removeItem === 'function';
}

/* 检测一个 Storage 是否真的可写（写入并移除探针 key）。 */
export function probeStorage(storage) {
  if (!hasStorageShape(storage)) return false;
  try {
    storage.setItem(STORAGE_PROBE_KEY, '1');
    storage.removeItem(STORAGE_PROBE_KEY);
    return true;
  } catch (error) {
    return false;
  }
}

/* 检测全局 localStorage；访问 getter 抛错（隐私模式/被禁用）时返回 null。 */
export function detectLocalStorage() {
  try {
    const scope = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
    return scope && scope.localStorage ? scope.localStorage : null;
  } catch (error) {
    return null;
  }
}

export class LedgerStorage {
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    this._options = opts;
    this._now = typeof opts.now === 'function' ? opts.now : () => new Date();
    this._seedRecords = Array.isArray(opts.seedRecords) ? opts.seedRecords.slice() : COFFEE_RECORDS.slice();
    this._seedIds = new Set();
    for (const seed of this._seedRecords) {
      if (seed && typeof seed === 'object' && typeof seed.id === 'string') this._seedIds.add(seed.id);
    }
    this._syncStateKey = typeof opts.syncStateKey === 'string' && opts.syncStateKey ? opts.syncStateKey : SYNC_STATE_KEY;
    this._storage = null;
    this._storageOK = false;
    this._storageWritable = false;
    this._lastPersistedRaw = '';
    this._state = emptyLocalState();
    this._loadIssue = null;
    this._schemaUpgradePending = false;
    this._loadedAt = '';
    this._savedAt = '';
    this.probe();
    this._storageOK = !!this._storage && this._storageWritable !== false;
    if (opts.autoLoad !== false) this.load();
  }

  /* ---------- 探测与状态 ---------- */

  /* 重新解析/探测存储；返回当前是否可用。构造时自动调用一次。 */
  probe() {
    const opts = this._options;
    let candidate = null;
    if (Object.prototype.hasOwnProperty.call(opts, 'storage')) candidate = opts.storage || null;
    else candidate = detectLocalStorage();
    if (!candidate) {
      this._storage = null;
      this._storageWritable = false;
      this._storageOK = false;
      return false;
    }
    if (opts.probe === false) {
      this._storage = hasStorageShape(candidate) ? candidate : null;
      this._storageWritable = !!this._storage;
    } else if (probeStorage(candidate)) {
      this._storage = candidate;
      this._storageWritable = true;
    } else {
      /* 写探针失败（如配额满/无痕只读）但 getItem 可读：保留引用以加载原账本、导出原文与 removeItem 清凭据，
         标记不可写，使 storageOK=false（界面提示“仅本次有效”），写入失败时回滚内存。 */
      let readable = false;
      try {
        if (hasStorageShape(candidate)) {
          candidate.getItem(STORAGE_PROBE_KEY);
          readable = true;
        }
      } catch (error) { readable = false; }
      if (readable) {
        this._storage = candidate;
        this._storageWritable = false;
      } else {
        this._storage = null;
        this._storageWritable = false;
      }
    }
    this._storageOK = !!this._storage && this._storageWritable;
    return !!this._storage;
  }

  get storage() { return this._storage; }
  get hasStorage() { return !!this._storage; }
  get storageOK() { return this._storageOK; }
  get loadIssue() { return this._loadIssue; }
  get schemaUpgradePending() { return this._schemaUpgradePending; }

  isReadOnly() { return !!this._loadIssue; }

  /* 不含原始 raw 的 issue 副本（供界面展示）；原始原文用 rawText()。 */
  getLoadIssue() {
    if (!this._loadIssue) return null;
    const { raw, ...rest } = this._loadIssue;
    return rest;
  }

  getStatus() {
    return {
      hasStorage: !!this._storage,
      storageOK: this._storageOK,
      readOnly: !!this._loadIssue,
      canPersist: !!this._storage && this._storageWritable !== false && !this._loadIssue,
      schemaVersion: SCHEMA_VERSION,
      schemaUpgradePending: this._schemaUpgradePending,
      recordCount: this._state.manualRecords.length,
      loadIssue: this.getLoadIssue(),
      loadedAt: this._loadedAt,
      savedAt: this._savedAt
    };
  }

  _timestamp() {
    try {
      const value = this._now();
      const date = value instanceof Date ? value : new Date(value);
      const time = date.getTime();
      return Number.isFinite(time) ? date.toISOString() : '';
    } catch (error) {
      return '';
    }
  }

  /* ---------- 读取与纯解析 ---------- */

  /* 纯读取：只读取/解析 localStorage，不写入、不改变实例状态。
     返回 { state, issue, needsUpgrade }；issue 的 kind 为 parse / shape / future-version / lossy / read-failed。 */
  readLocalState() {
    const fallback = emptyLocalState();
    if (!this._storage) return { state: fallback, issue: null, needsUpgrade: false };
    let raw;
    try {
      raw = this._storage.getItem(STORAGE_KEY);
    } catch (error) {
      return {
        state: emptyLocalState(), needsUpgrade: false,
        issue: { kind: 'read-failed', raw: '', message: '浏览器暂时拒绝读取本地存储。' }
      };
    }
    if (!raw) return { state: emptyLocalState(), issue: null, needsUpgrade: false };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return {
        state: emptyLocalState(), needsUpgrade: false,
        issue: { kind: 'parse', raw, message: '本机账本不是有效的 JSON，可能已损坏。' }
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        state: emptyLocalState(), needsUpgrade: false,
        issue: { kind: 'shape', raw, message: '本机账本的格式不是预期的账本对象。' }
      };
    }
    if (parsed.schemaVersion !== undefined) {
      if (typeof parsed.schemaVersion !== 'number' || !Number.isInteger(parsed.schemaVersion) || parsed.schemaVersion < 1) {
        return {
          state: emptyLocalState(), needsUpgrade: false,
          issue: { kind: 'shape', raw, message: '本机账本的 schemaVersion 无效。' }
        };
      }
      if (parsed.schemaVersion > SCHEMA_VERSION) {
        return {
          state: emptyLocalState(), needsUpgrade: false,
          issue: {
            kind: 'future-version', raw, schemaVersion: parsed.schemaVersion,
            message: `本机账本来自更新版本（schemaVersion ${parsed.schemaVersion}），当前页面最高支持 ${SCHEMA_VERSION}。`
          }
        };
      }
    }
    if (!Array.isArray(parsed.manualRecords)) {
      return {
        state: emptyLocalState(), needsUpgrade: false,
        issue: { kind: 'shape', raw, message: '本机账本缺少记录列表（manualRecords），无法确认数据是否完整。' }
      };
    }

    const seen = new Set();
    const manualRecords = [];
    let invalidCount = 0;
    let duplicateCount = 0;
    for (const record of parsed.manualRecords) {
      const hasId = record && typeof record === 'object' && typeof record.id === 'string' && !!record.id.trim();
      if (hasId && seen.has(record.id)) { duplicateCount += 1; continue; }
      if (!isValidRecord(record)) { invalidCount += 1; continue; }
      if (hasId) seen.add(record.id);
      manualRecords.push(normalizeRecord(record, record.source === 'ai' ? 'ai' : 'manual'));
    }
    const seedMigrated = parsed.seedMigrated === true;
    /* 用无原型对象承接用户可控制的 key，避免 __proto__ 之类的键污染原型。 */
    const seedOverrides = Object.create(null);
    let invalidSeedOverrides = 0;
    if (!seedMigrated && parsed.seedOverrides && typeof parsed.seedOverrides === 'object' && !Array.isArray(parsed.seedOverrides)) {
      const legacyOverrides = [];
      for (const [id, record] of Object.entries(parsed.seedOverrides)) {
        if (this._seedIds.has(id)) {
          if (isValidRecord(record)) seedOverrides[id] = normalizeRecord(record, 'seed');
          else invalidSeedOverrides += 1;
          continue;
        }
        /* 旧订单号只以指纹形式保留在 config；命中后把覆盖记录归到新的演示编号。 */
        const targetId = legacySeedIdFor(id);
        if (!targetId) continue;
        if (isValidRecord(record)) legacyOverrides.push([targetId, record]);
        else invalidSeedOverrides += 1;
      }
      for (const [targetId, record] of legacyOverrides) {
        if (!seedOverrides[targetId]) {
          seedOverrides[targetId] = { ...normalizeRecord(record, 'seed'), id: targetId };
        }
      }
    } else if (!seedMigrated && parsed.seedOverrides !== undefined && parsed.seedOverrides !== null
      && (typeof parsed.seedOverrides !== 'object' || Array.isArray(parsed.seedOverrides))) {
      invalidSeedOverrides += 1;
    }

    const state = seedMigrated
      ? { schemaVersion: SCHEMA_VERSION, manualRecords, seedMigrated: true }
      : { schemaVersion: SCHEMA_VERSION, manualRecords, seedOverrides, seedMigrated: false };
    const needsUpgrade = parsed.schemaVersion !== SCHEMA_VERSION;
    const skipped = invalidCount + duplicateCount + invalidSeedOverrides;
    if (skipped > 0) {
      /* 有记录被跳过 = 本地加载有损：保留有效记录用于展示/导出，但绝不写回或同步。 */
      return {
        state, needsUpgrade: false,
        issue: {
          kind: 'lossy', raw, skippedCount: skipped, invalidCount, duplicateCount,
          invalidSeedOverrides, needsUpgrade
        }
      };
    }
    return { state, issue: null, needsUpgrade };
  }

  /* 重新加载：更新 loadIssue / schemaUpgradePending / 内存状态；无异常时执行旧版迁移与升级写回。 */
  load() {
    const result = this.readLocalState();
    this._state = result.state;
    this._loadIssue = result.issue || null;
    this._schemaUpgradePending = !!(result.needsUpgrade && !result.issue);
    this._loadedAt = this._timestamp();
    this._lastPersistedRaw = typeof result.issue?.raw === 'string' && result.issue.raw
      ? result.issue.raw
      : this.readRaw();
    if (!this._storage) this._storageOK = false;
    if (!this._loadIssue) this.migrateLegacySeedRecords();
    return this.getRecords();
  }

  init() { return this.load(); }

  /* 获取可展示/可导出的有效记录（浅拷贝数组，记录对象本身不应被调用方原地修改）。 */
  getRecords() { return this._state.manualRecords.slice(); }

  getEffectiveRecords() { return this.getRecords(); }

  getRecord(id) {
    const key = typeof id === 'string' ? id : String(id == null ? '' : id);
    const found = this._state.manualRecords.find(record => record.id === key);
    return found || null;
  }

  /* 直接读取当前 localStorage 中账本原文；读取失败返回 ''。 */
  readRaw() {
    try {
      return this._storage ? this._storage.getItem(STORAGE_KEY) || '' : '';
    } catch (error) {
      return '';
    }
  }

  /* 原始数据导出用：有读取异常时优先返回异常时捕获到的原文，保证导出内容就是未被修改的原始内容。 */
  rawText() {
    if (this._loadIssue && typeof this._loadIssue.raw === 'string' && this._loadIssue.raw) return this._loadIssue.raw;
    return this.readRaw();
  }

  /* 旧版 seedOverrides 与升级写回：
     - seedMigrated !== true 时把内置种子（或对应的旧 seedOverrides）物化为普通记录；
     - 本机 manualRecords 里已有旧订单号的记录时，不再追加新演示编号的副本；
     - 只读保护期间绝不写回；schemaUpgradePending（旧 v1/无版本无损读取）时写回 schemaVersion 2。
     返回是否执行了持久化尝试。 */
  migrateLegacySeedRecords() {
    if (this._loadIssue) return false;
    if (this._state.seedMigrated === false) {
      const seen = new Set(this._state.manualRecords.map(record => record.id));
      const migratedLegacyIds = new Set();
      for (const record of this._state.manualRecords) {
        const targetId = legacySeedIdFor(record.id);
        if (targetId) migratedLegacyIds.add(targetId);
      }
      for (const seed of this._seedRecords) {
        const source = this._state.seedOverrides && this._state.seedOverrides[seed.id];
        if (seen.has(seed.id) || migratedLegacyIds.has(seed.id)) continue;
        /* 覆盖记录也跟着迁到新演示编号，保证旧设备升级后同步账本里仍是同一个 id。 */
        const record = normalizeRecord({ ...(source || seed), id: seed.id }, 'manual');
        this._state.manualRecords.push(record);
        seen.add(seed.id);
      }
      delete this._state.seedOverrides;
      this._state.seedMigrated = true;
      this.persist();
      return true;
    }
    if (this._schemaUpgradePending) {
      this.persist();
      return true;
    }
    return false;
  }

  /* 多标签页 storage 事件：只处理主账本 key（或被清空 key=null），忽略其他 storageArea。 */
  handleStorageEvent(event) {
    if (event) {
      if (event.storageArea && this._storage && event.storageArea !== this._storage) return { handled: false };
      if (event.key !== STORAGE_KEY && event.key !== null) return { handled: false };
    }
    const result = this.readLocalState();
    const diskRaw = typeof result.issue?.raw === 'string' && result.issue.raw ? result.issue.raw : this.readRaw();
    const sameRecords = !result.issue && !this._loadIssue
      && JSON.stringify(result.state.manualRecords) === JSON.stringify(this._state.manualRecords);
    if (sameRecords) {
      this._lastPersistedRaw = diskRaw;
      this._schemaUpgradePending = !!(result.needsUpgrade && !result.issue);
      return {
        handled: true,
        changed: false,
        issue: this.getLoadIssue(),
        records: this.getRecords(),
        storageOK: this._storageOK
      };
    }
    this._state = result.state;
    this._loadIssue = result.issue || null;
    this._schemaUpgradePending = !!(result.needsUpgrade && !result.issue);
    this._loadedAt = this._timestamp();
    this._lastPersistedRaw = diskRaw;
    if (!this._storage) this._storageOK = false;
    if (!this._loadIssue) this.migrateLegacySeedRecords();
    return {
      handled: true,
      changed: true,
      issue: this.getLoadIssue(),
      records: this.getRecords(),
      storageOK: this._storageOK
    };
  }

  /* ---------- 持久化与变更 ---------- */

  /* 写回主账本（带 schemaVersion: SCHEMA_VERSION）。只读保护或无可用存储时不写并返回 false。 */
  persist() {
    if (this._loadIssue) return false;
    if (!this._storage) {
      this._storageOK = false;
      return false;
    }
    const raw = JSON.stringify({ ...this._state, schemaVersion: SCHEMA_VERSION });
    try {
      this._storage.setItem(STORAGE_KEY, raw);
    } catch (error) {
      this._storageOK = false;
      return false;
    }
    this._storageWritable = true;
    this._storageOK = true;
    this._lastPersistedRaw = raw;
    this._schemaUpgradePending = false;
    this._savedAt = this._timestamp();
    return true;
  }

  _readOnlyResult() {
    return { ok: false, saved: false, readOnly: true, error: '本机账本处于只读保护状态，已暂停保存与写入。' };
  }

  _prepareRecord(record, methodName) {
    if (!isValidRecord(record)) throw new Error(`${methodName} 被拒绝：记录无效（字段、金额或数量不符合校验）。`);
    return normalizeRecord(record, record.source === 'ai' ? 'ai' : 'manual');
  }

  _snapshotState() {
    const snapshot = { ...this._state, manualRecords: this._state.manualRecords.slice() };
    if (this._state.seedOverrides) snapshot.seedOverrides = { ...this._state.seedOverrides };
    return snapshot;
  }

  _storageWriteErrorResult(extra = {}) {
    return {
      ok: false, saved: false, readOnly: false,
      error: '浏览器存储空间不足或拒绝写入，本次修改未保存。',
      ...extra
    };
  }

  /* 单条增量写入前同步其他标签页的最新落盘记录：
     - 若磁盘已被写坏（readLocalState 有 issue），同步 _loadIssue 并拒绝写入（只读保护）；
     - 若磁盘与内存不一致（_lastPersistedRaw 变化），以磁盘最新记录为基础执行本次增量，避免整份覆盖抹掉其他标签新增。
     返回 true 表示可以继续变更内存；false 表示已因只读保护拒绝。 */
  _syncFromDiskBeforeMutation() {
    if (!this._storage) return true;
    const result = this.readLocalState();
    if (result.issue) {
      this._state = result.state;
      this._loadIssue = result.issue;
      this._lastPersistedRaw = typeof result.issue.raw === 'string' ? result.issue.raw : this.readRaw();
      return false;
    }
    const diskRaw = this.readRaw();
    if (diskRaw !== this._lastPersistedRaw
      || JSON.stringify(result.state.manualRecords) !== JSON.stringify(this._state.manualRecords)) {
      const nextState = { ...result.state };
      if (this._state.seedMigrated !== false) nextState.seedMigrated = true;
      this._state = nextState;
      this._lastPersistedRaw = diskRaw;
      this._schemaUpgradePending = false;
    }
    return true;
  }

  _finishMutation(prevState, prevRaw, options, extra = {}) {
    const shouldPersist = !(options && options.persist === false);
    if (!shouldPersist) return { ok: true, saved: false, readOnly: false, ...extra };
    const saved = this.persist();
    if (!saved && this._storage) {
      /* 写盘失败（如 QuotaExceededError）：回滚内存到 prevState，绝不谎报 ok:true。 */
      this._state = prevState;
      this._lastPersistedRaw = prevRaw;
      return this._storageWriteErrorResult(extra && 'created' in extra ? { created: false } : {});
    }
    return { ok: true, saved, readOnly: false, ...extra };
  }

  /* 整体替换记录（同步拉回 / 导入写入 / 重置后的统一入口）：
     校验每条记录与编号唯一性，写入 { schemaVersion: 2, manualRecords, seedMigrated: true } 并持久化。
     返回 { ok, saved, readOnly, recordCount?, error? }；只读保护时拒绝且不改内存。 */
  replaceState(records, options = {}) {
    if (this._loadIssue) return this._readOnlyResult();
    if (!Array.isArray(records)) throw new TypeError('replaceState(records) 需要记录数组。');
    const normalized = [];
    const seen = new Set();
    for (const raw of records) {
      if (!isValidRecord(raw)) throw new Error('replaceState 被拒绝：记录列表包含无效记录。');
      const record = normalizeRecord(raw, raw.source === 'ai' ? 'ai' : 'manual');
      if (seen.has(record.id)) throw new Error(`replaceState 被拒绝：记录编号重复（${record.id}）。`);
      seen.add(record.id);
      normalized.push(record);
    }
    const prevState = this._snapshotState();
    const prevRaw = this._lastPersistedRaw;
    this._state = { schemaVersion: SCHEMA_VERSION, manualRecords: normalized, seedMigrated: true };
    return this._finishMutation(prevState, prevRaw, options, { recordCount: normalized.length });
  }

  replaceRecords(records, options = {}) {
    return this.replaceState(records, options);
  }

  /* 新增一条记录（编号重复时拒绝，返回 reason: 'duplicate-id'）。 */
  addRecord(record, options = {}) {
    if (this._loadIssue) return this._readOnlyResult();
    const normalized = this._prepareRecord(record, 'addRecord');
    if (!this._syncFromDiskBeforeMutation()) return this._readOnlyResult();
    if (this._state.manualRecords.some(item => item.id === normalized.id)) {
      return { ok: false, saved: false, readOnly: false, reason: 'duplicate-id', error: '记录编号已存在。' };
    }
    const prevState = this._snapshotState();
    const prevRaw = this._lastPersistedRaw;
    this._state.manualRecords.push(normalized);
    return this._finishMutation(prevState, prevRaw, options, { record: normalized });
  }

  /* 按编号替换已存在的记录（找不到时返回 reason: 'not-found'）。 */
  updateRecord(record, options = {}) {
    if (this._loadIssue) return this._readOnlyResult();
    const normalized = this._prepareRecord(record, 'updateRecord');
    if (!this._syncFromDiskBeforeMutation()) return this._readOnlyResult();
    const index = this._state.manualRecords.findIndex(item => item.id === normalized.id);
    if (index < 0) {
      return { ok: false, saved: false, readOnly: false, reason: 'not-found', error: '没有找到要更新的记录。' };
    }
    const prevState = this._snapshotState();
    const prevRaw = this._lastPersistedRaw;
    this._state.manualRecords[index] = normalized;
    return this._finishMutation(prevState, prevRaw, options, { record: normalized });
  }

  /* 按编号新增或替换（编辑表单保存入口）。 */
  upsertRecord(record, options = {}) {
    if (this._loadIssue) return this._readOnlyResult();
    const normalized = this._prepareRecord(record, 'upsertRecord');
    if (!this._syncFromDiskBeforeMutation()) return this._readOnlyResult();
    const index = this._state.manualRecords.findIndex(item => item.id === normalized.id);
    const created = index < 0;
    const prevState = this._snapshotState();
    const prevRaw = this._lastPersistedRaw;
    if (created) this._state.manualRecords.push(normalized);
    else this._state.manualRecords[index] = normalized;
    return this._finishMutation(prevState, prevRaw, options, { created, record: normalized });
  }

  /* 按编号删除（找不到时返回 reason: 'not-found'）；删除最后一条也会写回空账本。 */
  removeRecord(id, options = {}) {
    if (this._loadIssue) return this._readOnlyResult();
    const key = typeof id === 'string' ? id : String(id == null ? '' : id);
    if (!this._syncFromDiskBeforeMutation()) return this._readOnlyResult();
    const index = this._state.manualRecords.findIndex(item => item.id === key);
    if (index < 0) return { ok: false, saved: false, readOnly: false, reason: 'not-found', error: '没有找到要删除的记录。' };
    const prevState = this._snapshotState();
    const prevRaw = this._lastPersistedRaw;
    this._state.manualRecords.splice(index, 1);
    return this._finishMutation(prevState, prevRaw, options);
  }

  deleteRecord(id, options = {}) {
    return this.removeRecord(id, options);
  }

  /* 重置本机数据：只清主账本与同步基线（SYNC_STATE_KEY），不动同步 Token/仓库配置、AI 配置与偏好。
     主账本删除失败时保持只读状态与内存状态不变并返回 { ok:false, error }（界面应可重试）。
     成功后内存回到空 v2 状态并写回；即使写回失败（存储不可用）仍返回 ok:true、saved:false。
     不触碰远端 GitHub 账本；下次同步会从远端拉回。 */
  resetLocalData() {
    if (this._storage) {
      try {
        this._storage.removeItem(STORAGE_KEY);
      } catch (error) {
        return {
          ok: false, saved: false, storageOK: this._storageOK, clearedBaseline: false,
          error: '无法改写浏览器本地存储，重置未完成。请检查浏览器设置后重试。'
        };
      }
    }
    let clearedBaseline = false;
    if (this._storage) {
      try {
        this._storage.removeItem(this._syncStateKey);
        clearedBaseline = true;
      } catch (error) { /* 同步基线清不掉不阻塞重置 */ }
    }
    this._loadIssue = null;
    this._schemaUpgradePending = false;
    this._state = emptyLocalState();
    const saved = this.persist();
    return { ok: true, saved, storageOK: this._storageOK, clearedBaseline, error: '' };
  }
}

export function createStorageService(options = {}) {
  return new LedgerStorage(options);
}

export function createLedgerStorage(options = {}) {
  return new LedgerStorage(options);
}

export default LedgerStorage;
