/**
 * Server-side admin capability probe that gates the mobile admin sheet and the
 * playlist-import action.
 *
 * `/me/permissions` returns a map for every admin module, with false entries
 * for normal listeners — so "any write anywhere" is not proof of admin access.
 * The sheet only needs a handful of modules; check those explicitly.
 */
import { useEffect, useState } from 'react';
import { apiUrl } from '../../config';
import { authHeader } from '../../api';

/** Modules the MobileAdminSheet reads or writes. */
const ADMIN_SHEET_MODULES = ['tracks', 'sources', 'ingest', 'config', 'analytics'] as const;

type PermissionMap = Record<string, { read?: boolean; write?: boolean } | undefined>;

export function useAdminCapabilities(token: string | null, serverReady: boolean): boolean {
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    if (!token || !serverReady) { setIsAdmin(false); return; }
    let active = true;
    void fetch(apiUrl('/api/v1/me/permissions'), { headers: { ...authHeader(token) } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { permissions?: PermissionMap | string[] } | null) => {
        if (!active || !d) return;
        const perms = d.permissions;
        let canManage = false;
        if (Array.isArray(perms)) {
          canManage = perms.some((entry) => {
            if (typeof entry !== 'string') return false;
            if (entry === '*') return true;
            const [module, scope] = entry.split(':');
            return (ADMIN_SHEET_MODULES as readonly string[]).includes(module ?? '')
              && (!scope || scope === 'write');
          });
        } else if (perms && typeof perms === 'object') {
          canManage = ADMIN_SHEET_MODULES.some((module) => Boolean(perms[module]?.write));
        }
        setIsAdmin(canManage);
      })
      .catch(() => { });
    return () => { active = false; };
  }, [token, serverReady]);

  return isAdmin;
}
