/**
 * Pure-unit tests for the approval gate — deliberately DB-free. Importing the
 * module loads the Prisma client but never opens a connection; none of these
 * tests touch a route or the database.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isApprovalRequired,
  payloadHash,
  buildApprovalRequest,
  checkApprovalForExecution,
  type ApprovalForExecution,
} from './approval-gate';

// ── eligibility ───────────────────────────────────────────────────────────

test('isApprovalRequired only accepts the literal string "true"', () => {
  assert.equal(isApprovalRequired('true'), true);
  for (const value of [undefined, null, 'false', 'TRUE', '1', true, 1, '', ' true']) {
    assert.equal(isApprovalRequired(value), false, String(value));
  }
});

// ── payload hash ──────────────────────────────────────────────────────────

test('payloadHash is deterministic, content-addressed and hex', () => {
  assert.equal(payloadHash('{"a":1}'), payloadHash('{"a":1}'));
  assert.notEqual(payloadHash('{"a":1}'), payloadHash('{"a":2}'));
  assert.match(payloadHash('x'), /^[a-f0-9]{64}$/);
});

// ── deterministic request ─────────────────────────────────────────────────

test('buildApprovalRequest is deterministic for the same kind and plan', () => {
  const first = buildApprovalRequest('tracks.bulk-delete', { ids: ['b', 'a'] });
  const second = buildApprovalRequest('tracks.bulk-delete', { ids: ['b', 'a'] });
  assert.deepEqual(first, second);
  assert.equal(first.kind, 'tracks.bulk-delete');
  assert.equal(first.payload, '{"ids":["b","a"]}');
  assert.equal(first.hash, payloadHash(first.payload));
  assert.equal(first.resourceId, payloadHash(`${first.kind}\n${first.payload}`));
});

test('buildApprovalRequest separates different plans and different kinds', () => {
  const a = buildApprovalRequest('tracks.bulk-delete', { ids: ['a'] });
  const b = buildApprovalRequest('tracks.bulk-delete', { ids: ['b'] });
  const c = buildApprovalRequest('duplicates.merge', { ids: ['a'] });
  assert.notEqual(a.resourceId, b.resourceId);
  assert.notEqual(a.resourceId, c.resourceId);
  assert.notEqual(a.hash, b.hash);
});

// ── decision check ────────────────────────────────────────────────────────

const approved: ApprovalForExecution = {
  status: 'APPROVED',
  kind: 'tracks.bulk-delete',
  payload: '{"ids":["a"]}',
  requestedBy: 'requester',
  approvedBy: 'approver',
};
const expected = { kind: 'tracks.bulk-delete', hash: payloadHash('{"ids":["a"]}') };

test('an APPROVED approval decided by someone else passes', () => {
  assert.deepEqual(checkApprovalForExecution(approved, 'requester', expected), { ok: true });
});

test('only the requester may execute the approved plan', () => {
  // Any admin with the approvalId used to be able to run it and appear as the
  // actor while the requester never acted.
  const out = checkApprovalForExecution(approved, 'third-admin', expected);
  assert.equal(out.ok, false);
});

test('execution is refused when the caller is the approver', () => {
  const out = checkApprovalForExecution(approved, 'approver', expected);
  assert.equal(out.ok, false);
  assert.equal(out.ok === false && out.error.includes('خودتان'), true);
});

test('execution is refused for a missing or non-APPROVED approval', () => {
  assert.equal(checkApprovalForExecution(null, 'requester', expected).ok, false);
  for (const status of ['PENDING', 'REJECTED']) {
    assert.equal(checkApprovalForExecution({ ...approved, status }, 'requester', expected).ok, false, status);
  }
});

test('execution is refused without a real approver or with self-approval', () => {
  assert.equal(checkApprovalForExecution({ ...approved, approvedBy: null }, 'requester', expected).ok, false);
  assert.equal(checkApprovalForExecution({ ...approved, approvedBy: '  ' }, 'requester', expected).ok, false);
  assert.equal(checkApprovalForExecution({ ...approved, requestedBy: 'approver' }, 'requester', expected).ok, false);
});

test('execution is refused for a different kind or a changed plan', () => {
  assert.equal(checkApprovalForExecution(approved, 'requester', { ...expected, kind: 'duplicates.merge' }).ok, false);
  assert.equal(checkApprovalForExecution(approved, 'requester', { ...expected, hash: payloadHash('{"ids":["b"]}') }).ok, false);
  assert.equal(checkApprovalForExecution({ ...approved, kind: 'duplicates.merge' }, 'requester', expected).ok, false);
  assert.equal(checkApprovalForExecution({ ...approved, payload: '{"ids":["b"]}' }, 'requester', expected).ok, false);
});
