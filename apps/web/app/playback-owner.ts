'use client';

/**
 * One audible player per browser, not one per tab.
 *
 * Opening the site in ten tabs used to start the same track ten times: each tab
 * owned its own `<audio>` pair and its own restore-on-load, so ten decoders pulled
 * ten streams of the same song out of sync with each other.
 *
 * This module gives the tabs a single owner:
 *  - the first tab to heartbeat in localStorage becomes the only one allowed to
 *    touch audio; a tab steps down the moment it sees a fresher heartbeat;
 *  - every other tab is a remote: it shows the owner's snapshot and forwards
 *    transport commands over a BroadcastChannel;
 *  - a remote that presses play asks the owner to step down and takes over, so the
 *    audio follows the tab the listener is actually looking at.
 */

export interface PlaybackSnapshot {
  trackId: string | null;
  queue: unknown[];
  index: number;
  playing: boolean;
  position: number;
  shuffle: boolean;
  repeat: string;
}

export type PlaybackCommand =
  | { kind: 'play' }
  | { kind: 'pause' }
  | { kind: 'toggle' }
  | { kind: 'seek'; position: number }
  | { kind: 'skip'; delta: number }
  | { kind: 'next' }
  | { kind: 'prev' }
  | { kind: 'stop' }
  | { kind: 'playTrack'; track: unknown; list?: unknown[]; startAtSeconds?: number }
  | { kind: 'playAt'; index: number }
  | { kind: 'shuffle'; on: boolean }
  | { kind: 'repeat'; mode: string }
  | { kind: 'queueNext'; track: unknown }
  | { kind: 'enqueue'; track: unknown }
  | { kind: 'moveQueue'; fromId: string; toId: string }
  | { kind: 'nudgeQueue'; id: string; dir: -1 | 1 }
  | { kind: 'removeQueue'; id: string };

type Message =
  | { type: 'snapshot'; snapshot: PlaybackSnapshot }
  | { type: 'position'; position: number }
  | { type: 'cmd'; command: PlaybackCommand }
  | { type: 'step-down' }
  | { type: 'snapshot-request' };

/**
 * The election is deliberately *not* the Web Locks API: in the browser profile this
 * had to be verified in, the same named exclusive lock is granted to two ordinary
 * tabs at once, and a guard that cannot be verified is worse than a simpler one
 * that can. A tab claims by writing a heartbeat into localStorage and reading it
 * back — `setItem` is last-write-wins across tabs, so the loser sees a foreign id.
 */
const KEY = 'jm_player_owner';
const CHANNEL_NAME = 'kanzhe-player';
/**
 * A heartbeat older than this means the owning tab is gone. Hidden tabs get their
 * timers throttled to roughly once a minute, so this must be generous: too short
 * and a minimised owner loses the audio to whichever idle tab notices first.
 */
const STALE_MS = 45_000;
const BEAT_MS = 1_500;
/** Bounds of the random wait before claiming, so a burst of tabs cannot all win. */
const CLAIM_MIN_MS = 60;
const CLAIM_MAX_MS = 260;

interface OwnerRecord {
  id: string;
  ts: number;
}

function readRecord(): OwnerRecord | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OwnerRecord;
    return typeof parsed?.id === 'string' && typeof parsed?.ts === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

export interface PlaybackOwnership {
  /** True only for the tab that may create audio. */
  isOwner: () => boolean;
  /** Ask for the lock; resolves (via callback) when this tab becomes the owner. */
  start: (onOwned: () => void) => void;
  /** Called when another tab took the audio away — silence the decks here. */
  onLost: (handler: () => void) => void;
  /** Publish the owner's state to the remote tabs. */
  sendSnapshot: (snapshot: PlaybackSnapshot) => void;
  sendPosition: (position: number) => void;
  /** A remote tab forwards a transport command here. */
  onCommand: (handler: (command: PlaybackCommand) => void) => void;
  /** The owner's state arrives here in remote tabs. */
  onSnapshot: (handler: (snapshot: PlaybackSnapshot, fresh: boolean) => void) => void;
  send: (command: PlaybackCommand) => void;
  /** Ask the current owner to hand the audio over (a remote pressed play). */
  claim: () => void;
  /** True when another tab holds a live lock right now. */
  hasLiveOwner: () => boolean;
  dispose: () => void;
}

export function createPlaybackOwnership(): PlaybackOwnership {
  let owned = false;
  let channel: BroadcastChannel | null = null;
  let commandHandler: ((command: PlaybackCommand) => void) | null = null;
  let snapshotHandler: ((snapshot: PlaybackSnapshot, fresh: boolean) => void) | null = null;
  let lostHandler: (() => void) | null = null;
  let disposed = false;
  const id = `t${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  let onOwnedCb: (() => void) | null = null;
  let beat: ReturnType<typeof setInterval> | null = null;
  let claimTimer: ReturnType<typeof setTimeout> | null = null;
  let started = false;
  let lastSnapshot: PlaybackSnapshot | null = null;

  /** Write the heartbeat and verify it survived: false means another tab won. */
  const publish = (): boolean => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ id, ts: Date.now() } satisfies OwnerRecord));
    } catch {
      // Storage blocked (private mode, quota): nobody can be seen either, so this
      // tab owns the audio by default rather than going silent.
      return true;
    }
    return readRecord()?.id === id;
  };

  const becomeOwner = () => {
    if (owned) return;
    owned = true;
    onOwnedCb?.();
  };

  const lose = () => {
    if (!owned) return;
    owned = false;
    lostHandler?.();
  };

  /** One election round: refresh our heartbeat, or defer to a live owner. */
  const round = () => {
    if (disposed) return;
    const now = Date.now();
    const current = readRecord();
    const fresh = current != null && now - current.ts < STALE_MS;
    if (typeof window !== 'undefined') {
      (window as unknown as { __jmOwnDbg?: unknown }).__jmOwnDbg = { id, owned, seen: current, fresh, now };
    }

    if (current?.id === id) {
      // We hold the record: keep it alive and re-assert it in case it was cleared.
      becomeOwner();
      publish();
      return;
    }

    if (owned) {
      // Somebody else holds a live record — we were replaced, so stop the audio now.
      lose();
      return;
    }

    if (fresh) return; // a live owner exists and it is not us: stay a remote

    // Nobody is driving. Wait a jittered moment before claiming, so a burst of tabs
    // opened in the same tick does not make every one of them open a stream.
    if (claimTimer) return;
    const wait = CLAIM_MIN_MS + Math.random() * (CLAIM_MAX_MS - CLAIM_MIN_MS);
    claimTimer = setTimeout(() => {
      claimTimer = null;
      if (disposed || owned) return;
      const again = readRecord();
      const stillFresh = again != null && Date.now() - again.ts < STALE_MS;
      if (stillFresh && again?.id !== id) return; // claimed while we waited
      if (publish()) becomeOwner();
    }, wait);
  };

  const stepDown = () => {
    if (!owned) return;
    owned = false;
    try {
      const current = readRecord();
      if (current?.id === id) localStorage.removeItem(KEY);
    } catch {
      /* nothing to clean */
    }
  };

  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<Message>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'step-down') {
        const wasOwner = owned;
        // The tab that asked for the audio takes over on its next beat.
        if (owned) {
          owned = false;
          try {
            const current = readRecord();
            if (current?.id === id) localStorage.removeItem(KEY);
          } catch {
            /* ignore */
          }
        }
        // Silencing this tab's decks is `onLost`'s job, not a timer's.
        if (wasOwner) lostHandler?.();
        return;
      }
      if (msg.type === 'snapshot-request') {
        if (owned && lastSnapshot) channel?.postMessage({ type: 'snapshot', snapshot: lastSnapshot } satisfies Message);
        return;
      }
      if (msg.type === 'cmd') {
        if (owned) commandHandler?.(msg.command);
        return;
      }
      if (owned) return; // the owner is the source of truth; ignore echoes
      if (msg.type === 'snapshot') snapshotHandler?.(msg.snapshot, true);
      if (msg.type === 'position') {
        // Position-only frames keep the follower's progress bar alive between
        // full snapshots without shipping the queue every second.
        snapshotHandler?.(
          { trackId: null, queue: [], index: -1, playing: true, position: msg.position, shuffle: false, repeat: 'off' },
          false,
        );
      }
    };
  }

  // Debug hook: lets an operator (or a test) see which tab actually owns audio.
  if (typeof window !== 'undefined') {
    const hook = (() => owned) as (() => boolean) & { id?: string };
    hook.id = id;
    (window as unknown as { __jmPlayerOwner?: typeof hook }).__jmPlayerOwner = hook;
  }

  return {
    isOwner: () => owned,
    start(onOwned) {
      onOwnedCb = onOwned;
      if (started) return;
      started = true;
      round();
      // A newly opened follower needs the owner's whole queue immediately; a
      // position-only frame is not enough to render the deck or the queue drawer.
      window.setTimeout(() => { if (!disposed && !owned) channel?.postMessage({ type: 'snapshot-request' } satisfies Message); }, 220);
      if (!beat) beat = setInterval(round, BEAT_MS);
      // A tab restored from the background must not look dead to the next tab that
      // opens, so every wake-up re-runs the election immediately.
      const wake = () => {
        if (disposed) return;
        round();
        if (!owned) channel?.postMessage({ type: 'snapshot-request' } satisfies Message);
      };
      window.addEventListener('visibilitychange', wake);
      window.addEventListener('focus', wake);
      window.addEventListener('pageshow', wake);
      window.addEventListener('pagehide', stepDown);
      window.addEventListener('beforeunload', stepDown);
      (window as unknown as { __jmWake?: () => void }).__jmWake = wake;
    },
    onLost(handler) {
      lostHandler = handler;
    },
    sendSnapshot(snapshot) {
      lastSnapshot = snapshot;
      channel?.postMessage({ type: 'snapshot', snapshot } satisfies Message);
    },
    sendPosition(position) {
      if (!owned) return;
      channel?.postMessage({ type: 'position', position } satisfies Message);
    },
    onCommand(handler) {
      commandHandler = handler;
    },
    onSnapshot(handler) {
      snapshotHandler = handler;
    },
    send(command) {
      channel?.postMessage({ type: 'cmd', command } satisfies Message);
    },
    claim() {
      // Ask the owner to let go, then take the lock ourselves — jittered, so two
      // tabs pressing play at the same moment cannot both end up owning.
      channel?.postMessage({ type: 'step-down' } satisfies Message);
      try {
        const current = readRecord();
        if (current && current.id !== id) localStorage.removeItem(KEY);
      } catch {
        /* ignore */
      }
      if (claimTimer) clearTimeout(claimTimer);
      claimTimer = setTimeout(() => {
        claimTimer = null;
        if (disposed || owned) return;
        if (publish()) becomeOwner();
      }, CLAIM_MIN_MS + Math.random() * (CLAIM_MAX_MS - CLAIM_MIN_MS));
    },
    hasLiveOwner() {
      const current = readRecord();
      return current != null && Date.now() - current.ts < STALE_MS && current.id !== id;
    },
    dispose() {
      disposed = true;
      if (beat) clearInterval(beat);
      beat = null;
      if (claimTimer) clearTimeout(claimTimer);
      claimTimer = null;
      if (typeof window !== 'undefined') {
        const wake = (window as unknown as { __jmWake?: () => void }).__jmWake;
        if (wake) {
          window.removeEventListener('visibilitychange', wake);
          window.removeEventListener('focus', wake);
          window.removeEventListener('pageshow', wake);
        }
        window.removeEventListener('pagehide', stepDown);
        window.removeEventListener('beforeunload', stepDown);
      }
      channel?.close();
      channel = null;
    },
  };
}
