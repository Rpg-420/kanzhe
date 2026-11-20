'use client';

/**
 * Shared admin plumbing: the token, the caller's permissions, the status line.
 *
 * The panel is a set of routes now, so this lives above them in the layout and
 * loads `/auth/me` + `/admin/acl` exactly once per page view instead of once
 * per action. It is presentation state only: every admin endpoint still calls
 * `requirePermission` on the server, and `canRead`/`canWrite` only decide what
 * to *render*.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useResource, type ResourceStatus } from '../use-resource';

export interface AdminSession {
  /** The ACL answered: permissions are known. */
  ready: boolean;
  /** No token in this browser — sign in on the home page. */
  anonymous: boolean;
  /** Still reading the token/ACL; keep the screen quiet rather than empty. */
  checking: boolean;
  /** Failure class of the session read itself. */
  status: ResourceStatus;
  /** The server's own reason, when it sent one. */
  error: string | null;
  retry: () => void;
}

export interface AdminContextValue {
  role: string;
  /** From `/auth/me`; undefined means the server did not report the field. */
  totpEnabled: boolean | undefined;
  perms: Record<string, string[]>;
  canRead: (module: string) => boolean;
  canWrite: (module: string) => boolean;
  /** Modules this caller may read, for the overview role line. */
  readableModules: string[];
  session: AdminSession;
  /** Id of the row an action is running on; empty when idle. */
  busy: string;
  setBusy: (value: string) => void;
  /** The status line under the heading. */
  msg: string;
  setMsg: (value: string) => void;
}

const EMPTY_PERMS: Record<string, string[]> = {};

const AdminContext = createContext<AdminContextValue | null>(null);

/** Read the saved token once, tolerating storage being blocked. */
function readToken(): string | null {
  try {
    return localStorage.getItem('jm_token');
  } catch {
    return null;
  }
}

export function AdminProvider({ children }: { children: React.ReactNode }) {
  /** undefined = not read yet; null = signed out; string = present. */
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const pathname = usePathname();

  useEffect(() => { setToken(readToken()); }, []);

  // A one-time secret, an error or a stale "running" label belongs to the route
  // that produced it — never let it leak into the next module.
  useEffect(() => {
    setBusy('');
    setMsg('');
  }, [pathname]);

  const signedIn = typeof token === 'string' && token.length > 0;
  const me = useResource<{
    totpEnabled?: boolean;
    user?: { role?: string; displayName?: string; totpEnabled?: boolean };
  }>(signedIn ? '/auth/me' : null);
  const acl = useResource<{ mine?: Record<string, string[]> }>(signedIn ? '/admin/acl' : null);

  const perms = useMemo(() => acl.data?.mine ?? EMPTY_PERMS, [acl.data]);
  const role = me.data?.user?.role ?? '';
  // Accept the flag on either the payload or the nested user object. An absent
  // field stays undefined so the shell can treat "not true" as "not enrolled".
  const totpEnabled = me.data?.totpEnabled ?? me.data?.user?.totpEnabled;

  const canRead = useCallback((module: string) => (perms[module] ?? []).includes('read'), [perms]);
  const canWrite = useCallback((module: string) => (perms[module] ?? []).includes('write'), [perms]);
  const readableModules = useMemo(() => Object.keys(perms).filter((m) => (perms[m] ?? []).includes('read')), [perms]);

  const retryMe = me.retry;
  const retryAcl = acl.retry;
  const retry = useCallback(() => {
    retryMe();
    retryAcl();
  }, [retryMe, retryAcl]);

  // The most informative failure: `/auth/me` first (it says "signed out"), then
  // the ACL read. A still-loading or idle pair is not a failure yet.
  const status: ResourceStatus = !signedIn
    ? (token === undefined ? 'idle' : 'unauthorized')
    : me.status === 'ok' ? acl.status : me.status;

  const ready = signedIn && me.status === 'ok' && acl.status === 'ok';
  const session = useMemo<AdminSession>(() => ({
    ready,
    anonymous: token === null,
    checking: token === undefined || (signedIn && !ready && (status === 'idle' || status === 'loading')),
    status,
    error: me.error ?? acl.error,
    retry,
  }), [token, signedIn, ready, status, me.error, acl.error, retry]);

  const value = useMemo<AdminContextValue>(() => ({
    role,
    totpEnabled,
    perms,
    canRead,
    canWrite,
    readableModules,
    session,
    busy,
    setBusy,
    msg,
    setMsg,
  }), [role, totpEnabled, perms, canRead, canWrite, readableModules, session, busy, msg]);

  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
}

/** The admin context; throws outside the layout so a missing provider fails loud. */
export function useAdmin(): AdminContextValue {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error('useAdmin must be used inside <AdminProvider>');
  return ctx;
}
