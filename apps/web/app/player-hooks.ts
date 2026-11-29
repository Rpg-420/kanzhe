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
  sleepLeft: number;
} {
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepLeft, setSleepLeft] = useState(0);
  const onStopRef = useRef(onStop);
  onStopRef.current = onStop;

  useEffect(() => {
    if (sleepMinutes <= 0) { setSleepLeft(0); return; }
    setSleepLeft(sleepMinutes * 60);
    const id = setInterval(() => {
      setSleepLeft((left) => {
        if (left <= 1) {
          clearInterval(id);
          onStopRef.current();
          setSleepMinutes(0);
          return 0;
        }
        return left - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [sleepMinutes]);

  return { sleepMinutes, setSleepMinutes, sleepLeft };
}
