import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA, validatePolicy, repoFor, renderProtection, normalizeAttempt, validateProtection, evaluateAttempt,
  ScenarioError, ManifestError,
} from '../src/index.mjs';

const OK_PR = { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 };
const pol = (extra = {}) => validatePolicy({ schema: SCHEMA, name: 't', ...extra });
const strictProt = () => renderProtection(pol());

test('engine：normalizeAttempt 校验字段并拒绝不合法尝试', () => {
  assert.deepEqual(normalizeAttempt({ actor: 'contributor', action: 'push' }), { actor: 'contributor', action: 'push' });
  assert.deepEqual(normalizeAttempt({ actor: 'admin', action: 'delete' }), { actor: 'admin', action: 'delete' });
  assert.deepEqual(normalizeAttempt({ actor: 'contributor', action: 'force-push' }), { actor: 'contributor', action: 'force-push' });
  assert.throws(() => normalizeAttempt(null), (e) => e instanceof ScenarioError && e.message === '尝试必须是 { actor, action } 或 { actor, action, pr } 对象');
  assert.throws(() => normalizeAttempt([]), /尝试必须是 \{ actor, action \} 或 \{ actor, action, pr \} 对象/);
  assert.throws(() => normalizeAttempt('push'), /尝试必须是/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'push', extra: 1 }), (e) => e instanceof ScenarioError && e.message === '尝试里不认识的字段：extra');
  assert.throws(() => normalizeAttempt({ actor: '', action: 'push' }), (e) => e instanceof ScenarioError && e.message === 'attempt.actor 必须是非空字符串（参与者引用，如 contributor）');
  assert.throws(() => normalizeAttempt({ actor: 1, action: 'push' }), /attempt\.actor 必须是非空字符串/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor' }), (e) => e instanceof ScenarioError && e.message === 'attempt.action 必须是 push / force-push / delete / merge（收到 undefined）');
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'bogus' }), /attempt\.action 必须是 push \/ force-push \/ delete \/ merge（收到 "bogus"）/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'push', pr: OK_PR }), (e) => e instanceof ScenarioError && e.message === 'action=push 的尝试不应带 pr 字段');
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'force-push', pr: OK_PR }), /action=force-push 的尝试不应带 pr 字段/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge' }), (e) => e instanceof ScenarioError && e.message === 'action=merge 的尝试必须带 pr 对象');
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: [] }), /action=merge 的尝试必须带 pr 对象/);
});

test('engine：normalizeAttempt 对 merge 的 PR 字段逐项校验', () => {
  const ok = normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR } });
  assert.deepEqual(ok, { actor: 'contributor', action: 'merge', pr: { ...OK_PR } });
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, extra: 1 } }), (e) => e instanceof ScenarioError && e.message === 'pr 里不认识的字段：extra');
  const missing = { ...OK_PR };
  delete missing.upToDate;
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: missing }), (e) => e instanceof ScenarioError && e.message === 'pr 缺少字段 upToDate');
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: -1 } }), (e) => e instanceof ScenarioError && e.message === 'pr.approvals 必须是非负整数（收到 -1）');
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: 1.5 } }), /pr\.approvals 必须是非负整数（收到 1\.5）/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: '1' } }), /pr\.approvals 必须是非负整数（收到 "1"）/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, staleApprovals: 2 } }), (e) => e instanceof ScenarioError && e.message === 'pr.staleApprovals 必须是 0–approvals 的整数（收到 2）');
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: 0, staleApprovals: 1 } }), /pr\.staleApprovals 必须是 0–approvals 的整数（收到 1）/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, staleApprovals: -1 } }), /pr\.staleApprovals 必须是 0–approvals 的整数（收到 -1）/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, checksPassing: 'yes' } }), (e) => e instanceof ScenarioError && e.message === 'pr.checksPassing 必须是 true / false（收到 "yes"）');
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, codeownerApproved: 1 } }), /pr\.codeownerApproved 必须是 true \/ false（收到 1）/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, upToDate: 'true' } }), /pr\.upToDate 必须是 true \/ false（收到 "true"）/);
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, unresolvedConversations: -1 } }), (e) => e instanceof ScenarioError && e.message === 'pr.unresolvedConversations 必须是非负整数（收到 -1）');
  assert.throws(() => normalizeAttempt({ actor: 'contributor', action: 'merge', pr: { ...OK_PR, unresolvedConversations: 0.5 } }), /pr\.unresolvedConversations 必须是非负整数（收到 0\.5）/);
  // 归一结果是新对象，不与输入共享引用
  const input = { actor: 'contributor', action: 'merge', pr: { ...OK_PR } };
  const out = normalizeAttempt(input);
  assert.notEqual(out, input);
  assert.notEqual(out.pr, input.pr);
});

test('engine：validateProtection 拒绝非法保护声明（ManifestError）', () => {
  const base = strictProt();
  assert.throws(() => validateProtection(null), (e) => e instanceof ManifestError && e.message === 'protection 必须是保护声明对象');
  assert.throws(() => validateProtection([]), (e) => e instanceof ManifestError && e.message === 'protection 必须是保护声明对象');
  assert.throws(() => validateProtection('x'), /protection 必须是保护声明对象/);
  assert.throws(() => validateProtection({ ...base, extra: 1 }), (e) => e instanceof ManifestError && e.message === 'protection 里不认识的字段：extra');
  assert.throws(() => validateProtection({ ...base, branch: '' }), (e) => e instanceof ManifestError && e.message === 'protection.branch 必须是非空字符串');
  assert.throws(() => validateProtection({ ...base, branch: 1 }), /protection\.branch 必须是非空字符串/);
  assert.throws(() => validateProtection({ ...base, enforcement: 'disabled' }), (e) => e instanceof ManifestError && e.message === 'protection.enforcement 必须是 "active"（收到 "disabled"）');
  assert.throws(() => validateProtection({ ...base, enforcement: undefined }), /protection\.enforcement 必须是 "active"（收到 undefined）/);
  assert.throws(() => validateProtection({ ...base, rules: null }), (e) => e instanceof ManifestError && e.message === 'protection.rules 必须是对象');
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, extra: { enabled: true } } }), (e) => e instanceof ManifestError && e.message === 'protection.rules 里不认识的规则：extra');
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, deletion: { enabled: 'yes' } } }), (e) => e instanceof ManifestError && e.message === 'protection.rules.deletion.enabled 必须是布尔');
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, non_fast_forward: {} } }), /protection\.rules\.non_fast_forward\.enabled 必须是布尔/);
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, required_conversation_resolution: null } }), /protection\.rules\.required_conversation_resolution\.enabled 必须是布尔/);
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, pull_request: null } }), (e) => e instanceof ManifestError && e.message === 'protection.rules.pull_request 必须是对象');
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, pull_request: { ...base.rules.pull_request, enabled: 'yes' } } }), (e) => e instanceof ManifestError && e.message === 'protection.rules.pull_request 的 enabled / dismissStaleReviewsOnPush / requireCodeOwnerReview 必须是布尔');
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, pull_request: { ...base.rules.pull_request, dismissStaleReviewsOnPush: 1 } } }), /protection\.rules\.pull_request 的 enabled \/ dismissStaleReviewsOnPush \/ requireCodeOwnerReview 必须是布尔/);
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, pull_request: { ...base.rules.pull_request, requireCodeOwnerReview: 'yes' } } }), (e) => e instanceof ManifestError && e.message === 'protection.rules.pull_request 的 enabled / dismissStaleReviewsOnPush / requireCodeOwnerReview 必须是布尔');
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, pull_request: { ...base.rules.pull_request, requiredApprovingReviewCount: 7 } } }), (e) => e instanceof ManifestError && e.message === 'protection.rules.pull_request.requiredApprovingReviewCount 必须是 0–6 的整数');
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, pull_request: { ...base.rules.pull_request, requiredApprovingReviewCount: -1 } } }), /requiredApprovingReviewCount 必须是 0–6 的整数/);
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, pull_request: { ...base.rules.pull_request, requiredApprovingReviewCount: 1.5 } } }), /requiredApprovingReviewCount 必须是 0–6 的整数/);
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, required_status_checks: null } }), (e) => e instanceof ManifestError && e.message === 'protection.rules.required_status_checks 的 enabled / strictRequiredStatusChecksPolicy 必须是布尔');
  assert.throws(() => validateProtection({ ...base, rules: { ...base.rules, required_status_checks: { enabled: true, strictRequiredStatusChecksPolicy: 'yes' } } }), /protection\.rules\.required_status_checks 的 enabled \/ strictRequiredStatusChecksPolicy 必须是布尔/);
  assert.throws(() => validateProtection({ ...base, enforce_admins: 'yes' }), (e) => e instanceof ManifestError && e.message === 'protection.enforce_admins 必须是布尔');
  assert.throws(() => validateProtection({ ...base, bypass_actors: 'admin' }), (e) => e instanceof ManifestError && e.message === 'protection.bypass_actors 必须是字符串数组');
  assert.throws(() => validateProtection({ ...base, bypass_actors: [1] }), /protection\.bypass_actors 必须是字符串数组/);
});

test('engine：validateProtection 接受合法保护声明', () => {
  const base = strictProt();
  assert.equal(validateProtection(base), base);
  const minimal = {
    branch: 'main', enforcement: 'active',
    rules: {
      deletion: { enabled: false }, non_fast_forward: { enabled: false },
      pull_request: { enabled: false, requiredApprovingReviewCount: 0, dismissStaleReviewsOnPush: false, requireCodeOwnerReview: false },
      required_status_checks: { enabled: false, strictRequiredStatusChecksPolicy: false },
      required_conversation_resolution: { enabled: false },
    },
    enforce_admins: false, bypass_actors: ['admin'],
  };
  assert.equal(validateProtection(minimal), minimal);
  assert.equal(validateProtection({ ...base, rules: { ...base.rules, pull_request: { ...base.rules.pull_request, requiredApprovingReviewCount: 6 } } }).rules.pull_request.requiredApprovingReviewCount, 6);
});

test('engine：默认严格策略下四类动作对 contributor 全部拦截', () => {
  const repo = repoFor();
  const prot = strictProt();
  const push = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'push' });
  assert.deepEqual(push, {
    attempt: { actor: 'contributor', action: 'push' },
    allowed: false, bypassedBy: null,
    gates: [{ id: 'pull_request', required: true, passed: false }],
    blocking: ['pull_request'],
  });
  const fp = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'force-push' });
  assert.equal(fp.allowed, false);
  assert.deepEqual(fp.blocking, ['non_fast_forward']);
  assert.deepEqual(fp.gates, [{ id: 'non_fast_forward', required: true, passed: false }]);
  const del = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'delete' });
  assert.equal(del.allowed, false);
  assert.deepEqual(del.blocking, ['deletion']);
  assert.deepEqual(del.gates, [{ id: 'deletion', required: true, passed: false }]);
  const merge0 = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: 0 } });
  assert.equal(merge0.allowed, false);
  assert.deepEqual(merge0.blocking, ['approving_review']);
  assert.equal(merge0.gates.length, 5);
  assert.deepEqual(merge0.gates.map((g) => g.id), ['approving_review', 'code_owner_review', 'required_status_checks', 'strict_up_to_date', 'conversation_resolution']);
});

test('engine：管理员在 enforce_admins=true 时与 contributor 一样逐闸求值', () => {
  const repo = repoFor();
  const prot = strictProt();
  const fp = evaluateAttempt(repo, prot, { actor: 'admin', action: 'force-push' });
  assert.equal(fp.allowed, false);
  assert.equal(fp.bypassedBy, null);
  assert.deepEqual(fp.blocking, ['non_fast_forward']);
  const push = evaluateAttempt(repo, prot, { actor: 'admin', action: 'push' });
  assert.equal(push.allowed, false);
  assert.deepEqual(push.blocking, ['pull_request']);
  const merge = evaluateAttempt(repo, prot, { actor: 'admin', action: 'merge', pr: { ...OK_PR, checksPassing: false } });
  assert.equal(merge.allowed, false);
  assert.deepEqual(merge.blocking, ['required_status_checks']);
  const ok = evaluateAttempt(repo, prot, { actor: 'admin', action: 'merge', pr: { ...OK_PR } });
  assert.equal(ok.allowed, true);
  assert.equal(ok.bypassedBy, null);
});

test('engine：管理员豁免 —— enforce_admins=false 时 admin 直接放行 bypassedBy=admin，不逐闸求值', () => {
  const repo = repoFor();
  const prot = renderProtection(pol({ admins: { enforced: false } }));
  for (const attempt of [
    { actor: 'admin', action: 'force-push' },
    { actor: 'admin', action: 'push' },
    { actor: 'admin', action: 'delete' },
    { actor: 'admin', action: 'merge', pr: { ...OK_PR, approvals: 0, checksPassing: false } },
  ]) {
    const r = evaluateAttempt(repo, prot, attempt);
    assert.equal(r.allowed, true, attempt.action);
    assert.equal(r.bypassedBy, 'admin', attempt.action);
    assert.deepEqual(r.gates, [], attempt.action);
    assert.deepEqual(r.blocking, [], attempt.action);
  }
  const c = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'force-push' });
  assert.equal(c.allowed, false);
  assert.equal(c.bypassedBy, null);
  assert.deepEqual(c.blocking, ['non_fast_forward']);
  const cm = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: 0 } });
  assert.equal(cm.allowed, false);
  assert.deepEqual(cm.blocking, ['approving_review']);
});

test('engine：merge 五道闸逐闸求值（approving_review 有效审批数 / staleCounted）', () => {
  const repo = repoFor();
  const prot = strictProt();
  const ok = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR } });
  assert.equal(ok.allowed, true);
  assert.equal(ok.bypassedBy, null);
  assert.deepEqual(ok.blocking, []);
  assert.deepEqual(ok.gates, [
    { id: 'approving_review', required: true, passed: true, validApprovals: 1, staleCounted: 0 },
    { id: 'code_owner_review', required: true, passed: true, codeownerApproved: true },
    { id: 'required_status_checks', required: true, passed: true, checksPassing: true },
    { id: 'strict_up_to_date', required: true, passed: true, upToDate: true },
    { id: 'conversation_resolution', required: true, passed: true, unresolvedConversations: 0 },
  ]);
  const two = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: 2, staleApprovals: 1 } });
  assert.equal(two.allowed, true);
  assert.equal(two.gates[0].validApprovals, 1);
  assert.equal(two.gates[0].staleCounted, 0);
  const staleOnly = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, staleApprovals: 1 } });
  assert.equal(staleOnly.allowed, false);
  assert.deepEqual(staleOnly.blocking, ['approving_review']);
  assert.deepEqual(staleOnly.gates[0], { id: 'approving_review', required: true, passed: false, validApprovals: 0, staleCounted: 0 });
  const keep = renderProtection(pol({ reviews: { staleDismissal: 'keep' } }));
  const kept = evaluateAttempt(repo, keep, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, staleApprovals: 1 } });
  assert.equal(kept.allowed, true);
  assert.deepEqual(kept.gates[0], { id: 'approving_review', required: true, passed: true, validApprovals: 1, staleCounted: 1 });
  const zeroKeep = evaluateAttempt(repo, keep, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: 0 } });
  assert.equal(zeroKeep.allowed, false);
  assert.deepEqual(zeroKeep.blocking, ['approving_review']);
  assert.deepEqual(zeroKeep.gates[0], { id: 'approving_review', required: true, passed: false, validApprovals: 0, staleCounted: 0 });
});

test('engine：merge 的 code_owner_review 只在要求审批且 requireCodeOwnerReview 时生效', () => {
  const repo = repoFor();
  const prot = strictProt();
  const noOwner = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, codeownerApproved: false } });
  assert.equal(noOwner.allowed, false);
  assert.deepEqual(noOwner.blocking, ['code_owner_review']);
  assert.deepEqual(noOwner.gates[1], { id: 'code_owner_review', required: true, passed: false, codeownerApproved: false });
  const off = renderProtection(pol({ reviews: { codeowners: false } }));
  const offRes = evaluateAttempt(repo, off, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, codeownerApproved: false } });
  assert.equal(offRes.allowed, true);
  assert.deepEqual(offRes.gates[1], { id: 'code_owner_review', required: false, passed: true, codeownerApproved: false });
  const noReview = renderProtection(pol({ reviews: { required: 'disabled' } }));
  const nrRes = evaluateAttempt(repo, noReview, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: 0, codeownerApproved: false } });
  assert.equal(nrRes.allowed, true);
  assert.deepEqual(nrRes.gates[0], { id: 'approving_review', required: false, passed: true, validApprovals: 0, staleCounted: 0 });
  assert.deepEqual(nrRes.gates[1], { id: 'code_owner_review', required: false, passed: true, codeownerApproved: false });
});

test('engine：merge 的 strict_up_to_date 只在必需检查开启且严格模式时生效', () => {
  const repo = repoFor();
  const prot = strictProt();
  const badChecks = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, checksPassing: false } });
  assert.equal(badChecks.allowed, false);
  assert.deepEqual(badChecks.blocking, ['required_status_checks']);
  assert.deepEqual(badChecks.gates[2], { id: 'required_status_checks', required: true, passed: false, checksPassing: false });
  assert.deepEqual(badChecks.gates[3], { id: 'strict_up_to_date', required: true, passed: true, upToDate: true });
  const behind = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, upToDate: false } });
  assert.equal(behind.allowed, false);
  assert.deepEqual(behind.blocking, ['strict_up_to_date']);
  assert.deepEqual(behind.gates[3], { id: 'strict_up_to_date', required: true, passed: false, upToDate: false });
  const noChecks = renderProtection(pol({ statusChecks: { required: false } }));
  const nc = evaluateAttempt(repo, noChecks, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, checksPassing: false, upToDate: false } });
  assert.equal(nc.allowed, true);
  assert.deepEqual(nc.gates[2], { id: 'required_status_checks', required: false, passed: true, checksPassing: false });
  assert.deepEqual(nc.gates[3], { id: 'strict_up_to_date', required: false, passed: true, upToDate: false });
  const noStrict = renderProtection(pol({ statusChecks: { strict: false } }));
  const ns = evaluateAttempt(repo, noStrict, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, upToDate: false } });
  assert.equal(ns.allowed, true);
  assert.deepEqual(ns.gates[2], { id: 'required_status_checks', required: true, passed: true, checksPassing: true });
  assert.deepEqual(ns.gates[3], { id: 'strict_up_to_date', required: false, passed: true, upToDate: false });
  const noConv = renderProtection(pol({ conversation: { resolution: false } }));
  const conv = evaluateAttempt(repo, noConv, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, unresolvedConversations: 1 } });
  assert.equal(conv.allowed, true);
  assert.deepEqual(conv.gates[4], { id: 'conversation_resolution', required: false, passed: true, unresolvedConversations: 1 });
  const strictConv = evaluateAttempt(repo, prot, { actor: 'contributor', action: 'merge', pr: { ...OK_PR, unresolvedConversations: 1 } });
  assert.equal(strictConv.allowed, false);
  assert.deepEqual(strictConv.blocking, ['conversation_resolution']);
});

test('engine：未知参与者抛 ScenarioError', () => {
  const repo = repoFor();
  const prot = strictProt();
  assert.throws(() => evaluateAttempt(repo, prot, { actor: 'owner', action: 'push' }), (e) => e instanceof ScenarioError && e.message === '仓库里没有参与者 "owner"（可用：contributor, admin）');
  assert.throws(() => evaluateAttempt(repo, prot, { actor: 'owner', action: 'merge', pr: { ...OK_PR } }), /仓库里没有参与者 "owner"/);
  assert.throws(() => evaluateAttempt(repo, prot, { actor: '', action: 'push' }), /attempt\.actor 必须是非空字符串/);
  assert.throws(() => evaluateAttempt(repo, { ...prot, enforcement: 'disabled' }, { actor: 'owner', action: 'push' }), (e) => e instanceof ManifestError);
  assert.throws(() => evaluateAttempt(repo, null, { actor: 'contributor', action: 'bogus' }), (e) => e instanceof ScenarioError && /attempt\.action 必须是/.test(e.message));
});

test('engine：evaluateAttempt 不修改输入且确定性', () => {
  const repo = repoFor();
  const prot = strictProt();
  const attempt = { actor: 'contributor', action: 'merge', pr: { ...OK_PR, approvals: 2, staleApprovals: 1 } };
  const snap = JSON.stringify({ repo, prot, attempt });
  const a = evaluateAttempt(repo, prot, attempt);
  const b = evaluateAttempt(repo, prot, attempt);
  assert.equal(JSON.stringify({ repo, prot, attempt }), snap);
  assert.deepEqual(a, b);
  assert.notEqual(a.attempt, attempt);
  assert.notEqual(a.attempt.pr, attempt.pr);
});
