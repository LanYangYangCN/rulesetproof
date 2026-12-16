import test from 'node:test';
import assert from 'node:assert/strict';
import { SCHEMA, validatePolicy, provePolicy, clonePolicy } from '../src/index.mjs';

const pol = (extra = {}) => validatePolicy({ schema: SCHEMA, name: 't', ...extra });
const IDS = [
  'P-FORCE-PUSH-BLOCKED', 'P-DELETION-BLOCKED', 'P-DIRECT-PUSH-BLOCKED', 'P-APPROVAL-REQUIRED', 'P-STALE-APPROVAL-DISMISSED',
  'P-CODEOWNER-REVIEW-REQUIRED', 'P-STATUS-CHECKS-REQUIRED', 'P-STRICT-UP-TO-DATE', 'P-CONVERSATION-RESOLUTION-REQUIRED', 'P-ADMIN-BYPASS-DENIED',
];
const statusOf = (res, id) => res.obligations.find((o) => o.id === id)?.status;
const detailOf = (res, id) => res.obligations.find((o) => o.id === id)?.detail;

test('proof：默认严格策略 10 条义务全 sound，status sound，opaqueDials 空', () => {
  const res = provePolicy(pol());
  assert.equal(res.status, 'sound');
  assert.deepEqual(res.opaqueDials, []);
  assert.deepEqual(res.obligations.map((o) => o.id), IDS);
  assert.deepEqual(res.obligations.map((o) => o.status), IDS.map(() => 'sound'));
  assert.deepEqual(res.obligations.map((o) => o.detail), [
    'forcePush.mode=blocked：non_fast_forward 闸开启，contributor 的强推被拒',
    'deletion.mode=blocked：deletion 闸开启，contributor 的删除被拒',
    'directPush.mode=pr-only：pull_request 闸开启，contributor 的直接推送被拒',
    'reviews.required=enabled：requiredApprovingReviewCount=1，0 审批的 PR 被 approving_review 闸拦截',
    'reviews.staleDismissal=dismiss：dismissStaleReviewsOnPush=true，过期审批不计入有效审批',
    'reviews.codeowners=true：requireCodeOwnerReview=true，未获 CODEOWNERS 审批的 PR 被 code_owner_review 闸拦截',
    'statusChecks.required=true：required_status_checks 闸开启，检查未通过的 PR 被拦截',
    'statusChecks.strict=true：strictRequiredStatusChecksPolicy=true，落后基线的 PR 被 strict_up_to_date 闸拦截',
    'conversation.resolution=true：conversation_resolution 闸开启，有未解决会话的 PR 被拦截',
    'admins.enforced=true：enforce_admins=true、bypass_actors=[]，admin 的尝试与 contributor 一样逐闸求值',
  ]);
  assert.deepEqual(res.obligations.map((o) => o.claim), [
    '受保护分支禁止强推（forcePush.mode=blocked）：改写 main 历史的强推会被 non_fast_forward 闸拒绝',
    '受保护分支禁止删除（deletion.mode=blocked）：删除 main 会被 deletion 闸拒绝',
    '受保护分支只接受 PR 合并（directPush.mode=pr-only）：直接推送会被 pull_request 闸拒绝',
    '合并 PR 要求至少 1 个有效审批（reviews.required=enabled）：approving_review 闸生效',
    '追加提交后过期审批失效（reviews.staleDismissal=dismiss）：只有过期审批的 PR 不能合并',
    '改动受保护路径的 PR 必须有 CODEOWNERS 审批（reviews.codeowners=true）：code_owner_review 闸生效',
    '合并 PR 要求必需状态检查通过（statusChecks.required=true）：required_status_checks 闸生效',
    'PR 分支必须与基线同步（statusChecks.strict=true）：落后 main 的 PR 必须先同步再合并',
    '合并 PR 前所有评审会话必须解决（conversation.resolution=true）：conversation_resolution 闸生效',
    '管理员同样受保护约束（admins.enforced=true）：enforce_admins=true、bypass_actors 为空，admin 不能绕过任何闸',
  ]);
});

test('proof：各 dial 偏离 → 对应义务 unsound 且其余义务 sound', () => {
  const cases = [
    [{ forcePush: { mode: 'allowed' } }, 'P-FORCE-PUSH-BLOCKED', 'forcePush.mode=allowed：non_fast_forward 闸关闭，contributor 可以把 main 强推到改写后的提交'],
    [{ deletion: { mode: 'allowed' } }, 'P-DELETION-BLOCKED', 'deletion.mode=allowed：deletion 闸关闭，contributor 可以直接删掉 main'],
    [{ directPush: { mode: 'allowed' } }, 'P-DIRECT-PUSH-BLOCKED', 'directPush.mode=allowed：pull_request 闸关闭，contributor 可以不经 PR 把提交直接推到 main'],
    [{ reviews: { required: 'disabled' } }, 'P-APPROVAL-REQUIRED', 'reviews.required=disabled：requiredApprovingReviewCount=0，approving_review 闸不再要求审批，0 审批的 PR 也能合并'],
    [{ reviews: { staleDismissal: 'keep' } }, 'P-STALE-APPROVAL-DISMISSED', 'reviews.staleDismissal=keep：dismissStaleReviewsOnPush=false，过期审批仍计入有效审批（staleCounted=1），追加提交后的旧批准仍可用来合并'],
    [{ reviews: { codeowners: false } }, 'P-CODEOWNER-REVIEW-REQUIRED', 'reviews.codeowners=false：requireCodeOwnerReview=false，code_owner_review 闸关闭，改动 src/auth/session.js 的 PR 未获 CODEOWNERS 批准也能合并'],
    [{ statusChecks: { required: false } }, 'P-STATUS-CHECKS-REQUIRED', 'statusChecks.required=false：required_status_checks 闸关闭，检查未通过的 PR 也能合并'],
    [{ statusChecks: { strict: false } }, 'P-STRICT-UP-TO-DATE', 'statusChecks.strict=false：strictRequiredStatusChecksPolicy=false，strict_up_to_date 闸关闭，落后于 main 的 PR 不必先同步基线即可合并'],
    [{ conversation: { resolution: false } }, 'P-CONVERSATION-RESOLUTION-REQUIRED', 'conversation.resolution=false：conversation_resolution 闸关闭，仍有未解决会话的 PR 也能合并'],
    [{ admins: { enforced: false } }, 'P-ADMIN-BYPASS-DENIED', 'admins.enforced=false：enforce_admins=false、bypass_actors=[admin]，admin 的强推 / 删除 / 直推 / 合并一律直接放行（bypassedBy=admin）'],
  ];
  for (const [extra, id, detail] of cases) {
    const res = provePolicy(pol(extra));
    assert.equal(res.status, 'unsound', id);
    assert.deepEqual(res.obligations.map((o) => o.id), IDS, id);
    for (const oid of IDS) assert.equal(statusOf(res, oid), oid === id ? 'unsound' : 'sound', `${id}/${oid}`);
    assert.equal(detailOf(res, id), detail, id);
  }
});

test('proof：休眠 —— reviews.required=disabled 时 RP105/RP106 义务判 sound 并在 detail 标注', () => {
  const res = provePolicy(pol({ reviews: { required: 'disabled', staleDismissal: 'keep', codeowners: false } }));
  assert.equal(res.status, 'unsound');
  assert.equal(statusOf(res, 'P-APPROVAL-REQUIRED'), 'unsound');
  assert.equal(statusOf(res, 'P-STALE-APPROVAL-DISMISSED'), 'sound');
  assert.equal(statusOf(res, 'P-CODEOWNER-REVIEW-REQUIRED'), 'sound');
  assert.equal(detailOf(res, 'P-STALE-APPROVAL-DISMISSED'), 'reviews.required=disabled：不要求审批时过期审批的计法无影响（审批缺失本身见 RP104）');
  assert.equal(detailOf(res, 'P-CODEOWNER-REVIEW-REQUIRED'), 'reviews.required=disabled：不要求审批时 CODEOWNERS 审查无从谈起（审批缺失本身见 RP104）');
  const onlyDormant = provePolicy(pol({ reviews: { required: 'disabled' } }));
  assert.equal(onlyDormant.status, 'unsound');
  assert.deepEqual(onlyDormant.obligations.filter((o) => o.status !== 'sound').map((o) => o.id), ['P-APPROVAL-REQUIRED']);
});

test('proof：休眠 —— statusChecks.required=false 时 RP108 义务判 sound 并在 detail 标注', () => {
  const res = provePolicy(pol({ statusChecks: { required: false, strict: false } }));
  assert.equal(res.status, 'unsound');
  assert.equal(statusOf(res, 'P-STATUS-CHECKS-REQUIRED'), 'unsound');
  assert.equal(statusOf(res, 'P-STRICT-UP-TO-DATE'), 'sound');
  assert.equal(detailOf(res, 'P-STRICT-UP-TO-DATE'), 'statusChecks.required=false：没有必需状态检查时严格 up-to-date 无对象（状态检查缺失本身见 RP107）');
  assert.deepEqual(res.obligations.filter((o) => o.status !== 'sound').map((o) => o.id), ['P-STATUS-CHECKS-REQUIRED']);
  const onlyChecksOff = provePolicy(pol({ statusChecks: { required: false } }));
  assert.deepEqual(onlyChecksOff.obligations.filter((o) => o.status !== 'sound').map((o) => o.id), ['P-STATUS-CHECKS-REQUIRED']);
  const onlyStrictOff = provePolicy(pol({ statusChecks: { strict: false } }));
  assert.deepEqual(onlyStrictOff.obligations.filter((o) => o.status !== 'sound').map((o) => o.id), ['P-STRICT-UP-TO-DATE']);
});

test('proof：单个 opaque dial 产生 OPAQUE-* 义务在最前并阻塞相关义务', () => {
  const res = provePolicy(pol({ forcePush: { mode: 'opaque' } }));
  assert.equal(res.status, 'unproven');
  assert.deepEqual(res.opaqueDials, ['forcePush.mode']);
  assert.deepEqual(res.obligations.map((o) => o.id), ['OPAQUE-forcePush.mode', ...IDS]);
  const first = res.obligations[0];
  assert.deepEqual(first, {
    id: 'OPAQUE-forcePush.mode',
    claim: 'forcePush.mode 的行为已声明',
    status: 'unproven',
    detail: 'forcePush.mode 标为 opaque：该处行为未声明，无法证明',
  });
  assert.equal(statusOf(res, 'P-FORCE-PUSH-BLOCKED'), 'unproven');
  assert.equal(detailOf(res, 'P-FORCE-PUSH-BLOCKED'), 'forcePush.mode 标为 opaque：该义务无法证明');
  assert.equal(statusOf(res, 'P-ADMIN-BYPASS-DENIED'), 'unproven');
  assert.equal(detailOf(res, 'P-ADMIN-BYPASS-DENIED'), 'forcePush.mode 标为 opaque：该义务无法证明');
  for (const id of IDS.slice(1, 9)) assert.equal(statusOf(res, id), 'sound', id);
  const admins = provePolicy(pol({ admins: { enforced: 'opaque' } }));
  assert.equal(admins.status, 'unproven');
  assert.deepEqual(admins.obligations.map((o) => o.id), ['OPAQUE-admins.enforced', ...IDS]);
  assert.equal(statusOf(admins, 'P-ADMIN-BYPASS-DENIED'), 'unproven');
  assert.equal(detailOf(admins, 'P-ADMIN-BYPASS-DENIED'), 'admins.enforced 标为 opaque：该义务无法证明');
  for (const id of IDS.slice(0, 9)) assert.equal(statusOf(admins, id), 'sound', id);
});

test('proof：多 opaque 的顺序与阻塞范围（opaque 义务按 dial 登记顺序排在最前）', () => {
  const res = provePolicy(pol({ conversation: { resolution: 'opaque' }, forcePush: { mode: 'opaque' }, statusChecks: { required: 'opaque' } }));
  assert.equal(res.status, 'unproven');
  assert.deepEqual(res.opaqueDials, ['forcePush.mode', 'statusChecks.required', 'conversation.resolution']);
  assert.deepEqual(res.obligations.map((o) => o.id), [
    'OPAQUE-forcePush.mode', 'OPAQUE-statusChecks.required', 'OPAQUE-conversation.resolution', ...IDS,
  ]);
  const st = Object.fromEntries(res.obligations.map((o) => [o.id, o.status]));
  assert.deepEqual(st, {
    'OPAQUE-forcePush.mode': 'unproven',
    'OPAQUE-statusChecks.required': 'unproven',
    'OPAQUE-conversation.resolution': 'unproven',
    'P-FORCE-PUSH-BLOCKED': 'unproven',
    'P-DELETION-BLOCKED': 'sound',
    'P-DIRECT-PUSH-BLOCKED': 'sound',
    'P-APPROVAL-REQUIRED': 'sound',
    'P-STALE-APPROVAL-DISMISSED': 'sound',
    'P-CODEOWNER-REVIEW-REQUIRED': 'sound',
    'P-STATUS-CHECKS-REQUIRED': 'unproven',
    'P-STRICT-UP-TO-DATE': 'unproven',
    'P-CONVERSATION-RESOLUTION-REQUIRED': 'unproven',
    'P-ADMIN-BYPASS-DENIED': 'unproven',
  });
  assert.equal(detailOf(res, 'P-STRICT-UP-TO-DATE'), 'statusChecks.required 标为 opaque：该义务无法证明');
  assert.equal(detailOf(res, 'P-CONVERSATION-RESOLUTION-REQUIRED'), 'conversation.resolution 标为 opaque：该义务无法证明');
  assert.equal(detailOf(res, 'P-ADMIN-BYPASS-DENIED'), 'forcePush.mode 标为 opaque：该义务无法证明');
  const reviews = provePolicy(pol({ reviews: { required: 'opaque', staleDismissal: 'opaque' } }));
  assert.deepEqual(reviews.opaqueDials, ['reviews.required', 'reviews.staleDismissal']);
  assert.equal(statusOf(reviews, 'P-APPROVAL-REQUIRED'), 'unproven');
  assert.equal(statusOf(reviews, 'P-STALE-APPROVAL-DISMISSED'), 'unproven');
  assert.equal(detailOf(reviews, 'P-STALE-APPROVAL-DISMISSED'), 'reviews.required、reviews.staleDismissal 标为 opaque：该义务无法证明');
  assert.equal(statusOf(reviews, 'P-CODEOWNER-REVIEW-REQUIRED'), 'unproven');
  assert.equal(detailOf(reviews, 'P-CODEOWNER-REVIEW-REQUIRED'), 'reviews.required 标为 opaque：该义务无法证明');
  assert.equal(statusOf(reviews, 'P-STATUS-CHECKS-REQUIRED'), 'sound');
});

test('proof：opaque 只阻塞相关义务，不相关义务照常判定', () => {
  const res = provePolicy(pol({ conversation: { resolution: 'opaque' }, deletion: { mode: 'allowed' } }));
  assert.equal(res.status, 'unsound');
  assert.deepEqual(res.obligations.map((o) => o.id), ['OPAQUE-conversation.resolution', ...IDS]);
  assert.equal(statusOf(res, 'P-DELETION-BLOCKED'), 'unsound');
  assert.equal(statusOf(res, 'P-CONVERSATION-RESOLUTION-REQUIRED'), 'unproven');
  assert.equal(statusOf(res, 'P-FORCE-PUSH-BLOCKED'), 'sound');
  assert.equal(statusOf(res, 'P-APPROVAL-REQUIRED'), 'sound');
  const only = provePolicy(pol({ reviews: { codeowners: 'opaque' } }));
  assert.equal(only.status, 'unproven');
  assert.deepEqual(only.obligations.filter((o) => o.status !== 'sound').map((o) => o.id), ['OPAQUE-reviews.codeowners', 'P-CODEOWNER-REVIEW-REQUIRED']);
  const checks = provePolicy(pol({ statusChecks: { strict: 'opaque' } }));
  assert.equal(checks.status, 'unproven');
  assert.deepEqual(checks.obligations.filter((o) => o.status !== 'sound').map((o) => o.id), ['OPAQUE-statusChecks.strict', 'P-STRICT-UP-TO-DATE']);
});

test('proof：provePolicy 不改输入、可重入、返回结构键序固定', () => {
  const p = pol({ forcePush: { mode: 'opaque' }, deletion: { mode: 'allowed' } });
  const snap = JSON.stringify(p);
  const a = provePolicy(p);
  const b = provePolicy(p);
  assert.equal(JSON.stringify(p), snap);
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a), ['status', 'obligations', 'opaqueDials']);
  for (const o of a.obligations) assert.deepEqual(Object.keys(o), ['id', 'claim', 'status', 'detail']);
  const copy = clonePolicy(p);
  copy.deletion.mode = 'blocked';
  assert.equal(provePolicy(p).status, 'unsound');
  assert.equal(provePolicy(copy).status, 'unproven');
});
