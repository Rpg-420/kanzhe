/**
 * Keychain-backed account session for the mobile shell.
 *
 * The session is validated against the API on cold start (a stale token used to
 * render a logged-in shell whose every call returned 401), survives a 401 so
 * signing back into the same account can resume its queue, and isolates
 * user-owned offline state when the account changes.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { apiUrl, isApiConfigured, STORAGE_KEYS } from '../../config';
import { authHeader } from '../../api';
import { MOBILE_STRINGS, tr } from '../../strings';
import type { Profile } from '../../types';
import { PROFILE_KEY } from '../offline/offline-cache';

/**
 * A promise that always settles, whatever the platform underneath does.
 *
 * The keychain read and the session check both sit in front of the whole app:
 * when either one never settles (a keystore call that hangs on a device, a
 * native module that swallows its callback) the shell used to sit on a spinner
 * forever with no way out — the listener could not even reach the setup screen.
 * The boot must always finish, so both are raced against a deadline.
 */
function settleWithin<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

/** Minimal shape of the authenticated user the API returns. */
export type Me = {
  id: string;
  displayName: string;
  email?: string;
};

export interface AuthSessionOptions {
  /** Guard against an in-flight action enqueueing under a different account. */
  accountRef: React.MutableRefObject<string | null>;
  /** Short Farsi status line shown in the shell. */
  announce: (message: string) => void;
  /** Forget account-scoped catalogue state on account change / logout. */
  onAccountReset: () => void;
  /** Permanent 401 lands the listener back on the account tab. */
  onReauthRedirect: () => void;
  /** Mirrors the shell's server readiness so logout calls the same endpoint. */
  serverReadyRef: React.MutableRefObject<boolean>;
  /** Drop local playback state on logout. */
  unloadSound: () => Promise<void>;
  resetPosition: () => void;
  clearQueue: () => void;
  clearOfflineActions: () => Promise<void>;
  clearLocalState: () => void;
  clearPins: () => Promise<void>;
}

export interface AuthSession {
  token: string | null;
  setToken: (token: string | null) => void;
  me: Me | null;
  setMe: (user: Me | null) => void;
  restoring: boolean;
  busy: boolean;
  totpPending: { email: string; password: string } | null;
  setTotpPending: (pending: { email: string; password: string } | null) => void;
  profiles: Profile[];
  setProfiles: (profiles: Profile[]) => void;
  profileId: string | null;
  setProfileId: (id: string | null) => void;
  profileRef: React.MutableRefObject<string | null>;
  authHeaders: () => Record<string, string>;
  profileHeaders: () => Record<string, string>;
  /** Bare reauth: drops the credential only. Callers add their own resets. */
  requestReauth: () => void;
  chooseProfile: (id: string) => void;
  /** Stable across renders, so deep-link handlers can call it through a ref. */
  persistSession: (nextToken: string, user: Me | null) => Promise<void>;
  persistSessionRef: React.MutableRefObject<(nextToken: string, user: Me | null) => Promise<void>>;
  logout: () => Promise<void>;
  submit: (
    path: 'login' | 'register',
    email: string,
    password: string,
    displayName: string,
    username?: string,
    totpCode?: string,
  ) => Promise<boolean>;
}

export function useAuthSession({
  accountRef,
  announce,
  onAccountReset,
  unloadSound,
  resetPosition,
  clearQueue,
  clearOfflineActions,
  clearLocalState,
  clearPins,
  onReauthRedirect,
  serverReadyRef,
}: AuthSessionOptions): AuthSession {
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [busy, setBusy] = useState(false);
  /** Password verified but the account has 2FA on: step two is the code. */
  const [totpPending, setTotpPending] = useState<{ email: string; password: string } | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profileId, setProfileId] = useState<string | null>(null);
  const profileRef = useRef<string | null>(null);

  useEffect(() => { profileRef.current = profileId; }, [profileId]);

  // The shell passes these as fresh inline arrows every render. requestReauth
  // must keep ONE identity for the app's lifetime: sibling-hook effects depend
  // on it, and a new identity per render refires them per render — the same
  // unbounded loop the restore effect below was already bitten by. Refs here,
  // so requestReauth can be a stable [] callback.
  const onAccountResetRef = useRef(onAccountReset);
  const onReauthRedirectRef = useRef(onReauthRedirect);
  const announceRef = useRef(announce);
  onAccountResetRef.current = onAccountReset;
  onReauthRedirectRef.current = onReauthRedirect;
  announceRef.current = announce;

  const authHeaders = useCallback(
    (): Record<string, string> => authHeader(token),
    [token],
  );

  // Family profiles ride along on the play/sync calls. Reuse authHeaders() so
  // the token header can never be dropped when a profile is selected. The API's
  // plays route reads `profileId` from the body; the x-profile-id header keeps
  // the choice explicit for every other call in the same helper.
  const profileHeaders = useCallback((): Record<string, string> => {
    const headers = authHeaders();
    if (profileId) headers['x-profile-id'] = profileId;
    return headers;
  }, [authHeaders, profileId]);

  const chooseProfile = useCallback((id: string) => {
    setProfileId(id);
    void SecureStore.setItemAsync(PROFILE_KEY, id).catch(() => undefined);
  }, []);

  /** Permanent 401: forget the dead credential but keep user-owned actions for
   * a later sign-in to the same account; never replay them as someone else. */
  const requestReauth = useCallback(() => {
    setToken(null);
    setMe(null);
    setTotpPending(null);
    onAccountResetRef.current();
    onReauthRedirectRef.current();
    announceRef.current(MOBILE_STRINGS.reauthRequired);
    void SecureStore.deleteItemAsync(STORAGE_KEYS.token).catch(() => undefined);
  }, []);

  // Restore the session from the keychain and validate it against the API: a
  // stale token used to show a logged-in shell whose every call returned 401.
  //
  // This must run EXACTLY ONCE per app start. It used to depend on
  // `requestReauth`, which is rebuilt whenever the shell re-renders: the effect
  // then tore itself down and restarted in a loop, every instance cancelled
  // before it could settle, and the app sat on the boot spinner forever (the
  // keychain reads re-opening in a tight loop were visible in logcat as
  // hundreds of "A resource failed to call close"). The callback is reached
  // through a ref instead, and the gate is released unconditionally so nothing
  // can pin the app to the spinner.
  const requestReauthRef = useRef(requestReauth);
  requestReauthRef.current = requestReauth;

  /**
   * One watchdog per app start, in its own `[]` effect on purpose: it shares no
   * lifecycle with the restore attempt, so nothing can cancel it. A boot gate
   * that can never be released is the worst failure mode an app has.
   */
  useEffect(() => {
    const watchdog = setTimeout(() => setRestoring(false), 6000);
    return () => clearTimeout(watchdog);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    void (async () => {
      try {
        const saved = await settleWithin(
          SecureStore.getItemAsync(STORAGE_KEYS.token).catch(() => null),
          2000,
          null,
        );
        if (cancelled || !saved || !isApiConfigured()) return;
        const res = await settleWithin(
          fetch(apiUrl('/api/v1/auth/me'), {
            headers: { ...authHeader(saved) },
            signal: controller.signal,
          }).catch(() => null),
          4000,
          null,
        );
        if (cancelled || !res) return;
        if (res.status === 401) {
          requestReauthRef.current();
          return;
        }
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as { user?: Me };
        if (cancelled) return;
        setToken(saved);
        setMe(data.user ?? null);
        accountRef.current = data.user?.id ?? null;
      } catch {
        /* keychain unavailable or timeout — stay logged out / offline */
      } finally {
        clearTimeout(timer);
        setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
    // `accountRef` is a ref (stable). Deliberately NOT `requestReauth`: see above.
  }, [accountRef]);

  // GET /api/v1/profiles is authenticated + personal-scope; guests get nothing.
  useEffect(() => {
    let cancelled = false;
    if (!token) return () => { cancelled = true; };
    void (async () => {
      try {
        const res = await fetch(apiUrl('/api/v1/profiles'), { headers: authHeaders() });
        if (cancelled) return;
        if (res.status === 401) { requestReauth(); return; }
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as { profiles?: Profile[] };
        if (cancelled) return;
        const list = Array.isArray(data.profiles) ? data.profiles : [];
        setProfiles(list);
        // The chosen profile is remembered across restarts. Without this the app
        // always fell back to the default profile, so a kid-mode profile was
        // simply left behind by killing the app.
        const savedId = await SecureStore.getItemAsync(PROFILE_KEY).catch(() => null);
        if (cancelled) return;
        setProfileId((current) => {
          if (current && list.some((p) => p.id === current)) return current;
          if (savedId && list.some((p) => p.id === savedId)) return savedId;
          return list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? null;
        });
      } catch { /* profile picker is optional; playback stays anonymous-capable */ }
    })();
    return () => { cancelled = true; };
  }, [token, authHeaders, requestReauth]);

  async function persistSession(nextToken: string, user: Me | null) {
    const nextUserId = user?.id ?? null;
    if (accountRef.current !== nextUserId) {
      await Promise.allSettled([clearOfflineActions(), clearPins()]);
      clearLocalState();
      onAccountReset();
    }
    accountRef.current = nextUserId;
    // Replay reads the keychain, so persist the credential before exposing the
    // authenticated state and starting account-scoped work.
    await SecureStore.setItemAsync(STORAGE_KEYS.token, nextToken);
    setToken(nextToken);
    setMe(user);
  }

  const persistSessionRef = useRef(persistSession);
  persistSessionRef.current = persistSession;

  /**
   * Log out on both sides. Clearing the keychain alone left the 30-day server
   * session alive, so a token lifted off the device stayed valid long after the
   * listener believed they had signed out.
   */
  async function logout() {
    const sessionToken = token;
    if (sessionToken && serverReadyRef.current) {
      await fetch(apiUrl('/api/v1/auth/logout'), {
        method: 'POST',
        headers: { ...authHeader(sessionToken) },
      }).catch(() => undefined);
    }
    await unloadSound();
    clearQueue();
    resetPosition();
    setToken(null);
    setMe(null);
    accountRef.current = null;
    setProfiles([]);
    setProfileId(null);
    setTotpPending(null);
    clearLocalState();
    announce('');
    onAccountReset();
    await Promise.allSettled([clearOfflineActions(), clearPins()]);
    await SecureStore.deleteItemAsync(STORAGE_KEYS.token).catch(() => undefined);
    await SecureStore.deleteItemAsync(PROFILE_KEY).catch(() => undefined);
  }

  async function submit(
    path: 'login' | 'register',
    email: string,
    password: string,
    displayName: string,
    username?: string,
    totpCode?: string,
  ): Promise<boolean> {
    setBusy(true); announce('');
    try {
      const res = await fetch(apiUrl(`/api/v1/auth/${path}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(path === 'register'
          ? { email, password, displayName, ...(username?.trim() ? { username: username.trim() } : {}) }
          : { identifier: email, email, password, ...(totpCode ? { totpCode } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 2FA: the password was right, the code is the outstanding factor.
        if (res.status === 401 && (data as { totpRequired?: boolean }).totpRequired) {
          setTotpPending({ email, password });
        }
        announce(data.error ?? tr('error'));
        return false;
      }
      setTotpPending(null);
      await persistSession(data.token, data.user ?? null);
      return true;
    } catch {
      announce(MOBILE_STRINGS.networkFailed);
      return false;
    } finally {
      setBusy(false);
    }
  }

  return {
    token, setToken, me, setMe, restoring, busy, totpPending, setTotpPending,
    profiles, setProfiles, profileId, setProfileId, profileRef,
    authHeaders, profileHeaders, requestReauth, chooseProfile,
    persistSession, persistSessionRef, logout, submit,
  };
}
