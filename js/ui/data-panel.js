/* 数据面板控制器：我的数据卡片（保存状态、异常只读保护与恢复）、备份导出/导入、
   重置本机、原始数据导出，以及 GitHub 私有仓库同步弹窗。
 *
 * 用法（app.js 组合根）：
 *   const syncStorage = localStorage（原生 Storage 风格对象，供 syncService 保存仓库名/Token/基线）；
 *   const syncService = createSyncService({ storage: syncStorage });
 *   const dataPanel = createDataPanel({
 *     store,                                 // services/storage.js 的 LedgerStorage 实例
 *     syncService,                           // services/sync.js 的 createSyncService 实例
 *     onRecordsChanged() { app 重置筛选并重新渲染整页 },   // 导入/同步/重置/其他标签页改动成功后调用
 *     showToast,                             // 可选，默认 dom.js 的 showToast；也可用别名 notify
 *     confirm,                               // 可选，默认 window.confirm（测试可注入）
 *     downloadText,                          // 可选，默认 dom.js 的 downloadText（测试可注入）
 *     now                                    // 可选，() => Date，用于导出时间戳与文件名（测试可注入）
 *   });
 *   // 工厂创建时默认已调用一次 bind()（autoBind:false 可关闭）；重复调用 bind() 不会重复绑定。
 *   // app 只负责在 index.html 中提供 #exportBtn/#importBtn/#importFile/#openSyncBtn/... 等固定 id。
 *
 * 返回对象：
 *   bind() / destroy()                       幂等地绑定 / 解绑全部面板事件
 *   updateDataStatus()                       #saveStatus / #dataCopy / #dataIssue / #exportRawBtn / #resetLocalBtn
 *   ensureLocalWritable()                    只读保护时 toast 并返回 false，可给 app 的其他写入入口复用
 *   exportBackup() / exportRaw()             导出备份（有效记录）/ 导出未修改的原始账本原文
 *   resetLocalData()                         两次确认后 store.resetLocalData() + syncService.clearBaseline()
 *   importFile(file)                         读取 ≤2MB 备份、校验、确认、store.replaceState 写入
 *   openSync() / closeSync()                 打开同步弹窗（首次按需 initConfig + 回填表单）/ 关闭
 *   runSync(choice)                          执行同步（choice: null | 'device' | 'github'）；别名 sync / syncLedger
 *   disconnectSync()                         断开同步并清除凭据（本机记录保留）
 *   applySyncConfigToForm() / initSyncConfig()
 *   handleStorageEvent(event)                多标签 storage 事件入口；已处理时更新面板并调用 onRecordsChanged
 *   setLocalClearConfirmed(value) / noteLocalRecordsChanged() / clearConflict()
 *   getSyncState() / getSyncConfig()
 *
 * 同步配置初始化约定（重要）：
 *   - syncService.initConfig() 不是幂等的：旧版 { repo, token } 首次迁移后会把 Token 从 localStorage 删除，
 *     再次调用会读到只有仓库名的存储，从而丢掉本次会话内存里的 Token 和 legacyTokenLoaded 提示；
 *   - 因此面板只在「首次打开同步弹窗」时按需初始化一次，并且若发现 syncService 已有非空配置
 *     （repo / token / remember / legacyTokenLoaded）就视为 app 已初始化过而直接跳过；
 *   - app 要么把 initConfig 交给面板，要么在建面板后、首次打开同步弹窗前自行调用一次；
 *     不要在面板首次打开同步弹窗之后再次调用 syncService.initConfig()。
 *
 * 同步写入本机的方式：
 *   - services/sync.js 的 sync() 会等待传入的 saveLocal(records) 钩子，并在其成功后才写同步基线；
 *   - 面板在 saveLocal 里先重新读取本机账本，检测同步期间是否有其他标签页/入口改动（并发保护）或只读异常，
 *     确认没有变化后才 store.replaceState(records)；因此不会再在结果返回后重复写入。
 *
 * 分层约定：本模块只通过 store / syncService 与 domain / services 交互，不直接读写 localStorage，
 * 不直接调用 fetch / GitHub API，不拼同步请求；只操作 index.html 中固定的元素 id。
 */
import {
  showToast as defaultShowToast, openModal, closeModal, downloadText as defaultDownloadText
} from './dom.js';
import { formatMoney } from '../domain/format.js';
import {
  MAX_BACKUP_BYTES, buildBackupPayload, serializeBackup, getBackupFilename,
  getRawRecoveryFilename, parseBackupText, planImport, describeImportPlan
} from '../services/backup.js';
import { normalizeSyncRecords, LEGACY_TOKEN_NOTICE } from '../services/sync.js';

export { LEGACY_TOKEN_NOTICE };

/* 旧版 ensureLocalWritable 的提示文案（只读保护时所有写入入口共用）。 */
export const READONLY_TOAST = '本机账本需要先恢复或重置，暂时不能修改。请先导出原始数据，再点「确认重置本机数据」。';

export const DATA_COPY = Object.freeze({
  saved: '记录自动保存到此浏览器。换设备时可同步到 GitHub，也可以导出备份。',
  readOnly: '本机账本处于只读保护状态：不会保存新改动，也不会同步。请先处理下面的提示。',
  unavailable: '当前浏览器无法使用本地存储，新记录只在本次打开期间有效。请用「导出备份」保存记录。'
});

export const SYNC_MESSAGES = Object.freeze({
  checking: '正在检查私有仓库并比对记录…',
  syncing: '正在同步…',
  submit: '同步账本',
  cancelled: '已取消同步，GitHub 账本没有改动。',
  disconnected: '已断开同步，并清除此浏览器保存的 Token 和仓库名；本机记录与同步基线保留，下次填入 Token 可继续同步。',
  disconnectConfirm: '断开只会清除此浏览器保存的 Token 和仓库名，本机账本和同步记录保留，下次重新填入 Token 可继续同步。确定断开吗？',
  disconnectFailed: '未能清除浏览器中保存的 Token（浏览器拒绝写入或删除），请检查浏览器隐私设置或在浏览器设置中清除此网站数据。',
  readOnly: '本机账本读取异常，已暂停同步以保护原始数据。请先导出原始数据，或确认重置本机数据后再同步。',
  missingService: '同步组件未加载，请刷新页面后重试。',
  concurrent: '此浏览器的记录在同步期间有更新，已保留本机更改。请再同步一次。',
  issueDuringSync: '同步期间本机账本读取异常，已保留原始数据且未写回本机。请先导出原始数据或重置本机数据。',
  localSaveFailed: '已同步到 GitHub，当前浏览器无法保存本机副本。',
  baselineFailed: '账本已同步，浏览器存储不足，刷新后可能需要手动核对冲突。'
});

/* 同步进行中需要禁用的按钮/输入框（与旧版 setSyncBusy 一致）。 */
const SYNC_BUSY_IDS = Object.freeze([
  'closeSyncDialog', 'syncSubmit', 'syncRepo', 'syncToken',
  'syncKeepDevice', 'syncKeepGithub', 'syncRemember', 'syncClearCreds'
]);

const IMPORT_READ_ERROR = '无法读取这个备份文件，请确认是 JSON 格式';
const RESET_FIRST_CONFIRM = '确认重置本机数据？\n当前浏览器里无法读取或已损坏的原始账本将被丢弃，未同步的改动也会丢失。\n建议先点「导出原始数据」保存备份。';
const RESET_SECOND_CONFIRM = '再次确认：重置后本机记录会清空，且无法恢复。继续重置吗？';
const RESET_FAILED_FALLBACK = '无法改写浏览器本地存储，重置未完成。请检查浏览器设置后重试。';

/* 旧版 issueTitle：按 loadIssue.kind 给出异常标题。 */
export function issueTitle(issue) {
  if (!issue) return '';
  if (issue.kind === 'parse') return '本机账本无法解析';
  if (issue.kind === 'future-version') return '本机账本来自更新版本';
  if (issue.kind === 'lossy') return '本机账本有部分记录无法读取';
  if (issue.kind === 'read-failed') return '无法读取本机账本';
  return '本机账本格式异常';
}

/* 旧版 issueDescription：只读保护下向用户说明发生了什么、为何暂停写入以及如何恢复。 */
export function issueDescription(issue) {
  if (!issue) return '';
  if (issue.kind === 'parse') {
    return '本机账本不是有效的 JSON，可能已损坏。原始数据仍原样保留在浏览器中；已暂停保存、导入与 GitHub 同步。请先导出原始数据备份，再决定是否重置本机数据。';
  }
  if (issue.kind === 'future-version') {
    return `${issue.message} 原始数据未改动，已暂停保存、导入与 GitHub 同步。请更新或刷新页面后再试，更新前可先导出原始数据备份。`;
  }
  if (issue.kind === 'read-failed') {
    return '浏览器暂时拒绝读取本地存储，无法确认本机数据是否完整。已暂停保存、导入与 GitHub 同步；请检查浏览器隐私设置后刷新页面，或导出原始数据。';
  }
  if (issue.kind === 'lossy') {
    const parts = [];
    if (issue.invalidCount) parts.push(`${issue.invalidCount} 条记录无效`);
    if (issue.duplicateCount) parts.push(`${issue.duplicateCount} 条记录编号重复`);
    if (issue.invalidSeedOverrides) parts.push(`${issue.invalidSeedOverrides} 条旧版内置覆盖无效`);
    return `读取时发现 ${parts.join('、')}，已跳过显示。原始数据仍完整保留在浏览器中；为避免把缺失的记录当成删除，已暂停保存、导入与 GitHub 同步。请先「导出原始数据」或「导出备份」保存有效记录，再决定是否重置本机数据。`;
  }
  return `${issue.message || '本机账本的格式不符合预期。'} 原始数据仍原样保留在浏览器中；已暂停保存、导入与 GitHub 同步。请先导出原始数据备份，再决定是否重置本机数据。`;
}

/* 纯函数：把 store.getStatus() 的结果映射成状态徽标 / 文案 / 异常面板视图。 */
export function describeDataStatus(status = {}) {
  const info = status && typeof status === 'object' ? status : {};
  const issue = info.loadIssue || null;
  const hasIssue = !!issue;
  const storageOK = info.storageOK !== false;
  return {
    issue,
    hasIssue,
    storageOK,
    readOnly: hasIssue || info.readOnly === true,
    badgeText: hasIssue ? '本机数据异常' : (storageOK ? '已存本机' : '仅本次有效'),
    badgeWarn: !storageOK || hasIssue,
    copy: hasIssue ? DATA_COPY.readOnly : (storageOK ? DATA_COPY.saved : DATA_COPY.unavailable),
    issueTitle: hasIssue ? issueTitle(issue) : '',
    issueDescription: hasIssue ? issueDescription(issue) : '',
    showIssue: hasIssue
  };
}

/* 冲突列表里一条记录的展示文本（只作为 textContent，不拼 HTML）。 */
export function conflictRecordLabel(record) {
  if (!record) return '已删除';
  const name = record.item && record.item.name ? String(record.item.name) : '未命名';
  let paid;
  try {
    paid = formatMoney(record.totals && record.totals.paid);
  } catch (error) {
    paid = '0.00';
  }
  return `${name} ¥${paid}`;
}

/* 读取 store 状态：优先 store.getStatus()，缺失时回退到公开属性（便于注入简化 store/测试）。 */
function readStorageStatus(storage) {
  if (storage && typeof storage.getStatus === 'function') {
    try {
      const status = storage.getStatus();
      if (status && typeof status === 'object') return status;
    } catch (error) { /* 回退到属性读取 */ }
  }
  if (!storage) return { storageOK: false, hasStorage: false, readOnly: false, loadIssue: null };
  const issue = storage.loadIssue || null;
  return {
    storageOK: storage.storageOK !== false,
    hasStorage: storage.hasStorage !== false,
    readOnly: !!issue,
    loadIssue: issue
  };
}

/* 该 store 是否处于只读保护（解析/格式/未来版本/有损/读取失败）。 */
export function isLocalReadOnly(storage) {
  if (!storage) return false;
  const status = readStorageStatus(storage);
  return !!status.loadIssue || status.readOnly === true;
}

/* 供 app / 其他写入入口复用的独立只读检查：只读时用 notify 提示 READONLY_TOAST 并返回 false。
   面板实例上也暴露 panel.ensureLocalWritable()（使用该实例注入的 showToast）。 */
export function ensureLocalWritable(storage, notify = defaultShowToast) {
  if (!isLocalReadOnly(storage)) return true;
  try {
    if (typeof notify === 'function') notify(READONLY_TOAST);
  } catch (error) { /* 提示失败不改变返回值 */ }
  return false;
}

function errorMessageOf(error, fallback) {
  return error && typeof error.message === 'string' && error.message ? error.message : fallback;
}

/**
 * @param {object} options
 * @param {object} options.store LedgerStorage 实例
 * @param {object} options.syncService createSyncService 实例
 * @param {() => void} [options.onRecordsChanged] 导入/同步/重置/其他标签页改动成功后回调（app 重渲染整页）
 * @param {(message: string) => void} [options.showToast=dom.showToast] toast 注入（别名 notify）
 * @param {(message: string) => boolean} [options.confirm=window.confirm] 确认框注入
 * @param {Function} [options.downloadText=dom.downloadText] 下载注入
 * @param {() => Date} [options.now] 时间注入（导出时间戳/文件名）
 * @param {Document} [options.documentRef] 文档注入（测试用）
 * @param {boolean} [options.autoBind=true] 创建时是否自动 bind() 一次
 */
export function createDataPanel(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const store = opts.store;
  if (!store || typeof store.getRecords !== 'function' || typeof store.replaceState !== 'function') {
    throw new TypeError('createDataPanel：需要注入 store（LedgerStorage 实例，至少含 getRecords / replaceState）');
  }
  const syncService = opts.syncService;
  if (!syncService || typeof syncService.sync !== 'function' || typeof syncService.getConfig !== 'function') {
    throw new TypeError('createDataPanel：需要注入 syncService（createSyncService 实例，至少含 sync / getConfig）');
  }

  const onRecordsChanged = typeof opts.onRecordsChanged === 'function' ? opts.onRecordsChanged : null;
  const notify = typeof opts.showToast === 'function'
    ? opts.showToast
    : (typeof opts.notify === 'function' ? opts.notify : defaultShowToast);
  const download = typeof opts.downloadText === 'function' ? opts.downloadText : defaultDownloadText;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => new Date();
  const autoBind = opts.autoBind !== false;
  const fallbackDoc = typeof document !== 'undefined' ? document : null;

  /* 面板私有状态。同步基线由 syncService 管理；这里只保留界面相关状态。 */
  const state = {
    busy: false,
    conflict: null,             // { repo, sha, localVersion }
    localClearConfirmed: false, // 用户刚刚在本页逐条删空：下一次同步允许空删除且不再重复确认
    syncInitialized: false,     // 面板是否已确保 syncService.initConfig() 执行过（或 app 已初始化）
    statusKind: ''              // 当前 #syncStatus 的语义（'legacy' 用于旧版 Token 迁移提示）
  };

  const listeners = [];
  const boundKeys = new WeakMap();

  /* ---------- 基础辅助 ---------- */

  function getDoc() {
    if (opts.documentRef) return opts.documentRef;
    if (typeof document !== 'undefined') return document;
    return fallbackDoc;
  }

  function byId(id) {
    const doc = getDoc();
    if (!doc || typeof doc.getElementById !== 'function') return null;
    try {
      return doc.getElementById(id);
    } catch (error) {
      return null;
    }
  }

  function toast(message) {
    try {
      if (typeof notify === 'function') notify(message);
    } catch (error) { /* 提示失败不影响数据操作 */ }
  }

  function recordsChanged() {
    if (!onRecordsChanged) return;
    try {
      onRecordsChanged();
    } catch (error) {
      if (typeof console !== 'undefined' && console.error) {
        console.error('[一杯志] onRecordsChanged 回调出错：', error);
      }
    }
  }

  function askConfirm(message) {
    try {
      if (typeof opts.confirm === 'function') return !!opts.confirm(message);
      const scope = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
      if (scope && typeof scope.confirm === 'function') return !!scope.confirm(message);
    } catch (error) {
      return false;
    }
    return false;
  }

  function listen(target, type, key, handler) {
    if (!target || typeof target.addEventListener !== 'function') return false;
    let keys = boundKeys.get(target);
    if (keys && keys.has(key)) return false;
    if (!keys) {
      keys = new Set();
      boundKeys.set(target, keys);
    }
    keys.add(key);
    target.addEventListener(type, handler);
    listeners.push({ target, type, key, handler });
    return true;
  }

  function bind() {
    listen(byId('exportBtn'), 'click', 'export', handleExportBackupClick);
    listen(byId('importBtn'), 'click', 'import', handleImportClick);
    listen(byId('importFile'), 'change', 'import-change', handleImportChange);
    listen(byId('openSyncBtn'), 'click', 'open-sync', handleOpenSyncClick);
    listen(byId('closeSyncDialog'), 'click', 'close-sync', handleCloseSyncClick);
    listen(byId('syncForm'), 'submit', 'submit', handleSyncSubmit);
    listen(byId('syncKeepDevice'), 'click', 'keep-device', handleKeepDeviceClick);
    listen(byId('syncKeepGithub'), 'click', 'keep-github', handleKeepGithubClick);
    listen(byId('syncRepo'), 'input', 'input', handleRepoInput);
    listen(byId('syncToken'), 'input', 'input', handleTokenInput);
    listen(byId('syncRemember'), 'change', 'change', handleRememberChange);
    listen(byId('syncClearCreds'), 'click', 'clear-creds', handleClearCredsClick);
    listen(byId('exportRawBtn'), 'click', 'export-raw', handleExportRawClick);
    listen(byId('resetLocalBtn'), 'click', 'reset', handleResetClick);
    listen(byId('syncDialog'), 'cancel', 'cancel', handleSyncCancel);
    listen(byId('syncDialog'), 'close', 'close', handleSyncDialogClose);
    return api;
  }

  function destroy() {
    for (const entry of listeners.splice(0)) {
      try {
        if (entry.target && typeof entry.target.removeEventListener === 'function') {
          entry.target.removeEventListener(entry.type, entry.handler);
        }
      } catch (error) { /* 忽略个别节点解绑失败 */ }
      const keys = boundKeys.get(entry.target);
      if (keys) {
        keys.delete(entry.key);
        if (!keys.size) boundKeys.delete(entry.target);
      }
    }
  }

  /* ---------- 存储状态与只读保护 ---------- */

  function readStoreStatus() {
    return readStorageStatus(store);
  }

  function currentIssue() {
    return readStoreStatus().loadIssue || null;
  }

  function isReadOnlyNow() {
    return isLocalReadOnly(store);
  }

  function setSaveBadge(label, warn) {
    const badge = byId('saveStatus');
    if (!badge) return;
    if (badge.classList) badge.classList.toggle('is-warn', !!warn);
    const doc = getDoc();
    const canBuild = !!doc && typeof doc.createElement === 'function'
      && typeof badge.replaceChildren === 'function' && typeof doc.createTextNode === 'function';
    if (canBuild) {
      let dot = typeof badge.querySelector === 'function' ? badge.querySelector('i') : null;
      if (!dot) dot = doc.createElement('i');
      badge.replaceChildren(dot, doc.createTextNode(label));
    } else {
      badge.innerHTML = '<i></i>' + label;
      /* 极简 DOM 测试桩可能只实现 innerHTML 或 textContent 之一，这里兜底同步文本。 */
      if (typeof badge.textContent === 'string' && badge.textContent !== label && !badge.textContent.includes(label)) {
        badge.textContent = label;
      }
    }
  }

  /* 刷新「我的数据」卡片：徽标、说明文案、异常面板与恢复按钮。返回当前状态视图。 */
  function updateDataStatus() {
    const view = describeDataStatus(readStoreStatus());
    setSaveBadge(view.badgeText, view.badgeWarn);

    const copy = byId('dataCopy');
    if (copy) copy.textContent = view.copy;

    const box = byId('dataIssue');
    if (box) box.hidden = !view.hasIssue;
    const title = byId('dataIssueTitle');
    if (title && view.hasIssue) title.textContent = view.issueTitle;
    const text = byId('dataIssueText');
    if (text && view.hasIssue) text.textContent = view.issueDescription;

    const rawBtn = byId('exportRawBtn');
    if (rawBtn) rawBtn.hidden = !view.hasIssue;
    const resetBtn = byId('resetLocalBtn');
    if (resetBtn) resetBtn.hidden = !view.hasIssue;

    return view;
  }

  /* 只读保护时提示并返回 false；可给 app / entry-form 的其他写入入口复用。 */
  function ensureWritable() {
    if (!isReadOnlyNow()) return true;
    toast(READONLY_TOAST);
    return false;
  }

  /* ---------- 导出备份 / 原始数据 ---------- */

  function exportBackup() {
    const status = readStoreStatus();
    const hasIssue = !!status.loadIssue;
    let records = [];
    try {
      records = store.getRecords();
    } catch (error) {
      records = [];
    }
    if (!Array.isArray(records)) records = [];
    if (!records.length) {
      toast(hasIssue ? '暂无可导出的有效记录，请改用「导出原始数据」' : '还没有可导出的记录');
      return { ok: false, reason: 'empty' };
    }
    const now = nowFn();
    const payload = buildBackupPayload(records, now, { sort: 'asc', lossy: hasIssue });
    const filename = getBackupFilename(now);
    const count = payload.records.length;
    download(filename, serializeBackup(payload), 'application/json;charset=utf-8');
    toast(hasIssue
      ? `已导出 ${count} 条有效记录；无法读取的数据请另行用「导出原始数据」保存`
      : `已导出 ${count} 条记录的备份`);
    return { ok: true, count, filename, payload };
  }

  function exportRaw() {
    let raw = '';
    try {
      if (typeof store.rawText === 'function') raw = store.rawText();
      else if (typeof store.readRaw === 'function') raw = store.readRaw();
    } catch (error) {
      raw = '';
    }
    if (typeof raw !== 'string') raw = raw == null ? '' : String(raw);
    if (!raw) {
      toast('本机没有可导出的原始数据');
      return { ok: false, reason: 'empty' };
    }
    const filename = getRawRecoveryFilename(nowFn());
    download(filename, raw, 'text/plain;charset=utf-8');
    toast('已导出原始数据（内容未做任何修改）');
    return { ok: true, filename, raw };
  }

  /* ---------- 重置本机 ---------- */

  function resetLocalData() {
    if (!askConfirm(RESET_FIRST_CONFIRM)) return { ok: false, cancelled: true };
    if (!askConfirm(RESET_SECOND_CONFIRM)) return { ok: false, cancelled: true };
    let result;
    try {
      if (typeof store.resetLocalData !== 'function') throw new Error('本地存储服务不支持重置。');
      result = store.resetLocalData();
    } catch (error) {
      result = { ok: false, error: errorMessageOf(error, RESET_FAILED_FALLBACK) };
    }
    if (!result || !result.ok) {
      /* 重置失败：保留只读保护与面板状态，仅提示错误，允许用户重试。 */
      const message = (result && result.error) || RESET_FAILED_FALLBACK;
      toast(message);
      return { ok: false, error: message };
    }
    /* 重置只清本机。同步服务内存里可能还缓存旧基线，必须清掉：下次同步才会把 GitHub 账本拉回本机，
       而不是把空本机当成删除。 */
    try {
      if (typeof syncService.clearBaseline === 'function') syncService.clearBaseline();
    } catch (error) { /* 基线清不掉不阻塞重置（主账本与 SYNC_STATE_KEY 已由 store 处理） */ }
    state.conflict = null;
    state.localClearConfirmed = false;
    clearConflict();
    updateDataStatus();
    const message = result.storageOK
      ? '本机数据已重置。可导入备份，或打开 GitHub 同步从远端恢复。'
      : '本机数据已重置（当前浏览器存储不可用）';
    recordsChanged();
    toast(message);
    return { ok: true, saved: !!result.saved, storageOK: !!result.storageOK, result, message };
  }

  /* ---------- 导入备份 ---------- */

  async function importFile(file) {
    if (!file) return { ok: false, reason: 'no-file' };
    if (!ensureWritable()) return { ok: false, reason: 'readonly' };

    let size = Number(file.size);
    if (!Number.isFinite(size) || size <= 0) size = undefined;
    if (size !== undefined && size > MAX_BACKUP_BYTES) {
      toast('备份文件过大（超过 2 MB），无法导入');
      return { ok: false, reason: 'too-large' };
    }

    let text;
    try {
      if (typeof file.text !== 'function') throw new Error(IMPORT_READ_ERROR);
      text = await file.text();
    } catch (error) {
      toast(IMPORT_READ_ERROR);
      return { ok: false, reason: 'read-failed' };
    }

    const parsed = parseBackupText(text, size !== undefined ? { byteLength: size } : {});
    if (!parsed || !parsed.ok) {
      toast((parsed && parsed.error) || IMPORT_READ_ERROR);
      return { ok: false, reason: 'invalid', code: parsed && parsed.code };
    }

    /* 先整份校验并统计，不写入任何内容；同编号记录在确认前只标记为「覆盖」。 */
    const existing = store.getRecords();
    const plan = planImport(parsed.incoming, existing, { format: parsed.format });
    const skipped = plan.skipped;
    if (!plan.added && !plan.overwritten) {
      toast(`没有导入任何记录${skipped ? `（跳过 ${skipped} 条无效或重复数据）` : ''}`);
      return { ok: false, reason: 'empty-plan', plan };
    }
    if (plan.requiresConfirmation) {
      if (!askConfirm(describeImportPlan(plan))) {
        toast('已取消导入，本机记录没有改动');
        return { ok: false, cancelled: true, plan };
      }
    }

    /* 异步读取与确认期间本机状态可能变化：写入前再检查一次只读保护。 */
    if (!ensureWritable()) return { ok: false, reason: 'readonly', plan };

    let result;
    try {
      result = store.replaceState(plan.nextRecords);
    } catch (error) {
      const message = errorMessageOf(error, '导入失败，本机记录没有改动');
      toast(message);
      return { ok: false, reason: 'error', error: message, plan };
    }
    if (!result || !result.ok) {
      updateDataStatus();
      if (result && result.readOnly) {
        toast(result.error || READONLY_TOAST);
        return { ok: false, reason: 'readonly', plan };
      }
      const message = (result && result.error) || '导入失败，本机记录没有改动';
      toast(message);
      return { ok: false, reason: 'failed', error: message, plan };
    }

    state.conflict = null;
    state.localClearConfirmed = false;
    clearConflict();
    updateDataStatus();
    const saved = !!result.saved;
    const message = `已导入：新增 ${plan.added} 条，覆盖 ${plan.overwritten} 条${skipped ? `，跳过 ${skipped} 条无效或重复数据` : ''}${saved ? '' : '；本地存储不可用，关闭页面后不会保留'}`;
    recordsChanged();
    toast(message);
    return {
      ok: true, saved, added: plan.added, overwritten: plan.overwritten,
      skipped, plan, message, result
    };
  }

  /* ---------- 同步弹窗：状态展示 ---------- */

  function setSyncStatus(message, failed = false, kind = '') {
    const text = message == null ? '' : String(message);
    state.statusKind = text ? kind : '';
    const status = byId('syncStatus');
    if (!status) return;
    status.hidden = !text;
    status.textContent = text;
    if (status.classList) status.classList.toggle('vision-error', !!(text && failed));
  }

  function setSyncBusy(busy) {
    state.busy = !!busy;
    for (const id of SYNC_BUSY_IDS) {
      const element = byId(id);
      if (element) element.disabled = state.busy;
    }
    const submit = byId('syncSubmit');
    if (submit) submit.textContent = state.busy ? SYNC_MESSAGES.syncing : SYNC_MESSAGES.submit;
  }

  function hideConflictBox() {
    const box = byId('syncConflict');
    if (box) box.hidden = true;
  }

  function clearConflict() {
    state.conflict = null;
    hideConflictBox();
    const text = byId('syncConflictText');
    if (text) text.textContent = '';
    const list = byId('syncConflictList');
    if (list) {
      if (typeof list.replaceChildren === 'function') list.replaceChildren();
      else list.textContent = '';
    }
  }

  function showConflicts(conflicts, info) {
    state.conflict = { repo: info.repo, sha: info.sha, localVersion: info.localVersion };
    const text = byId('syncConflictText');
    if (text) text.textContent = `${conflicts.length} 条记录在两边都有更改，请为冲突项选一个版本。其他记录会照常合并。`;
    const list = byId('syncConflictList');
    if (list) {
      if (typeof list.replaceChildren === 'function') list.replaceChildren();
      else list.textContent = '';
      const doc = getDoc();
      const appendItem = line => {
        if (!doc || typeof doc.createElement !== 'function') return;
        const item = doc.createElement('li');
        item.textContent = line;
        if (typeof list.appendChild === 'function') list.appendChild(item);
      };
      for (const entry of conflicts.slice(0, 5)) {
        appendItem(`本机 ${conflictRecordLabel(entry.device)} · GitHub ${conflictRecordLabel(entry.github)}`);
      }
      if (conflicts.length > 5) appendItem(`还有 ${conflicts.length - 5} 条冲突记录。`);
    }
    const box = byId('syncConflict');
    if (box) box.hidden = false;
  }

  function cleanupModalClass() {
    const doc = getDoc();
    if (!doc || !doc.documentElement) return;
    let anyOpen = false;
    try {
      anyOpen = typeof doc.querySelector === 'function' ? !!doc.querySelector('dialog[open]') : false;
    } catch (error) {
      return;
    }
    if (!anyOpen && doc.documentElement.classList) doc.documentElement.classList.remove('modal-open');
  }

  /* ---------- 同步配置与弹窗 ---------- */

  function safeGetConfig() {
    try {
      const config = syncService.getConfig();
      return config && typeof config === 'object' ? config : {};
    } catch (error) {
      return {};
    }
  }

  function safeGetBaseline() {
    if (typeof syncService.getBaseline !== 'function') return null;
    try {
      const baseline = syncService.getBaseline();
      return baseline && typeof baseline === 'object' ? baseline : null;
    } catch (error) {
      return null;
    }
  }

  /* 只在面板首次需要时初始化同步配置；若 syncService 已有非空配置（app 已调用 initConfig）则跳过，
     避免重复迁移把旧版 Token 从会话内存里抹掉。 */
  function ensureSyncInitialized() {
    let config = safeGetConfig();
    if (!state.syncInitialized) {
      const hasState = !!(config.repo || config.token || config.remember === true || config.legacyTokenLoaded === true);
      if (!hasState && typeof syncService.initConfig === 'function') {
        try {
          syncService.initConfig();
        } catch (error) { /* 配置读取失败不阻塞弹窗打开；后续提交时由 syncService 报错 */ }
        config = safeGetConfig();
      }
      state.syncInitialized = true;
    }
    return config;
  }

  function applySyncConfigToForm(config) {
    const cfg = config && typeof config === 'object' ? config : safeGetConfig();
    const repoInput = byId('syncRepo');
    if (repoInput && cfg.repo) repoInput.value = cfg.repo;
    const tokenInput = byId('syncToken');
    if (tokenInput && cfg.token) tokenInput.value = cfg.token;
    const rememberInput = byId('syncRemember');
    if (rememberInput) rememberInput.checked = cfg.remember === true;
    return cfg;
  }

  function initSyncConfig() {
    const config = ensureSyncInitialized();
    applySyncConfigToForm(config);
    return config;
  }

  function openSync() {
    const config = ensureSyncInitialized();
    if (!state.busy) {
      applySyncConfigToForm(config);
      const repoInput = byId('syncRepo');
      if (repoInput && !repoInput.value) {
        const baseline = safeGetBaseline();
        if (baseline && typeof baseline.repo === 'string' && baseline.repo) repoInput.value = baseline.repo;
      }
      if (config.legacyTokenLoaded) {
        setSyncStatus(LEGACY_TOKEN_NOTICE, false, 'legacy');
      }
    }
    const dialog = byId('syncDialog');
    if (dialog) openModal(dialog);
    return config;
  }

  function closeSync() {
    const dialog = byId('syncDialog');
    if (!dialog) return false;
    closeModal(dialog);
    cleanupModalClass();
    return true;
  }

  function handleRepoInput() {
    const input = byId('syncRepo');
    const value = input ? String(input.value == null ? '' : input.value) : '';
    if (typeof syncService.changeRepo === 'function') syncService.changeRepo(value);
    /* 旧版：改仓库立即清空表单里的 Token（避免把旧 Token 发给新仓库）、冲突与状态提示。
       输入过程中不把规范化后的仓库名写回 input，避免光标跳动或闪现校验错误。 */
    const tokenInput = byId('syncToken');
    if (tokenInput) tokenInput.value = '';
    state.conflict = null;
    hideConflictBox();
    setSyncStatus('');
  }

  function handleTokenInput() {
    const input = byId('syncToken');
    const value = input ? String(input.value == null ? '' : input.value) : '';
    if (typeof syncService.setToken === 'function') syncService.setToken(value);
    /* 旧版 Token 迁移提示：用户改动 Token 后旧提示不再适用（service 会复位 legacyTokenLoaded）。 */
    if (state.statusKind === 'legacy') {
      const config = safeGetConfig();
      if (!config.legacyTokenLoaded) setSyncStatus('');
    }
  }

  function handleRememberChange() {
    const input = byId('syncRemember');
    if (typeof syncService.setRemember === 'function') syncService.setRemember(!!(input && input.checked));
  }

  function disconnectSync() {
    if (state.busy) return safeGetConfig();
    /* 二次确认；用户取消则什么都不做（不修改内存配置、不清表单、不清基线）。 */
    if (!askConfirm(SYNC_MESSAGES.disconnectConfirm)) {
      return safeGetConfig();
    }
    let config;
    try {
      config = typeof syncService.disconnect === 'function'
        ? syncService.disconnect({ keepBaseline: true })
        : safeGetConfig();
    } catch (error) {
      config = safeGetConfig();
    }
    let credentialsRemaining = false;
    try {
      if (typeof syncService.hasStoredCredentials === 'function') {
        credentialsRemaining = syncService.hasStoredCredentials() === true;
      }
    } catch (error) {
      credentialsRemaining = true;
    }
    if (!credentialsRemaining) {
      try {
        const after = safeGetConfig();
        if (after && after.token) credentialsRemaining = true;
      } catch (error) { /* 忽略 */ }
    }
    state.conflict = null;
    state.localClearConfirmed = false;
    clearConflict();
    const repoInput = byId('syncRepo');
    if (repoInput) repoInput.value = '';
    const tokenInput = byId('syncToken');
    if (tokenInput) tokenInput.value = '';
    const rememberInput = byId('syncRemember');
    if (rememberInput) rememberInput.checked = false;
    if (credentialsRemaining) {
      setSyncStatus(SYNC_MESSAGES.disconnectFailed, true);
      toast(SYNC_MESSAGES.disconnectFailed);
      return { ...(config || {}), credentialsCleared: false };
    }
    setSyncStatus(SYNC_MESSAGES.disconnected);
    return { ...(config || {}), credentialsCleared: true };
  }

  /* ---------- 同步执行 ---------- */

  async function runSync(choice = null) {
    if (state.busy) return { ok: false, busy: true };
    const form = byId('syncForm');
    if (form && typeof form.reportValidity === 'function') {
      let valid = true;
      try {
        valid = form.reportValidity();
      } catch (error) {
        valid = true;
      }
      if (valid === false) return { ok: false, invalid: true };
    }

    const clearConfirmed = state.localClearConfirmed === true;
    const previousConflict = state.conflict;
    const repoInput = byId('syncRepo');
    const tokenInput = byId('syncToken');
    const rememberInput = byId('syncRemember');
    const config = safeGetConfig();
    /* 表单是用户当前输入的直接来源（输入事件已同步到 syncService）；若表单值缺失/为空
       （例如测试只配置了 syncService、未操作表单），再回退到 getConfig() 的会话配置。 */
    const formRepo = repoInput ? String(repoInput.value == null ? '' : repoInput.value).trim().toLowerCase() : '';
    const repo = formRepo || String(config.repo || '').trim().toLowerCase();
    const formToken = tokenInput ? String(tokenInput.value == null ? '' : tokenInput.value).trim() : '';
    const token = formToken || String(config.token || '').trim();
    /* 复选框存在时以其 checked 为准（用户取消勾选即为 false），避免旧 config.remember=true 被 OR 回 true。 */
    const remember = rememberInput ? rememberInput.checked === true : config.remember === true;

    let saveFailure = null;
    let saveCalled = false;
    let localVersion = '';

    /* saveLocal 钩子：services/sync.js 在远端成功写入后 await 它。这里重新读取本机账本，
       检测同步期间是否有并发本地改动或只读异常，再决定是否写入合并结果。 */
    function performLocalSave(records) {
      saveCalled = true;
      saveFailure = null;
      try {
        const hasBackend = typeof store.hasStorage === 'boolean'
          ? store.hasStorage
          : (store.storage !== undefined ? !!store.storage : true);
        if (hasBackend && typeof store.load === 'function') store.load();
        if (isReadOnlyNow()) {
          saveFailure = { reason: 'issue' };
          return false;
        }
        if (hasBackend) {
          let currentVersion;
          try {
            currentVersion = JSON.stringify(normalizeSyncRecords(store.getRecords()));
          } catch (error) {
            saveFailure = { reason: 'issue', error };
            return false;
          }
          if (currentVersion !== localVersion) {
            saveFailure = { reason: 'concurrent' };
            return false;
          }
        }
        const result = store.replaceState(records);
        if (!result || !result.ok) {
          saveFailure = {
            reason: result && result.readOnly ? 'readonly' : 'failed',
            message: (result && result.error) || SYNC_MESSAGES.localSaveFailed,
            result: result || null
          };
          return false;
        }
        if (!result.saved) {
          saveFailure = {
            reason: 'unsaved',
            message: (result && result.error) || SYNC_MESSAGES.localSaveFailed,
            result
          };
          return false;
        }
        return true;
      } catch (error) {
        saveFailure = { reason: 'error', error };
        return false;
      }
    }

    setSyncBusy(true);
    setSyncStatus(SYNC_MESSAGES.checking);
    hideConflictBox();

    try {
      if (!syncService || typeof syncService.sync !== 'function') throw new Error(SYNC_MESSAGES.missingService);

      /* 只读保护（解析失败/格式异常/未来版本/有损/读取失败）：不读远端、不写本机。 */
      if (isReadOnlyNow()) {
        updateDataStatus();
        throw new Error(SYNC_MESSAGES.readOnly);
      }
      const hasBackendBefore = typeof store.hasStorage === 'boolean'
        ? store.hasStorage
        : (store.storage !== undefined ? !!store.storage : true);
      if (hasBackendBefore && typeof store.load === 'function') store.load();
      if (isReadOnlyNow()) {
        state.conflict = null;
        clearConflict();
        updateDataStatus();
        recordsChanged();
        throw new Error(SYNC_MESSAGES.readOnly);
      }

      const local = normalizeSyncRecords(store.getRecords());
      localVersion = JSON.stringify(local);
      const resolution = choice && previousConflict && previousConflict.repo === repo && previousConflict.localVersion === localVersion
        ? { sha: previousConflict.sha, choice }
        : null;

      const result = await syncService.sync({
        repo,
        token,
        remember,
        local,
        resolution,
        confirmEmptyDeletion: info => {
          if (clearConfirmed) return true;
          const remoteCount = info && info.remoteCount != null ? info.remoteCount : 0;
          return askConfirm(`本机当前没有记录，继续同步会删除 GitHub 账本上的 ${remoteCount} 条记录，并清空远端账本。\n只有在你确实要清空 GitHub 账本时才继续。确定同步吗？`);
        },
        saveLocal: records => performLocalSave(records)
      });

      if (!result || typeof result !== 'object') throw new Error('同步服务返回了空结果，请重试。');

      if (result.cancelled) {
        setSyncStatus(SYNC_MESSAGES.cancelled);
        return { ok: false, cancelled: true, reason: result.reason || 'empty-local-deletion', result };
      }

      if (Array.isArray(result.conflicts) && result.conflicts.length) {
        /* 冲突不修改本机记录；配置已由 syncService 提交，等待用户选择保留设备版或 GitHub 版。 */
        showConflicts(result.conflicts, { repo, sha: result.sha, localVersion });
        setSyncStatus('');
        return { ok: false, conflicts: result.conflicts, result };
      }

      if (!Array.isArray(result.records)) throw new Error('同步服务返回的结果缺少记录列表，请重试。');

      /* 实际的 services/sync.js 总会调用 saveLocal；这里仅兼容注入的简化 syncService。 */
      if (!saveCalled) performLocalSave(result.records);

      const savedOk = result.localSaved === undefined ? !saveFailure : result.localSaved === true;
      const baselineSaved = result.baselineSaved !== false;

      clearConflict();
      updateDataStatus();
      let message;
      let failed = false;
      if (!savedOk) {
        const reason = saveFailure ? saveFailure.reason : 'failed';
        if (reason === 'concurrent') {
          message = SYNC_MESSAGES.concurrent;
          failed = true;
        } else if (reason === 'issue') {
          message = SYNC_MESSAGES.issueDuringSync;
          failed = true;
        } else if (saveFailure && saveFailure.message) {
          message = saveFailure.message;
          failed = true;
        } else {
          message = SYNC_MESSAGES.localSaveFailed;
          failed = true;
        }
      } else if (!baselineSaved) {
        message = SYNC_MESSAGES.baselineFailed;
        failed = true;
      } else {
        message = `已同步 ${result.records.length} 条记录。`;
      }
      recordsChanged();
      setSyncStatus(message, failed);
      return {
        ok: !!(savedOk && baselineSaved),
        savedLocally: savedOk,
        baselineSaved,
        records: result.records,
        message,
        result
      };
    } catch (error) {
      const message = errorMessageOf(error, '同步失败，请重试。');
      setSyncStatus(message, true);
      return { ok: false, error: message };
    } finally {
      state.localClearConfirmed = false;
      setSyncBusy(false);
    }
  }

  /* ---------- 多标签页与其他入口的本地变更 ---------- */

  /* window 'storage' 事件入口：交给 store.handleStorageEvent 判断并重新读取；
     已处理（changed !== false）时重置冲突/删空确认、刷新数据状态与整页，并给旧版一致的 toast；
     内容与当前一致（changed === false）时跳过重绘与 toast，仍返回 handled:true。 */
  function handleStorageEvent(event) {
    if (!event || typeof store.handleStorageEvent !== 'function') return { handled: false };
    let result;
    try {
      result = store.handleStorageEvent(event);
    } catch (error) {
      return { handled: false };
    }
    if (!result || !result.handled) return { handled: false };
    if (result.changed === false) return result;
    state.conflict = null;
    state.localClearConfirmed = false;
    clearConflict();
    updateDataStatus();
    recordsChanged();
    toast(result.issue
      ? '其他标签页改动了本机账本，但读取异常；已暂停保存与同步并保留原始数据'
      : '已载入其他标签页的本机账本改动');
    return result;
  }

  /* 显式设置「本页用户刚逐条删空」标记（true 仅用于单条删除确认后的首次同步；
     普通新增/导入/同步结束/重置都应复位为 false）。 */
  function setLocalClearConfirmed(value) {
    state.localClearConfirmed = value === true;
    return state.localClearConfirmed;
  }

  /* app 通过 store 直接新增/编辑/删除记录后调用（entry-form / vision-dialog 保存成功、
     订单明细删除记录后）：与旧版 persistLocalState + 删除分支一致——本机还有记录时复位删空确认，
     本机被删空时记为「用户刚显式删空」（下一次同步允许清空远端且不再重复确认）；同时清除过期冲突
     并刷新数据状态（不重新渲染；渲染由 app 自己负责）。返回当前 localClearConfirmed。 */
  function noteLocalRecordsChanged() {
    let count = 0;
    try {
      const records = store.getRecords();
      count = Array.isArray(records) ? records.length : 0;
    } catch (error) {
      count = 0;
    }
    state.localClearConfirmed = count === 0;
    state.conflict = null;
    clearConflict();
    updateDataStatus();
    return state.localClearConfirmed;
  }

  /* ---------- 事件处理器 ---------- */

  function handleExportBackupClick() { return exportBackup(); }
  function handleExportRawClick() { return exportRaw(); }
  function handleResetClick() { return resetLocalData(); }
  function handleOpenSyncClick() { return openSync(); }
  function handleCloseSyncClick() { closeSync(); }
  function handleSyncSubmit(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    return runSync(null);
  }
  function handleKeepDeviceClick() { return runSync('device'); }
  function handleKeepGithubClick() { return runSync('github'); }
  function handleSyncCancel(event) {
    if (state.busy && event && typeof event.preventDefault === 'function') event.preventDefault();
  }
  function handleSyncDialogClose() { cleanupModalClass(); }
  function handleClearCredsClick() { return disconnectSync(); }

  function handleImportClick() {
    const input = byId('importFile');
    if (input && typeof input.click === 'function') input.click();
  }

  function handleImportChange() {
    const input = byId('importFile');
    const file = input && input.files && input.files[0];
    const cleanup = () => {
      const current = byId('importFile');
      if (current) current.value = '';
    };
    let pending;
    try {
      pending = importFile(file);
    } catch (error) {
      toast(errorMessageOf(error, '导入失败，本机记录没有改动'));
      cleanup();
      return;
    }
    Promise.resolve(pending).catch(error => {
      toast(errorMessageOf(error, '导入失败，本机记录没有改动'));
    }).then(cleanup, cleanup);
  }

  /* ---------- 对外 API ---------- */

  const api = {
    bind,
    destroy,
    updateDataStatus,
    ensureLocalWritable: ensureWritable,
    exportBackup,
    exportRaw,
    resetLocalData,
    importFile,
    importBackupFile: importFile,
    handleImportFile: importFile,
    openSync,
    closeSync,
    runSync,
    sync: runSync,
    syncLedger: runSync,
    disconnectSync,
    applySyncConfigToForm,
    initSyncConfig,
    handleStorageEvent,
    setLocalClearConfirmed,
    noteLocalRecordsChanged,
    clearConflict,
    getSyncState: () => ({
      busy: state.busy,
      conflict: state.conflict ? { ...state.conflict } : null,
      localClearConfirmed: state.localClearConfirmed,
      syncInitialized: state.syncInitialized,
      statusKind: state.statusKind
    }),
    getSyncConfig: () => safeGetConfig(),
    isSyncOpen: () => {
      const dialog = byId('syncDialog');
      return !!(dialog && dialog.open);
    }
  };

  /* 初始化：同步刷新一次数据卡片（与旧版页面初始化一致）；若 app 已提前 initConfig，顺手回填表单。 */
  updateDataStatus();
  applySyncConfigToForm(safeGetConfig());
  if (autoBind) bind();

  return api;
}

export default createDataPanel;
