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
  userId?: string;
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
  /** Whether the current status line is a success or a failure. */
  msgTone: 'ok' | 'error';
  setMsg: (value: string, tone?: 'ok' | 'error') => void;
}

const EMPTY_PERMS: Record<string, string[]> = {};

const AdminContext = createContext<AdminContextValue | null>(null);

/** Read the saved token, tolerating storage being blocked. */
function readToken(): string | null {
  try {
    return localStorage.getItem('jm_token');
  } catch {
    return null;
  }
}

/**
 * The shared `setMsg` call sites predate the tone parameter, so an unlabelled
 * failure still gets the danger dot instead of the success one. Explicit tone
 * always wins.
 */
const ERROR_PATTERN = /(خطا|ناموفق|نامعتبر|ناموجود|یافت نشد|اجازه|منع|منقضی|الزامی|تکراری|لغو شد|انجام نشد|پیدا نشد|ذخیره نشد|error|forbidden|unauthorized|not found|failed|invalid|required|denied|expired|cancelled|could not|cannot)/i;

/** Remount all principal-owned resources and drafts when browser identity changes. */
export function AdminProvider({ children }: { children: React.ReactNode }) {
  const [identity, setIdentity] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const sync = () => setIdentity(readToken());
    sync();
    const storage = (event: StorageEvent) => { if (!event.key || event.key === 'jm_token') sync(); };
    window.addEventListener('storage', storage);
    window.addEventListener('focus', sync);
    window.addEventListener('jm-auth-changed', sync);
    return () => {
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', sync);
      window.removeEventListener('jm-auth-changed', sync);
    };
  }, []);
  return <AdminSessionProvider key={identity === undefined ? 'boot' : identity ?? 'anonymous'}>{children}</AdminSessionProvider>;
}

function AdminSessionProvider({ children }: { children: React.ReactNode }) {
  /** undefined = not read yet; null = signed out; string = present. */
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState('');
  const [msg, setMsgState] = useState('');
  const [msgTone, setMsgTone] = useState<'ok' | 'error'>('ok');
  const pathname = usePathname();

  const setMsg = useCallback((value: string, tone?: 'ok' | 'error') => {
    if (!value) {
      setMsgState('');
      setMsgTone('ok');
      return;
    }
    setMsgState(value);
    setMsgTone(tone ?? (ERROR_PATTERN.test(value) ? 'error' : 'ok'));
  }, []);

  // The token can be written (or cleared) by another tab or after returning
  // from the player's sign-in screen: re-read it on storage/focus instead of
  // freezing the first read for the lifetime of the panel.
  useEffect(() => {
    const sync = () => setToken(readToken());
    sync();
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'jm_token') sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', sync);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', sync);
    };
  }, []);

  // A one-time secret, an error or a stale "running" label belongs to the route
  // that produced it — never let it leak into the next module.
  useEffect(() => {
    setBusy('');
    setMsg('');
  }, [pathname, setMsg]);

  const signedIn = typeof token === 'string' && token.length > 0;
  const me = useResource<{
    totpEnabled?: boolean;
    user?: { id?: string; role?: string; displayName?: string; totpEnabled?: boolean };
  }>(signedIn ? '/auth/me' : null);
  const acl = useResource<{ mine?: Record<string, string[]> }>(signedIn ? '/admin/acl' : null);

  const perms = useMemo(() => acl.data?.mine ?? EMPTY_PERMS, [acl.data]);
  const userId = me.data?.user?.id;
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
    userId,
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
    msgTone,
    setMsg,
  }), [userId, role, totpEnabled, perms, canRead, canWrite, readableModules, session, busy, msg, msgTone, setMsg]);

  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
}

/** The admin context; throws outside the layout so a missing provider fails loud. */
export function useAdmin(): AdminContextValue {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error('useAdmin must be used inside <AdminProvider>');
  return ctx;
}