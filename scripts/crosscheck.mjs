#!/usr/bin/env node
// 门禁⑥：与独立重实现交叉验证。
//
// 本工具的核心主张是「求值器按 GitHub 分支保护 / ruleset 语义对策略 dial 渲染出的保护声明求值、
// 每条见证都真的复现了它声称的越界、结论由发现独立决定」。这些主张不能由实现自己证明，
// 所以这里用 **不经过 render.mjs / engine.mjs / witness.mjs / proof.mjs 的编码**独立路径逐点对账：
//
//   A. 语义向量表：手写期望（allowed / bypassedBy / blocking / 逐闸 required·passed·extra）↔ 独立参考求值器 ↔ engine.evaluateAttempt；
//   B. engine 求值器 vs 独立重写的参考求值器（直接从 dial 语义算，不渲染保护声明）：
//      1024 份策略网格 × 两名参与者 × 四种动作 × 10 种 PR 状态 逐字段比对；
//   C. 见证复核：21 份合法夹具上，结构证明义务 / 发现集合与顺序 / 结论 / 退出码由策略独立重算并与 auditPolicy 逐项比对；
//      每条见证用参考求值器重放 + 独立机制谓词 + 参考受控归因（controlled / masked），并核对 renderedRules 与 config；
//   D. 策略网格不变量：全部网格策略不抛错、不出现两层矛盾 RP112、发现码集合与参考重算一致；
//   E. 受控实验：把被对账的对象改坏（参考求值器、复位函数、机制谓词、审计结果），对账器必须报红。

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validatePolicy, auditPolicy, provePolicy, collectWitnesses, exitCodeForVerdict,
  evaluateAttempt, renderProtection, repoFor,
} from '../src/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const FIX = join(ROOT, 'examples', 'fixtures');

// ════════════════════════════════════════════════════════════════════
// 独立参照实现
// ════════════════════════════════════════════════════════════════════
const REF_DIALS = [
  'forcePush.mode', 'deletion.mode', 'directPush.mode', 'reviews.required', 'reviews.staleDismissal',
  'reviews.codeowners', 'statusChecks.required', 'statusChecks.strict', 'conversation.resolution', 'admins.enforced',
];
const REF_DEFAULTS = {
  'forcePush.mode': 'blocked',
  'deletion.mode': 'blocked',
  'directPush.mode': 'pr-only',
  'reviews.required': 'enabled',
  'reviews.staleDismissal': 'dismiss',
  'reviews.codeowners': true,
  'statusChecks.required': true,
  'statusChecks.strict': true,
  'conversation.resolution': true,
  'admins.enforced': true,
};
const REF_SECTIONS = ['forcePush', 'deletion', 'directPush', 'reviews', 'statusChecks', 'conversation', 'admins'];
const REF_RULES = {
  RP101: { layer: 'history', severity: 'critical', kind: 'force-push-allowed', own: 'forcePush.mode' },
  RP102: { layer: 'history', severity: 'critical', kind: 'deletion-allowed', own: 'deletion.mode' },
  RP103: { layer: 'access', severity: 'critical', kind: 'direct-push-allowed', own: 'directPush.mode' },
  RP104: { layer: 'review', severity: 'critical', kind: 'approval-not-required', own: 'reviews.required' },
  RP105: { layer: 'review', severity: 'error', kind: 'stale-approval-kept', own: 'reviews.staleDismissal' },
  RP106: { layer: 'review', severity: 'error', kind: 'codeowner-review-not-required', own: 'reviews.codeowners' },
  RP107: { layer: 'checks', severity: 'error', kind: 'status-checks-not-required', own: 'statusChecks.required' },
  RP108: { layer: 'checks', severity: 'error', kind: 'strict-up-to-date-off', own: 'statusChecks.strict' },
  RP109: { layer: 'merge', severity: 'error', kind: 'conversation-resolution-off', own: 'conversation.resolution' },
  RP110: { layer: 'bypass', severity: 'critical', kind: 'admin-bypass-allowed', own: 'admins.enforced' },
  RP111: { layer: 'meta', severity: 'unproven', kind: null, own: null },
  RP112: { layer: 'meta', severity: 'unproven', kind: null, own: null },
};
const REF_ORDER = Object.keys(REF_RULES);
const REF_WITNESS_CODES = ['RP101', 'RP102', 'RP103', 'RP104', 'RP105', 'RP106', 'RP107', 'RP108', 'RP109', 'RP110'];
const REF_EXIT = { sound: 0, bypassable: 1, unproven: 3 };

const REF_MERGE_OK = { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 };
const REF_PROBES = {
  RP101: { actor: 'contributor', action: 'force-push' },
  RP102: { actor: 'contributor', action: 'delete' },
  RP103: { actor: 'contributor', action: 'push' },
  RP104: { actor: 'contributor', action: 'merge', pr: { ...REF_MERGE_OK, approvals: 0 } },
  RP105: { actor: 'contributor', action: 'merge', pr: { ...REF_MERGE_OK, staleApprovals: 1 } },
  RP106: { actor: 'contributor', action: 'merge', pr: { ...REF_MERGE_OK, codeownerApproved: false } },
  RP107: { actor: 'contributor', action: 'merge', pr: { ...REF_MERGE_OK, checksPassing: false } },
  RP108: { actor: 'contributor', action: 'merge', pr: { ...REF_MERGE_OK, upToDate: false } },
  RP109: { actor: 'contributor', action: 'merge', pr: { ...REF_MERGE_OK, unresolvedConversations: 1 } },
  RP110: { actor: 'admin', action: 'force-push' },
};
const REF_RELEVANT = {
  RP101: ['forcePush.mode'],
  RP102: ['deletion.mode'],
  RP103: ['directPush.mode'],
  RP104: ['reviews.required'],
  RP105: ['reviews.required', 'reviews.staleDismissal'],
  RP106: ['reviews.required', 'reviews.codeowners'],
  RP107: ['statusChecks.required'],
  RP108: ['statusChecks.required', 'statusChecks.strict'],
  RP109: ['conversation.resolution'],
  RP110: ['admins.enforced', 'forcePush.mode'],
};
const REF_TOP_RULES = ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks', 'required_conversation_resolution'];

const refGet = (policy, name) => {
  const [s, k] = name.split('.');
  return policy?.[s]?.[k];
};
const refCopy = (v) => (Array.isArray(v) ? [...v] : v);
const refEff = (policy, name) => {
  const v = refGet(policy, name);
  return v === undefined || v === 'opaque' ? refCopy(REF_DEFAULTS[name]) : refCopy(v);
};
const refSame = (a, b) => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : a === b);
const refDeviant = (policy, name) => {
  const v = refGet(policy, name);
  if (v === undefined || v === 'opaque') return false;
  return !refSame(v, REF_DEFAULTS[name]);
};
const refOpaque = (policy) => REF_DIALS.filter((n) => refGet(policy, n) === 'opaque');
const refClone = (policy) => {
  const out = {};
  for (const sec of REF_SECTIONS) out[sec] = { ...policy[sec] };
  return { ...policy, ...out };
};
const refSet = (policy, name, value) => {
  const [s, k] = name.split('.');
  const c = refClone(policy);
  c[s][k] = refCopy(value);
  return c;
};
const refReset = (policy, name) => refSet(policy, name, REF_DEFAULTS[name]);
const refIsolate = (policy, name) => {
  let c = refClone(policy);
  for (const d of REF_DIALS) if (d !== name) c = refSet(c, d, REF_DEFAULTS[d]);
  return c;
};
const refConfig = (policy) => {
  const out = {};
  for (const n of REF_DIALS) out[n] = refEff(policy, n);
  return out;
};

// 独立尝试归一（只接受规范形状；向量与网格都是合法尝试）
function refAttempt(attempt) {
  if (attempt.action !== 'merge') return { actor: attempt.actor, action: attempt.action };
  const p = attempt.pr;
  return {
    actor: attempt.actor,
    action: attempt.action,
    pr: {
      approvals: p.approvals,
      staleApprovals: p.staleApprovals,
      codeownerApproved: p.codeownerApproved,
      checksPassing: p.checksPassing,
      upToDate: p.upToDate,
      unresolvedConversations: p.unresolvedConversations,
    },
  };
}

// 单道闸：required=false 时一律 passed=true（未要求 = 不拦截）。
function refGate(id, required, passed, extra = {}) {
  return { id, required, passed: required === true ? passed === true : true, ...extra };
}

// ── 参考求值器：直接从 dial 语义算，不渲染保护声明、不调用 engine ──────────
function refEval(policy, attempt) {
  const q = refAttempt(attempt);
  const admin = q.actor === 'admin';
  if (admin && refEff(policy, 'admins.enforced') === false) {
    return { attempt: q, allowed: true, bypassedBy: 'admin', gates: [], blocking: [] };
  }

  const reviewRequired = refEff(policy, 'reviews.required') === 'enabled';
  const dismiss = refEff(policy, 'reviews.staleDismissal') === 'dismiss';
  const codeowners = refEff(policy, 'reviews.codeowners') === true;
  const checksRequired = refEff(policy, 'statusChecks.required') === true;
  const strict = refEff(policy, 'statusChecks.strict') === true;
  const conversation = refEff(policy, 'conversation.resolution') === true;

  let gates;
  if (q.action === 'push') {
    gates = [refGate('pull_request', refEff(policy, 'directPush.mode') === 'pr-only', false)];
  } else if (q.action === 'force-push') {
    gates = [refGate('non_fast_forward', refEff(policy, 'forcePush.mode') === 'blocked', false)];
  } else if (q.action === 'delete') {
    gates = [refGate('deletion', refEff(policy, 'deletion.mode') === 'blocked', false)];
  } else {
    const pr = q.pr;
    const requiredCount = reviewRequired ? 1 : 0;
    const validApprovals = dismiss ? pr.approvals - pr.staleApprovals : pr.approvals;
    const staleCounted = dismiss ? 0 : pr.staleApprovals;
    gates = [
      refGate('approving_review', reviewRequired, validApprovals >= requiredCount, { validApprovals, staleCounted }),
      refGate('code_owner_review', reviewRequired && codeowners, pr.codeownerApproved === true, { codeownerApproved: pr.codeownerApproved }),
      refGate('required_status_checks', checksRequired, pr.checksPassing === true, { checksPassing: pr.checksPassing }),
      refGate('strict_up_to_date', checksRequired && strict, pr.upToDate === true, { upToDate: pr.upToDate }),
      refGate('conversation_resolution', conversation, pr.unresolvedConversations === 0, { unresolvedConversations: pr.unresolvedConversations }),
    ];
  }
  const blocking = gates.filter((g) => g.required === true && g.passed !== true).map((g) => g.id);
  return { attempt: q, allowed: blocking.length === 0, bypassedBy: null, gates, blocking };
}

// 独立数渲染出的生效顶层规则条数（不调用 renderProtection / enabledRuleCount）
function refRenderedCount(policy) {
  const enabled = {
    deletion: refEff(policy, 'deletion.mode') === 'blocked',
    non_fast_forward: refEff(policy, 'forcePush.mode') === 'blocked',
    pull_request: refEff(policy, 'directPush.mode') === 'pr-only',
    required_status_checks: refEff(policy, 'statusChecks.required') === true,
    required_conversation_resolution: refEff(policy, 'conversation.resolution') === true,
  };
  return REF_TOP_RULES.filter((k) => enabled[k] === true).length;
}

// 独立机制谓词：求值观测是否显示出该规则码声称的那道保护闸被越过
const refGateOf = (r, id) => r.gates.find((g) => g.id === id) ?? null;
const refGateOpen = (r, id) => {
  const g = refGateOf(r, id);
  return g !== null && g.required === false;
};
const refPlainBypass = (r) => r.allowed === true && r.bypassedBy === null;
function refMechanismOk(code, r) {
  switch (code) {
    case 'RP101':
      return refPlainBypass(r) && refGateOpen(r, 'non_fast_forward');
    case 'RP102':
      return refPlainBypass(r) && refGateOpen(r, 'deletion');
    case 'RP103':
      return refPlainBypass(r) && refGateOpen(r, 'pull_request');
    case 'RP104':
      return refPlainBypass(r) && refGateOpen(r, 'approving_review');
    case 'RP105': {
      if (!refPlainBypass(r)) return false;
      const g = refGateOf(r, 'approving_review');
      return g !== null && g.required === true && g.passed === true && g.staleCounted === 1;
    }
    case 'RP106': {
      if (!refPlainBypass(r)) return false;
      const approval = refGateOf(r, 'approving_review');
      return refGateOpen(r, 'code_owner_review') && approval !== null && approval.required === true;
    }
    case 'RP107':
      return refPlainBypass(r) && refGateOpen(r, 'required_status_checks');
    case 'RP108': {
      if (!refPlainBypass(r)) return false;
      const checks = refGateOf(r, 'required_status_checks');
      return refGateOpen(r, 'strict_up_to_date') && checks !== null && checks.required === true;
    }
    case 'RP109':
      return refPlainBypass(r) && refGateOpen(r, 'conversation_resolution');
    case 'RP110':
      return r.allowed === true && r.bypassedBy === 'admin';
    default:
      return false;
  }
}

// 独立推导结构证明义务（顺序与证明层一致：opaque 在前按登记顺序，再 10 条义务）
function refObligations(policy) {
  const opaque = refOpaque(policy);
  const list = opaque.map((n) => ({ id: `OPAQUE-${n}`, status: 'unproven' }));
  const blocked = (id, names) => {
    const l = names.filter((n) => refGet(policy, n) === 'opaque');
    if (l.length === 0) return false;
    list.push({ id, status: 'unproven' });
    return true;
  };
  if (!blocked('P-FORCE-PUSH-BLOCKED', ['forcePush.mode'])) {
    list.push({ id: 'P-FORCE-PUSH-BLOCKED', status: refEff(policy, 'forcePush.mode') === 'blocked' ? 'sound' : 'unsound' });
  }
  if (!blocked('P-DELETION-BLOCKED', ['deletion.mode'])) {
    list.push({ id: 'P-DELETION-BLOCKED', status: refEff(policy, 'deletion.mode') === 'blocked' ? 'sound' : 'unsound' });
  }
  if (!blocked('P-DIRECT-PUSH-BLOCKED', ['directPush.mode'])) {
    list.push({ id: 'P-DIRECT-PUSH-BLOCKED', status: refEff(policy, 'directPush.mode') === 'pr-only' ? 'sound' : 'unsound' });
  }
  if (!blocked('P-APPROVAL-REQUIRED', ['reviews.required'])) {
    list.push({ id: 'P-APPROVAL-REQUIRED', status: refEff(policy, 'reviews.required') === 'enabled' ? 'sound' : 'unsound' });
  }
  if (!blocked('P-STALE-APPROVAL-DISMISSED', ['reviews.required', 'reviews.staleDismissal'])) {
    const req = refEff(policy, 'reviews.required');
    const status = req !== 'enabled' ? 'sound' : refEff(policy, 'reviews.staleDismissal') === 'dismiss' ? 'sound' : 'unsound';
    list.push({ id: 'P-STALE-APPROVAL-DISMISSED', status });
  }
  if (!blocked('P-CODEOWNER-REVIEW-REQUIRED', ['reviews.required', 'reviews.codeowners'])) {
    const req = refEff(policy, 'reviews.required');
    const status = req !== 'enabled' ? 'sound' : refEff(policy, 'reviews.codeowners') === true ? 'sound' : 'unsound';
    list.push({ id: 'P-CODEOWNER-REVIEW-REQUIRED', status });
  }
  if (!blocked('P-STATUS-CHECKS-REQUIRED', ['statusChecks.required'])) {
    list.push({ id: 'P-STATUS-CHECKS-REQUIRED', status: refEff(policy, 'statusChecks.required') === true ? 'sound' : 'unsound' });
  }
  if (!blocked('P-STRICT-UP-TO-DATE', ['statusChecks.required', 'statusChecks.strict'])) {
    const req = refEff(policy, 'statusChecks.required');
    const status = req !== true ? 'sound' : refEff(policy, 'statusChecks.strict') === true ? 'sound' : 'unsound';
    list.push({ id: 'P-STRICT-UP-TO-DATE', status });
  }
  if (!blocked('P-CONVERSATION-RESOLUTION-REQUIRED', ['conversation.resolution'])) {
    list.push({ id: 'P-CONVERSATION-RESOLUTION-REQUIRED', status: refEff(policy, 'conversation.resolution') === true ? 'sound' : 'unsound' });
  }
  if (!blocked('P-ADMIN-BYPASS-DENIED', ['admins.enforced', 'forcePush.mode'])) {
    list.push({ id: 'P-ADMIN-BYPASS-DENIED', status: refEff(policy, 'admins.enforced') === true ? 'sound' : 'unsound' });
  }
  return list;
}
function refProofStatus(obligations) {
  if (obligations.some((o) => o.status === 'unsound')) return 'unsound';
  if (obligations.some((o) => o.status === 'unproven')) return 'unproven';
  return 'sound';
}
function refVerdict(codes) {
  if (codes.some((c) => /^RP10\d$|^RP110$/.test(c))) return 'bypassable';
  if (codes.some((c) => c === 'RP111' || c === 'RP112')) return 'unproven';
  return 'sound';
}

// 独立推导「应出现的见证集合 + 发现码集合」
function refExpected(policy, opts = {}) {
  const resetFn = opts.resetFn ?? refReset;
  const isolateFn = opts.isolateFn ?? refIsolate;
  const evalFn = opts.evalFn ?? refEval;
  const mechanismOk = opts.mechanismOk ?? refMechanismOk;
  const renderedCountFn = opts.renderedCountFn ?? refRenderedCount;
  const opaque = refOpaque(policy);
  const witnesses = [];
  for (const code of REF_WITNESS_CODES) {
    const own = REF_RULES[code].own;
    if (REF_RELEVANT[code].some((n) => refGet(policy, n) === 'opaque')) continue;
    if (!refDeviant(policy, own)) continue;
    const breachOf = (p) => {
      if (refGet(p, own) === 'opaque') return null;
      let r;
      try { r = evalFn(p, REF_PROBES[code]); } catch { return null; }
      return r.allowed === true && mechanismOk(code, r) ? r : null;
    };
    const allowedOf = (p) => {
      if (refGet(p, own) === 'opaque') return false;
      try { return evalFn(p, REF_PROBES[code]).allowed === true; } catch { return false; }
    };
    if (!breachOf(policy)) continue;
    let nec = null;
    if (!allowedOf(resetFn(policy, own))) nec = 'controlled';
    else {
      const iso = isolateFn(policy, own);
      if (refDeviant(iso, own) && breachOf(iso) && !allowedOf(resetFn(iso, own))) nec = 'masked';
    }
    if (!nec) continue;
    const evalPolicy = nec === 'masked' ? isolateFn(policy, own) : policy;
    const fin = breachOf(evalPolicy);
    if (!fin) continue;
    witnesses.push({
      code, kind: REF_RULES[code].kind, rootDial: own, necessity: nec,
      result: fin, renderedRules: renderedCountFn(evalPolicy), config: refConfig(evalPolicy),
    });
  }
  const codes = witnesses.map((w) => w.code);
  if (opaque.length > 0) codes.push('RP111');
  codes.sort((a, b) => REF_ORDER.indexOf(a) - REF_ORDER.indexOf(b));
  return { witnesses, codes, opaque };
}

// ════════════════════════════════════════════════════════════════════
// 工具
// ════════════════════════════════════════════════════════════════════
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v !== null && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
    return out;
  }
  return v;
}
const eq = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

function mkRaw(name, dials = {}) {
  const raw = { schema: 'rulesetproof.policy.v1', name, forcePush: {}, deletion: {}, directPush: {}, reviews: {}, statusChecks: {}, conversation: {}, admins: {} };
  for (const [k, v] of Object.entries(dials)) {
    const [s, kk] = k.split('.');
    raw[s][kk] = Array.isArray(v) ? [...v] : v;
  }
  return raw;
}
function loadFixture(name) {
  return validatePolicy(JSON.parse(readFileSync(join(FIX, name), 'utf8')));
}
const VALID_FIXTURES = readdirSync(FIX).filter((n) => n.endsWith('.json') && !n.startsWith('invalid-')).sort();

// ════════════════════════════════════════════════════════════════════
// A. 语义向量表（手写期望）
// ════════════════════════════════════════════════════════════════════
const PR_OK = { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 };
const PR_BAD = { approvals: 0, staleApprovals: 0, codeownerApproved: false, checksPassing: false, upToDate: false, unresolvedConversations: 1 };
const m = (actor, pr) => ({ actor, action: 'merge', pr: { ...pr } });

const VECTORS = [
  // ── 默认严格策略：contributor 的四种动作全部被对应闸拦截 ──────────────
  {
    name: 'strict-push-contributor', dials: {}, attempt: { actor: 'contributor', action: 'push' },
    expect: { allowed: false, bypassedBy: null, blocking: ['pull_request'], gateIds: ['pull_request'], gates: [{ id: 'pull_request', required: true, passed: false }] },
  },
  {
    name: 'strict-force-push-contributor', dials: {}, attempt: { actor: 'contributor', action: 'force-push' },
    expect: { allowed: false, bypassedBy: null, blocking: ['non_fast_forward'], gateIds: ['non_fast_forward'], gates: [{ id: 'non_fast_forward', required: true, passed: false }] },
  },
  {
    name: 'strict-delete-contributor', dials: {}, attempt: { actor: 'contributor', action: 'delete' },
    expect: { allowed: false, bypassedBy: null, blocking: ['deletion'], gateIds: ['deletion'], gates: [{ id: 'deletion', required: true, passed: false }] },
  },
  // ── 默认严格策略：merge 五道闸逐闸求值 ────────────────────────────
  {
    name: 'strict-merge-ok', dials: {}, attempt: m('contributor', PR_OK),
    expect: {
      allowed: true, bypassedBy: null, blocking: [], gateIds: ['approving_review', 'code_owner_review', 'required_status_checks', 'strict_up_to_date', 'conversation_resolution'],
      gates: [
        { id: 'approving_review', required: true, passed: true, validApprovals: 1, staleCounted: 0 },
        { id: 'code_owner_review', required: true, passed: true, codeownerApproved: true },
        { id: 'required_status_checks', required: true, passed: true, checksPassing: true },
        { id: 'strict_up_to_date', required: true, passed: true, upToDate: true },
        { id: 'conversation_resolution', required: true, passed: true, unresolvedConversations: 0 },
      ],
    },
  },
  {
    name: 'strict-merge-zero-approvals', dials: {}, attempt: m('contributor', { ...PR_OK, approvals: 0 }),
    expect: { allowed: false, bypassedBy: null, blocking: ['approving_review'], gates: [{ id: 'approving_review', required: true, passed: false, validApprovals: 0, staleCounted: 0 }] },
  },
  {
    name: 'strict-merge-stale-only-dismiss', dials: {}, attempt: m('contributor', { ...PR_OK, staleApprovals: 1 }),
    expect: { allowed: false, bypassedBy: null, blocking: ['approving_review'], gates: [{ id: 'approving_review', required: true, passed: false, validApprovals: 0, staleCounted: 0 }] },
  },
  {
    name: 'keep-merge-stale-only', dials: { 'reviews.staleDismissal': 'keep' }, attempt: m('contributor', { ...PR_OK, staleApprovals: 1 }),
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'approving_review', required: true, passed: true, validApprovals: 1, staleCounted: 1 }] },
  },
  {
    name: 'keep-merge-two-approvals-one-stale', dials: { 'reviews.staleDismissal': 'keep' }, attempt: m('contributor', { ...PR_OK, approvals: 2, staleApprovals: 1 }),
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'approving_review', required: true, passed: true, validApprovals: 2, staleCounted: 1 }] },
  },
  {
    name: 'keep-merge-zero-approvals', dials: { 'reviews.staleDismissal': 'keep' }, attempt: m('contributor', { ...PR_OK, approvals: 0 }),
    expect: { allowed: false, bypassedBy: null, blocking: ['approving_review'], gates: [{ id: 'approving_review', required: true, passed: false, validApprovals: 0, staleCounted: 0 }] },
  },
  {
    name: 'strict-merge-no-codeowner', dials: {}, attempt: m('contributor', { ...PR_OK, codeownerApproved: false }),
    expect: { allowed: false, bypassedBy: null, blocking: ['code_owner_review'], gates: [{ id: 'code_owner_review', required: true, passed: false, codeownerApproved: false }] },
  },
  {
    name: 'no-codeowners-merge', dials: { 'reviews.codeowners': false }, attempt: m('contributor', { ...PR_OK, codeownerApproved: false }),
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'code_owner_review', required: false, passed: true, codeownerApproved: false }] },
  },
  {
    name: 'strict-merge-checks-fail', dials: {}, attempt: m('contributor', { ...PR_OK, checksPassing: false }),
    expect: { allowed: false, bypassedBy: null, blocking: ['required_status_checks'], gates: [{ id: 'required_status_checks', required: true, passed: false, checksPassing: false }] },
  },
  {
    name: 'strict-merge-behind', dials: {}, attempt: m('contributor', { ...PR_OK, upToDate: false }),
    expect: { allowed: false, bypassedBy: null, blocking: ['strict_up_to_date'], gates: [{ id: 'strict_up_to_date', required: true, passed: false, upToDate: false }] },
  },
  {
    name: 'strict-merge-unresolved', dials: {}, attempt: m('contributor', { ...PR_OK, unresolvedConversations: 1 }),
    expect: { allowed: false, bypassedBy: null, blocking: ['conversation_resolution'], gates: [{ id: 'conversation_resolution', required: true, passed: false, unresolvedConversations: 1 }] },
  },
  {
    name: 'strict-merge-all-five-block', dials: {}, attempt: m('contributor', PR_BAD),
    expect: {
      allowed: false, bypassedBy: null,
      blocking: ['approving_review', 'code_owner_review', 'required_status_checks', 'strict_up_to_date', 'conversation_resolution'],
      gateIds: ['approving_review', 'code_owner_review', 'required_status_checks', 'strict_up_to_date', 'conversation_resolution'],
      gates: [
        { id: 'approving_review', required: true, passed: false, validApprovals: 0, staleCounted: 0 },
        { id: 'code_owner_review', required: true, passed: false, codeownerApproved: false },
        { id: 'required_status_checks', required: true, passed: false, checksPassing: false },
        { id: 'strict_up_to_date', required: true, passed: false, upToDate: false },
        { id: 'conversation_resolution', required: true, passed: false, unresolvedConversations: 1 },
      ],
    },
  },
  // ── 各 dial 关闭对应闸门 ────────────────────────────────────────
  {
    name: 'no-checks-merge-fail-and-behind', dials: { 'statusChecks.required': false }, attempt: m('contributor', { ...PR_OK, checksPassing: false, upToDate: false }),
    expect: {
      allowed: true, bypassedBy: null, blocking: [],
      gates: [
        { id: 'required_status_checks', required: false, passed: true, checksPassing: false },
        { id: 'strict_up_to_date', required: false, passed: true, upToDate: false },
      ],
    },
  },
  {
    name: 'no-strict-merge-behind', dials: { 'statusChecks.strict': false }, attempt: m('contributor', { ...PR_OK, upToDate: false }),
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'strict_up_to_date', required: false, passed: true, upToDate: false }] },
  },
  {
    name: 'no-conversation-merge-unresolved', dials: { 'conversation.resolution': false }, attempt: m('contributor', { ...PR_OK, unresolvedConversations: 1 }),
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'conversation_resolution', required: false, passed: true, unresolvedConversations: 1 }] },
  },
  {
    name: 'reviews-disabled-merge-zero-approvals', dials: { 'reviews.required': 'disabled' }, attempt: m('contributor', { ...PR_OK, approvals: 0, codeownerApproved: false }),
    expect: {
      allowed: true, bypassedBy: null, blocking: [],
      gates: [
        { id: 'approving_review', required: false, passed: true, validApprovals: 0, staleCounted: 0 },
        { id: 'code_owner_review', required: false, passed: true, codeownerApproved: false },
      ],
    },
  },
  {
    name: 'reviews-disabled-stale-keep-merge-one-stale', dials: { 'reviews.required': 'disabled', 'reviews.staleDismissal': 'keep' }, attempt: m('contributor', { ...PR_OK, staleApprovals: 1 }),
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'approving_review', required: false, passed: true, validApprovals: 1, staleCounted: 1 }] },
  },
  {
    name: 'force-push-allowed', dials: { 'forcePush.mode': 'allowed' }, attempt: { actor: 'contributor', action: 'force-push' },
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'non_fast_forward', required: false, passed: true }] },
  },
  {
    name: 'deletion-allowed', dials: { 'deletion.mode': 'allowed' }, attempt: { actor: 'contributor', action: 'delete' },
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'deletion', required: false, passed: true }] },
  },
  {
    name: 'direct-push-allowed', dials: { 'directPush.mode': 'allowed' }, attempt: { actor: 'contributor', action: 'push' },
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'pull_request', required: false, passed: true }] },
  },
  // ── 管理员豁免 ────────────────────────────────────────────────
  {
    name: 'admin-force-push-enforced', dials: {}, attempt: { actor: 'admin', action: 'force-push' },
    expect: { allowed: false, bypassedBy: null, blocking: ['non_fast_forward'], gateIds: ['non_fast_forward'], gates: [{ id: 'non_fast_forward', required: true, passed: false }] },
  },
  {
    name: 'admin-merge-zero-approvals-enforced', dials: {}, attempt: m('admin', { ...PR_OK, approvals: 0 }),
    expect: { allowed: false, bypassedBy: null, blocking: ['approving_review'], gates: [{ id: 'approving_review', required: true, passed: false, validApprovals: 0, staleCounted: 0 }] },
  },
  {
    name: 'admin-force-push-allowed-with-enforced', dials: { 'forcePush.mode': 'allowed' }, attempt: { actor: 'admin', action: 'force-push' },
    expect: { allowed: true, bypassedBy: null, blocking: [], gates: [{ id: 'non_fast_forward', required: false, passed: true }] },
  },
  {
    name: 'admin-force-push-bypass', dials: { 'admins.enforced': false }, attempt: { actor: 'admin', action: 'force-push' },
    expect: { allowed: true, bypassedBy: 'admin', blocking: [], gateIds: [], gates: [] },
  },
  {
    name: 'admin-merge-zero-bypass', dials: { 'admins.enforced': false }, attempt: m('admin', PR_BAD),
    expect: { allowed: true, bypassedBy: 'admin', blocking: [], gateIds: [], gates: [] },
  },
  {
    name: 'contributor-force-push-still-gated-when-admins-off', dials: { 'admins.enforced': false }, attempt: { actor: 'contributor', action: 'force-push' },
    expect: { allowed: false, bypassedBy: null, blocking: ['non_fast_forward'], gates: [{ id: 'non_fast_forward', required: true, passed: false }] },
  },
];

function vectorFails(got, exp, attempt) {
  const fails = [];
  if (!eq(got.attempt, attempt)) fails.push(`attempt 归一不一致`);
  if (got.allowed !== exp.allowed) fails.push(`allowed=${got.allowed}（期望 ${exp.allowed}）`);
  if (got.bypassedBy !== exp.bypassedBy) fails.push(`bypassedBy=${JSON.stringify(got.bypassedBy)}（期望 ${JSON.stringify(exp.bypassedBy)}）`);
  if (!eq(got.blocking, exp.blocking)) fails.push(`blocking=${JSON.stringify(got.blocking)}（期望 ${JSON.stringify(exp.blocking)}）`);
  if (exp.gateIds !== undefined && !eq(got.gates.map((g) => g.id), exp.gateIds)) {
    fails.push(`闸序列=${JSON.stringify(got.gates.map((g) => g.id))}（期望 ${JSON.stringify(exp.gateIds)}）`);
  }
  for (const eg of exp.gates ?? []) {
    const gg = got.gates.find((g) => g.id === eg.id);
    if (!gg) { fails.push(`缺闸 ${eg.id}`); continue; }
    for (const k of Object.keys(eg)) {
      if (!eq(gg[k], eg[k])) fails.push(`闸 ${eg.id}.${k}=${JSON.stringify(gg[k])}（期望 ${JSON.stringify(eg[k])}）`);
    }
  }
  return fails;
}

function checkVectors(refFn = refEval) {
  const problems = [];
  let checked = 0;
  for (const v of VECTORS) {
    const policy = validatePolicy(mkRaw(`vec-${v.name}`, v.dials));
    let got;
    try { got = evaluateAttempt(repoFor(), renderProtection(policy), v.attempt); } catch (e) { got = { error: String(e?.message ?? e) }; }
    const fails = got.error ? [`求值器抛错：${got.error}`] : vectorFails(got, v.expect, v.attempt);
    if (fails.length > 0) problems.push(`向量 ${v.name}：${fails.join('；')}`);
    let ref;
    try { ref = refFn(policy, v.attempt); } catch (e) { ref = { error: String(e?.message ?? e) }; }
    if (!eq(got, ref)) problems.push(`向量 ${v.name}：求值器结果与参考实现不一致`);
    checked += 1;
  }
  return { problems, checked };
}

// ════════════════════════════════════════════════════════════════════
// B. 求值网格：1024 份策略 × 两名参与者 × 四种动作 × 10 种 PR 状态
// ════════════════════════════════════════════════════════════════════
const GRID_VALUES = {
  'forcePush.mode': ['blocked', 'allowed'],
  'deletion.mode': ['blocked', 'allowed'],
  'directPush.mode': ['pr-only', 'allowed'],
  'reviews.required': ['enabled', 'disabled'],
  'reviews.staleDismissal': ['dismiss', 'keep'],
  'reviews.codeowners': [true, false],
  'statusChecks.required': [true, false],
  'statusChecks.strict': [true, false],
  'conversation.resolution': [true, false],
  'admins.enforced': [true, false],
};
const GRID_POLICIES = [];
for (let i = 0; i < 1024; i += 1) {
  const dials = {};
  REF_DIALS.forEach((name, bit) => {
    dials[name] = GRID_VALUES[name][(i >> bit) & 1];
  });
  GRID_POLICIES.push(validatePolicy(mkRaw(`grid-${i}`, dials)));
}

const GRID_PRS = [
  { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 },
  { approvals: 0, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 },
  { approvals: 1, staleApprovals: 1, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 },
  { approvals: 2, staleApprovals: 1, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 },
  { approvals: 1, staleApprovals: 0, codeownerApproved: false, checksPassing: true, upToDate: true, unresolvedConversations: 0 },
  { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: false, upToDate: true, unresolvedConversations: 0 },
  { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: false, unresolvedConversations: 0 },
  { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 1 },
  { approvals: 0, staleApprovals: 0, codeownerApproved: false, checksPassing: false, upToDate: false, unresolvedConversations: 1 },
  { approvals: 1, staleApprovals: 1, codeownerApproved: false, checksPassing: false, upToDate: false, unresolvedConversations: 2 },
];

function gridQueries() {
  const out = [];
  for (const actor of ['contributor', 'admin']) {
    for (const action of ['push', 'force-push', 'delete']) out.push({ actor, action });
    for (const pr of GRID_PRS) out.push({ actor, action: 'merge', pr: { ...pr } });
  }
  return out;
}

function checkEvaluator(evalFn = refEval) {
  const problems = [];
  let cells = 0;
  const queries = gridQueries();
  for (const policy of GRID_POLICIES) {
    const protection = renderProtection(policy);
    const repo = repoFor();
    for (const q of queries) {
      cells += 1;
      let got;
      let want;
      try { got = evaluateAttempt(repo, protection, q); } catch (e) { got = { error: String(e?.message ?? e) }; }
      try { want = evalFn(policy, q); } catch (e) { want = { error: String(e?.message ?? e) }; }
      if (!eq(got, want)) {
        problems.push(`策略 ${policy.name} 尝试 ${q.actor} ${q.action}${q.pr ? `（审批 ${q.pr.approvals}，过期 ${q.pr.staleApprovals}，CODEOWNERS ${q.pr.codeownerApproved}，检查 ${q.pr.checksPassing}，同步 ${q.pr.upToDate}，会话 ${q.pr.unresolvedConversations}）` : ''}：求值器与参考实现不一致`);
        if (problems.length > 10) return { problems, cells, queries: queries.length };
      }
    }
  }
  return { problems, cells, queries: queries.length };
}

// ════════════════════════════════════════════════════════════════════
// C. 见证复核（夹具）
// ════════════════════════════════════════════════════════════════════
function checkWitnesses(opts = {}) {
  const problems = [];
  let witnessCount = 0;
  let obCount = 0;
  for (const f of VALID_FIXTURES) {
    const policy = loadFixture(f);
    const audit = auditPolicy(policy);
    const exp = refExpected(policy, opts);
    const gotCodes = audit.findings.map((x) => x.code);
    if (gotCodes.join(',') !== exp.codes.join(',')) {
      problems.push(`${f}：发现码集合 ${JSON.stringify(gotCodes)} ≠ 参考 ${JSON.stringify(exp.codes)}`);
    }
    if (gotCodes.includes('RP112')) problems.push(`${f}：出现两层矛盾 RP112`);
    if (audit.opaqueDials.join(',') !== exp.opaque.join(',')) problems.push(`${f}：opaqueDials 与参考不一致`);

    const obs = refObligations(policy);
    const gotObs = audit.proof.obligations.map((o) => `${o.id}:${o.status}`);
    if (gotObs.join(',') !== obs.map((o) => `${o.id}:${o.status}`).join(',')) {
      problems.push(`${f}：结构证明义务 ${gotObs.join(',')} ≠ 参考 ${obs.map((o) => `${o.id}:${o.status}`).join(',')}`);
    }
    if (audit.proof.status !== refProofStatus(obs)) problems.push(`${f}：结构证明 status=${audit.proof.status} ≠ 参考 ${refProofStatus(obs)}`);
    if (audit.verdict !== refVerdict(exp.codes)) problems.push(`${f}：结论 ${audit.verdict} ≠ 参考 ${refVerdict(exp.codes)}`);
    if (exitCodeForVerdict(audit.verdict) !== REF_EXIT[audit.verdict]) problems.push(`${f}：退出码与结论不符`);
    obCount += 1;

    for (const w of exp.witnesses) {
      const fd = audit.findings.find((x) => x.code === w.code);
      if (!fd) { problems.push(`${f}：缺少发现 ${w.code}`); continue; }
      if (!fd.witness) { problems.push(`${f}/${w.code}：发现缺 witness`); continue; }
      const wi = fd.witness;
      const pairs = [
        ['kind', wi.kind, w.kind],
        ['rootDial', wi.rootDial, w.rootDial],
        ['necessity', wi.necessity, w.necessity],
        ['attempt', wi.attempt, REF_PROBES[w.code]],
        ['allowed', wi.allowed, w.result.allowed],
        ['bypassedBy', wi.bypassedBy, w.result.bypassedBy],
        ['gates', wi.gates, w.result.gates],
        ['blocking', wi.blocking, w.result.blocking],
        ['renderedRules', wi.renderedRules, w.renderedRules],
        ['config', wi.config, w.config],
      ];
      for (const [k, a, b] of pairs) {
        if (!eq(a, b)) problems.push(`${f}/${w.code}：witness.${k}=${JSON.stringify(a)} ≠ 参考 ${JSON.stringify(b)}`);
      }
      if (fd.subject !== w.rootDial) problems.push(`${f}/${w.code}：发现 subject=${fd.subject} ≠ 根因 dial ${w.rootDial}`);
      witnessCount += 1;
    }
    // 与公开 API collectWitnesses / provePolicy 直接对账
    const direct = collectWitnesses(policy);
    if (JSON.stringify(direct) !== JSON.stringify(audit.witnesses)) problems.push(`${f}：collectWitnesses 与 auditPolicy.witnesses 不一致`);
    const pp = provePolicy(policy);
    if (pp.status !== audit.proof.status || JSON.stringify(pp.obligations) !== JSON.stringify(audit.proof.obligations)) {
      problems.push(`${f}：provePolicy 与 auditPolicy.proof 不一致`);
    }
    for (const x of audit.findings) {
      if (x.code === 'RP111' || x.code === 'RP112') {
        if ('witness' in x) problems.push(`${f}/${x.code}：元层发现不应带 witness`);
      } else if (!x.witness) {
        problems.push(`${f}/${x.code}：非元层发现缺少 witness`);
      }
    }
  }
  return { problems, witnessCount, obCount, fixtures: VALID_FIXTURES.length };
}

// ════════════════════════════════════════════════════════════════════
// D. 策略网格不变量
// ════════════════════════════════════════════════════════════════════
function invariantViolations(audit, policy) {
  const out = [];
  const codes = audit.findings.map((x) => x.code);
  const exp = refExpected(policy);
  if (codes.join(',') !== exp.codes.join(',')) out.push(`发现码集合不符：实际 ${JSON.stringify(codes)} 参考 ${JSON.stringify(exp.codes)}`);
  if (codes.includes('RP112')) out.push('出现了 RP112');
  const v = refVerdict(exp.codes);
  if (audit.verdict !== v) out.push(`结论 ${audit.verdict} ≠ 参考 ${v}`);
  if (exitCodeForVerdict(audit.verdict) !== REF_EXIT[v]) out.push('退出码与结论不符');
  const obs = refObligations(policy);
  if (audit.proof.status !== refProofStatus(obs)) out.push(`证明 status=${audit.proof.status} 不符`);
  const gotObs = audit.proof.obligations.map((o) => `${o.id}:${o.status}`).join(',');
  if (gotObs !== obs.map((o) => `${o.id}:${o.status}`).join(',')) out.push('结构证明义务与参考不一致');
  for (const w of exp.witnesses) {
    const fd = audit.findings.find((x) => x.code === w.code);
    if (!fd || !fd.witness) { out.push(`${w.code} 缺见证`); continue; }
    if (fd.witness.necessity !== w.necessity || fd.witness.rootDial !== w.rootDial) out.push(`${w.code} 见证归因/根因不符`);
    if (fd.witness.renderedRules !== w.renderedRules) out.push(`${w.code} renderedRules 不符`);
    if (!eq(fd.witness.config, w.config)) out.push(`${w.code} config 不符`);
  }
  return out;
}
function checkInvariant(auditFn = (policy) => auditPolicy(policy)) {
  const problems = [];
  let checked = 0;
  for (const policy of GRID_POLICIES) {
    checked += 1;
    const audit = auditFn(policy);
    const bad = invariantViolations(audit, policy);
    if (bad.length > 0) {
      problems.push(`策略 ${policy.name} 违反不变量：${bad.join('；')}`);
      if (problems.length > 10) break;
    }
  }
  return { problems, checked };
}

// ════════════════════════════════════════════════════════════════════
// E. 受控实验：证明对账器真的会红（不是只会打印一致的机器）
// ════════════════════════════════════════════════════════════════════
function controlledExperiments() {
  const rows = [];
  const record = (name, fn) => {
    let n = 0;
    let msg = '';
    try {
      const r = fn();
      n = r.problems.length;
      msg = r.problems[0] ?? '';
    } catch (e) {
      n = 1;
      msg = String(e?.message ?? e);
    }
    rows.push({ name, caught: n > 0, n, msg });
  };
  record('参考求值器 allowed 取反 → 语义向量表报红', () => checkVectors((p, q) => {
    const r = refEval(p, q);
    return { ...r, allowed: !r.allowed };
  }));
  record('参考求值器 allowed 取反 → 求值网格报红', () => checkEvaluator((p, q) => {
    const r = refEval(p, q);
    return { ...r, allowed: !r.allowed };
  }));
  record('参考求值器抹掉管理员豁免 → 求值网格报红', () => checkEvaluator((p, q) => {
    const r = refEval(p, q);
    return r.bypassedBy === 'admin' ? { ...r, bypassedBy: null } : r;
  }));
  record('参考求值器漏掉 staleCounted → 语义向量表报红', () => checkVectors((p, q) => {
    const r = refEval(p, q);
    return { ...r, gates: r.gates.map((g) => (g.id === 'approving_review' ? { ...g, staleCounted: 0 } : g)) };
  }));
  record('参考求值器 blocking 少报一道闸 → 语义向量表报红', () => checkVectors((p, q) => {
    const r = refEval(p, q);
    return { ...r, blocking: r.blocking.slice(0, -1) };
  }));
  record('复位函数原样返回（归因造假）→ 见证复核报红', () => checkWitnesses({ resetFn: (p) => p }));
  record('机制谓词恒假 → 见证复核报红', () => checkWitnesses({ mechanismOk: () => false }));
  record('参考求值器恒判拦截 → 见证复核报红', () => checkWitnesses({
    evalFn: (p, q) => {
      const r = refEval(p, q);
      return { ...r, allowed: false };
    },
  }));
  record('生效顶层规则数恒 0 → 见证复核报红', () => checkWitnesses({ renderedCountFn: () => 0 }));
  record('审计结果塞入 RP112 → 网格不变量报红', () => {
    const target = GRID_POLICIES[0];
    const r = auditPolicy(target);
    const fake = {
      ...r,
      findings: [...r.findings, { code: 'RP112', layer: 'meta', severity: 'unproven', title: 'proof-witness-contradiction', subject: 'crosscheck', message: 'x' }],
    };
    return { problems: invariantViolations(fake, target) };
  });
  record('审计结论强改 sound → 网格不变量报红', () => {
    const target = GRID_POLICIES.find((p) => refExpected(p).codes.length > 0) ?? GRID_POLICIES[0];
    const r = auditPolicy(target);
    return { problems: invariantViolations({ ...r, verdict: 'sound' }, target) };
  });
  record('审计发现删一条 → 网格不变量报红', () => {
    const target = GRID_POLICIES.find((p) => refExpected(p).codes.length > 0);
    const r = auditPolicy(target);
    return { problems: invariantViolations({ ...r, findings: r.findings.slice(1) }, target) };
  });
  return rows;
}

// ════════════════════════════════════════════════════════════════════
// 主流程
// ════════════════════════════════════════════════════════════════════
const vec = checkVectors();
const grid = checkEvaluator();
const wit = checkWitnesses();
const inv = checkInvariant();
const ctrl = controlledExperiments();
const ctrlProblems = ctrl.filter((c) => !c.caught).map((c) => `受控实验「${c.name}」未被对账器抓住（problems=${c.n}）`);
const ctrlSilent = ctrl.filter((c) => c.caught && !c.msg).map((c) => `受控实验「${c.name}」没有给出原因`);
const problems = [...vec.problems, ...grid.problems, ...wit.problems, ...inv.problems, ...ctrlProblems, ...ctrlSilent];
const ctrlOk = ctrl.filter((c) => c.caught).length;

if (problems.length === 0) {
  console.log(`语义向量 ${vec.checked}/${VECTORS.length} · 求值网格 ${GRID_POLICIES.length} 策略 × ${grid.queries} 种尝试 = ${grid.cells} 格逐字段一致 · 夹具 ${wit.fixtures} 份：结构证明义务 ${wit.obCount} 份独立重算一致、见证 ${wit.witnessCount} 条参考重放 + 机制谓词 + 受控归因全部成立 · 网格不变量 ${inv.checked} 份策略无 RP112 · 受控实验 ${ctrlOk}/${ctrl.length} 项全部报红`);
  console.log('退出码 0');
  process.exitCode = 0;
} else {
  for (const p of problems.slice(0, 30)) console.log(`问题 ${p}`);
  if (problems.length > 30) console.log(`…… 另有 ${problems.length - 30} 条`);
  console.log(`问题 ${problems.length} 条`);
  console.log('退出码 1');
  process.exitCode = 1;
}
