/**
 * Server-side admin capability probe that gates the mobile admin sheet and the
 * playlist-import action.
 */
import { useEffect, useState } from 'react';
import { apiUrl } from '../../config';
import { authHeader } from '../../api';

export function useAdminCapabilities(token: string | null, serverReady: boolean): boolean {
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    if (!token || !serverReady) { setIsAdmin(false); return; }
    let active = true;
    void fetch(apiUrl('/api/v1/me/permissions'), { headers: { ...authHeader(token) } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { role?: string; permissions?: Record<string, { read?: boolean; write?: boolean }> | string[] } | null) => {
        if (!active || !d) return;
        const role = (d.role ?? '').toLowerCase();
        const roleAdmin = role === 'admin' || role === 'superadmin' || role === 'operator' || role === 'editor';
        const permAdmin = Array.isArray(d.permissions)
          ? d.permissions.length > 0
          : Boolean(
            d.permissions
            && typeof d.permissions === 'object'
            && Object.values(d.permissions).some((p) => Boolean(p && p.write)),
          );
        setIsAdmin(roleAdmin || permAdmin);
      })
      .catch(() => { });
    return () => { active = false; };
  }, [token, serverReady]);

  return isAdmin;
}
