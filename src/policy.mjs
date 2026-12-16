// L1：策略校验与归一 —— 把「一份被声明的分支保护策略」变成带默认值的规范对象。
// 结构不合法一律 PolicyError（CLI 退出 2），不静默回落到默认值。
//
// 被审对象是一份「GitHub 分支保护 / repository ruleset 策略」声明：7 个 section、10 个 dial：
//   forcePush.mode           强推（blocked / allowed）
//   deletion.mode            删除分支（blocked / allowed）
//   directPush.mode          不经 PR 的直接推送（pr-only / allowed）
//   reviews.required         合并 PR 是否要求审批（enabled / disabled）
//   reviews.staleDismissal   追加提交后过期审批是否失效（dismiss / keep）
//   reviews.codeowners       是否要求 CODEOWNERS 审查（bool）
//   statusChecks.required    合并 PR 是否要求必需状态检查（bool）
//   statusChecks.strict      是否要求分支与基线同步（bool）
//   conversation.resolution  是否要求解决评审会话（bool）
//   admins.enforced          管理员是否同样受保护约束（bool）
// 任何 dial 都可以写成字符串 "opaque" —— 表示该处行为不在模型内（弃权，不冒充 sound）。
import { PolicyError } from './errors.mjs';
import { isPlainObject } from './github.mjs';

export const SCHEMA = 'rulesetproof.policy.v1';

export const SECTIONS = ['forcePush', 'deletion', 'directPush', 'reviews', 'statusChecks', 'conversation', 'admins'];

export const OPAQUE = 'opaque';

// 全部 dial 的登记表（顺序固定：按 section 分组；枚举 → 布尔）。
// 默认值是一份严格策略：禁止强推、禁止删除、必须走 PR、要求审批、过期审批失效、要求 CODEOWNERS 审查、
// 要求状态检查、要求分支最新、要求解决会话、管理员同样受约束。
export const DIAL_SPECS = [
  { name: 'forcePush.mode', section: 'forcePush', key: 'mode', type: 'enum', values: ['blocked', 'allowed'], default: 'blocked' },
  { name: 'deletion.mode', section: 'deletion', key: 'mode', type: 'enum', values: ['blocked', 'allowed'], default: 'blocked' },
  { name: 'directPush.mode', section: 'directPush', key: 'mode', type: 'enum', values: ['pr-only', 'allowed'], default: 'pr-only' },
  { name: 'reviews.required', section: 'reviews', key: 'required', type: 'enum', values: ['enabled', 'disabled'], default: 'enabled' },
  { name: 'reviews.staleDismissal', section: 'reviews', key: 'staleDismissal', type: 'enum', values: ['dismiss', 'keep'], default: 'dismiss' },
  { name: 'reviews.codeowners', section: 'reviews', key: 'codeowners', type: 'bool', default: true },
  { name: 'statusChecks.required', section: 'statusChecks', key: 'required', type: 'bool', default: true },
  { name: 'statusChecks.strict', section: 'statusChecks', key: 'strict', type: 'bool', default: true },
  { name: 'conversation.resolution', section: 'conversation', key: 'resolution', type: 'bool', default: true },
  { name: 'admins.enforced', section: 'admins', key: 'enforced', type: 'bool', default: true },
];

export const DEFAULTS = Object.fromEntries(DIAL_SPECS.map((d) => [d.name, d.default]));
export const DIAL_NAMES = DIAL_SPECS.map((d) => d.name);
export const ENUM_DIAL_NAMES = DIAL_SPECS.filter((d) => d.type === 'enum').map((d) => d.name);
export const BOOL_DIAL_NAMES = DIAL_SPECS.filter((d) => d.type === 'bool').map((d) => d.name);

const TOP_KEYS = ['schema', 'name', ...SECTIONS];

function pickEnum(value, name, spec) {
  if (value === undefined) return spec.default;
  if (value === OPAQUE) return OPAQUE;
  if (typeof value !== 'string' || !spec.values.includes(value)) {
    throw new PolicyError(`${name} 必须是 ${spec.values.join(' / ')} 或 "opaque"（收到 ${JSON.stringify(value)}）`);
  }
  return value;
}

function pickBool(value, name, spec) {
  if (value === undefined) return spec.default;
  if (value === OPAQUE) return OPAQUE;
  if (typeof value !== 'boolean') {
    throw new PolicyError(`${name} 必须是 true / false 或 "opaque"（收到 ${JSON.stringify(value)}）`);
  }
  return value;
}

const PICKERS = { enum: pickEnum, bool: pickBool };

export function validatePolicy(raw) {
  if (!isPlainObject(raw)) throw new PolicyError('策略必须是 JSON 对象');
  for (const k of Object.keys(raw)) {
    if (!TOP_KEYS.includes(k)) throw new PolicyError(`策略里不认识的字段：${k}`);
  }
  if (raw.schema !== SCHEMA) {
    throw new PolicyError(`schema 必须是 "${SCHEMA}"（收到 ${JSON.stringify(raw.schema)}）`);
  }
  const name = raw.name === undefined ? 'unnamed' : raw.name;
  if (typeof name !== 'string' || name.length === 0) throw new PolicyError('name 必须是非空字符串');

  const sections = {};
  for (const section of SECTIONS) {
    const rawSection = raw[section];
    if (rawSection === undefined) {
      sections[section] = {};
    } else if (!isPlainObject(rawSection)) {
      throw new PolicyError(`${section} 必须是 JSON 对象`);
    } else {
      sections[section] = { ...rawSection };
    }
  }

  for (const section of SECTIONS) {
    const allowed = DIAL_SPECS.filter((s) => s.section === section).map((s) => s.key);
    for (const k of Object.keys(sections[section])) {
      if (!allowed.includes(k)) throw new PolicyError(`${section} 里不认识的字段：${k}`);
    }
  }

  for (const spec of DIAL_SPECS) {
    const rawValue = sections[spec.section][spec.key];
    sections[spec.section][spec.key] = PICKERS[spec.type](rawValue, spec.name, spec);
  }

  return {
    schema: SCHEMA,
    name,
    forcePush: { mode: sections.forcePush.mode },
    deletion: { mode: sections.deletion.mode },
    directPush: { mode: sections.directPush.mode },
    reviews: { required: sections.reviews.required, staleDismissal: sections.reviews.staleDismissal, codeowners: sections.reviews.codeowners },
    statusChecks: { required: sections.statusChecks.required, strict: sections.statusChecks.strict },
    conversation: { resolution: sections.conversation.resolution },
    admins: { enforced: sections.admins.enforced },
  };
}

// 哪些 dial 被声明为 opaque —— 顺序固定（按 DIAL_SPECS 登记顺序），供 RP111 与结构证明的义务使用。
export function opaqueDials(policy) {
  const out = [];
  for (const spec of DIAL_SPECS) {
    if (policy?.[spec.section]?.[spec.key] === OPAQUE) out.push(spec.name);
  }
  return out;
}

export function getDial(policy, name) {
  const [section, key] = name.split('.');
  return policy?.[section]?.[key];
}

export function setDial(policy, name, value) {
  const [section, key] = name.split('.');
  if (!SECTIONS.includes(section) || !DIAL_NAMES.includes(name)) throw new Error(`未知 dial：${name}`);
  return {
    ...policy,
    [section]: { ...policy[section], [key]: value },
  };
}

export function clonePolicy(policy) {
  return {
    ...policy,
    forcePush: { ...policy.forcePush },
    deletion: { ...policy.deletion },
    directPush: { ...policy.directPush },
    reviews: { ...policy.reviews },
    statusChecks: { ...policy.statusChecks },
    conversation: { ...policy.conversation },
    admins: { ...policy.admins },
  };
}
