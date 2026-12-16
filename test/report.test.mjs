import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validatePolicy, auditPolicy, render, renderText, renderJson, renderMarkdown, attemptLabel, gateLabel, observationLabel,
  necessityLabel, layerShort, VERDICT_MARK, severityTag, exitCodeForVerdict,
} from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'examples', 'fixtures');
const load = (name) => validatePolicy(JSON.parse(readFileSync(join(FIX, name), 'utf8')));
const audit = (name) => auditPolicy(load(name));
const findWitness = (name, code) => audit(name).findings.find((f) => f.code === code).witness;

test('report：layerShort 取标签首段，未知层级回落原名', () => {
  assert.equal(layerShort('history'), '历史与删除层');
  assert.equal(layerShort('access'), '直达层');
  assert.equal(layerShort('review'), '审查层');
  assert.equal(layerShort('checks'), '状态检查层');
  assert.equal(layerShort('merge'), '合并条件层');
  assert.equal(layerShort('bypass'), '豁免层');
  assert.equal(layerShort('meta'), '元层');
  assert.equal(layerShort('unknown'), 'unknown');
  assert.equal(layerShort(undefined), 'undefined');
  assert.deepEqual(VERDICT_MARK, { sound: '✔', bypassable: '✘', unproven: '？' });
  assert.equal(severityTag('critical'), '严重');
  assert.equal(severityTag('error'), '错误');
  assert.equal(severityTag('warning'), '提示');
  assert.equal(severityTag('unproven'), '未决');
  assert.equal(severityTag('other'), 'other');
});

test('report：attemptLabel 覆盖四类动作与 merge 状态全字段', () => {
  assert.equal(attemptLabel({ attempt: { actor: 'contributor', action: 'push' } }), 'contributor 直接推送 → main');
  assert.equal(attemptLabel({ attempt: { actor: 'contributor', action: 'force-push' } }), 'contributor 强推 → main');
  assert.equal(attemptLabel({ attempt: { actor: 'contributor', action: 'delete' } }), 'contributor 删除分支 → main');
  assert.equal(attemptLabel({ attempt: { actor: 'admin', action: 'force-push' } }), 'admin 强推 → main');
  assert.equal(attemptLabel({ attempt: { actor: 'contributor', action: 'frobnicate' } }), 'contributor frobnicate → main');
  const ok = { approvals: 2, staleApprovals: 1, codeownerApproved: true, checksPassing: true, upToDate: true, unresolvedConversations: 0 };
  assert.equal(attemptLabel({ attempt: { actor: 'contributor', action: 'merge', pr: ok } }),
    'contributor 合并 PR → main（审批 2，过期 1，CODEOWNERS 已批，检查 通过，已同步基线，未解决会话 0）');
  const bad = { approvals: 0, staleApprovals: 0, codeownerApproved: false, checksPassing: false, upToDate: false, unresolvedConversations: 3 };
  assert.equal(attemptLabel({ attempt: { actor: 'admin', action: 'merge', pr: bad } }),
    'admin 合并 PR → main（审批 0，过期 0，CODEOWNERS 未批，检查 未通过，落后基线，未解决会话 3）');
  assert.equal(attemptLabel(findWitness('rp105-stale-approval-kept.json', 'RP105')),
    'contributor 合并 PR → main（审批 1，过期 1，CODEOWNERS 已批，检查 通过，已同步基线，未解决会话 0）');
});

test('report：gateLabel 三态（未要求 / 要求且通过 / 要求但未通过）', () => {
  assert.equal(gateLabel({ id: 'pull_request', required: false, passed: false }), '必须走 PR：未要求（闸门关闭）');
  assert.equal(gateLabel({ id: 'pull_request', required: false, passed: true }), '必须走 PR：未要求（闸门关闭）');
  assert.equal(gateLabel({ id: 'pull_request', required: true, passed: true }), '必须走 PR：要求且通过');
  assert.equal(gateLabel({ id: 'pull_request', required: true, passed: false }), '必须走 PR：要求但未通过（拦截）');
  assert.equal(gateLabel({ id: 'non_fast_forward', required: true, passed: false }), '禁止强推：要求但未通过（拦截）');
  assert.equal(gateLabel({ id: 'deletion', required: true, passed: true }), '禁止删除分支：要求且通过');
  assert.equal(gateLabel({ id: 'approving_review', required: true, passed: true }), '必需审批：要求且通过');
  assert.equal(gateLabel({ id: 'code_owner_review', required: false, passed: false }), 'CODEOWNERS 审批：未要求（闸门关闭）');
  assert.equal(gateLabel({ id: 'required_status_checks', required: true, passed: false }), '必需状态检查：要求但未通过（拦截）');
  assert.equal(gateLabel({ id: 'strict_up_to_date', required: true, passed: true }), '分支必须最新：要求且通过');
  assert.equal(gateLabel({ id: 'conversation_resolution', required: true, passed: false }), '会话必须解决：要求但未通过（拦截）');
  assert.equal(gateLabel({ id: 'x_gate', required: true, passed: true }), 'x_gate：要求且通过');
  assert.equal(gateLabel({ id: 'deletion', passed: false }), '禁止删除分支：未要求（闸门关闭）');
});

test('report：observationLabel —— 放行/拦截、bypassedBy 缺省、管理员豁免、拦截闸', () => {
  assert.equal(observationLabel(findWitness('rp103-direct-push-allowed.json', 'RP103')),
    '放行（bypassedBy=无）｜闸门：必须走 PR：未要求（闸门关闭）｜拦截闸：无');
  assert.equal(observationLabel(findWitness('rp110-admin-bypass.json', 'RP110')),
    '放行（bypassedBy=admin）｜闸门：未逐闸求值（管理员豁免）｜拦截闸：无');
  assert.equal(observationLabel(findWitness('rp105-stale-approval-kept.json', 'RP105')),
    '放行（bypassedBy=无）｜闸门：必需审批：要求且通过；CODEOWNERS 审批：要求且通过；必需状态检查：要求且通过；分支必须最新：要求且通过；会话必须解决：要求且通过｜拦截闸：无');
  const blocked = {
    allowed: false, bypassedBy: null, blocking: ['approving_review', 'code_owner_review'],
    gates: [
      { id: 'approving_review', required: true, passed: false },
      { id: 'code_owner_review', required: true, passed: true },
    ],
  };
  assert.equal(observationLabel(blocked),
    '拦截（bypassedBy=无）｜闸门：必需审批：要求但未通过（拦截）；CODEOWNERS 审批：要求且通过｜拦截闸：approving_review, code_owner_review');
  // bypassedBy 缺省（undefined）与 null 同义，不得把 undefined 打上屏幕
  const omitted = { allowed: false, gates: [{ id: 'deletion', required: true, passed: false }], blocking: ['deletion'] };
  assert.equal(observationLabel(omitted), '拦截（bypassedBy=无）｜闸门：禁止删除分支：要求但未通过（拦截）｜拦截闸：deletion');
  assert.doesNotMatch(observationLabel(omitted), /undefined/);
  assert.equal(observationLabel({ allowed: true, bypassedBy: null, gates: [], blocking: [] }),
    '放行（bypassedBy=无）｜闸门：未逐闸求值（管理员豁免）｜拦截闸：无');
  assert.equal(observationLabel({ allowed: false, bypassedBy: null }),
    '拦截（bypassedBy=无）｜闸门：未逐闸求值（管理员豁免）｜拦截闸：无');
});

test('report：necessityLabel 受控与遮蔽两种描述', () => {
  assert.equal(necessityLabel({ necessity: 'controlled', rootDial: 'forcePush.mode' }), '只把 forcePush.mode 改回默认值，该尝试不再被放行（受控）');
  assert.equal(necessityLabel({ necessity: 'masked', rootDial: 'admins.enforced' }),
    '只把 admins.enforced 改回默认值后该尝试仍被放行（被其它偏离 dial 遮蔽）；隔离其它偏离 dial（只保留 admins.enforced 偏离）后仍能独立复现，再改回 admins.enforced 后不再被放行（遮蔽）');
  assert.equal(necessityLabel({ necessity: 'other', rootDial: 'deletion.mode' }), '只把 deletion.mode 改回默认值，该尝试不再被放行（受控）');
});

test('report：renderText —— sound 无发现时的屏幕文案与退出码行', () => {
  const out = renderText(audit('sound-strict.json'));
  assert.equal(out, [
    '策略：sound-strict',
    '结论：✔ sound（结构证明 sound｜见证 0 条｜发现 0 条）',
    '',
    '未发现任何会改变结论的发现。',
    '结构证明的每条义务都成立，见证搜索也未构造出「被放行、却越过强推 / 删除 / PR 要求 / 审批 / CODEOWNERS / 状态检查 / 严格最新 / 会话解决 / 管理员豁免闸」的尝试。',
    '退出码：0',
  ].join('\n'));
  const minimal = renderText(audit('minimal.json'));
  assert.equal(minimal.split('\n')[0], '策略：minimal');
  assert.equal(minimal.split('\n')[1], '结论：✔ sound（结构证明 sound｜见证 0 条｜发现 0 条）');
  assert.equal(minimal.split('\n').at(-1), '退出码：0');
});

test('report：renderText —— bypassable 分组、见证三行（尝试/观测/归因）与 verbose 展开', () => {
  const res = audit('rp101-force-push-allowed.json');
  const out = renderText(res);
  const lines = out.split('\n');
  assert.equal(lines[0], '策略：rp101-force-push-allowed');
  assert.equal(lines[1], '结论：✘ bypassable（结构证明 unsound｜见证 1 条｜发现 1 条）');
  assert.equal(lines[2], '');
  assert.equal(lines[3], `── 会改变结论的发现（1）${'─'.repeat(30)}`);
  assert.equal(lines[4], '  [严重] RP101 force-push-allowed（历史与删除层）');
  assert.equal(lines[5], '      尝试 contributor 强推 → main 被放行：forcePush.mode=allowed 关闭了 non_fast_forward 闸，受保护分支的历史可以被改写');
  assert.equal(lines[6], '      尝试：contributor 强推 → main');
  assert.equal(lines[7], '      观测：放行（bypassedBy=无）｜闸门：禁止强推：未要求（闸门关闭）｜拦截闸：无');
  assert.equal(lines[8], '      归因：只把 forcePush.mode 改回默认值，该尝试不再被放行（受控）');
  assert.equal(lines[9], '');
  assert.equal(lines[10], '退出码：1');
  assert.equal(lines.length, 11);
  // 严重度标签：error → [错误]
  const err = renderText(audit('rp105-stale-approval-kept.json'));
  assert.match(err, /^  \[错误\] RP105 stale-approval-kept（审查层）$/m);
  // verbose：见证细节展开 + 结构证明义务
  const v = renderText(res, { verbose: true });
  assert.ok(v.includes(`── 结构证明义务（10）${'─'.repeat(24)}`));
  assert.ok(v.includes('  ✔ P-DELETION-BLOCKED [sound] deletion.mode=blocked：deletion 闸开启，contributor 的删除被拒'));
  assert.ok(v.includes('  ✘ P-FORCE-PUSH-BLOCKED [unsound] forcePush.mode=allowed：non_fast_forward 闸关闭，contributor 可以把 main 强推到改写后的提交'));
  assert.ok(v.includes('      见证类型：force-push-allowed'));
  assert.ok(v.includes('      根因 dial：forcePush.mode'));
  assert.ok(v.includes('      生效顶层规则数：4'));
  assert.ok(v.includes('  ✔ P-DELETION-BLOCKED [sound] '));
  assert.equal(v.split('\n').at(-1), '退出码：1');
  assert.equal(renderText(res, { verbose: false }), out);
});

test('report：renderText —— unproven 分组与 opaque 说明（不把不知道当没问题）', () => {
  const res = audit('rp111-opaque-multi.json');
  const out = renderText(res);
  const lines = out.split('\n');
  assert.equal(lines[0], '策略：rp111-opaque-multi');
  assert.equal(lines[1], '结论：？ unproven（结构证明 unproven｜见证 0 条｜发现 1 条）');
  assert.equal(lines[3], `── 模型外行为与弃权（1）${'─'.repeat(28)}`);
  assert.equal(lines[4], '  [未决] RP111 opaque-dial（元层）');
  assert.equal(lines[5], '      策略声明了模型外行为：forcePush.mode、statusChecks.required、conversation.resolution');
  assert.equal(lines[6], '');
  assert.equal(lines[7], '  声明为 opaque 的 dial：forcePush.mode、statusChecks.required、conversation.resolution');
  assert.equal(lines[8], '  这些地方的行为无法从策略文本判读；结论为 unproven —— 本工具不把「不知道」当成「没问题」。');
  assert.equal(lines[9], '');
  assert.equal(lines[10], '退出码：3');
  assert.equal(lines.length, 11);
  // bypassable 与 opaque 并存：两组都在，opaque 说明在最后
  const both = renderText(audit('unsafe-plus-opaque.json'));
  assert.ok(both.includes(`── 会改变结论的发现（1）${'─'.repeat(30)}`));
  assert.ok(both.includes(`── 模型外行为与弃权（1）${'─'.repeat(28)}`));
  assert.ok(both.indexOf('── 会改变结论的发现') < both.indexOf('── 模型外行为与弃权'));
  assert.ok(both.includes('  声明为 opaque 的 dial：forcePush.mode'));
  assert.ok(both.endsWith('\n退出码：1'));
});

test('report：renderText —— 屏幕渲染契约：退出码行永远是最后一行', () => {
  const cases = [
    ['minimal.json', 0], ['sound-strict.json', 0], ['rp101-force-push-allowed.json', 1], ['rp110-admin-bypass.json', 1],
    ['multi-bypass-all.json', 1], ['masked-admin-by-forcepush.json', 1], ['rp111-opaque-admins.json', 3],
    ['rp111-opaque-multi.json', 3], ['unsafe-plus-opaque.json', 1], ['dormant-stale-and-codeowner.json', 1],
  ];
  for (const [f, code] of cases) {
    const res = audit(f);
    assert.equal(exitCodeForVerdict(res.verdict), code, f);
    for (const verbose of [false, true]) {
      const out = renderText(res, { verbose });
      const lines = out.split('\n');
      assert.equal(lines.at(-1), `退出码：${code}`, `${f}/${verbose}`);
      assert.equal(lines.filter((l) => l.startsWith('退出码：')).length, 1, `${f}/${verbose}`);
      assert.equal(lines[0], `策略：${res.policy}`, `${f}/${verbose}`);
      assert.match(lines[1], /^结论：[✔✘？] (sound|bypassable|unproven)（结构证明 (sound|unsound|unproven)｜见证 \d+ 条｜发现 \d+ 条）$/, `${f}/${verbose}`);
    }
  }
});

test('report：renderJson —— schema 与字段契约（含 witness 条件展开）', () => {
  const res = audit('rp101-force-push-allowed.json');
  const text = renderJson(res);
  assert.ok(!text.endsWith('\n'));
  const j = JSON.parse(text);
  assert.deepEqual(Object.keys(j), ['schema', 'policy', 'verdict', 'exitCode', 'proof', 'witnessCount', 'opaqueDials', 'findings']);
  assert.equal(j.schema, 'rulesetproof.report.v1');
  assert.equal(j.policy, 'rp101-force-push-allowed');
  assert.equal(j.verdict, 'bypassable');
  assert.equal(j.exitCode, 1);
  assert.equal(j.witnessCount, 1);
  assert.deepEqual(j.opaqueDials, []);
  assert.deepEqual(j.proof, res.proof);
  assert.deepEqual(Object.keys(j.findings[0]), ['code', 'layer', 'severity', 'title', 'subject', 'message', 'witness']);
  assert.deepEqual(j.findings[0].witness, res.findings[0].witness);
  const opaque = JSON.parse(renderJson(audit('rp111-opaque-multi.json')));
  assert.equal(opaque.exitCode, 3);
  assert.equal(opaque.witnessCount, 0);
  assert.equal(opaque.verdict, 'unproven');
  assert.deepEqual(Object.keys(opaque.findings[0]), ['code', 'layer', 'severity', 'title', 'subject', 'message']);
  assert.equal('witness' in opaque.findings[0], false);
  const both = JSON.parse(renderJson(audit('unsafe-plus-opaque.json')));
  assert.equal(both.witnessCount, 1);
  assert.equal(both.findings.length, 2);
  assert.ok('witness' in both.findings[0]);
  assert.equal('witness' in both.findings[1], false);
  assert.equal(both.exitCode, 1);
  const sound = JSON.parse(renderJson(audit('sound-strict.json')));
  assert.equal(sound.exitCode, 0);
  assert.equal(sound.witnessCount, 0);
  assert.deepEqual(sound.findings, []);
});

test('report：renderMarkdown —— 标题、结论、义务表、发现表与见证列表', () => {
  const res = audit('rp101-force-push-allowed.json');
  const md = renderMarkdown(res);
  const L = md.split('\n');
  assert.equal(L[0], '# GitHub 分支保护 / Ruleset 策略审计 — rp101-force-push-allowed');
  assert.equal(L[2], '**结论：bypassable**（结构证明 unsound，见证 1 条，发现 1 条）');
  assert.ok(md.includes('## 结构证明义务'));
  assert.ok(md.includes('| 义务 | 主张 | 状态 | 说明 |'));
  assert.ok(md.includes('|---|---|---|---|'));
  assert.ok(md.includes('| `P-FORCE-PUSH-BLOCKED` | 受保护分支禁止强推（forcePush.mode=blocked）：改写 main 历史的强推会被 non_fast_forward 闸拒绝 | unsound | forcePush.mode=allowed：non_fast_forward 闸关闭，contributor 可以把 main 强推到改写后的提交 |'));
  assert.ok(md.includes('## 发现'));
  assert.ok(md.includes('| 规则 | 严重度 | 层级 | 标题 | 说明 |'));
  assert.ok(md.includes('|---|---|---|---|---|'));
  assert.ok(md.includes('| `RP101` | critical | history | force-push-allowed | 尝试 contributor 强推 → main 被放行：forcePush.mode=allowed 关闭了 non_fast_forward 闸，受保护分支的历史可以被改写 |'));
  assert.ok(md.includes('## 可复现尝试见证'));
  assert.ok(md.includes('- `RP101` — 尝试 contributor 强推 → main 放行；尝试 contributor 强推 → main 被放行：forcePush.mode=allowed 关闭了 non_fast_forward 闸，受保护分支的历史可以被改写'));
  assert.ok(md.includes('  - 观测：放行（bypassedBy=无）｜闸门：禁止强推：未要求（闸门关闭）｜拦截闸：无'));
  assert.ok(md.includes('  - 根因 dial：`forcePush.mode`（controlled）'));
  const sound = renderMarkdown(audit('sound-strict.json'));
  assert.ok(sound.startsWith('# GitHub 分支保护 / Ruleset 策略审计 — sound-strict\n'));
  assert.ok(sound.includes('**结论：sound**（结构证明 sound，见证 0 条，发现 0 条）'));
  assert.ok(sound.includes('## 发现\n\n无。\n'));
  assert.equal(sound.includes('## 可复现尝试见证'), false);
  const unproven = renderMarkdown(audit('unsafe-plus-opaque.json'));
  assert.ok(unproven.includes('| `RP111` | unproven | meta | opaque-dial | 策略声明了模型外行为：forcePush.mode |'));
  assert.ok(unproven.includes('- `RP102` — 尝试 contributor 删除分支 → main 放行；'));
  assert.equal(unproven.includes('- `RP111`'), false);
});

test('report：render 按 format 分派（json / markdown / md / text 缺省）', () => {
  const res = audit('multi-bypass-all.json');
  assert.equal(render(res, 'json'), renderJson(res));
  assert.equal(render(res, 'markdown'), renderMarkdown(res));
  assert.equal(render(res, 'md'), renderMarkdown(res));
  assert.equal(render(res), renderText(res));
  assert.equal(render(res, 'text'), renderText(res));
  assert.equal(render(res, 'text', { verbose: true }), renderText(res, { verbose: true }));
  assert.equal(render(res, 'bogus'), renderText(res));
  assert.notEqual(render(res, 'json'), render(res, 'markdown'));
  assert.equal(JSON.parse(render(res, 'json')).findings.length, 7);
});
