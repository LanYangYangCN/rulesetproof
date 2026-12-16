import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePolicy, auditPolicy, PolicyError } from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'examples', 'fixtures');
const ALL = readdirSync(FIX).filter((n) => n.endsWith('.json')).sort();
const VALID = ALL.filter((n) => !n.startsWith('invalid-'));
const INVALID = ALL.filter((n) => n.startsWith('invalid-'));
const rawOf = (name) => JSON.parse(readFileSync(join(FIX, name), 'utf8'));
const auditOf = (name) => auditPolicy(validatePolicy(rawOf(name)));

test('夹具矩阵：37 份夹具 = 21 合法 + 16 非法，文件名与 name 一致', () => {
  assert.equal(ALL.length, 37);
  assert.equal(VALID.length, 21);
  assert.equal(INVALID.length, 16);
  assert.deepEqual(VALID, [
    'dormant-stale-and-codeowner.json', 'dormant-strict-by-checks-off.json', 'masked-admin-by-forcepush.json', 'minimal.json',
    'multi-bypass-all.json', 'multi-bypass.json', 'rp101-force-push-allowed.json', 'rp102-deletion-allowed.json',
    'rp103-direct-push-allowed.json', 'rp104-approval-not-required.json', 'rp105-stale-approval-kept.json',
    'rp106-codeowner-not-required.json', 'rp107-status-checks-not-required.json', 'rp108-strict-up-to-date-off.json',
    'rp109-conversation-resolution-off.json', 'rp110-admin-bypass.json', 'rp111-opaque-admins.json',
    'rp111-opaque-multi.json', 'rp111-opaque-reviews.json', 'sound-strict.json', 'unsafe-plus-opaque.json',
  ]);
  for (const f of VALID) {
    const raw = rawOf(f);
    assert.equal(raw.schema, 'rulesetproof.policy.v1', f);
    assert.equal(raw.name, f.replace(/\.json$/, ''), f);
    const text = readFileSync(join(FIX, f), 'utf8');
    assert.ok(text.endsWith('\n'), f);
    assert.ok(!text.endsWith('\n\n'), f);
  }
  for (const f of INVALID) {
    assert.ok(!VALID.includes(f), f);
    assert.match(f, /^invalid-[a-z0-9-]+\.json$/);
  }
  // 两份严格 / 最小合法夹具都是 sound，0 见证 0 发现
  for (const f of ['minimal.json', 'sound-strict.json']) {
    const res = auditOf(f);
    assert.equal(res.verdict, 'sound', f);
    assert.equal(res.proof.status, 'sound', f);
    assert.deepEqual(res.findings, [], f);
    assert.deepEqual(res.witnesses, [], f);
    assert.deepEqual(res.opaqueDials, [], f);
    assert.equal(res.proof.obligations.length, 10, f);
    assert.deepEqual(res.proof.obligations.map((o) => o.status), Array(10).fill('sound'), f);
  }
});

test('夹具矩阵：单缺陷夹具 rp101..rp110 各自只命中对应规则码', () => {
  const map = [
    ['rp101-force-push-allowed.json', 'RP101', 'forcePush.mode'],
    ['rp102-deletion-allowed.json', 'RP102', 'deletion.mode'],
    ['rp103-direct-push-allowed.json', 'RP103', 'directPush.mode'],
    ['rp104-approval-not-required.json', 'RP104', 'reviews.required'],
    ['rp105-stale-approval-kept.json', 'RP105', 'reviews.staleDismissal'],
    ['rp106-codeowner-not-required.json', 'RP106', 'reviews.codeowners'],
    ['rp107-status-checks-not-required.json', 'RP107', 'statusChecks.required'],
    ['rp108-strict-up-to-date-off.json', 'RP108', 'statusChecks.strict'],
    ['rp109-conversation-resolution-off.json', 'RP109', 'conversation.resolution'],
    ['rp110-admin-bypass.json', 'RP110', 'admins.enforced'],
  ];
  for (const [f, code, rootDial] of map) {
    const res = auditOf(f);
    assert.equal(res.verdict, 'bypassable', f);
    assert.equal(res.proof.status, 'unsound', f);
    assert.deepEqual(res.findings.map((x) => x.code), [code], f);
    assert.deepEqual(res.witnesses.map((w) => w.code), [code], f);
    assert.equal(res.findings[0].subject, rootDial, f);
    assert.equal(res.findings[0].witness.necessity, 'controlled', f);
    assert.deepEqual(res.opaqueDials, [], f);
    const unsoundObs = res.proof.obligations.filter((o) => o.status === 'unsound');
    assert.equal(unsoundObs.length, 1, f);
    assert.equal(res.proof.obligations.filter((o) => o.status === 'unproven').length, 0, f);
  }
});

test('夹具矩阵：multi-bypass / multi-bypass-all 的发现码与必要性分布', () => {
  const a = auditOf('multi-bypass.json');
  assert.equal(a.verdict, 'bypassable');
  assert.deepEqual(a.findings.map((x) => x.code), ['RP102', 'RP103', 'RP104', 'RP107', 'RP109']);
  assert.deepEqual(a.findings.map((x) => x.witness.necessity), Array(5).fill('controlled'));
  const b = auditOf('multi-bypass-all.json');
  assert.equal(b.verdict, 'bypassable');
  assert.deepEqual(b.findings.map((x) => x.code), ['RP101', 'RP102', 'RP103', 'RP104', 'RP107', 'RP109', 'RP110']);
  const nec = Object.fromEntries(b.findings.map((x) => [x.code, x.witness.necessity]));
  assert.deepEqual(nec, { RP101: 'controlled', RP102: 'controlled', RP103: 'controlled', RP104: 'controlled', RP107: 'controlled', RP109: 'controlled', RP110: 'masked' });
  assert.equal(b.witnesses.length, 7);
  assert.equal(b.findings.some((x) => ['RP105', 'RP106', 'RP108'].includes(x.code)), false);
  assert.equal(b.proof.obligations.find((o) => o.id === 'P-STALE-APPROVAL-DISMISSED').status, 'sound');
  assert.equal(b.proof.obligations.find((o) => o.id === 'P-CODEOWNER-REVIEW-REQUIRED').status, 'sound');
  assert.equal(b.proof.obligations.find((o) => o.id === 'P-STRICT-UP-TO-DATE').status, 'sound');
});

test('夹具矩阵：masked-admin-by-forcepush 的 RP101 controlled / RP110 masked', () => {
  const res = auditOf('masked-admin-by-forcepush.json');
  assert.equal(res.verdict, 'bypassable');
  assert.equal(res.proof.status, 'unsound');
  assert.deepEqual(res.findings.map((x) => x.code), ['RP101', 'RP110']);
  assert.deepEqual(res.witnesses.map((w) => w.code), ['RP101', 'RP110']);
  assert.equal(res.witnesses[0].witness.necessity, 'controlled');
  assert.equal(res.witnesses[0].witness.rootDial, 'forcePush.mode');
  assert.equal(res.witnesses[0].witness.renderedRules, 4);
  assert.equal(res.witnesses[0].witness.config['forcePush.mode'], 'allowed');
  assert.equal(res.witnesses[0].witness.config['admins.enforced'], false);
  assert.equal(res.witnesses[1].witness.necessity, 'masked');
  assert.equal(res.witnesses[1].witness.rootDial, 'admins.enforced');
  assert.equal(res.witnesses[1].witness.renderedRules, 5);
  assert.equal(res.witnesses[1].witness.config['forcePush.mode'], 'blocked');
  assert.equal(res.witnesses[1].witness.config['admins.enforced'], false);
  assert.equal(res.witnesses[1].witness.bypassedBy, 'admin');
  assert.deepEqual(res.witnesses[1].witness.gates, []);
  assert.deepEqual(res.proof.obligations.filter((o) => o.status !== 'sound').map((o) => o.id), ['P-FORCE-PUSH-BLOCKED', 'P-ADMIN-BYPASS-DENIED']);
});

test('夹具矩阵：休眠夹具（dormant-*）只命中上游规则码', () => {
  const a = auditOf('dormant-stale-and-codeowner.json');
  assert.equal(a.verdict, 'bypassable');
  assert.equal(a.proof.status, 'unsound');
  assert.deepEqual(a.findings.map((x) => x.code), ['RP104']);
  assert.deepEqual(a.witnesses.map((w) => w.code), ['RP104']);
  assert.equal(a.witnesses[0].witness.necessity, 'controlled');
  assert.equal(a.witnesses[0].witness.rootDial, 'reviews.required');
  assert.equal(a.proof.obligations.find((o) => o.id === 'P-APPROVAL-REQUIRED').status, 'unsound');
  assert.equal(a.proof.obligations.find((o) => o.id === 'P-STALE-APPROVAL-DISMISSED').status, 'sound');
  assert.equal(a.proof.obligations.find((o) => o.id === 'P-CODEOWNER-REVIEW-REQUIRED').status, 'sound');
  assert.equal(a.proof.obligations.filter((o) => o.status !== 'sound').length, 1);
  const b = auditOf('dormant-strict-by-checks-off.json');
  assert.equal(b.verdict, 'bypassable');
  assert.equal(b.proof.status, 'unsound');
  assert.deepEqual(b.findings.map((x) => x.code), ['RP107']);
  assert.deepEqual(b.witnesses.map((w) => w.code), ['RP107']);
  assert.equal(b.witnesses[0].witness.rootDial, 'statusChecks.required');
  assert.equal(b.proof.obligations.find((o) => o.id === 'P-STATUS-CHECKS-REQUIRED').status, 'unsound');
  assert.equal(b.proof.obligations.find((o) => o.id === 'P-STRICT-UP-TO-DATE').status, 'sound');
  assert.equal(b.proof.obligations.filter((o) => o.status !== 'sound').length, 1);
});

test('夹具矩阵：opaque 夹具（rp111-opaque-*）只命中 RP111 且 unproven', () => {
  const cases = [
    ['rp111-opaque-admins.json', ['admins.enforced'], ['OPAQUE-admins.enforced']],
    ['rp111-opaque-reviews.json', ['reviews.required'], ['OPAQUE-reviews.required']],
    ['rp111-opaque-multi.json', ['forcePush.mode', 'statusChecks.required', 'conversation.resolution'], ['OPAQUE-forcePush.mode', 'OPAQUE-statusChecks.required', 'OPAQUE-conversation.resolution']],
  ];
  for (const [f, opaque, obIds] of cases) {
    const res = auditOf(f);
    assert.equal(res.verdict, 'unproven', f);
    assert.equal(res.proof.status, 'unproven', f);
    assert.deepEqual(res.opaqueDials, opaque, f);
    assert.deepEqual(res.findings.map((x) => x.code), ['RP111'], f);
    assert.equal(res.findings[0].message, `策略声明了模型外行为：${opaque.join('、')}`, f);
    assert.equal('witness' in res.findings[0], false, f);
    assert.deepEqual(res.witnesses, [], f);
    assert.deepEqual(res.proof.obligations.slice(0, opaque.length).map((o) => o.id), obIds, f);
    assert.ok(res.proof.obligations.slice(0, opaque.length).every((o) => o.status === 'unproven'), f);
    assert.equal(res.proof.obligations.length, 10 + opaque.length, f);
    assert.equal(res.proof.obligations.filter((o) => o.status === 'unsound').length, 0, f);
  }
});

test('夹具矩阵：unsafe-plus-opaque 结论 bypassable 且发现 RP102/RP111', () => {
  const res = auditOf('unsafe-plus-opaque.json');
  assert.equal(res.verdict, 'bypassable');
  assert.equal(res.proof.status, 'unsound');
  assert.deepEqual(res.findings.map((x) => x.code), ['RP102', 'RP111']);
  assert.deepEqual(res.witnesses.map((w) => w.code), ['RP102']);
  assert.deepEqual(res.opaqueDials, ['forcePush.mode']);
  assert.equal(res.findings[0].subject, 'deletion.mode');
  assert.equal(res.findings[1].subject, 'policy');
  assert.equal(res.findings[1].message, '策略声明了模型外行为：forcePush.mode');
  const obs = Object.fromEntries(res.proof.obligations.map((o) => [o.id, o.status]));
  assert.equal(obs['P-FORCE-PUSH-BLOCKED'], 'unproven');
  assert.equal(obs['P-ADMIN-BYPASS-DENIED'], 'unproven');
  assert.equal(obs['P-DELETION-BLOCKED'], 'unsound');
  assert.equal(obs['P-DIRECT-PUSH-BLOCKED'], 'sound');
});

test('夹具矩阵：非法夹具全部抛 PolicyError（坏 JSON 由 JSON.parse 抛 SyntaxError）', () => {
  const expectMsg = {
    'invalid-bool-type.json': 'admins.enforced 必须是 true / false 或 "opaque"（收到 "yes"）',
    'invalid-enum-value.json': 'forcePush.mode 必须是 blocked / allowed 或 "opaque"（收到 "deny"）',
    'invalid-name-empty.json': 'name 必须是非空字符串',
    'invalid-name-type.json': 'name 必须是非空字符串',
    'invalid-no-schema.json': 'schema 必须是 "rulesetproof.policy.v1"（收到 undefined）',
    'invalid-null.json': '策略必须是 JSON 对象',
    'invalid-opaque-typo.json': 'deletion.mode 必须是 blocked / allowed 或 "opaque"（收到 "opaqe"）',
    'invalid-reviews-unknown-key.json': 'reviews 里不认识的字段：approvals',
    'invalid-root-array.json': '策略必须是 JSON 对象',
    'invalid-schema-type.json': 'schema 必须是 "rulesetproof.policy.v1"（收到 1）',
    'invalid-schema.json': 'schema 必须是 "rulesetproof.policy.v1"（收到 "rulesetproof.policy.v2"）',
    'invalid-section-type.json': 'reviews 必须是 JSON 对象',
    'invalid-section-unknown-key.json': 'forcePush 里不认识的字段：force',
    'invalid-status-unknown-key.json': 'statusChecks 里不认识的字段：contexts',
    'invalid-top-field.json': '策略里不认识的字段：bypass',
  };
  assert.deepEqual(Object.keys(expectMsg).sort(), INVALID.filter((f) => f !== 'invalid-json.json'));
  assert.throws(() => JSON.parse(readFileSync(join(FIX, 'invalid-json.json'), 'utf8')), SyntaxError);
  for (const [f, msg] of Object.entries(expectMsg)) {
    const raw = rawOf(f);
    assert.throws(() => validatePolicy(raw), (e) => e instanceof PolicyError && e.message === msg, f);
  }
});
