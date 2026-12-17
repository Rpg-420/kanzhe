'use client';

/**
 * Self-contained player-page state that used to sit inline in the (large) home
 * page. Keeping it here makes the page easier to read without changing any of
 * its behaviour: the lyrics fetch still follows the shared player's current
 * track and the sleep timer still pauses that same player at zero.
 */
import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { parseLrc, type LrcLine } from '@jamiomusic/core';
import { api } from './api';

/** Lyrics for the current track plus the parsed cue list (memoised on raw text). */
export function useLyrics(currentId: string | null): {
  lyrics: string | null;
  setLyrics: Dispatch<SetStateAction<string | null>>;
  parsedLyrics: LrcLine[];
} {
  const [lyrics, setLyrics] = useState<string | null>(null);

  useEffect(() => {
    if (!currentId) { setLyrics(null); return; }
    let cancelled = false;
    setLyrics(null);
    void api.get<{ syncedLyrics: string | null }>(`/tracks/${currentId}/lyrics`)
      .then((res) => { if (!cancelled) setLyrics(res.data?.syncedLyrics ?? null); });
    return () => { cancelled = true; };
  }, [currentId]);

  // LRC parsing is pure but not free; a re-render of the page must not re-parse
  // the same lyrics. Active-line resolution stays in the lyric components so
  // the 4×/second playhead never re-renders the whole page.
  const parsedLyrics = useMemo(() => parseLrc(lyrics), [lyrics]);
  return { lyrics, setLyrics, parsedLyrics };
}

/** Countdown that pauses playback at zero. `onStop` reads live callbacks via a ref. */
export function useSleepTimer(onStop: () => void): {
  sleepMinutes: number;
  setSleepMinutes: Dispatch<SetStateAction<number>>;
  /** Wall-clock deadline (ms) of the running timer, or null. */
  sleepEndsAt: number | null;
} {
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
  const onStopRef = useRef(onStop);
  onStopRef.current = onStop;

  // One timeout per timer instead of a 1 Hz state tick: the whole home view
  // used to re-render every second just to update the countdown label. The
  // label now runs its own `useSleepRemaining` in a leaf component.
  useEffect(() => {
    if (sleepMinutes <= 0) { setSleepEndsAt(null); return; }
    const ms = sleepMinutes * 60_000;
    setSleepEndsAt(Date.now() + ms);
    const id = setTimeout(() => {
      onStopRef.current();
      setSleepMinutes(0);
      setSleepEndsAt(null);
    }, ms);
    return () => clearTimeout(id);
  }, [sleepMinutes]);

  return { sleepMinutes, setSleepMinutes, sleepEndsAt };
}

/** Seconds left until `endsAt`; ticks only inside the component that shows it. */
export function useSleepRemaining(endsAt: number | null): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!endsAt) { setLeft(0); return; }
    const tick = () => setLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [endsAt]);
  return left;
}
