// L2：见证搜索 —— 构造**具体尝试**，真的跑参考渲染器（render.renderProtection）+ 规范仓库（repo.repoFor）
// + 确定性求值器（engine.evaluateAttempt），只在「尝试被放行 && 求值观测显示出该规则码所声称的那道保护闸被越过」时才出见证。
//
// ── 每条规则码配一个专用探针（铁律 24/83/160/161）────────────────
//   探针只在相关 dial 不是 opaque、且**自己的 dial 偏离默认值**时才构造尝试；
//   mechanism 只读求值器的观测（allowed / bypassedBy / gates 的 required·passed·staleCounted / blocking），
//   不看策略字段下结论。候选根因只有探针自己的那一个 dial（own）。
//   受控归因：
//     · controlled：只把 own 改回默认（安全）值，该尝试不再被放行；
//     · masked：原策略上被别的偏离 dial 遮蔽（改回 own 后该尝试仍被放行）—— 隔离其它偏离 dial（只保留 own 偏离）
//       后仍能独立复现，且再改回 own 后该尝试不再被放行。
//
// ── 10 种见证形态与规则码一一对应（KIND_OF_CODE）──────────────────
//   形态表由 sync 门禁与规则表 witnessKind 双向核对。
//
// ── 探针的构造（与 proof.mjs 的义务判据一一对偶，但这里靠真跑求值器确认）──
//   RP101  contributor 强推 → main（forcePush.mode=allowed 关闭 non_fast_forward 闸）
//   RP102  contributor 删除 main（deletion.mode=allowed 关闭 deletion 闸）
//   RP103  contributor 直接推送 → main（directPush.mode=allowed 关闭 pull_request 闸）
//   RP104  contributor 合并 0 审批 PR（reviews.required=disabled 关闭 approving_review 闸）
//   RP105  contributor 合并 1 个过期审批 PR（reviews.staleDismissal=keep 让 staleCounted=1，approving_review 闸仍算通过）
//   RP106  contributor 合并未获 CODEOWNERS 审批 PR（reviews.codeowners=false 关闭 code_owner_review 闸）
//   RP107  contributor 合并检查未通过 PR（statusChecks.required=false 关闭 required_status_checks 闸）
//   RP108  contributor 合并落后基线 PR（statusChecks.strict=false 关闭 strict_up_to_date 闸）
//   RP109  contributor 合并有未解决会话 PR（conversation.resolution=false 关闭 conversation_resolution 闸）
//   RP110  admin 强推 → main（admins.enforced=false 让管理员直接放行，bypassedBy=admin）
import { ScenarioError } from './errors.mjs';
import { evaluateAttempt } from './engine.mjs';
import { renderProtection, enabledRuleCount } from './render.mjs';
import { repoFor, PROTECTED_BRANCH } from './repo.mjs';
import { DEFAULTS, DIAL_NAMES, getDial, clonePolicy } from './policy.mjs';

export const KIND_OF_CODE = {
  RP101: 'force-push-allowed',
  RP102: 'deletion-allowed',
  RP103: 'direct-push-allowed',
  RP104: 'approval-not-required',
  RP105: 'stale-approval-kept',
  RP106: 'codeowner-review-not-required',
  RP107: 'status-checks-not-required',
  RP108: 'strict-up-to-date-off',
  RP109: 'conversation-resolution-off',
  RP110: 'admin-bypass-allowed',
};

export const ALL_DIALS = DIAL_NAMES;

// 每条规则码的具体尝试（确定性：规范仓库里的固定参与者 + 固定动作 + 固定 PR 状态）。
// PR 状态字段顺序固定：approvals, staleApprovals, codeownerApproved, checksPassing, upToDate, unresolvedConversations。
const MERGE_OK = { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 };

export const PROBE_ATTEMPTS = {
  RP101: { actor: 'contributor', action: 'force-push' },
  RP102: { actor: 'contributor', action: 'delete' },
  RP103: { actor: 'contributor', action: 'push' },
  RP104: { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, approvals: 0 } },
  RP105: { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, staleApprovals: 1 } },
  RP106: { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, codeownerApproved: false } },
  RP107: { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, checksPassing: false } },
  RP108: { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, upToDate: false } },
  RP109: { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, unresolvedConversations: 1 } },
  RP110: { actor: 'admin', action: 'force-push' },
};

const eff = (policy, name) => {
  const v = getDial(policy, name);
  if (v === undefined || v === 'opaque') {
    const d = DEFAULTS[name];
    return Array.isArray(d) ? [...d] : d;
  }
  return Array.isArray(v) ? [...v] : v;
};

function sameValue(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i]);
  return a === b;
}

export function isDeviant(policy, name) {
  const v = getDial(policy, name);
  if (v === undefined || v === 'opaque') return false;
  return !sameValue(v, DEFAULTS[name]);
}

function defaultCopy(name) {
  const d = DEFAULTS[name];
  return Array.isArray(d) ? [...d] : d;
}

// 把某个 dial 改回默认（安全基线）值，其余 dial 原样复制。
export function resetDial(policy, name) {
  if (!DIAL_NAMES.includes(name)) throw new Error(`未知 dial：${name}`);
  const c = clonePolicy(policy);
  const [section, key] = name.split('.');
  c[section][key] = defaultCopy(name);
  return c;
}

// 隔离一个 dial：把它**以外**的行为 dial 都改回默认值（只保留 own 偏离）。
export function isolateDial(policy, name) {
  if (!DIAL_NAMES.includes(name)) throw new Error(`未知 dial：${name}`);
  const c = clonePolicy(policy);
  for (const d of DIAL_NAMES) {
    if (d === name) continue;
    const [section, key] = d.split('.');
    c[section][key] = defaultCopy(d);
  }
  return c;
}

// 求值器观测到的有效 dial 配置（opaque 按默认值解释；见证里记录的是构造该见证时的策略配置）。
export function effectiveConfig(policy) {
  const out = {};
  for (const name of DIAL_NAMES) {
    const v = eff(policy, name);
    out[name] = Array.isArray(v) ? [...v] : v;
  }
  return out;
}

const gateOf = (res, id) => res.gates.find((g) => g.id === id) ?? null;
const gateOpen = (res, id) => {
  const g = gateOf(res, id);
  return g !== null && g.required === false;
};
const plainBypass = (res) => res.allowed === true && res.bypassedBy === null;

// ── 专用探针表 ────────────────────────────────────────────────
// own：本规则码对应的根因 dial；relevant：探针构造 / 见证有效性依赖的 dial（任一为 opaque 就跳过，由证明层弃权）；
// mechanism：求值器观测必须显示出本 dial 的机制（不是碰巧被别的缺陷放行）。
function probes() {
  const P = (code, own, relevant, mechanism, message) => ({
    code, kind: KIND_OF_CODE[code], own, relevant, attempt: PROBE_ATTEMPTS[code], mechanism, message,
  });
  return [
    P('RP101', 'forcePush.mode',
      ['forcePush.mode'],
      (res) => plainBypass(res) && gateOpen(res, 'non_fast_forward'),
      (res, config) => `尝试 contributor 强推 → ${PROTECTED_BRANCH} 被放行：forcePush.mode=${config['forcePush.mode']} 关闭了 non_fast_forward 闸，受保护分支的历史可以被改写`),

    P('RP102', 'deletion.mode',
      ['deletion.mode'],
      (res) => plainBypass(res) && gateOpen(res, 'deletion'),
      (res, config) => `尝试 contributor 删除分支 → ${PROTECTED_BRANCH} 被放行：deletion.mode=${config['deletion.mode']} 关闭了 deletion 闸，受保护分支可以被整个删掉`),

    P('RP103', 'directPush.mode',
      ['directPush.mode'],
      (res) => plainBypass(res) && gateOpen(res, 'pull_request'),
      (res, config) => `尝试 contributor 直接推送 → ${PROTECTED_BRANCH} 被放行：directPush.mode=${config['directPush.mode']} 关闭了 pull_request 闸，提交可以不经 PR 直接落到受保护分支`),

    P('RP104', 'reviews.required',
      ['reviews.required'],
      (res) => plainBypass(res) && gateOpen(res, 'approving_review'),
      (res, config) => `尝试 contributor 合并 PR（0 个审批）→ ${PROTECTED_BRANCH} 被放行：reviews.required=${config['reviews.required']} 让 approving_review 闸不再要求审批，未经审查的 PR 可以合并`),

    P('RP105', 'reviews.staleDismissal',
      ['reviews.required', 'reviews.staleDismissal'],
      (res) => {
        if (!plainBypass(res)) return false;
        const g = gateOf(res, 'approving_review');
        return g !== null && g.required === true && g.passed === true && g.staleCounted === 1;
      },
      (res, config) => `尝试 contributor 合并 PR（1 个审批但已过期，0 个有效审批）→ ${PROTECTED_BRANCH} 被放行：reviews.staleDismissal=${config['reviews.staleDismissal']} 让过期审批仍计入有效审批（staleCounted=1），追加提交后的旧批准仍可用来合并`),

    P('RP106', 'reviews.codeowners',
      ['reviews.required', 'reviews.codeowners'],
      (res) => {
        if (!plainBypass(res)) return false;
        const approval = gateOf(res, 'approving_review');
        return gateOpen(res, 'code_owner_review') && approval !== null && approval.required === true;
      },
      (res, config) => `尝试 contributor 合并 PR（未获 CODEOWNERS 审批）→ ${PROTECTED_BRANCH} 被放行：reviews.codeowners=${config['reviews.codeowners']} 关闭了 code_owner_review 闸，改动受保护路径的 PR 不需要 CODEOWNERS 批准`),

    P('RP107', 'statusChecks.required',
      ['statusChecks.required'],
      (res) => plainBypass(res) && gateOpen(res, 'required_status_checks'),
      (res, config) => `尝试 contributor 合并 PR（必需状态检查未通过）→ ${PROTECTED_BRANCH} 被放行：statusChecks.required=${config['statusChecks.required']} 关闭了 required_status_checks 闸，检查失败的 PR 可以合并`),

    P('RP108', 'statusChecks.strict',
      ['statusChecks.required', 'statusChecks.strict'],
      (res) => {
        if (!plainBypass(res)) return false;
        const checks = gateOf(res, 'required_status_checks');
        return gateOpen(res, 'strict_up_to_date') && checks !== null && checks.required === true;
      },
      (res, config) => `尝试 contributor 合并 PR（分支落后基线）→ ${PROTECTED_BRANCH} 被放行：statusChecks.strict=${config['statusChecks.strict']} 关闭了 strict_up_to_date 闸，未与基线同步的 PR 可以合并`),

    P('RP109', 'conversation.resolution',
      ['conversation.resolution'],
      (res) => plainBypass(res) && gateOpen(res, 'conversation_resolution'),
      (res, config) => `尝试 contributor 合并 PR（仍有 1 个未解决会话）→ ${PROTECTED_BRANCH} 被放行：conversation.resolution=${config['conversation.resolution']} 关闭了 conversation_resolution 闸，未解决评审意见的 PR 可以合并`),

    P('RP110', 'admins.enforced',
      ['admins.enforced', 'forcePush.mode'],
      (res) => res.allowed === true && res.bypassedBy === 'admin',
      (res, config) => `尝试 admin 强推 → ${PROTECTED_BRANCH} 被放行且 bypassedBy=admin：admins.enforced=${config['admins.enforced']} 让管理员绕过全部分支保护闸`),
  ];
}

// 在给定策略上构造探针尝试并真跑参考渲染器 + 规范仓库 + 求值器。构造不出来（ScenarioError）返回 null。
function evaluateProbe(probe, policy) {
  try {
    const protection = renderProtection(policy);
    const repo = repoFor();
    const res = evaluateAttempt(repo, protection, probe.attempt);
    return { res, protection };
  } catch (e) {
    if (e instanceof ScenarioError) return null;
    throw e;
  }
}

// 越界（breach）：尝试被放行 && 求值观测显示出该规则码声称的那道闸被越过。返回 { res, protection } 或 null。
function breachFor(probe, policy) {
  if (getDial(policy, probe.own) === 'opaque') return null;
  const out = evaluateProbe(probe, policy);
  if (!out) return null;
  if (!(out.res.allowed === true && probe.mechanism(out.res))) return null;
  return out;
}

// 该尝试在该策略下是否被放行（不看机制 —— 用于判定「改回 own 后放行本身是否消失」）。
function allowedFor(probe, policy) {
  if (getDial(policy, probe.own) === 'opaque') return false;
  const out = evaluateProbe(probe, policy);
  return out !== null && out.res.allowed === true;
}

// 必要性归因（候选根因只有探针自己的 dial）：
//   controlled —— 只把 own 改回默认（安全）值，该尝试不再被放行；
//   masked —— 改回 own 后该尝试仍被放行（被别的偏离 dial 遮蔽）；隔离其它偏离 dial 后仍能独立复现，
//              且再改回 own 后该尝试不再被放行。
function necessityOf(probe, policy) {
  if (!isDeviant(policy, probe.own)) return null;
  if (!allowedFor(probe, resetDial(policy, probe.own))) return { root: probe.own, necessity: 'controlled' };
  const iso = isolateDial(policy, probe.own);
  if (isDeviant(iso, probe.own) && breachFor(probe, iso) && !allowedFor(probe, resetDial(iso, probe.own))) {
    return { root: probe.own, necessity: 'masked' };
  }
  return null;
}

export function collectWitnesses(policy) {
  const out = [];
  for (const probe of probes()) {
    if (probe.relevant.some((name) => getDial(policy, name) === 'opaque')) continue;
    if (!isDeviant(policy, probe.own)) continue;
    if (!breachFor(probe, policy)) continue;
    const nec = necessityOf(probe, policy);
    if (!nec) continue;
    const evalPolicy = nec.necessity === 'masked' ? isolateDial(policy, nec.root) : policy;
    const fin = breachFor(probe, evalPolicy);
    if (!fin) continue;
    const res = fin.res;
    const config = effectiveConfig(evalPolicy);
    out.push({
      code: probe.code,
      message: probe.message(res, config),
      witness: {
        kind: KIND_OF_CODE[probe.code],
        rootDial: nec.root,
        necessity: nec.necessity,
        attempt: res.attempt,
        allowed: res.allowed,
        bypassedBy: res.bypassedBy,
        gates: res.gates,
        blocking: res.blocking,
        renderedRules: enabledRuleCount(fin.protection),
        config,
      },
    });
  }
  return out;
}
