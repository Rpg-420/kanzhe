/**
 * Shared two-person approval gate for destructive admin routes.
 *
 * The approval API itself (POST /admin/approvals + approve/reject) has no
 * caller: nothing stops a destructive route from running. This module is the
 * missing caller. It is deliberately split into pure helpers (eligibility,
 * payload hash, deterministic request id and the execution decision check)
 * and a thin DB layer, so the security rules are unit-testable without a
 * database and cannot drift between the bulk-delete and duplicate-merge
 * routes.
 *
 * The gate is opt-in: it only engages when the `requireApprovalForDestructive`
 * Config row is exactly "true". Unset/false keeps the legacy behaviour, so
 * existing callers are unaffected until an operator turns the flag on.
 */
import crypto from 'node:crypto';
import { prisma } from './db';

/**
 * Config key for the gate. Read as a raw Config row on purpose — importing
 * config.ts here would pull in its route layer and form an import cycle
 * (`acl.ts` ↔ `config.ts`). Unknown/unset values mean the gate is off.
 */
export const APPROVAL_REQUIRED_KEY = 'requireApprovalForDestructive';

// ── pure helpers (no DB, no request) ──────────────────────────────────────

/** Eligibility: only the literal string "true" turns the gate on. Pure. */
export function isApprovalRequired(value: unknown): boolean {
  return value === 'true';
}

/** Deterministic SHA-256 of a canonical string. Pure. */
export function payloadHash(payload: string): string {
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export interface ApprovalRequest {
  kind: string;
  resourceId: string;
  payload: string;
  hash: string;
}

/**
 * Describe a destructive plan deterministically. `payload` is the exact JSON
 * plan stored on the Approval, `resourceId` is a stable hash of kind+payload so
 * re-proposing the identical plan finds the same row instead of piling up
 * duplicates, and `hash` binds a later execution to that exact plan. Pure.
 */
export function buildApprovalRequest(kind: string, plan: unknown): ApprovalRequest {
  const payload = JSON.stringify(plan);
  return {
    kind,
    resourceId: payloadHash(`${kind}\n${payload}`),
    payload,
    hash: payloadHash(payload),
  };
}

/** The slice of an Approval the execution check reads. */
export interface ApprovalForExecution {
  status: string;
  kind: string;
  payload: string;
  requestedBy: string;
  approvedBy: string | null;
}

export type DecisionCheck = { ok: true } | { ok: false; error: string };

/**
 * Pure execution check. A stored approval unlocks a mutation only when it is
 * APPROVED, was decided by a real person other than the caller (two-person
 * rule), is for this operation kind, and still describes the exact plan about
 * to run. `requesterId` is the authenticated caller echoing the approvalId —
 * the approver may not also be the one who executes.
 */
export function checkApprovalForExecution(
  approval: ApprovalForExecution | null,
  requesterId: string,
  expected: { kind: string; hash: string },
): DecisionCheck {
  if (!approval) return { ok: false, error: 'تأییدیه پیدا نشد.' };
  if (approval.kind !== expected.kind) return { ok: false, error: 'تأییدیه مربوط به این عملیات نیست.' };
  if (approval.status !== 'APPROVED') return { ok: false, error: 'تأییدیه هنوز تأیید نشده است.' };
  const approver = approval.approvedBy;
  if (typeof approver !== 'string' || approver.trim() === '') {
    return { ok: false, error: 'تأییدیه فاقد تأییدکننده است.' };
  }
  if (approver === requesterId) {
    return { ok: false, error: 'نمی‌توانید عملیاتی را که خودتان تأیید کرده اید اجرا کنید.' };
  }
  if (approval.requestedBy === approver) {
    return { ok: false, error: 'نمی‌توانید درخواست خودتان را تأیید کنید.' };
  }
  // The proposer is the one who runs it: otherwise any admin holding a valid
  // approvalId could execute a plan someone else described and be the actor in
  // the audit trail while the requester never acted.
  if (approval.requestedBy !== requesterId) {
    return { ok: false, error: 'فقط درخواست‌دهنده می‌تواند تأییدیه را اجرا کند.' };
  }
  if (payloadHash(approval.payload) !== expected.hash) {
    return { ok: false, error: 'طرح عملیات تغییر کرده است؛ تأییدیه تازه لازم است.' };
  }
  return { ok: true };
}

// ── DB-backed helpers ─────────────────────────────────────────────────────

/** Read the flag straight from Config (no config.ts import → no cycle). */
export async function approvalRequiredNow(): Promise<boolean> {
  const row = await prisma.config.findUnique({
    where: { key: APPROVAL_REQUIRED_KEY },
    select: { value: true },
  });
  return isApprovalRequired(row?.value);
}

/** Create (or idempotently reuse) the approval for a destructive plan. */
export async function proposeDestructiveApproval(kind: string, plan: unknown, requesterId: string) {
  const req = buildApprovalRequest(kind, plan);
  const existing = await prisma.approval.findFirst({
    where: { kind, resourceId: req.resourceId },
    orderBy: { createdAt: 'desc' },
  });
  // Rejected AND consumed approvals are closed; a re-submission must start a
  // fresh one (otherwise a consumed id would be reused forever).
  if (existing && existing.status !== 'REJECTED' && existing.status !== 'CONSUMED') return existing;
  return prisma.approval.create({
    data: {
      kind,
      resourceId: req.resourceId,
      payload: req.payload,
      requestedBy: requesterId,
      status: 'PENDING',
    },
  });
}

export type ExecutionGate =
  | { ok: true; approvalId: string }
  | { ok: false; status: number; error: string };

/** Load an approvalId and run the pure decision check with the right HTTP status. */
export async function checkExecutionApproval(
  approvalId: unknown,
  requesterId: string,
  expected: { kind: string; hash: string },
): Promise<ExecutionGate> {
  if (typeof approvalId !== 'string' || approvalId.trim() === '') {
    return { ok: false, status: 400, error: 'approvalId لازم است.' };
  }
  const approval = await prisma.approval.findUnique({ where: { id: approvalId } });
  if (!approval) return { ok: false, status: 404, error: 'تأییدیه پیدا نشد.' };
  const decision = checkApprovalForExecution(approval, requesterId, expected);
  if (!decision.ok) return { ok: false, status: 400, error: decision.error };
  return { ok: true, approvalId: approval.id };
}

/**
 * Atomically consume an approval before executing the plan it describes. The
 * conditional update is the guard: two concurrent executions with the same id
 * cannot both win, and a replay after the operation has run is refused because
 * the row is no longer APPROVED. `status` is a plain string in the schema, so no
 * enum migration is needed; the admin list still shows the historical row.
 */
export async function consumeExecutionApproval(approvalId: string): Promise<boolean> {
  const result = await prisma.approval.updateMany({
    where: { id: approvalId, status: 'APPROVED' },
    data: { status: 'CONSUMED' },
  });
  return result.count === 1;
}
