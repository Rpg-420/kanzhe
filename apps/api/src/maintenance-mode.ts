/**
 * Scheduled read-only maintenance mode.
 *
 * Configuration (all optional):
 *   MAINTENANCE_FROM     ISO timestamp when the window opens (default: now if UNTIL set)
 *   MAINTENANCE_UNTIL    ISO timestamp when the window closes (required to open)
 *   MAINTENANCE_MESSAGE  operator message shown to clients
 *   MAINTENANCE_MODE     `readonly` (default) allows safe reads; `full` blocks all
 *                        non-exempt traffic
 *
 * The check is pure and stateless: an in-flight request is rejected at the
 * boundary (no partial mutation) and automatically accepted once the window
 * closes, so retrying after Retry-After resumes normally.
 */

export type MaintenanceMode = 'readonly' | 'full';

export interface MaintenanceState {
  active: boolean;
  mode: MaintenanceMode;
  from: string | null;
  until: string | null;
  retryAfterSeconds: number;
  message: string;
  reason: string;
}

const DEFAULT_MESSAGE = 'سرویس در حال به‌روزرسانی است؛ لطفاً کمی بعد دوباره تلاش کنید.';

function parseTime(raw: string | undefined): number | null {
  if (!raw || !raw.trim()) return null;
  const n = Date.parse(raw.trim());
  return Number.isFinite(n) ? n : null;
}

export function maintenanceState(
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): MaintenanceState {
  const untilMs = parseTime(env.MAINTENANCE_UNTIL);
  const fromMs = parseTime(env.MAINTENANCE_FROM);
  const mode: MaintenanceMode = String(env.MAINTENANCE_MODE ?? 'readonly').toLowerCase() === 'full' ? 'full' : 'readonly';
  const message = (env.MAINTENANCE_MESSAGE ?? '').trim() || DEFAULT_MESSAGE;
  if (untilMs === null) {
    return {
      active: false, mode, from: fromMs === null ? null : new Date(fromMs).toISOString(), until: null,
      retryAfterSeconds: 0, message, reason: 'no maintenance window configured',
    };
  }
  const start = fromMs ?? 0;
  if (now < start) {
    return {
      active: false, mode, from: new Date(start).toISOString(), until: new Date(untilMs).toISOString(),
      retryAfterSeconds: 0, message, reason: 'window not started',
    };
  }
  if (now >= untilMs) {
    return {
      active: false, mode, from: fromMs === null ? null : new Date(fromMs).toISOString(),
      until: new Date(untilMs).toISOString(), retryAfterSeconds: 0, message, reason: 'window ended',
    };
  }
  return {
    active: true, mode,
    from: fromMs === null ? null : new Date(fromMs).toISOString(),
    until: new Date(untilMs).toISOString(),
    retryAfterSeconds: Math.max(1, Math.ceil((untilMs - now) / 1000)),
    message,
    reason: 'maintenance window active',
  };
}

/** Routes that stay available so operators can monitor or end the window. */
export function maintenanceExempt(path: string): boolean {
  if (path === '/api/v1/health' || path.startsWith('/api/v1/admin/') || path === '/docs' || path.startsWith('/docs/')) return true;
  if (path.startsWith('/api/v1/auth/')) return true;
  return false;
}

export function maintenanceBlocksRequest(
  method: string,
  path: string,
  state: MaintenanceState,
): boolean {
  if (!state.active) return false;
  if (maintenanceExempt(path)) return false;
  if (state.mode === 'readonly') {
    // Safe, side-effect-free methods remain available during read-only mode.
    return !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
  }
  return true;
}
