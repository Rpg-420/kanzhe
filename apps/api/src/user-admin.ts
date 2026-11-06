/**
 * Pure guards for the admin user-management routes.
 *
 * Role changes are the one admin action that can lock an operator out for good,
 * so the rules live here (not inline in the handler) and have direct tests:
 * only known login roles are assignable, you cannot change your own role, and
 * the last superadmin cannot be demoted.
 */
export const ASSIGNABLE_ROLES = ['user', 'moderator', 'editor', 'superadmin'] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export function isAssignableRole(value: unknown): value is AssignableRole {
  return typeof value === 'string' && (ASSIGNABLE_ROLES as readonly string[]).includes(value);
}

/**
 * Returns the refusal message for a role change, or `null` when it is allowed.
 * `superadminCount` is only consulted when demoting a superadmin.
 */
export function roleChangeError(input: {
  actorId: string;
  target: { id: string; role: string };
  role: string;
  superadminCount: number;
}): string | null {
  if (!isAssignableRole(input.role)) return 'نقش معتبر نیست.';
  if (input.target.id === input.actorId) return 'نقش خودت را نمی‌توانی عوض کنی.';
  if (input.target.role === input.role) return null;
  if (input.target.role === 'superadmin' && input.superadminCount <= 1) {
    return 'آخرین سوپرادمین را نمی‌توان تنزل داد.';
  }
  return null;
}
