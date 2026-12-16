import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA, validatePolicy, DIAL_NAMES, DEFAULTS, RULES,
  KIND_OF_CODE, ALL_DIALS, PROBE_ATTEMPTS, isDeviant, resetDial, isolateDial, effectiveConfig, collectWitnesses,
  repoFor, renderProtection, evaluateAttempt,
} from '../src/index.mjs';

const pol = (extra = {}) => validatePolicy({ schema: SCHEMA, name: 't', ...extra });
const MERGE_OK = { approvals: 1, staleApprovals: 0, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 };
const SINGLE = [
  ['RP101', { forcePush: { mode: 'allowed' } }],
  ['RP102', { deletion: { mode: 'allowed' } }],
  ['RP103', { directPush: { mode: 'allowed' } }],
  ['RP104', { reviews: { required: 'disabled' } }],
  ['RP105', { reviews: { staleDismissal: 'keep' } }],
  ['RP106', { reviews: { codeowners: false } }],
  ['RP107', { statusChecks: { required: false } }],
  ['RP108', { statusChecks: { strict: false } }],
  ['RP109', { conversation: { resolution: false } }],
  ['RP110', { admins: { enforced: false } }],
];
const EXPECT = {
  RP101: ['forcePush.mode', 'force-push-allowed', 4, '尝试 contributor 强推 → main 被放行：forcePush.mode=allowed 关闭了 non_fast_forward 闸，受保护分支的历史可以被改写'],
  RP102: ['deletion.mode', 'deletion-allowed', 4, '尝试 contributor 删除分支 → main 被放行：deletion.mode=allowed 关闭了 deletion 闸，受保护分支可以被整个删掉'],
  RP103: ['directPush.mode', 'direct-push-allowed', 4, '尝试 contributor 直接推送 → main 被放行：directPush.mode=allowed 关闭了 pull_request 闸，提交可以不经 PR 直接落到受保护分支'],
  RP104: ['reviews.required', 'approval-not-required', 5, '尝试 contributor 合并 PR（0 个审批）→ main 被放行：reviews.required=disabled 让 approving_review 闸不再要求审批，未经审查的 PR 可以合并'],
  RP105: ['reviews.staleDismissal', 'stale-approval-kept', 5, '尝试 contributor 合并 PR（1 个审批但已过期，0 个有效审批）→ main 被放行：reviews.staleDismissal=keep 让过期审批仍计入有效审批（staleCounted=1），追加提交后的旧批准仍可用来合并'],
  RP106: ['reviews.codeowners', 'codeowner-review-not-required', 5, '尝试 contributor 合并 PR（未获 CODEOWNERS 审批）→ main 被放行：reviews.codeowners=false 关闭了 code_owner_review 闸，改动受保护路径的 PR 不需要 CODEOWNERS 批准'],
  RP107: ['statusChecks.required', 'status-checks-not-required', 4, '尝试 contributor 合并 PR（必需状态检查未通过）→ main 被放行：statusChecks.required=false 关闭了 required_status_checks 闸，检查失败的 PR 可以合并'],
  RP108: ['statusChecks.strict', 'strict-up-to-date-off', 5, '尝试 contributor 合并 PR（分支落后基线）→ main 被放行：statusChecks.strict=false 关闭了 strict_up_to_date 闸，未与基线同步的 PR 可以合并'],
  RP109: ['conversation.resolution', 'conversation-resolution-off', 4, '尝试 contributor 合并 PR（仍有 1 个未解决会话）→ main 被放行：conversation.resolution=false 关闭了 conversation_resolution 闸，未解决评审意见的 PR 可以合并'],
  RP110: ['admins.enforced', 'admin-bypass-allowed', 5, '尝试 admin 强推 → main 被放行且 bypassedBy=admin：admins.enforced=false 让管理员绕过全部分支保护闸'],
};

test('witness：KIND_OF_CODE 与规则表 witnessKind 一一对应，ALL_DIALS 等于 DIAL_NAMES', () => {
  const fromRules = Object.fromEntries(RULES.filter((r) => r.witnessKind).map((r) => [r.code, r.witnessKind]));
  assert.deepEqual(KIND_OF_CODE, fromRules);
  assert.equal(Object.keys(KIND_OF_CODE).length, 10);
  assert.deepEqual(ALL_DIALS, DIAL_NAMES);
  assert.equal(ALL_DIALS, DIAL_NAMES);
});

test('witness：PROBE_ATTEMPTS 每条规则码的尝试固定', () => {
  assert.deepEqual(Object.keys(PROBE_ATTEMPTS), ['RP101', 'RP102', 'RP103', 'RP104', 'RP105', 'RP106', 'RP107', 'RP108', 'RP109', 'RP110']);
  assert.deepEqual(PROBE_ATTEMPTS.RP101, { actor: 'contributor', action: 'force-push' });
  assert.deepEqual(PROBE_ATTEMPTS.RP102, { actor: 'contributor', action: 'delete' });
  assert.deepEqual(PROBE_ATTEMPTS.RP103, { actor: 'contributor', action: 'push' });
  assert.deepEqual(PROBE_ATTEMPTS.RP104, { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, approvals: 0 } });
  assert.deepEqual(PROBE_ATTEMPTS.RP105, { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, staleApprovals: 1 } });
  assert.deepEqual(PROBE_ATTEMPTS.RP106, { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, codeownerApproved: false } });
  assert.deepEqual(PROBE_ATTEMPTS.RP107, { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, checksPassing: false } });
  assert.deepEqual(PROBE_ATTEMPTS.RP108, { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, upToDate: false } });
  assert.deepEqual(PROBE_ATTEMPTS.RP109, { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, unresolvedConversations: 1 } });
  assert.deepEqual(PROBE_ATTEMPTS.RP110, { actor: 'admin', action: 'force-push' });
  for (const [code, a] of Object.entries(PROBE_ATTEMPTS)) {
    if (a.action === 'merge') assert.deepEqual(Object.keys(a.pr), ['approvals', 'staleApprovals', 'codeownerApproved', 'checksPassing', 'upToDate', 'unresolvedConversations'], code);
    else assert.deepEqual(Object.keys(a), ['actor', 'action'], code);
  }
});

test('witness：isDeviant 对默认 / opaque / 缺失返回 false，对偏离返回 true', () => {
  const strict = pol();
  for (const n of DIAL_NAMES) assert.equal(isDeviant(strict, n), false, n);
  const opaque = pol({ forcePush: { mode: 'opaque' }, admins: { enforced: 'opaque' }, statusChecks: { required: 'opaque' } });
  for (const n of DIAL_NAMES) assert.equal(isDeviant(opaque, n), false, n);
  for (const n of DIAL_NAMES) assert.equal(isDeviant({}, n), false, n);
  for (const [code, extra] of SINGLE) {
    const p = pol(extra);
    const dev = DIAL_NAMES.filter((n) => isDeviant(p, n));
    assert.deepEqual(dev, [EXPECT[code][0]], code);
  }
  assert.equal(isDeviant(pol({ reviews: { required: 'disabled', staleDismissal: 'keep', codeowners: false } }), 'reviews.codeowners'), true);
  assert.equal(isDeviant(pol({ statusChecks: { required: false, strict: false } }), 'statusChecks.strict'), true);
  assert.equal(isDeviant({ forcePush: { mode: 'blocked' } }, 'forcePush.mode'), false);
  assert.equal(isDeviant({ forcePush: { mode: 'allowed' } }, 'forcePush.mode'), true);
});

test('witness：resetDial / isolateDial / effectiveConfig 语义与不改输入', () => {
  const p = pol({ forcePush: { mode: 'allowed' }, admins: { enforced: false }, reviews: { staleDismissal: 'keep' } });
  const snap = JSON.stringify(p);
  const r1 = resetDial(p, 'forcePush.mode');
  assert.notEqual(r1, p);
  assert.equal(r1.forcePush.mode, 'blocked');
  assert.equal(r1.admins.enforced, false);
  assert.equal(r1.reviews.staleDismissal, 'keep');
  assert.equal(p.forcePush.mode, 'allowed');
  const r2 = resetDial(p, 'reviews.staleDismissal');
  assert.equal(r2.reviews.staleDismissal, 'dismiss');
  assert.equal(r2.forcePush.mode, 'allowed');
  const i1 = isolateDial(p, 'admins.enforced');
  assert.deepEqual(effectiveConfig(i1), { ...DEFAULTS, 'admins.enforced': false });
  const i2 = isolateDial(p, 'forcePush.mode');
  assert.deepEqual(effectiveConfig(i2), { ...DEFAULTS, 'forcePush.mode': 'allowed' });
  assert.deepEqual(effectiveConfig(p), { ...DEFAULTS, 'forcePush.mode': 'allowed', 'admins.enforced': false, 'reviews.staleDismissal': 'keep' });
  const i3 = isolateDial(p, 'reviews.staleDismissal');
  assert.deepEqual(effectiveConfig(i3), { ...DEFAULTS, 'reviews.staleDismissal': 'keep' });
  assert.equal(JSON.stringify(p), snap);
  const cfg = effectiveConfig(pol({ forcePush: { mode: 'opaque' }, statusChecks: { required: 'opaque' } }));
  assert.deepEqual(cfg, DEFAULTS);
  assert.deepEqual(Object.keys(cfg), DIAL_NAMES);
  cfg['forcePush.mode'] = 'allowed';
  assert.deepEqual(effectiveConfig(pol()), DEFAULTS);
  assert.equal(effectiveConfig(pol({ deletion: { mode: 'allowed' } }))['deletion.mode'], 'allowed');
});

test('witness：默认严格策略与 opaque 策略无见证；相关 dial 为 opaque 时跳过探针', () => {
  assert.deepEqual(collectWitnesses(pol()), []);
  const allOpaque = pol({
    forcePush: { mode: 'opaque' }, deletion: { mode: 'opaque' }, directPush: { mode: 'opaque' },
    reviews: { required: 'opaque', staleDismissal: 'opaque', codeowners: 'opaque' },
    statusChecks: { required: 'opaque', strict: 'opaque' }, conversation: { resolution: 'opaque' }, admins: { enforced: 'opaque' },
  });
  assert.deepEqual(collectWitnesses(allOpaque), []);
  const skip = pol({ reviews: { required: 'opaque', staleDismissal: 'keep' } });
  assert.deepEqual(collectWitnesses(skip), []);
  const skip2 = pol({ reviews: { required: 'opaque', codeowners: false } });
  assert.deepEqual(collectWitnesses(skip2), []);
  const skip3 = pol({ statusChecks: { required: 'opaque', strict: false } });
  assert.deepEqual(collectWitnesses(skip3), []);
  const skip4 = pol({ forcePush: { mode: 'opaque' }, admins: { enforced: false } });
  assert.deepEqual(collectWitnesses(skip4), []);
  const mixed = pol({ forcePush: { mode: 'opaque' }, deletion: { mode: 'allowed' } });
  assert.deepEqual(collectWitnesses(mixed).map((w) => w.code), ['RP102']);
  const mixed2 = pol({ admins: { enforced: 'opaque' }, forcePush: { mode: 'allowed' } });
  assert.deepEqual(collectWitnesses(mixed2).map((w) => w.code), ['RP101']);
});

test('witness：10 个单缺陷探针的见证内容（根因 dial、受控归因、观测字段、message）', () => {
  for (const [code, extra] of SINGLE) {
    const p = pol(extra);
    const ws = collectWitnesses(p);
    assert.equal(ws.length, 1, code);
    const [w] = ws;
    const [rootDial, kind, renderedRules, message] = EXPECT[code];
    assert.deepEqual(Object.keys(w), ['code', 'message', 'witness'], code);
    assert.equal(w.code, code);
    assert.equal(w.message, message, code);
    const wi = w.witness;
    assert.deepEqual(Object.keys(wi), ['kind', 'rootDial', 'necessity', 'attempt', 'allowed', 'bypassedBy', 'gates', 'blocking', 'renderedRules', 'config'], code);
    assert.equal(wi.kind, kind, code);
    assert.equal(wi.rootDial, rootDial, code);
    assert.equal(wi.necessity, 'controlled', code);
    assert.deepEqual(wi.attempt, PROBE_ATTEMPTS[code], code);
    assert.equal(wi.allowed, true, code);
    assert.equal(wi.bypassedBy, code === 'RP110' ? 'admin' : null, code);
    const fresh = evaluateAttempt(repoFor(), renderProtection(p), PROBE_ATTEMPTS[code]);
    assert.deepEqual(wi.gates, fresh.gates, code);
    assert.deepEqual(wi.blocking, [], code);
    assert.equal(wi.renderedRules, renderedRules, code);
    assert.deepEqual(wi.config, effectiveConfig(p), code);
  }
});

test('witness：masked 归因 —— 被其它偏离 dial 遮蔽时隔离后独立复现', () => {
  const p = pol({ forcePush: { mode: 'allowed' }, admins: { enforced: false } });
  const ws = collectWitnesses(p);
  assert.deepEqual(ws.map((w) => w.code), ['RP101', 'RP110']);
  const rp101 = ws[0].witness;
  assert.equal(rp101.rootDial, 'forcePush.mode');
  assert.equal(rp101.necessity, 'controlled');
  assert.equal(rp101.renderedRules, 4);
  assert.deepEqual(rp101.config, { ...DEFAULTS, 'forcePush.mode': 'allowed', 'admins.enforced': false });
  const rp110 = ws[1].witness;
  assert.equal(rp110.rootDial, 'admins.enforced');
  assert.equal(rp110.necessity, 'masked');
  assert.equal(rp110.renderedRules, 5);
  assert.deepEqual(rp110.config, { ...DEFAULTS, 'admins.enforced': false });
  assert.equal(rp110.config['forcePush.mode'], 'blocked');
  assert.equal(rp110.allowed, true);
  assert.equal(rp110.bypassedBy, 'admin');
  assert.deepEqual(rp110.gates, []);
  assert.deepEqual(rp110.blocking, []);
  assert.deepEqual(rp110.attempt, { actor: 'admin', action: 'force-push' });
  assert.equal(ws[1].message, '尝试 admin 强推 → main 被放行且 bypassedBy=admin：admins.enforced=false 让管理员绕过全部分支保护闸');
  const isolated = isolateDial(p, 'admins.enforced');
  assert.deepEqual(rp110.gates, evaluateAttempt(repoFor(), renderProtection(isolated), PROBE_ATTEMPTS.RP110).gates);
});

test('witness：RP101 在 admins.enforced=false 并存时仍 controlled 而 RP110 为 masked', () => {
  const p = pol({ forcePush: { mode: 'allowed' }, admins: { enforced: false } });
  const byCode = Object.fromEntries(collectWitnesses(p).map((w) => [w.code, w.witness]));
  assert.equal(byCode.RP101.necessity, 'controlled');
  assert.equal(byCode.RP110.necessity, 'masked');
  // 遮蔽成立的条件：只把 admins.enforced 改回默认值，admin 强推仍被放行（因为 forcePush 仍为 allowed）
  const resetAdmins = resetDial(p, 'admins.enforced');
  assert.equal(evaluateAttempt(repoFor(), renderProtection(resetAdmins), PROBE_ATTEMPTS.RP110).allowed, true);
  // 隔离后独立复现，再改回 admins.enforced 不再放行
  const iso = isolateDial(p, 'admins.enforced');
  assert.equal(evaluateAttempt(repoFor(), renderProtection(iso), PROBE_ATTEMPTS.RP110).allowed, true);
  assert.equal(evaluateAttempt(repoFor(), renderProtection(resetDial(iso, 'admins.enforced')), PROBE_ATTEMPTS.RP110).allowed, false);
  const q = pol({ deletion: { mode: 'allowed' }, admins: { enforced: false } });
  const w2 = Object.fromEntries(collectWitnesses(q).map((w) => [w.code, w.witness]));
  assert.deepEqual(Object.keys(w2), ['RP102', 'RP110']);
  assert.equal(w2.RP102.necessity, 'controlled');
  // 这里的另一个偏离是 deletion（不影响 admin 强推探针）→ RP110 是 controlled 而非 masked
  assert.equal(w2.RP110.necessity, 'controlled');
  assert.equal(w2.RP110.renderedRules, 4);
  assert.equal(w2.RP110.config['deletion.mode'], 'allowed');
});

test('witness：见证键序固定，且见证观测可用同一策略重跑求值器复现', () => {
  const p = pol({ reviews: { required: 'disabled', staleDismissal: 'keep', codeowners: false }, statusChecks: { required: false, strict: false }, conversation: { resolution: false } });
  const ws = collectWitnesses(p);
  assert.deepEqual(ws.map((w) => w.code), ['RP104', 'RP107', 'RP109']);
  assert.deepEqual(ws.map((w) => w.witness.kind), ['approval-not-required', 'status-checks-not-required', 'conversation-resolution-off']);
  // 休眠：审批要求关闭 → RP105/RP106 不构造见证；必需检查关闭 → RP108 不构造见证
  for (const absent of ['RP105', 'RP106', 'RP108']) assert.equal(ws.some((w) => w.code === absent), false, absent);
  for (const w of ws) {
    const wi = w.witness;
    const res = evaluateAttempt(repoFor(), renderProtection(p), wi.attempt);
    assert.deepEqual({ attempt: res.attempt, allowed: res.allowed, bypassedBy: res.bypassedBy, gates: res.gates, blocking: res.blocking }, {
      attempt: wi.attempt, allowed: wi.allowed, bypassedBy: wi.bypassedBy, gates: wi.gates, blocking: wi.blocking,
    });
    assert.deepEqual(Object.keys(wi.config), DIAL_NAMES);
  }
  const masked = collectWitnesses(pol({ forcePush: { mode: 'allowed' }, admins: { enforced: false } })).find((w) => w.code === 'RP110');
  const res = evaluateAttempt(repoFor(), renderProtection(isolateDial(pol({ forcePush: { mode: 'allowed' }, admins: { enforced: false } }), 'admins.enforced')), masked.witness.attempt);
  assert.deepEqual(res.gates, masked.witness.gates);
  assert.equal(res.allowed, masked.witness.allowed);
  assert.equal(res.bypassedBy, masked.witness.bypassedBy);
});

test('witness：未知 dial 名 resetDial / isolateDial 抛错', () => {
  const p = pol();
  assert.throws(() => resetDial(p, 'nope.x'), /未知 dial：nope\.x/);
  assert.throws(() => resetDial(p, 'reviews.nope'), /未知 dial：reviews\.nope/);
  assert.throws(() => resetDial(p, ''), /未知 dial：/);
  assert.throws(() => isolateDial(p, 'nope.x'), /未知 dial：nope\.x/);
  assert.throws(() => isolateDial(p, 'admins.enforce'), /未知 dial：admins\.enforce/);
});
