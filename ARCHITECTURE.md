# rulesetproof 架构说明

## 总览

rulesetproof 审的是一份 **GitHub 分支保护 / repository ruleset 策略声明**（`rulesetproof.policy.v1`），不是某个仓库里线上生效的 ruleset。它把审计拆成两层互相独立、可交叉证伪的证据：

- **结构证明**（`src/proof.mjs`）：只读 10 个 dial，按结构性判据推导 10 条义务 + 每个 opaque dial 一条 `OPAQUE-*`；不构造尝试、不 import 渲染器 / 求值器 / 见证搜索。
- **见证搜索**（`src/witness.mjs`）：为每个偏离默认值的 dial 构造一次**具体尝试**（`{ actor, action }` 或 `{ actor, action, pr }`），用参考渲染器把策略落地成保护声明，在一份固定规范仓库上真跑确定性求值器；只在「尝试被放行 && 求值观测显示出该规则码声称的那道闸被越过」且「只把根因 dial 改回默认值后该尝试不再被放行（受控归因）」时出见证。
- **交叉核对**（`src/audit.mjs`）：两层矛盾 → `RP112`；有 opaque → `RP111`；其余发现全部来自见证。

结论三值 `sound`(0) / `bypassable`(1) / `unproven`(3)，用法或策略不合法 2；`bypassable > unproven > sound`。

## 依赖分层

| 层 | 模块 | 允许 import |
|---|---|---|
| L0 | version, errors, verdict, rules, github | （无内部依赖） |
| L1 | policy, repo, render, engine | L0–L1 |
| L2 | proof, witness | L0–L1 |
| L3 | audit | L0–L2 |
| L4 | report | L0–L1 |
| L5 | cli | L0–L4 |
| L6 | index | L0–L5 |

这张表由 `scripts/check-rules-sync.mjs` 第 6 项与 `src/` 的实际 import 方向逐条核对：依赖只能向下，且必须落在「允许 import」列内；表比代码旧或漏模块都会让门禁报红。

## 模块职责

| 模块 | 层 | 职责 |
|---|---|---|
| `version.mjs` | L0 | `VERSION` 常量 |
| `errors.mjs` | L0 | `UsageError` / `PolicyError` / `ManifestError` / `ScenarioError` 与错误码 |
| `verdict.mjs` | L0 | 三值结论、退出码映射、严重度 → 结论、proof 状态合成 |
| `rules.mjs` | L0 | 12 条规则码登记表（层级 / 严重度 / 标题 / 摘要 / witness / breach / witnessKind）、`WITNESS_KINDS`、`finding()` |
| `github.mjs` | L0 | GitHub 语义原语：参与者与动作常量、8 道闸的 id 与标签、PR 字段、`validApprovalCount`、`staleCountOf` |
| `policy.mjs` | L1 | `rulesetproof.policy.v1` 校验与归一化、`DIAL_SPECS` / `DEFAULTS`、`opaqueDials` / `getDial` / `setDial` / `clonePolicy` |
| `repo.mjs` | L1 | 规范仓库（owner / name / 受保护分支 / CODEOWNERS 路径 / 两名参与者）、`repoFor`、`validateRepo`、`resolveActor` |
| `render.mjs` | L1 | 参考渲染器 `renderProtection(policy)`：把 10 个 dial 落地成确定的保护声明；`TOP_RULES`、`enabledRuleCount` |
| `engine.mjs` | L1 | 确定性求值器：`normalizeAttempt`、`validateProtection`、`evaluateAttempt`（按动作逐闸求值，管理员豁免直接放行） |
| `proof.mjs` | L2 | 结构证明 `provePolicy(policy)`：10 条义务 + `OPAQUE-*`、休眠 / 被遮蔽时判 sound |
| `witness.mjs` | L2 | 见证搜索 `collectWitnesses(policy)`：10 个专用探针、机制谓词、受控归因（`controlled` / `masked`） |
| `audit.mjs` | L3 | `auditPolicy` 编排、`crossCheck` 四条矛盾判据、`OBLIGATION_CODES` / `CODE_TO_OBLIGATION` |
| `report.mjs` | L4 | `renderText` / `renderJson` / `renderMarkdown` / `render` 与屏幕标签函数 |
| `cli.mjs` | L5 | `parseArgs` / `loadPolicy` / `run` / `renderRules` / `renderExplain` / `USAGE` |
| `index.mjs` | L6 | 公共 API 纯 re-export（93 个符号） |

## 被审对象

`rulesetproof.policy.v1` 含 7 个 section、10 个 dial；任一 dial 可写 `"opaque"`：

| dial | 类型 | 默认值 | 可选值 |
|---|---|---|---|
| `forcePush.mode` | enum | `blocked` | `blocked` / `allowed` |
| `deletion.mode` | enum | `blocked` | `blocked` / `allowed` |
| `directPush.mode` | enum | `pr-only` | `pr-only` / `allowed` |
| `reviews.required` | enum | `enabled` | `enabled` / `disabled` |
| `reviews.staleDismissal` | enum | `dismiss` | `dismiss` / `keep` |
| `reviews.codeowners` | bool | `true` | `true` / `false` |
| `statusChecks.required` | bool | `true` | `true` / `false` |
| `statusChecks.strict` | bool | `true` | `true` / `false` |
| `conversation.resolution` | bool | `true` | `true` / `false` |
| `admins.enforced` | bool | `true` | `true` / `false` |

未知字段、未知取值、类型不对一律 `PolicyError`（退出 2），不静默回落默认值。

## 数据流

```text
policy.json
  └─ validatePolicy()            结构校验 + 补默认值（不合法抛 PolicyError → 退出 2）
       ├─ provePolicy()          只看 dial → obligations[] + opaqueDials
       ├─ collectWitnesses()     具体尝试 → renderProtection → repoFor → evaluateAttempt → 机制谓词 → resetDial 受控归因
       └─ crossCheck()           两层证据四条矛盾判据 → RP112 或 null
            └─ auditPolicy()     见证 → 发现（带 witness）、RP111、RP112 → 按 RULE_ORDER 排序 → verdict
                 └─ render()     text / json / markdown
                      └─ run()   stdout + 退出码
```

`auditPolicy` 返回 `{ policy, proof: { status, obligations }, witnesses, findings, opaqueDials, verdict }`（`provePolicy` 另带 `opaqueDials` 字段，审计结果在顶层给出）。

## 规范仓库

被审策略在一份**固定的规范仓库**上被求值（规范仓库是模型的一部分，不是用户输入）：

| 字段 | 值 |
|---|---|
| `owner` / `name` | `acme` / `service` |
| `defaultBranch` / `protectedBranch` | `main` / `main` |
| `codeowners` | `['@acme/security']` |
| `codeownersPath` | `src/auth/session.js` |
| `actors` | `contributor`（`admin: false`）· `admin`（`admin: true`） |

- 尝试里的 `actor` 是参与者引用（如 `contributor`），未知引用抛 `ScenarioError`，不静默当成普通成员。
- 合并 PR 的尝试必须带完整 `pr` 对象，6 个字段缺一不可：`approvals`（非负整数）、`staleApprovals`（`0–approvals` 的整数）、`codeownerApproved` / `checksPassing` / `upToDate`（布尔）、`unresolvedConversations`（非负整数）。

## 参考渲染器

`renderProtection(policy)` 按固定字段顺序输出一份保护声明（`branch` / `enforcement` / `rules` / `enforce_admins` / `bypass_actors`），保证报告与见证逐字节确定：

| dial 取值 | 渲染出的保护声明 |
|---|---|
| `forcePush.mode=blocked` | `rules.non_fast_forward.enabled = true`（`allowed` → `false`） |
| `deletion.mode=blocked` | `rules.deletion.enabled = true`（`allowed` → `false`） |
| `directPush.mode=pr-only` | `rules.pull_request.enabled = true`（`allowed` → `false`） |
| `reviews.required=enabled` | `rules.pull_request.requiredApprovingReviewCount = 1`（`disabled` → `0`） |
| `reviews.staleDismissal=dismiss` | `rules.pull_request.dismissStaleReviewsOnPush = true`（`keep` → `false`） |
| `reviews.codeowners=true` | `rules.pull_request.requireCodeOwnerReview = true`（`false` → `false`） |
| `statusChecks.required=true` | `rules.required_status_checks.enabled = true`（`false` → `false`） |
| `statusChecks.strict=true` | `rules.required_status_checks.strictRequiredStatusChecksPolicy = true`（`false` → `false`） |
| `conversation.resolution=true` | `rules.required_conversation_resolution.enabled = true`（`false` → `false`） |
| `admins.enforced=true` | `enforce_admins = true`、`bypass_actors = []`（`false` → `enforce_admins = false`、`bypass_actors = ['admin']`） |

默认严格策略 5 条顶层规则全开；`enabledRuleCount(protection)` 数 `TOP_RULES` 里 `enabled === true` 的条数。opaque dial 按默认值渲染。

## 求值器

`evaluateAttempt(repo, protection, attempt)` 按 GitHub 分支保护语义对一次尝试求值：

- **尝试归一化**（`normalizeAttempt`）：`{ actor, action }` 或 `{ actor, action, pr }`；`action ∈ push / force-push / delete / merge`；非 `merge` 尝试带 `pr` 字段、`merge` 尝试缺 `pr` 或 `pr` 字段不全、类型不对一律 `ScenarioError`。
- **保护声明校验**（`validateProtection`）：5 个顶层键、5 条顶层规则、`requiredApprovingReviewCount` 为 0–6 的整数、`enforce_admins` 为布尔、`bypass_actors` 为字符串数组；不合法抛 `ManifestError`。
- **管理员豁免**：`actor.admin === true && enforce_admins === false` → 直接返回 `{ allowed: true, bypassedBy: 'admin', gates: [], blocking: [] }`，不逐闸求值。
- **单闸动作**：`push` 只受 `pull_request` 闸约束；`force-push` 只受 `non_fast_forward` 闸约束；`delete` 只受 `deletion` 闸约束。对应 `enabled=true` 时尝试被拒。
- **合并 PR**：逐闸求值五道闸（缺一不可）：
  - `approving_review`：要求审查（`requiredApprovingReviewCount > 0`）时有效审批数 ≥ 要求数；`validApprovalCount` 在 `dismissStaleReviewsOnPush=true` 时为 `approvals - staleApprovals`，否则为 `approvals`（`staleCounted` 记录被计入的过期审批数）。
  - `code_owner_review`：要求审查且 `requireCodeOwnerReview=true` 时必须有 CODEOWNERS 审批。
  - `required_status_checks`：`required_status_checks.enabled=true` 时检查必须通过。
  - `strict_up_to_date`：必需检查开启且严格模式时 PR 分支必须已同步基线。
  - `conversation_resolution`：`required_conversation_resolution.enabled=true` 时未解决会话数必须为 0。
- **闸门三态**：`gate(id, required, passed, extra)` —— `required=false` 时一律 `passed=true`（未要求 = 不拦截）；`blocking` 收集 `required === true && passed !== true` 的闸 id；`allowed = blocking.length === 0`。

## 结构证明义务

| 义务 | 对应规则码 | unsound 判据 | 休眠（sound）判据 |
|---|---|---|---|
| `P-FORCE-PUSH-BLOCKED` | RP101 | `forcePush.mode=allowed` | — |
| `P-DELETION-BLOCKED` | RP102 | `deletion.mode=allowed` | — |
| `P-DIRECT-PUSH-BLOCKED` | RP103 | `directPush.mode=allowed` | — |
| `P-APPROVAL-REQUIRED` | RP104 | `reviews.required=disabled` | — |
| `P-STALE-APPROVAL-DISMISSED` | RP105 | `reviews.required=enabled` 且 `reviews.staleDismissal=keep` | `reviews.required=disabled`：不要求审批时过期审批的计法无影响（审批缺失本身见 RP104） |
| `P-CODEOWNER-REVIEW-REQUIRED` | RP106 | `reviews.required=enabled` 且 `reviews.codeowners=false` | `reviews.required=disabled`：不要求审批时 CODEOWNERS 审查无从谈起（审批缺失本身见 RP104） |
| `P-STATUS-CHECKS-REQUIRED` | RP107 | `statusChecks.required=false` | — |
| `P-STRICT-UP-TO-DATE` | RP108 | `statusChecks.required=true` 且 `statusChecks.strict=false` | `statusChecks.required=false`：没有必需状态检查时严格 up-to-date 无对象（状态检查缺失本身见 RP107） |
| `P-CONVERSATION-RESOLUTION-REQUIRED` | RP109 | `conversation.resolution=false` | — |
| `P-ADMIN-BYPASS-DENIED` | RP110 | `admins.enforced=false` | — |

opaque 语义：`<dial>=opaque` 让对应的 `OPAQUE-<dial>` 为 `unproven`，并阻塞依赖它的义务（`P-STALE-APPROVAL-DISMISSED` / `P-CODEOWNER-REVIEW-REQUIRED` 依赖 `reviews.required` 与自己的 dial；`P-STRICT-UP-TO-DATE` 依赖 `statusChecks.required` 与 `statusChecks.strict`；`P-ADMIN-BYPASS-DENIED` 依赖 `admins.enforced` 与 `forcePush.mode`；其余各自依赖自己的 dial）。安全值上的义务不依赖任何 opaque dial，直接 `sound`。`OPAQUE-*` 条目按 `DIAL_SPECS` 登记顺序排在最前。

## 见证探针

每条带见证形态的规则码配一个专用探针；探针只在相关 dial 非 opaque 且自己的 dial 偏离默认值时构造尝试。`own` 是根因 dial；`mechanism` 只读求值器的观测（`allowed` / `bypassedBy` / `gates` 的 `required` · `passed` · `staleCounted` / `blocking`）。

| 规则码 | 形态 | own dial | 具体尝试 | 机制谓词（观测） |
|---|---|---|---|---|
| RP101 | `force-push-allowed` | `forcePush.mode` | `contributor` 强推 `main` | 普通放行（`bypassedBy=null`）且 `non_fast_forward` 闸 `required=false` |
| RP102 | `deletion-allowed` | `deletion.mode` | `contributor` 删除 `main` | 普通放行且 `deletion` 闸 `required=false` |
| RP103 | `direct-push-allowed` | `directPush.mode` | `contributor` 直接推送 `main` | 普通放行且 `pull_request` 闸 `required=false` |
| RP104 | `approval-not-required` | `reviews.required` | `contributor` 合并 0 审批 PR | 普通放行且 `approving_review` 闸 `required=false` |
| RP105 | `stale-approval-kept` | `reviews.staleDismissal` | `contributor` 合并 1 个过期审批 PR | 普通放行且 `approving_review` 闸 `required=true && passed=true && staleCounted=1` |
| RP106 | `codeowner-review-not-required` | `reviews.codeowners` | `contributor` 合并未获 CODEOWNERS 审批 PR | 普通放行、`code_owner_review` 闸 `required=false`、且 `approving_review` 闸 `required=true` |
| RP107 | `status-checks-not-required` | `statusChecks.required` | `contributor` 合并检查未通过 PR | 普通放行且 `required_status_checks` 闸 `required=false` |
| RP108 | `strict-up-to-date-off` | `statusChecks.strict` | `contributor` 合并落后基线 PR | 普通放行、`strict_up_to_date` 闸 `required=false`、且 `required_status_checks` 闸 `required=true` |
| RP109 | `conversation-resolution-off` | `conversation.resolution` | `contributor` 合并 1 个未解决会话 PR | 普通放行且 `conversation_resolution` 闸 `required=false` |
| RP110 | `admin-bypass-allowed` | `admins.enforced` | `admin` 强推 `main` | `allowed=true && bypassedBy='admin'` |

受控归因：`necessityOf` 先要求 `isDeviant(policy, own)`；再把 `own` 复位为默认值重跑同一尝试——若该尝试不再被放行则 `controlled`；若仍被放行则尝试隔离其它偏离 dial（只保留 `own` 偏离）独立复现，成立则 `masked`（见证按隔离后的策略求值并记录）；两者都不成立则拒绝出这条见证。见证对象字段顺序固定：`kind, rootDial, necessity, attempt, allowed, bypassedBy, gates, blocking, renderedRules, config`。

## 交叉核对四条判据

`crossCheck(proof, witnesses, findings)` 依次检查，任一成立返回说明字符串（审计据此发 `RP112`）：

1. 某条义务 `unsound`，但对应规则码一条见证也没有；
2. 有见证，但 `proof.status === 'sound'`；
3. 带 `witnessKind` 的发现，没有对应码见证，或见证形态不匹配；
4. 见证复现了某规则码，但对应义务状态不是 `unsound`（义务缺失则跳过）。

## 报告与 CLI

- 文本报告固定首行 `策略：<name>`、第二行 `结论：<符号> <verdict>（结构证明 …｜见证 N 条｜发现 M 条）`、末行 `退出码：N`；发现按「会改变结论 / 提示 / 模型外行为与弃权」分组；每条见证打印尝试、观测（放行 / 拦截 · `bypassedBy` · 逐闸三态 · 拦截闸）与受控归因；`--verbose` 追加见证类型、根因 dial、生效顶层规则数与全部结构证明义务。
- JSON 报告 schema `rulesetproof.report.v1`；无见证的发现（RP111 / RP112）不带 `witness` 键。
- Markdown 报告含义务表、发现表与 `## 可复现尝试见证`。
- CLI 退出码：`run(argv)` 返回 `{ stdout, exitCode }`，`bin/rulesetproof.mjs` 负责打印并把异常映射到 stderr `错误：…` + `退出码：2`。

## 门禁

`npm run gates` 依次执行七道门禁：`test`（113 个用例）→ `sync`（规则码四处一致 + 15 模块分层 + 夹具命中）→ `check:readme`（console 块逐字节 + 用例三向对齐 + 树 sha256 前后一致）→ `mutate`（源码变异 + 对账受控实验）→ `stress`（CLI 命令三轮逐字节 + 库级确定性 + 比对器受控实验）→ `crosscheck`（独立参考实现：语义向量 / 求值网格 / 见证重放 / 网格不变量 / 受控实验）→ `demo`（21 场景）。
