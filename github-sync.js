(() => {
  'use strict';

  const FILE = 'ledger.json';
  const API = 'https://api.github.com';
  const LIMIT = 900 * 1024;

  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const byId = (left, right) => left.id < right.id ? -1 : Number(left.id > right.id);

  function mergeRecords(base, local, remote, choice) {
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

  async function sync({ repo, token, base, local, normalize, resolution, signal, confirmEmptyDeletion }) {
    if (!/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo) || repo.endsWith('/.') || repo.endsWith('/..')) {
      throw new Error('请用 owner/repo 格式填写私有仓库。');
    }
    if (!token.startsWith('github_pat_')) throw new Error('请填写仅授权给这个私有仓库的细粒度 GitHub Token。');
    const request = async (path, options) => {
      try {
        return await fetch(API + path, {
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
        if (signal.aborted) throw new Error('连接 GitHub 超时，请重试。');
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

  window.CoffeeDiaryGitHub = Object.freeze({ sync, byId });
})();
