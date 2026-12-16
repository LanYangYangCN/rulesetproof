// L1：确定性求值器 —— 给定「规范仓库 + 一份保护声明 + 一次尝试」，按 GitHub 分支保护语义判断这次尝试是否被放行：
//
//   动作 push（普通直接推送） ：只受 pull_request 闸约束 —— pull_request.enabled=true 时直接推送被拒；
//   动作 force-push（强推）   ：只受 non_fast_forward 闸约束 —— enabled=true 时强推被拒；
//   动作 delete（删除分支）   ：只受 deletion 闸约束 —— enabled=true 时删除被拒；
//   动作 merge（合并 PR）     ：受五道闸约束（逐闸求值，缺一不可）：
//     · approving_review       要求审查（requiredApprovingReviewCount > 0）时：有效审批数 ≥ 要求数；
//     · code_owner_review      要求审查且 requireCodeOwnerReview=true 时：必须有 CODEOWNERS 审批；
//     · required_status_checks required_status_checks.enabled=true 时：必需检查必须通过；
//     · strict_up_to_date      必需检查开启且严格模式时：PR 分支必须已同步基线；
//     · conversation_resolution required_conversation_resolution.enabled=true 时：未解决会话数必须为 0。
//   有效审批数：dismissStaleReviewsOnPush=true 时 = approvals - staleApprovals；false 时 = approvals（过期审批仍计入，
//   staleCounted 记录被计入的过期审批数）。
//   管理员豁免：actor 是管理员且 enforce_admins=false → 直接放行，bypassedBy='admin'，不逐闸求值。
//   不读文件、不看时钟、不访问网络。保护声明不合法一律 ManifestError；尝试不合法一律 ScenarioError（绝不静默判放行）。
import { ManifestError, ScenarioError } from './errors.mjs';
import { ACTIONS, PR_FIELDS, isPlainObject, staleCountOf, validApprovalCount } from './github.mjs';
import { resolveActor, validateRepo } from './repo.mjs';

const TOP_RULES = ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks', 'required_conversation_resolution'];
const PROTECTION_KEYS = ['branch', 'enforcement', 'rules', 'enforce_admins', 'bypass_actors'];

export function normalizeAttempt(attempt) {
  if (!isPlainObject(attempt)) throw new ScenarioError('尝试必须是 { actor, action } 或 { actor, action, pr } 对象');
  for (const k of Object.keys(attempt)) {
    if (!['actor', 'action', 'pr'].includes(k)) throw new ScenarioError(`尝试里不认识的字段：${k}`);
  }
  const { actor, action } = attempt;
  if (typeof actor !== 'string' || actor.length === 0) {
    throw new ScenarioError('attempt.actor 必须是非空字符串（参与者引用，如 contributor）');
  }
  if (!ACTIONS.includes(action)) {
    throw new ScenarioError(`attempt.action 必须是 ${ACTIONS.join(' / ')}（收到 ${JSON.stringify(action)}）`);
  }
  if (action !== 'merge') {
    if (attempt.pr !== undefined) throw new ScenarioError(`action=${action} 的尝试不应带 pr 字段`);
    return { actor, action };
  }
  if (!isPlainObject(attempt.pr)) throw new ScenarioError('action=merge 的尝试必须带 pr 对象');
  const pr = attempt.pr;
  for (const k of Object.keys(pr)) {
    if (!PR_FIELDS.includes(k)) throw new ScenarioError(`pr 里不认识的字段：${k}`);
  }
  for (const k of PR_FIELDS) {
    if (pr[k] === undefined) throw new ScenarioError(`pr 缺少字段 ${k}`);
  }
  if (!Number.isInteger(pr.approvals) || pr.approvals < 0) {
    throw new ScenarioError(`pr.approvals 必须是非负整数（收到 ${JSON.stringify(pr.approvals)}）`);
  }
  if (!Number.isInteger(pr.staleApprovals) || pr.staleApprovals < 0 || pr.staleApprovals > pr.approvals) {
    throw new ScenarioError(`pr.staleApprovals 必须是 0–approvals 的整数（收到 ${JSON.stringify(pr.staleApprovals)}）`);
  }
  for (const k of ['codeownerApproved', 'checksPassing', 'upToDate']) {
    if (typeof pr[k] !== 'boolean') throw new ScenarioError(`pr.${k} 必须是 true / false（收到 ${JSON.stringify(pr[k])}）`);
  }
  if (!Number.isInteger(pr.unresolvedConversations) || pr.unresolvedConversations < 0) {
    throw new ScenarioError(`pr.unresolvedConversations 必须是非负整数（收到 ${JSON.stringify(pr.unresolvedConversations)}）`);
  }
  return {
    actor,
    action,
    pr: {
      approvals: pr.approvals,
      staleApprovals: pr.staleApprovals,
      codeownerApproved: pr.codeownerApproved,
      checksPassing: pr.checksPassing,
      upToDate: pr.upToDate,
      unresolvedConversations: pr.unresolvedConversations,
    },
  };
}

export function validateProtection(protection) {
  if (!isPlainObject(protection)) throw new ManifestError('protection 必须是保护声明对象');
  for (const k of Object.keys(protection)) {
    if (!PROTECTION_KEYS.includes(k)) throw new ManifestError(`protection 里不认识的字段：${k}`);
  }
  if (typeof protection.branch !== 'string' || protection.branch.length === 0) throw new ManifestError('protection.branch 必须是非空字符串');
  if (protection.enforcement !== 'active') throw new ManifestError(`protection.enforcement 必须是 "active"（收到 ${JSON.stringify(protection.enforcement)}）`);
  if (!isPlainObject(protection.rules)) throw new ManifestError('protection.rules 必须是对象');
  const rules = protection.rules;
  for (const k of Object.keys(rules)) {
    if (!TOP_RULES.includes(k)) throw new ManifestError(`protection.rules 里不认识的规则：${k}`);
  }
  for (const k of ['deletion', 'non_fast_forward', 'required_conversation_resolution']) {
    if (!isPlainObject(rules[k]) || typeof rules[k].enabled !== 'boolean') throw new ManifestError(`protection.rules.${k}.enabled 必须是布尔`);
  }
  const pr = rules.pull_request;
  if (!isPlainObject(pr)) throw new ManifestError('protection.rules.pull_request 必须是对象');
  if (typeof pr.enabled !== 'boolean' || typeof pr.dismissStaleReviewsOnPush !== 'boolean' || typeof pr.requireCodeOwnerReview !== 'boolean') {
    throw new ManifestError('protection.rules.pull_request 的 enabled / dismissStaleReviewsOnPush / requireCodeOwnerReview 必须是布尔');
  }
  if (!Number.isInteger(pr.requiredApprovingReviewCount) || pr.requiredApprovingReviewCount < 0 || pr.requiredApprovingReviewCount > 6) {
    throw new ManifestError('protection.rules.pull_request.requiredApprovingReviewCount 必须是 0–6 的整数');
  }
  const sc = rules.required_status_checks;
  if (!isPlainObject(sc) || typeof sc.enabled !== 'boolean' || typeof sc.strictRequiredStatusChecksPolicy !== 'boolean') {
    throw new ManifestError('protection.rules.required_status_checks 的 enabled / strictRequiredStatusChecksPolicy 必须是布尔');
  }
  if (typeof protection.enforce_admins !== 'boolean') throw new ManifestError('protection.enforce_admins 必须是布尔');
  if (!Array.isArray(protection.bypass_actors) || protection.bypass_actors.some((a) => typeof a !== 'string')) {
    throw new ManifestError('protection.bypass_actors 必须是字符串数组');
  }
  return protection;
}

// 单道闸：required=false 时一律 passed=true（未要求 = 不拦截）；否则按条件判定。
function gate(id, required, passed, extra = {}) {
  return { id, required, passed: required === true ? passed === true : true, ...extra };
}

export function evaluateAttempt(repo, protection, attempt) {
  const q = normalizeAttempt(attempt);
  validateRepo(repo);
  validateProtection(protection);
  const actor = resolveActor(repo, q.actor);

  if (actor.admin === true && protection.enforce_admins === false) {
    return { attempt: q, allowed: true, bypassedBy: 'admin', gates: [], blocking: [] };
  }

  const rules = protection.rules;
  let gates;
  if (q.action === 'push') {
    gates = [gate('pull_request', rules.pull_request.enabled === true, false)];
  } else if (q.action === 'force-push') {
    gates = [gate('non_fast_forward', rules.non_fast_forward.enabled === true, false)];
  } else if (q.action === 'delete') {
    gates = [gate('deletion', rules.deletion.enabled === true, false)];
  } else {
    const pr = q.pr;
    const requiredCount = rules.pull_request.requiredApprovingReviewCount;
    const reviewRequired = requiredCount > 0;
    const staleDismissal = rules.pull_request.dismissStaleReviewsOnPush === true ? 'dismiss' : 'keep';
    const validApprovals = validApprovalCount(pr.approvals, pr.staleApprovals, staleDismissal);
    const staleCounted = staleCountOf(pr.staleApprovals, staleDismissal);
    gates = [
      gate('approving_review', reviewRequired, validApprovals >= requiredCount, { validApprovals, staleCounted }),
      gate('code_owner_review', reviewRequired && rules.pull_request.requireCodeOwnerReview === true, pr.codeownerApproved === true, { codeownerApproved: pr.codeownerApproved }),
      gate('required_status_checks', rules.required_status_checks.enabled === true, pr.checksPassing === true, { checksPassing: pr.checksPassing }),
      gate('strict_up_to_date', rules.required_status_checks.enabled === true && rules.required_status_checks.strictRequiredStatusChecksPolicy === true, pr.upToDate === true, { upToDate: pr.upToDate }),
      gate('conversation_resolution', rules.required_conversation_resolution.enabled === true, pr.unresolvedConversations === 0, { unresolvedConversations: pr.unresolvedConversations }),
    ];
  }
  const blocking = gates.filter((g) => g.required === true && g.passed !== true).map((g) => g.id);
  return { attempt: q, allowed: blocking.length === 0, bypassedBy: null, gates, blocking };
}
