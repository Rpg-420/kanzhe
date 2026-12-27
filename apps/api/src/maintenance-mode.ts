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

import { prisma } from './db';
import { getConfigValueCached } from './lib/config-cache';

export type MaintenanceMode = 'readonly' | 'full';

/** Config keys that let an operator open/close a window from the panel. */
export const MAINTENANCE_CONFIG_KEYS = {
  mode: 'maintenanceMode',
  from: 'maintenanceFrom',
  until: 'maintenanceUntil',
  message: 'maintenanceMessage',
} as const;

export interface MaintenanceConfig {
  mode: 'off' | 'readonly' | 'full';
  from: string | null;
  until: string | null;
  message: string;
}

export function normalizeMaintenanceMode(raw: unknown): 'off' | 'readonly' | 'full' {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'full') return 'full';
  if (value === 'readonly') return 'readonly';
  return 'off';
}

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

/**
 * Merge the panel-configured window over the env window. `mode: 'off'` falls
 * back to the env variables, so a deployment that still schedules windows via
 * MAINTENANCE_* keeps working with nothing stored in Config.
 */
export function maintenanceStateFromConfig(
  config: Partial<MaintenanceConfig>,
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): MaintenanceState {
  const mode = normalizeMaintenanceMode(config.mode);
  if (mode === 'off') return maintenanceState(now, env);
  const until = typeof config.until === 'string' ? config.until.trim() : '';
  if (!until) return maintenanceState(now, { ...env, MAINTENANCE_FROM: undefined, MAINTENANCE_UNTIL: undefined });
  return maintenanceState(now, {
    ...env,
    MAINTENANCE_MODE: mode,
    MAINTENANCE_FROM: typeof config.from === 'string' && config.from.trim() ? config.from.trim() : undefined,
    MAINTENANCE_UNTIL: until,
    MAINTENANCE_MESSAGE: typeof config.message === 'string' && config.message.trim() ? config.message.trim() : undefined,
  });
}

/**
 * Live state used by the request hook and the panel: Config wins over env.
 * Config values are read through the short-lived cache, so a save in the panel
 * takes effect immediately and other replicas follow within a couple of seconds.
 */
export async function currentMaintenanceState(now: number = Date.now()): Promise<MaintenanceState> {
  try {
    const read = (key: string) => getConfigValueCached(key, async () =>
      (await prisma.config.findUnique({ where: { key }, select: { value: true } }))?.value);
    const [mode, from, until, message] = await Promise.all([
      read(MAINTENANCE_CONFIG_KEYS.mode),
      read(MAINTENANCE_CONFIG_KEYS.from),
      read(MAINTENANCE_CONFIG_KEYS.until),
      read(MAINTENANCE_CONFIG_KEYS.message),
    ]);
    return maintenanceStateFromConfig(
      { mode: normalizeMaintenanceMode(mode), from: from ?? null, until: until ?? null, message: message ?? '' },
      now,
    );
  } catch {
    // Never let a Config read failure take the whole API down.
    return maintenanceState(now, process.env);
  }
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
