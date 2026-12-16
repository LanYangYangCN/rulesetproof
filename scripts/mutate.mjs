#!/usr/bin/env node
// 门禁④：变异测试 —— 故意把实现改坏，验证测试真的会红（而且红在该红的用例上）。
//
// 每条变异都写清楚：
//   file/find/replace  —— 变异点（铁律 159：find 必须在目标文件里**唯一**，否则会落到别的函数上）
//   why                —— 这条变异模拟的是什么缺陷
//   expect             —— 必须由哪一条用例失败来抓（铁律 129/139：断言必须因果上由该变异直接决定）
//
// 状态：
//   被杀   —— 测试失败且失败集合里含 expect 指定的用例
//   存活   —— 全部用例仍绿（说明断言没覆盖到这条缺陷）
//   指错   —— 测试红了，但 expect 指定的用例没红（变异点或 expect 选错了）
//   无效   —— 变异点在文件里找不到，或出现不止一次
//
// 另外对 scripts/check-rules-sync.mjs 做受控实验（铁律 136）：故意把规则表 / 见证形态 /
// README / 分层表 / 夹具命中改错，确认同步门禁真的会退出非 0，而不是永远打印「通过」。
//
// 用法：
//   node scripts/mutate.mjs            # 全部变异 + 全部对账实验
//   node scripts/mutate.mjs P,Q        # 只跑 id 以 P 或 Q 开头的
//   node scripts/mutate.mjs --lint     # 只核对每条 find 是否恰好出现 1 次、每个 expect 是否是用例名

import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, cpSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const ARG = process.argv[2] ?? null;
const ONLY = ARG && ARG !== '--lint' ? ARG.split(',') : null;
const picked = (id) => !ONLY || ONLY.some((p) => id.startsWith(p));

const T = {
  // ── verdict.test.mjs ─────────────────────────────────────────
  RULES_BASIC: '规则表：12 条规则码按 RP101..RP112 登记，层级与严重度合法',
  RULES_LAYERS: '规则表：层级分布（history/access/review/checks/merge/bypass/meta）与 meta 只放弃权',
  RULES_BREACH: '规则表：BREACH_CODES 只含会改变结论且 breach=true 的规则码',
  RULES_KINDS: '规则表：WITNESS_KINDS 与带 witnessKind 的规则一一对应且无重复',
  RULES_LABELS: '规则表：LAYER_LABELS 覆盖每个层级且含中文说明',
  FINDING_UNKNOWN: 'finding：未登记的规则码抛错',
  FINDING_WITNESS: 'finding：带 witness 才出现 witness 键，字段与规则表一致',
  VERDICT_EFFECT: 'verdict：effectOfSeverity 映射（critical/error→bypassable，unproven→unproven，warning→null）',
  VERDICT_PRIORITY: 'verdict：verdictFromFindings 优先级 bypassable > unproven > sound',
  VERDICT_EXIT: 'verdict：exitCodeForVerdict 与未知结论回落 2',
  VERDICT_COMBINE: 'verdict：combineProofStatuses 合成顺序 unsound > unproven > sound',
  ERRORS: 'errors：四类错误的 name 与 code',
  VERSION_TEST: 'version：VERSION 与 package.json 一致',

  // ── github.test.mjs ──────────────────────────────────────────
  GH_CONST: 'github：常量 ACTORS / ACTOR_REFS / ACTIONS / ACTION_LABELS 固定',
  GH_GATES: 'github：GATE_IDS 8 道闸与 GATE_LABELS 一一对应',
  GH_PR: 'github：PR_FIELDS 6 个字段与 PR_REQUIRED_APPROVALS=1',
  GH_PLAIN: 'github：isPlainObject 只认普通对象',
  GH_ACTOR: 'github：actorByRef / isAdmin 语义',
  GH_APPROVAL: 'github：validApprovalCount 与 staleCountOf（dismiss 剔除过期，keep 计入）',

  // ── policy.test.mjs ──────────────────────────────────────────
  POLICY_CONST: 'policy：常量 SCHEMA / SECTIONS / OPAQUE 固定',
  POLICY_DEFAULTS: 'policy：默认值是一份严格策略（DIAL_SPECS 10 项，默认与 DEFAULTS 一致）',
  POLICY_NAMES: 'policy：DIAL_NAMES 顺序固定，ENUM / BOOL 划分正确',
  POLICY_MINIMAL: 'policy：minimal 归一为全默认值，缺 name 时为 unnamed，不修改输入',
  POLICY_ENUM: 'policy：enum dial 非法取值 / 非字符串抛 PolicyError',
  POLICY_BOOL: 'policy：bool dial 非布尔抛 PolicyError',
  POLICY_OPAQUE: 'policy：opaque 对两类 dial 都合法，opaqueDials 按登记顺序',
  POLICY_SHAPE: 'policy：未知顶层字段 / 未知节内字段 / 节类型不对 / 非对象抛 PolicyError',
  POLICY_SCHEMA_NAME: 'policy：schema 不符 / name 非空字符串校验',
  POLICY_GETSET: 'policy：getDial / setDial / clonePolicy 语义',
  POLICY_INVALID_FIX: 'policy：全部非法夹具在结构校验层抛 PolicyError',

  // ── repo.test.mjs ────────────────────────────────────────────
  REPO_CONST: 'repo：常量（owner / name / protectedBranch / codeowners / codeownersPath）固定',
  REPO_DEEP: 'repo：repoFor 返回深拷贝（改结果不影响常量与下一次调用）',
  REPO_VALIDATE: 'repo：validateRepo 拒绝缺字段 / 重复参与者 / 非对象',
  REPO_RESOLVE: 'repo：resolveActor 解析参与者，未知引用抛 ScenarioError',
  RENDER_TOP: 'render：TOP_RULES 5 条顶层规则固定',
  RENDER_DEFAULT: 'render：默认严格策略渲染 —— 5 条顶层规则全开、审批数 1、过期失效、CODEOWNERS、管理员受约束',
  RENDER_DIALS: 'render：各 dial 偏离映射到对应规则开关',
  RENDER_OPAQUE: 'render：opaque 按默认值渲染，不修改策略',
  RENDER_COUNT: 'render：enabledRuleCount 数 enabled===true 的顶层规则',

  // ── engine.test.mjs ──────────────────────────────────────────
  ENGINE_NORMALIZE: 'engine：normalizeAttempt 校验字段并拒绝不合法尝试',
  ENGINE_PR: 'engine：normalizeAttempt 对 merge 的 PR 字段逐项校验',
  ENGINE_VALIDATE: 'engine：validateProtection 拒绝非法保护声明（ManifestError）',
  ENGINE_VALIDATE_OK: 'engine：validateProtection 接受合法保护声明',
  ENGINE_STRICT: 'engine：默认严格策略下四类动作对 contributor 全部拦截',
  ENGINE_ADMIN: 'engine：管理员在 enforce_admins=true 时与 contributor 一样逐闸求值',
  ENGINE_EXEMPT: 'engine：管理员豁免 —— enforce_admins=false 时 admin 直接放行 bypassedBy=admin，不逐闸求值',
  ENGINE_MERGE: 'engine：merge 五道闸逐闸求值（approving_review 有效审批数 / staleCounted）',
  ENGINE_CODEOWNER: 'engine：merge 的 code_owner_review 只在要求审批且 requireCodeOwnerReview 时生效',
  ENGINE_STRICTUP: 'engine：merge 的 strict_up_to_date 只在必需检查开启且严格模式时生效',
  ENGINE_UNKNOWN: 'engine：未知参与者抛 ScenarioError',
  ENGINE_IMMUTABLE: 'engine：evaluateAttempt 不修改输入且确定性',

  // ── proof.test.mjs ───────────────────────────────────────────
  PROOF_DEFAULT: 'proof：默认严格策略 10 条义务全 sound，status sound，opaqueDials 空',
  PROOF_DEVIATE: 'proof：各 dial 偏离 → 对应义务 unsound 且其余义务 sound',
  PROOF_DORMANT_REV: 'proof：休眠 —— reviews.required=disabled 时 RP105/RP106 义务判 sound 并在 detail 标注',
  PROOF_DORMANT_CHK: 'proof：休眠 —— statusChecks.required=false 时 RP108 义务判 sound 并在 detail 标注',
  PROOF_OPAQUE_SINGLE: 'proof：单个 opaque dial 产生 OPAQUE-* 义务在最前并阻塞相关义务',
  PROOF_OPAQUE_MULTI: 'proof：多 opaque 的顺序与阻塞范围（opaque 义务按 dial 登记顺序排在最前）',
  PROOF_OPAQUE_SCOPE: 'proof：opaque 只阻塞相关义务，不相关义务照常判定',
  PROOF_IMMUTABLE: 'proof：provePolicy 不改输入、可重入、返回结构键序固定',

  // ── witness.test.mjs ─────────────────────────────────────────
  WITNESS_KIND: 'witness：KIND_OF_CODE 与规则表 witnessKind 一一对应，ALL_DIALS 等于 DIAL_NAMES',
  WITNESS_PROBES: 'witness：PROBE_ATTEMPTS 每条规则码的尝试固定',
  WITNESS_ISDEVIANT: 'witness：isDeviant 对默认 / opaque / 缺失返回 false，对偏离返回 true',
  WITNESS_RESET: 'witness：resetDial / isolateDial / effectiveConfig 语义与不改输入',
  WITNESS_SKIP: 'witness：默认严格策略与 opaque 策略无见证；相关 dial 为 opaque 时跳过探针',
  WITNESS_PROBE10: 'witness：10 个单缺陷探针的见证内容（根因 dial、受控归因、观测字段、message）',
  WITNESS_MASKED: 'witness：masked 归因 —— 被其它偏离 dial 遮蔽时隔离后独立复现',
  WITNESS_MASKED2: 'witness：RP101 在 admins.enforced=false 并存时仍 controlled 而 RP110 为 masked',
  WITNESS_KEYS: 'witness：见证键序固定，且见证观测可用同一策略重跑求值器复现',
  WITNESS_UNKNOWN: 'witness：未知 dial 名 resetDial / isolateDial 抛错',

  // ── audit.test.mjs ───────────────────────────────────────────
  AUDIT_OBL: 'audit：OBLIGATION_CODES 与 CODE_TO_OBLIGATION 覆盖 10 条义务与 10 条规则码',
  AUDIT_DEFAULT: 'audit：默认严格策略 —— sound，键序固定，0 见证 0 发现',
  AUDIT_SINGLE: 'audit：单缺陷策略 —— bypassable，发现与见证一一对应，subject 等于根因 dial',
  AUDIT_MULTI: 'audit：multi-bypass —— 5 条发现按规则表顺序排列，全部 controlled',
  AUDIT_MULTI_ALL: 'audit：multi-bypass-all —— 7 条发现，RP110 masked 其余 controlled，RP105/106/108 休眠',
  AUDIT_OPAQUE: 'audit：opaque 策略 —— 仅 RP111，无见证，message 列出全部 opaque dial，结论 unproven',
  AUDIT_OPAQUE_PLUS: 'audit：opaque 与真实缺陷并存 —— bypassable（unsound 优先），发现排序 RP102/RP111',
  AUDIT_CROSSCHECK: 'audit：crossCheck 四条判据各自触发并给出矛盾说明',
  AUDIT_CONSISTENT: 'audit：两层证据一致性 —— 所有合法夹具 crossCheck 为 null，无 RP112，发现与见证不矛盾',

  // ── fixtures.test.mjs ────────────────────────────────────────
  FIX_MATRIX: '夹具矩阵：37 份夹具 = 21 合法 + 16 非法，文件名与 name 一致',
  FIX_SINGLE: '夹具矩阵：单缺陷夹具 rp101..rp110 各自只命中对应规则码',
  FIX_MULTI: '夹具矩阵：multi-bypass / multi-bypass-all 的发现码与必要性分布',
  FIX_MASKED: '夹具矩阵：masked-admin-by-forcepush 的 RP101 controlled / RP110 masked',
  FIX_DORMANT: '夹具矩阵：休眠夹具（dormant-*）只命中上游规则码',
  FIX_OPAQUE: '夹具矩阵：opaque 夹具（rp111-opaque-*）只命中 RP111 且 unproven',
  FIX_UNSAFE_OPAQUE: '夹具矩阵：unsafe-plus-opaque 结论 bypassable 且发现 RP102/RP111',
  FIX_INVALID: '夹具矩阵：非法夹具全部抛 PolicyError（坏 JSON 由 JSON.parse 抛 SyntaxError）',

  // ── report.test.mjs ──────────────────────────────────────────
  REPORT_LAYER: 'report：layerShort 取标签首段，未知层级回落原名',
  REPORT_ATTEMPT: 'report：attemptLabel 覆盖四类动作与 merge 状态全字段',
  REPORT_GATE: 'report：gateLabel 三态（未要求 / 要求且通过 / 要求但未通过）',
  REPORT_OBS: 'report：observationLabel —— 放行/拦截、bypassedBy 缺省、管理员豁免、拦截闸',
  REPORT_NEC: 'report：necessityLabel 受控与遮蔽两种描述',
  REPORT_TEXT_SOUND: 'report：renderText —— sound 无发现时的屏幕文案与退出码行',
  REPORT_TEXT_BYPASS: 'report：renderText —— bypassable 分组、见证三行（尝试/观测/归因）与 verbose 展开',
  REPORT_TEXT_UNPROVEN: 'report：renderText —— unproven 分组与 opaque 说明（不把不知道当没问题）',
  REPORT_TEXT_SCREEN: 'report：renderText —— 屏幕渲染契约：退出码行永远是最后一行',
  REPORT_JSON: 'report：renderJson —— schema 与字段契约（含 witness 条件展开）',
  REPORT_MD: 'report：renderMarkdown —— 标题、结论、义务表、发现表与见证列表',
  REPORT_DISPATCH: 'report：render 按 format 分派（json / markdown / md / text 缺省）',

  // ── cli.test.mjs ─────────────────────────────────────────────
  CLI_USAGE: 'cli：USAGE 文本契约（用法 / 退出码 / schema / opaque 说明）',
  CLI_PARSE: 'cli：parseArgs 解析子命令、位置参数与选项',
  CLI_PARSE_BAD: 'cli：parseArgs 拒绝未知选项、非法 format、缺值',
  CLI_LOAD: 'cli：loadPolicy 读文件、缺路径 / 读不到 / 坏 JSON / 非法策略的错误类型',
  CLI_RUN_BASIC: 'cli：run 基础命令 —— --version / --help / 无子命令',
  CLI_AUDIT: 'cli：run audit 的 text / json / markdown 与退出码',
  CLI_QUIET: 'cli：run audit --quiet 只留结论行与退出码行',
  CLI_RULES: 'cli：run rules 的 text 与 json / markdown',
  CLI_EXPLAIN: 'cli：run explain 大小写归一、缺码与未知码',
  CLI_UNKNOWN: 'cli：run 未知子命令抛 UsageError',
  CLI_RULES_RENDER: 'cli：renderRules 文本按层级分组与计数',
  CLI_EXPLAIN_RENDER: 'cli：renderExplain 两种判据分支',
  CLI_BIN: 'cli：bin 入口 —— 正常输出与退出码',
  CLI_BIN_ERR: 'cli：bin 入口 —— 错误映射到退出码 2 且 stderr 带「退出码：2」',
  CLI_API: 'cli：API —— index.mjs 导出全部 93 个符号',
};

const MUTATIONS = [
  // ════════════════════ src/policy.mjs ════════════════════
  { id: 'P01', why: '策略 schema 版本号写错（v1 → v0）', file: 'src/policy.mjs',
    find: "export const SCHEMA = 'rulesetproof.policy.v1';", replace: "export const SCHEMA = 'rulesetproof.policy.v0';", expect: T.POLICY_CONST },
  { id: 'P02', why: 'SECTIONS 里 conversation 与 admins 对调', file: 'src/policy.mjs',
    find: "export const SECTIONS = ['forcePush', 'deletion', 'directPush', 'reviews', 'statusChecks', 'conversation', 'admins'];",
    replace: "export const SECTIONS = ['forcePush', 'deletion', 'directPush', 'reviews', 'statusChecks', 'admins', 'conversation'];", expect: T.POLICY_CONST },
  { id: 'P03', why: 'opaque 标记字面量写错（opaque → unknown）', file: 'src/policy.mjs',
    find: "export const OPAQUE = 'opaque';", replace: "export const OPAQUE = 'unknown';", expect: T.POLICY_CONST },
  { id: 'P04', why: 'forcePush.mode 的默认值从 blocked 改成 allowed（默认策略不再严格）', file: 'src/policy.mjs',
    find: "{ name: 'forcePush.mode', section: 'forcePush', key: 'mode', type: 'enum', values: ['blocked', 'allowed'], default: 'blocked' },",
    replace: "{ name: 'forcePush.mode', section: 'forcePush', key: 'mode', type: 'enum', values: ['blocked', 'allowed'], default: 'allowed' },", expect: T.POLICY_DEFAULTS },
  { id: 'P05', why: 'reviews.codeowners 的默认值从 true 改成 false', file: 'src/policy.mjs',
    find: "{ name: 'reviews.codeowners', section: 'reviews', key: 'codeowners', type: 'bool', default: true },",
    replace: "{ name: 'reviews.codeowners', section: 'reviews', key: 'codeowners', type: 'bool', default: false },", expect: T.POLICY_DEFAULTS },
  { id: 'P06', why: 'enum dial 缺省时返回第二个取值而不是默认值', file: 'src/policy.mjs',
    find: "function pickEnum(value, name, spec) {\n  if (value === undefined) return spec.default;",
    replace: "function pickEnum(value, name, spec) {\n  if (value === undefined) return spec.values[1];", expect: T.POLICY_MINIMAL },
  { id: 'P07', why: 'enum dial 报错文案漏掉 opaque 选项', file: 'src/policy.mjs',
    find: 'throw new PolicyError(`${name} 必须是 ${spec.values.join(\' / \')} 或 "opaque"（收到 ${JSON.stringify(value)}）`);',
    replace: 'throw new PolicyError(`${name} 必须是 ${spec.values.join(\' / \')}（收到 ${JSON.stringify(value)}）`);', expect: T.POLICY_ENUM },
  { id: 'P08', why: 'enum dial 不再校验取值是否在枚举里（任意字符串都收）', file: 'src/policy.mjs',
    find: 'if (typeof value !== \'string\' || !spec.values.includes(value)) {',
    replace: 'if (typeof value !== \'string\') {', expect: T.POLICY_ENUM },
  { id: 'P09', why: 'bool dial 接受字符串 "yes"', file: 'src/policy.mjs',
    find: 'if (typeof value !== \'boolean\') {', replace: 'if (typeof value !== \'boolean\' && value !== \'yes\') {', expect: T.POLICY_BOOL },
  { id: 'P10', why: 'bool dial 报错文案漏掉 opaque 选项', file: 'src/policy.mjs',
    find: 'throw new PolicyError(`${name} 必须是 true / false 或 "opaque"（收到 ${JSON.stringify(value)}）`);',
    replace: 'throw new PolicyError(`${name} 必须是 true / false（收到 ${JSON.stringify(value)}）`);', expect: T.POLICY_BOOL },
  { id: 'P11', why: '不再拒绝未知顶层字段', file: 'src/policy.mjs',
    find: 'if (!TOP_KEYS.includes(k)) throw new PolicyError(`策略里不认识的字段：${k}`);',
    replace: 'if (false) throw new PolicyError(`策略里不认识的字段：${k}`);', expect: T.POLICY_SHAPE },
  { id: 'P12', why: '不再校验 schema 版本', file: 'src/policy.mjs',
    find: 'if (raw.schema !== SCHEMA) {', replace: 'if (false) {', expect: T.POLICY_SCHEMA_NAME },
  { id: 'P13', why: '缺 name 时的默认名改成 anon', file: 'src/policy.mjs',
    find: "const name = raw.name === undefined ? 'unnamed' : raw.name;", replace: "const name = raw.name === undefined ? 'anon' : raw.name;", expect: T.POLICY_MINIMAL },
  { id: 'P14', why: 'name 允许空字符串', file: 'src/policy.mjs',
    find: "if (typeof name !== 'string' || name.length === 0) throw new PolicyError('name 必须是非空字符串');",
    replace: "if (typeof name !== 'string') throw new PolicyError('name 必须是非空字符串');", expect: T.POLICY_SCHEMA_NAME },
  { id: 'P15', why: 'section 不是对象（数组 / 字符串 / null）也放行', file: 'src/policy.mjs',
    find: '} else if (!isPlainObject(rawSection)) {', replace: '} else if (false) {', expect: T.POLICY_SHAPE },
  { id: 'P16', why: '不再拒绝节内未知字段', file: 'src/policy.mjs',
    find: 'if (!allowed.includes(k)) throw new PolicyError(`${section} 里不认识的字段：${k}`);',
    replace: 'if (false) throw new PolicyError(`${section} 里不认识的字段：${k}`);', expect: T.POLICY_SHAPE },
  { id: 'P17', why: 'opaqueDials 返回的是 key 而不是完整 dial 名', file: 'src/policy.mjs',
    find: 'if (policy?.[spec.section]?.[spec.key] === OPAQUE) out.push(spec.name);',
    replace: 'if (policy?.[spec.section]?.[spec.key] === OPAQUE) out.push(spec.key);', expect: T.POLICY_OPAQUE },
  { id: 'P18', why: 'opaqueDials 按登记顺序倒序输出', file: 'src/policy.mjs',
    find: '  for (const spec of DIAL_SPECS) {\n    if (policy?.[spec.section]?.[spec.key] === OPAQUE) out.push(spec.name);',
    replace: '  for (const spec of DIAL_SPECS.slice().reverse()) {\n    if (policy?.[spec.section]?.[spec.key] === OPAQUE) out.push(spec.name);', expect: T.POLICY_OPAQUE },
  { id: 'P19', why: 'getDial 对缺失 dial 返回 null 而不是 undefined', file: 'src/policy.mjs',
    find: 'return policy?.[section]?.[key];', replace: 'return policy?.[section]?.[key] ?? null;', expect: T.POLICY_GETSET },
  { id: 'P20', why: 'setDial 不再校验 dial 名是否登记', file: 'src/policy.mjs',
    find: 'if (!SECTIONS.includes(section) || !DIAL_NAMES.includes(name)) throw new Error(`未知 dial：${name}`);',
    replace: 'if (!SECTIONS.includes(section)) throw new Error(`未知 dial：${name}`);', expect: T.POLICY_GETSET },
  { id: 'P21', why: 'clonePolicy 浅拷贝 reviews 节', file: 'src/policy.mjs',
    find: 'reviews: { ...policy.reviews },', replace: 'reviews: policy.reviews,', expect: T.POLICY_GETSET },
  { id: 'P22', why: 'DIAL_NAMES 顺序被反转', file: 'src/policy.mjs',
    find: 'export const DIAL_NAMES = DIAL_SPECS.map((d) => d.name);',
    replace: 'export const DIAL_NAMES = DIAL_SPECS.map((d) => d.name).slice().reverse();', expect: T.POLICY_NAMES },
  { id: 'P23', why: 'ENUM_DIAL_NAMES 的过滤条件写反（type === bool）', file: 'src/policy.mjs',
    find: "export const ENUM_DIAL_NAMES = DIAL_SPECS.filter((d) => d.type === 'enum').map((d) => d.name);",
    replace: "export const ENUM_DIAL_NAMES = DIAL_SPECS.filter((d) => d.type === 'bool').map((d) => d.name);", expect: T.POLICY_NAMES },

  // ════════════════════ src/github.mjs ════════════════════
  { id: 'G01', why: 'ACTIONS 漏掉 merge', file: 'src/github.mjs',
    find: "export const ACTIONS = ['push', 'force-push', 'delete', 'merge'];",
    replace: "export const ACTIONS = ['push', 'force-push', 'delete'];", expect: T.GH_CONST },
  { id: 'G02', why: 'admin 参与者的 admin 标志写成 false', file: 'src/github.mjs',
    find: "{ ref: 'admin', kind: 'user', role: 'admin', admin: true },",
    replace: "{ ref: 'admin', kind: 'user', role: 'admin', admin: false },", expect: T.GH_CONST },
  { id: 'G03', why: 'ACTION_LABELS 的 merge 标签写错', file: 'src/github.mjs',
    find: "merge: '合并 PR',", replace: "merge: '合并',", expect: T.GH_CONST },
  { id: 'G04', why: 'ACTOR_REFS 顺序被反转', file: 'src/github.mjs',
    find: 'export const ACTOR_REFS = ACTORS.map((a) => a.ref);',
    replace: 'export const ACTOR_REFS = ACTORS.map((a) => a.ref).slice().reverse();', expect: T.GH_CONST },
  { id: 'G05', why: 'GATE_IDS 漏掉 conversation_resolution', file: 'src/github.mjs',
    find: "'required_status_checks', 'strict_up_to_date', 'conversation_resolution',",
    replace: "'required_status_checks', 'strict_up_to_date',", expect: T.GH_GATES },
  { id: 'G06', why: 'GATE_LABELS 的 deletion 标签写错', file: 'src/github.mjs',
    find: "deletion: '禁止删除分支',", replace: "deletion: '禁止删除',", expect: T.GH_GATES },
  { id: 'G07', why: 'PR_FIELDS 漏掉 upToDate', file: 'src/github.mjs',
    find: "'approvals', 'staleApprovals', 'codeownerApproved', 'checksPassing', 'upToDate', 'unresolvedConversations',",
    replace: "'approvals', 'staleApprovals', 'codeownerApproved', 'checksPassing', 'unresolvedConversations',", expect: T.GH_PR },
  { id: 'G08', why: 'PR_REQUIRED_APPROVALS 从 1 改成 2', file: 'src/github.mjs',
    find: 'export const PR_REQUIRED_APPROVALS = 1;', replace: 'export const PR_REQUIRED_APPROVALS = 2;', expect: T.GH_PR },
  { id: 'G09', why: 'isPlainObject 把数组也当成普通对象', file: 'src/github.mjs',
    find: "return v !== null && typeof v === 'object' && !Array.isArray(v);",
    replace: "return v !== null && typeof v === 'object';", expect: T.GH_PLAIN },
  { id: 'G10', why: 'actorByRef 查不到时返回 undefined 而不是 null', file: 'src/github.mjs',
    find: 'return ACTORS.find((a) => a.ref === ref) ?? null;',
    replace: 'return ACTORS.find((a) => a.ref === ref) ?? undefined;', expect: T.GH_ACTOR },
  { id: 'G11', why: 'isAdmin 只要参与者存在就判管理员', file: 'src/github.mjs',
    find: 'return actor !== null && actor.admin === true;', replace: 'return actor !== null;', expect: T.GH_ACTOR },
  { id: 'G12', why: 'validApprovalCount 在 keep 时也剔除过期审批', file: 'src/github.mjs',
    find: "return staleDismissal === 'dismiss' ? approvals - staleApprovals : approvals;",
    replace: 'return approvals - staleApprovals;', expect: T.GH_APPROVAL },
  { id: 'G13', why: 'staleCountOf 在 dismiss 时也返回过期数', file: 'src/github.mjs',
    find: "return staleDismissal === 'keep' ? staleApprovals : 0;",
    replace: 'return staleApprovals;', expect: T.GH_APPROVAL },

  // ════════════════════ src/verdict.mjs ════════════════════
  { id: 'V01', why: 'UNPROVEN 的退出码从 3 改成 4', file: 'src/verdict.mjs',
    find: '  UNPROVEN: 3,', replace: '  UNPROVEN: 4,', expect: T.VERDICT_EXIT },
  { id: 'V02', why: 'VERDICTS.SOUND 字面量写错（sound → ok）', file: 'src/verdict.mjs',
    find: "  SOUND: 'sound',", replace: "  SOUND: 'ok',", expect: T.VERDICT_EXIT },
  { id: 'V03', why: 'effectOfSeverity 把 error 当成不改变结论（只认 critical）', file: 'src/verdict.mjs',
    find: "if (severity === 'critical' || severity === 'error') return VERDICTS.BYPASSABLE;",
    replace: "if (severity === 'critical') return VERDICTS.BYPASSABLE;", expect: T.VERDICT_EFFECT },
  { id: 'V04', why: 'effectOfSeverity 不再把 unproven 映射成 unproven', file: 'src/verdict.mjs',
    find: "if (severity === 'unproven') return VERDICTS.UNPROVEN;", replace: 'if (false) return VERDICTS.UNPROVEN;', expect: T.VERDICT_EFFECT },
  { id: 'V05', why: 'verdictFromFindings 不立即返回 bypassable（可能被后面的 unproven 覆盖）', file: 'src/verdict.mjs',
    find: 'if (effect === VERDICTS.BYPASSABLE) return VERDICTS.BYPASSABLE;',
    replace: 'if (effect === VERDICTS.BYPASSABLE) verdict = VERDICTS.BYPASSABLE;', expect: T.VERDICT_PRIORITY },
  { id: 'V06', why: 'exitCodeForVerdict 未知结论回落 0 而不是 2', file: 'src/verdict.mjs',
    find: 'return EXIT_CODES.USAGE;', replace: 'return EXIT_CODES.SOUND;', expect: T.VERDICT_EXIT },
  { id: 'V07', why: 'combineProofStatuses 先判 unproven 再判 unsound（优先级颠倒）', file: 'src/verdict.mjs',
    find: "if (statuses.includes('unsound')) return 'unsound';\n  if (statuses.includes('unproven')) return 'unproven';",
    replace: "if (statuses.includes('unproven')) return 'unproven';\n  if (statuses.includes('unsound')) return 'unsound';", expect: T.VERDICT_COMBINE },

  // ════════════════════ src/errors.mjs ════════════════════
  { id: 'E01', why: 'ERR_POLICY 错误码字面量写错', file: 'src/errors.mjs',
    find: "export const ERR_POLICY = 'ERR_POLICY';", replace: "export const ERR_POLICY = 'ERR_POLICY_X';", expect: T.ERRORS },
  { id: 'E02', why: 'PolicyError 的 name 写成 Policy', file: 'src/errors.mjs',
    find: "this.name = 'PolicyError';", replace: "this.name = 'Policy';", expect: T.ERRORS },
  { id: 'E03', why: 'ManifestError 的 code 用成 ERR_SCENARIO', file: 'src/errors.mjs',
    find: 'this.code = ERR_MANIFEST;', replace: 'this.code = ERR_SCENARIO;', expect: T.ERRORS },
  { id: 'E04', why: 'ScenarioError 的 code 用成 ERR_USAGE', file: 'src/errors.mjs',
    find: 'this.code = ERR_SCENARIO;', replace: 'this.code = ERR_USAGE;', expect: T.ERRORS },

  // ════════════════════ src/version.mjs ════════════════════
  { id: 'VE01', why: 'VERSION 改成 0.1.1（与 package.json 不一致）', file: 'src/version.mjs',
    find: "export const VERSION = '0.1.0';", replace: "export const VERSION = '0.1.1';", expect: T.VERSION_TEST },

  // ════════════════════ src/rules.mjs ════════════════════
  { id: 'R01', why: 'LAYERS 漏掉 bypass 层', file: 'src/rules.mjs',
    find: "export const LAYERS = ['history', 'access', 'review', 'checks', 'merge', 'bypass', 'meta'];",
    replace: "export const LAYERS = ['history', 'access', 'review', 'checks', 'merge', 'meta'];", expect: T.RULES_LAYERS },
  { id: 'R02', why: 'LAYER_LABELS 的 history 标签写错', file: 'src/rules.mjs',
    find: "history: '历史与删除层 —— 强推改写历史与删除受保护分支',",
    replace: "history: '历史与删除层 —— 强推与删除',", expect: T.RULES_LABELS },
  { id: 'R03', why: 'DECIDING_SEVERITIES 漏掉 unproven', file: 'src/rules.mjs',
    find: "export const DECIDING_SEVERITIES = ['critical', 'error', 'unproven'];",
    replace: "export const DECIDING_SEVERITIES = ['critical', 'error'];", expect: T.RULES_LAYERS },
  { id: 'R04', why: 'RP101 的严重度从 critical 改成 error', file: 'src/rules.mjs',
    find: "{ code: 'RP101', layer: 'history', severity: 'critical', title: 'force-push-allowed',",
    replace: "{ code: 'RP101', layer: 'history', severity: 'error', title: 'force-push-allowed',", expect: T.RULES_BASIC },
  { id: 'R05', why: 'RP105 的层级从 review 改成 checks', file: 'src/rules.mjs',
    find: "{ code: 'RP105', layer: 'review', severity: 'error',", replace: "{ code: 'RP105', layer: 'checks', severity: 'error',", expect: T.RULES_BASIC },
  { id: 'R06', why: 'RP111 标成 breach=true', file: 'src/rules.mjs',
    find: "witness: 'fixture', breach: false, witnessKind: null },\n  { code: 'RP112',",
    replace: "witness: 'fixture', breach: true, witnessKind: null },\n  { code: 'RP112',", expect: T.RULES_LAYERS },
  { id: 'R07', why: 'RP112 的 witness 从 mutation 改成 fixture', file: 'src/rules.mjs',
    find: "witness: 'mutation', breach: false, witnessKind: null },",
    replace: "witness: 'fixture', breach: false, witnessKind: null },", expect: T.RULES_BASIC },
  { id: 'R08', why: 'BREACH_CODES 漏掉 error 严重度的规则码', file: 'src/rules.mjs',
    find: "RULES.filter((r) => r.breach && (r.severity === 'critical' || r.severity === 'error')).map((r) => r.code),",
    replace: "RULES.filter((r) => r.breach && r.severity === 'critical').map((r) => r.code),", expect: T.RULES_BREACH },
  { id: 'R09', why: 'WITNESS_KINDS 出现重复形态（deletion-allowed 写成 force-push-allowed）', file: 'src/rules.mjs',
    find: "'force-push-allowed', 'deletion-allowed', 'direct-push-allowed', 'approval-not-required', 'stale-approval-kept',",
    replace: "'force-push-allowed', 'force-push-allowed', 'direct-push-allowed', 'approval-not-required', 'stale-approval-kept',", expect: T.RULES_KINDS },
  { id: 'R10', why: 'finding 无条件展开 witness 键（无见证时键存在且值为 undefined）', file: 'src/rules.mjs',
    find: '...(witness ? { witness } : {}),', replace: 'witness,', expect: T.FINDING_WITNESS },
  { id: 'R11', why: 'finding 未登记的规则码不再抛错', file: 'src/rules.mjs',
    find: 'if (!rule) throw new Error(`未登记的规则码：${code}`);',
    replace: 'if (false) throw new Error(`未登记的规则码：${code}`);', expect: T.FINDING_UNKNOWN },

  // ════════════════════ src/repo.mjs ════════════════════
  { id: 'RE01', why: '规范仓库 owner 写错（acme → acme2）', file: 'src/repo.mjs',
    find: "  owner: 'acme',", replace: "  owner: 'acme2',", expect: T.REPO_CONST },
  { id: 'RE02', why: 'PROTECTED_BRANCH 写成 master', file: 'src/repo.mjs',
    find: "export const PROTECTED_BRANCH = 'main';", replace: "export const PROTECTED_BRANCH = 'master';", expect: T.REPO_CONST },
  { id: 'RE03', why: 'CODEOWNERS_PATH 扩展名写错', file: 'src/repo.mjs',
    find: "export const CODEOWNERS_PATH = 'src/auth/session.js';", replace: "export const CODEOWNERS_PATH = 'src/auth/session.ts';", expect: T.REPO_CONST },
  { id: 'RE04', why: 'repoFor 的 codeowners 共享常量数组（浅拷贝）', file: 'src/repo.mjs',
    find: 'codeowners: [...REPO.codeowners],', replace: 'codeowners: REPO.codeowners,', expect: T.REPO_DEEP },
  { id: 'RE05', why: 'validateRepo 允许空 owner', file: 'src/repo.mjs',
    find: "if (typeof repo.owner !== 'string' || repo.owner.length === 0 || typeof repo.name !== 'string' || repo.name.length === 0) {",
    replace: "if (typeof repo.owner !== 'string' || typeof repo.name !== 'string' || repo.name.length === 0) {", expect: T.REPO_VALIDATE },
  { id: 'RE06', why: 'validateRepo 不再拒绝重复参与者', file: 'src/repo.mjs',
    find: 'if (seen.has(a.ref)) throw new ManifestError(`repo.actors 里 ${a.ref} 出现了两次`);',
    replace: 'if (false) throw new ManifestError(`repo.actors 里 ${a.ref} 出现了两次`);', expect: T.REPO_VALIDATE },
  { id: 'RE07', why: 'resolveActor 直接返回仓库里的参与者对象（调用方改结果会污染仓库）', file: 'src/repo.mjs',
    find: 'if (actor) return { ...actor };', replace: 'if (actor) return actor;', expect: T.REPO_RESOLVE },
  { id: 'RE08', why: 'resolveActor 对未知引用返回 null 而不是抛 ScenarioError', file: 'src/repo.mjs',
    find: "throw new ScenarioError(`仓库里没有参与者 ${JSON.stringify(ref)}（可用：${known.join(', ')}）`);",
    replace: 'return null;', expect: T.REPO_RESOLVE },

  // ════════════════════ src/render.mjs ════════════════════
  { id: 'RD01', why: 'TOP_RULES 前两条顺序对调', file: 'src/render.mjs',
    find: "export const TOP_RULES = ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks', 'required_conversation_resolution'];",
    replace: "export const TOP_RULES = ['non_fast_forward', 'deletion', 'pull_request', 'required_status_checks', 'required_conversation_resolution'];", expect: T.RENDER_TOP },
  { id: 'RD02', why: 'eff 把 opaque 原样返回（不按默认值渲染）', file: 'src/render.mjs',
    find: "return v === undefined || v === 'opaque' ? DEFAULTS[name] : v;",
    replace: 'return v === undefined ? DEFAULTS[name] : v;', expect: T.RENDER_OPAQUE },
  { id: 'RD03', why: 'deletion 开关取反', file: 'src/render.mjs',
    find: "deletion: { enabled: eff(policy, 'deletion.mode') === 'blocked' },",
    replace: "deletion: { enabled: eff(policy, 'deletion.mode') !== 'blocked' },", expect: T.RENDER_DEFAULT },
  { id: 'RD04', why: 'non_fast_forward 开关取错取值', file: 'src/render.mjs',
    find: "non_fast_forward: { enabled: eff(policy, 'forcePush.mode') === 'blocked' },",
    replace: "non_fast_forward: { enabled: eff(policy, 'forcePush.mode') === 'allowed' },", expect: T.RENDER_DEFAULT },
  { id: 'RD05', why: 'pull_request 开关取错取值', file: 'src/render.mjs',
    find: "enabled: eff(policy, 'directPush.mode') === 'pr-only',",
    replace: "enabled: eff(policy, 'directPush.mode') === 'allowed',", expect: T.RENDER_DEFAULT },
  { id: 'RD06', why: 'requiredApprovingReviewCount 两个分支对调', file: 'src/render.mjs',
    find: 'requiredApprovingReviewCount: reviewRequired ? PR_REQUIRED_APPROVALS : 0,',
    replace: 'requiredApprovingReviewCount: reviewRequired ? 0 : PR_REQUIRED_APPROVALS,', expect: T.RENDER_DEFAULT },
  { id: 'RD07', why: 'dismissStaleReviewsOnPush 取反', file: 'src/render.mjs',
    find: "dismissStaleReviewsOnPush: eff(policy, 'reviews.staleDismissal') === 'dismiss',",
    replace: "dismissStaleReviewsOnPush: eff(policy, 'reviews.staleDismissal') !== 'dismiss',", expect: T.RENDER_DEFAULT },
  { id: 'RD08', why: 'requireCodeOwnerReview 取反', file: 'src/render.mjs',
    find: "requireCodeOwnerReview: eff(policy, 'reviews.codeowners') === true,",
    replace: "requireCodeOwnerReview: eff(policy, 'reviews.codeowners') === false,", expect: T.RENDER_DEFAULT },
  { id: 'RD09', why: 'required_status_checks.enabled 取反', file: 'src/render.mjs',
    find: "enabled: eff(policy, 'statusChecks.required') === true,",
    replace: "enabled: eff(policy, 'statusChecks.required') === false,", expect: T.RENDER_DEFAULT },
  { id: 'RD10', why: 'strictRequiredStatusChecksPolicy 取反', file: 'src/render.mjs',
    find: "strictRequiredStatusChecksPolicy: eff(policy, 'statusChecks.strict') === true,",
    replace: "strictRequiredStatusChecksPolicy: eff(policy, 'statusChecks.strict') === false,", expect: T.RENDER_DEFAULT },
  { id: 'RD11', why: 'required_conversation_resolution.enabled 取反', file: 'src/render.mjs',
    find: "required_conversation_resolution: { enabled: eff(policy, 'conversation.resolution') === true },",
    replace: "required_conversation_resolution: { enabled: eff(policy, 'conversation.resolution') === false },", expect: T.RENDER_DEFAULT },
  { id: 'RD12', why: 'enforce_admins 取反', file: 'src/render.mjs',
    find: 'enforce_admins: adminsEnforced,', replace: 'enforce_admins: !adminsEnforced,', expect: T.RENDER_DEFAULT },
  { id: 'RD13', why: 'bypass_actors 两个分支对调', file: 'src/render.mjs',
    find: "bypass_actors: adminsEnforced ? [] : ['admin'],", replace: "bypass_actors: adminsEnforced ? ['admin'] : [],", expect: T.RENDER_DEFAULT },
  { id: 'RD14', why: 'enabledRuleCount 数 enabled===false 的规则', file: 'src/render.mjs',
    find: 'return TOP_RULES.filter((k) => rules[k]?.enabled === true).length;',
    replace: 'return TOP_RULES.filter((k) => rules[k]?.enabled === false).length;', expect: T.RENDER_COUNT },
  { id: 'RD15', why: 'reviewRequired 判断写成 === disabled', file: 'src/render.mjs',
    find: "const reviewRequired = eff(policy, 'reviews.required') === 'enabled';",
    replace: "const reviewRequired = eff(policy, 'reviews.required') === 'disabled';", expect: T.RENDER_DEFAULT },

  // ════════════════════ src/engine.mjs ════════════════════
  { id: 'EN01', why: 'normalizeAttempt 不再拒绝未知字段', file: 'src/engine.mjs',
    find: "if (!['actor', 'action', 'pr'].includes(k)) throw new ScenarioError(`尝试里不认识的字段：${k}`);",
    replace: "if (false) throw new ScenarioError(`尝试里不认识的字段：${k}`);", expect: T.ENGINE_NORMALIZE },
  { id: 'EN02', why: 'attempt.actor 允许空字符串', file: 'src/engine.mjs',
    find: "if (typeof actor !== 'string' || actor.length === 0) {", replace: "if (typeof actor !== 'string') {", expect: T.ENGINE_NORMALIZE },
  { id: 'EN03', why: 'normalizeAttempt 不再校验 action 合法性', file: 'src/engine.mjs',
    find: 'if (!ACTIONS.includes(action)) {', replace: 'if (false) {', expect: T.ENGINE_NORMALIZE },
  { id: 'EN04', why: '非 merge 尝试带 pr 字段也被接受', file: 'src/engine.mjs',
    find: 'if (attempt.pr !== undefined) throw new ScenarioError(`action=${action} 的尝试不应带 pr 字段`);',
    replace: 'if (false) throw new ScenarioError(`action=${action} 的尝试不应带 pr 字段`);', expect: T.ENGINE_NORMALIZE },
  { id: 'EN05', why: 'merge 尝试缺 pr 对象不再报 ScenarioError', file: 'src/engine.mjs',
    find: "if (!isPlainObject(attempt.pr)) throw new ScenarioError('action=merge 的尝试必须带 pr 对象');",
    replace: "if (false) throw new ScenarioError('action=merge 的尝试必须带 pr 对象');", expect: T.ENGINE_NORMALIZE },
  { id: 'EN06', why: 'pr 里未知字段不再拒绝', file: 'src/engine.mjs',
    find: 'if (!PR_FIELDS.includes(k)) throw new ScenarioError(`pr 里不认识的字段：${k}`);',
    replace: 'if (false) throw new ScenarioError(`pr 里不认识的字段：${k}`);', expect: T.ENGINE_PR },
  { id: 'EN07', why: 'pr 缺字段不再报「pr 缺少字段」', file: 'src/engine.mjs',
    find: 'if (pr[k] === undefined) throw new ScenarioError(`pr 缺少字段 ${k}`);',
    replace: 'if (false) throw new ScenarioError(`pr 缺少字段 ${k}`);', expect: T.ENGINE_PR },
  { id: 'EN08', why: 'pr.approvals 允许负数', file: 'src/engine.mjs',
    find: 'if (!Number.isInteger(pr.approvals) || pr.approvals < 0) {', replace: 'if (!Number.isInteger(pr.approvals)) {', expect: T.ENGINE_PR },
  { id: 'EN09', why: 'pr.approvals 允许小数', file: 'src/engine.mjs',
    find: 'if (!Number.isInteger(pr.approvals) || pr.approvals < 0) {', replace: 'if (pr.approvals < 0) {', expect: T.ENGINE_PR },
  { id: 'EN10', why: 'pr.staleApprovals 允许超过 approvals', file: 'src/engine.mjs',
    find: 'if (!Number.isInteger(pr.staleApprovals) || pr.staleApprovals < 0 || pr.staleApprovals > pr.approvals) {',
    replace: 'if (!Number.isInteger(pr.staleApprovals) || pr.staleApprovals < 0) {', expect: T.ENGINE_PR },
  { id: 'EN11', why: 'pr 的三个布尔字段不再校验类型', file: 'src/engine.mjs',
    find: "if (typeof pr[k] !== 'boolean') throw new ScenarioError(`pr.${k} 必须是 true / false（收到 ${JSON.stringify(pr[k])}）`);",
    replace: "if (false) throw new ScenarioError(`pr.${k} 必须是 true / false（收到 ${JSON.stringify(pr[k])}）`);", expect: T.ENGINE_PR },
  { id: 'EN12', why: 'pr.unresolvedConversations 允许负数', file: 'src/engine.mjs',
    find: 'if (!Number.isInteger(pr.unresolvedConversations) || pr.unresolvedConversations < 0) {',
    replace: 'if (!Number.isInteger(pr.unresolvedConversations)) {', expect: T.ENGINE_PR },
  { id: 'EN13', why: 'normalizeAttempt 归一后的 pr 与输入共享引用', file: 'src/engine.mjs',
    find: '    pr: {\n      approvals: pr.approvals,\n      staleApprovals: pr.staleApprovals,\n      codeownerApproved: pr.codeownerApproved,\n      checksPassing: pr.checksPassing,\n      upToDate: pr.upToDate,\n      unresolvedConversations: pr.unresolvedConversations,\n    },',
    replace: '    pr,', expect: T.ENGINE_PR },
  { id: 'EN14', why: 'validateProtection 不再拒绝未知顶层字段', file: 'src/engine.mjs',
    find: 'if (!PROTECTION_KEYS.includes(k)) throw new ManifestError(`protection 里不认识的字段：${k}`);',
    replace: 'if (false) throw new ManifestError(`protection 里不认识的字段：${k}`);', expect: T.ENGINE_VALIDATE },
  { id: 'EN15', why: 'protection.branch 允许空字符串', file: 'src/engine.mjs',
    find: "if (typeof protection.branch !== 'string' || protection.branch.length === 0) throw new ManifestError('protection.branch 必须是非空字符串');",
    replace: "if (typeof protection.branch !== 'string') throw new ManifestError('protection.branch 必须是非空字符串');", expect: T.ENGINE_VALIDATE },
  { id: 'EN16', why: 'protection.enforcement 接受 disabled', file: 'src/engine.mjs',
    find: "if (protection.enforcement !== 'active') throw new ManifestError(`protection.enforcement 必须是 \"active\"（收到 ${JSON.stringify(protection.enforcement)}）`);",
    replace: "if (protection.enforcement !== 'active' && protection.enforcement !== 'disabled') throw new ManifestError(`protection.enforcement 必须是 \"active\"（收到 ${JSON.stringify(protection.enforcement)}）`);", expect: T.ENGINE_VALIDATE },
  { id: 'EN17', why: 'protection.rules 不再拒绝未知规则键', file: 'src/engine.mjs',
    find: 'if (!TOP_RULES.includes(k)) throw new ManifestError(`protection.rules 里不认识的规则：${k}`);',
    replace: 'if (false) throw new ManifestError(`protection.rules 里不认识的规则：${k}`);', expect: T.ENGINE_VALIDATE },
  { id: 'EN18', why: '单闸规则的 enabled 非布尔不再拒绝', file: 'src/engine.mjs',
    find: "if (!isPlainObject(rules[k]) || typeof rules[k].enabled !== 'boolean') throw new ManifestError(`protection.rules.${k}.enabled 必须是布尔`);",
    replace: "if (!isPlainObject(rules[k])) throw new ManifestError(`protection.rules.${k}.enabled 必须是布尔`);", expect: T.ENGINE_VALIDATE },
  { id: 'EN19', why: 'pull_request 的 requireCodeOwnerReview 不再校验布尔', file: 'src/engine.mjs',
    find: "if (typeof pr.enabled !== 'boolean' || typeof pr.dismissStaleReviewsOnPush !== 'boolean' || typeof pr.requireCodeOwnerReview !== 'boolean') {",
    replace: "if (typeof pr.enabled !== 'boolean' || typeof pr.dismissStaleReviewsOnPush !== 'boolean') {", expect: T.ENGINE_VALIDATE },
  { id: 'EN20', why: 'requiredApprovingReviewCount 允许大于 6', file: 'src/engine.mjs',
    find: 'if (!Number.isInteger(pr.requiredApprovingReviewCount) || pr.requiredApprovingReviewCount < 0 || pr.requiredApprovingReviewCount > 6) {',
    replace: 'if (!Number.isInteger(pr.requiredApprovingReviewCount) || pr.requiredApprovingReviewCount < 0) {', expect: T.ENGINE_VALIDATE },
  { id: 'EN21', why: 'required_status_checks 的 strict 字段不再校验布尔', file: 'src/engine.mjs',
    find: "if (!isPlainObject(sc) || typeof sc.enabled !== 'boolean' || typeof sc.strictRequiredStatusChecksPolicy !== 'boolean') {",
    replace: "if (!isPlainObject(sc) || typeof sc.enabled !== 'boolean') {", expect: T.ENGINE_VALIDATE },
  { id: 'EN22', why: 'enforce_admins 非布尔不再拒绝', file: 'src/engine.mjs',
    find: "if (typeof protection.enforce_admins !== 'boolean') throw new ManifestError('protection.enforce_admins 必须是布尔');",
    replace: "if (false) throw new ManifestError('protection.enforce_admins 必须是布尔');", expect: T.ENGINE_VALIDATE },
  { id: 'EN23', why: 'bypass_actors 不再校验元素类型', file: 'src/engine.mjs',
    find: "if (!Array.isArray(protection.bypass_actors) || protection.bypass_actors.some((a) => typeof a !== 'string')) {",
    replace: 'if (!Array.isArray(protection.bypass_actors)) {', expect: T.ENGINE_VALIDATE },
  { id: 'EN24', why: '未要求的闸 passed 记为 false 而不是 true', file: 'src/engine.mjs',
    find: 'return { id, required, passed: required === true ? passed === true : true, ...extra };',
    replace: 'return { id, required, passed: required === true ? passed === true : false, ...extra };', expect: T.ENGINE_CODEOWNER },
  { id: 'EN25', why: '管理员豁免条件写反（enforce_admins=true 才豁免）', file: 'src/engine.mjs',
    find: "if (actor.admin === true && protection.enforce_admins === false) {",
    replace: 'if (actor.admin === true && protection.enforce_admins === true) {', expect: T.ENGINE_ADMIN },
  { id: 'EN26', why: '管理员豁免返回 bypassedBy=null', file: 'src/engine.mjs',
    find: "return { attempt: q, allowed: true, bypassedBy: 'admin', gates: [], blocking: [] };",
    replace: 'return { attempt: q, allowed: true, bypassedBy: null, gates: [], blocking: [] };', expect: T.ENGINE_EXEMPT },
  { id: 'EN27', why: '直接推送的 pull_request 闸永远通过', file: 'src/engine.mjs',
    find: "gates = [gate('pull_request', rules.pull_request.enabled === true, false)];",
    replace: "gates = [gate('pull_request', rules.pull_request.enabled === true, true)];", expect: T.ENGINE_STRICT },
  { id: 'EN28', why: '强推的 non_fast_forward 闸永远通过', file: 'src/engine.mjs',
    find: "gates = [gate('non_fast_forward', rules.non_fast_forward.enabled === true, false)];",
    replace: "gates = [gate('non_fast_forward', rules.non_fast_forward.enabled === true, true)];", expect: T.ENGINE_STRICT },
  { id: 'EN29', why: '删除分支的 deletion 闸永远通过', file: 'src/engine.mjs',
    find: "gates = [gate('deletion', rules.deletion.enabled === true, false)];",
    replace: "gates = [gate('deletion', rules.deletion.enabled === true, true)];", expect: T.ENGINE_STRICT },
  { id: 'EN30', why: 'reviewRequired 判定写成 requiredCount >= 0（审批数为 0 也要求审批）', file: 'src/engine.mjs',
    find: 'const reviewRequired = requiredCount > 0;', replace: 'const reviewRequired = requiredCount >= 0;', expect: T.ENGINE_CODEOWNER },
  { id: 'EN31', why: 'dismissStaleReviewsOnPush 到 staleDismissal 的映射对调', file: 'src/engine.mjs',
    find: "const staleDismissal = rules.pull_request.dismissStaleReviewsOnPush === true ? 'dismiss' : 'keep';",
    replace: "const staleDismissal = rules.pull_request.dismissStaleReviewsOnPush === true ? 'keep' : 'dismiss';", expect: T.ENGINE_MERGE },
  { id: 'EN32', why: '有效审批数比较用 > 而不是 >=', file: 'src/engine.mjs',
    find: "gate('approving_review', reviewRequired, validApprovals >= requiredCount, { validApprovals, staleCounted }),",
    replace: "gate('approving_review', reviewRequired, validApprovals > requiredCount, { validApprovals, staleCounted }),", expect: T.ENGINE_MERGE },
  { id: 'EN33', why: 'code_owner_review 闸不再依赖 reviewRequired', file: 'src/engine.mjs',
    find: "gate('code_owner_review', reviewRequired && rules.pull_request.requireCodeOwnerReview === true, pr.codeownerApproved === true, { codeownerApproved: pr.codeownerApproved }),",
    replace: "gate('code_owner_review', rules.pull_request.requireCodeOwnerReview === true, pr.codeownerApproved === true, { codeownerApproved: pr.codeownerApproved }),", expect: T.ENGINE_CODEOWNER },
  { id: 'EN34', why: 'code_owner_review 的通过条件取反', file: 'src/engine.mjs',
    find: 'pr.codeownerApproved === true, { codeownerApproved: pr.codeownerApproved }),',
    replace: 'pr.codeownerApproved === false, { codeownerApproved: pr.codeownerApproved }),', expect: T.ENGINE_MERGE },
  { id: 'EN35', why: 'required_status_checks 闸的 required 取反', file: 'src/engine.mjs',
    find: "gate('required_status_checks', rules.required_status_checks.enabled === true, pr.checksPassing === true, { checksPassing: pr.checksPassing }),",
    replace: "gate('required_status_checks', rules.required_status_checks.enabled === false, pr.checksPassing === true, { checksPassing: pr.checksPassing }),", expect: T.ENGINE_STRICTUP },
  { id: 'EN36', why: 'strict_up_to_date 闸忽略严格模式开关', file: 'src/engine.mjs',
    find: "gate('strict_up_to_date', rules.required_status_checks.enabled === true && rules.required_status_checks.strictRequiredStatusChecksPolicy === true, pr.upToDate === true, { upToDate: pr.upToDate }),",
    replace: "gate('strict_up_to_date', rules.required_status_checks.enabled === true, pr.upToDate === true, { upToDate: pr.upToDate }),", expect: T.ENGINE_STRICTUP },
  { id: 'EN37', why: 'conversation_resolution 闸的 required 取反', file: 'src/engine.mjs',
    find: "gate('conversation_resolution', rules.required_conversation_resolution.enabled === true, pr.unresolvedConversations === 0, { unresolvedConversations: pr.unresolvedConversations }),",
    replace: "gate('conversation_resolution', rules.required_conversation_resolution.enabled === false, pr.unresolvedConversations === 0, { unresolvedConversations: pr.unresolvedConversations }),", expect: T.ENGINE_STRICTUP },
  { id: 'EN38', why: 'blocking 收集 passed===true 的闸（逻辑取反）', file: 'src/engine.mjs',
    find: 'const blocking = gates.filter((g) => g.required === true && g.passed !== true).map((g) => g.id);',
    replace: 'const blocking = gates.filter((g) => g.required === true && g.passed === true).map((g) => g.id);', expect: T.ENGINE_STRICT },
  { id: 'EN39', why: 'allowed 判定取反（有拦截闸反而放行）', file: 'src/engine.mjs',
    find: 'return { attempt: q, allowed: blocking.length === 0, bypassedBy: null, gates, blocking };',
    replace: 'return { attempt: q, allowed: blocking.length > 0, bypassedBy: null, gates, blocking };', expect: T.ENGINE_STRICT },

  // ════════════════════ src/proof.mjs ════════════════════
  { id: 'PR01', why: 'OPAQUE-* 义务状态写成 sound 而不是 unproven', file: 'src/proof.mjs',
    find: "add(`OPAQUE-${name}`, `${name} 的行为已声明`, 'unproven', `${name} 标为 opaque：该处行为未声明，无法证明`);",
    replace: "add(`OPAQUE-${name}`, `${name} 的行为已声明`, 'sound', `${name} 标为 opaque：该处行为未声明，无法证明`);", expect: T.PROOF_OPAQUE_SINGLE },
  { id: 'PR02', why: 'blocked 助手对 opaque 永远返回 false（不阻塞相关义务）', file: 'src/proof.mjs',
    find: 'if (list.length === 0) return false;', replace: 'if (list.length >= 0) return false;', expect: T.PROOF_OPAQUE_SINGLE },
  { id: 'PR03', why: 'opaque 阻塞说明只列第一个 dial（漏掉其余）', file: 'src/proof.mjs',
    find: "add(id, claim, 'unproven', `${list.join('、')} 标为 opaque：该义务无法证明`);",
    replace: "add(id, claim, 'unproven', `${list[0]} 标为 opaque：该义务无法证明`);", expect: T.PROOF_OPAQUE_MULTI },
  { id: 'PR04', why: 'P-FORCE-PUSH-BLOCKED 判据取反', file: 'src/proof.mjs',
    find: "if (eff(policy, 'forcePush.mode') === 'blocked') {", replace: "if (eff(policy, 'forcePush.mode') !== 'blocked') {", expect: T.PROOF_DEFAULT },
  { id: 'PR05', why: 'P-DELETION-BLOCKED 的 sound 分支写错（=== allowed）', file: 'src/proof.mjs',
    find: "if (eff(policy, 'deletion.mode') === 'blocked') {", replace: "if (eff(policy, 'deletion.mode') === 'allowed') {", expect: T.PROOF_DEVIATE },
  { id: 'PR06', why: 'P-DIRECT-PUSH-BLOCKED 的 sound 分支写错', file: 'src/proof.mjs',
    find: "if (eff(policy, 'directPush.mode') === 'pr-only') {", replace: "if (eff(policy, 'directPush.mode') === 'allowed') {", expect: T.PROOF_DEVIATE },
  { id: 'PR07', why: 'P-APPROVAL-REQUIRED 的 sound 分支写错', file: 'src/proof.mjs',
    find: "if (eff(policy, 'reviews.required') === 'enabled') {", replace: "if (eff(policy, 'reviews.required') === 'disabled') {", expect: T.PROOF_DEVIATE },
  { id: 'PR08', why: '过期审批义务的休眠判据取反（required=enabled 才判休眠）', file: 'src/proof.mjs',
    find: "      const req = eff(policy, 'reviews.required');\n      if (req !== 'enabled') {\n        add(id, claim, 'sound', `reviews.required=${req}：不要求审批时过期审批的计法无影响（审批缺失本身见 RP104）`);",
    replace: "      const req = eff(policy, 'reviews.required');\n      if (req === 'enabled') {\n        add(id, claim, 'sound', `reviews.required=${req}：不要求审批时过期审批的计法无影响（审批缺失本身见 RP104）`);", expect: T.PROOF_DORMANT_REV },
  { id: 'PR09', why: 'staleDismissal=keep 的结构性缺口判成 sound', file: 'src/proof.mjs',
    find: "add(id, claim, 'unsound', 'reviews.staleDismissal=keep：", replace: "add(id, claim, 'sound', 'reviews.staleDismissal=keep：", expect: T.PROOF_DEVIATE },
  { id: 'PR10', why: 'CODEOWNERS 义务的休眠判据取反', file: 'src/proof.mjs',
    find: "      const req = eff(policy, 'reviews.required');\n      if (req !== 'enabled') {\n        add(id, claim, 'sound', `reviews.required=${req}：不要求审批时 CODEOWNERS 审查无从谈起（审批缺失本身见 RP104）`);",
    replace: "      const req = eff(policy, 'reviews.required');\n      if (req === 'enabled') {\n        add(id, claim, 'sound', `reviews.required=${req}：不要求审批时 CODEOWNERS 审查无从谈起（审批缺失本身见 RP104）`);", expect: T.PROOF_DORMANT_REV },
  { id: 'PR11', why: 'CODEOWNERS 义务的 sound 分支写错（=== false）', file: 'src/proof.mjs',
    find: "} else if (eff(policy, 'reviews.codeowners') === true) {", replace: "} else if (eff(policy, 'reviews.codeowners') === false) {", expect: T.PROOF_DEFAULT },
  { id: 'PR12', why: 'codeowners=false 的结构性缺口判成 sound', file: 'src/proof.mjs',
    find: "add(id, claim, 'unsound', 'reviews.codeowners=false：", replace: "add(id, claim, 'sound', 'reviews.codeowners=false：", expect: T.PROOF_DEVIATE },
  { id: 'PR13', why: 'P-STATUS-CHECKS-REQUIRED 的 sound 分支写错', file: 'src/proof.mjs',
    find: "if (eff(policy, 'statusChecks.required') === true) {", replace: "if (eff(policy, 'statusChecks.required') === false) {", expect: T.PROOF_DEFAULT },
  { id: 'PR14', why: '严格 up-to-date 义务的休眠判据取反', file: 'src/proof.mjs',
    find: 'if (req !== true) {', replace: 'if (req === true) {', expect: T.PROOF_DORMANT_CHK },
  { id: 'PR15', why: 'strict=false 的结构性缺口判成 sound', file: 'src/proof.mjs',
    find: "add(id, claim, 'unsound', 'statusChecks.strict=false：", replace: "add(id, claim, 'sound', 'statusChecks.strict=false：", expect: T.PROOF_DEVIATE },
  { id: 'PR16', why: 'P-CONVERSATION-RESOLUTION-REQUIRED 的 sound 分支写错', file: 'src/proof.mjs',
    find: "if (eff(policy, 'conversation.resolution') === true) {", replace: "if (eff(policy, 'conversation.resolution') === false) {", expect: T.PROOF_DEFAULT },
  { id: 'PR17', why: 'P-ADMIN-BYPASS-DENIED 的 sound 分支写错', file: 'src/proof.mjs',
    find: "if (eff(policy, 'admins.enforced') === true) {", replace: "if (eff(policy, 'admins.enforced') === false) {", expect: T.PROOF_DEFAULT },
  { id: 'PR18', why: '管理员义务不再依赖 forcePush.mode（forcePush=opaque 时不阻塞）', file: 'src/proof.mjs',
    find: "if (!blocked(id, claim, ['admins.enforced', 'forcePush.mode'])) {", replace: "if (!blocked(id, claim, ['admins.enforced'])) {", expect: T.PROOF_OPAQUE_SINGLE },
  { id: 'PR19', why: '证明总状态只取第一条义务（不合成全部）', file: 'src/proof.mjs',
    find: 'status: combineProofStatuses(obligations.map((o) => o.status)),', replace: 'status: obligations[0].status,', expect: T.PROOF_DEVIATE },
  { id: 'PR20', why: 'opaqueDials 倒序返回', file: 'src/proof.mjs',
    find: 'opaqueDials: opaque,', replace: 'opaqueDials: [...opaque].reverse(),', expect: T.PROOF_OPAQUE_MULTI },
  { id: 'PR21', why: '强推义务的 claim 文案写错', file: 'src/proof.mjs',
    find: "const claim = '受保护分支禁止强推（forcePush.mode=blocked）：改写 main 历史的强推会被 non_fast_forward 闸拒绝';",
    replace: "const claim = '受保护分支禁止强推（forcePush.mode=blocked）';", expect: T.PROOF_DEFAULT },
  { id: 'PR22', why: 'deletion 缺口 detail 写错', file: 'src/proof.mjs',
    find: "add(id, claim, 'unsound', 'deletion.mode=allowed：deletion 闸关闭，contributor 可以直接删掉 main');",
    replace: "add(id, claim, 'unsound', 'deletion.mode=allowed：deletion 闸关闭');", expect: T.PROOF_DEVIATE },

  // ════════════════════ src/witness.mjs ════════════════════
  { id: 'W01', why: 'KIND_OF_CODE 的 RP102 形态名写错', file: 'src/witness.mjs',
    find: "  RP102: 'deletion-allowed',", replace: "  RP102: 'deletion-not-allowed',", expect: T.WITNESS_KIND },
  { id: 'W02', why: 'ALL_DIALS 倒序', file: 'src/witness.mjs',
    find: 'export const ALL_DIALS = DIAL_NAMES;', replace: 'export const ALL_DIALS = [...DIAL_NAMES].reverse();', expect: T.WITNESS_KIND },
  { id: 'W03', why: 'RP101 探针动作写成 push', file: 'src/witness.mjs',
    find: "RP101: { actor: 'contributor', action: 'force-push' },", replace: "RP101: { actor: 'contributor', action: 'push' },", expect: T.WITNESS_PROBES },
  { id: 'W04', why: 'RP105 探针的过期审批数写成 0', file: 'src/witness.mjs',
    find: "RP105: { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, staleApprovals: 1 } },",
    replace: "RP105: { actor: 'contributor', action: 'merge', pr: { ...MERGE_OK, staleApprovals: 0 } },", expect: T.WITNESS_PROBES },
  { id: 'W05', why: 'RP110 探针的参与者写成 contributor', file: 'src/witness.mjs',
    find: "RP110: { actor: 'admin', action: 'force-push' },", replace: "RP110: { actor: 'contributor', action: 'force-push' },", expect: T.WITNESS_PROBES },
  { id: 'W06', why: 'isDeviant 把 opaque 也当成偏离', file: 'src/witness.mjs',
    find: "if (v === undefined || v === 'opaque') return false;", replace: "if (v === undefined) return false;", expect: T.WITNESS_ISDEVIANT },
  { id: 'W07', why: 'isDeviant 永远返回 false', file: 'src/witness.mjs',
    find: 'return !sameValue(v, DEFAULTS[name]);', replace: 'return false;', expect: T.WITNESS_ISDEVIANT },
  { id: 'W08', why: 'resetDial 直接改原策略（不 clone）', file: 'src/witness.mjs',
    find: "  const c = clonePolicy(policy);\n  const [section, key] = name.split('.');\n  c[section][key] = defaultCopy(name);",
    replace: "  const c = policy;\n  const [section, key] = name.split('.');\n  c[section][key] = defaultCopy(name);", expect: T.WITNESS_RESET },
  { id: 'W09', why: 'isolateDial 把自己也改回默认值（跳过条件失效）', file: 'src/witness.mjs',
    find: 'if (d === name) continue;', replace: "if (d === '') continue;", expect: T.WITNESS_RESET },
  { id: 'W10', why: 'effectiveConfig 对 opaque 不按默认值解释', file: 'src/witness.mjs',
    find: 'const v = eff(policy, name);', replace: 'const v = getDial(policy, name);', expect: T.WITNESS_RESET },
  { id: 'W11', why: 'gateOpen 判 required===true（与 required===false 取反）', file: 'src/witness.mjs',
    find: 'return g !== null && g.required === false;', replace: 'return g !== null && g.required === true;', expect: T.WITNESS_PROBE10 },
  { id: 'W12', why: 'plainBypass 要求 allowed===false（普通放行永远不成立）', file: 'src/witness.mjs',
    find: 'const plainBypass = (res) => res.allowed === true && res.bypassedBy === null;',
    replace: 'const plainBypass = (res) => res.allowed === false && res.bypassedBy === null;', expect: T.WITNESS_PROBE10 },
  { id: 'W13', why: 'breachFor 只看 allowed 不看机制谓词', file: 'src/witness.mjs',
    find: 'if (!(out.res.allowed === true && probe.mechanism(out.res))) return null;',
    replace: 'if (!(out.res.allowed === true)) return null;', expect: T.AUDIT_MULTI_ALL },
  { id: 'W14', why: 'necessityOf 的 controlled 判据取反（去掉 !）', file: 'src/witness.mjs',
    find: "if (!allowedFor(probe, resetDial(policy, probe.own))) return { root: probe.own, necessity: 'controlled' };",
    replace: "if (allowedFor(probe, resetDial(policy, probe.own))) return { root: probe.own, necessity: 'controlled' };", expect: T.WITNESS_PROBE10 },
  { id: 'W15', why: 'masked 归因写成 controlled', file: 'src/witness.mjs',
    find: "return { root: probe.own, necessity: 'masked' };", replace: "return { root: probe.own, necessity: 'controlled' };", expect: T.WITNESS_MASKED },
  { id: 'W16', why: '相关 dial 为 opaque 时不再跳过探针', file: 'src/witness.mjs',
    find: "if (probe.relevant.some((name) => getDial(policy, name) === 'opaque')) continue;",
    replace: 'if (false) continue;', expect: T.WITNESS_SKIP },
  { id: 'W17', why: 'masked 见证按原策略而不是隔离后的策略求值', file: 'src/witness.mjs',
    find: "const evalPolicy = nec.necessity === 'masked' ? isolateDial(policy, nec.root) : policy;",
    replace: 'const evalPolicy = policy;', expect: T.WITNESS_MASKED },
  { id: 'W18', why: '见证对象的 kind 与 rootDial 键序对调', file: 'src/witness.mjs',
    find: '        kind: KIND_OF_CODE[probe.code],\n        rootDial: nec.root,',
    replace: '        rootDial: nec.root,\n        kind: KIND_OF_CODE[probe.code],', expect: T.WITNESS_PROBE10 },
  { id: 'W19', why: 'renderedRules 用原策略而不是隔离后策略计数', file: 'src/witness.mjs',
    find: 'renderedRules: enabledRuleCount(fin.protection),',
    replace: 'renderedRules: enabledRuleCount(renderProtection(policy)),', expect: T.WITNESS_MASKED },
  { id: 'W20', why: 'RP105 机制谓词 staleCounted 判 0 而不是 1', file: 'src/witness.mjs',
    find: 'return g !== null && g.required === true && g.passed === true && g.staleCounted === 1;',
    replace: 'return g !== null && g.required === true && g.passed === true && g.staleCounted === 0;', expect: T.WITNESS_PROBE10 },
  { id: 'W21', why: 'RP106 机制谓词要求 approving_review 未要求', file: 'src/witness.mjs',
    find: "return gateOpen(res, 'code_owner_review') && approval !== null && approval.required === true;",
    replace: "return gateOpen(res, 'code_owner_review') && approval !== null && approval.required === false;", expect: T.WITNESS_PROBE10 },
  { id: 'W22', why: 'RP108 机制谓词要求 required_status_checks 未要求', file: 'src/witness.mjs',
    find: "return gateOpen(res, 'strict_up_to_date') && checks !== null && checks.required === true;",
    replace: "return gateOpen(res, 'strict_up_to_date') && checks !== null && checks.required === false;", expect: T.WITNESS_PROBE10 },
  { id: 'W23', why: 'RP101 的 message 文案写错', file: 'src/witness.mjs',
    find: '关闭了 non_fast_forward 闸，受保护分支的历史可以被改写`),',
    replace: '关闭了 non_fast_forward 闸`),', expect: T.WITNESS_PROBE10 },
  { id: 'W24', why: 'resetDial 不再校验 dial 名', file: 'src/witness.mjs',
    find: "export function resetDial(policy, name) {\n  if (!DIAL_NAMES.includes(name)) throw new Error(`未知 dial：${name}`);",
    replace: "export function resetDial(policy, name) {\n  if (false) throw new Error(`未知 dial：${name}`);", expect: T.WITNESS_UNKNOWN },
  { id: 'W25', why: 'isolateDial 不再校验 dial 名', file: 'src/witness.mjs',
    find: "export function isolateDial(policy, name) {\n  if (!DIAL_NAMES.includes(name)) throw new Error(`未知 dial：${name}`);",
    replace: "export function isolateDial(policy, name) {\n  if (false) throw new Error(`未知 dial：${name}`);", expect: T.WITNESS_UNKNOWN },

  // ════════════════════ src/audit.mjs ════════════════════
  { id: 'A01', why: 'OBLIGATION_CODES 把 P-DELETION-BLOCKED 映射到 RP101', file: 'src/audit.mjs',
    find: "'P-DELETION-BLOCKED': ['RP102'],", replace: "'P-DELETION-BLOCKED': ['RP101'],", expect: T.AUDIT_OBL },
  { id: 'A02', why: 'CODE_TO_OBLIGATION 的键值对写反', file: 'src/audit.mjs',
    find: 'Object.entries(OBLIGATION_CODES).flatMap(([obligation, codes]) => codes.map((code) => [code, obligation])),',
    replace: 'Object.entries(OBLIGATION_CODES).flatMap(([obligation, codes]) => codes.map((code) => [obligation, code])),', expect: T.AUDIT_OBL },
  { id: 'A03', why: '发现 subject 写成见证形态而不是根因 dial', file: 'src/audit.mjs',
    find: 'byCode.set(w.code, finding(w.code, w.witness.rootDial ?? w.witness.kind, w.message, w.witness));',
    replace: 'byCode.set(w.code, finding(w.code, w.witness.kind, w.message, w.witness));', expect: T.AUDIT_SINGLE },
  { id: 'A04', why: '发现不再带 witness 对象', file: 'src/audit.mjs',
    find: 'byCode.set(w.code, finding(w.code, w.witness.rootDial ?? w.witness.kind, w.message, w.witness));',
    replace: 'byCode.set(w.code, finding(w.code, w.witness.rootDial ?? w.witness.kind, w.message));', expect: T.AUDIT_SINGLE },
  { id: 'A05', why: 'opaque.length >= 0 让无 opaque 策略也出 RP111', file: 'src/audit.mjs',
    find: 'if (opaque.length > 0) {', replace: 'if (opaque.length >= 0) {', expect: T.AUDIT_DEFAULT },
  { id: 'A06', why: 'RP111 的 message 用逗号分隔 opaque dial', file: 'src/audit.mjs',
    find: "byCode.set('RP111', finding('RP111', 'policy', `策略声明了模型外行为：${opaque.join('、')}`));",
    replace: "byCode.set('RP111', finding('RP111', 'policy', `策略声明了模型外行为：${opaque.join(', ')}`));", expect: T.AUDIT_OPAQUE },
  { id: 'A07', why: '发现排序方向反转', file: 'src/audit.mjs',
    find: 'findings.sort((a, b) => (RULE_ORDER.get(a.code) ?? 999) - (RULE_ORDER.get(b.code) ?? 999));',
    replace: 'findings.sort((a, b) => (RULE_ORDER.get(b.code) ?? 999) - (RULE_ORDER.get(a.code) ?? 999));', expect: T.AUDIT_MULTI },
  { id: 'A08', why: 'proof.obligations 倒序返回', file: 'src/audit.mjs',
    find: 'proof: { status: proof.status, obligations: proof.obligations },',
    replace: 'proof: { status: proof.status, obligations: [...proof.obligations].reverse() },', expect: T.AUDIT_CONSISTENT },
  { id: 'A09', why: 'witnesses 倒序返回', file: 'src/audit.mjs',
    find: '    witnesses,\n    findings,', replace: '    witnesses: [...witnesses].reverse(),\n    findings,', expect: T.AUDIT_MULTI },
  { id: 'A10', why: 'auditPolicy 的 policy 字段写成 schema', file: 'src/audit.mjs',
    find: 'policy: policy.name,', replace: 'policy: policy.schema,', expect: T.AUDIT_DEFAULT },
  { id: 'A11', why: 'auditPolicy 结论永远 sound', file: 'src/audit.mjs',
    find: 'verdict: verdictFromFindings(findings),', replace: "verdict: 'sound',", expect: T.AUDIT_SINGLE },
  { id: 'A12', why: 'crossCheck 判据①（unsound 义务无见证）失效', file: 'src/audit.mjs',
    find: 'if (o.status === \'unsound\' && !allowed.some((c) => witnessCodes.has(c))) {', replace: 'if (false) {', expect: T.AUDIT_CROSSCHECK },
  { id: 'A13', why: 'crossCheck 判据②（有见证但 proof sound）失效', file: 'src/audit.mjs',
    find: "if (witnesses.length > 0 && proof.status === 'sound') {", replace: 'if (false) {', expect: T.AUDIT_CROSSCHECK },
  { id: 'A14', why: 'crossCheck 判据③（发现无对应见证）失效', file: 'src/audit.mjs',
    find: 'if (ws.length === 0) {', replace: 'if (false) {', expect: T.AUDIT_CROSSCHECK },
  { id: 'A15', why: 'crossCheck 判据③（见证形态不一致）失效', file: 'src/audit.mjs',
    find: 'if (!ws.some((w) => w.witness?.kind === rule.witnessKind)) {', replace: 'if (false) {', expect: T.AUDIT_CROSSCHECK },
  { id: 'A16', why: 'crossCheck 判据④（见证对应义务非 unsound）失效', file: 'src/audit.mjs',
    find: "if (o.status !== 'unsound') {", replace: 'if (false) {', expect: T.AUDIT_CROSSCHECK },
  { id: 'A17', why: 'crossCheck 的 witnessCodes 永远为空集合', file: 'src/audit.mjs',
    find: 'const witnessCodes = new Set(witnesses.map((w) => w.code));', replace: 'const witnessCodes = new Set();', expect: T.AUDIT_CROSSCHECK },

  // ════════════════════ src/report.mjs ════════════════════
  { id: 'RP01', why: 'VERDICT_MARK 的 bypassable 符号写错', file: 'src/report.mjs',
    find: "const VERDICT_MARK = { sound: '✔', bypassable: '✘', unproven: '？' };",
    replace: "const VERDICT_MARK = { sound: '✔', bypassable: '✗', unproven: '？' };", expect: T.REPORT_LAYER },
  { id: 'RP02', why: 'severityTag 的 error 标签写错', file: 'src/report.mjs',
    find: "return { critical: '严重', error: '错误', warning: '提示', unproven: '未决' }[sev] ?? sev;",
    replace: "return { critical: '严重', error: '错', warning: '提示', unproven: '未决' }[sev] ?? sev;", expect: T.REPORT_LAYER },
  { id: 'RP03', why: 'layerShort 取标签第二段而不是第一段', file: 'src/report.mjs',
    find: "return label ? label.split(' —— ')[0] : `${layer}`;", replace: "return label ? label.split(' —— ')[1] : `${layer}`;", expect: T.REPORT_LAYER },
  { id: 'RP04', why: 'attemptLabel 的 CODEOWNERS 已批/未批对调', file: 'src/report.mjs',
    find: "CODEOWNERS ${p.codeownerApproved ? '已批' : '未批'}", replace: "CODEOWNERS ${p.codeownerApproved ? '未批' : '已批'}", expect: T.REPORT_ATTEMPT },
  { id: 'RP05', why: 'attemptLabel 未知动作不再回落到动作名', file: 'src/report.mjs',
    find: '${ACTION_LABELS[a.action] ?? a.action} → ${PROTECTED_BRANCH}', replace: "${ACTION_LABELS[a.action] ?? 'unknown'} → ${PROTECTED_BRANCH}", expect: T.REPORT_ATTEMPT },
  { id: 'RP06', why: 'gateLabel 对 required 缺省不再判「未要求」', file: 'src/report.mjs',
    find: 'if (g.required !== true) return `${label}：未要求（闸门关闭）`;',
    replace: 'if (g.required === false) return `${label}：未要求（闸门关闭）`;', expect: T.REPORT_GATE },
  { id: 'RP07', why: 'gateLabel 的通过/拦截文案对调', file: 'src/report.mjs',
    find: 'return g.passed === true ? `${label}：要求且通过` : `${label}：要求但未通过（拦截）`;',
    replace: 'return g.passed === true ? `${label}：要求但未通过（拦截）` : `${label}：要求且通过`;', expect: T.REPORT_GATE },
  { id: 'RP08', why: 'observationLabel 不再把 bypassedBy 缺省（undefined）当「无」', file: 'src/report.mjs',
    find: "const bypass = w.bypassedBy === null || w.bypassedBy === undefined ? '无' : w.bypassedBy;",
    replace: "const bypass = w.bypassedBy === null ? '无' : w.bypassedBy;", expect: T.REPORT_OBS },
  { id: 'RP09', why: 'observationLabel 的逐闸分隔符改成逗号', file: 'src/report.mjs',
    find: "w.gates.map(gateLabel).join('；')", replace: "w.gates.map(gateLabel).join(', ')", expect: T.REPORT_OBS },
  { id: 'RP10', why: 'observationLabel 的拦截闸分隔符改成顿号', file: 'src/report.mjs',
    find: "w.blocking.join(', ')", replace: "w.blocking.join('、')", expect: T.REPORT_OBS },
  { id: 'RP11', why: 'observationLabel 的放行/拦截对调', file: 'src/report.mjs',
    find: "`${w.allowed ? '放行' : '拦截'}（bypassedBy=${bypass}）", replace: "`${w.allowed ? '拦截' : '放行'}（bypassedBy=${bypass}）", expect: T.REPORT_OBS },
  { id: 'RP12', why: 'necessityLabel 的 masked 判定写成 other', file: 'src/report.mjs',
    find: "if (w.necessity === 'masked') {", replace: "if (w.necessity === 'other') {", expect: T.REPORT_NEC },
  { id: 'RP13', why: '发现说明行缩进少两个空格', file: 'src/report.mjs',
    find: 'out.push(`      ${f.message}`);', replace: 'out.push(`    ${f.message}`);', expect: T.REPORT_TEXT_BYPASS },
  { id: 'RP14', why: '结论行的「结构证明」写成 proof', file: 'src/report.mjs',
    find: '`结论：${vm} ${result.verdict}（结构证明 ${result.proof.status}｜见证 ${result.witnesses.length} 条｜发现 ${result.findings.length} 条）`',
    replace: '`结论：${vm} ${result.verdict}（proof ${result.proof.status}｜见证 ${result.witnesses.length} 条｜发现 ${result.findings.length} 条）`', expect: T.REPORT_TEXT_SOUND },
  { id: 'RP15', why: 'sound 无发现文案写错', file: 'src/report.mjs',
    find: "L.push('结构证明的每条义务都成立，见证搜索也未构造出「被放行、却越过强推 / 删除 / PR 要求 / 审批 / CODEOWNERS / 状态检查 / 严格最新 / 会话解决 / 管理员豁免闸」的尝试。');",
    replace: "L.push('结构证明的每条义务都成立。');", expect: T.REPORT_TEXT_SOUND },
  { id: 'RP16', why: '会改变结论的发现只收 critical（漏掉 error）', file: 'src/report.mjs',
    find: "const deciding = result.findings.filter((f) => f.severity === 'critical' || f.severity === 'error');",
    replace: "const deciding = result.findings.filter((f) => f.severity === 'critical');", expect: T.REPORT_TEXT_BYPASS },
  { id: 'RP17', why: 'unproven 分组标题的分隔线长度写错', file: 'src/report.mjs',
    find: "L.push(`── 模型外行为与弃权（${unproven.length}）${'─'.repeat(28)}`);",
    replace: "L.push(`── 模型外行为与弃权（${unproven.length}）${'─'.repeat(27)}`);", expect: T.REPORT_TEXT_UNPROVEN },
  { id: 'RP18', why: 'opaque 说明文案写错（丢失「不把不知道当没问题」）', file: 'src/report.mjs',
    find: "L.push('  这些地方的行为无法从策略文本判读；结论为 unproven —— 本工具不把「不知道」当成「没问题」。');",
    replace: "L.push('  这些地方的行为无法从策略文本判读。');", expect: T.REPORT_TEXT_UNPROVEN },
  { id: 'RP19', why: 'verbose 义务清单标题的分隔线长度写错', file: 'src/report.mjs',
    find: "L.push(`── 结构证明义务（${result.proof.obligations.length}）${'─'.repeat(24)}`);",
    replace: "L.push(`── 结构证明义务（${result.proof.obligations.length}）${'─'.repeat(23)}`);", expect: T.REPORT_TEXT_BYPASS },
  { id: 'RP20', why: 'verbose 义务清单的 sound / unsound 符号对调', file: 'src/report.mjs',
    find: "const m = o.status === 'sound' ? '✔' : o.status === 'unsound' ? '✘' : '？';",
    replace: "const m = o.status === 'sound' ? '✘' : o.status === 'unsound' ? '✔' : '？';", expect: T.REPORT_TEXT_BYPASS },
  { id: 'RP21', why: '退出码行打印 verdict 而不是退出码数字', file: 'src/report.mjs',
    find: 'L.push(`退出码：${exit}`);', replace: 'L.push(`退出码：${result.verdict}`);', expect: T.REPORT_TEXT_SCREEN },
  { id: 'RP22', why: '无发现文案条件写成 >= 0（有发现也走无发现分支）', file: 'src/report.mjs',
    find: "if (result.findings.length === 0) {\n    L.push('未发现任何会改变结论的发现。');", replace: "if (result.findings.length >= 0) {\n    L.push('未发现任何会改变结论的发现。');", expect: T.REPORT_TEXT_BYPASS },
  { id: 'RP23', why: 'JSON 报告 schema 版本号写错', file: 'src/report.mjs',
    find: "schema: 'rulesetproof.report.v1',", replace: "schema: 'rulesetproof.report.v2',", expect: T.REPORT_JSON },
  { id: 'RP24', why: 'JSON 报告 exitCode 恒为 0', file: 'src/report.mjs',
    find: 'exitCode: exitCodeForVerdict(result.verdict),', replace: 'exitCode: 0,', expect: T.REPORT_JSON },
  { id: 'RP25', why: 'JSON 无见证的发现输出 witness: null（键存在）', file: 'src/report.mjs',
    find: '...(f.witness ? { witness: f.witness } : {}),', replace: '...(f.witness ? { witness: f.witness } : { witness: null }),', expect: T.REPORT_JSON },
  { id: 'RP26', why: 'JSON witnessCount 写成 findings.length', file: 'src/report.mjs',
    find: 'witnessCount: result.witnesses.length,', replace: 'witnessCount: result.findings.length,', expect: T.REPORT_JSON },
  { id: 'RP27', why: 'JSON opaqueDials 输出长度而不是数组', file: 'src/report.mjs',
    find: 'opaqueDials: result.opaqueDials,', replace: 'opaqueDials: result.opaqueDials.length,', expect: T.REPORT_JSON },
  { id: 'RP28', why: 'Markdown 标题写错', file: 'src/report.mjs',
    find: 'L.push(`# GitHub 分支保护 / Ruleset 策略审计 — ${result.policy}`);',
    replace: 'L.push(`# GitHub 分支保护 / Ruleset 策略审计 - ${result.policy}`);', expect: T.REPORT_MD },
  { id: 'RP29', why: 'Markdown 结论行的逗号改成顿号', file: 'src/report.mjs',
    find: 'L.push(`**结论：${result.verdict}**（结构证明 ${result.proof.status}，见证 ${result.witnesses.length} 条，发现 ${result.findings.length} 条）`);',
    replace: 'L.push(`**结论：${result.verdict}**（结构证明 ${result.proof.status}、见证 ${result.witnesses.length} 条、发现 ${result.findings.length} 条）`);', expect: T.REPORT_MD },
  { id: 'RP30', why: 'Markdown 义务表 status 与 detail 两列对调', file: 'src/report.mjs',
    find: 'L.push(`| \\`${o.id}\\` | ${o.claim} | ${o.status} | ${o.detail} |`);',
    replace: 'L.push(`| \\`${o.id}\\` | ${o.claim} | ${o.detail} | ${o.status} |`);', expect: T.REPORT_MD },
  { id: 'RP31', why: 'Markdown 发现表 severity 与 layer 两列对调', file: 'src/report.mjs',
    find: 'L.push(`| \\`${f.code}\\` | ${f.severity} | ${f.layer} | ${f.title} | ${f.message} |`);',
    replace: 'L.push(`| \\`${f.code}\\` | ${f.layer} | ${f.severity} | ${f.title} | ${f.message} |`);', expect: T.REPORT_MD },
  { id: 'RP32', why: 'Markdown 无见证也输出「可复现尝试见证」小节', file: 'src/report.mjs',
    find: 'if (result.witnesses.length > 0) {', replace: 'if (result.witnesses.length >= 0) {', expect: T.REPORT_MD },
  { id: 'RP33', why: 'Markdown 见证行的放行/拦截对调', file: 'src/report.mjs',
    find: "L.push(`- \\`${w.code}\\` — 尝试 ${attemptLabel(w.witness)} ${w.witness.allowed ? '放行' : '拦截'}；${w.message}`);",
    replace: "L.push(`- \\`${w.code}\\` — 尝试 ${attemptLabel(w.witness)} ${w.witness.allowed ? '拦截' : '放行'}；${w.message}`);", expect: T.REPORT_MD },
  { id: 'RP34', why: 'render 的 json 分派大小写写错', file: 'src/report.mjs',
    find: "if (format === 'json') return renderJson(result);", replace: "if (format === 'JSON') return renderJson(result);", expect: T.REPORT_DISPATCH },
  { id: 'RP35', why: 'render 的 markdown 分派漏掉 md 别名', file: 'src/report.mjs',
    find: "if (format === 'markdown' || format === 'md') return renderMarkdown(result);",
    replace: "if (format === 'markdown') return renderMarkdown(result);", expect: T.REPORT_DISPATCH },
  { id: 'RP36', why: 'verbose 的「见证类型」标签写错', file: 'src/report.mjs',
    find: 'out.push(`      见证类型：${w.kind}`);', replace: 'out.push(`      类型：${w.kind}`);', expect: T.REPORT_TEXT_BYPASS },

  // ════════════════════ src/cli.mjs ════════════════════
  { id: 'C01', why: 'USAGE 首行写错', file: 'src/cli.mjs',
    find: 'const USAGE = `rulesetproof — 审一份「GitHub 分支保护 / repository ruleset 策略」声明',
    replace: 'const USAGE = `rulesetproof — 审一份「GitHub 分支保护 / ruleset 策略」声明', expect: T.CLI_USAGE },
  { id: 'C02', why: 'USAGE 退出码 3 的说明写错', file: 'src/cli.mjs',
    find: '  3  未决（unproven）     存在 opaque dial 或两层证据矛盾',
    replace: '  3  未决（unproven）     存在 opaque dial', expect: T.CLI_USAGE },
  { id: 'C03', why: '--format 缺值报错文案写错', file: 'src/cli.mjs',
    find: "throw new UsageError('--format 需要一个值（text / json / markdown）');",
    replace: "throw new UsageError('--format 需要一个值');", expect: T.CLI_PARSE_BAD },
  { id: 'C04', why: '--format 白名单漏掉 md 别名', file: 'src/cli.mjs',
    find: "if (!['text', 'json', 'markdown', 'md'].includes(v)) throw new UsageError(`--format 不支持 ${JSON.stringify(v)}`);",
    replace: "if (!['text', 'json', 'markdown'].includes(v)) throw new UsageError(`--format 不支持 ${JSON.stringify(v)}`);", expect: T.CLI_PARSE },
  { id: 'C05', why: 'parseArgs 只把 -- 开头当选项（-x 被当成位置参数）', file: 'src/cli.mjs',
    find: "} else if (a.startsWith('-')) {", replace: "} else if (a.startsWith('--')) {", expect: T.CLI_PARSE_BAD },
  { id: 'C06', why: '--format=json 的值切片长度写错', file: 'src/cli.mjs',
    find: "const v = a === '--format' ? argv[i + 1] : a.slice('--format='.length);",
    replace: "const v = a === '--format' ? argv[i + 1] : a.slice('--format'.length);", expect: T.CLI_PARSE },
  { id: 'C07', why: 'parseArgs 不认 -q 短选项', file: 'src/cli.mjs',
    find: "else if (a === '--quiet' || a === '-q') out.quiet = true;", replace: "else if (a === '--quiet') out.quiet = true;", expect: T.CLI_PARSE },
  { id: 'C08', why: 'explain 缺码时给 undefined 而不是 null', file: 'src/cli.mjs',
    find: "if (out.command === 'explain') out.code = rest[1] ?? null;", replace: "if (out.command === 'explain') out.code = rest[1] ?? undefined;", expect: T.CLI_PARSE },
  { id: 'C09', why: 'audit 的文件参数取错位置', file: 'src/cli.mjs',
    find: "if (out.command === 'audit') out.file = rest[1] ?? null;", replace: "if (out.command === 'audit') out.file = rest[2] ?? null;", expect: T.CLI_PARSE },
  { id: 'C10', why: '--format 不再吞掉后面的值参数', file: 'src/cli.mjs',
    find: "if (a === '--format') i += 1;", replace: 'if (false) i += 1;', expect: T.CLI_PARSE },
  { id: 'C11', why: 'loadPolicy 缺路径报错文案写错', file: 'src/cli.mjs',
    find: "if (!path) throw new UsageError('缺少策略文件路径：rulesetproof audit <policy.json>');",
    replace: "if (!path) throw new UsageError('缺少策略文件路径');", expect: T.CLI_LOAD },
  { id: 'C12', why: 'loadPolicy 读不到文件抛 PolicyError 而不是 UsageError', file: 'src/cli.mjs',
    find: 'throw new UsageError(`读不到策略文件 ${path}：${e.message}`);', replace: 'throw new PolicyError(`读不到策略文件 ${path}：${e.message}`);', expect: T.CLI_LOAD },
  { id: 'C13', why: 'loadPolicy 坏 JSON 抛 UsageError 而不是 PolicyError', file: 'src/cli.mjs',
    find: 'throw new PolicyError(`策略文件不是合法 JSON：${e.message}`);', replace: 'throw new UsageError(`策略文件不是合法 JSON：${e.message}`);', expect: T.CLI_LOAD },
  { id: 'C14', why: '--version 的退出码写成 USAGE(2)', file: 'src/cli.mjs',
    find: 'if (args.version) return { stdout: `rulesetproof ${VERSION}`, exitCode: EXIT_CODES.SOUND };',
    replace: 'if (args.version) return { stdout: `rulesetproof ${VERSION}`, exitCode: EXIT_CODES.USAGE };', expect: T.CLI_RUN_BASIC },
  { id: 'C15', why: '无子命令的退出码写成 0', file: 'src/cli.mjs',
    find: 'if (args.command === null) return { stdout: USAGE, exitCode: EXIT_CODES.USAGE };',
    replace: 'if (args.command === null) return { stdout: USAGE, exitCode: EXIT_CODES.SOUND };', expect: T.CLI_RUN_BASIC },
  { id: 'C16', why: '--quiet 折叠掉退出码行（只输出结论行）', file: 'src/cli.mjs',
    find: 'return { stdout: `结论：${result.verdict}\\n退出码：${code}`, exitCode: code };',
    replace: 'return { stdout: `结论：${result.verdict}`, exitCode: code };', expect: T.CLI_QUIET },
  { id: 'C17', why: 'audit 忽略 --format（永远按 text 渲染）', file: 'src/cli.mjs',
    find: 'return { stdout: render(result, args.format, { verbose: args.verbose }), exitCode: exitCodeForVerdict(result.verdict) };',
    replace: "return { stdout: render(result, 'text', { verbose: args.verbose }), exitCode: exitCodeForVerdict(result.verdict) };", expect: T.CLI_AUDIT },
  { id: 'C18', why: 'audit 忽略 --verbose', file: 'src/cli.mjs',
    find: 'return { stdout: render(result, args.format, { verbose: args.verbose }), exitCode: exitCodeForVerdict(result.verdict) };',
    replace: 'return { stdout: render(result, args.format, { verbose: false }), exitCode: exitCodeForVerdict(result.verdict) };', expect: T.CLI_AUDIT },
  { id: 'C19', why: 'rules 忽略 --format（永远按 text 渲染）', file: 'src/cli.mjs',
    find: 'return { stdout: renderRules(RULES, args.format), exitCode: EXIT_CODES.SOUND };',
    replace: "return { stdout: renderRules(RULES, 'text'), exitCode: EXIT_CODES.SOUND };", expect: T.CLI_RULES },
  { id: 'C20', why: 'explain 规则码不做大小写归一', file: 'src/cli.mjs',
    find: 'const rule = RULES_BY_CODE.get(args.code.toUpperCase());', replace: 'const rule = RULES_BY_CODE.get(args.code);', expect: T.CLI_EXPLAIN },
  { id: 'C21', why: 'explain 缺码报错文案写错', file: 'src/cli.mjs',
    find: "if (!args.code) throw new UsageError('缺少规则码：rulesetproof explain RP105');",
    replace: "if (!args.code) throw new UsageError('缺少规则码');", expect: T.CLI_EXPLAIN },
  { id: 'C22', why: 'explain 未知码报错文案写错', file: 'src/cli.mjs',
    find: 'throw new UsageError(`未登记的规则码：${args.code}（可用 rulesetproof rules 查看全部）`);',
    replace: 'throw new UsageError(`未登记的规则码：${args.code}`);', expect: T.CLI_EXPLAIN },
  { id: 'C23', why: '未知子命令报错文案写错', file: 'src/cli.mjs',
    find: 'throw new UsageError(`不认识的子命令：${args.command}`);', replace: 'throw new UsageError(`未知子命令：${args.command}`);', expect: T.CLI_UNKNOWN },
  { id: 'C24', why: 'renderRules 标题写错', file: 'src/cli.mjs',
    find: "const L = ['规则码总表（按层级）', ''];", replace: "const L = ['规则码总表', ''];", expect: T.CLI_RULES_RENDER },
  { id: 'C25', why: 'renderRules 的 JSON 字段顺序把 breach 与 witnessKind 对调', file: 'src/cli.mjs',
    find: 'code: r.code, layer: r.layer, severity: r.severity, title: r.title, summary: r.summary, breach: r.breach, witnessKind: r.witnessKind,',
    replace: 'code: r.code, layer: r.layer, severity: r.severity, title: r.title, summary: r.summary, witnessKind: r.witnessKind, breach: r.breach,', expect: T.CLI_RULES },
  { id: 'C26', why: 'renderRules 的层级标题写错', file: 'src/cli.mjs',
    find: 'L.push(`── ${layer} ──`);', replace: 'L.push(`── ${layer}──`);', expect: T.CLI_RULES_RENDER },
  { id: 'C27', why: 'renderRules 的规则计数单位写错', file: 'src/cli.mjs',
    find: 'L.push(`共 ${rules.length} 条规则码。`);', replace: 'L.push(`共 ${rules.length} 条规则。`);', expect: T.CLI_RULES_RENDER },
  { id: 'C28', why: 'renderExplain 的 warning 提示后缀挂到 critical 上', file: 'src/cli.mjs',
    find: "`严重度：${rule.severity}${rule.severity === 'warning' ? '（提示，不改变结论）' : ''}`,",
    replace: "`严重度：${rule.severity}${rule.severity === 'critical' ? '（提示，不改变结论）' : ''}`,", expect: T.CLI_EXPLAIN_RENDER },
  { id: 'C29', why: 'renderExplain 的 breach 是/否对调', file: 'src/cli.mjs',
    find: "`是否说明「存在被放行却越过保护闸的尝试」：${rule.breach ? '是' : '否'}`,", replace: "`是否说明「存在被放行却越过保护闸的尝试」：${rule.breach ? '否' : '是'}`,", expect: T.CLI_EXPLAIN_RENDER },
  { id: 'C30', why: 'renderExplain 的见证判据文案写错', file: 'src/cli.mjs',
    find: '必须构造出 ${rule.witnessKind} 形态的见证（一次具体推送', replace: '必须构造出 ${rule.witnessKind} 形态的见证（一次推送', expect: T.CLI_EXPLAIN_RENDER },

  // ════════════════════ bin/rulesetproof.mjs ════════════════════
  { id: 'BN01', why: 'bin 的错误输出漏掉「退出码：2」行', file: 'bin/rulesetproof.mjs',
    find: 'process.stderr.write(`错误：${e.message}\\n退出码：2\\n`);', replace: 'process.stderr.write(`错误：${e.message}\\n`);', expect: T.CLI_BIN_ERR },
  { id: 'BN02', why: 'bin 把进程退出码永远设成 0', file: 'bin/rulesetproof.mjs',
    find: 'process.exitCode = exitCode;', replace: 'process.exitCode = 0;', expect: T.CLI_BIN },
  { id: 'BN03', why: 'bin 不再把 PolicyError 映射到退出码 2', file: 'bin/rulesetproof.mjs',
    find: 'e instanceof UsageError || e instanceof PolicyError || e instanceof ManifestError || e instanceof ScenarioError',
    replace: 'e instanceof UsageError || e instanceof ManifestError || e instanceof ScenarioError', expect: T.CLI_BIN_ERR },

  // ════════════════════ src/index.mjs ════════════════════
  { id: 'I01', why: 'index 把 provePolicy 改名导出', file: 'src/index.mjs',
    find: "export { provePolicy } from './proof.mjs';", replace: "export { provePolicy as provePolicyX } from './proof.mjs';", expect: T.CLI_API },
  { id: 'I02', why: 'index 漏导出 crossCheck', file: 'src/index.mjs',
    find: "export { OBLIGATION_CODES, CODE_TO_OBLIGATION, auditPolicy, crossCheck } from './audit.mjs';",
    replace: "export { OBLIGATION_CODES, CODE_TO_OBLIGATION, auditPolicy } from './audit.mjs';", expect: T.CLI_API },
  { id: 'I03', why: 'index 多导出一个符号', file: 'src/index.mjs',
    find: "export { VERSION } from './version.mjs';", replace: "export { VERSION } from './version.mjs';\nexport const EXTRA = 1;", expect: T.CLI_API },

  // ════════════════════ examples/fixtures ════════════════════
  { id: 'F01', why: 'RP103 夹具的 directPush 改回 pr-only（不再是单缺陷）', file: 'examples/fixtures/rp103-direct-push-allowed.json',
    find: '"mode": "allowed"', replace: '"mode": "pr-only"', expect: T.FIX_SINGLE },
  { id: 'F02', why: 'invalid-schema 夹具改成合法 schema（不再非法）', file: 'examples/fixtures/invalid-schema.json',
    find: '"schema": "rulesetproof.policy.v2"', replace: '"schema": "rulesetproof.policy.v1"', expect: T.FIX_INVALID },
  { id: 'F03', why: 'invalid-json 夹具补上右括号变成合法 JSON', file: 'examples/fixtures/invalid-json.json',
    find: '"name": "invalid-json",', replace: '"name": "invalid-json" }', expect: T.FIX_INVALID },
  { id: 'F04', why: 'sound-strict 夹具的 name 与文件名不一致', file: 'examples/fixtures/sound-strict.json',
    find: '"name": "sound-strict"', replace: '"name": "sound-strict-2"', expect: T.FIX_MATRIX },
  { id: 'F05', why: 'masked 夹具的 forcePush 改回 blocked（RP101 消失，RP110 变 controlled）', file: 'examples/fixtures/masked-admin-by-forcepush.json',
    find: '"mode": "allowed"', replace: '"mode": "blocked"', expect: T.FIX_MASKED },
  { id: 'F06', why: 'rp111-opaque-admins 的 opaque 改成 true（不再弃权）', file: 'examples/fixtures/rp111-opaque-admins.json',
    find: '"enforced": "opaque"', replace: '"enforced": true', expect: T.FIX_OPAQUE },
  { id: 'F07', why: 'multi-bypass-all 的 admins 改回 enforced=true（RP110 消失）', file: 'examples/fixtures/multi-bypass-all.json',
    find: '"enforced": false', replace: '"enforced": true', expect: T.FIX_MULTI },
];

const SYNC_EXPERIMENTS = [
  { id: 'S01', why: 'KIND_OF_CODE 的 RP103 形态名与规则表不一致', file: 'src/witness.mjs',
    find: "  RP103: 'direct-push-allowed',", replace: "  RP103: 'direct-push-allowedX'," },
  { id: 'S02', why: 'KIND_OF_CODE 多出未登记的 RP999', file: 'src/witness.mjs',
    find: 'export const KIND_OF_CODE = {', replace: "export const KIND_OF_CODE = {\n  RP999: 'ghost'," },
  { id: 'S03', why: 'src/audit.mjs 注释里出现未登记的规则码 RP999', file: 'src/audit.mjs',
    find: '// 见证规则码 → 结构证明里对应的义务（交叉核对④用）。', replace: '// 见证规则码 → 结构证明里对应的义务（交叉核对④用）。RP999' },
  { id: 'S04', why: '规则表把 RP112 改名成 RP199（README 仍写 RP112）', file: 'src/rules.mjs',
    find: "{ code: 'RP112', layer: 'meta',", replace: "{ code: 'RP199', layer: 'meta'," },
  { id: 'S05', why: 'README 里出现未登记的规则码 RP999', file: 'README.md',
    find: '## License', replace: '## License\n\nRP999' },
  { id: 'S06', why: 'README 规则总表漏掉 RP111 这一行', file: 'README.md',
    find: '| `RP111` | meta | unproven |', replace: '| `RP111X` | meta | unproven |' },
  { id: 'S07', why: 'README 规则总表把 RP106 的严重度写成 critical', file: 'README.md',
    find: '| `RP106` | review | error |', replace: '| `RP106` | review | critical |' },
  { id: 'S08', why: 'README 规则总表把 RP101 的层级写成 access', file: 'README.md',
    find: '| `RP101` | history | critical |', replace: '| `RP101` | access | critical |' },
  { id: 'S09', why: 'README 规则总表里 RP101 出现两次', file: 'README.md',
    find: '## License', replace: '| `RP101` | history | critical | 重复行 |\n\n## License' },
  { id: 'S10', why: 'LAYER_LABELS 缺少 bypass 层级标签', file: 'src/rules.mjs',
    find: "  bypass: '豁免层 —— 管理员是否绕过全部分支保护',", replace: "  bypassX: '豁免层 —— 管理员是否绕过全部分支保护'," },
  { id: 'S11', why: 'RP104 的 witnessKind 不在 WITNESS_KINDS 里', file: 'src/rules.mjs',
    find: "'force-push-allowed', 'deletion-allowed', 'direct-push-allowed', 'approval-not-required', 'stale-approval-kept',",
    replace: "'force-push-allowed', 'deletion-allowed', 'direct-push-allowed', 'approval-required', 'stale-approval-kept'," },
  { id: 'S12', why: 'RP105 声明 witnessKind 但 witness 改成 mutation（夹具覆盖不到）', file: 'src/rules.mjs',
    find: "witness: 'fixture', breach: true, witnessKind: 'stale-approval-kept' },",
    replace: "witness: 'mutation', breach: true, witnessKind: 'stale-approval-kept' }," },
  { id: 'S13', why: 'RP112 的 witness 从 mutation 改成 fixture（没有任何合法夹具命中 RP112）', file: 'src/rules.mjs',
    find: "witness: 'mutation', breach: false, witnessKind: null },",
    replace: "witness: 'fixture', breach: false, witnessKind: null }," },
  { id: 'S14', why: 'ARCHITECTURE 分层表把 audit 的允许 import 收紧到 L0（audit 实际 import proof）', file: 'ARCHITECTURE.md',
    find: '| L3 | audit | L0–L2 |', replace: '| L3 | audit | L0 |' },
  { id: 'S15', why: 'ARCHITECTURE 分层表把 report 模块名写错', file: 'ARCHITECTURE.md',
    find: '| L4 | report | L0–L1 |', replace: '| L4 | reportX | L0–L1 |' },
  { id: 'S16', why: 'ARCHITECTURE 分层表漏掉 github 模块', file: 'ARCHITECTURE.md',
    find: '| L0 | version, errors, verdict, rules, github | （无内部依赖） |', replace: '| L0 | version, errors, verdict, rules | （无内部依赖） |' },
  { id: 'S17', why: 'proof.mjs（L2）import 同层 witness.mjs', file: 'src/proof.mjs',
    find: "import { opaqueDials, getDial, DEFAULTS } from './policy.mjs';",
    replace: "import { opaqueDials, getDial, DEFAULTS } from './policy.mjs';\nimport { collectWitnesses } from './witness.mjs';" },
  { id: 'S18', why: 'engine.mjs（L1）import proof.mjs（L2）', file: 'src/engine.mjs',
    find: "import { resolveActor, validateRepo } from './repo.mjs';",
    replace: "import { resolveActor, validateRepo } from './repo.mjs';\nimport { provePolicy } from './proof.mjs';" },
  { id: 'S19', why: 'witness.mjs（L2）import audit.mjs（L3）', file: 'src/witness.mjs',
    find: "import { evaluateAttempt } from './engine.mjs';",
    replace: "import { evaluateAttempt } from './engine.mjs';\nimport { auditPolicy } from './audit.mjs';" },
  { id: 'S20', why: 'rp106 夹具的 codeowners 改回 true（RP106 声明 fixture 却没有任何夹具命中）', file: 'examples/fixtures/rp106-codeowner-not-required.json',
    find: '"codeowners": false', replace: '"codeowners": true' },
  { id: 'S21', why: 'src/report.mjs 注释里出现未登记的规则码 RP999', file: 'src/report.mjs',
    find: '// L4：报告渲染 —— 把审计结果变成屏幕文本 / JSON / Markdown。', replace: '// L4：报告渲染 —— 把审计结果变成屏幕文本 / JSON / Markdown。RP999' },
  { id: 'S22', why: 'README 规则总表把 RP108 的严重度写成 errorX', file: 'README.md',
    find: '| `RP108` | checks | error |', replace: '| `RP108` | checks | errorX |' },
];

function cleanEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runTests(dir) {
  const files = readdirSync(join(dir, 'test')).filter((n) => n.endsWith('.test.mjs')).sort().map((n) => join('test', n));
  const r = spawnSync(process.execPath, ['--test', ...files], {
    cwd: dir,
    encoding: 'utf8',
    env: cleanEnv(),
    maxBuffer: 32 * 1024 * 1024,
  });
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  // TAP 输出把反斜杠转义成 \\、# 转义成 \#；还原后再与 test/ 里的用例名逐字比对（铁律 167）
  const failed = [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim().replace(/\\(.)/g, '$1'));
  const total = Number((/# tests (\d+)/.exec(text) ?? [])[1] ?? -1);
  const pass = Number((/# pass (\d+)/.exec(text) ?? [])[1] ?? -1);
  return { status: r.status, failed, total, pass, text };
}

const countOf = (haystack, needle) => haystack.split(needle).length - 1;

function testNames() {
  const names = new Set();
  for (const f of readdirSync(join(ROOT, 'test')).filter((n) => n.endsWith('.test.mjs'))) {
    const src = readFileSync(join(ROOT, 'test', f), 'utf8');
    for (const m of src.matchAll(/^test\('([^']+)'/gm)) names.add(m[1]);
  }
  return names;
}

// ── --lint：只核对 find 唯一性与 expect 用例名（铁律 159）─────
if (ARG === '--lint') {
  let bad = 0;
  const names = testNames();
  for (const m of MUTATIONS) {
    if (!existsSync(join(ROOT, m.file))) {
      process.stdout.write(`无效 ${m.id} ${m.file} 文件不存在\n`);
      bad += 1;
      continue;
    }
    const n = countOf(readFileSync(join(ROOT, m.file), 'utf8'), m.find);
    if (n !== 1) {
      process.stdout.write(`无效 ${m.id} ${m.file} 出现 ${n} 次：${m.find.slice(0, 60).replace(/\n/g, '\\n')}\n`);
      bad += 1;
    }
    if (!names.has(m.expect)) {
      process.stdout.write(`指错 ${m.id} expect 不是任何用例名：${m.expect}\n`);
      bad += 1;
    }
  }
  for (const e of SYNC_EXPERIMENTS) {
    if (!existsSync(join(ROOT, e.file))) {
      process.stdout.write(`无效 ${e.id} ${e.file} 文件不存在\n`);
      bad += 1;
      continue;
    }
    const n = countOf(readFileSync(join(ROOT, e.file), 'utf8'), e.find);
    if (n !== 1) {
      process.stdout.write(`无效 ${e.id} ${e.file} 出现 ${n} 次：${e.find.slice(0, 60).replace(/\n/g, '\\n')}\n`);
      bad += 1;
    }
  }
  process.stdout.write(`lint：${MUTATIONS.length} 条变异 + ${SYNC_EXPERIMENTS.length} 条对账实验，find 不唯一 / expect 不合法 ${bad} 条\n`);
  process.exitCode = bad === 0 ? 0 : 1;
} else {
  // ── 基线 ──────────────────────────────────────────────────────
  const base = runTests(ROOT);
  if (base.status !== 0 || base.failed.length > 0) {
    process.stderr.write(`基线不是全绿（${base.pass}/${base.total}），变异测试无意义：\n${base.failed.join('\n')}\n`);
    process.exit(2);
  }

  const selected = MUTATIONS.filter((m) => picked(m.id));
  const work = mkdtempSync(join(tmpdir(), 'rulesetproof-mutate-'));
  const rows = [];
  let survived = 0;
  let misdirected = 0;

  try {
    for (const m of selected) {
      const dir = join(work, m.id);
      mkdirSync(dir, { recursive: true });
      for (const sub of ['src', 'test', 'examples', 'bin']) {
        cpSync(join(ROOT, sub), join(dir, sub), { recursive: true });
      }
      cpSync(join(ROOT, 'package.json'), join(dir, 'package.json'));

      const target = join(dir, m.file);
      const before = readFileSync(target, 'utf8');
      const n = countOf(before, m.find);
      if (n !== 1) {
        rows.push({ id: m.id, state: '无效', detail: `变异点在 ${m.file} 里出现 ${n} 次（必须恰好 1 次）：${m.find.slice(0, 48)}` });
        misdirected += 1;
        continue;
      }
      writeFileSync(target, before.replace(m.find, () => m.replace));
      const r = runTests(dir);
      writeFileSync(target, before);

      if (r.status === 0) {
        rows.push({ id: m.id, state: '存活', detail: `${m.why}（${r.pass}/${r.total} 仍全绿）` });
        survived += 1;
        continue;
      }
      const hit = r.failed.some((name) => name === m.expect);
      if (!hit) {
        rows.push({ id: m.id, state: '指错', detail: `${m.why} → 红在：${r.failed.slice(0, 2).join(' / ') || '（未捕获）'}；期望 ${m.expect}` });
        misdirected += 1;
        continue;
      }
      rows.push({ id: m.id, state: '被杀', detail: `${m.why} → ${r.failed.length} 条红，含预期用例` });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  // ── 对账脚本受控实验 ────────────────────────────────────────────
  function runSync(dir) {
    const r = spawnSync(process.execPath, ['scripts/check-rules-sync.mjs'], {
      cwd: dir,
      encoding: 'utf8',
      env: cleanEnv(),
      maxBuffer: 32 * 1024 * 1024,
    });
    return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  }

  const selectedSync = SYNC_EXPERIMENTS.filter((e) => picked(e.id));
  const syncRows = [];
  let syncMissed = 0;
  const work2 = mkdtempSync(join(tmpdir(), 'rulesetproof-sync-'));
  try {
    for (const e of selectedSync) {
      const dir = join(work2, e.id);
      mkdirSync(dir, { recursive: true });
      for (const sub of ['src', 'scripts', 'test', 'examples', 'bin']) {
        cpSync(join(ROOT, sub), join(dir, sub), { recursive: true });
      }
      for (const f of ['package.json', 'README.md', 'ARCHITECTURE.md']) {
        if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(dir, f));
      }
      const target = join(dir, e.file);
      const before = readFileSync(target, 'utf8');
      const n = countOf(before, e.find);
      if (n !== 1) {
        syncRows.push({ id: e.id, state: '无效', detail: `实验点在 ${e.file} 里出现 ${n} 次（必须恰好 1 次）：${e.find.slice(0, 40)}` });
        syncMissed += 1;
        continue;
      }
      writeFileSync(target, before.replace(e.find, () => e.replace));
      const r = runSync(dir);
      writeFileSync(target, before);
      if (r.status === 0) {
        syncRows.push({ id: e.id, state: '漏检', detail: `${e.why}（sync 仍然退出 0）` });
        syncMissed += 1;
      } else {
        const firstFail = (r.out.match(/· (.+)/) ?? [])[1] ?? '（有失败但没印原因）';
        syncRows.push({ id: e.id, state: '被抓', detail: `${e.why} → ${firstFail}` });
      }
    }
  } finally {
    rmSync(work2, { recursive: true, force: true });
  }

  const out = [];
  out.push('rulesetproof · 变异测试');
  out.push('');
  out.push(`基线 ${base.pass}/${base.total} 全绿，变异 ${selected.length} 条，对账受控实验 ${selectedSync.length} 条`);
  out.push('');
  out.push('【源码变异】');
  for (const row of rows) {
    out.push(`  ${row.id}  ${row.state.padEnd(2, '　')}  ${row.detail}`);
  }
  out.push('');
  out.push('【对账脚本受控实验】');
  for (const row of syncRows) {
    out.push(`  ${row.id}  ${row.state.padEnd(2, '　')}  ${row.detail}`);
  }
  out.push('');
  out.push(`被杀 ${rows.filter((r) => r.state === '被杀').length} / 存活 ${survived} / 指错 ${misdirected}`
    + ` / 对账漏检 ${syncMissed}`);
  const ok = survived === 0 && misdirected === 0 && syncMissed === 0;
  out.push(ok ? '结论 全部变异被杀，对账脚本的每条断言都能被证伪' : '结论 有变异存活、expect 指错或对账漏检');
  out.push(`退出码 ${ok ? 0 : 1}`);
  process.stdout.write(`${out.join('\n')}\n`);
  process.exitCode = ok ? 0 : 1;
}
