import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../src/index.mjs';
import {
  USAGE, parseArgs, loadPolicy, run, renderRules, renderExplain, renderText, auditPolicy,
  RULES, RULES_BY_CODE, UsageError, PolicyError, validatePolicy, SCHEMA,
} from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'examples', 'fixtures');
const BIN = join(ROOT, 'bin', 'rulesetproof.mjs');
const ex = (name) => join(FIX, name);
const cleanEnv = () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
};
const bin = (args) => spawnSync(process.execPath, [BIN, ...args], { cwd: ROOT, encoding: 'utf8', env: cleanEnv(), maxBuffer: 16 * 1024 * 1024 });

test('cli：USAGE 文本契约（用法 / 退出码 / schema / opaque 说明）', () => {
  const L = USAGE.split('\n');
  assert.equal(L[0], 'rulesetproof — 审一份「GitHub 分支保护 / repository ruleset 策略」声明');
  assert.ok(L.includes('用法：'));
  assert.ok(L.includes('  rulesetproof audit <policy.json> [--format text|json|markdown] [--verbose] [--quiet]'));
  assert.ok(L.includes('  rulesetproof explain <规则码>          # 解释某条规则码的含义与判据'));
  assert.ok(L.includes('  rulesetproof rules [--format text|json|markdown]'));
  assert.ok(L.includes('  rulesetproof --version | --help'));
  assert.ok(L.includes('退出码：'));
  assert.ok(L.includes('  0  健全（sound）        未发现被放行、却越过所声称保护闸的尝试'));
  assert.ok(L.includes('  1  可绕过（bypassable） 至少一次具体推送 / 删除 / 合并尝试被放行，却越过了强推 / 删除 / PR 要求 / 审批 / CODEOWNERS / 状态检查 / 严格最新 / 会话解决 / 管理员豁免闸'));
  assert.ok(L.includes('  3  未决（unproven）     存在 opaque dial 或两层证据矛盾'));
  assert.ok(L.includes('  2  用法错误             参数 / 策略结构不合法'));
  assert.ok(L.includes('策略 schema（rulesetproof.policy.v1）：'));
  assert.ok(L.includes('    "schema": "rulesetproof.policy.v1",'));
  assert.ok(L.includes('    "name": "main-guard",'));
  assert.ok(L.includes('    "admins": { "enforced": true }'));
  assert.ok(L.includes('任一 dial 都可写成 "opaque" —— 表示该处行为不在模型内，策略将被判 unproven。'));
  assert.ok(L.includes('默认值是一份严格策略：forcePush.mode=blocked / deletion.mode=blocked / directPush.mode=pr-only /'));
  assert.ok(L.includes('reviews.required=enabled / reviews.staleDismissal=dismiss / reviews.codeowners=true /'));
  assert.ok(L.includes('statusChecks.required=true / statusChecks.strict=true / conversation.resolution=true / admins.enforced=true。'));
  assert.ok(L.at(-1).endsWith('admins.enforced=true。'));
  assert.equal(USAGE.endsWith('\n'), false);
});

test('cli：parseArgs 解析子命令、位置参数与选项', () => {
  assert.deepEqual(parseArgs([]), { command: null, file: null, format: 'text', verbose: false, quiet: false, code: null, help: false, version: false });
  assert.deepEqual(parseArgs(['audit', 'a.json']), { command: 'audit', file: 'a.json', format: 'text', verbose: false, quiet: false, code: null, help: false, version: false });
  assert.equal(parseArgs(['audit', 'a.json', '--format', 'json']).format, 'json');
  assert.equal(parseArgs(['audit', 'a.json', '--format=json']).format, 'json');
  assert.equal(parseArgs(['audit', 'a.json', '--format', 'markdown']).format, 'markdown');
  assert.equal(parseArgs(['audit', 'a.json', '--format', 'md']).format, 'md');
  assert.equal(parseArgs(['--format=md', 'audit', 'a.json']).format, 'md');
  assert.equal(parseArgs(['--format', 'json', 'audit', 'a.json']).format, 'json');
  const v = parseArgs(['audit', 'a.json', '--verbose', '--quiet']);
  assert.equal(v.verbose, true);
  assert.equal(v.quiet, true);
  assert.equal(parseArgs(['audit', 'a.json', '-q']).quiet, true);
  assert.equal(parseArgs(['-h']).help, true);
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['--version']).version, true);
  assert.equal(parseArgs(['explain', 'rp105']).code, 'rp105');
  assert.equal(parseArgs(['explain']).code, null);
  const r = parseArgs(['rules', '--format', 'json']);
  assert.equal(r.command, 'rules');
  assert.equal(r.format, 'json');
  assert.equal(parseArgs(['audit', 'a.json', 'extra']).file, 'a.json');
  assert.equal(parseArgs(['audit', '--verbose', 'a.json']).file, 'a.json');
  assert.equal(parseArgs(['audit', '--format', 'json', 'a.json']).file, 'a.json');
  assert.equal(parseArgs(['explain', '--format', 'json', 'RP105']).code, 'RP105');
});

test('cli：parseArgs 拒绝未知选项、非法 format、缺值', () => {
  assert.throws(() => parseArgs(['audit', 'a.json', '--bogus']), (e) => e instanceof UsageError && e.message === '不认识的选项：--bogus');
  assert.throws(() => parseArgs(['-x']), (e) => e instanceof UsageError && e.message === '不认识的选项：-x');
  assert.throws(() => parseArgs(['rules', '--bogus']), /不认识的选项：--bogus/);
  assert.throws(() => parseArgs(['--format', 'xml']), (e) => e instanceof UsageError && e.message === '--format 不支持 "xml"');
  assert.throws(() => parseArgs(['--format=xml']), /--format 不支持 "xml"/);
  assert.throws(() => parseArgs(['audit', 'a.json', '--format', 'yaml']), /--format 不支持 "yaml"/);
  assert.throws(() => parseArgs(['audit', 'a.json', '--format']), (e) => e instanceof UsageError && e.message === '--format 需要一个值（text / json / markdown）');
  assert.throws(() => parseArgs(['audit', 'a.json', '--format=']), /--format 不支持 ""/);
  for (const fn of [() => parseArgs(['--bogus']), () => parseArgs(['--format', 'xml']), () => parseArgs(['--format'])]) {
    try {
      fn();
      assert.fail('应当抛错');
    } catch (e) {
      assert.equal(e.name, 'UsageError');
      assert.equal(e.code, 'ERR_USAGE');
    }
  }
});

test('cli：loadPolicy 读文件、缺路径 / 读不到 / 坏 JSON / 非法策略的错误类型', () => {
  assert.throws(() => loadPolicy(null), (e) => e instanceof UsageError && e.message === '缺少策略文件路径：rulesetproof audit <policy.json>');
  assert.throws(() => loadPolicy(undefined), /缺少策略文件路径/);
  assert.throws(() => loadPolicy(ex('no-such-file.json')), (e) => e instanceof UsageError && e.message.startsWith('读不到策略文件 ') && e.message.includes('no-such-file.json'));
  assert.throws(() => loadPolicy(ex('invalid-json.json')), (e) => e instanceof PolicyError && e.message.startsWith('策略文件不是合法 JSON：'));
  assert.throws(() => loadPolicy(ex('invalid-schema.json')), (e) => e instanceof PolicyError && e.message === 'schema 必须是 "rulesetproof.policy.v1"（收到 "rulesetproof.policy.v2"）');
  assert.throws(() => loadPolicy(ex('invalid-null.json')), (e) => e instanceof PolicyError && e.message === '策略必须是 JSON 对象');
  const a = loadPolicy(ex('minimal.json'));
  assert.equal(a.name, 'minimal');
  assert.equal(a.forcePush.mode, 'blocked');
  assert.deepEqual(a, validatePolicy({ schema: SCHEMA, name: 'minimal' }));
  assert.equal(loadPolicy(ex('sound-strict.json')).name, 'sound-strict');
  assert.equal(loadPolicy(ex('rp111-opaque-multi.json')).opaqueDials, undefined);
  assert.equal(loadPolicy(ex('rp111-opaque-multi.json')).forcePush.mode, 'opaque');
});

test('cli：run 基础命令 —— --version / --help / 无子命令', () => {
  assert.deepEqual(run(['--version']), { stdout: 'rulesetproof 0.1.0', exitCode: 0 });
  assert.deepEqual(run(['--help']), { stdout: USAGE, exitCode: 0 });
  assert.deepEqual(run(['-h']), { stdout: USAGE, exitCode: 0 });
  assert.deepEqual(run([]), { stdout: USAGE, exitCode: 2 });
  assert.deepEqual(run(['--verbose']), { stdout: USAGE, exitCode: 2 });
  assert.deepEqual(run(['--version', 'audit']), { stdout: 'rulesetproof 0.1.0', exitCode: 0 });
  assert.deepEqual(run(['--help', 'frobnicate']), { stdout: USAGE, exitCode: 0 });
  assert.throws(() => run(['frobnicate']), (e) => e instanceof UsageError && e.message === '不认识的子命令：frobnicate');
  try {
    run(['FROB']);
    assert.fail('应当抛错');
  } catch (e) {
    assert.equal(e instanceof UsageError, true);
    assert.equal(e.code, 'ERR_USAGE');
  }
});

test('cli：run audit 的 text / json / markdown 与退出码', () => {
  const sound = run(['audit', ex('sound-strict.json')]);
  assert.equal(sound.exitCode, 0);
  assert.equal(sound.stdout, renderText(auditPolicy(loadPolicy(ex('sound-strict.json')))));
  assert.ok(sound.stdout.endsWith('\n退出码：0'));
  const bad = run(['audit', ex('rp101-force-push-allowed.json')]);
  assert.equal(bad.exitCode, 1);
  assert.ok(bad.stdout.includes('结论：✘ bypassable'));
  assert.ok(bad.stdout.endsWith('\n退出码：1'));
  const un = run(['audit', ex('rp111-opaque-admins.json')]);
  assert.equal(un.exitCode, 3);
  assert.ok(un.stdout.includes('结论：？ unproven'));
  assert.ok(un.stdout.endsWith('\n退出码：3'));
  const json = run(['audit', ex('rp101-force-push-allowed.json'), '--format', 'json']);
  assert.equal(json.exitCode, 1);
  assert.equal(JSON.parse(json.stdout).schema, 'rulesetproof.report.v1');
  assert.equal(JSON.parse(json.stdout).exitCode, 1);
  const jsonEq = run(['audit', ex('rp101-force-push-allowed.json'), '--format=json']);
  assert.equal(jsonEq.stdout, json.stdout);
  const md = run(['audit', ex('rp101-force-push-allowed.json'), '--format', 'markdown']);
  assert.equal(md.exitCode, 1);
  assert.ok(md.stdout.startsWith('# GitHub 分支保护 / Ruleset 策略审计 — rp101-force-push-allowed\n'));
  assert.ok(md.stdout.includes('**结论：bypassable**（结构证明 unsound，见证 1 条，发现 1 条）'));
  assert.ok(md.stdout.includes('## 可复现尝试见证'));
  assert.equal(md.stdout.includes('退出码：'), false);
  assert.equal(md.stdout.endsWith('\n'), true);
  assert.equal(run(['audit', ex('rp101-force-push-allowed.json'), '--format', 'md']).stdout, md.stdout);
  const verbose = run(['audit', ex('rp101-force-push-allowed.json'), '--verbose']);
  assert.equal(verbose.exitCode, 1);
  assert.ok(verbose.stdout.includes('── 结构证明义务（10）'));
  assert.ok(verbose.stdout.includes('      见证类型：force-push-allowed'));
  assert.ok(verbose.stdout.endsWith('\n退出码：1'));
  assert.throws(() => run(['audit', ex('invalid-schema.json')]), PolicyError);
  assert.throws(() => run(['audit', ex('invalid-json.json')]), PolicyError);
  assert.throws(() => run(['audit']), UsageError);
  assert.throws(() => run(['audit', ex('rp101-force-push-allowed.json'), '--bogus']), UsageError);
});

test('cli：run audit --quiet 只留结论行与退出码行', () => {
  assert.deepEqual(run(['audit', ex('rp101-force-push-allowed.json'), '--quiet']), { stdout: '结论：bypassable\n退出码：1', exitCode: 1 });
  assert.deepEqual(run(['audit', ex('sound-strict.json'), '--quiet']), { stdout: '结论：sound\n退出码：0', exitCode: 0 });
  assert.deepEqual(run(['audit', ex('rp111-opaque-admins.json'), '-q']), { stdout: '结论：unproven\n退出码：3', exitCode: 3 });
  assert.deepEqual(run(['audit', ex('multi-bypass-all.json'), '-q']), { stdout: '结论：bypassable\n退出码：1', exitCode: 1 });
  // --quiet 优先于 --verbose：只折叠成两行，但退出码行始终可见
  assert.deepEqual(run(['audit', ex('rp101-force-push-allowed.json'), '--quiet', '--verbose']), { stdout: '结论：bypassable\n退出码：1', exitCode: 1 });
  assert.equal(run(['audit', ex('rp101-force-push-allowed.json'), '--quiet']).stdout.split('\n').length, 2);
});

test('cli：run rules 的 text 与 json / markdown', () => {
  const r = run(['rules']);
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, renderRules(RULES));
  assert.ok(r.stdout.startsWith('规则码总表（按层级）\n\n── history ──\n'));
  assert.ok(r.stdout.includes('  RP101 [critical] force-push-allowed\n      ' + RULES_BY_CODE.get('RP101').summary));
  assert.ok(r.stdout.includes('  RP112 [unproven] proof-witness-contradiction\n      ' + RULES_BY_CODE.get('RP112').summary));
  assert.ok(r.stdout.endsWith('\n共 12 条规则码。'));
  const j = run(['rules', '--format', 'json']);
  assert.equal(j.exitCode, 0);
  const arr = JSON.parse(j.stdout);
  assert.equal(arr.length, 12);
  assert.deepEqual(Object.keys(arr[0]), ['code', 'layer', 'severity', 'title', 'summary', 'breach', 'witnessKind']);
  assert.deepEqual(arr[0], {
    code: 'RP101', layer: 'history', severity: 'critical', title: 'force-push-allowed', summary: RULES_BY_CODE.get('RP101').summary, breach: true, witnessKind: 'force-push-allowed',
  });
  assert.equal(arr[11].code, 'RP112');
  assert.equal(arr[11].witnessKind, null);
  assert.equal(arr[11].breach, false);
  assert.deepEqual(arr.map((x) => x.code), RULES.map((x) => x.code));
  assert.equal(run(['rules', '--format', 'markdown']).stdout, j.stdout);
  assert.equal(run(['rules', '--format=md']).stdout, j.stdout);
  assert.throws(() => run(['rules', '--bogus']), UsageError);
});

test('cli：run explain 大小写归一、缺码与未知码', () => {
  const a = run(['explain', 'RP105']);
  assert.equal(a.exitCode, 0);
  assert.ok(a.stdout.startsWith('RP105 — stale-approval-kept\n\n层级：review\n严重度：error\n是否说明「存在被放行却越过保护闸的尝试」：是\n'));
  assert.equal(run(['explain', 'rp105']).stdout, a.stdout);
  assert.equal(run(['explain', 'Rp105']).stdout, a.stdout);
  assert.throws(() => run(['explain']), (e) => e instanceof UsageError && e.message === '缺少规则码：rulesetproof explain RP105');
  assert.throws(() => run(['explain', 'RP999']), (e) => e instanceof UsageError && e.message === '未登记的规则码：RP999（可用 rulesetproof rules 查看全部）');
  assert.throws(() => run(['explain', 'rp999']), /未登记的规则码：rp999/);
  assert.throws(() => run(['explain', 'bogus']), UsageError);
});

test('cli：run 未知子命令抛 UsageError', () => {
  for (const argv of [['frobnicate'], ['AUDIT'], ['--bogus'], ['audit', 'x', '--format', 'xml']]) {
    assert.throws(() => run(argv), (e) => e instanceof UsageError && e.code === 'ERR_USAGE' && e.name === 'UsageError', argv.join(' '));
  }
  try {
    run(['nope', 'a']);
    assert.fail('应当抛错');
  } catch (e) {
    assert.equal(e.message, '不认识的子命令：nope');
  }
});

test('cli：renderRules 文本按层级分组与计数', () => {
  const text = renderRules(RULES);
  assert.ok(text.startsWith('规则码总表（按层级）\n\n── history ──\n  RP101 [critical] force-push-allowed\n      '));
  const layers = [...text.matchAll(/^── ([a-z]+) ──$/gm)].map((m) => m[1]);
  assert.deepEqual(layers, ['history', 'access', 'review', 'checks', 'merge', 'bypass', 'meta']);
  assert.ok(text.includes('\n\n── access ──\n  RP103 [critical] direct-push-allowed\n'));
  assert.ok(text.includes('\n\n── meta ──\n  RP111 [unproven] opaque-dial\n'));
  assert.ok(text.endsWith('\n共 12 条规则码。'));
  assert.equal(text.split('\n').filter((l) => /^  RP\d{3} \[/.test(l)).length, 12);
  assert.equal(renderRules([]), '规则码总表（按层级）\n\n共 0 条规则码。');
  assert.equal(renderRules(RULES.slice(0, 2)), '规则码总表（按层级）\n\n── history ──\n  RP101 [critical] force-push-allowed\n      ' + RULES[0].summary + '\n  RP102 [critical] deletion-allowed\n      ' + RULES[1].summary + '\n\n共 2 条规则码。');
  const j = renderRules(RULES, 'json');
  assert.equal(j, renderRules(RULES, 'markdown'));
  assert.equal(j, renderRules(RULES, 'md'));
  assert.equal(JSON.parse(j).length, 12);
});

test('cli：renderExplain 两种判据分支', () => {
  const rp101 = renderExplain(RULES_BY_CODE.get('RP101'));
  assert.equal(rp101, [
    'RP101 — force-push-allowed',
    '',
    '层级：history',
    '严重度：critical',
    '是否说明「存在被放行却越过保护闸的尝试」：是',
    '',
    '含义：',
    '  允许强推受保护分支（forcePush.mode=allowed）：non_fast_forward 闸关闭，contributor 可以把 main 强推到改写后的提交，已合并的历史被覆盖',
    '',
    '判据：',
    '  必须构造出 force-push-allowed 形态的见证（一次具体推送 / 删除 / 合并尝试真跑参考渲染器 + 规范仓库 + 确定性求值器，观测到「尝试被放行且越过了对应闸门」），且「只把根因 dial 改回默认值」后该尝试不再被放行（受控实验归因；被遮蔽时隔离其它偏离 dial 后独立复现）。',
  ].join('\n'));
  const rp111 = renderExplain(RULES_BY_CODE.get('RP111'));
  assert.ok(rp111.includes('层级：meta\n严重度：unproven\n是否说明「存在被放行却越过保护闸的尝试」：否\n'));
  assert.ok(rp111.endsWith('\n判据：\n  该规则码在策略声明 opaque dial（RP111）或两层证据交叉核对发现矛盾（RP112）时触发，不需要单独的尝试见证。'));
  const rp112 = renderExplain(RULES_BY_CODE.get('RP112'));
  assert.ok(rp112.startsWith('RP112 — proof-witness-contradiction\n'));
  assert.ok(rp112.includes('严重度：unproven\n'));
  const warn = renderExplain({ ...RULES_BY_CODE.get('RP105'), severity: 'warning' });
  assert.ok(warn.includes('严重度：warning（提示，不改变结论）\n'));
  const warnCritical = renderExplain({ ...RULES_BY_CODE.get('RP101'), severity: 'critical' });
  assert.ok(warnCritical.includes('严重度：critical\n'));
  assert.equal(warnCritical.includes('（提示，不改变结论）'), false);
});

test('cli：bin 入口 —— 正常输出与退出码', () => {
  const v = bin(['--version']);
  assert.equal(v.status, 0);
  assert.equal(v.stdout, 'rulesetproof 0.1.0\n');
  assert.equal(v.stderr, '');
  const sound = bin(['audit', ex('sound-strict.json')]);
  assert.equal(sound.status, 0);
  assert.ok(sound.stdout.endsWith('退出码：0\n'));
  assert.equal(sound.stderr, '');
  const bad = bin(['audit', ex('rp101-force-push-allowed.json')]);
  assert.equal(bad.status, 1);
  assert.ok(bad.stdout.includes('结论：✘ bypassable'));
  assert.ok(bad.stdout.endsWith('退出码：1\n'));
  assert.equal(bad.stderr, '');
  const un = bin(['audit', ex('rp111-opaque-admins.json')]);
  assert.equal(un.status, 3);
  assert.ok(un.stdout.endsWith('退出码：3\n'));
  const quiet = bin(['audit', ex('rp101-force-push-allowed.json'), '--quiet']);
  assert.equal(quiet.status, 1);
  assert.equal(quiet.stdout, '结论：bypassable\n退出码：1\n');
  const json = bin(['audit', ex('rp111-opaque-multi.json'), '--format=json']);
  assert.equal(json.status, 3);
  assert.equal(JSON.parse(json.stdout).verdict, 'unproven');
  const rules = bin(['rules']);
  assert.equal(rules.status, 0);
  assert.ok(rules.stdout.endsWith('共 12 条规则码。\n'));
  const help = bin(['--help']);
  assert.equal(help.status, 0);
  assert.equal(help.stdout, `${USAGE}\n`);
});

test('cli：bin 入口 —— 错误映射到退出码 2 且 stderr 带「退出码：2」', () => {
  const miss = bin(['audit']);
  assert.equal(miss.status, 2);
  assert.equal(miss.stdout, '');
  assert.equal(miss.stderr, '错误：缺少策略文件路径：rulesetproof audit <policy.json>\n退出码：2\n');
  const schema = bin(['audit', ex('invalid-schema.json')]);
  assert.equal(schema.status, 2);
  assert.equal(schema.stdout, '');
  assert.equal(schema.stderr, '错误：schema 必须是 "rulesetproof.policy.v1"（收到 "rulesetproof.policy.v2"）\n退出码：2\n');
  const badJson = bin(['audit', ex('invalid-json.json')]);
  assert.equal(badJson.status, 2);
  assert.ok(badJson.stderr.startsWith('错误：策略文件不是合法 JSON：'));
  assert.ok(badJson.stderr.endsWith('\n退出码：2\n'));
  const noFile = bin(['audit', ex('no-such.json')]);
  assert.equal(noFile.status, 2);
  assert.ok(noFile.stderr.startsWith('错误：读不到策略文件 '));
  assert.ok(noFile.stderr.endsWith('\n退出码：2\n'));
  const fmt = bin(['audit', ex('rp101-force-push-allowed.json'), '--format', 'xml']);
  assert.equal(fmt.status, 2);
  assert.equal(fmt.stderr, '错误：--format 不支持 "xml"\n退出码：2\n');
  const opt = bin(['audit', ex('rp101-force-push-allowed.json'), '--bogus']);
  assert.equal(opt.status, 2);
  assert.equal(opt.stderr, '错误：不认识的选项：--bogus\n退出码：2\n');
  const sub = bin(['frobnicate']);
  assert.equal(sub.status, 2);
  assert.equal(sub.stderr, '错误：不认识的子命令：frobnicate\n退出码：2\n');
  const ex1 = bin(['explain', 'RP999']);
  assert.equal(ex1.status, 2);
  assert.equal(ex1.stderr, '错误：未登记的规则码：RP999（可用 rulesetproof rules 查看全部）\n退出码：2\n');
  const none = bin([]);
  assert.equal(none.status, 2);
  assert.ok(none.stdout.startsWith('rulesetproof — 审一份'));
  assert.equal(none.stderr, '');
});

test('cli：API —— index.mjs 导出全部 93 个符号', () => {
  const EXPECT = [
    'VERSION', 'UsageError', 'PolicyError', 'ManifestError', 'ScenarioError', 'ERR_USAGE', 'ERR_POLICY', 'ERR_MANIFEST', 'ERR_SCENARIO',
    'VERDICTS', 'EXIT_CODES', 'effectOfSeverity', 'verdictFromFindings', 'exitCodeForVerdict', 'combineProofStatuses',
    'RULES', 'RULES_BY_CODE', 'RULE_ORDER', 'BREACH_CODES', 'WITNESS_KINDS', 'LAYERS', 'LAYER_LABELS', 'SEVERITIES', 'DECIDING_SEVERITIES', 'finding',
    'ACTORS', 'ACTOR_REFS', 'ACTIONS', 'ACTION_LABELS', 'GATE_IDS', 'GATE_LABELS', 'PR_FIELDS', 'PR_REQUIRED_APPROVALS', 'isPlainObject', 'actorByRef', 'isAdmin', 'validApprovalCount', 'staleCountOf',
    'SCHEMA', 'SECTIONS', 'OPAQUE', 'DIAL_SPECS', 'DEFAULTS', 'DIAL_NAMES', 'ENUM_DIAL_NAMES', 'BOOL_DIAL_NAMES', 'validatePolicy', 'opaqueDials', 'getDial', 'setDial', 'clonePolicy',
    'REPO', 'PROTECTED_BRANCH', 'CODEOWNERS_PATH', 'repoFor', 'validateRepo', 'resolveActor',
    'TOP_RULES', 'renderProtection', 'enabledRuleCount', 'normalizeAttempt', 'validateProtection', 'evaluateAttempt',
    'provePolicy', 'KIND_OF_CODE', 'ALL_DIALS', 'PROBE_ATTEMPTS', 'isDeviant', 'resetDial', 'isolateDial', 'effectiveConfig', 'collectWitnesses',
    'OBLIGATION_CODES', 'CODE_TO_OBLIGATION', 'auditPolicy', 'crossCheck',
    'render', 'renderText', 'renderJson', 'renderMarkdown', 'attemptLabel', 'gateLabel', 'observationLabel', 'necessityLabel', 'layerShort', 'VERDICT_MARK', 'severityTag',
    'USAGE', 'parseArgs', 'loadPolicy', 'run', 'renderRules', 'renderExplain',
  ];
  assert.equal(EXPECT.length, 93);
  assert.equal(new Set(EXPECT).size, 93);
  assert.deepEqual(Object.keys(api).sort(), [...EXPECT].sort());
  for (const name of ['auditPolicy', 'provePolicy', 'collectWitnesses', 'crossCheck', 'run', 'render', 'renderExplain', 'renderRules']) {
    assert.equal(typeof api[name], 'function', name);
  }
  assert.equal(api.VERSION, '0.1.0');
  assert.equal(api.SCHEMA, 'rulesetproof.policy.v1');
  assert.equal(api.USAGE, USAGE);
  assert.equal(api.renderExplain, renderExplain);
  assert.equal(api.run, run);
  assert.equal(api.auditPolicy, auditPolicy);
});
