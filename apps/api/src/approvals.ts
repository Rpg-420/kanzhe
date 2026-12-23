import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { requirePermission, type AdminModule } from './acl';
import { auditFromReq } from './audit';

/**
 * Two-person approval workflow (docs/ADMIN.md — destructive admin operations).
 *
 * A write proposes a decision; a *different* admin with the same permission
 * approves or rejects it. The rule lives in the pure `decideApproval` function
 * below so it can be tested without a database, and the HTTP layer only
 * persists what that function already cleared.
 */

/** The permission module that gates the whole approval surface. */
export const APPROVAL_MODULE: AdminModule = 'config';

export type ApprovalDecision = 'APPROVE' | 'REJECT';
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CONSUMED';

// CONSUMED is historical: an approval that was already used to execute a plan.
export const APPROVAL_STATUSES: readonly ApprovalStatus[] = ['PENDING', 'APPROVED', 'REJECTED', 'CONSUMED'];

/** The slice of an Approval the decision rule actually reads. */
export interface ApprovalForDecision {
  status: string;
  requestedBy: string;
}

export type DecisionResult =
  | { ok: true; status: ApprovalStatus; approvedBy: string; decidedAt: Date }
  | { ok: false; error: string };

/**
 * Pure state transition for an approval.
 *
 * - Only a PENDING request can be decided; a decision is final.
 * - The decider must be a real, different person from the requester (this is
 *   the whole point of the two-person rule, so it is checked here, not only in
 *   the UI).
 * - `approvedBy` records the *deciding* admin for both approve and reject: the
 *   model has no separate `rejectedBy`, and the audit trail needs to answer
 *   "who closed this request" either way.
 *
 * `now` is injectable so the resulting `decidedAt` is deterministic in tests.
 */
export function decideApproval(
  approval: ApprovalForDecision,
  actorId: string,
  decision: ApprovalDecision,
  now: Date = new Date(),
): DecisionResult {
  if (approval.status !== 'PENDING') {
    return { ok: false, error: 'این درخواست قبلاً بررسی شده است.' };
  }
  if (typeof actorId !== 'string' || actorId.trim() === '' || actorId === approval.requestedBy) {
    return { ok: false, error: 'نمی‌توانید درخواست خودتان را تأیید یا رد کنید.' };
  }
  return {
    ok: true,
    status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
    approvedBy: actorId,
    decidedAt: now,
  };
}

/** Validate the shape of a new approval proposal (pure, no I/O). */
export function validateApprovalInput(body: unknown): { ok: true; value: { kind: string; resourceId: string; payload: string } } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const { kind, resourceId, payload } = b;
  if (typeof kind !== 'string' || kind.trim() === '') return { ok: false, error: 'kind الزامی است.' };
  if (typeof resourceId !== 'string' || resourceId.trim() === '') return { ok: false, error: 'resourceId الزامی است.' };
  if (typeof payload !== 'string' || payload.trim() === '') return { ok: false, error: 'payload الزامی است.' };
  return { ok: true, value: { kind: kind.trim(), resourceId: resourceId.trim(), payload } };
}

/** Normalise the optional `?status=` filter; unknown values fall back to PENDING. */
export function parseApprovalStatus(raw: unknown): ApprovalStatus {
  return APPROVAL_STATUSES.find((s) => s === raw) ?? 'PENDING';
}

/** Integer pagination shared by the approval queue and its route tests. */
export function approvalPage(query: { limit?: unknown; offset?: unknown }): { take: number; skip: number } {
  const limit = Number(query.limit);
  const offset = Number(query.offset);
  const take = Number.isFinite(limit) && limit > 0 ? Math.min(Math.max(Math.floor(limit), 1), 200) : 25;
  const skip = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  return { take, skip };
}

export async function registerApprovalRoutes(app: FastifyInstance) {
  /** Propose a decision. The requester is always the authenticated caller. */
  app.post('/api/v1/admin/approvals', async (req, reply) => {
    const user = await requirePermission(req, APPROVAL_MODULE, 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const parsed = validateApprovalInput(req.body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    const row = await prisma.approval.create({
      data: { ...parsed.value, requestedBy: user.id, status: 'PENDING' },
    });
    await auditFromReq(req, 'approval.request', { type: 'approval', id: row.id }, undefined, {
      kind: row.kind,
      resourceId: row.resourceId,
      requestedBy: row.requestedBy,
    });
    return reply.code(201).send({ approval: row });
  });

  /** List decisions, newest first. Defaults to the pending queue (the action list). */
  app.get('/api/v1/admin/approvals', async (req, reply) => {
    // Reading the queue is a read; only deciding needs `write`. Requiring write
    // here locked every non-superadmin (an editor holds `config:read`) out of the
    // action list while `write` still implies `read` for the deciders.
    if (!(await requirePermission(req, APPROVAL_MODULE, 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as { status?: unknown; limit?: unknown; offset?: unknown; id?: unknown };
    if (typeof query.id === 'string' && query.id.trim()) {
      const row = await prisma.approval.findUnique({ where: { id: query.id.trim() } });
      return {
        approvals: row ? [row] : [],
        status: row?.status ?? parseApprovalStatus(query.status),
        total: row ? 1 : 0,
        limit: 1,
        offset: 0,
        selectedId: query.id.trim(),
      };
    }
    const status = parseApprovalStatus(query.status);
    const { take, skip } = approvalPage(query);
    const [approvals, total] = await Promise.all([
      prisma.approval.findMany({
        where: { status },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
        skip,
      }),
      prisma.approval.count({ where: { status } }),
    ]);
    return { approvals, status, total, limit: take, offset: skip };
  });

  /** Shared handler for approve/reject so the transition rule cannot drift. */
  async function decide(req: FastifyRequest, reply: FastifyReply, decision: ApprovalDecision) {
    const user = await requirePermission(req, APPROVAL_MODULE, 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const current = await prisma.approval.findUnique({ where: { id } });
    if (!current) return reply.code(404).send({ error: 'not found' });

    const result = decideApproval(current, user.id, decision);
    if (!result.ok) return reply.code(400).send({ error: result.error });

    // The status guard makes the decision atomic: a concurrent second approver
    // sees count 0 instead of overwriting the first decision.
    const updated = await prisma.approval.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: result.status, approvedBy: result.approvedBy, decidedAt: result.decidedAt },
    });
    if (updated.count === 0) return reply.code(409).send({ error: 'این درخواست قبلاً بررسی شده است.' });

    await auditFromReq(
      req,
      decision === 'APPROVE' ? 'approval.approve' : 'approval.reject',
      { type: 'approval', id },
      { status: current.status, approvedBy: current.approvedBy },
      { status: result.status, approvedBy: result.approvedBy },
    );
    const approval = await prisma.approval.findUnique({ where: { id } });
    return { approval };
  }

  app.post('/api/v1/admin/approvals/:id/approve', async (req, reply) => {
    if (!(await requirePermission(req, APPROVAL_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    return decide(req, reply, 'APPROVE');
  });
  app.post('/api/v1/admin/approvals/:id/reject', async (req, reply) => {
    if (!(await requirePermission(req, APPROVAL_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    return decide(req, reply, 'REJECT');
  });
}
