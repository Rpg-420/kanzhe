/**
 * Monthly listening recap — pure builders over PlayEvent rows.
 *
 * Everything in this module is a function of its arguments: no clock reads
 * beyond an injectable `month`, no database, no Telegram I/O. The API's job is
 * only to fetch the plays + track metadata, hand them to `buildMonthlyRecap`,
 * and pass the result to `formatRecapMessage` (which the scheduler the parent
 * owns will send). Keeping the two apart makes the ranking rules and the
 * Persian wording independently testable.
 *
 * PlayEvent itself carries only `trackId`, `playedAt` and `userId`, so display
 * metadata arrives either denormalized on the row (a Prisma `include`) or via a
 * `trackId -> meta` lookup. Event fields win; the lookup is the fallback; a
 * missing title falls back to the id and a missing artist is simply uncounted.
 */

export type RecapDate = Date | string | number;

/** The only PlayEvent fields the recap needs (extra columns are ignored). */
export interface RecapEvent {
  trackId: string;
  playedAt: RecapDate;
  title?: string | null;
  artistName?: string | null;
  durationSeconds?: number | null;
}

/** Display metadata for a track, used when the event itself does not carry it. */
export interface RecapTrackMeta {
  title: string;
  artistName: string;
  durationSeconds?: number;
}

export type RecapTrackLookup = Record<string, RecapTrackMeta>;

export interface TopTrack {
  trackId: string;
  title: string;
  artistName: string;
  plays: number;
}

export interface TopArtist {
  artistName: string;
  plays: number;
  /** Distinct tracks heard by this artist in the month. */
  tracks: number;
}

export interface MonthlyRecap {
  /** `YYYY-MM` (UTC) — the grouping key and the scheduler's idempotency key. */
  key: string;
  year: number;
  /** 1-12, UTC. */
  month: number;
  totalPlays: number;
  distinctTracks: number;
  distinctArtists: number;
  listeningSeconds: number;
  topTracks: TopTrack[];
  topArtists: TopArtist[];
}

export interface BuildRecapOptions {
  /** Month to report; defaults to the current month. */
  month?: RecapDate;
  tracks?: RecapTrackLookup;
  /** Rows per top list (default 5, clamped to >= 0). */
  limit?: number;
}

const DEFAULT_LIMIT = 5;
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** Persian (Eastern Arabic) digits — the whole message uses these, never ASCII. */
export function fa(value: number | string): string {
  return String(value).replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)]);
}

/** Parse a Date / ISO string / epoch ms into a valid Date, or null. */
function dateOf(value: RecapDate): Date | null {
  let parsed: Date;
  try {
    parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  } catch {
    return null;
  }
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

/**
 * UTC month key so a listener in Tehran and one in London group a play into the
 * same bucket. Invalid dates produce an empty key and are skipped by callers.
 */
export function yearMonthKey(value: RecapDate): string {
  const date = dateOf(value);
  if (!date) return '';
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Aggregate one UTC month of play events into a ranked recap, or `null` when
 * there were no valid plays in that month (so a scheduler can skip sending).
 */
export function buildMonthlyRecap(
  events: readonly RecapEvent[],
  options: BuildRecapOptions = {},
): MonthlyRecap | null {
  const month = dateOf(options.month ?? new Date());
  if (!month) return null;
  const key = yearMonthKey(month);
  const limitRaw = options.limit;
  const limit = Math.max(0, Math.floor(Number.isFinite(limitRaw) ? Number(limitRaw) : DEFAULT_LIMIT));
  const lookup = options.tracks ?? {};

  interface TrackAgg {
    trackId: string;
    title: string;
    artistName: string;
    plays: number;
  }
  const byTrack = new Map<string, TrackAgg>();
  const byArtist = new Map<string, { artistName: string; plays: number; tracks: Set<string> }>();
  let totalPlays = 0;
  let listeningSeconds = 0;

  for (const event of events) {
    if (!event || typeof event.trackId !== 'string' || !event.trackId) continue;
    const playedAt = dateOf(event.playedAt);
    if (!playedAt || yearMonthKey(playedAt) !== key) continue;

    const meta = lookup[event.trackId];
    const title = (typeof event.title === 'string' && event.title ? event.title : meta?.title) || event.trackId;
    const artistName = (typeof event.artistName === 'string' && event.artistName ? event.artistName : meta?.artistName) ?? '';
    const seconds = event.durationSeconds ?? meta?.durationSeconds;
    const duration = Number.isFinite(seconds) && Number(seconds) > 0 ? Math.floor(Number(seconds)) : 0;

    totalPlays += 1;
    listeningSeconds += duration;

    let track = byTrack.get(event.trackId);
    if (!track) {
      track = { trackId: event.trackId, title, artistName, plays: 0 };
      byTrack.set(event.trackId, track);
    }
    track.plays += 1;

    if (artistName) {
      let artist = byArtist.get(artistName);
      if (!artist) {
        artist = { artistName, plays: 0, tracks: new Set<string>() };
        byArtist.set(artistName, artist);
      }
      artist.plays += 1;
      artist.tracks.add(event.trackId);
    }
  }

  if (totalPlays === 0) return null;

  const topTracks: TopTrack[] = [...byTrack.values()]
    .sort((a, b) => b.plays - a.plays || byText(a.title, b.title) || byText(a.trackId, b.trackId))
    .slice(0, limit)
    .map(({ trackId, title, artistName, plays }) => ({ trackId, title, artistName, plays }));

  const topArtists: TopArtist[] = [...byArtist.values()]
    .sort((a, b) => b.plays - a.plays || byText(a.artistName, b.artistName))
    .slice(0, limit)
    .map(({ artistName, plays, tracks }) => ({ artistName, plays, tracks: tracks.size }));

  return {
    key,
    year: month.getUTCFullYear(),
    month: month.getUTCMonth() + 1,
    totalPlays,
    distinctTracks: byTrack.size,
    distinctArtists: byArtist.size,
    listeningSeconds,
    topTracks,
    topArtists,
  };
}

/** Solar-Hijri year label for a UTC Gregorian month (Tehran calendar). */
const persianYear = new Intl.DateTimeFormat('en-US-u-ca-persian', { timeZone: 'UTC', year: 'numeric' });
function jalaliYearLabel(year: number, month: number): string {
  const raw = persianYear.format(new Date(Date.UTC(year, month - 1, 15))).replace(/\D/g, '');
  return fa(raw || year);
}

/** A compact, right-to-left-friendly Telegram message for one monthly recap. */
export function formatRecapMessage(recap: MonthlyRecap): string {
  const lines: string[] = [
    `🎧 خلاصهٔ شنیدن — ${jalaliYearLabel(recap.year, recap.month)}/${fa(String(recap.month).padStart(2, '0'))}`,
    `🔢 کل پخش: ${fa(recap.totalPlays)}`,
    `🎼 آهنگها: ${fa(recap.distinctTracks)} · هنرمندان: ${fa(recap.distinctArtists)}`,
  ];
  if (recap.listeningSeconds > 0) {
    lines.push(`⏱️ زمان شنیدن: ${fa(Math.round(recap.listeningSeconds / 60))} دقیقه`);
  }
  if (recap.topTracks.length > 0) {
    lines.push('', '🏆 برترین آهنگها:');
    recap.topTracks.forEach((track, i) => {
      const artist = track.artistName ? ` — ${track.artistName}` : '';
      lines.push(`${fa(i + 1)}. ${track.title}${artist} (${fa(track.plays)} بار)`);
    });
  }
  if (recap.topArtists.length > 0) {
    lines.push('', '🎤 برترین هنرمندان:');
    recap.topArtists.forEach((artist, i) => {
      lines.push(`${fa(i + 1)}. ${artist.artistName} (${fa(artist.plays)} بار)`);
    });
  }
  return lines.join('\n');
}
