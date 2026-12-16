// 演示：一条命令看完 rulesetproof 能回答的二十一个问题。node examples/demo.mjs
//   1. minimal.json                                 —— 默认严格口径（禁止强推 / 禁止删除 / 必须走 PR / 要求审批 /
//                                                       过期审批失效 / CODEOWNERS 审查 / 必需状态检查 / 严格最新 /
//                                                       会话解决 / 管理员受约束）→ sound
//   2. sound-strict.json                            —— 显式写全的严格口径 → sound
//   3. rp101-force-push-allowed.json                —— forcePush.mode=allowed：non_fast_forward 闸关闭 → bypassable（RP101）
//   4. rp102-deletion-allowed.json                  —— deletion.mode=allowed：deletion 闸关闭 → bypassable（RP102）
//   5. rp103-direct-push-allowed.json               —— directPush.mode=allowed：pull_request 闸关闭 → bypassable（RP103）
//   6. rp104-approval-not-required.json             —— reviews.required=disabled：0 审批的 PR 也能合并 → bypassable（RP104）
//   7. rp105-stale-approval-kept.json               —— reviews.staleDismissal=keep：过期审批仍计入有效审批 → bypassable（RP105）
//   8. rp106-codeowner-not-required.json            —— reviews.codeowners=false：不要求 CODEOWNERS 审查 → bypassable（RP106）
//   9. rp107-status-checks-not-required.json        —— statusChecks.required=false：检查未通过也能合并 → bypassable（RP107）
//  10. rp108-strict-up-to-date-off.json             —— statusChecks.strict=false：落后基线的 PR 可直接合并 → bypassable（RP108）
//  11. rp109-conversation-resolution-off.json       —— conversation.resolution=false：有未解决会话也能合并 → bypassable（RP109）
//  12. rp110-admin-bypass.json                      —— admins.enforced=false：admin 直接放行 bypassedBy=admin → bypassable（RP110）
//  13. masked-admin-by-forcepush.json               —— admins.enforced=false + forcePush.mode=allowed：
//                                                       RP101 controlled、RP110 被遮蔽（masked）→ bypassable（RP101 + RP110）
//  14. dormant-stale-and-codeowner.json             —— reviews.required=disabled + staleDismissal=keep + codeowners=false：
//                                                       RP105 / RP106 休眠（上游 RP104 已覆盖）→ bypassable（RP104）
//  15. dormant-strict-by-checks-off.json            —— statusChecks.required=false + strict=false：
//                                                       RP108 休眠（上游 RP107 已覆盖）→ bypassable（RP107）
//  16. multi-bypass.json                            —— 除强推 / 管理员豁免外的五处偏离叠加 → bypassable（RP102 + RP103 + RP104 + RP107 + RP109）
//  17. multi-bypass-all.json                        —— 七处偏离叠加（含被遮蔽的 RP110）→ bypassable（RP101 + RP102 + RP103 + RP104 + RP107 + RP109 + RP110）
//  18. rp111-opaque-admins.json                     —— admins.enforced=opaque：管理员豁免无法证明 → unproven（RP111）
//  19. rp111-opaque-reviews.json                    —— reviews.required=opaque：审批要求无法证明 → unproven（RP111）
//  20. rp111-opaque-multi.json                      —— forcePush.mode / statusChecks.required / conversation.resolution 三个 opaque → unproven（RP111）
//  21. unsafe-plus-opaque.json                      —— bypassable 与 opaque 并存：已证实的违规优先 → bypassable（RP102 + RP111）
//
// 每个场景都断言「结论 + 退出码 + 规则码数组」，对不上就以退出码 1 结束 —— 演示本身也是一次端到端校验。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditPolicy, validatePolicy, render, exitCodeForVerdict, EXIT_CODES } from '../src/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = (name) => JSON.parse(readFileSync(join(HERE, 'fixtures', name), 'utf8'));

const SOUND = EXIT_CODES.SOUND;
const BYP = EXIT_CODES.BYPASSABLE;
const UNP = EXIT_CODES.UNPROVEN;

const SCENARIOS = [
  { file: 'minimal.json', verdict: 'sound', exit: SOUND, codes: [], note: '默认严格口径（十项安全默认值）' },
  { file: 'sound-strict.json', verdict: 'sound', exit: SOUND, codes: [], note: '显式写全的严格口径' },
  { file: 'rp101-force-push-allowed.json', verdict: 'bypassable', exit: BYP, codes: ['RP101'], note: 'forcePush.mode=allowed：non_fast_forward 闸关闭' },
  { file: 'rp102-deletion-allowed.json', verdict: 'bypassable', exit: BYP, codes: ['RP102'], note: 'deletion.mode=allowed：deletion 闸关闭' },
  { file: 'rp103-direct-push-allowed.json', verdict: 'bypassable', exit: BYP, codes: ['RP103'], note: 'directPush.mode=allowed：pull_request 闸关闭' },
  { file: 'rp104-approval-not-required.json', verdict: 'bypassable', exit: BYP, codes: ['RP104'], note: 'reviews.required=disabled：0 审批的 PR 也能合并' },
  { file: 'rp105-stale-approval-kept.json', verdict: 'bypassable', exit: BYP, codes: ['RP105'], note: 'reviews.staleDismissal=keep：过期审批仍计入' },
  { file: 'rp106-codeowner-not-required.json', verdict: 'bypassable', exit: BYP, codes: ['RP106'], note: 'reviews.codeowners=false：不要求 CODEOWNERS 审查' },
  { file: 'rp107-status-checks-not-required.json', verdict: 'bypassable', exit: BYP, codes: ['RP107'], note: 'statusChecks.required=false：检查未通过也能合并' },
  { file: 'rp108-strict-up-to-date-off.json', verdict: 'bypassable', exit: BYP, codes: ['RP108'], note: 'statusChecks.strict=false：落后基线可直接合并' },
  { file: 'rp109-conversation-resolution-off.json', verdict: 'bypassable', exit: BYP, codes: ['RP109'], note: 'conversation.resolution=false：未解决会话不阻断合并' },
  { file: 'rp110-admin-bypass.json', verdict: 'bypassable', exit: BYP, codes: ['RP110'], note: 'admins.enforced=false：admin 直接放行 bypassedBy=admin' },
  { file: 'masked-admin-by-forcepush.json', verdict: 'bypassable', exit: BYP, codes: ['RP101', 'RP110'], note: 'RP101 controlled、RP110 被遮蔽（masked）' },
  { file: 'dormant-stale-and-codeowner.json', verdict: 'bypassable', exit: BYP, codes: ['RP104'], note: 'RP105 / RP106 休眠（上游 RP104 已覆盖）' },
  { file: 'dormant-strict-by-checks-off.json', verdict: 'bypassable', exit: BYP, codes: ['RP107'], note: 'RP108 休眠（上游 RP107 已覆盖）' },
  { file: 'multi-bypass.json', verdict: 'bypassable', exit: BYP, codes: ['RP102', 'RP103', 'RP104', 'RP107', 'RP109'], note: '五处偏离叠加' },
  { file: 'multi-bypass-all.json', verdict: 'bypassable', exit: BYP, codes: ['RP101', 'RP102', 'RP103', 'RP104', 'RP107', 'RP109', 'RP110'], note: '七处偏离叠加（RP110 被遮蔽）' },
  { file: 'rp111-opaque-admins.json', verdict: 'unproven', exit: UNP, codes: ['RP111'], note: 'admins.enforced=opaque：弃权' },
  { file: 'rp111-opaque-reviews.json', verdict: 'unproven', exit: UNP, codes: ['RP111'], note: 'reviews.required=opaque：弃权' },
  { file: 'rp111-opaque-multi.json', verdict: 'unproven', exit: UNP, codes: ['RP111'], note: '三个 dial 为 opaque：多处弃权' },
  { file: 'unsafe-plus-opaque.json', verdict: 'bypassable', exit: BYP, codes: ['RP102', 'RP111'], note: 'bypassable 与 opaque 并存：已证实的违规优先' },
];

// 详细报告只打印 4 个代表场景（sound / 单缺陷 / masked 遮蔽归因 / opaque），其余在总结里一行带过。
const DETAILED = new Set([
  'sound-strict.json',
  'rp103-direct-push-allowed.json',
  'masked-admin-by-forcepush.json',
  'rp111-opaque-multi.json',
]);

const detail = [];
const rows = [];
let failures = 0;

for (const sc of SCENARIOS) {
  const result = auditPolicy(validatePolicy(FIX(sc.file)));
  const code = exitCodeForVerdict(result.verdict);
  const codes = result.findings.map((f) => f.code);
  const ok = result.verdict === sc.verdict && code === sc.exit && JSON.stringify(codes) === JSON.stringify(sc.codes);
  if (!ok) failures += 1;
  rows.push({
    file: sc.file, verdict: result.verdict, exit: code, codes,
    expectVerdict: sc.verdict, expectExit: sc.exit, expectCodes: sc.codes, ok, note: sc.note,
  });
  if (DETAILED.has(sc.file)) detail.push(render(result, 'text'));
}

const lines = [];
lines.push('rulesetproof 演示：二十一份 GitHub 分支保护 / ruleset 策略，三种结论（全部离线，零网络）');
lines.push('');
lines.push(detail.join('\n\n'));
lines.push('');
lines.push('── 场景小结 ──────────────────────────────────────────');
for (const r of rows) {
  const mark = r.ok ? '✔' : '✘';
  const expect = r.ok ? '' : `（期望 ${r.expectVerdict} / 退出码 ${r.expectExit} / 规则码 ${r.expectCodes.join('+') || '无'}）`;
  lines.push(`  ${mark} ${r.file.padEnd(42)} ${r.verdict.padEnd(10)} 退出码 ${r.exit}  ${r.note}${expect}`);
}
lines.push(failures === 0 ? `${SCENARIOS.length} 个场景全过` : `${failures} 个场景不符（共 ${SCENARIOS.length} 个）`);
lines.push(`退出码 ${failures === 0 ? 0 : 1}`);

process.stdout.write(`${lines.join('\n')}\n`);
process.exitCode = failures === 0 ? 0 : 1;
