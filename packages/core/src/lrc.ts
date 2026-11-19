/**
 * LRC (synchronised lyrics) parsing — shared so every surface renders the same
 * way from the API's `syncedLyrics` string, and so the timestamp math is one
 * tested function instead of a copy in each app.
 *
 * The accepted grammar matches what LRCLIB returns: one or more `[mm:ss(.cc)]`
 * time tags at the head of a line, each applying to the text that follows on
 * that line. Non-timestamp metadata tags (`[ar:…]`, `[ti:…]`, `[al:…]`, `[by:…]`,
 * `[offset:…]`) are ignored. Plain (untagged) lyrics produce no lines here — the
 * caller renders them as-is via `hasSyncedTags`.
 */

export interface LrcLine {
  /** Cue time in seconds. */
  at: number;
  text: string;
}

const TIME_TAG = /\[(\d+):(\d+(?:\.\d+)?)\]/g;

/** True when `raw` carries at least one `[mm:ss…]` timestamp. */
export function hasSyncedTags(raw: string | null | undefined): boolean {
  return !!raw && /\[\d+:\d+/.test(raw);
}

/** Parse an LRC string into time-ordered `{ at, text }` lines. */
export function parseLrc(raw: string | null | undefined): LrcLine[] {
  if (!hasSyncedTags(raw)) return [];
  const out: LrcLine[] = [];
  for (const line of (raw as string).split(/\r?\n/)) {
    const times = [...line.matchAll(TIME_TAG)];
    if (times.length === 0) continue; // metadata-only or blank line
    const text = line
      .replace(/\[[^\]]*\]/g, '')
      .replace(/<\d{1,2}:\d{1,2}(?::\d{1,2})?(?:\.\d+)?>/g, '')
      .trim();
    for (const match of times) out.push({ at: Number(match[1]) * 60 + Number(match[2]), text });
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Index of the line that is currently audible — the last cue at or before
 * `position` (plus a small lead so a line lights up fractionally early). -1
 * before the first cue. Assumes `lines` is time-ordered (as `parseLrc` returns).
 */
export function activeLrcIndex(lines: LrcLine[], position: number, lead = 0.25): number {
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].at <= position + lead) idx = i;
    else break;
  }
  return idx;
}
