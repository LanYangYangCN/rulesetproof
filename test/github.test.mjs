import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTORS, ACTOR_REFS, ACTIONS, ACTION_LABELS, GATE_IDS, GATE_LABELS, PR_FIELDS, PR_REQUIRED_APPROVALS,
  isPlainObject, actorByRef, isAdmin, validApprovalCount, staleCountOf,
} from '../src/index.mjs';

test('github：常量 ACTORS / ACTOR_REFS / ACTIONS / ACTION_LABELS 固定', () => {
  assert.deepEqual(ACTORS, [
    { ref: 'contributor', kind: 'user', role: 'write', admin: false },
    { ref: 'admin', kind: 'user', role: 'admin', admin: true },
  ]);
  assert.deepEqual(ACTOR_REFS, ['contributor', 'admin']);
  assert.deepEqual(ACTIONS, ['push', 'force-push', 'delete', 'merge']);
  assert.deepEqual(ACTION_LABELS, { push: '直接推送', 'force-push': '强推', delete: '删除分支', merge: '合并 PR' });
  assert.deepEqual(Object.keys(ACTION_LABELS), ACTIONS);
});

test('github：GATE_IDS 8 道闸与 GATE_LABELS 一一对应', () => {
  assert.deepEqual(GATE_IDS, [
    'pull_request', 'non_fast_forward', 'deletion', 'approving_review', 'code_owner_review',
    'required_status_checks', 'strict_up_to_date', 'conversation_resolution',
  ]);
  assert.deepEqual(Object.keys(GATE_LABELS), GATE_IDS);
  assert.deepEqual(GATE_LABELS, {
    pull_request: '必须走 PR',
    non_fast_forward: '禁止强推',
    deletion: '禁止删除分支',
    approving_review: '必需审批',
    code_owner_review: 'CODEOWNERS 审批',
    required_status_checks: '必需状态检查',
    strict_up_to_date: '分支必须最新',
    conversation_resolution: '会话必须解决',
  });
  assert.equal(new Set(GATE_IDS).size, 8);
});

test('github：PR_FIELDS 6 个字段与 PR_REQUIRED_APPROVALS=1', () => {
  assert.deepEqual(PR_FIELDS, ['approvals', 'staleApprovals', 'codeownerApproved', 'checksPassing', 'upToDate', 'unresolvedConversations']);
  assert.equal(PR_REQUIRED_APPROVALS, 1);
});

test('github：isPlainObject 只认普通对象', () => {
  assert.equal(isPlainObject({}), true);
  assert.equal(isPlainObject({ a: 1 }), true);
  assert.equal(isPlainObject(null), false);
  assert.equal(isPlainObject([]), false);
  assert.equal(isPlainObject([1]), false);
  assert.equal(isPlainObject('x'), false);
  assert.equal(isPlainObject(1), false);
  assert.equal(isPlainObject(true), false);
  assert.equal(isPlainObject(undefined), false);
});

test('github：actorByRef / isAdmin 语义', () => {
  assert.deepEqual(actorByRef('contributor'), { ref: 'contributor', kind: 'user', role: 'write', admin: false });
  assert.deepEqual(actorByRef('admin'), { ref: 'admin', kind: 'user', role: 'admin', admin: true });
  assert.equal(actorByRef('owner'), null);
  assert.equal(actorByRef(undefined), null);
  assert.equal(isAdmin('admin'), true);
  assert.equal(isAdmin('contributor'), false);
  assert.equal(isAdmin('nobody'), false);
  assert.equal(isAdmin(undefined), false);
});

test('github：validApprovalCount 与 staleCountOf（dismiss 剔除过期，keep 计入）', () => {
  assert.equal(validApprovalCount(1, 0, 'dismiss'), 1);
  assert.equal(validApprovalCount(1, 1, 'dismiss'), 0);
  assert.equal(validApprovalCount(2, 1, 'dismiss'), 1);
  assert.equal(validApprovalCount(1, 1, 'keep'), 1);
  assert.equal(validApprovalCount(0, 0, 'keep'), 0);
  assert.equal(validApprovalCount(3, 2, 'other'), 3);
  assert.equal(staleCountOf(0, 'dismiss'), 0);
  assert.equal(staleCountOf(1, 'dismiss'), 0);
  assert.equal(staleCountOf(0, 'keep'), 0);
  assert.equal(staleCountOf(1, 'keep'), 1);
  assert.equal(staleCountOf(2, 'keep'), 2);
  assert.equal(staleCountOf(2, 'other'), 0);
});
