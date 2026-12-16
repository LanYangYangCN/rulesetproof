import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA, REPO, PROTECTED_BRANCH, CODEOWNERS_PATH, repoFor, validateRepo, resolveActor, ManifestError, ScenarioError,
  TOP_RULES, renderProtection, enabledRuleCount, validatePolicy,
} from '../src/index.mjs';

const pol = (extra = {}) => validatePolicy({ schema: SCHEMA, name: 't', ...extra });

test('repo：常量（owner / name / protectedBranch / codeowners / codeownersPath）固定', () => {
  assert.deepEqual(REPO, {
    owner: 'acme',
    name: 'service',
    defaultBranch: 'main',
    protectedBranch: 'main',
    codeowners: ['@acme/security'],
    codeownersPath: 'src/auth/session.js',
  });
  assert.equal(PROTECTED_BRANCH, 'main');
  assert.equal(CODEOWNERS_PATH, 'src/auth/session.js');
  assert.equal(PROTECTED_BRANCH, REPO.protectedBranch);
  assert.equal(CODEOWNERS_PATH, REPO.codeownersPath);
});

test('repo：repoFor 返回深拷贝（改结果不影响常量与下一次调用）', () => {
  const a = repoFor();
  assert.equal(a.owner, 'acme');
  assert.equal(a.name, 'service');
  assert.equal(a.defaultBranch, 'main');
  assert.equal(a.protectedBranch, 'main');
  assert.deepEqual(a.codeowners, ['@acme/security']);
  assert.equal(a.codeownersPath, 'src/auth/session.js');
  assert.deepEqual(a.actors, [
    { ref: 'contributor', kind: 'user', role: 'write', admin: false },
    { ref: 'admin', kind: 'user', role: 'admin', admin: true },
  ]);
  a.codeowners.push('@evil/all');
  a.actors[0].ref = 'hacker';
  a.actors.push({ ref: 'x', admin: true });
  a.owner = 'evil';
  const b = repoFor();
  assert.deepEqual(b.codeowners, ['@acme/security']);
  assert.equal(b.actors.length, 2);
  assert.equal(b.actors[0].ref, 'contributor');
  assert.equal(b.owner, 'acme');
  assert.notEqual(a, b);
  assert.notEqual(a.actors, b.actors);
  assert.notEqual(a.codeowners, b.codeowners);
});

test('repo：validateRepo 拒绝缺字段 / 重复参与者 / 非对象', () => {
  const first = repoFor();
  assert.equal(validateRepo(first), first);
  assert.throws(() => validateRepo(null), (e) => e instanceof ManifestError && e.message === 'repo 必须是 { owner, name, protectedBranch, actors } 对象');
  assert.throws(() => validateRepo([]), /repo 必须是 \{ owner, name, protectedBranch, actors \} 对象/);
  assert.throws(() => validateRepo('x'), /repo 必须是/);
  assert.throws(() => validateRepo({ ...repoFor(), owner: '' }), /repo 必须带非空 owner \/ name/);
  assert.throws(() => validateRepo({ ...repoFor(), name: '' }), /repo 必须带非空 owner \/ name/);
  assert.throws(() => validateRepo({ ...repoFor(), owner: 1 }), /repo 必须带非空 owner \/ name/);
  assert.throws(() => validateRepo({ ...repoFor(), protectedBranch: '' }), /repo\.protectedBranch 必须是非空字符串/);
  assert.throws(() => validateRepo({ ...repoFor(), protectedBranch: 1 }), /repo\.protectedBranch 必须是非空字符串/);
  assert.throws(() => validateRepo({ ...repoFor(), actors: [] }), /repo\.actors 必须是非空数组/);
  assert.throws(() => validateRepo({ ...repoFor(), actors: 'x' }), /repo\.actors 必须是非空数组/);
  assert.throws(() => validateRepo({ ...repoFor(), actors: [{ ref: '', admin: false }] }), /repo\.actors 的元素必须带非空 ref 与布尔 admin/);
  assert.throws(() => validateRepo({ ...repoFor(), actors: [{ ref: 'a', admin: 'yes' }] }), /repo\.actors 的元素必须带非空 ref 与布尔 admin/);
  assert.throws(() => validateRepo({ ...repoFor(), actors: [{ ref: 'a', admin: false }, { ref: 'a', admin: true }] }), (e) => e instanceof ManifestError && e.message === 'repo.actors 里 a 出现了两次');
  const ok = repoFor();
  assert.equal(validateRepo(ok), ok);
});

test('repo：resolveActor 解析参与者，未知引用抛 ScenarioError', () => {
  const repo = repoFor();
  assert.deepEqual(resolveActor(repo, 'contributor'), { ref: 'contributor', kind: 'user', role: 'write', admin: false });
  assert.deepEqual(resolveActor(repo, 'admin'), { ref: 'admin', kind: 'user', role: 'admin', admin: true });
  const got = resolveActor(repo, 'admin');
  got.admin = false;
  assert.equal(resolveActor(repo, 'admin').admin, true);
  assert.throws(() => resolveActor(repo, 'owner'), (e) => e instanceof ScenarioError && e.message === '仓库里没有参与者 "owner"（可用：contributor, admin）');
  assert.throws(() => resolveActor(repo, ''), /仓库里没有参与者 ""/);
  assert.throws(() => resolveActor(repo, 'admin2'), /可用：contributor, admin/);
});

test('render：TOP_RULES 5 条顶层规则固定', () => {
  assert.deepEqual(TOP_RULES, ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks', 'required_conversation_resolution']);
  assert.equal(new Set(TOP_RULES).size, 5);
});

test('render：默认严格策略渲染 —— 5 条顶层规则全开、审批数 1、过期失效、CODEOWNERS、管理员受约束', () => {
  const p = renderProtection(pol());
  assert.deepEqual(p, {
    branch: 'main',
    enforcement: 'active',
    rules: {
      deletion: { enabled: true },
      non_fast_forward: { enabled: true },
      pull_request: { enabled: true, requiredApprovingReviewCount: 1, dismissStaleReviewsOnPush: true, requireCodeOwnerReview: true },
      required_status_checks: { enabled: true, strictRequiredStatusChecksPolicy: true },
      required_conversation_resolution: { enabled: true },
    },
    enforce_admins: true,
    bypass_actors: [],
  });
  assert.deepEqual(Object.keys(p), ['branch', 'enforcement', 'rules', 'enforce_admins', 'bypass_actors']);
  assert.deepEqual(Object.keys(p.rules), TOP_RULES);
  assert.equal(enabledRuleCount(p), 5);
});

test('render：各 dial 偏离映射到对应规则开关', () => {
  const r = (extra) => renderProtection(pol(extra)).rules;
  assert.equal(r({ forcePush: { mode: 'allowed' } }).non_fast_forward.enabled, false);
  assert.equal(r({ deletion: { mode: 'allowed' } }).deletion.enabled, false);
  assert.equal(r({ directPush: { mode: 'allowed' } }).pull_request.enabled, false);
  assert.equal(r({ reviews: { required: 'disabled' } }).pull_request.requiredApprovingReviewCount, 0);
  assert.equal(r({ reviews: { staleDismissal: 'keep' } }).pull_request.dismissStaleReviewsOnPush, false);
  assert.equal(r({ reviews: { codeowners: false } }).pull_request.requireCodeOwnerReview, false);
  assert.equal(r({ statusChecks: { required: false } }).required_status_checks.enabled, false);
  assert.equal(r({ statusChecks: { strict: false } }).required_status_checks.strictRequiredStatusChecksPolicy, false);
  assert.equal(r({ conversation: { resolution: false } }).required_conversation_resolution.enabled, false);
  const admin = renderProtection(pol({ admins: { enforced: false } }));
  assert.equal(admin.enforce_admins, false);
  assert.deepEqual(admin.bypass_actors, ['admin']);
  assert.equal(admin.rules.non_fast_forward.enabled, true);
  // 子开关只影响各自字段，不互相牵连
  const onlyStrict = r({ statusChecks: { strict: false } });
  assert.equal(onlyStrict.required_status_checks.enabled, true);
  assert.equal(onlyStrict.pull_request.requiredApprovingReviewCount, 1);
});

test('render：opaque 按默认值渲染，不修改策略', () => {
  const p = pol({ forcePush: { mode: 'opaque' }, admins: { enforced: 'opaque' }, reviews: { staleDismissal: 'opaque' } });
  const before = JSON.stringify(p);
  const prot = renderProtection(p);
  assert.equal(JSON.stringify(p), before);
  assert.equal(prot.rules.non_fast_forward.enabled, true);
  assert.equal(prot.enforce_admins, true);
  assert.deepEqual(prot.bypass_actors, []);
  assert.equal(prot.rules.pull_request.dismissStaleReviewsOnPush, true);
  assert.equal(enabledRuleCount(prot), 5);
});

test('render：enabledRuleCount 数 enabled===true 的顶层规则', () => {
  const prot = renderProtection(pol());
  assert.equal(enabledRuleCount(prot), 5);
  assert.equal(enabledRuleCount(renderProtection(pol({ forcePush: { mode: 'allowed' } }))), 4);
  assert.equal(enabledRuleCount(renderProtection(pol({ deletion: { mode: 'allowed' }, directPush: { mode: 'allowed' } }))), 3);
  assert.equal(enabledRuleCount(renderProtection(pol({ conversation: { resolution: false } }))), 4);
  assert.equal(enabledRuleCount(renderProtection(pol({ reviews: { required: 'disabled' } }))), 5);
  assert.equal(enabledRuleCount({ rules: { deletion: { enabled: true } } }), 1);
  assert.equal(enabledRuleCount({ rules: {} }), 0);
  assert.equal(enabledRuleCount({}), 0);
});
