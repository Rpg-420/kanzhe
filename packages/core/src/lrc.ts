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

export interface LrcWord {
  /** Word start in seconds. */
  at: number;
  /** Word end in seconds (next word tag, or a short tail estimate). */
  until: number;
  text: string;
}

export interface LrcLine {
  /** Cue time in seconds. */
  at: number;
  text: string;
  /** Word-level timings when the LRC uses Apple/QQ-style `<mm:ss.cc>` tags. */
  words?: LrcWord[];
}

const TIME_TAG = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
// Word tags are stripped from the plain text today; keep them for karaoke mode.
const WORD_TAG = /<(\d{1,2}):(\d{1,2}(?:\.\d+)?)>/g;
const ANY_BRACKET = /\[[^\]]*\]/g;

/** At least one letter or digit — what makes a cue an actual lyric. */
const LYRIC_TEXT = /[\p{L}\p{N}]/u;

function tagSeconds(match: RegExpMatchArray): number {
  return Number(match[1]) * 60 + Number(match[2]);
}

/** True when an LRC carries word-level `<mm:ss.cc>` cues. */
export function hasWordTags(raw: string | null | undefined): boolean {
  return !!raw && /<\d{1,2}:\d{1,2}(?:\.\d+)?>/.test(raw);
}

/**
 * Turn `<00:12.00>hello<00:12.50> world` into timed words. The last word gets
 * a short estimated tail since there is no following tag to bound it.
 */
export function parseWordTags(payload: string): LrcWord[] {
  const tags = [...payload.matchAll(WORD_TAG)];
  const entries = tags.map((tag, i) => {
    const start = (tag.index ?? 0) + tag[0].length;
    const end = i + 1 < tags.length ? tags[i + 1].index ?? payload.length : payload.length;
    return { text: payload.slice(start, end).replace(ANY_BRACKET, '').trim(), at: tagSeconds(tag) };
  }).filter((entry) => entry.text.length > 0);
  return entries.map((entry, i) => {
    const estimate = Math.max(0.3, Math.min(1.5, entry.text.length * 0.12));
    const until = i + 1 < entries.length ? entries[i + 1].at : entry.at + estimate;
    return { text: entry.text, at: entry.at, until: Math.max(until, entry.at + 0.05) };
  });
}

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
    const payload = line.replace(TIME_TAG, '');
    const words = parseWordTags(payload);
    const text = payload
      .replace(WORD_TAG, '')
      .replace(ANY_BRACKET, '')
      .trim();
    // A cue with no letter or digit in it is a file artefact (a stray "}" or a
    // lone dash), not a lyric: there is nothing to sing and nothing to show.
    if (!LYRIC_TEXT.test(text)) continue;
    for (const match of times) {
      out.push(words.length
        ? { at: tagSeconds(match), text, words }
        : { at: tagSeconds(match), text });
    }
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

/**
 * Index of the word highlighted right now inside one timed line, or -1 when
 * the line has no word cues or the position is outside them.
 */
export function activeLrcWord(line: LrcLine | undefined, position: number): number {
  if (!line?.words?.length) return -1;
  for (let i = 0; i < line.words.length; i += 1) {
    const word = line.words[i];
    if (position >= word.at && position < word.until) return i;
  }
  return -1;
}
