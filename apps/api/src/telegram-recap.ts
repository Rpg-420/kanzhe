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

/** The recap calendar is Tehran's wall clock, matching the listener's month. */
export const RECAP_TIME_ZONE = 'Asia/Tehran';

export interface ZonedClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = zoneFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    zoneFormatters.set(timeZone, fmt);
  }
  return fmt;
}

/** Wall-clock parts of one instant in a zone (default Tehran). */
export function zonedParts(date: Date, timeZone = RECAP_TIME_ZONE): ZonedClock {
  const parts: Record<string, number> = {};
  for (const part of zoneFormatter(timeZone).formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 1970,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/**
 * The UTC instant of local midnight for one calendar date in a zone. Iterating
 * twice settles the zone offset, including historical DST in the zone.
 */
export function zonedMidnight(
  year: number,
  month: number,
  day: number,
  timeZone = RECAP_TIME_ZONE,
): Date {
  const target = Date.UTC(year, month - 1, day);
  let ts = target;
  for (let i = 0; i < 3; i += 1) {
    const p = zonedParts(new Date(ts), timeZone);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const offset = wall - ts;
    const next = target - offset;
    if (next === ts) break;
    ts = next;
  }
  return new Date(ts);
}

export interface RecapMonthWindow {
  /** `YYYY-MM` in the recap zone. */
  month: string;
  /** First instant of the month (local midnight). */
  start: Date;
  /** First instant of the next month (exclusive). */
  end: Date;
}

/** Half-open calendar-month window for a `YYYY-MM` key, on the Tehran clock. */
export function monthWindow(monthKeyValue: string, timeZone = RECAP_TIME_ZONE): RecapMonthWindow | null {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKeyValue ?? '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12 || year < 2000 || year > 2200) return null;
  return {
    month: `${match[1]}-${match[2]}`,
    start: zonedMidnight(year, month, 1, timeZone),
    end: zonedMidnight(year, month + 1, 1, timeZone),
  };
}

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
  /** `YYYY-MM` in the recap zone (Tehran) — the grouping key and dedupe key. */
  key: string;
  year: number;
  /** 1-12, in the recap zone. */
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
  /** Explicit `YYYY-MM` key (wins over `month`; same Tehran calendar). */
  monthKey?: string;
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
 * Tehran-calendar month key so a play just after local midnight on the 1st
 * belongs to the new month, matching `recapMonthWindow` / `monthWindow`.
 * Invalid dates produce an empty key and are skipped by callers.
 */
export function yearMonthKey(value: RecapDate): string {
  const date = dateOf(value);
  if (!date) return '';
  const parts = zonedParts(date, RECAP_TIME_ZONE);
  return `${parts.year}-${String(parts.month).padStart(2, '0')}`;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Aggregate one Tehran-calendar month of play events into a ranked recap, or
 * `null` when there were no valid plays in that month (so a scheduler can skip
 * sending).
 */
export function buildMonthlyRecap(
  events: readonly RecapEvent[],
  options: BuildRecapOptions = {},
): MonthlyRecap | null {
  let key: string;
  if (options.monthKey !== undefined) {
    const win = monthWindow(options.monthKey);
    if (!win) return null;
    key = win.month;
  } else {
    const month = dateOf(options.month ?? new Date());
    if (!month) return null;
    key = yearMonthKey(month);
    if (!key) return null;
  }
  const [recapYear, recapMonth] = key.split('-').map(Number) as [number, number];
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
    year: recapYear,
    month: recapMonth,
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
