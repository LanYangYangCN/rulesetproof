// L5：CLI —— 参数解析、策略载入、审计、渲染、退出码。
//
// 退出码语义（铁律 12/58/128/132/140）：
//   0  sound       —— 未发现「被放行、却越过声明保护闸」的尝试
//   1  bypassable  —— 至少一次具体尝试被放行，但它越过了强推 / 删除 / PR 要求 / 审批 / CODEOWNERS / 状态检查 / 严格最新 / 会话解决 / 管理员豁免闸
//   3  unproven    —— 存在 opaque dial 或两层证据矛盾（**不冒充 sound**）
//   2  用法错误    —— 参数 / 策略结构不合法（绝不静默回落）
//   退出码行由 report.mjs / 本模块统一追加到最后一行，且必须在屏幕上可见。
import { readFileSync } from 'node:fs';
import { validatePolicy, SCHEMA } from './policy.mjs';
import { auditPolicy } from './audit.mjs';
import { render } from './report.mjs';
import { EXIT_CODES, exitCodeForVerdict } from './verdict.mjs';
import { UsageError, PolicyError } from './errors.mjs';
import { VERSION } from './version.mjs';
import { RULES, RULES_BY_CODE } from './rules.mjs';

const USAGE = `rulesetproof — 审一份「GitHub 分支保护 / repository ruleset 策略」声明

用法：
  rulesetproof audit <policy.json> [--format text|json|markdown] [--verbose] [--quiet]
  rulesetproof explain <规则码>          # 解释某条规则码的含义与判据
  rulesetproof rules [--format text|json|markdown]
  rulesetproof --version | --help

退出码：
  0  健全（sound）        未发现被放行、却越过所声称保护闸的尝试
  1  可绕过（bypassable） 至少一次具体推送 / 删除 / 合并尝试被放行，却越过了强推 / 删除 / PR 要求 / 审批 / CODEOWNERS / 状态检查 / 严格最新 / 会话解决 / 管理员豁免闸
  3  未决（unproven）     存在 opaque dial 或两层证据矛盾
  2  用法错误             参数 / 策略结构不合法

策略 schema（${SCHEMA}）：
  {
    "schema": "${SCHEMA}",
    "name": "main-guard",
    "forcePush": { "mode": "blocked" },
    "deletion": { "mode": "blocked" },
    "directPush": { "mode": "pr-only" },
    "reviews": { "required": "enabled", "staleDismissal": "dismiss", "codeowners": true },
    "statusChecks": { "required": true, "strict": true },
    "conversation": { "resolution": true },
    "admins": { "enforced": true }
  }

任一 dial 都可写成 "opaque" —— 表示该处行为不在模型内，策略将被判 unproven。
默认值是一份严格策略：forcePush.mode=blocked / deletion.mode=blocked / directPush.mode=pr-only /
reviews.required=enabled / reviews.staleDismissal=dismiss / reviews.codeowners=true /
statusChecks.required=true / statusChecks.strict=true / conversation.resolution=true / admins.enforced=true。`;

export function parseArgs(argv) {
  const out = { command: null, file: null, format: 'text', verbose: false, quiet: false, code: null, help: false, version: false };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--version') out.version = true;
    else if (a === '--verbose') out.verbose = true;
    else if (a === '--quiet' || a === '-q') out.quiet = true;
    else if (a === '--format' || a.startsWith('--format=')) {
      const v = a === '--format' ? argv[i + 1] : a.slice('--format='.length);
      if (v === undefined) throw new UsageError('--format 需要一个值（text / json / markdown）');
      if (!['text', 'json', 'markdown', 'md'].includes(v)) throw new UsageError(`--format 不支持 ${JSON.stringify(v)}`);
      out.format = v;
      if (a === '--format') i += 1;
    } else if (a.startsWith('-')) {
      throw new UsageError(`不认识的选项：${a}`);
    } else {
      rest.push(a);
    }
  }
  out.command = rest[0] ?? null;
  if (out.command === 'audit') out.file = rest[1] ?? null;
  if (out.command === 'explain') out.code = rest[1] ?? null;
  return out;
}

export function loadPolicy(path) {
  if (!path) throw new UsageError('缺少策略文件路径：rulesetproof audit <policy.json>');
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new UsageError(`读不到策略文件 ${path}：${e.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new PolicyError(`策略文件不是合法 JSON：${e.message}`);
  }
  return validatePolicy(raw);
}

// 返回 { stdout, exitCode }，不直接打印 —— 便于测试断言（铁律 133：结论逻辑必须在可 import 的模块里）。
export function run(argv) {
  const args = parseArgs(argv);

  if (args.version) return { stdout: `rulesetproof ${VERSION}`, exitCode: EXIT_CODES.SOUND };
  if (args.help) return { stdout: USAGE, exitCode: EXIT_CODES.SOUND };
  if (args.command === null) return { stdout: USAGE, exitCode: EXIT_CODES.USAGE };

  if (args.command === 'audit') {
    const policy = loadPolicy(args.file);
    const result = auditPolicy(policy);
    if (args.quiet) {
      // 退出码行必须在屏幕上可见（铁律 128）：--quiet 只折叠发现列表，不折叠退出码。
      const code = exitCodeForVerdict(result.verdict);
      return { stdout: `结论：${result.verdict}\n退出码：${code}`, exitCode: code };
    }
    return { stdout: render(result, args.format, { verbose: args.verbose }), exitCode: exitCodeForVerdict(result.verdict) };
  }

  if (args.command === 'rules') {
    return { stdout: renderRules(RULES, args.format), exitCode: EXIT_CODES.SOUND };
  }

  if (args.command === 'explain') {
    if (!args.code) throw new UsageError('缺少规则码：rulesetproof explain RP105');
    const rule = RULES_BY_CODE.get(args.code.toUpperCase());
    if (!rule) throw new UsageError(`未登记的规则码：${args.code}（可用 rulesetproof rules 查看全部）`);
    return { stdout: renderExplain(rule), exitCode: EXIT_CODES.SOUND };
  }

  throw new UsageError(`不认识的子命令：${args.command}`);
}

export function renderRules(rules, format) {
  if (format === 'json' || format === 'markdown' || format === 'md') {
    return JSON.stringify(rules.map((r) => ({
      code: r.code, layer: r.layer, severity: r.severity, title: r.title, summary: r.summary, breach: r.breach, witnessKind: r.witnessKind,
    })), null, 2);
  }
  const L = ['规则码总表（按层级）', ''];
  const byLayer = new Map();
  for (const r of rules) {
    if (!byLayer.has(r.layer)) byLayer.set(r.layer, []);
    byLayer.get(r.layer).push(r);
  }
  for (const [layer, list] of byLayer) {
    L.push(`── ${layer} ──`);
    for (const r of list) {
      L.push(`  ${r.code} [${r.severity}] ${r.title}`);
      L.push(`      ${r.summary}`);
    }
    L.push('');
  }
  L.push(`共 ${rules.length} 条规则码。`);
  return L.join('\n');
}

export function renderExplain(rule) {
  return [
    `${rule.code} — ${rule.title}`,
    '',
    `层级：${rule.layer}`,
    `严重度：${rule.severity}${rule.severity === 'warning' ? '（提示，不改变结论）' : ''}`,
    `是否说明「存在被放行却越过保护闸的尝试」：${rule.breach ? '是' : '否'}`,
    '',
    '含义：',
    `  ${rule.summary}`,
    '',
    '判据：',
    rule.witnessKind
      ? `  必须构造出 ${rule.witnessKind} 形态的见证（一次具体推送 / 删除 / 合并尝试真跑参考渲染器 + 规范仓库 + 确定性求值器，观测到「尝试被放行且越过了对应闸门」），且「只把根因 dial 改回默认值」后该尝试不再被放行（受控实验归因；被遮蔽时隔离其它偏离 dial 后独立复现）。`
      : '  该规则码在策略声明 opaque dial（RP111）或两层证据交叉核对发现矛盾（RP112）时触发，不需要单独的尝试见证。',
  ].join('\n');
}

export { USAGE };
