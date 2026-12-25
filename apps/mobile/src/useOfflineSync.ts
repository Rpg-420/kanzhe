/**
 * Offline-first action queue and conflict resolution for the mobile app.
 *
 * Everything here used to live inline in App.tsx: the live persisted queue and
 * conflict lists, the explicit "stay offline" switch, the send-or-defer helper,
 * replay on reconnect/resume and the per-conflict choices. The only bridge to
 * the rest of the app is the small options object (current user id, the reauth
 * handler and a status announcer), so no screen-specific state leaks in.
 */
import {
  useCallback, useEffect, useMemo, useRef, useState,
  type Dispatch, type MutableRefObject, type SetStateAction,
} from 'react';
import { AppState, DeviceEventEmitter, type AppStateStatus } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  actionIsDeferred, applyConflictResolution, clearConflicts, dismissConflict, enqueueOfflineAction,
  isDeviceOffline, readConflicts, readQueue, releaseDeferredActions, replayOfflineActions,
  type ConflictResolutionChoice, type NewQueuedAction, type QueuedAction, type ReplayConflict,
} from '../offline-actions';
import { apiUrl, isApiConfigured } from './config';
import { MOBILE_STRINGS } from './strings';

/** Persisted "stay offline" switch: '1' forces every mutation into the queue. */
const OFFLINE_MODE_KEY = 'jm_offline_mode';

export type QueueSendResult = 'sent' | 'queued' | 'failed' | 'reauth';

export interface OfflineSyncOptions {
  /** Id of the validated account; null for a guest. */
  userId: string | null;
  /** Guard against an in-flight action enqueueing under a different account. */
  accountRef: MutableRefObject<string | null>;
  /** Permanent 401: drop the credential and show the login screen. */
  requestReauth: () => void;
  /** Short Farsi status line shown in the shell. */
  announce: (message: string) => void;
}

export interface OfflineSync {
  pending: QueuedAction[];
  conflicts: ReplayConflict[];
  deferredCount: number;
  offlineMode: boolean;
  showOffline: boolean;
  setShowOffline: Dispatch<SetStateAction<boolean>>;
  refreshQueue: () => Promise<void>;
  refreshConflicts: () => Promise<void>;
  queueOrSend: (spec: NewQueuedAction & { announce?: boolean }) => Promise<QueueSendResult>;
  replayOffline: () => Promise<void>;
  dismissOneConflict: (id: string) => Promise<void>;
  dismissAll: () => Promise<void>;
  retryConflict: (id: string) => void;
  conflictServerWins: (id: string) => void;
  conflictLocalWins: (id: string) => void;
  replayDeferred: () => Promise<void>;
  toggleOfflineMode: () => void;
  /** Called by the startup restore once profile/cover hydration is done. */
  finishRestore: () => Promise<void>;
  /** Forget panel state on logout / account switch. */
  clearLocalState: () => void;
}

export function useOfflineSync({
  userId, accountRef, requestReauth, announce,
}: OfflineSyncOptions): OfflineSync {
  const [offlineMode, setOfflineMode] = useState(false);
  const offlineModeRef = useRef(false);
  // Replay must not fire before the persisted switch has been read back.
  const restoringOfflineRef = useRef(true);
  const [pending, setPending] = useState<QueuedAction[]>([]);
  const [conflicts, setConflicts] = useState<ReplayConflict[]>([]);
  const [showOffline, setShowOffline] = useState(false);

  /** Re-read the persisted queue so the badge and panel stay truthful. */
  const refreshQueue = useCallback(async () => {
    setPending(await readQueue());
  }, []);

  /** Re-read persisted drops so a conflict is never silently forgotten. */
  const refreshConflicts = useCallback(async () => {
    setConflicts(await readConflicts());
  }, []);

  /** Dismiss one conflict (explicit user action, persisted). */
  const dismissOneConflict = useCallback(async (id: string) => {
    await dismissConflict(id);
    await refreshConflicts();
  }, [refreshConflicts]);

  const dismissAll = useCallback(async () => {
    await clearConflicts();
    await refreshConflicts();
  }, [refreshConflicts]);

  /**
   * Send a state-changing action now, or persist it for later. Explicit offline
   * mode forces the queue even when navigator.onLine says we are connected;
   * so does a real outage (navigator.onLine or a throwing fetch). Server-side
   * 429/5xx are queued too; other 4xx are permanent and never queued.
   */
  const queueOrSend = useCallback(async (
    spec: NewQueuedAction & { announce?: boolean },
  ): Promise<QueueSendResult> => {
    const ownerId = userId;
    const queueIt = async (): Promise<'queued' | 'failed'> => {
      // A request that started under account A must not finish its offline
      // enqueue after the listener has switched to account B.
      if (accountRef.current !== ownerId) {
        announce(MOBILE_STRINGS.actionFailed);
        return 'failed';
      }
      // Personal rows (like / play) need an owner: queueing them anonymously
      // produced rows that can only ever 401 on replay and used to look like
      // an expired session for whoever was signed in on the device.
      if (!ownerId && /^(like:|unlike:|play:)/.test(spec.key)) {
        return 'failed';
      }
      const result = await enqueueOfflineAction({ ...spec, userId: ownerId });
      if (result === 'error') {
        announce(MOBILE_STRINGS.actionFailed);
        await refreshQueue();
        return 'failed';
      }
      if (result !== 'duplicate' && spec.announce) announce(MOBILE_STRINGS.savedOffline);
      await refreshQueue();
      return 'queued';
    };
    // offlineModeRef is the synchronous source of truth for the toggle: a
    // freshly flipped switch must queue the very next tap, before a re-render.
    if (offlineModeRef.current || isDeviceOffline()) return queueIt();
    try {
      const res = await fetch(apiUrl(spec.path), {
        method: spec.method,
        headers: spec.headers,
        ...(spec.body !== undefined ? { body: spec.body } : {}),
      });
      if (res.ok) return 'sent';
      if (res.status === 401) {
        // A guest has no session to renew; never sign out an unrelated account
        // because an anonymous action was rejected.
        if (ownerId) requestReauth();
        return 'reauth';
      }
      if (res.status === 429 || res.status >= 500) return queueIt();
      return 'failed';
    } catch {
      return queueIt();
    }
  }, [userId, accountRef, announce, refreshQueue, requestReauth]);

  /** Replay pending actions in order once the device is back online. */
  const replayOffline = useCallback(async () => {
    // Manual offline mode means "do not talk to the server yet", even if the
    // network looks fine. Replay resumes only after the switch is turned off.
    if (!isApiConfigured() || restoringOfflineRef.current || offlineModeRef.current || isDeviceOffline()) return;
    try {
      const summary = await replayOfflineActions({ currentUserId: userId });
      await Promise.all([refreshQueue(), refreshConflicts()]);
      if (summary.authRequired) requestReauth();
      else if (summary.sent > 0) announce(MOBILE_STRINGS.replayDone);
      else if (summary.dropped > 0) announce(MOBILE_STRINGS.replayPartial);
    } catch {
      announce(MOBILE_STRINGS.actionFailed);
    }
  }, [userId, refreshQueue, refreshConflicts, requestReauth, announce]);

  /**
   * Resolve one conflict. The pure decision lives in offline-actions.ts; this
   * wrapper only persists it and refreshes both panels so the badge is honest.
   */
  const resolveConflictChoice = useCallback(async (
    id: string,
    choice: ConflictResolutionChoice,
  ) => {
    const decision = await applyConflictResolution(id, choice);
    if (!decision) return; // stale row — the conflict was already resolved.
    await Promise.all([refreshQueue(), refreshConflicts()]);
    announce(choice === 'retry-now'
      ? MOBILE_STRINGS.conflictRetryDone
      : choice === 'server-wins'
        ? MOBILE_STRINGS.conflictServerDone
        : MOBILE_STRINGS.conflictLocalDone);
    // "Retry now" re-enqueues AND takes an immediate replay pass.
    if (choice === 'retry-now') void replayOffline();
  }, [refreshQueue, refreshConflicts, announce, replayOffline]);

  const retryConflict = useCallback(
    (id: string) => { void resolveConflictChoice(id, 'retry-now'); },
    [resolveConflictChoice],
  );
  const conflictServerWins = useCallback(
    (id: string) => { void resolveConflictChoice(id, 'server-wins'); },
    [resolveConflictChoice],
  );
  const conflictLocalWins = useCallback(
    (id: string) => { void resolveConflictChoice(id, 'local-wins'); },
    [resolveConflictChoice],
  );

  /** Manual replay for actions kept by "local wins" (auto replay skips them). */
  const replayDeferred = useCallback(async () => {
    const released = await releaseDeferredActions();
    if (released === 0) return;
    await refreshQueue();
    announce(MOBILE_STRINGS.deferredReleased);
    void replayOffline();
  }, [refreshQueue, announce, replayOffline]);

  /** Toggle explicit offline mode, persisting the choice in the keychain. */
  const toggleOfflineMode = useCallback(() => {
    const next = !offlineModeRef.current;
    offlineModeRef.current = next;
    setOfflineMode(next);
    void SecureStore.setItemAsync(OFFLINE_MODE_KEY, next ? '1' : '0').catch(() => undefined);
    // Turning it off reconnects immediately: replay everything that piled up.
    if (!next) void replayOffline();
  }, [replayOffline]);

  // Connectivity can come back while the app is backgrounded, so replay on
  // resume as well as on the native transport change, the browser-style
  // 'online' event and on startup. React Native has no window `online` event;
  // the native KanzheMedia module emits `kanzheConnection` on every handover.
  useEffect(() => {
    if (!isApiConfigured()) return;
    const onAppState = (state: AppStateStatus) => {
      if (state === 'active') void replayOffline();
    };
    const subscription = AppState.addEventListener('change', onAppState);
    const onlineHandler = () => { void replayOffline(); };
    const net = globalThis as typeof globalThis & {
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
    };
    net.addEventListener?.('online', onlineHandler);
    const connectionSub = DeviceEventEmitter.addListener('kanzheConnection', (info?: { type?: string }) => {
      if (info?.type && info.type !== 'none') void replayOffline();
    });
    void replayOffline();
    return () => {
      subscription.remove();
      connectionSub.remove();
      net.removeEventListener?.('online', onlineHandler);
    };
  }, [replayOffline]);

  // Signing in must replay what the same account queued while signed out.
  useEffect(() => {
    if (!userId || !isApiConfigured()) return;
    void replayOffline();
  }, [userId, replayOffline]);

  /** Read the persisted switch back, then hydrate both panels and replay. */
  const finishRestore = useCallback(async () => {
    const savedOffline = await SecureStore.getItemAsync(OFFLINE_MODE_KEY).catch(() => null);
    if (savedOffline === '1') {
      offlineModeRef.current = true;
      setOfflineMode(true);
    }
    restoringOfflineRef.current = false;
    await Promise.all([refreshQueue(), refreshConflicts()]);
    // The startup replay effect bailed while restoring; kick it now. It is a
    // no-op when offline mode is on or the device is actually offline.
    void replayOffline();
  }, [refreshQueue, refreshConflicts, replayOffline]);

  const clearLocalState = useCallback(() => {
    setPending([]);
    setConflicts([]);
  }, []);

  const deferredCount = useMemo(() => pending.filter(actionIsDeferred).length, [pending]);

  return {
    pending, conflicts, deferredCount, offlineMode, showOffline, setShowOffline,
    refreshQueue, refreshConflicts, queueOrSend, replayOffline,
    dismissOneConflict, dismissAll, retryConflict, conflictServerWins, conflictLocalWins,
    replayDeferred, toggleOfflineMode, finishRestore, clearLocalState,
  };
}
