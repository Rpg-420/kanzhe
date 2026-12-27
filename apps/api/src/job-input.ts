/**
 * Pure validation for scheduled-job create/update bodies.
 *
 * Kept out of the route file so the rules are testable without a database or
 * Fastify. The route in jobs.ts calls these and turns `status` into the HTTP
 * code; the messages are the same Persian strings the API returned inline.
 */
export type JobInputResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 403; error: string };

export interface JobCreateInput {
  name: string;
  type: string;
  payload?: Record<string, unknown>;
  intervalMinutes: number;
  enabled: boolean;
}

export interface JobUpdateInput {
  name?: string;
  /** `null` clears the payload; `undefined` leaves it untouched. */
  payload?: Record<string, unknown> | null;
  intervalMinutes?: number;
  enabled?: boolean;
}

export const MIN_JOB_INTERVAL = 5;
export const MAX_JOB_INTERVAL = 60 * 24 * 30;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validate and normalise a job payload against its type. */
export function normalizeJobPayload(
  type: string,
  raw: unknown,
): { ok: true; payload?: Record<string, unknown> } | { ok: false; error: string } {
  if (raw !== undefined && !isPlainObject(raw)) {
    return { ok: false, error: 'payload باید یک شیء باشد' };
  }
  const obj = (raw ?? {}) as Record<string, unknown>;
  if (type === 'source.run') {
    // A source.run without a key used to be accepted and then failed on every tick.
    if (typeof obj.key !== 'string' || !obj.key.trim()) {
      return { ok: false, error: 'برای اجرای منبع، کلید منبع (payload.key) لازم است' };
    }
    const out: Record<string, unknown> = { ...obj, key: obj.key.trim().slice(0, 80) };
    if (obj.limit !== undefined) {
      const limit = Number(obj.limit);
      if (!Number.isFinite(limit) || limit < 1) {
        return { ok: false, error: 'payload.limit باید عدد مثبت باشد' };
      }
      out.limit = Math.min(100, Math.trunc(limit));
    }
    return { ok: true, payload: out };
  }
  return { ok: true, payload: Object.keys(obj).length > 0 ? { ...obj } : undefined };
}

function normalizeInterval(raw: unknown, fallback: number): { ok: true; minutes: number } | { ok: false; error: string } {
  if (raw !== undefined && (raw === null || !Number.isInteger(Number(raw)))) {
    return { ok: false, error: 'intervalMinutes باید عدد صحیح باشد' };
  }
  const minutes = Math.max(MIN_JOB_INTERVAL, Math.min(Number(raw) || fallback, MAX_JOB_INTERVAL));
  return { ok: true, minutes };
}

export function normalizeJobCreate(
  body: Record<string, unknown>,
  opts: { types: readonly string[]; role: string },
): JobInputResult<JobCreateInput> {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return { ok: false, status: 400, error: 'name لازم است' };
  const type = typeof body.type === 'string' ? body.type : '';
  if (!type || !opts.types.includes(type)) {
    return { ok: false, status: 400, error: `type باید یکی از ${opts.types.join(', ')} باشد` };
  }
  if (type === 'backup' && opts.role !== 'superadmin') {
    return { ok: false, status: 403, error: 'نقش backup را فقط سوپرادمین می‌سازد' };
  }
  const payload = normalizeJobPayload(type, body.payload);
  if (!payload.ok) return { ok: false, status: 400, error: payload.error };
  const interval = normalizeInterval(body.intervalMinutes, 360);
  if (!interval.ok) return { ok: false, status: 400, error: interval.error };
  const enabled = body.enabled === undefined ? true : body.enabled;
  if (typeof enabled !== 'boolean') return { ok: false, status: 400, error: 'enabled باید boolean باشد' };
  return {
    ok: true,
    value: { name, type, payload: payload.payload, intervalMinutes: interval.minutes, enabled },
  };
}

/**
 * Update takes only the editable fields. `type` is immutable because the
 * payload shape and the superadmin-only backup rule are tied to it.
 */
export function normalizeJobUpdate(
  body: Record<string, unknown>,
  opts: { role: string; existing: { type: string } },
): JobInputResult<JobUpdateInput> {
  const type = opts.existing.type;
  if (body.type !== undefined && body.type !== type) {
    return { ok: false, status: 400, error: 'نوع جاب قابل تغییر نیست؛ برای نوع دیگر جاب تازه بسازید.' };
  }
  if (type === 'backup' && opts.role !== 'superadmin') {
    return { ok: false, status: 403, error: 'ویرایش جاب backup فقط برای سوپرادمین است' };
  }
  const out: JobUpdateInput = {};
  let changed = false;
  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return { ok: false, status: 400, error: 'نام جاب نمی‌تواند خالی باشد' };
    out.name = name;
    changed = true;
  }
  if (body.payload !== undefined) {
    const payload = normalizeJobPayload(type, body.payload);
    if (!payload.ok) return { ok: false, status: 400, error: payload.error };
    out.payload = payload.payload ?? null;
    changed = true;
  }
  if (body.intervalMinutes !== undefined) {
    const interval = normalizeInterval(body.intervalMinutes, 360);
    if (!interval.ok) return { ok: false, status: 400, error: interval.error };
    out.intervalMinutes = interval.minutes;
    changed = true;
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return { ok: false, status: 400, error: 'enabled باید boolean باشد' };
    out.enabled = body.enabled;
    changed = true;
  }
  if (!changed) return { ok: false, status: 400, error: 'هیچ تغییری ارسال نشد' };
  return { ok: true, value: out };
}
