/* GitHub 私有仓库同步 I/O 服务：低层 contents API 同步、Token 配置与同步基线。
   - 同步文件固定为仓库根目录 ledger.json：{ app: 'coffee-diary-sync', version: 1, records }；
   - 只接受 Private 仓库与细粒度 github_pat_ Token；Token 只发给 api.github.com，绝不进入账本、
     同步文件或基线；
   - Token 默认只在页面会话内存中；仅当用户显式勾选「记住」且同步成功后，才写入
     SYNC_CONFIG_KEY（{ repo, token, remember: true }）；旧版无条件保存的 { repo, token } 首次加载
     时迁入会话内存并立即从 localStorage 删除；
   - 本模块不操作页面 DOM、不弹窗、不读写本机账本（local 记录由调用方传入）。 */
import { SYNC_CONFIG_KEY, SYNC_STATE_KEY } from '../config.js';
import { isValidRecord, normalizeRecord } from '../domain/records.js';

const FILE = 'ledger.json';
const API = 'https://api.github.com';
const LIMIT = 900 * 1024;

export const SYNC_TIMEOUT_MS = 25000;
export const LEGACY_TOKEN_NOTICE = '旧版曾把 Token 自动保存在浏览器里。现已从 localStorage 移除，只在本次页面会话中保留；如需下次自动填入，请勾选「在此浏览器记住 Token」并在同步成功后重新保存。';

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/* 记录按 id 排序的比较函数（与旧 github-sync.js 完全一致）。 */
export const byId = (left, right) => left.id < right.id ? -1 : Number(left.id > right.id);

/* 三方合并：base 为上次同步后的基线，local 为本机，remote 为 GitHub。
   - 两边相同，或远端未变：取本机（含本机删除）；
   - 本机未变：取远端（含远端删除）；
   - 两边都改了：有 choice（'device' | 'github'）按选择，否则记入 conflicts 等待用户选择。
   返回 { records, conflicts }，均按 id 排序。 */
export function mergeRecords(base, local, remote, choice) {
  const baseline = new Map(base.map(record => [record.id, record]));
  const device = new Map(local.map(record => [record.id, record]));
  const github = new Map(remote.map(record => [record.id, record]));
  const ids = new Set([...baseline.keys(), ...device.keys(), ...github.keys()]);
  const records = [];
  const conflicts = [];
  for (const id of ids) {
    const previous = baseline.get(id);
    const onDevice = device.get(id);
    const onGithub = github.get(id);
    let record;
    if (same(onDevice, onGithub) || same(onGithub, previous)) record = onDevice;
    else if (same(onDevice, previous)) record = onGithub;
    else if (choice) record = choice === 'device' ? onDevice : onGithub;
    else conflicts.push({ id, device: onDevice, github: onGithub });
    if (record) records.push(record);
  }
  return { records: records.sort(byId), conflicts: conflicts.sort(byId) };
}

function apiError(status) {
  if (status === 401) return 'GitHub 凭据无效或已过期，请更新 Token。';
  if (status === 403) return 'GitHub 拒绝了请求。请确认 Token 对该仓库的 Contents 权限为 Read and write，或稍后重试。';
  if (status === 404) return '无法访问该仓库。请检查仓库名称及 Token 的仓库授权。';
  if (status === 429) return 'GitHub 请求过于频繁，请稍后重试。';
  return `GitHub 返回 ${status}，请稍后重试。`;
}

/* 把账本记录归一化为同步文件中的紧凑结构；无效或重复记录直接抛错，绝不让坏数据进入同步文件。
   与旧版 normalizeSyncRecords 完全一致（source 只保留 ai / manual，按 id 排序）。 */
export function normalizeSyncRecords(records) {
  if (!Array.isArray(records)) throw new Error('同步文件缺少记录列表。');
  const seen = new Set();
  return records.map(raw => {
    if (!isValidRecord(raw) || seen.has(raw.id)) throw new Error('同步文件包含重复或无效记录。');
    seen.add(raw.id);
    const source = raw.source === 'ai' ? 'ai' : 'manual';
    const r = normalizeRecord(raw, source);
    const { item, fees, discounts, totals } = r;
    return {
      id: r.id, source, orderedAt: r.orderedAt, brand: r.brand, shop: r.shop,
      platform: r.platform, fulfillment: r.fulfillment, status: r.status, deliveryNote: r.deliveryNote, remark: r.remark,
      item: {
        name: item.name, size: item.size, temperature: item.temperature, specs: item.specs,
        quantity: item.quantity, originalPrice: item.originalPrice, paidPrice: item.paidPrice
      },
      fees: { packaging: fees.packaging, deliveryOriginal: fees.deliveryOriginal, deliveryPaid: fees.deliveryPaid },
      discounts: { item: discounts.item, delivery: discounts.delivery, coupon: discounts.coupon },
      totals: { original: totals.original, discount: totals.discount, paid: totals.paid }
    };
  }).sort(byId);
}

/* 从本机账本状态（{ manualRecords }）取同步用记录。 */
export function deviceSyncRecords(state) {
  return normalizeSyncRecords(state && state.manualRecords);
}

/* 低层 GitHub 同步（由旧 github-sync.js 的 sync 迁移）。
   参数：
     repo                   owner/repo
     token                  细粒度 github_pat_ Token（仅放 Authorization 头）
     base                   上次同步成功的基线记录（没有则 []）
     local                  本机当前记录（已归一化）
     normalize              把远端 records 校验/归一化为记录数组的函数（失败抛错）
     resolution             可选 { sha, choice: 'device' | 'github' }，仅当仍针对同一远端 sha 时生效
     signal                 可选 AbortSignal（调用方负责 25s 超时；本模块只透传并在中止时给中文提示）
     confirmEmptyDeletion   可选 async ({ remoteCount, baseCount }) => boolean；本机为空且会清空非空远端时
                            必须明确返回 true 才允许 PUT 空账本；未提供/返回 false/抛错都取消
     fetchImpl              可选 fetch 注入（测试用）
   返回：
     { records }                         已合并（并在需要时已 PUT）的记录
     { conflicts, sha }                  存在两边都改且未指定 choice 的记录，未写入远端
     { cancelled: true, reason: 'empty-local-deletion', sha }   空账本删除被护栏拦下，未写入远端 */
export async function syncRemote({ repo, token, base = [], local = [], normalize, resolution, signal, confirmEmptyDeletion, fetchImpl } = {}) {
  if (typeof repo !== 'string' || !/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo) || repo.endsWith('/.') || repo.endsWith('/..')) {
    throw new Error('请用 owner/repo 格式填写私有仓库。');
  }
  if (typeof token !== 'string' || !token.startsWith('github_pat_')) {
    throw new Error('请填写仅授权给这个私有仓库的细粒度 GitHub Token。');
  }
  const doFetch = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const request = async (path, options) => {
    try {
      return await doFetch(API + path, {
        ...options,
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal
      });
    } catch (error) {
      if (signal && signal.aborted) throw new Error('连接 GitHub 超时，请重试。');
      throw new Error('无法连接 GitHub，请检查网络后重试。');
    }
  };

  const repoPath = '/repos/' + repo;
  const repoResponse = await request(repoPath);
  if (!repoResponse.ok) throw new Error(apiError(repoResponse.status));
  const metadata = await repoResponse.json();
  if (metadata.private !== true || metadata.visibility !== 'private') throw new Error('请选择可见性为 Private 的仓库。');
  const branch = metadata.default_branch;
  if (typeof branch !== 'string' || !branch) throw new Error('找不到目标仓库的默认分支。');
  const filePath = `${repoPath}/contents/${FILE}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const get = await request(`${filePath}?ref=${encodeURIComponent(branch)}`);
    let sha = '';
    let remote = [];
    if (get.ok) {
      const file = await get.json();
      if (file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string' || !file.sha) {
        throw new Error('GitHub 上的 ledger.json 无法作为同步文件读取。');
      }
      if (file.size > LIMIT) throw new Error('GitHub 上的账本超过同步大小上限。');
      try {
        const bytes = Uint8Array.from(atob(file.content), char => char.charCodeAt(0));
        const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (data.app !== 'coffee-diary-sync' || data.version !== 1) throw new Error('unsupported format');
        remote = normalize(data.records);
        sha = file.sha;
      } catch (error) {
        throw new Error('GitHub 上的 ledger.json 格式无效，请保留文件并检查仓库。');
      }
    } else if (get.status === 409) {
      throw new Error('请先在目标仓库创建 README，让仓库有可写入的分支。');
    } else if (get.status !== 404) {
      throw new Error(apiError(get.status));
    } else if (base.length) {
      throw new Error('之前同步过的 ledger.json 已不存在。本机记录仍可用，请从仓库历史恢复该文件。');
    }

    const choice = resolution && sha === resolution.sha ? resolution.choice : null;
    const { records, conflicts } = mergeRecords(base, local, remote, choice);
    if (conflicts.length) return { conflicts, sha };
    if (same(records, remote)) return { records };
    /* 最后一道护栏：本机为空、且这次合并会清空非空的远端账本时，
       必须有调用方（界面）明确确认；没有确认回调就拒绝写入，绝不 PUT 空账本。 */
    if (!records.length && !local.length && remote.length) {
      if (typeof confirmEmptyDeletion !== 'function') {
        throw new Error('本机没有记录，已暂停同步以避免清空 GitHub 账本。请先确认本机数据是否完整。');
      }
      let confirmed = false;
      try {
        confirmed = await confirmEmptyDeletion({ remoteCount: remote.length, baseCount: base.length }) === true;
      } catch (error) {
        confirmed = false;
      }
      if (!confirmed) return { cancelled: true, reason: 'empty-local-deletion', sha };
    }

    const body = new TextEncoder().encode(JSON.stringify({ app: 'coffee-diary-sync', version: 1, records }, null, 2));
    if (body.length > LIMIT) throw new Error('账本超过 GitHub 单文件同步上限，请先使用「导出备份」保存。');
    const content = btoa(Array.from(body, byte => String.fromCharCode(byte)).join(''));
    const put = await request(filePath, {
      method: 'PUT',
      body: JSON.stringify({ message: 'Sync coffee diary records', content, branch, ...(sha ? { sha } : {}) })
    });
    if (put.ok) return { records };
    if (attempt === 0 && (put.status === 409 || (!sha && put.status === 422))) continue;
    if (put.status === 409) throw new Error('另一台设备刚刚更新了 GitHub 账本，请再同步一次。');
    if (!sha && put.status === 422) throw new Error('无法创建同步文件。请确认目标仓库已初始化 README，且默认分支允许写入。');
    throw new Error(apiError(put.status));
  }
}

/* ---------- 同步配置与基线服务 ---------- */

function defaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch (error) {
    return null;
  }
}

function normalizeRepo(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function normalizeToken(value) {
  return String(value == null ? '' : value).trim();
}

/* saveLocal 钩子的返回值：显式 false / { saved: false } / { ok: false } 视为本机账本未落盘。 */
function localSaveFailed(value) {
  if (value === false) return true;
  if (value && typeof value === 'object' && (value.saved === false || value.ok === false)) return true;
  return false;
}

/* 创建同步配置/基线服务（每个页面一个实例）。
   配置对象内存形态：{ repo, token, remember, legacyTokenLoaded }。
   建议流程：initConfig() → 表单回填 getConfig() → 用户编辑时调用 setToken / changeRepo /
   setRemember（或 forgetToken）→ sync(...) 成功或冲突时自动 commitConfig（并保存基线）→ disconnect()。
   所有改配置的方法都返回当前配置的内存快照（副本）；setBaseline 返回是否成功写入 localStorage；
   sync 返回 syncRemote 的结果并附带 configCommitted / baselineSaved（以及使用 saveLocal 钩子时的
   localSaved）。本机账本重置后请调用 clearBaseline()（或 setBaseline(null)）清掉内存缓存基线。 */
export function createSyncService(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  /* 构造未显式传入 storage（或传了 undefined）时，每次动态解析 window.localStorage，
     避免账本 storage 探针失败/后续被禁用后 Token 配置永久写不进、删不掉。 */
  const hasExplicitStorage = Object.prototype.hasOwnProperty.call(opts, 'storage') && opts.storage !== undefined;
  const explicitStorage = hasExplicitStorage ? (opts.storage || null) : null;
  const getStore = () => (hasExplicitStorage ? explicitStorage : defaultStorage());
  const config = { repo: '', token: '', remember: false, legacyTokenLoaded: false };
  let baseline = null;

  function snapshot() {
    return { ...config };
  }

  function readStored() {
    const target = getStore();
    if (!target) return null;
    try {
      const saved = JSON.parse(target.getItem(SYNC_CONFIG_KEY));
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : null;
    } catch (error) {
      return null;
    }
  }

  function writeStored(value) {
    const target = getStore();
    if (!target) return false;
    try {
      if (value) target.setItem(SYNC_CONFIG_KEY, JSON.stringify(value));
      else target.removeItem(SYNC_CONFIG_KEY);
      return true;
    } catch (error) {
      return false;
    }
  }

  /* 删除持久化凭据：先直接 removeItem（配额满 setItem 失败时 removeItem 通常仍可执行），
     再 best-effort 只写回 { repo }（写失败忽略，仓库名不存无妨，Token 必须删干净）。
     返回是否成功清除了持久化 Token / remember 标记。 */
  function removeStoredTokenBestEffort(repo) {
    const target = getStore();
    if (!target) return true;
    let removed = true;
    try {
      target.removeItem(SYNC_CONFIG_KEY);
    } catch (error) {
      removed = false;
    }
    if (repo) {
      try {
        target.setItem(SYNC_CONFIG_KEY, JSON.stringify({ repo }));
      } catch (error) { /* 仓库名保存失败可忽略 */ }
    }
    if (removed) {
      try {
        const still = target.getItem(SYNC_CONFIG_KEY);
        if (still) {
          const parsed = JSON.parse(still);
          if (parsed && typeof parsed === 'object' && (parsed.token || parsed.remember === true)) removed = false;
        }
      } catch (error) { /* 无法复核时不推翻 removeItem 成功结果 */ }
    }
    return removed;
  }

  /* 从 localStorage 立即删除 Token（保留仓库名）。不触碰本次会话内存中的 Token。
     返回是否成功清除了存储中的 Token/记住标记。 */
  function clearStoredToken() {
    const saved = readStored();
    const repo = saved && typeof saved.repo === 'string' ? saved.repo : '';
    /* 即便 readStored 解析失败（如损坏字符串残留），也直接 removeItem 清掉；返回是否成功清干净。 */
    return removeStoredTokenBestEffort(repo);
  }

  /* 是否存在持久化凭据残留（供断开同步后 UI 复核提示）。 */
  function hasStoredCredentials() {
    const target = getStore();
    if (!target) return false;
    try {
      const raw = target.getItem(SYNC_CONFIG_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return true;
      return Boolean(parsed.token || parsed.remember === true);
    } catch (error) {
      return true;
    }
  }

  /* 启动时读取存储的同步配置：
     - { repo, token, remember: true }：显式记住过，继续使用；
     - 旧版无 remember 标记的 { repo, token }（或 remember 非 true）：Token 只放进本次会话内存，
       立即从 localStorage 删除，legacyTokenLoaded=true，供 UI 提示用户重新勾选记住；
     - 只有 repo 时仅恢复仓库名。 */
  function initConfig() {
    config.repo = '';
    config.token = '';
    config.remember = false;
    config.legacyTokenLoaded = false;
    const saved = readStored();
    if (!saved) return snapshot();
    const repo = typeof saved.repo === 'string' ? saved.repo : '';
    const token = typeof saved.token === 'string' ? saved.token : '';
    const remember = saved.remember === true;
    config.repo = repo;
    if (remember && token) {
      config.token = token;
      config.remember = true;
      return snapshot();
    }
    if (token) {
      config.token = token;
      config.legacyTokenLoaded = true;
      clearStoredToken();
    } else if (remember) {
      clearStoredToken();
    }
    return snapshot();
  }

  function getConfig() {
    return snapshot();
  }

  /* 同步成功（或仓库/Token 校验通过并返回冲突）后调用。未勾选记住时只写仓库名，绝不把 Token
     写进 localStorage；勾选且 Token 非空时写 { repo, token, remember: true }。 */
  function commitConfig(repo, token, remember) {
    const nextRepo = normalizeRepo(repo);
    const nextToken = normalizeToken(token);
    const nextRemember = remember === true;
    config.repo = nextRepo;
    config.token = nextToken;
    config.remember = nextRemember;
    config.legacyTokenLoaded = false;
    if (nextRemember && nextToken) {
      /* 若新 Token 写入失败（配额满），补做 removeItem 清掉可能残留的旧 Token，避免下次恢复旧凭据。 */
      if (!writeStored({ repo: nextRepo, token: nextToken, remember: true })) removeStoredTokenBestEffort(nextRepo);
    } else {
      /* 未勾选记住：先 removeItem 抹掉任何已存 Token，再 best-effort 写仓库名。 */
      removeStoredTokenBestEffort(nextRepo);
    }
    return snapshot();
  }

  /* 用户修改仓库名：清空会话 Token、清除已保存 Token，只把新仓库名写入存储。
     同步基线与 conflict 由调用方按 repo 自行忽略/清理（旧版同样保留 baseline，仅在不匹配时不用）。 */
  function changeRepo(repo) {
    const nextRepo = normalizeRepo(repo);
    config.token = '';
    config.legacyTokenLoaded = false;
    config.repo = nextRepo;
    removeStoredTokenBestEffort(nextRepo);
    return snapshot();
  }

  /* 用户编辑 Token 输入框时调用：新值与已保存 Token 不同 → 立即清除存储中的 Token（保留仓库名）；
     旧版迁移到内存的 Token 被改动后，legacyTokenLoaded 复位为 false。 */
  function setToken(token) {
    const nextToken = normalizeToken(token);
    const saved = readStored();
    const repo = normalizeRepo(saved && typeof saved.repo === 'string' ? saved.repo : config.repo);
    if (saved && ((typeof saved.token === 'string' && saved.token !== nextToken)
      || (saved.remember === true && saved.token !== nextToken))) {
      removeStoredTokenBestEffort(repo || (saved.repo || ''));
    }
    if (config.legacyTokenLoaded && nextToken !== config.token) config.legacyTokenLoaded = false;
    config.token = nextToken;
    return snapshot();
  }

  /* 用户切换「记住 Token」复选框：勾选只更新内存（Token 仍要等同步成功后由 commitConfig 持久化）；
     取消勾选立即清除存储中的 Token（保留仓库名），remember=false，当前会话内存中的 Token 仍可
     用于本次同步。 */
  function setRemember(remember) {
    const next = remember === true;
    config.remember = next;
    if (!next) clearStoredToken();
    return snapshot();
  }

  /* 用户取消勾选「记住 Token」（setRemember(false) 的语义化别名）。 */
  function forgetToken() {
    return setRemember(false);
  }

  /* 断开同步：清空内存配置并删除 SYNC_CONFIG_KEY（Token、仓库名）。
     默认 { keepBaseline: true } 保留同步基线（避免下次重连把本机已删记录从远端复活）；
     显式传 { keepBaseline: false } 才连同 SYNC_STATE_KEY 与内存基线一起清除。
     每个 removeItem 独立 try/catch，本机账本记录不受影响。 */
  function disconnect(options = {}) {
    const keepBaseline = !options || options.keepBaseline !== false;
    config.repo = '';
    config.token = '';
    config.remember = false;
    config.legacyTokenLoaded = false;
    const target = getStore();
    if (target) {
      try { target.removeItem(SYNC_CONFIG_KEY); } catch (error) { /* 独立吞错，不阻塞后续清理 */ }
      if (!keepBaseline) {
        try { target.removeItem(SYNC_STATE_KEY); } catch (error) { /* 独立吞错 */ }
      }
    }
    if (!keepBaseline) baseline = null;
    return snapshot();
  }

  /* 读取同步基线（上次同步成功时 GitHub 与本机一致的记录快照）。先读内存缓存，再从
     SYNC_STATE_KEY 读取并用 normalizeSyncRecords 校验；损坏/无效时返回 null（不抛出）。 */
  function getBaseline() {
    if (baseline) return { repo: baseline.repo, records: baseline.records };
    try {
      const target = getStore();
      const saved = target && JSON.parse(target.getItem(SYNC_STATE_KEY));
      if (saved && typeof saved.repo === 'string') {
        baseline = { repo: saved.repo, records: normalizeSyncRecords(saved.records) };
      }
    } catch (error) {
      return null;
    }
    return baseline ? { repo: baseline.repo, records: baseline.records } : null;
  }

  /* 保存基线到内存与 SYNC_STATE_KEY。传 null 或无效结构会清除基线。返回是否成功持久化。 */
  function setBaseline(value) {
    const target = getStore();
    if (!value || typeof value.repo !== 'string' || !value.repo || !Array.isArray(value.records)) {
      baseline = null;
      if (!target) return false;
      try {
        target.removeItem(SYNC_STATE_KEY);
        return true;
      } catch (error) {
        return false;
      }
    }
    baseline = { repo: value.repo, records: value.records };
    if (!target) return false;
    try {
      target.setItem(SYNC_STATE_KEY, JSON.stringify(baseline));
      return true;
    } catch (error) {
      return false;
    }
  }

  /* 清掉内存缓存与 SYNC_STATE_KEY 中的同步基线（本机账本被重置后调用，避免下次同步误用旧基线）。 */
  function clearBaseline() {
    return setBaseline(null);
  }

  /* 执行一次同步（网络请求共 25s 超时，支持调用方 signal 取消；等待用户确认空删除期间暂停计时）：
       options: { repo, token, remember, local, base, normalize, resolution, confirmEmptyDeletion,
                  signal, timeoutMs, fetchImpl, saveLocal }
     - repo/token/remember 省略时取当前内存配置；base 省略时用 getBaseline() 中同仓库的 records；
     - normalize 省略时用 normalizeSyncRecords；
     - 25s 计时只覆盖网络阶段：进入 confirmEmptyDeletion（可能是阻塞的原生 confirm 或用户长时间
       思考）前暂停计时器，确认返回后重新开始完整超时，再执行 PUT；syncRemote 返回后停止计时；
     - 成功后自动 commitConfig；若提供 saveLocal(records) 钩子，先等它把合并结果写进本机账本，
       只有它没有显式失败（返回 false / { saved:false } / { ok:false }，或抛错）时才
        setBaseline({ repo, records })。若本机落盘失败（localSaved=false），除了不写新基线，还必须同时
        clearBaseline() 清除持久化旧基线：否则“远端已写入新值 + 本机旧盘 + 旧基线”会在刷新后的三方合并中
        把远端新增误判为本机删除而抹掉。未提供钩子时直接保存基线；
     - 返回冲突时自动 commitConfig（凭据已验证，与旧版一致），但不改基线；
     - 空删除被护栏取消（cancelled）或抛错时不改配置与基线。
     返回 syncRemote 的结果，并附带 { configCommitted, baselineSaved, localSaved? }。错误原样抛出，由 UI 展示。 */
  async function sync(options = {}) {
    const repo = normalizeRepo(options.repo != null ? options.repo : config.repo);
    const token = normalizeToken(options.token != null ? options.token : config.token);
    const remember = options.remember == null ? config.remember === true : options.remember === true;
    const storedBaseline = getBaseline();
    const base = options.base != null
      ? options.base
      : (storedBaseline && storedBaseline.repo === repo ? storedBaseline.records : []);
    const normalize = typeof options.normalize === 'function' ? options.normalize : normalizeSyncRecords;
    const controller = new AbortController();
    const callerSignal = options.signal || null;
    const timeoutMs = options.timeoutMs == null ? SYNC_TIMEOUT_MS : options.timeoutMs;
    const onCallerAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    /* 网络超时计时器：等待 confirmEmptyDeletion 期间暂停（原生 confirm 阻塞或用户长时间犹豫都不
       应消耗 PUT 的超时预算），确认返回后重新开始完整 timeoutMs；确认后的 PUT 才有超时保护。 */
    let timer = null;
    const armNetworkTimer = () => {
      if (timer !== null) globalThis.clearTimeout(timer);
      timer = globalThis.setTimeout(() => {
        timer = null;
        controller.abort();
      }, Math.max(1, timeoutMs));
    };
    const disarmNetworkTimer = () => {
      if (timer !== null) {
        globalThis.clearTimeout(timer);
        timer = null;
      }
    };
    armNetworkTimer();
    const rawConfirmEmptyDeletion = options.confirmEmptyDeletion;
    const confirmEmptyDeletion = typeof rawConfirmEmptyDeletion === 'function'
      ? async info => {
          disarmNetworkTimer();
          try {
            return await rawConfirmEmptyDeletion(info);
          } finally {
            if (!controller.signal.aborted) armNetworkTimer();
          }
        }
      : rawConfirmEmptyDeletion;
    try {
      const result = await syncRemote({
        repo,
        token,
        base,
        local: options.local,
        normalize,
        resolution: options.resolution,
        signal: controller.signal,
        confirmEmptyDeletion,
        fetchImpl: options.fetchImpl
      });
      disarmNetworkTimer();
      if (result && result.cancelled) {
        return { ...result, configCommitted: false, baselineSaved: false };
      }
      if (result && Array.isArray(result.conflicts) && result.conflicts.length) {
        commitConfig(repo, token, remember);
        return { ...result, configCommitted: true, baselineSaved: false };
      }
      commitConfig(repo, token, remember);
      let localSaved = null;
      if (typeof options.saveLocal === 'function') {
        try {
          localSaved = !localSaveFailed(await options.saveLocal(result.records));
        } catch (error) {
          localSaved = false;
        }
        if (!localSaved) {
          clearBaseline();
          return { ...result, configCommitted: true, baselineSaved: false, localSaved: false };
        }
      }
      const baselineSaved = setBaseline({ repo, records: result.records });
      return { ...result, configCommitted: true, baselineSaved, ...(localSaved === true ? { localSaved: true } : {}) };
    } finally {
      disarmNetworkTimer();
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }

  return Object.freeze({
    initConfig,
    getConfig,
    hasStoredCredentials,
    commitConfig,
    changeRepo,
    setToken,
    setRemember,
    forgetToken,
    disconnect,
    getBaseline,
    setBaseline,
    clearBaseline,
    sync
  });
}
