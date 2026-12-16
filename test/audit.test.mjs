import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA, validatePolicy, auditPolicy, crossCheck, collectWitnesses, provePolicy,
  OBLIGATION_CODES, CODE_TO_OBLIGATION, RULES, RULES_BY_CODE, RULE_ORDER, verdictFromFindings, exitCodeForVerdict, EXIT_CODES,
} from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'examples', 'fixtures');
const pol = (extra = {}) => validatePolicy({ schema: SCHEMA, name: 't', ...extra });
const load = (name) => validatePolicy(JSON.parse(readFileSync(join(FIX, name), 'utf8')));
const VALID = readdirSync(FIX).filter((n) => n.endsWith('.json') && !n.startsWith('invalid-')).sort();
const SINGLE = [
  ['RP101', { forcePush: { mode: 'allowed' } }, 'forcePush.mode'],
  ['RP102', { deletion: { mode: 'allowed' } }, 'deletion.mode'],
  ['RP103', { directPush: { mode: 'allowed' } }, 'directPush.mode'],
  ['RP104', { reviews: { required: 'disabled' } }, 'reviews.required'],
  ['RP105', { reviews: { staleDismissal: 'keep' } }, 'reviews.staleDismissal'],
  ['RP106', { reviews: { codeowners: false } }, 'reviews.codeowners'],
  ['RP107', { statusChecks: { required: false } }, 'statusChecks.required'],
  ['RP108', { statusChecks: { strict: false } }, 'statusChecks.strict'],
  ['RP109', { conversation: { resolution: false } }, 'conversation.resolution'],
  ['RP110', { admins: { enforced: false } }, 'admins.enforced'],
];

test('audit：OBLIGATION_CODES 与 CODE_TO_OBLIGATION 覆盖 10 条义务与 10 条规则码', () => {
  assert.deepEqual(Object.keys(OBLIGATION_CODES), [
    'P-FORCE-PUSH-BLOCKED', 'P-DELETION-BLOCKED', 'P-DIRECT-PUSH-BLOCKED', 'P-APPROVAL-REQUIRED', 'P-STALE-APPROVAL-DISMISSED',
    'P-CODEOWNER-REVIEW-REQUIRED', 'P-STATUS-CHECKS-REQUIRED', 'P-STRICT-UP-TO-DATE', 'P-CONVERSATION-RESOLUTION-REQUIRED', 'P-ADMIN-BYPASS-DENIED',
  ]);
  assert.deepEqual(Object.values(OBLIGATION_CODES).flat(), ['RP101', 'RP102', 'RP103', 'RP104', 'RP105', 'RP106', 'RP107', 'RP108', 'RP109', 'RP110']);
  assert.equal(Object.keys(CODE_TO_OBLIGATION).length, 10);
  for (const [obligation, codes] of Object.entries(OBLIGATION_CODES)) {
    assert.equal(codes.length, 1);
    assert.equal(CODE_TO_OBLIGATION[codes[0]], obligation);
  }
  assert.deepEqual(Object.keys(CODE_TO_OBLIGATION), ['RP101', 'RP102', 'RP103', 'RP104', 'RP105', 'RP106', 'RP107', 'RP108', 'RP109', 'RP110']);
});

test('audit：默认严格策略 —— sound，键序固定，0 见证 0 发现', () => {
  const res = auditPolicy(pol());
  assert.deepEqual(Object.keys(res), ['policy', 'proof', 'witnesses', 'findings', 'opaqueDials', 'verdict']);
  assert.deepEqual(Object.keys(res.proof), ['status', 'obligations']);
  assert.equal(res.policy, 't');
  assert.equal(res.verdict, 'sound');
  assert.equal(res.proof.status, 'sound');
  assert.equal(res.proof.obligations.length, 10);
  assert.deepEqual(res.witnesses, []);
  assert.deepEqual(res.findings, []);
  assert.deepEqual(res.opaqueDials, []);
  assert.equal(exitCodeForVerdict(res.verdict), EXIT_CODES.SOUND);
});

test('audit：单缺陷策略 —— bypassable，发现与见证一一对应，subject 等于根因 dial', () => {
  for (const [code, extra, rootDial] of SINGLE) {
    const p = pol(extra);
    const res = auditPolicy(p);
    assert.equal(res.verdict, 'bypassable', code);
    assert.equal(res.proof.status, 'unsound', code);
    assert.deepEqual(res.opaqueDials, [], code);
    assert.equal(res.witnesses.length, 1, code);
    assert.equal(res.findings.length, 1, code);
    const [f] = res.findings;
    assert.deepEqual(Object.keys(f), ['code', 'layer', 'severity', 'title', 'subject', 'message', 'witness'], code);
    assert.equal(f.code, code);
    assert.equal(f.subject, rootDial, code);
    assert.equal(f.layer, RULES_BY_CODE.get(code).layer);
    assert.equal(f.severity, RULES_BY_CODE.get(code).severity);
    assert.equal(f.title, RULES_BY_CODE.get(code).title);
    assert.equal(f.message, res.witnesses[0].message);
    assert.equal(f.witness, res.witnesses[0].witness);
    assert.equal(f.witness.rootDial, rootDial);
    assert.equal(f.witness.necessity, 'controlled');
    assert.equal(exitCodeForVerdict(res.verdict), EXIT_CODES.BYPASSABLE);
  }
});

test('audit：multi-bypass —— 5 条发现按规则表顺序排列，全部 controlled', () => {
  const res = auditPolicy(load('multi-bypass.json'));
  assert.equal(res.verdict, 'bypassable');
  assert.equal(res.proof.status, 'unsound');
  assert.deepEqual(res.findings.map((f) => f.code), ['RP102', 'RP103', 'RP104', 'RP107', 'RP109']);
  assert.deepEqual(res.witnesses.map((w) => w.code), ['RP102', 'RP103', 'RP104', 'RP107', 'RP109']);
  for (const f of res.findings) {
    assert.equal(f.witness.necessity, 'controlled', f.code);
    assert.equal(f.subject, f.witness.rootDial, f.code);
    assert.equal(f.witness.allowed, true, f.code);
    assert.equal(f.witness.bypassedBy, null, f.code);
  }
  assert.deepEqual(res.findings.map((f) => f.subject), ['deletion.mode', 'directPush.mode', 'reviews.required', 'statusChecks.required', 'conversation.resolution']);
  assert.deepEqual(res.opaqueDials, []);
});

test('audit：multi-bypass-all —— 7 条发现，RP110 masked 其余 controlled，RP105/106/108 休眠', () => {
  const res = auditPolicy(load('multi-bypass-all.json'));
  assert.equal(res.verdict, 'bypassable');
  assert.equal(res.proof.status, 'unsound');
  assert.deepEqual(res.findings.map((f) => f.code), ['RP101', 'RP102', 'RP103', 'RP104', 'RP107', 'RP109', 'RP110']);
  const nec = Object.fromEntries(res.findings.map((f) => [f.code, f.witness.necessity]));
  assert.deepEqual(nec, {
    RP101: 'controlled', RP102: 'controlled', RP103: 'controlled', RP104: 'controlled',
    RP107: 'controlled', RP109: 'controlled', RP110: 'masked',
  });
  const rp110 = res.findings.find((f) => f.code === 'RP110').witness;
  assert.equal(rp110.rootDial, 'admins.enforced');
  assert.equal(rp110.bypassedBy, 'admin');
  assert.deepEqual(rp110.gates, []);
  assert.equal(rp110.renderedRules, 5);
  assert.deepEqual(rp110.config, {
    'forcePush.mode': 'blocked', 'deletion.mode': 'blocked', 'directPush.mode': 'pr-only',
    'reviews.required': 'enabled', 'reviews.staleDismissal': 'dismiss', 'reviews.codeowners': true,
    'statusChecks.required': true, 'statusChecks.strict': true, 'conversation.resolution': true, 'admins.enforced': false,
  });
  const byCode = Object.fromEntries(res.findings.map((f) => [f.code, f.witness]));
  assert.equal(byCode.RP101.renderedRules, 0);
  assert.equal(byCode.RP101.config['deletion.mode'], 'allowed');
  assert.equal(byCode.RP104.renderedRules, 0);
  assert.deepEqual(res.proof.obligations.filter((o) => o.status !== 'sound').map((o) => o.id), [
    'P-FORCE-PUSH-BLOCKED', 'P-DELETION-BLOCKED', 'P-DIRECT-PUSH-BLOCKED', 'P-APPROVAL-REQUIRED', 'P-STATUS-CHECKS-REQUIRED',
    'P-CONVERSATION-RESOLUTION-REQUIRED', 'P-ADMIN-BYPASS-DENIED',
  ]);
});

test('audit：opaque 策略 —— 仅 RP111，无见证，message 列出全部 opaque dial，结论 unproven', () => {
  const a = auditPolicy(load('rp111-opaque-admins.json'));
  assert.equal(a.verdict, 'unproven');
  assert.equal(a.proof.status, 'unproven');
  assert.deepEqual(a.opaqueDials, ['admins.enforced']);
  assert.deepEqual(a.witnesses, []);
  assert.equal(a.findings.length, 1);
  assert.deepEqual(a.findings[0], {
    code: 'RP111', layer: 'meta', severity: 'unproven', title: 'opaque-dial', subject: 'policy',
    message: '策略声明了模型外行为：admins.enforced',
  });
  assert.equal('witness' in a.findings[0], false);
  assert.equal(exitCodeForVerdict(a.verdict), EXIT_CODES.UNPROVEN);
  const m = auditPolicy(load('rp111-opaque-multi.json'));
  assert.equal(m.verdict, 'unproven');
  assert.deepEqual(m.opaqueDials, ['forcePush.mode', 'statusChecks.required', 'conversation.resolution']);
  assert.deepEqual(m.findings.map((f) => f.code), ['RP111']);
  assert.equal(m.findings[0].message, '策略声明了模型外行为：forcePush.mode、statusChecks.required、conversation.resolution');
  const r = auditPolicy(load('rp111-opaque-reviews.json'));
  assert.equal(r.verdict, 'unproven');
  assert.equal(r.findings[0].message, '策略声明了模型外行为：reviews.required');
  assert.deepEqual(r.opaqueDials, ['reviews.required']);
  assert.deepEqual(r.witnesses, []);
});

test('audit：opaque 与真实缺陷并存 —— bypassable（unsound 优先），发现排序 RP102/RP111', () => {
  const res = auditPolicy(load('unsafe-plus-opaque.json'));
  assert.equal(res.verdict, 'bypassable');
  assert.equal(res.proof.status, 'unsound');
  assert.deepEqual(res.opaqueDials, ['forcePush.mode']);
  assert.deepEqual(res.findings.map((f) => f.code), ['RP102', 'RP111']);
  assert.deepEqual(res.witnesses.map((w) => w.code), ['RP102']);
  assert.equal(res.findings[0].subject, 'deletion.mode');
  assert.equal(res.findings[1].subject, 'policy');
  assert.equal(res.findings[1].message, '策略声明了模型外行为：forcePush.mode');
  assert.equal('witness' in res.findings[1], false);
  assert.equal(exitCodeForVerdict(res.verdict), EXIT_CODES.BYPASSABLE);
  // 结论优先级：bypassable 盖过 unproven
  assert.equal(verdictFromFindings(res.findings), 'bypassable');
});

test('audit：crossCheck 四条判据各自触发并给出矛盾说明', () => {
  const soundProof = provePolicy(pol());
  const w = (code, kind, rootDial = 'forcePush.mode') => ({ code, message: 'm', witness: { kind, rootDial, necessity: 'controlled' } });
  // ① 证明 unsound 但造不出见证
  const p1 = { status: 'unsound', obligations: soundProof.obligations.map((o) => (o.id === 'P-FORCE-PUSH-BLOCKED' ? { ...o, status: 'unsound' } : o)) };
  assert.equal(crossCheck(p1, [], []), '结构证明判定 P-FORCE-PUSH-BLOCKED 不成立（应发 RP101 之一），但见证搜索未构造出任何复现：两层证据矛盾');
  // ② 见证复现了违规但证明判定 sound
  assert.equal(crossCheck(soundProof, [w('RP101', 'force-push-allowed')], []), '见证搜索复现了违规（RP101），但结构证明判定 sound：两层证据矛盾');
  // ③ 发现没有对应见证 / 见证形态不一致
  assert.equal(crossCheck(soundProof, [], [{ code: 'RP105', layer: 'review', severity: 'error', title: 'stale-approval-kept', subject: 'reviews.staleDismissal', message: 'm' }]),
    'RP105 被判为缺陷（stale-approval-kept），但见证搜索未构造出任何复现');
  const p4 = { status: 'unsound', obligations: soundProof.obligations.map((o) => (o.id === 'P-FORCE-PUSH-BLOCKED' ? { ...o, status: 'unsound' } : o)) };
  assert.equal(crossCheck(p4, [w('RP101', 'deletion-allowed')], [{ code: 'RP101', layer: 'history', severity: 'critical', title: 'force-push-allowed', subject: 'forcePush.mode', message: 'm' }]),
    'RP101（force-push-allowed）要求 force-push-allowed 形态的见证，实际只有 deletion-allowed：两层证据形态不一致');
  // ④ 见证复现但对应义务不是 unsound（无 unsound 义务、status 为 unproven，避开判据①②）
  const p5 = { status: 'unproven', obligations: soundProof.obligations };
  assert.equal(crossCheck(p5, [w('RP101', 'force-push-allowed')], [{ code: 'RP101', layer: 'history', severity: 'critical', title: 'force-push-allowed', subject: 'forcePush.mode', message: 'm' }]),
    '见证搜索复现了 RP101，但结构证明对应义务 P-FORCE-PUSH-BLOCKED 判定 sound：两层证据矛盾');
  // 一致时返回 null；元层发现不需要见证
  const p6 = { status: 'unsound', obligations: soundProof.obligations.map((o) => (o.id === 'P-FORCE-PUSH-BLOCKED' ? { ...o, status: 'unsound' } : o)) };
  assert.equal(crossCheck(p6, [w('RP101', 'force-push-allowed')], [{ code: 'RP101', layer: 'history', severity: 'critical', title: 'force-push-allowed', subject: 'forcePush.mode', message: 'm' }]), null);
  assert.equal(crossCheck(soundProof, [], [{ code: 'RP111', layer: 'meta', severity: 'unproven', title: 'opaque-dial', subject: 'policy', message: 'm' }]), null);
  assert.equal(crossCheck(soundProof, [], []), null);
});

test('audit：两层证据一致性 —— 所有合法夹具 crossCheck 为 null，无 RP112，发现与见证不矛盾', () => {
  assert.equal(VALID.length, 21);
  for (const f of VALID) {
    const p = load(f);
    const res = auditPolicy(p);
    assert.equal(crossCheck(res.proof, res.witnesses, res.findings), null, f);
    assert.equal(res.findings.some((x) => x.code === 'RP112'), false, f);
    const witnessCodes = res.witnesses.map((w) => w.code);
    const breachCodes = res.findings.filter((x) => x.code !== 'RP111' && x.code !== 'RP112').map((x) => x.code);
    assert.deepEqual(breachCodes, witnessCodes, f);
    for (const x of res.findings) {
      if (x.code === 'RP111' || x.code === 'RP112') {
        assert.equal('witness' in x, false, `${f}/${x.code}`);
      } else {
        assert.ok(x.witness, `${f}/${x.code}`);
        assert.equal(x.witness.kind, RULES_BY_CODE.get(x.code).witnessKind, `${f}/${x.code}`);
        assert.equal(x.subject, x.witness.rootDial, `${f}/${x.code}`);
        assert.equal(x.witness.allowed, true, `${f}/${x.code}`);
      }
    }
    assert.deepEqual(res.findings.map((x) => x.code), [...res.findings.map((x) => x.code)].sort((a, b) => RULE_ORDER.get(a) - RULE_ORDER.get(b)), f);
    assert.equal(res.verdict, verdictFromFindings(res.findings), f);
    assert.equal(res.verdict, res.findings.length === 0 ? 'sound' : res.findings.some((x) => x.severity === 'critical' || x.severity === 'error') ? 'bypassable' : 'unproven', f);
    const expectExit = { sound: 0, bypassable: 1, unproven: 3 }[res.verdict];
    assert.equal(exitCodeForVerdict(res.verdict), expectExit, f);
    assert.deepEqual(res.witnesses, collectWitnesses(p), f);
    const pp = provePolicy(p);
    assert.equal(res.proof.status, pp.status, f);
    assert.deepEqual(res.proof.obligations, pp.obligations, f);
    assert.deepEqual(res.opaqueDials, pp.opaqueDials, f);
    if (res.opaqueDials.length > 0) {
      assert.ok(res.findings.some((x) => x.code === 'RP111'), f);
    } else {
      assert.equal(res.findings.some((x) => x.code === 'RP111'), false, f);
    }
    assert.equal(RULES.filter((r) => r.code === 'RP112').length, 1);
  }
});
