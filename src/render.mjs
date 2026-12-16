// L1：参考渲染器 —— 把「一份分支保护策略声明」按 GitHub ruleset / branch protection 语义落地成具体的保护声明。
//
// 这是声明的**参考实现**：每个 dial 取值都对应确定的规则开关，不读文件、不看时钟、不连 GitHub API。
//   forcePush.mode=blocked          → rules.non_fast_forward.enabled = true
//   deletion.mode=blocked           → rules.deletion.enabled = true
//   directPush.mode=pr-only         → rules.pull_request.enabled = true
//   reviews.required=enabled        → rules.pull_request.requiredApprovingReviewCount = 1（disabled → 0）
//   reviews.staleDismissal=dismiss  → rules.pull_request.dismissStaleReviewsOnPush = true（keep → false）
//   reviews.codeowners=true         → rules.pull_request.requireCodeOwnerReview = true
//   statusChecks.required=true      → rules.required_status_checks.enabled = true
//   statusChecks.strict=true        → rules.required_status_checks.strictRequiredStatusChecksPolicy = true
//   conversation.resolution=true    → rules.required_conversation_resolution.enabled = true
//   admins.enforced=true            → enforce_admins = true、bypass_actors = []；false → enforce_admins = false、bypass_actors = ['admin']
//
// 输出顺序固定，保证报告与见证逐字节确定。
import { DEFAULTS, getDial } from './policy.mjs';
import { PROTECTED_BRANCH } from './repo.mjs';
import { PR_REQUIRED_APPROVALS } from './github.mjs';

const eff = (policy, name) => {
  const v = getDial(policy, name);
  return v === undefined || v === 'opaque' ? DEFAULTS[name] : v;
};

export const TOP_RULES = ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks', 'required_conversation_resolution'];

export function renderProtection(policy) {
  const reviewRequired = eff(policy, 'reviews.required') === 'enabled';
  const adminsEnforced = eff(policy, 'admins.enforced') === true;
  return {
    branch: PROTECTED_BRANCH,
    enforcement: 'active',
    rules: {
      deletion: { enabled: eff(policy, 'deletion.mode') === 'blocked' },
      non_fast_forward: { enabled: eff(policy, 'forcePush.mode') === 'blocked' },
      pull_request: {
        enabled: eff(policy, 'directPush.mode') === 'pr-only',
        requiredApprovingReviewCount: reviewRequired ? PR_REQUIRED_APPROVALS : 0,
        dismissStaleReviewsOnPush: eff(policy, 'reviews.staleDismissal') === 'dismiss',
        requireCodeOwnerReview: eff(policy, 'reviews.codeowners') === true,
      },
      required_status_checks: {
        enabled: eff(policy, 'statusChecks.required') === true,
        strictRequiredStatusChecksPolicy: eff(policy, 'statusChecks.strict') === true,
      },
      required_conversation_resolution: { enabled: eff(policy, 'conversation.resolution') === true },
    },
    enforce_admins: adminsEnforced,
    bypass_actors: adminsEnforced ? [] : ['admin'],
  };
}

// 生效的顶层规则条数：默认严格策略 5 条；某个顶层规则被关掉就少一条（审查子开关不单独计数）。
export function enabledRuleCount(protection) {
  const rules = protection?.rules ?? {};
  return TOP_RULES.filter((k) => rules[k]?.enabled === true).length;
}
