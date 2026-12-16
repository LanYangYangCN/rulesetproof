// L6：公共 API 汇总（纯 re-export）。
export { VERSION } from './version.mjs';
export { UsageError, PolicyError, ManifestError, ScenarioError, ERR_USAGE, ERR_POLICY, ERR_MANIFEST, ERR_SCENARIO } from './errors.mjs';
export {
  VERDICTS, EXIT_CODES, effectOfSeverity, verdictFromFindings, exitCodeForVerdict, combineProofStatuses,
} from './verdict.mjs';
export {
  RULES, RULES_BY_CODE, RULE_ORDER, BREACH_CODES, WITNESS_KINDS, LAYERS, LAYER_LABELS, SEVERITIES, DECIDING_SEVERITIES, finding,
} from './rules.mjs';
export {
  ACTORS, ACTOR_REFS, ACTIONS, ACTION_LABELS, GATE_IDS, GATE_LABELS, PR_FIELDS, PR_REQUIRED_APPROVALS,
  isPlainObject, actorByRef, isAdmin, validApprovalCount, staleCountOf,
} from './github.mjs';
export {
  SCHEMA, SECTIONS, OPAQUE, DIAL_SPECS, DEFAULTS, DIAL_NAMES, ENUM_DIAL_NAMES, BOOL_DIAL_NAMES,
  validatePolicy, opaqueDials, getDial, setDial, clonePolicy,
} from './policy.mjs';
export {
  REPO, PROTECTED_BRANCH, CODEOWNERS_PATH, repoFor, validateRepo, resolveActor,
} from './repo.mjs';
export { TOP_RULES, renderProtection, enabledRuleCount } from './render.mjs';
export { normalizeAttempt, validateProtection, evaluateAttempt } from './engine.mjs';
export { provePolicy } from './proof.mjs';
export {
  KIND_OF_CODE, ALL_DIALS, PROBE_ATTEMPTS, isDeviant, resetDial, isolateDial, effectiveConfig, collectWitnesses,
} from './witness.mjs';
export { OBLIGATION_CODES, CODE_TO_OBLIGATION, auditPolicy, crossCheck } from './audit.mjs';
export {
  render, renderText, renderJson, renderMarkdown, attemptLabel, gateLabel, observationLabel, necessityLabel, layerShort,
  VERDICT_MARK, severityTag,
} from './report.mjs';
export { USAGE, parseArgs, loadPolicy, run, renderRules, renderExplain } from './cli.mjs';
