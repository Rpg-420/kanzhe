/**
 * Step-up verification for irreversible personal actions.
 *
 * A 30-day session (or a stolen one) must not be enough to disable 2FA or erase
 * an account: those routes ask for either the account password or a current
 * 6-digit TOTP code. Bot keys are deliberately exempt — they authenticate with
 * their own scoped grant (`personal:write`) and have no password to type.
 *
 * The pure core (`stepUpValid`) is separated from the DB read so it can be
 * unit-tested without a database, matching the pattern used elsewhere in this
 * codebase.
 */
import { prisma } from './db';
import { verifyPassword } from './auth';
import { matchTotpStep } from './totp';
import { openSecretSafe } from './lib/secrets';

export interface StepUpRecord {
  passwordHash: string;
  totpSecret: string | null;
  totpEnabled: boolean;
  totpLastStep?: number | null;
}

export interface StepUpBody {
  /** Current account password. */
  password?: unknown;
  /** Current 6-digit TOTP code (accepted only when 2FA is enabled). */
  code?: unknown;
}

/**
 * Verify a step-up attempt against a user record. Returns the matched result
 * (including a freshly matched TOTP step, when one was used) for a missing
 * record, a wrong password and a wrong/expired code — never throws on bad input.
 */
export async function stepUpResult(
  input: unknown,
  record: StepUpRecord | null,
): Promise<{ ok: boolean; totpStep: number | null }> {
  if (!record) return { ok: false, totpStep: null };
  const body = (input ?? {}) as StepUpBody;
  const password = typeof body.password === 'string' ? body.password : '';
  if (password && await verifyPassword(password, record.passwordHash)) return { ok: true, totpStep: null };
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (record.totpEnabled && record.totpSecret && /^\d{6}$/.test(code)) {
    // The column may hold a sealed secret; a value that will not open fails the
    // step-up (fail closed) instead of ever matching a code by accident.
    const step = matchTotpStep(code, openSecretSafe(record.totpSecret) ?? '', {
      lastStep: record.totpLastStep ?? null,
    });
    if (step !== null) return { ok: true, totpStep: step };
  }
  return { ok: false, totpStep: null };
}

/** Boolean form for pure callers/tests. */
export async function stepUpValid(input: unknown, record: StepUpRecord | null): Promise<boolean> {
  return (await stepUpResult(input, record)).ok;
}

/**
 * Fetch the caller's secrets and verify the step-up attempt. A code that
 * succeeds burns its time step so the same 6 digits cannot be replayed.
 */
export async function requireStepUp(userId: string, body: unknown): Promise<boolean> {
  const record = await prisma.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true, totpSecret: true, totpEnabled: true, totpLastStep: true },
  });
  const result = await stepUpResult(body, record);
  if (result.ok && result.totpStep !== null) {
    await prisma.user
      .update({ where: { id: userId }, data: { totpLastStep: result.totpStep } })
      .catch(() => undefined);
  }
  return result.ok;
}
