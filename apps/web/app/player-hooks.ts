'use client';

/**
 * Self-contained player-page state that used to sit inline in the (large) home
 * page. Keeping it here makes the page easier to read without changing any of
 * its behaviour: the lyrics fetch still follows the shared player's current
 * track and the sleep timer still pauses that same player at zero.
 */
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { useSleepTimer } from './sleep-timer';

export { useSleepTimer };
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
