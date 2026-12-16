// L4：报告渲染 —— 把审计结果变成屏幕文本 / JSON / Markdown。
// 与生产者（audit.mjs）之间靠**字段名契约**连接，测试里有渲染级断言（铁律 25/84）。
//
// 三态折叠（铁律 107/108）：
//   · 结论行永远第一屏可见；
//   · findings 按严重度分组，unproven 单独成组并说明「不冒充 sound」；
//   · 每条见证都打印具体尝试、逐闸求值观测（哪些闸要求 / 通过 / 拦截、bypassedBy）、受控或遮蔽归因。
import { LAYER_LABELS } from './rules.mjs';
import { VERDICTS, EXIT_CODES, exitCodeForVerdict } from './verdict.mjs';
import { ACTION_LABELS, GATE_LABELS } from './github.mjs';
import { PROTECTED_BRANCH } from './repo.mjs';

const VERDICT_MARK = { sound: '✔', bypassable: '✘', unproven: '？' };

function severityTag(sev) {
  return { critical: '严重', error: '错误', warning: '提示', unproven: '未决' }[sev] ?? sev;
}

export function layerShort(layer) {
  const label = LAYER_LABELS[layer];
  return label ? label.split(' —— ')[0] : `${layer}`;
}

// 一次尝试一行描述。
export function attemptLabel(w) {
  const a = w.attempt;
  if (a.action === 'merge') {
    const p = a.pr;
    return `${a.actor} 合并 PR → ${PROTECTED_BRANCH}（审批 ${p.approvals}，过期 ${p.staleApprovals}，CODEOWNERS ${p.codeownerApproved ? '已批' : '未批'}，检查 ${p.checksPassing ? '通过' : '未通过'}，${p.upToDate ? '已同步基线' : '落后基线'}，未解决会话 ${p.unresolvedConversations}）`;
  }
  return `${a.actor} ${ACTION_LABELS[a.action] ?? a.action} → ${PROTECTED_BRANCH}`;
}

// 单道闸一行描述。
export function gateLabel(g) {
  const label = GATE_LABELS[g.id] ?? g.id;
  if (g.required !== true) return `${label}：未要求（闸门关闭）`;
  return g.passed === true ? `${label}：要求且通过` : `${label}：要求但未通过（拦截）`;
}

// 求值观测：尝试被放行还是拦截、bypassedBy、逐闸状态、被哪些闸拦截。
export function observationLabel(w) {
  const bypass = w.bypassedBy === null || w.bypassedBy === undefined ? '无' : w.bypassedBy;
  const gates = Array.isArray(w.gates) && w.gates.length > 0 ? w.gates.map(gateLabel).join('；') : '未逐闸求值（管理员豁免）';
  const blocked = Array.isArray(w.blocking) && w.blocking.length > 0 ? w.blocking.join(', ') : '无';
  return `${w.allowed ? '放行' : '拦截'}（bypassedBy=${bypass}）｜闸门：${gates}｜拦截闸：${blocked}`;
}

// 归因一行描述：受控（只把 own 改回默认值，该尝试不再被放行）或遮蔽（改回 own 仍被放行，隔离其它偏离 dial 后独立复现）。
export function necessityLabel(w) {
  if (w.necessity === 'masked') {
    return `只把 ${w.rootDial} 改回默认值后该尝试仍被放行（被其它偏离 dial 遮蔽）；隔离其它偏离 dial（只保留 ${w.rootDial} 偏离）后仍能独立复现，再改回 ${w.rootDial} 后不再被放行（遮蔽）`;
  }
  return `只把 ${w.rootDial} 改回默认值，该尝试不再被放行（受控）`;
}

function renderFinding(f, verbose) {
  const out = [];
  out.push(`  [${severityTag(f.severity)}] ${f.code} ${f.title}（${layerShort(f.layer)}）`);
  out.push(`      ${f.message}`);
  const w = f.witness;
  if (w) {
    out.push(`      尝试：${attemptLabel(w)}`);
    out.push(`      观测：${observationLabel(w)}`);
    out.push(`      归因：${necessityLabel(w)}`);
    if (verbose) {
      out.push(`      见证类型：${w.kind}`);
      out.push(`      根因 dial：${w.rootDial}`);
      out.push(`      生效顶层规则数：${w.renderedRules}`);
    }
  }
  return out;
}

export function renderText(result, options = {}) {
  const { verbose = false } = options;
  const L = [];
  const vm = VERDICT_MARK[result.verdict] ?? '?';
  const exit = exitCodeForVerdict(result.verdict);

  L.push(`策略：${result.policy}`);
  L.push(`结论：${vm} ${result.verdict}（结构证明 ${result.proof.status}｜见证 ${result.witnesses.length} 条｜发现 ${result.findings.length} 条）`);
  L.push('');

  if (result.findings.length === 0) {
    L.push('未发现任何会改变结论的发现。');
    L.push('结构证明的每条义务都成立，见证搜索也未构造出「被放行、却越过强推 / 删除 / PR 要求 / 审批 / CODEOWNERS / 状态检查 / 严格最新 / 会话解决 / 管理员豁免闸」的尝试。');
  } else {
    const deciding = result.findings.filter((f) => f.severity === 'critical' || f.severity === 'error');
    const hints = result.findings.filter((f) => f.severity === 'warning');
    const unproven = result.findings.filter((f) => f.severity === 'unproven');
    if (deciding.length > 0) {
      L.push(`── 会改变结论的发现（${deciding.length}）${'─'.repeat(30)}`);
      for (const f of deciding) L.push(...renderFinding(f, verbose));
      L.push('');
    }
    if (hints.length > 0) {
      L.push(`── 提示（${hints.length}）· 不改变结论，仅供排查 ${'─'.repeat(16)}`);
      for (const f of hints) L.push(...renderFinding(f, verbose));
      L.push('');
    }
    if (unproven.length > 0) {
      L.push(`── 模型外行为与弃权（${unproven.length}）${'─'.repeat(28)}`);
      for (const f of unproven) L.push(...renderFinding(f, verbose));
      L.push('');
    }
  }

  if (result.opaqueDials.length > 0) {
    L.push(`  声明为 opaque 的 dial：${result.opaqueDials.join('、')}`);
    L.push('  这些地方的行为无法从策略文本判读；结论为 unproven —— 本工具不把「不知道」当成「没问题」。');
    L.push('');
  }

  if (verbose) {
    L.push(`── 结构证明义务（${result.proof.obligations.length}）${'─'.repeat(24)}`);
    for (const o of result.proof.obligations) {
      const m = o.status === 'sound' ? '✔' : o.status === 'unsound' ? '✘' : '？';
      L.push(`  ${m} ${o.id} [${o.status}] ${o.detail}`);
    }
    L.push('');
  }

  L.push(`退出码：${exit}`);
  return L.join('\n');
}

export function renderJson(result) {
  return JSON.stringify({
    schema: 'rulesetproof.report.v1',
    policy: result.policy,
    verdict: result.verdict,
    exitCode: exitCodeForVerdict(result.verdict),
    proof: result.proof,
    witnessCount: result.witnesses.length,
    opaqueDials: result.opaqueDials,
    findings: result.findings.map((f) => ({
      code: f.code,
      layer: f.layer,
      severity: f.severity,
      title: f.title,
      subject: f.subject,
      message: f.message,
      ...(f.witness ? { witness: f.witness } : {}),
    })),
  }, null, 2);
}

export function renderMarkdown(result) {
  const L = [];
  L.push(`# GitHub 分支保护 / Ruleset 策略审计 — ${result.policy}`);
  L.push('');
  L.push(`**结论：${result.verdict}**（结构证明 ${result.proof.status}，见证 ${result.witnesses.length} 条，发现 ${result.findings.length} 条）`);
  L.push('');
  L.push('## 结构证明义务');
  L.push('');
  L.push('| 义务 | 主张 | 状态 | 说明 |');
  L.push('|---|---|---|---|');
  for (const o of result.proof.obligations) {
    L.push(`| \`${o.id}\` | ${o.claim} | ${o.status} | ${o.detail} |`);
  }
  L.push('');
  L.push('## 发现');
  L.push('');
  if (result.findings.length === 0) {
    L.push('无。');
  } else {
    L.push('| 规则 | 严重度 | 层级 | 标题 | 说明 |');
    L.push('|---|---|---|---|---|');
    for (const f of result.findings) {
      L.push(`| \`${f.code}\` | ${f.severity} | ${f.layer} | ${f.title} | ${f.message} |`);
    }
  }
  L.push('');
  if (result.witnesses.length > 0) {
    L.push('## 可复现尝试见证');
    L.push('');
    for (const w of result.witnesses) {
      L.push(`- \`${w.code}\` — 尝试 ${attemptLabel(w.witness)} ${w.witness.allowed ? '放行' : '拦截'}；${w.message}`);
      L.push(`  - 观测：${observationLabel(w.witness)}`);
      L.push(`  - 根因 dial：\`${w.witness.rootDial}\`（${w.witness.necessity}）`);
      L.push('');
    }
  }
  return L.join('\n');
}

export function render(result, format, options = {}) {
  if (format === 'json') return renderJson(result);
  if (format === 'markdown' || format === 'md') return renderMarkdown(result);
  return renderText(result, options);
}

export { VERDICT_MARK, severityTag, VERDICTS, EXIT_CODES };
