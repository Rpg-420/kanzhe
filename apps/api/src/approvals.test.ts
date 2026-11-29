import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideApproval,
  validateApprovalInput,
  parseApprovalStatus,
  approvalPage,
  type ApprovalForDecision,
} from './approvals';

const pending: ApprovalForDecision = { status: 'PENDING', requestedBy: 'requester-1' };
const now = new Date('2026-01-02T03:04:05.000Z');

test('a different admin approves a pending request', () => {
  const out = decideApproval(pending, 'approver-2', 'APPROVE', now);
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.equal(out.status, 'APPROVED');
  assert.equal(out.approvedBy, 'approver-2');
  assert.equal(out.decidedAt.toISOString(), now.toISOString());
});

test('a different admin rejects a pending request', () => {
  const out = decideApproval(pending, 'approver-2', 'REJECT', now);
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.equal(out.status, 'REJECTED');
  assert.equal(out.approvedBy, 'approver-2');
});

test('two-person rule: the requester cannot decide their own request', () => {
  const out = decideApproval(pending, 'requester-1', 'APPROVE', now);
  assert.equal(out.ok, false);
  assert.equal(out.ok === false && out.error.includes('خودتان'), true);
});

test('two-person rule: a blank or missing actor id is refused', () => {
  for (const id of ['', '   ']) {
    const out = decideApproval(pending, id, 'APPROVE', now);
    assert.equal(out.ok, false, `blank actor ${JSON.stringify(id)}`);
  }
});

test('a decision is final: already-decided requests cannot be re-decided', () => {
  for (const status of ['APPROVED', 'REJECTED']) {
    const out = decideApproval({ status, requestedBy: 'requester-1' }, 'approver-2', 'APPROVE', now);
    assert.equal(out.ok, false, `status ${status}`);
    assert.equal(out.ok === false && out.error.includes('قبلاً'), true);
  }
});

test('validateApprovalInput requires three non-empty strings', () => {
  assert.equal(validateApprovalInput(null).ok, false);
  assert.equal(validateApprovalInput({ kind: '', resourceId: 'r', payload: '{}' }).ok, false);
  assert.equal(validateApprovalInput({ kind: 'k', resourceId: '', payload: '{}' }).ok, false);
  assert.equal(validateApprovalInput({ kind: 'k', resourceId: 'r', payload: '' }).ok, false);
  assert.equal(validateApprovalInput({ kind: 'k', resourceId: 'r', payload: 5 }).ok, false);
  const good = validateApprovalInput({ kind: '  k  ', resourceId: '  r  ', payload: '{"a":1}' });
  assert.equal(good.ok, true);
  assert.deepEqual(good.ok ? good.value : null, { kind: 'k', resourceId: 'r', payload: '{"a":1}' });
});

test('parseApprovalStatus defaults unknown filters to PENDING', () => {
  assert.equal(parseApprovalStatus(undefined), 'PENDING');
  assert.equal(parseApprovalStatus('BOGUS'), 'PENDING');
  assert.equal(parseApprovalStatus('PENDING'), 'PENDING');
  assert.equal(parseApprovalStatus('APPROVED'), 'APPROVED');
  assert.equal(parseApprovalStatus('REJECTED'), 'REJECTED');
  assert.equal(parseApprovalStatus('CONSUMED'), 'CONSUMED');
});

test('approvalPage clamps fractional sizes and offsets to bounded integers', () => {
  assert.deepEqual(approvalPage({}), { take: 25, skip: 0 });
  assert.deepEqual(approvalPage({ limit: '25.9', offset: '50.9' }), { take: 25, skip: 50 });
  assert.deepEqual(approvalPage({ limit: '999', offset: '-2' }), { take: 200, skip: 0 });
  assert.deepEqual(approvalPage({ limit: 'junk', offset: 'junk' }), { take: 25, skip: 0 });
});
