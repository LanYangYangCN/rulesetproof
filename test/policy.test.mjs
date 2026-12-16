import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA, SECTIONS, OPAQUE, DIAL_SPECS, DEFAULTS, DIAL_NAMES, ENUM_DIAL_NAMES, BOOL_DIAL_NAMES,
  validatePolicy, opaqueDials, getDial, setDial, clonePolicy, PolicyError,
} from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'examples', 'fixtures');
const raw = (extra = {}) => ({ schema: SCHEMA, name: 't', ...extra });

test('policy：常量 SCHEMA / SECTIONS / OPAQUE 固定', () => {
  assert.equal(SCHEMA, 'rulesetproof.policy.v1');
  assert.equal(OPAQUE, 'opaque');
  assert.deepEqual(SECTIONS, ['forcePush', 'deletion', 'directPush', 'reviews', 'statusChecks', 'conversation', 'admins']);
  assert.equal(new Set(SECTIONS).size, SECTIONS.length);
});

test('policy：默认值是一份严格策略（DIAL_SPECS 10 项，默认与 DEFAULTS 一致）', () => {
  assert.equal(DIAL_SPECS.length, 10);
  assert.deepEqual(DEFAULTS, {
    'forcePush.mode': 'blocked',
    'deletion.mode': 'blocked',
    'directPush.mode': 'pr-only',
    'reviews.required': 'enabled',
    'reviews.staleDismissal': 'dismiss',
    'reviews.codeowners': true,
    'statusChecks.required': true,
    'statusChecks.strict': true,
    'conversation.resolution': true,
    'admins.enforced': true,
  });
  for (const spec of DIAL_SPECS) {
    assert.equal(DEFAULTS[spec.name], spec.default);
    assert.equal(typeof spec.section, 'string');
    assert.ok(SECTIONS.includes(spec.section));
    assert.equal(`${spec.section}.${spec.key}`, spec.name);
    assert.ok(['enum', 'bool'].includes(spec.type));
    if (spec.type === 'enum') {
      assert.equal(spec.values.length, 2);
      assert.equal(spec.values[0], spec.default);
      assert.ok(!spec.values.includes(OPAQUE));
    } else {
      assert.equal(spec.default, true);
      assert.equal(spec.values, undefined);
    }
  }
  assert.equal(new Set(DIAL_NAMES).size, 10);
});

test('policy：DIAL_NAMES 顺序固定，ENUM / BOOL 划分正确', () => {
  assert.deepEqual(DIAL_NAMES, [
    'forcePush.mode', 'deletion.mode', 'directPush.mode', 'reviews.required', 'reviews.staleDismissal',
    'reviews.codeowners', 'statusChecks.required', 'statusChecks.strict', 'conversation.resolution', 'admins.enforced',
  ]);
  assert.deepEqual(ENUM_DIAL_NAMES, ['forcePush.mode', 'deletion.mode', 'directPush.mode', 'reviews.required', 'reviews.staleDismissal']);
  assert.deepEqual(BOOL_DIAL_NAMES, ['reviews.codeowners', 'statusChecks.required', 'statusChecks.strict', 'conversation.resolution', 'admins.enforced']);
  assert.deepEqual([...ENUM_DIAL_NAMES, ...BOOL_DIAL_NAMES].sort(), [...DIAL_NAMES].sort());
});

test('policy：minimal 归一为全默认值，缺 name 时为 unnamed，不修改输入', () => {
  const input = { schema: SCHEMA };
  const p = validatePolicy(input);
  assert.deepEqual(input, { schema: SCHEMA });
  assert.deepEqual(p, {
    schema: SCHEMA,
    name: 'unnamed',
    forcePush: { mode: 'blocked' },
    deletion: { mode: 'blocked' },
    directPush: { mode: 'pr-only' },
    reviews: { required: 'enabled', staleDismissal: 'dismiss', codeowners: true },
    statusChecks: { required: true, strict: true },
    conversation: { resolution: true },
    admins: { enforced: true },
  });
  assert.deepEqual(Object.keys(p), ['schema', 'name', ...SECTIONS]);
  for (const n of DIAL_NAMES) assert.equal(getDial(p, n), DEFAULTS[n], n);
  assert.deepEqual(opaqueDials(p), []);
});

test('policy：enum dial 非法取值 / 非字符串抛 PolicyError', () => {
  assert.throws(() => validatePolicy(raw({ forcePush: { mode: 'deny' } })), (e) => e instanceof PolicyError && e.message === 'forcePush.mode 必须是 blocked / allowed 或 "opaque"（收到 "deny"）');
  assert.throws(() => validatePolicy(raw({ directPush: { mode: 'allowed ' } })), /directPush\.mode 必须是 pr-only \/ allowed 或 "opaque"（收到 "allowed "）/);
  assert.throws(() => validatePolicy(raw({ reviews: { required: 'on' } })), /reviews\.required 必须是 enabled \/ disabled 或 "opaque"（收到 "on"）/);
  assert.throws(() => validatePolicy(raw({ reviews: { staleDismissal: 'drop' } })), /reviews\.staleDismissal 必须是 dismiss \/ keep 或 "opaque"（收到 "drop"）/);
  assert.throws(() => validatePolicy(raw({ forcePush: { mode: 1 } })), /forcePush\.mode 必须是 blocked \/ allowed 或 "opaque"（收到 1）/);
  assert.throws(() => validatePolicy(raw({ deletion: { mode: true } })), /deletion\.mode 必须是 blocked \/ allowed 或 "opaque"（收到 true）/);
  assert.throws(() => validatePolicy(raw({ deletion: { mode: null } })), /deletion\.mode 必须是 blocked \/ allowed 或 "opaque"（收到 null）/);
});

test('policy：bool dial 非布尔抛 PolicyError', () => {
  assert.throws(() => validatePolicy(raw({ admins: { enforced: 'yes' } })), (e) => e instanceof PolicyError && e.message === 'admins.enforced 必须是 true / false 或 "opaque"（收到 "yes"）');
  assert.throws(() => validatePolicy(raw({ reviews: { codeowners: 1 } })), /reviews\.codeowners 必须是 true \/ false 或 "opaque"（收到 1）/);
  assert.throws(() => validatePolicy(raw({ statusChecks: { required: 'true' } })), /statusChecks\.required 必须是 true \/ false 或 "opaque"（收到 "true"）/);
  assert.throws(() => validatePolicy(raw({ statusChecks: { strict: 0 } })), /statusChecks\.strict 必须是 true \/ false 或 "opaque"（收到 0）/);
  assert.throws(() => validatePolicy(raw({ conversation: { resolution: null } })), /conversation\.resolution 必须是 true \/ false 或 "opaque"（收到 null）/);
});

test('policy：opaque 对两类 dial 都合法，opaqueDials 按登记顺序', () => {
  const a = validatePolicy(raw({ admins: { enforced: OPAQUE }, forcePush: { mode: OPAQUE } }));
  assert.equal(a.admins.enforced, 'opaque');
  assert.equal(a.forcePush.mode, 'opaque');
  assert.deepEqual(opaqueDials(a), ['forcePush.mode', 'admins.enforced']);
  const b = validatePolicy(raw({
    conversation: { resolution: OPAQUE }, statusChecks: { strict: OPAQUE, required: OPAQUE },
    reviews: { codeowners: OPAQUE, required: OPAQUE }, deletion: { mode: OPAQUE },
  }));
  assert.deepEqual(opaqueDials(b), ['deletion.mode', 'reviews.required', 'reviews.codeowners', 'statusChecks.required', 'statusChecks.strict', 'conversation.resolution']);
  assert.deepEqual(opaqueDials(validatePolicy(raw({}))), []);
  assert.deepEqual(opaqueDials(validatePolicy(raw({ admins: { enforced: true } }))), []);
});

test('policy：未知顶层字段 / 未知节内字段 / 节类型不对 / 非对象抛 PolicyError', () => {
  assert.throws(() => validatePolicy(raw({ bypass: { mode: 'none' } })), (e) => e instanceof PolicyError && e.message === '策略里不认识的字段：bypass');
  assert.throws(() => validatePolicy(raw({ name2: 'x' })), /策略里不认识的字段：name2/);
  assert.throws(() => validatePolicy(raw({ reviews: [] })), (e) => e instanceof PolicyError && e.message === 'reviews 必须是 JSON 对象');
  assert.throws(() => validatePolicy(raw({ forcePush: 'blocked' })), /forcePush 必须是 JSON 对象/);
  assert.throws(() => validatePolicy(raw({ statusChecks: null })), /statusChecks 必须是 JSON 对象/);
  assert.throws(() => validatePolicy(raw({ forcePush: { mode: 'blocked', force: true } })), (e) => e instanceof PolicyError && e.message === 'forcePush 里不认识的字段：force');
  assert.throws(() => validatePolicy(raw({ reviews: { approvals: 2 } })), /reviews 里不认识的字段：approvals/);
  assert.throws(() => validatePolicy(raw({ statusChecks: { required: true, strict: true, contexts: [] } })), /statusChecks 里不认识的字段：contexts/);
  assert.throws(() => validatePolicy(raw({ admins: { enforced: true, bypass: [] } })), /admins 里不认识的字段：bypass/);
  assert.throws(() => validatePolicy(null), (e) => e instanceof PolicyError && e.message === '策略必须是 JSON 对象');
  assert.throws(() => validatePolicy([]), /策略必须是 JSON 对象/);
  assert.throws(() => validatePolicy('x'), /策略必须是 JSON 对象/);
  assert.throws(() => validatePolicy(undefined), /策略必须是 JSON 对象/);
});

test('policy：schema 不符 / name 非空字符串校验', () => {
  assert.throws(() => validatePolicy({ schema: 'rulesetproof.policy.v2', name: 'x' }), (e) => e instanceof PolicyError && e.message === 'schema 必须是 "rulesetproof.policy.v1"（收到 "rulesetproof.policy.v2"）');
  assert.throws(() => validatePolicy({ schema: 1 }), /schema 必须是 "rulesetproof\.policy\.v1"（收到 1）/);
  assert.throws(() => validatePolicy({ name: 'x' }), /schema 必须是 "rulesetproof\.policy\.v1"（收到 undefined）/);
  assert.throws(() => validatePolicy({ schema: SCHEMA, name: '' }), (e) => e instanceof PolicyError && e.message === 'name 必须是非空字符串');
  assert.throws(() => validatePolicy({ schema: SCHEMA, name: 42 }), /name 必须是非空字符串/);
  assert.throws(() => validatePolicy({ schema: SCHEMA, name: null }), /name 必须是非空字符串/);
  assert.equal(validatePolicy({ schema: SCHEMA, name: 'x' }).name, 'x');
});

test('policy：getDial / setDial / clonePolicy 语义', () => {
  const p = validatePolicy(raw({ reviews: { required: 'disabled' }, admins: { enforced: false } }));
  assert.equal(getDial(p, 'reviews.required'), 'disabled');
  assert.equal(getDial(p, 'admins.enforced'), false);
  assert.equal(getDial(p, 'forcePush.mode'), 'blocked');
  assert.equal(getDial(p, 'no.such'), undefined);
  assert.equal(getDial(p, 'reviews.nope'), undefined);
  assert.equal(getDial(null, 'reviews.required'), undefined);

  const q = setDial(p, 'forcePush.mode', 'allowed');
  assert.notEqual(q, p);
  assert.equal(q.forcePush.mode, 'allowed');
  assert.equal(p.forcePush.mode, 'blocked');
  assert.equal(q.reviews, p.reviews);
  assert.equal(q.reviews.required, 'disabled');
  assert.equal(getDial(setDial(p, 'admins.enforced', true), 'admins.enforced'), true);
  assert.throws(() => setDial(p, 'nope.x', 1), /未知 dial：nope\.x/);
  assert.throws(() => setDial(p, 'reviews.nope', 1), /未知 dial：reviews\.nope/);

  const c = clonePolicy(p);
  assert.notEqual(c, p);
  assert.deepEqual(c, p);
  for (const s of SECTIONS) assert.notEqual(c[s], p[s], s);
  c.reviews.required = 'enabled';
  c.admins.enforced = true;
  assert.equal(p.reviews.required, 'disabled');
  assert.equal(p.admins.enforced, false);
});

test('policy：全部非法夹具在结构校验层抛 PolicyError', () => {
  const files = readdirSync(FIX).filter((n) => n.startsWith('invalid-')).sort();
  assert.equal(files.length, 16);
  let policyErrors = 0;
  let syntaxErrors = 0;
  for (const f of files) {
    const text = readFileSync(join(FIX, f), 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      assert.ok(e instanceof SyntaxError, f);
      syntaxErrors += 1;
      continue;
    }
    assert.throws(() => validatePolicy(parsed), (e) => e instanceof PolicyError && e.name === 'PolicyError' && e.code === 'ERR_POLICY' && e.message.length > 0, f);
    policyErrors += 1;
  }
  assert.equal(syntaxErrors, 1);
  assert.equal(policyErrors, 15);
});
