// L2：结构证明 —— 只读策略 dial，不构造尝试、不 import 求值器（engine）与见证搜索（witness）。
//
// 它只从 dial 之间的结构性关系推导：这份「禁止强推 / 禁止删除 / 必须走 PR / 要求审批 / 过期审批失效 /
// CODEOWNERS 审查 / 必需状态检查 / 严格最新 / 会话解决 / 管理员受约束」策略有没有结构性缺口。
// 输出 { status: 'sound' | 'unsound' | 'unproven', obligations[], opaqueDials[] }。
// 义务状态有四种：
//   sound     该缺口在结构上被封死（或休眠 / 被别的 dial 遮蔽）；
//   unsound   结构性缺口：必有可复现的「具体尝试 + 求值观测」见证（见证层应能构造出来）；
//   warning   提示级偏离：不改变结论（当前未使用，保留档位）；
//   unproven  相关 dial 被声明为 opaque，该义务无法证明。
//
// ── 每条义务都做成「精确判据」──────────────────────────────────
//   P-FORCE-PUSH-BLOCKED              forcePush.mode≠blocked ⇒ 必有反例：contributor 强推 main 被放行。
//   P-DELETION-BLOCKED                deletion.mode≠blocked ⇒ 必有反例：contributor 删除 main 被放行。
//   P-DIRECT-PUSH-BLOCKED             directPush.mode≠pr-only ⇒ 必有反例：contributor 直接推送 main 被放行。
//   P-APPROVAL-REQUIRED               reviews.required=disabled ⇒ 必有反例：0 审批的 PR 被合并。
//   P-STALE-APPROVAL-DISMISSED        reviews.required=enabled 且 staleDismissal=keep ⇒ 必有反例：只有过期审批的 PR 被合并。
//                                     休眠：reviews.required=disabled 时过期审批的计法无影响（审批缺失本身见 RP104），判 sound。
//   P-CODEOWNER-REVIEW-REQUIRED       reviews.required=enabled 且 codeowners=false ⇒ 必有反例：未获 CODEOWNERS 审批的 PR 被合并。
//                                     休眠：reviews.required=disabled 时 CODEOWNERS 审查无从谈起（审批缺失本身见 RP104），判 sound。
//   P-STATUS-CHECKS-REQUIRED          statusChecks.required=false ⇒ 必有反例：检查未通过的 PR 被合并。
//   P-STRICT-UP-TO-DATE               statusChecks.required=true 且 strict=false ⇒ 必有反例：落后基线的 PR 被合并。
//                                     休眠：statusChecks.required=false 时严格 up-to-date 无对象（状态检查缺失本身见 RP107），判 sound。
//   P-CONVERSATION-RESOLUTION-REQUIRED conversation.resolution=false ⇒ 必有反例：有未解决会话的 PR 被合并。
//   P-ADMIN-BYPASS-DENIED             admins.enforced=false ⇒ 必有反例：admin 的尝试被直接放行（bypassedBy=admin）。
// 休眠 / 被遮蔽的缺口判 sound，而不是 unsound —— 否则见证层造不出反例，会被误报成两层矛盾（RP112）。
import { opaqueDials, getDial, DEFAULTS } from './policy.mjs';
import { combineProofStatuses } from './verdict.mjs';

const eff = (policy, name) => {
  const v = getDial(policy, name);
  return v === undefined || v === 'opaque' ? DEFAULTS[name] : v;
};

export function provePolicy(policy) {
  const opaque = opaqueDials(policy);
  const obligations = [];
  const add = (id, claim, status, detail) => obligations.push({ id, claim, status, detail });

  for (const name of opaque) {
    add(`OPAQUE-${name}`, `${name} 的行为已声明`, 'unproven', `${name} 标为 opaque：该处行为未声明，无法证明`);
  }

  const blocked = (id, claim, names) => {
    const list = names.filter((n) => getDial(policy, n) === 'opaque');
    if (list.length === 0) return false;
    add(id, claim, 'unproven', `${list.join('、')} 标为 opaque：该义务无法证明`);
    return true;
  };

  // ── P-FORCE-PUSH-BLOCKED → RP101：受保护分支禁止强推 ────────────
  {
    const id = 'P-FORCE-PUSH-BLOCKED';
    const claim = '受保护分支禁止强推（forcePush.mode=blocked）：改写 main 历史的强推会被 non_fast_forward 闸拒绝';
    if (!blocked(id, claim, ['forcePush.mode'])) {
      if (eff(policy, 'forcePush.mode') === 'blocked') {
        add(id, claim, 'sound', 'forcePush.mode=blocked：non_fast_forward 闸开启，contributor 的强推被拒');
      } else {
        add(id, claim, 'unsound', 'forcePush.mode=allowed：non_fast_forward 闸关闭，contributor 可以把 main 强推到改写后的提交');
      }
    }
  }

  // ── P-DELETION-BLOCKED → RP102：受保护分支禁止删除 ──────────────
  {
    const id = 'P-DELETION-BLOCKED';
    const claim = '受保护分支禁止删除（deletion.mode=blocked）：删除 main 会被 deletion 闸拒绝';
    if (!blocked(id, claim, ['deletion.mode'])) {
      if (eff(policy, 'deletion.mode') === 'blocked') {
        add(id, claim, 'sound', 'deletion.mode=blocked：deletion 闸开启，contributor 的删除被拒');
      } else {
        add(id, claim, 'unsound', 'deletion.mode=allowed：deletion 闸关闭，contributor 可以直接删掉 main');
      }
    }
  }

  // ── P-DIRECT-PUSH-BLOCKED → RP103：必须走 PR ────────────────────
  {
    const id = 'P-DIRECT-PUSH-BLOCKED';
    const claim = '受保护分支只接受 PR 合并（directPush.mode=pr-only）：直接推送会被 pull_request 闸拒绝';
    if (!blocked(id, claim, ['directPush.mode'])) {
      if (eff(policy, 'directPush.mode') === 'pr-only') {
        add(id, claim, 'sound', 'directPush.mode=pr-only：pull_request 闸开启，contributor 的直接推送被拒');
      } else {
        add(id, claim, 'unsound', 'directPush.mode=allowed：pull_request 闸关闭，contributor 可以不经 PR 把提交直接推到 main');
      }
    }
  }

  // ── P-APPROVAL-REQUIRED → RP104：合并 PR 要求审批 ───────────────
  {
    const id = 'P-APPROVAL-REQUIRED';
    const claim = '合并 PR 要求至少 1 个有效审批（reviews.required=enabled）：approving_review 闸生效';
    if (!blocked(id, claim, ['reviews.required'])) {
      if (eff(policy, 'reviews.required') === 'enabled') {
        add(id, claim, 'sound', 'reviews.required=enabled：requiredApprovingReviewCount=1，0 审批的 PR 被 approving_review 闸拦截');
      } else {
        add(id, claim, 'unsound', 'reviews.required=disabled：requiredApprovingReviewCount=0，approving_review 闸不再要求审批，0 审批的 PR 也能合并');
      }
    }
  }

  // ── P-STALE-APPROVAL-DISMISSED → RP105：过期审批失效 ────────────
  {
    const id = 'P-STALE-APPROVAL-DISMISSED';
    const claim = '追加提交后过期审批失效（reviews.staleDismissal=dismiss）：只有过期审批的 PR 不能合并';
    if (!blocked(id, claim, ['reviews.required', 'reviews.staleDismissal'])) {
      const req = eff(policy, 'reviews.required');
      if (req !== 'enabled') {
        add(id, claim, 'sound', `reviews.required=${req}：不要求审批时过期审批的计法无影响（审批缺失本身见 RP104）`);
      } else if (eff(policy, 'reviews.staleDismissal') === 'dismiss') {
        add(id, claim, 'sound', 'reviews.staleDismissal=dismiss：dismissStaleReviewsOnPush=true，过期审批不计入有效审批');
      } else {
        add(id, claim, 'unsound', 'reviews.staleDismissal=keep：dismissStaleReviewsOnPush=false，过期审批仍计入有效审批（staleCounted=1），追加提交后的旧批准仍可用来合并');
      }
    }
  }

  // ── P-CODEOWNER-REVIEW-REQUIRED → RP106：要求 CODEOWNERS 审查 ───
  {
    const id = 'P-CODEOWNER-REVIEW-REQUIRED';
    const claim = '改动受保护路径的 PR 必须有 CODEOWNERS 审批（reviews.codeowners=true）：code_owner_review 闸生效';
    if (!blocked(id, claim, ['reviews.required', 'reviews.codeowners'])) {
      const req = eff(policy, 'reviews.required');
      if (req !== 'enabled') {
        add(id, claim, 'sound', `reviews.required=${req}：不要求审批时 CODEOWNERS 审查无从谈起（审批缺失本身见 RP104）`);
      } else if (eff(policy, 'reviews.codeowners') === true) {
        add(id, claim, 'sound', 'reviews.codeowners=true：requireCodeOwnerReview=true，未获 CODEOWNERS 审批的 PR 被 code_owner_review 闸拦截');
      } else {
        add(id, claim, 'unsound', 'reviews.codeowners=false：requireCodeOwnerReview=false，code_owner_review 闸关闭，改动 src/auth/session.js 的 PR 未获 CODEOWNERS 批准也能合并');
      }
    }
  }

  // ── P-STATUS-CHECKS-REQUIRED → RP107：要求必需状态检查 ──────────
  {
    const id = 'P-STATUS-CHECKS-REQUIRED';
    const claim = '合并 PR 要求必需状态检查通过（statusChecks.required=true）：required_status_checks 闸生效';
    if (!blocked(id, claim, ['statusChecks.required'])) {
      if (eff(policy, 'statusChecks.required') === true) {
        add(id, claim, 'sound', 'statusChecks.required=true：required_status_checks 闸开启，检查未通过的 PR 被拦截');
      } else {
        add(id, claim, 'unsound', 'statusChecks.required=false：required_status_checks 闸关闭，检查未通过的 PR 也能合并');
      }
    }
  }

  // ── P-STRICT-UP-TO-DATE → RP108：分支必须与基线同步 ─────────────
  {
    const id = 'P-STRICT-UP-TO-DATE';
    const claim = 'PR 分支必须与基线同步（statusChecks.strict=true）：落后 main 的 PR 必须先同步再合并';
    if (!blocked(id, claim, ['statusChecks.required', 'statusChecks.strict'])) {
      const req = eff(policy, 'statusChecks.required');
      if (req !== true) {
        add(id, claim, 'sound', `statusChecks.required=${req}：没有必需状态检查时严格 up-to-date 无对象（状态检查缺失本身见 RP107）`);
      } else if (eff(policy, 'statusChecks.strict') === true) {
        add(id, claim, 'sound', 'statusChecks.strict=true：strictRequiredStatusChecksPolicy=true，落后基线的 PR 被 strict_up_to_date 闸拦截');
      } else {
        add(id, claim, 'unsound', 'statusChecks.strict=false：strictRequiredStatusChecksPolicy=false，strict_up_to_date 闸关闭，落后于 main 的 PR 不必先同步基线即可合并');
      }
    }
  }

  // ── P-CONVERSATION-RESOLUTION-REQUIRED → RP109：会话必须解决 ────
  {
    const id = 'P-CONVERSATION-RESOLUTION-REQUIRED';
    const claim = '合并 PR 前所有评审会话必须解决（conversation.resolution=true）：conversation_resolution 闸生效';
    if (!blocked(id, claim, ['conversation.resolution'])) {
      if (eff(policy, 'conversation.resolution') === true) {
        add(id, claim, 'sound', 'conversation.resolution=true：conversation_resolution 闸开启，有未解决会话的 PR 被拦截');
      } else {
        add(id, claim, 'unsound', 'conversation.resolution=false：conversation_resolution 闸关闭，仍有未解决会话的 PR 也能合并');
      }
    }
  }

  // ── P-ADMIN-BYPASS-DENIED → RP110：管理员同样受保护约束 ─────────
  {
    const id = 'P-ADMIN-BYPASS-DENIED';
    const claim = '管理员同样受保护约束（admins.enforced=true）：enforce_admins=true、bypass_actors 为空，admin 不能绕过任何闸';
    if (!blocked(id, claim, ['admins.enforced', 'forcePush.mode'])) {
      if (eff(policy, 'admins.enforced') === true) {
        add(id, claim, 'sound', 'admins.enforced=true：enforce_admins=true、bypass_actors=[]，admin 的尝试与 contributor 一样逐闸求值');
      } else {
        add(id, claim, 'unsound', 'admins.enforced=false：enforce_admins=false、bypass_actors=[admin]，admin 的强推 / 删除 / 直推 / 合并一律直接放行（bypassedBy=admin）');
      }
    }
  }

  return {
    status: combineProofStatuses(obligations.map((o) => o.status)),
    obligations,
    opaqueDials: opaque,
  };
}
