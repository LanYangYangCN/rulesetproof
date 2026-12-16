// 纯叶子模块：规则表 + 发现构造函数。零内部 import。
//
// ── 收录纪律（铁律 24/83/160/161）──────────────────────────────
//   ① 每条带见证形态的规则码都配一条能把它单独隔离出来的夹具（examples/fixtures 里各有一条）；
//   ② 严重度两档会改变结论：`error` / `critical`；`warning` 是提示（当前未使用，保留档位）；
//   ③ 故意**不收**的观察（模型边界）：
//      · 真实 GitHub API 状态（rulesets / branch protection 的实际线上配置）—— 本工具只审「一份保护策略声明」本身，
//        不调用 GitHub API、不读组织策略、不做 drift 比对；
//      · 必需审批人数档位（2–6 人）—— 模型固定「开启必需审批 = 至少 1 个有效审批」；
//      · 合并队列 / merge queue、ruleset 的 evaluate 模式、部署保护（environments）、标签保护（tag rulesets）、
//        组织级 ruleset 继承、fork 同步、锁分支（lock_branch）、线性历史（required_linear_history）—— 不在模型内；
//      · bypass_actors 的细粒度（仅 pull_request 绕过 vs always 绕过）—— 模型只建模管理员豁免（admins.enforced）；
//      · 「保护过严导致正常流程走不通」（可用性）不在本工具结论里 —— 本工具只回答「声称把守的闸是否真的挡住了越界尝试」。

export const LAYERS = ['history', 'access', 'review', 'checks', 'merge', 'bypass', 'meta'];

export const LAYER_LABELS = {
  history: '历史与删除层 —— 强推改写历史与删除受保护分支',
  access: '直达层 —— 不经 PR 直接推送到受保护分支',
  review: '审查层 —— 审批、过期审批与 CODEOWNERS 审查',
  checks: '状态检查层 —— 必需状态检查与严格 up-to-date',
  merge: '合并条件层 —— 未解决会话是否阻断合并',
  bypass: '豁免层 —— 管理员是否绕过全部分支保护',
  meta: '元层 —— 模型外行为或两层证据矛盾时弃权',
};

export const SEVERITIES = ['critical', 'error', 'warning', 'unproven'];
export const DECIDING_SEVERITIES = ['critical', 'error', 'unproven'];

// witness: 'fixture' = 必须被夹具矩阵真实触发；'mutation' = 只在变异 / 注入测试里触发。
// breach: true 表示这条规则本身说明「存在被放行、却越过所声称保护闸的尝试」（结论 bypassable）。
// witnessKind: 该规则码的发现必须伴随的见证形态（交叉核对会验形态）。
export const RULES = [
  // ── 历史与删除层 ─────────────────────────────────────────────
  { code: 'RP101', layer: 'history', severity: 'critical', title: 'force-push-allowed', summary: '允许强推受保护分支（forcePush.mode=allowed）：non_fast_forward 闸关闭，contributor 可以把 main 强推到改写后的提交，已合并的历史被覆盖', witness: 'fixture', breach: true, witnessKind: 'force-push-allowed' },
  { code: 'RP102', layer: 'history', severity: 'critical', title: 'deletion-allowed', summary: '允许删除受保护分支（deletion.mode=allowed）：deletion 闸关闭，contributor 可以直接删掉 main', witness: 'fixture', breach: true, witnessKind: 'deletion-allowed' },

  // ── 直达层 ───────────────────────────────────────────────────
  { code: 'RP103', layer: 'access', severity: 'critical', title: 'direct-push-allowed', summary: '不要求走 PR（directPush.mode=allowed）：pull_request 闸关闭，contributor 可以把提交直接推到 main，绕过全部 PR 审查', witness: 'fixture', breach: true, witnessKind: 'direct-push-allowed' },

  // ── 审查层 ───────────────────────────────────────────────────
  { code: 'RP104', layer: 'review', severity: 'critical', title: 'approval-not-required', summary: '合并 PR 不要求审批（reviews.required=disabled）：approving_review 闸关闭，0 个审批的 PR 也能合并进 main', witness: 'fixture', breach: true, witnessKind: 'approval-not-required' },
  { code: 'RP105', layer: 'review', severity: 'error', title: 'stale-approval-kept', summary: '过期审批仍被计入有效审批（reviews.staleDismissal=keep）：追加提交后旧批准不失效，staleCounted=1 的 PR 仍能合并', witness: 'fixture', breach: true, witnessKind: 'stale-approval-kept' },
  { code: 'RP106', layer: 'review', severity: 'error', title: 'codeowner-review-not-required', summary: '不要求 CODEOWNERS 审查（reviews.codeowners=false）：code_owner_review 闸关闭，改动受保护路径（src/auth/session.js）的 PR 未获 CODEOWNERS 批准也能合并', witness: 'fixture', breach: true, witnessKind: 'codeowner-review-not-required' },

  // ── 状态检查层 ───────────────────────────────────────────────
  { code: 'RP107', layer: 'checks', severity: 'error', title: 'status-checks-not-required', summary: '合并 PR 不要求必需状态检查（statusChecks.required=false）：required_status_checks 闸关闭，检查未通过的 PR 也能合并进 main', witness: 'fixture', breach: true, witnessKind: 'status-checks-not-required' },
  { code: 'RP108', layer: 'checks', severity: 'error', title: 'strict-up-to-date-off', summary: '不要求分支与基线同步（statusChecks.strict=false）：strict_up_to_date 闸关闭，落后于 main 的 PR 不必先同步基线即可合并', witness: 'fixture', breach: true, witnessKind: 'strict-up-to-date-off' },

  // ── 合并条件层 ───────────────────────────────────────────────
  { code: 'RP109', layer: 'merge', severity: 'error', title: 'conversation-resolution-off', summary: '不要求解决评审会话（conversation.resolution=false）：conversation_resolution 闸关闭，仍有未解决会话的 PR 也能合并进 main', witness: 'fixture', breach: true, witnessKind: 'conversation-resolution-off' },

  // ── 豁免层 ───────────────────────────────────────────────────
  { code: 'RP110', layer: 'bypass', severity: 'critical', title: 'admin-bypass-allowed', summary: '管理员可绕过全部分支保护（admins.enforced=false）：enforce_admins 关闭、bypass_actors 含 admin，admin 的强推 / 删除 / 直推 / 合并一律放行（bypassedBy=admin）', witness: 'fixture', breach: true, witnessKind: 'admin-bypass-allowed' },

  // ── 元层 ─────────────────────────────────────────────────────
  { code: 'RP111', layer: 'meta', severity: 'unproven', title: 'opaque-dial', summary: '某个 dial 被声明为 opaque：该处行为不在模型内，相关义务无法证明，结论弃权', witness: 'fixture', breach: false, witnessKind: null },
  { code: 'RP112', layer: 'meta', severity: 'unproven', title: 'proof-witness-contradiction', summary: '结构证明与见证搜索互相矛盾（证明判定 unsound 但造不出见证 / 见证复现了放行但证明判定 sound / 见证缺少对应形态 / 见证对应义务不是 unsound）', witness: 'mutation', breach: false, witnessKind: null },
];

export const RULES_BY_CODE = new Map(RULES.map((r) => [r.code, r]));
export const RULE_ORDER = new Map(RULES.map((r, i) => [r.code, i]));

// 说明「存在被放行、却越过所声称保护闸的尝试」的规则码：出现时必须伴随一条已复现的见证，否则两层证据矛盾（RP112）。
export const BREACH_CODES = new Set(
  RULES.filter((r) => r.breach && (r.severity === 'critical' || r.severity === 'error')).map((r) => r.code),
);

// 全部见证形态。witness.mjs 的 KIND_OF_CODE 必须与此一致（sync 门禁核对）。
export const WITNESS_KINDS = [
  'force-push-allowed', 'deletion-allowed', 'direct-push-allowed', 'approval-not-required', 'stale-approval-kept',
  'codeowner-review-not-required', 'status-checks-not-required', 'strict-up-to-date-off', 'conversation-resolution-off',
  'admin-bypass-allowed',
];

export function finding(code, subject, message, witness = null) {
  const rule = RULES_BY_CODE.get(code);
  if (!rule) throw new Error(`未登记的规则码：${code}`);
  return {
    code,
    layer: rule.layer,
    severity: rule.severity,
    title: rule.title,
    subject,
    message,
    ...(witness ? { witness } : {}),
  };
}
