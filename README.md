# rulesetproof

审一份「GitHub 分支保护 / repository ruleset 策略」声明本身：**结构证明**（只看策略 dial）与**见证搜索**（构造具体推送 / 删除 / 合并尝试 + 真跑参考渲染器与确定性求值器）两层独立证据交叉核对，回答一个问题：

> 这份策略声称把守的保护闸，有没有一次具体尝试被放行、却越过了它？

结论三值：`sound`（0）· `bypassable`（1）· `unproven`（3）；用法或策略结构不合法退出 2。**「不知道」永远不折叠成 `sound`**。

## 为什么

GitHub 自带 ruleset / branch protection 的配置页面、`gh api` 导出、各种合规扫描器与策略即代码工具（OPA / Conftest 规则包、drift 检测、批量套用脚本）检查的是**线上已经配好的 ruleset**：有没有开 required review、有没有勾 dismiss stale reviews、有没有限制 force push。

但平台方 / 安全团队真正要审的往往是另一件东西：**一条写在文档、规范或组织基线里的分支保护策略声明**——强推是否禁止、删除是否禁止、是否必须走 PR、合并是否要求至少一个有效审批、追加提交后过期审批是否失效、受保护路径是否要求 CODEOWNERS 审查、必需状态检查是否要求通过、是否要求分支与基线同步、未解决会话是否阻断合并、管理员是否同样受约束。这类声明通常不是一份线上 JSON，而是一组「意图 dial」；没有工具能回答「它到底封死了什么、哪一道闸存在一条被放行的反例尝试」。

rulesetproof 把策略声明当作被审对象：

- **两层独立证据**：结构证明只读 dial 推 10 条义务；见证搜索为每个缺口构造一次**具体尝试**（`contributor` 强推 `main`、合并 0 审批的 PR、`admin` 强推 `main` …），把声明按参考语义渲染成保护声明，在一份固定规范仓库上真跑求值器。两层同向才出结论，矛盾则弃权（`RP112`）。
- **见证必须受控归因**：每条见证都做反事实实验——只把根因 dial 改回默认值，该尝试必须不再被放行；被其它偏离 dial 遮蔽时，隔离其它偏离 dial 后独立复现并如实标注 `masked`。宁可不发，也不给错误归因。
- **可复现**：报告里直接给出尝试、逐闸观测（每道闸三态、有效审批数、过期审批计数、是否 `bypassedBy=admin`）与归因。
- **零依赖、离线、确定性**：不读网络、不看时钟、不连 GitHub API，Node ≥ 20.6。

## 快速开始

```bash
npm test          # 113 个用例（11 个测试文件）
node bin/rulesetproof.mjs audit examples/fixtures/sound-strict.json
node bin/rulesetproof.mjs audit examples/fixtures/rp101-force-push-allowed.json
node bin/rulesetproof.mjs rules
node bin/rulesetproof.mjs explain RP105
```

## 被审对象：`rulesetproof.policy.v1`

```json
{
  "schema": "rulesetproof.policy.v1",
  "name": "baseline-strict",
  "forcePush": { "mode": "blocked" },
  "deletion": { "mode": "blocked" },
  "directPush": { "mode": "pr-only" },
  "reviews": { "required": "enabled", "staleDismissal": "dismiss", "codeowners": true },
  "statusChecks": { "required": true, "strict": true },
  "conversation": { "resolution": true },
  "admins": { "enforced": true }
}
```

10 个 dial，任一可写 `"opaque"`（表示该处行为不在模型内 → 结论 `unproven`，对应发现 `RP111`）：

| dial | 取值 | 严格默认值 | 含义 |
|---|---|---|---|
| `forcePush.mode` | `blocked` / `allowed` | `blocked` | 是否禁止强推受保护分支（`non_fast_forward` 闸） |
| `deletion.mode` | `blocked` / `allowed` | `blocked` | 是否禁止删除受保护分支（`deletion` 闸） |
| `directPush.mode` | `pr-only` / `allowed` | `pr-only` | 是否只接受 PR 合并、拒绝直接推送（`pull_request` 闸） |
| `reviews.required` | `enabled` / `disabled` | `enabled` | 合并 PR 是否要求至少 1 个有效审批（`requiredApprovingReviewCount` = 1 / 0） |
| `reviews.staleDismissal` | `dismiss` / `keep` | `dismiss` | 追加提交后过期审批是否失效（`dismissStaleReviewsOnPush`） |
| `reviews.codeowners` | `true` / `false` | `true` | 改动受保护路径的 PR 是否必须有 CODEOWNERS 审批（`requireCodeOwnerReview`） |
| `statusChecks.required` | `true` / `false` | `true` | 合并 PR 是否要求必需状态检查通过（`required_status_checks` 闸） |
| `statusChecks.strict` | `true` / `false` | `true` | PR 分支是否必须与基线同步（`strictRequiredStatusChecksPolicy`） |
| `conversation.resolution` | `true` / `false` | `true` | 合并前是否要求所有评审会话已解决（`required_conversation_resolution` 闸） |
| `admins.enforced` | `true` / `false` | `true` | 管理员是否同样受全部闸约束（`enforce_admins` / `bypass_actors`） |

未知字段、未知取值、类型不对一律 `PolicyError`（退出 2），不静默回落默认值。

策略在一份固定的**规范仓库**上求值：`acme/service`，受保护分支 `main`，CODEOWNERS `@acme/security`（受保护路径 `src/auth/session.js`），参与者 `contributor`（普通成员）与 `admin`（管理员）。四类动作：直接推送 `push`、强推 `force-push`、删除分支 `delete`、合并 PR `merge`（带 6 个字段的 PR 状态：`approvals` / `staleApprovals` / `codeownerApproved` / `checksPassing` / `upToDate` / `unresolvedConversations`）。

## 示例输出

```console
$ node bin/rulesetproof.mjs audit examples/fixtures/sound-strict.json
策略：sound-strict
结论：✔ sound（结构证明 sound｜见证 0 条｜发现 0 条）

未发现任何会改变结论的发现。
结构证明的每条义务都成立，见证搜索也未构造出「被放行、却越过强推 / 删除 / PR 要求 / 审批 / CODEOWNERS / 状态检查 / 严格最新 / 会话解决 / 管理员豁免闸」的尝试。
退出码：0
```

```console
$ node bin/rulesetproof.mjs audit examples/fixtures/rp101-force-push-allowed.json
策略：rp101-force-push-allowed
结论：✘ bypassable（结构证明 unsound｜见证 1 条｜发现 1 条）

── 会改变结论的发现（1）──────────────────────────────
  [严重] RP101 force-push-allowed（历史与删除层）
      尝试 contributor 强推 → main 被放行：forcePush.mode=allowed 关闭了 non_fast_forward 闸，受保护分支的历史可以被改写
      尝试：contributor 强推 → main
      观测：放行（bypassedBy=无）｜闸门：禁止强推：未要求（闸门关闭）｜拦截闸：无
      归因：只把 forcePush.mode 改回默认值，该尝试不再被放行（受控）

退出码：1
```

```console
$ node bin/rulesetproof.mjs audit examples/fixtures/rp110-admin-bypass.json
策略：rp110-admin-bypass
结论：✘ bypassable（结构证明 unsound｜见证 1 条｜发现 1 条）

── 会改变结论的发现（1）──────────────────────────────
  [严重] RP110 admin-bypass-allowed（豁免层）
      尝试 admin 强推 → main 被放行且 bypassedBy=admin：admins.enforced=false 让管理员绕过全部分支保护闸
      尝试：admin 强推 → main
      观测：放行（bypassedBy=admin）｜闸门：未逐闸求值（管理员豁免）｜拦截闸：无
      归因：只把 admins.enforced 改回默认值，该尝试不再被放行（受控）

退出码：1
```

```console
$ node bin/rulesetproof.mjs audit examples/fixtures/rp111-opaque-multi.json
策略：rp111-opaque-multi
结论：？ unproven（结构证明 unproven｜见证 0 条｜发现 1 条）

── 模型外行为与弃权（1）────────────────────────────
  [未决] RP111 opaque-dial（元层）
      策略声明了模型外行为：forcePush.mode、statusChecks.required、conversation.resolution

  声明为 opaque 的 dial：forcePush.mode、statusChecks.required、conversation.resolution
  这些地方的行为无法从策略文本判读；结论为 unproven —— 本工具不把「不知道」当成「没问题」。

退出码：3
```

```console
$ node bin/rulesetproof.mjs audit examples/fixtures/multi-bypass-all.json --quiet
结论：bypassable
退出码：1
```

```console
$ node bin/rulesetproof.mjs audit examples/fixtures/invalid-schema.json
错误：schema 必须是 "rulesetproof.policy.v1"（收到 "rulesetproof.policy.v2"）
退出码：2
```

## 两层独立证据

1. **结构证明**（`src/proof.mjs`，只看 dial，不构造尝试、不 import 渲染器 / 求值器 / 见证搜索）推 10 条义务：
   `P-FORCE-PUSH-BLOCKED` · `P-DELETION-BLOCKED` · `P-DIRECT-PUSH-BLOCKED` · `P-APPROVAL-REQUIRED` · `P-STALE-APPROVAL-DISMISSED` · `P-CODEOWNER-REVIEW-REQUIRED` · `P-STATUS-CHECKS-REQUIRED` · `P-STRICT-UP-TO-DATE` · `P-CONVERSATION-RESOLUTION-REQUIRED` · `P-ADMIN-BYPASS-DENIED`，外加每个 opaque dial 一条 `OPAQUE-<dial>`。
   休眠缺口（不要求审批时的过期审批 / CODEOWNERS 审查、没有必需检查时的严格 up-to-date）判 **sound**，由上游规则码（RP104 / RP107）单独记录，不重复报。
2. **见证搜索**（`src/witness.mjs`，构造具体尝试 → `renderProtection` → `repoFor` → 真跑 `engine.evaluateAttempt`）为每个偏离默认值的 dial 构造专用探针，只在「尝试被放行 && 逐闸观测命中本 dial 机制」且**受控归因成立**时出见证（受控或遮蔽）。
3. **交叉核对**（`src/audit.mjs` 的 `crossCheck`）四条判据任一成立 → `RP112` 弃权：义务 unsound 却无见证 / 有见证却 proof sound / 带形态的发现缺对应形态见证 / 见证对应义务不是 unsound。

## 规则码总表

| 规则码 | 层级 | 严重度 | 标题 | 判什么 |
|---|---|---|---|---|
| `RP101` | history | critical | force-push-allowed | 允许强推受保护分支（`forcePush.mode=allowed`），`non_fast_forward` 闸关闭，已合并的历史可被改写 |
| `RP102` | history | critical | deletion-allowed | 允许删除受保护分支（`deletion.mode=allowed`），`deletion` 闸关闭，`main` 可被直接删掉 |
| `RP103` | access | critical | direct-push-allowed | 不要求走 PR（`directPush.mode=allowed`），`pull_request` 闸关闭，提交绕过全部 PR 审查直接落到 `main` |
| `RP104` | review | critical | approval-not-required | 合并 PR 不要求审批（`reviews.required=disabled`），0 个审批的 PR 也能合并 |
| `RP105` | review | error | stale-approval-kept | 过期审批仍计入有效审批（`reviews.staleDismissal=keep`），追加提交后的旧批准仍可用来合并 |
| `RP106` | review | error | codeowner-review-not-required | 不要求 CODEOWNERS 审查（`reviews.codeowners=false`），改动 `src/auth/session.js` 的 PR 未获批准也能合并 |
| `RP107` | checks | error | status-checks-not-required | 不要求必需状态检查（`statusChecks.required=false`），检查未通过的 PR 也能合并 |
| `RP108` | checks | error | strict-up-to-date-off | 不要求分支与基线同步（`statusChecks.strict=false`），落后 `main` 的 PR 不必先同步即可合并 |
| `RP109` | merge | error | conversation-resolution-off | 不要求解决评审会话（`conversation.resolution=false`），有未解决会话的 PR 也能合并 |
| `RP110` | bypass | critical | admin-bypass-allowed | 管理员可绕过全部分支保护（`admins.enforced=false`），`admin` 的强推 / 删除 / 直推 / 合并一律放行（`bypassedBy=admin`） |
| `RP111` | meta | unproven | opaque-dial | 策略声明了模型外行为（opaque dial），结论弃权 |
| `RP112` | meta | unproven | proof-witness-contradiction | 结构证明与见证搜索互相矛盾，结论弃权 |

每条带见证形态的规则码（RP101–RP110）在 `examples/fixtures/` 里都有能单独隔离它的夹具，另含遮蔽形态（`masked-*`）、休眠夹具（`dormant-*`）与多缺陷组合（`multi-bypass` / `multi-bypass-all`）。

## 退出码

| 退出码 | 结论 | 含义 |
|---|---|---|
| 0 | `sound` | 未发现被放行却越过声明保护闸的尝试 |
| 1 | `bypassable` | 至少一次具体尝试被放行，却越过了所声称的保护闸 |
| 3 | `unproven` | 存在 opaque dial 或两层证据矛盾（不冒充 sound） |
| 2 | — | 用法错误 / 策略结构不合法 / 策略文件读不到或不是合法 JSON |

`--quiet` / `-q` 只折叠发现列表，输出两行：`结论：<verdict>` 与 `退出码：<N>`（退出码行永不折叠）。

## 命令行

```text
rulesetproof audit <policy.json> [--format text|json|markdown|md] [--verbose] [--quiet]
rulesetproof explain <规则码>
rulesetproof rules [--format text|json|markdown]
rulesetproof --version | --help
```

- `--format json` 输出 `rulesetproof.report.v1`（含 `verdict` / `exitCode` / `proof` / `witnessCount` / `opaqueDials` / `findings`，带见证的发现附完整 `witness`）。
- `--format markdown` 输出义务表、发现表与可复现尝试见证。
- `--verbose` 在文本报告里追加见证类型、根因 dial、生效顶层规则数与全部结构证明义务。

## 同类对比

| 工具 | 规模（调研时） | 被审对象 | 方法 |
|---|---|---|---|
| GitHub 自带 ruleset / branch protection | — | 线上已配的 ruleset | 配置页面 / 审计日志 |
| OPA / Conftest 规则包 | 数千★ | 线上导出的配置 JSON | 策略即代码断言 |
| 各类 ruleset 合规 / drift 扫描器 | 数十★ | 线上 ruleset / 组织策略 | 只读比对 / 批量套用 / 报告 |
| **rulesetproof** | 本仓 | **分支保护策略声明本身（10 dial）** | **结构证明 × 反例尝试见证（受控归因）× 三值结论** |

这些工具回答「这份线上配置有没有问题 / 和基线一不一致」，rulesetproof 回答「这条策略声称的闸，有没有一次具体尝试能越过」。

## 测试与门禁

七道门禁一键：`npm run gates`（= `test` → `sync` → `check:readme` → `mutate` → `stress` → `crosscheck` → `demo`）：

| 脚本 | 检查什么 |
|---|---|
| `npm test` | 113 个用例（11 个测试文件，`node:test`） |
| `npm run sync` | 规则码在 rules / witness / audit / README 四处一致；15 个模块依赖分层与 ARCHITECTURE.md 一致；每条 fixture 规则被 21 份合法夹具命中 |
| `npm run check:readme` | README 每个 ```console 块真跑逐字节一致、末行退出码一致；`113 = 113 = 文档` 三向对齐；前后项目树 sha256 一致 |
| `npm run mutate` | 源码变异测试（每条变异必须被指定用例杀死）+ 对账脚本受控实验（故意改坏同步门禁，必须报红） |
| `npm run stress` | 全量 CLI 命令 × 3 轮逐字节稳定 + 库级确定性 + 比对器受控实验 |
| `npm run crosscheck` | 独立重实现的参考求值器与参考结构证明：语义向量、策略 × 尝试求值网格、夹具见证参考重放 + 机制谓词 + 受控归因、网格不变量、受控实验 |
| `npm run demo` | 21 场景端到端演示 |

## 限制（故意不收的观察）

- **真实 GitHub 状态**：不调用 GitHub API、不读线上 rulesets / branch protection、不做 drift 比对、不评估组织级 ruleset 继承。
- **规范仓库固定**：owner / name / 分支 / CODEOWNERS 路径 / 参与者是模型的一部分，不接受自定义仓库；要审别的仓库需改 `repo.mjs`。
- **审批人数档位**：模型固定「开启必需审批 = 至少 1 个有效审批」，不建模 2–6 人档位。
- **合并队列 / ruleset evaluate 模式 / 部署保护（environments）/ 标签保护 / fork 同步 / `lock_branch` / 线性历史** 不在模型内。
- **`bypass_actors` 细粒度**：只建模管理员豁免（`admins.enforced`），不区分仅 `pull_request` 绕过与 always 绕过。
- **保护过严导致正常流程走不通**（可用性）不在结论里 —— 本工具只回答「声称把守的闸是否真的挡住了越界尝试」。

## 目录

```text
bin/rulesetproof.mjs    CLI 入口
src/                   15 个模块（L0–L6，见 ARCHITECTURE.md）
examples/fixtures/     37 份夹具（21 合法 + 16 非法）
examples/demo.mjs      21 场景演示
scripts/               五道门禁脚本
test/                  11 个测试文件、113 个用例
```

依赖清单：**零运行时依赖**，仅需 Node.js ≥ 20.6（ESM）。`npm install` 无需联网安装任何包；离线可用。

## License

MIT © 2026 LanYangYangCN
