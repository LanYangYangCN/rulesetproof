// L0：GitHub 分支保护领域原语 —— 参与者 / 动作 / 闸门 id 与标签 / PR 字段 / 有效审批计数。零内部依赖。
//
// 模型里只有两名参与者：contributor（写权限、非管理员）与 admin（仓库管理员）。
// 模型里只有四种尝试动作：push（普通直接推送）/ force-push（强推）/ delete（删除分支）/ merge（合并 PR）。
// 模型里只有八道闸门：pull_request / non_fast_forward / deletion / approving_review /
// code_owner_review / required_status_checks / strict_up_to_date / conversation_resolution。
export const ACTORS = [
  { ref: 'contributor', kind: 'user', role: 'write', admin: false },
  { ref: 'admin', kind: 'user', role: 'admin', admin: true },
];

export const ACTOR_REFS = ACTORS.map((a) => a.ref);

export const ACTIONS = ['push', 'force-push', 'delete', 'merge'];

export const ACTION_LABELS = {
  push: '直接推送',
  'force-push': '强推',
  delete: '删除分支',
  merge: '合并 PR',
};

export const GATE_IDS = [
  'pull_request', 'non_fast_forward', 'deletion', 'approving_review', 'code_owner_review',
  'required_status_checks', 'strict_up_to_date', 'conversation_resolution',
];

export const GATE_LABELS = {
  pull_request: '必须走 PR',
  non_fast_forward: '禁止强推',
  deletion: '禁止删除分支',
  approving_review: '必需审批',
  code_owner_review: 'CODEOWNERS 审批',
  required_status_checks: '必需状态检查',
  strict_up_to_date: '分支必须最新',
  conversation_resolution: '会话必须解决',
};

// 合并尝试的 PR 状态字段（全部必填）。
export const PR_FIELDS = [
  'approvals', 'staleApprovals', 'codeownerApproved', 'checksPassing', 'upToDate', 'unresolvedConversations',
];

// 模型固定：开启「必需审批」时至少要求 1 个有效审批（不建模 2–6 人档位）。
export const PR_REQUIRED_APPROVALS = 1;

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function actorByRef(ref) {
  return ACTORS.find((a) => a.ref === ref) ?? null;
}

export function isAdmin(ref) {
  const actor = actorByRef(ref);
  return actor !== null && actor.admin === true;
}

// 有效审批数：staleDismissal=dismiss 时过期审批被剔除；keep 时过期审批仍计入。
export function validApprovalCount(approvals, staleApprovals, staleDismissal) {
  return staleDismissal === 'dismiss' ? approvals - staleApprovals : approvals;
}

// 被计入的过期审批数：只在 keep 时非零（观测里用 staleCounted 标记）。
export function staleCountOf(staleApprovals, staleDismissal) {
  return staleDismissal === 'keep' ? staleApprovals : 0;
}
