// L1：规范仓库 —— 本工具审的是一份「受保护分支的保护策略声明」，它在**一份固定的规范仓库**上被求值：
// 仓库 acme/service，受保护分支 main，两名参与者（contributor 写权限 / admin 仓库管理员），
// CODEOWNERS 把 src/auth/session.js 指派给 @acme/security（每次合并尝试的 PR 都改动这个受保护路径）。
// 规范仓库是模型的一部分（不是用户输入）：每条见证都落在同一张图上，才能互相比较、逐格枚举。
import { ManifestError, ScenarioError } from './errors.mjs';

export const REPO = {
  owner: 'acme',
  name: 'service',
  defaultBranch: 'main',
  protectedBranch: 'main',
  codeowners: ['@acme/security'],
  codeownersPath: 'src/auth/session.js',
};

export const PROTECTED_BRANCH = 'main';
export const CODEOWNERS_PATH = 'src/auth/session.js';

const cloneActor = (a) => ({ ...a });

// 规范仓库的深拷贝（调用方改返回值不影响常量，也不影响下一次调用）。
export function repoFor() {
  return {
    owner: REPO.owner,
    name: REPO.name,
    defaultBranch: REPO.defaultBranch,
    protectedBranch: REPO.protectedBranch,
    codeowners: [...REPO.codeowners],
    codeownersPath: REPO.codeownersPath,
    actors: [
      { ref: 'contributor', kind: 'user', role: 'write', admin: false },
      { ref: 'admin', kind: 'user', role: 'admin', admin: true },
    ].map(cloneActor),
  };
}

export function validateRepo(repo) {
  if (repo === null || typeof repo !== 'object' || Array.isArray(repo)) {
    throw new ManifestError('repo 必须是 { owner, name, protectedBranch, actors } 对象');
  }
  if (typeof repo.owner !== 'string' || repo.owner.length === 0 || typeof repo.name !== 'string' || repo.name.length === 0) {
    throw new ManifestError('repo 必须带非空 owner / name');
  }
  if (typeof repo.protectedBranch !== 'string' || repo.protectedBranch.length === 0) {
    throw new ManifestError('repo.protectedBranch 必须是非空字符串');
  }
  if (!Array.isArray(repo.actors) || repo.actors.length === 0) {
    throw new ManifestError('repo.actors 必须是非空数组');
  }
  const seen = new Set();
  for (const a of repo.actors) {
    if (a === null || typeof a !== 'object' || typeof a.ref !== 'string' || a.ref.length === 0 || typeof a.admin !== 'boolean') {
      throw new ManifestError('repo.actors 的元素必须带非空 ref 与布尔 admin');
    }
    if (seen.has(a.ref)) throw new ManifestError(`repo.actors 里 ${a.ref} 出现了两次`);
    seen.add(a.ref);
  }
  return repo;
}

// 按引用解析参与者；找不到一律 ScenarioError（绝不静默当成「不存在所以无权」）。
export function resolveActor(repo, ref) {
  validateRepo(repo);
  const actor = repo.actors.find((a) => a.ref === ref);
  if (actor) return { ...actor };
  const known = repo.actors.map((a) => a.ref);
  throw new ScenarioError(`仓库里没有参与者 ${JSON.stringify(ref)}（可用：${known.join(', ')}）`);
}
