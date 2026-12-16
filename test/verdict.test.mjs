import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VERSION, ERR_USAGE, ERR_POLICY, ERR_MANIFEST, ERR_SCENARIO, UsageError, PolicyError, ManifestError, ScenarioError,
  VERDICTS, EXIT_CODES, effectOfSeverity, verdictFromFindings, exitCodeForVerdict, combineProofStatuses,
  RULES, RULES_BY_CODE, RULE_ORDER, BREACH_CODES, WITNESS_KINDS, LAYERS, LAYER_LABELS, SEVERITIES, DECIDING_SEVERITIES, finding,
} from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('规则表：12 条规则码按 RP101..RP112 登记，层级与严重度合法', () => {
  assert.equal(RULES.length, 12);
  assert.deepEqual(RULES.map((r) => r.code), ['RP101', 'RP102', 'RP103', 'RP104', 'RP105', 'RP106', 'RP107', 'RP108', 'RP109', 'RP110', 'RP111', 'RP112']);
  const expect = {
    RP101: ['history', 'critical'], RP102: ['history', 'critical'], RP103: ['access', 'critical'],
    RP104: ['review', 'critical'], RP105: ['review', 'error'], RP106: ['review', 'error'],
    RP107: ['checks', 'error'], RP108: ['checks', 'error'], RP109: ['merge', 'error'],
    RP110: ['bypass', 'critical'], RP111: ['meta', 'unproven'], RP112: ['meta', 'unproven'],
  };
  for (const r of RULES) {
    assert.deepEqual([r.layer, r.severity], expect[r.code], r.code);
    assert.ok(SEVERITIES.includes(r.severity), r.code);
    assert.equal(typeof r.title, 'string');
    assert.ok(r.title.length > 0 && r.title === r.title.toLowerCase());
    assert.equal(typeof r.summary, 'string');
    assert.ok(r.summary.length > 0);
  }
  // 需要夹具触发的规则码恰好是 RP101..RP111（RP112 只由变异 / 注入触发）
  assert.deepEqual(RULES.filter((r) => r.witness === 'fixture').map((r) => r.code), ['RP101', 'RP102', 'RP103', 'RP104', 'RP105', 'RP106', 'RP107', 'RP108', 'RP109', 'RP110', 'RP111']);
  assert.deepEqual(RULES.filter((r) => r.witness === 'mutation').map((r) => r.code), ['RP112']);
  assert.deepEqual(RULES.filter((r) => r.breach === true).map((r) => r.code), ['RP101', 'RP102', 'RP103', 'RP104', 'RP105', 'RP106', 'RP107', 'RP108', 'RP109', 'RP110']);
  assert.deepEqual([...RULES_BY_CODE.keys()], RULES.map((r) => r.code));
  assert.deepEqual([...RULE_ORDER.entries()], RULES.map((r, i) => [r.code, i]));
});

test('规则表：层级分布（history/access/review/checks/merge/bypass/meta）与 meta 只放弃权', () => {
  assert.deepEqual(LAYERS, ['history', 'access', 'review', 'checks', 'merge', 'bypass', 'meta']);
  assert.deepEqual(DECIDING_SEVERITIES, ['critical', 'error', 'unproven']);
  const byLayer = {};
  for (const r of RULES) (byLayer[r.layer] ??= []).push(r.code);
  assert.deepEqual(byLayer, {
    history: ['RP101', 'RP102'],
    access: ['RP103'],
    review: ['RP104', 'RP105', 'RP106'],
    checks: ['RP107', 'RP108'],
    merge: ['RP109'],
    bypass: ['RP110'],
    meta: ['RP111', 'RP112'],
  });
  for (const r of RULES.filter((x) => x.layer === 'meta')) {
    assert.equal(r.severity, 'unproven');
    assert.equal(r.breach, false);
    assert.equal(r.witnessKind, null);
  }
});

test('规则表：BREACH_CODES 只含会改变结论且 breach=true 的规则码', () => {
  assert.ok(BREACH_CODES instanceof Set);
  assert.deepEqual([...BREACH_CODES].sort(), ['RP101', 'RP102', 'RP103', 'RP104', 'RP105', 'RP106', 'RP107', 'RP108', 'RP109', 'RP110']);
  for (const r of RULES) {
    assert.equal(BREACH_CODES.has(r.code), r.breach === true && (r.severity === 'critical' || r.severity === 'error'), r.code);
  }
});

test('规则表：WITNESS_KINDS 与带 witnessKind 的规则一一对应且无重复', () => {
  assert.equal(WITNESS_KINDS.length, 10);
  assert.equal(new Set(WITNESS_KINDS).size, 10);
  const kinds = RULES.filter((r) => r.witnessKind !== null).map((r) => r.witnessKind);
  assert.deepEqual(kinds, WITNESS_KINDS);
  assert.equal(RULES.filter((r) => r.witnessKind !== null).length, 10);
  for (const r of RULES.filter((x) => x.witnessKind)) assert.equal(r.witness, 'fixture', r.code);
});

test('规则表：LAYER_LABELS 覆盖每个层级且含中文说明', () => {
  assert.deepEqual(Object.keys(LAYER_LABELS), LAYERS);
  const expect = {
    history: '历史与删除层 —— 强推改写历史与删除受保护分支',
    access: '直达层 —— 不经 PR 直接推送到受保护分支',
    review: '审查层 —— 审批、过期审批与 CODEOWNERS 审查',
    checks: '状态检查层 —— 必需状态检查与严格 up-to-date',
    merge: '合并条件层 —— 未解决会话是否阻断合并',
    bypass: '豁免层 —— 管理员是否绕过全部分支保护',
    meta: '元层 —— 模型外行为或两层证据矛盾时弃权',
  };
  for (const layer of LAYERS) {
    assert.equal(LAYER_LABELS[layer], expect[layer]);
    assert.match(LAYER_LABELS[layer], /^[^ ]+ —— .+$/);
  }
});

test('finding：未登记的规则码抛错', () => {
  assert.throws(() => finding('RP999', 'x', 'y'), /未登记的规则码：RP999/);
  assert.throws(() => finding('rp101', 'x', 'y'), /未登记的规则码：rp101/);
  assert.throws(() => finding(undefined, 'x', 'y'), /未登记的规则码/);
});

test('finding：带 witness 才出现 witness 键，字段与规则表一致', () => {
  const a = finding('RP105', 'reviews.staleDismissal', '说明');
  assert.deepEqual(a, { code: 'RP105', layer: 'review', severity: 'error', title: 'stale-approval-kept', subject: 'reviews.staleDismissal', message: '说明' });
  assert.equal('witness' in a, false);
  const w = { kind: 'stale-approval-kept', rootDial: 'reviews.staleDismissal' };
  const b = finding('RP105', 'reviews.staleDismissal', '说明', w);
  assert.equal(b.witness, w);
  assert.deepEqual(Object.keys(b), ['code', 'layer', 'severity', 'title', 'subject', 'message', 'witness']);
  const meta = finding('RP111', 'policy', '策略声明了模型外行为：admins.enforced');
  assert.equal(meta.severity, 'unproven');
  assert.equal('witness' in meta, false);
});

test('verdict：effectOfSeverity 映射（critical/error→bypassable，unproven→unproven，warning→null）', () => {
  assert.equal(effectOfSeverity('critical'), VERDICTS.BYPASSABLE);
  assert.equal(effectOfSeverity('error'), VERDICTS.BYPASSABLE);
  assert.equal(effectOfSeverity('unproven'), VERDICTS.UNPROVEN);
  assert.equal(effectOfSeverity('warning'), null);
  assert.equal(effectOfSeverity('info'), null);
  assert.equal(effectOfSeverity(undefined), null);
});

test('verdict：verdictFromFindings 优先级 bypassable > unproven > sound', () => {
  assert.equal(verdictFromFindings([]), 'sound');
  assert.equal(verdictFromFindings([{ severity: 'warning' }]), 'sound');
  assert.equal(verdictFromFindings([{ severity: 'unproven' }]), 'unproven');
  assert.equal(verdictFromFindings([{ severity: 'unproven' }, { severity: 'unproven' }]), 'unproven');
  assert.equal(verdictFromFindings([{ severity: 'error' }]), 'bypassable');
  assert.equal(verdictFromFindings([{ severity: 'critical' }]), 'bypassable');
  assert.equal(verdictFromFindings([{ severity: 'unproven' }, { severity: 'error' }]), 'bypassable');
  assert.equal(verdictFromFindings([{ severity: 'error' }, { severity: 'unproven' }]), 'bypassable');
  assert.equal(verdictFromFindings([{ severity: 'warning' }, { severity: 'unproven' }, { severity: 'critical' }, { severity: 'warning' }]), 'bypassable');
});

test('verdict：exitCodeForVerdict 与未知结论回落 2', () => {
  assert.equal(exitCodeForVerdict('sound'), 0);
  assert.equal(exitCodeForVerdict('bypassable'), 1);
  assert.equal(exitCodeForVerdict('unproven'), 3);
  assert.equal(exitCodeForVerdict('bogus'), 2);
  assert.equal(exitCodeForVerdict(undefined), 2);
  assert.deepEqual(EXIT_CODES, { SOUND: 0, BYPASSABLE: 1, USAGE: 2, UNPROVEN: 3 });
  assert.deepEqual(VERDICTS, { SOUND: 'sound', BYPASSABLE: 'bypassable', UNPROVEN: 'unproven' });
});

test('verdict：combineProofStatuses 合成顺序 unsound > unproven > sound', () => {
  assert.equal(combineProofStatuses([]), 'sound');
  assert.equal(combineProofStatuses(['sound', 'sound']), 'sound');
  assert.equal(combineProofStatuses(['sound', 'unproven']), 'unproven');
  assert.equal(combineProofStatuses(['unproven', 'unsound']), 'unsound');
  assert.equal(combineProofStatuses(['sound', 'unproven', 'unsound']), 'unsound');
  assert.equal(combineProofStatuses(['unsound', 'unproven', 'sound']), 'unsound');
});

test('errors：四类错误的 name 与 code', () => {
  const cases = [
    [new UsageError('m'), 'UsageError', ERR_USAGE, 'ERR_USAGE'],
    [new PolicyError('m'), 'PolicyError', ERR_POLICY, 'ERR_POLICY'],
    [new ManifestError('m'), 'ManifestError', ERR_MANIFEST, 'ERR_MANIFEST'],
    [new ScenarioError('m'), 'ScenarioError', ERR_SCENARIO, 'ERR_SCENARIO'],
  ];
  for (const [e, name, code, codeText] of cases) {
    assert.ok(e instanceof Error);
    assert.equal(e.name, name);
    assert.equal(e.code, code);
    assert.equal(e.code, codeText);
    assert.equal(e.message, 'm');
  }
});

test('version：VERSION 与 package.json 一致', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(VERSION, pkg.version);
  assert.equal(VERSION, '0.1.0');
  assert.equal(pkg.name, 'rulesetproof');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.type, 'module');
});
