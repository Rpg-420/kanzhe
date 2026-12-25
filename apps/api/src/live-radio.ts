/**
 * 24/7 Virtual Live Radio Stations & Listener Taste DNA Dashboard.
 *
 * Uses deterministic server-clock offset math over station tracklists so every
 * listener on web and mobile hears the exact same live track and second
 * without requiring continuous server-side audio transcoding.
 */
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import { dayKey } from './metrics-detail';
import { publicTrack, TRACK_PUBLIC_SELECT } from './lib';
import { userFromRequest } from './auth';

/**
 * Curation rules for one station arm. Every field inside an arm is ANDed; a
 * track matches the station when it matches at least one arm. Matching is on
 * real columns (source, genre, artist) instead of a loose regex over the title:
 * the old `/pop|شب|باران|pian/` pattern matched «Bill Evans Trio» and played jazz
 * on the Persian-pop station.
 */
export interface StationArm {
  /** Exact `Track.source` values (matched case-insensitively in JS). */
  sources?: string[];
  /** Exact `Track.genre` values. */
  genres?: string[];
  /** Exact `Track.artistName` values. */
  artists?: string[];
  /** Artist names that must never enter the pool through this arm. */
  excludeArtists?: string[];
  /** Optional title filter, applied in JS only (Postgres would need a regex scan). */
  title?: RegExp;
  excludeTitle?: RegExp;
}

export type StationDaypart = 'morning' | 'afternoon' | 'evening' | 'night';

export interface LiveRadioStationDef {
  slug: string;
  nameFa: string;
  nameEn: string;
  subtitleFa: string;
  subtitleEn: string;
  color: string;
  /** Short mood/language chips the radio page filters by. */
  tagsFa: string[];
  tagsEn: string[];
  /** Tehran dayparts where this station is the “پیشنهاد الان”. */
  dayparts: StationDaypart[];
  arms: StationArm[];
  /** Maximum tracks kept per artist while a pool is filled. */
  perArtist: number;
  /** Stable hash seed: changing it reshuffles the station, nothing else. */
  seed: number;
}

/* ── Curated artist/genre vocabularies ─────────────────────────────────────
 * The archive is 97% untagged and 89% APARAT (classical, jazz, film scores,
 * international pop). These lists were taken from the live catalogue's own
 * metadata (source + artist + the genre column AUDIUS imports fill) so each
 * station draws from content that really belongs to it.
 * ------------------------------------------------------------------------ */

const PERSIAN_SMALL_SOURCES = [
  'tehranmusic', 'mifamusic', 'irmusic', 'sahandmusic', 'nex1music', 'MIFAMUSIC', 'TEHRANMUSIC',
];

const PERSIAN_RAP_ARTISTS = [
  'Amir Tataloo', 'TM Bax', 'Gdaal', 'Behzad Leito', 'Erfan', 'Mehdi Yaghmaei', 'Putak', 'Shayea',
  'Chvrsi', 'Koorosh', 'Embeelen', 'Gheysar', 'Sasy', 'Sepehr Khalse', 'Poobon', 'Ho3ein', 'Pishro',
  'Yas', 'Shaye', 'Jarshaa', 'Hiphop', 'Khalse', 'Hamed Slash', 'Hosein Tavakoli',
];

const PERSIAN_TRADITIONAL_ARTISTS = [
  'Salar Aghili', 'Ahmad Pejman', 'Alireza Ghorbani', 'Alireza Eftekhari', 'Homayoun Shajarian',
  'Majid Entezami', 'Mohammad Esfahani', 'Shahram Nazeri', 'Fariborz Lachini', 'Peyman Yazdanian',
  'Nasser Cheshmazar', 'Mohammad Reza Aligholi', 'Masoud Saeedi',
];

const PERSIAN_OLDIES_ARTISTS = [
  'Dariush', 'Ebi', 'Googoosh', 'Moein', 'Hayedeh', 'Sattar', 'Shahram Shabpareh', 'Fereydoun',
  'Mansour', 'Andy', 'Shohreh', 'Shahram Solati', 'Nooshafarin', 'Iraj', 'Jamshid', 'Leila Forouhar',
  'Martik', 'Fataneh', 'Pyruz', 'Siavash Ghomayshi', 'Bijan Mortazavi', 'Helen', 'Ragheb',
  'Shahram Shokoohi', 'Mahasti', 'Viguen', 'Sandy', 'Satin', 'Shamaizadeh',
];

const CHILL_AUDIUS_GENRES = [
  'Ambient', 'Lo-Fi', 'Classical', 'Jazz', 'Experimental', 'Soundtrack', 'Piano',
];

const CHILL_APARAT_ARTISTS = [
  // Classical / neoclassical
  'Johann Sebastian Bach', 'Frederic Chopin', 'Wolfgang Amadeus Mozart', 'Ludovico Einaudi',
  'Max Richter', 'Johann Johannsson', 'Alexander Borodin', 'Claude Debussy', 'Erik Satie',
  // Film score
  'Hans Zimmer', 'Lorne Balfe', 'John Debney', 'Mychael Danna', 'Fernando Velazquez',
  'Ennio Morricone', 'London Music Works', 'John Paesano', 'Steve Jablonsky',
  // Jazz / lounge
  'Bill Evans', 'Bill Evans Trio', 'Oscar Peterson', 'Miles Davis', 'Chet Baker', 'Stan Getz',
  'Louis Armstrong', 'Ella Fitzgerald', 'Nat King Cole', 'Frank Sinatra', 'Peggy Lee',
  'Dizzy Gillespie', 'Sonny Stitt', 'Art Pepper', 'The Modern Jazz Quartet', 'Charlie Parker',
  'John Coltrane', 'Sonny Rollins', 'Thelonious Monk', 'Dexter Gordon', 'Keith Jarrett',
  'Herbie Mann', 'Stanley Turrentine', 'Freddie Hubbard', 'Ben Webster', 'Etta James', 'Etta Jones',
  'Antonio Carlos Jobim', 'Wes Montgomery', 'Nina Simone', 'Ray Charles',
  // Persian instrumental
  'Fariborz Lachini', 'Peyman Yazdanian',
];

const PARTY_AUDIUS_GENRES = [
  'Electronic', 'House', 'Deep House', 'Techno', 'Dubstep', 'Drum & Bass', 'Trap', 'Funk', 'Disco',
  'Electro', 'Trance', 'Hardstyle', 'Bass', 'Dancehall', 'Latin',
];

const PARTY_APARAT_ARTISTS = [
  'Armin van Buuren', 'David Guetta', 'Mauro Picotto', 'Tiësto', 'Diplo', 'Pet Shop Boys',
  'Kylie Minogue', 'Depeche Mode', 'Prince', 'Cher', 'Lady Gaga', 'Pitbull', 'Sean Paul', 'Shaggy',
  'Amr Diab', 'Sezen Aksu', 'Michael Jackson', 'Madonna', 'Rihanna', 'Beyonce', 'Bruno Mars',
  'The Weeknd', 'Maroon 5', 'ABBA',
];

const HIPHOP_AUDIUS_GENRES = ['Hip-Hop/Rap', 'Trap', 'Dubstep', 'Drum & Bass', 'Bass'];

const HIPHOP_APARAT_ARTISTS = [
  'Gucci Mane', 'Snoop Dogg', 'E-40', 'Wiz Khalifa', 'Lil Wayne', 'The Game', 'MC PR', 'Soulja Boy',
  'French Montana', 'Tory Lanez', 'Young Thug', 'Juicy J', 'Jeezy', 'Future', 'MF DOOM', 'Kodak Black',
  'B.o.B', 'Rick Ross', 'Lil Durk', 'Ghostface Killah', 'Slum Village', 'Busta Rhymes', 'Drake',
  'Method Man', 'Eminem', 'Nicki Minaj', 'Kendrick Lamar', 'J. Cole', '50 Cent', '21 Savage',
  'Post Malone', 'Dr. Dre', 'Migos', 'The Alchemist',
];

const ROAD_AUDIUS_GENRES = ['Folk', 'Country', 'World', 'Reggae', 'Blues', 'Rock', 'Alternative'];

const ROAD_APARAT_ARTISTS = [
  'Bob Dylan', 'Elvis Presley', 'B.B. King', 'The Who', 'U2', 'R.E.M.', 'The Monkees', 'Frank Sinatra',
  'Nat King Cole', 'Ray Charles', 'Johnny Cash', 'Neil Young', 'Bruce Springsteen', 'Eagles',
  'The Beatles', 'Pink Floyd', 'Led Zeppelin', 'Eric Clapton', 'Van Morrison', 'Simon & Garfunkel',
  'Leonard Cohen', 'ABBA', 'Fairuz', 'Ibrahim Tatlises',
];

export const LIVE_RADIO_STATIONS: LiveRadioStationDef[] = [
  {
    slug: 'persian-pop',
    nameFa: 'رادیو پاپ فارسی ۲۴/۷',
    nameEn: 'Persian Pop 24/7',
    subtitleFa: 'برترین آثار پاپ ایرانی بدون وقفه',
    subtitleEn: 'Non-stop Persian pop hits',
    color: '#1db9a3',
    tagsFa: ['فارسی', 'پاپ', 'پرانرژی'],
    tagsEn: ['Persian', 'Pop', 'Upbeat'],
    dayparts: ['morning', 'afternoon', 'evening'],
    perArtist: 3,
    seed: 11,
    arms: [
      {
        // Every radiojavan row is Iranian music; the excluded artists are rap,
        // traditional and oldies, which belong to their own stations.
        sources: ['radiojavan'],
        excludeArtists: [
          ...PERSIAN_RAP_ARTISTS, ...PERSIAN_TRADITIONAL_ARTISTS, ...PERSIAN_OLDIES_ARTISTS,
        ],
        excludeTitle: /\b(?:remix|dubstep|trap)\b/i,
      },
    ],
  },
  {
    slug: 'hiphop-night',
    nameFa: 'رادیو رپ و هیپ‌هاپ',
    nameEn: 'Hip-Hop & Rap Night',
    subtitleFa: 'بیت‌های سنگین و رپ فارسی و جهانی',
    subtitleEn: 'Heavy beats & rap anthems',
    color: '#e8a33d',
    tagsFa: ['فارسی', 'رپ', 'هیپ‌هاپ', 'پرانرژی'],
    tagsEn: ['Persian', 'Rap', 'Hip-Hop', 'High energy'],
    dayparts: ['evening', 'night'],
    perArtist: 3,
    seed: 23,
    arms: [
      { sources: ['radiojavan'], artists: PERSIAN_RAP_ARTISTS },
      { sources: ['AUDIUS'], genres: HIPHOP_AUDIUS_GENRES },
      { sources: ['APARAT'], artists: HIPHOP_APARAT_ARTISTS },
    ],
  },
  {
    slug: 'chill-lofi',
    nameFa: 'رادیو آرامش و تمرکز',
    nameEn: 'Chill & Lo-Fi Focus',
    subtitleFa: 'موزیک ملایم برای مطالعه، کار و آرامش',
    subtitleEn: 'Calm instrumentals & ambient vibes',
    color: '#6366f1',
    tagsFa: ['بی‌کلام', 'آرام', 'تمرکز'],
    tagsEn: ['Instrumental', 'Calm', 'Focus'],
    dayparts: ['morning', 'afternoon', 'night'],
    perArtist: 2,
    seed: 37,
    arms: [
      { sources: ['AUDIUS'], genres: CHILL_AUDIUS_GENRES },
      { sources: ['APARAT'], artists: CHILL_APARAT_ARTISTS },
    ],
  },
  {
    slug: 'road-nostalgia',
    nameFa: 'رادیو جاده و نوستالژی',
    nameEn: 'Road & Nostalgia',
    subtitleFa: 'خاطره‌انگیزها و همسفرهای جاده',
    subtitleEn: 'Timeless classics for the open road',
    color: '#ec4899',
    tagsFa: ['فارسی', 'نوستالژی', 'قدیمی', 'جاده'],
    tagsEn: ['Persian', 'Nostalgia', 'Classics', 'Road'],
    dayparts: ['afternoon', 'evening'],
    perArtist: 3,
    seed: 41,
    arms: [
      { sources: ['radiojavan'], artists: PERSIAN_OLDIES_ARTISTS },
      { sources: PERSIAN_SMALL_SOURCES },
      { sources: ['APARAT'], artists: ROAD_APARAT_ARTISTS },
      { sources: ['AUDIUS'], genres: ROAD_AUDIUS_GENRES },
    ],
  },
  {
    slug: 'party-dance',
    nameFa: 'رادیو مهمانی و انرژی',
    nameEn: 'Party & Dance 24/7',
    subtitleFa: 'ریتم‌های پرانرژی و شاد برای دورهمی',
    subtitleEn: 'High-energy dance & party mixes',
    color: '#f97316',
    tagsFa: ['مهمانی', 'پرانرژی', 'الکترونیک'],
    tagsEn: ['Party', 'High energy', 'Electronic'],
    dayparts: ['evening', 'night'],
    perArtist: 3,
    seed: 53,
    arms: [
      { sources: ['AUDIUS'], genres: PARTY_AUDIUS_GENRES },
      { sources: ['APARAT'], artists: PARTY_APARAT_ARTISTS },
      { sources: ['radiojavan'], title: /\b(?:remix|dance|party)\b/i, excludeTitle: /\b(?:slowed|reverb)\b/i },
    ],
  },
];

/** Milliseconds each station is shifted from the shared clock. */
const PHASE_STEP_MS = 1_734_000;
/** Rows pulled from the database before the JS pool builder ranks them. */
const STATION_QUERY_CAP = 2400;
/** Tracks in a station pool (~15 hours of listening). */
export const STATION_POOL_SIZE = 240;
/**
 * Tracks sent in the detailed queue payload. The full rotated pool is sent (not
 * a slice): the listener's queue then covers the station's whole cycle, so the
 * player's repeat-at-end loops onto the same track the live timeline reaches,
 * instead of jumping back to the tune-in song after a few hours. This payload
 * is only fetched when someone actually presses play; the station list stays a
 * few kilobytes.
 */
export const STATION_QUEUE_RETURN = STATION_POOL_SIZE;
const POOL_TTL_MS = 10 * 60 * 1000;

/**
 * Rows a station must never play. Imported titles are sometimes the source page's
 * own caption ("دانلود ریمیکس …") and some rows carry a genre in `artistName`
 * ("rock"), which reads on the radio card as a track by an artist named "rock".
 */
// Unicode-aware boundary: JS `\b` treats Persian letters as non-word chars, so
// «دانلود ریمیکس …» slipped through the old ASCII word-boundary pattern.
const JUNK_TITLE = /^\s*(?:دانلود|download|dl)(?:\s|$)|https?:\/\/|\.(?:mp3|m4a|wav)\s*$/i;
const GENRE_AS_ARTIST = new Set([
  'rock', 'pop', 'rap', 'hip hop', 'hiphop', 'hip-hop', 'remix', 'mix', 'music', 'dance', 'edm',
  'سنتی', 'پاپ', 'رپ', 'میکس', 'ریمیکس', 'موسیقی', 'آهنگ', 'ترانه',
]);

export function isUnairableTrack(track: { title: string; artistName: string }): boolean {
  const title = (track.title ?? '').trim();
  const artist = (track.artistName ?? '').trim().toLowerCase();
  if (!title || !artist) return true;
  if (JUNK_TITLE.test(title)) return true;
  if (GENRE_AS_ARTIST.has(artist)) return true;
  // A title that is just a filename or a URL fragment is a failed import too.
  if (/^[a-z0-9._-]{1,40}$/i.test(title) && !/[آ-ی]/.test(title) && title.length < 4) return true;
  return false;
}

export function computeLiveStationSlot<T extends { duration: number }>(
  tracks: T[],
  nowMs = Date.now(),
): {
  currentIndex: number;
  currentTrack: T | null;
  elapsedSeconds: number;
  upNext: T[];
} {
  if (tracks.length === 0) {
    return { currentIndex: -1, currentTrack: null, elapsedSeconds: 0, upNext: [] };
  }
  const durations = tracks.map((t) => (t.duration > 30 ? t.duration : 210));
  const totalSec = durations.reduce((sum, d) => sum + d, 0);
  const clockSec = Math.floor(nowMs / 1000) % totalSec;

  let acc = 0;
  let idx = 0;
  let elapsed = 0;
  for (let i = 0; i < durations.length; i += 1) {
    const d = durations[i]!;
    if (clockSec < acc + d) {
      idx = i;
      elapsed = clockSec - acc;
      break;
    }
    acc += d;
  }

  const upNext: T[] = [];
  for (let offset = 1; offset <= Math.min(3, tracks.length - 1); offset += 1) {
    upNext.push(tracks[(idx + offset) % tracks.length]!);
  }

  return {
    currentIndex: idx,
    currentTrack: tracks[idx] ?? null,
    elapsedSeconds: elapsed,
    upNext,
  };
}

/* ── Pool engine ────────────────────────────────────────────────────────── */

export interface StationCandidate {
  id: string;
  title: string;
  artistName: string;
  genre?: string | null;
  albumTitle?: string | null;
  source: string;
  duration: number;
  coverUrl?: string | null;
}

const STATION_SELECT = {
  ...TRACK_PUBLIC_SELECT,
  id: true,
  title: true,
  artistName: true,
  genre: true,
  albumTitle: true,
  source: true,
  duration: true,
  coverUrl: true,
} as const;

type StationRow = Prisma.TrackGetPayload<{ select: typeof STATION_SELECT }>;

function normKey(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normSource(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * Folds a title to the song it names, so «Elsa - Remastered Stereo 2025 / Take 4»
 * and «Elsa … Take 6» become one row instead of two consecutive radio plays.
 */
export function normalizeTrackTitle(title: string): string {
  return String(title ?? '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\s*[-–—/]\s*(?:take|alternate|remaster(?:ed)?|live|version|edit|mix)\b.*$/i, ' ')
    .replace(/\s+(?:take|remaster(?:ed)?)\s*\d+\b.*$/i, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function matchesArm(arm: StationArm, track: StationCandidate): boolean {
  const source = normSource(track.source);
  const artist = normKey(track.artistName);
  if (arm.sources && !arm.sources.some((s) => normSource(s) === source)) return false;
  if (arm.genres && !arm.genres.some((g) => normKey(g) === normKey(track.genre))) return false;
  if (arm.artists && !arm.artists.some((a) => normKey(a) === artist)) return false;
  if (arm.excludeArtists && arm.excludeArtists.some((a) => normKey(a) === artist)) return false;
  if (arm.excludeTitle && arm.excludeTitle.test(track.title)) return false;
  if (arm.title && !arm.title.test(track.title)) return false;
  return true;
}

/** A track belongs to a station when it matches at least one curated arm. */
export function trackMatchesStation(def: LiveRadioStationDef, track: StationCandidate): boolean {
  return def.arms.some((arm) => matchesArm(arm, track));
}

/** FNV-1a: deterministic, dependency-free ranking so pool order is reproducible. */
function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Pure station pool builder. Given candidates, it:
 *   1. drops unplayable rows and anything outside the station's own arms;
 *   2. orders by a hash of `seed:id` (stable across requests and restarts);
 *   3. removes duplicate versions of the same song by the same artist;
 *   4. caps how many tracks one artist can occupy, relaxing only if the pool
 *      would otherwise stay too small.
 * Unrelated rows are never used as a fallback: an empty station is better than
 * a Persian pop station playing Bill Evans.
 */
export function selectStationPool<T extends StationCandidate>(
  candidates: T[],
  def: LiveRadioStationDef,
  limit = STATION_POOL_SIZE,
): T[] {
  const matched: Array<{ track: T; rank: number }> = [];
  for (const track of candidates) {
    if (isUnairableTrack(track)) continue;
    if (!trackMatchesStation(def, track)) continue;
    matched.push({ track, rank: hash32(`${def.seed}:${track.id}`) });
  }
  matched.sort((a, b) => a.rank - b.rank || a.track.id.localeCompare(b.track.id));

  const out: T[] = [];
  const seen = new Set<string>();
  const artistCounts = new Map<string, number>();
  const passes = [def.perArtist, Math.max(def.perArtist * 3, 8), Number.POSITIVE_INFINITY];
  for (const cap of passes) {
    if (out.length >= limit) break;
    for (const { track } of matched) {
      if (out.length >= limit) break;
      const artist = normKey(track.artistName);
      const title = normalizeTrackTitle(track.title) || normKey(track.title);
      const key = `${artist}|${title}`;
      if (seen.has(key)) continue;
      if ((artistCounts.get(artist) ?? 0) >= cap) continue;
      seen.add(key);
      artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + 1);
      out.push(track);
    }
  }
  return out;
}

function armWhere(arm: StationArm): Prisma.TrackWhereInput | null {
  const and: Prisma.TrackWhereInput[] = [];
  if (arm.sources?.length) and.push({ source: { in: arm.sources } });
  if (arm.genres?.length) and.push({ genre: { in: arm.genres } });
  if (arm.artists?.length) and.push({ artistName: { in: arm.artists } });
  if (and.length === 0) return null;
  return and.length === 1 ? and[0]! : { AND: and };
}

const poolCache = new Map<string, { pool: StationRow[]; builtAt: number }>();
const poolBuilds = new Map<string, Promise<StationRow[]>>();

/** Test/ops helper: forget cached pools so the next request re-reads the DB. */
export function clearRadioPoolCache(): void {
  poolCache.clear();
  poolBuilds.clear();
}

async function getStationPool(def: LiveRadioStationDef): Promise<StationRow[]> {
  const now = Date.now();
  const hit = poolCache.get(def.slug);
  if (hit && now - hit.builtAt < POOL_TTL_MS) return hit.pool;

  const inflight = poolBuilds.get(def.slug);
  if (inflight) return inflight;

  const build = (async () => {
    const armWheres = def.arms.map(armWhere).filter((w): w is Prisma.TrackWhereInput => w !== null);
    if (armWheres.length === 0) return [];
    const rows = await prisma.track.findMany({
      where: { hasMeasuredStream: true, hiddenFromPublic: false, OR: armWheres },
      select: STATION_SELECT,
      orderBy: { id: 'asc' },
      take: STATION_QUERY_CAP,
    });
    const pool = selectStationPool(rows, def, STATION_POOL_SIZE);
    if (pool.length > 0) poolCache.set(def.slug, { pool, builtAt: Date.now() });
    return pool;
  })();

  poolBuilds.set(def.slug, build);
  try {
    return await build;
  } finally {
    poolBuilds.delete(def.slug);
  }
}

function slotFor(def: LiveRadioStationDef, pool: StationRow[], index: number, nowMs: number) {
  // A per-station phase shift: every listener of a station still hears the same
  // second, but the five stations do not all play the same track at once.
  return computeLiveStationSlot(pool, nowMs + index * PHASE_STEP_MS);
}

function stationView(def: LiveRadioStationDef, pool: StationRow[], index: number, nowMs: number) {
  const slot = slotFor(def, pool, index, nowMs);
  return {
    slug: def.slug,
    nameFa: def.nameFa,
    nameEn: def.nameEn,
    subtitleFa: def.subtitleFa,
    subtitleEn: def.subtitleEn,
    color: def.color,
    tagsFa: def.tagsFa,
    tagsEn: def.tagsEn,
    dayparts: def.dayparts,
    trackCount: pool.length,
    listeners: countListeners(def.slug, nowMs),
    currentTrack: slot.currentTrack ? publicTrack(slot.currentTrack) : null,
    elapsedSeconds: slot.elapsedSeconds,
    upNext: slot.upNext.map((t) => publicTrack(t)),
  };
}

/* ── Listeners (in-memory heartbeat, TTL 65s) ───────────────────────────── */

const listeners = new Map<string, Map<string, number>>();
const LISTENER_TTL_MS = 65_000;

export function resetRadioListeners(): void {
  listeners.clear();
}

export function countListeners(slug: string, nowMs = Date.now()): number {
  const map = listeners.get(slug);
  if (!map) return 0;
  for (const [key, expiresAt] of map) {
    if (expiresAt <= nowMs) map.delete(key);
  }
  return map.size;
}

export async function registerLiveRadioRoutes(app: FastifyInstance) {
  /** Lightweight station list: current track + 3 upcoming, never the whole queue. */
  app.get('/api/v1/radio/stations', async () => {
    const nowMs = Date.now();
    const stations = await Promise.all(
      LIVE_RADIO_STATIONS.map(async (def, index) => {
        const pool = await getStationPool(def);
        return stationView(def, pool, index, nowMs);
      }),
    );
    return { stations, serverTimeMs: nowMs };
  });

  /**
   * One station with its playable queue, rotated to start at the live track.
   * Only fetched when the listener actually tunes in, so the landing page and
   * the home strip stay a few kilobytes instead of ~130 KB per poll.
   */
  app.get('/api/v1/radio/stations/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const index = LIVE_RADIO_STATIONS.findIndex((s) => s.slug === slug);
    if (index < 0) return reply.code(404).send({ error: 'not found' });
    const def = LIVE_RADIO_STATIONS[index]!;
    const pool = await getStationPool(def);
    const nowMs = Date.now();
    const slot = slotFor(def, pool, index, nowMs);
    const start = slot.currentIndex >= 0 ? slot.currentIndex : 0;
    const rotated = pool.length > 0 ? [...pool.slice(start), ...pool.slice(0, start)] : [];
    const queue = rotated.slice(0, STATION_QUEUE_RETURN).map((t) => publicTrack(t));
    return {
      station: { ...stationView(def, pool, index, nowMs), queue },
      serverTimeMs: nowMs,
    };
  });

  /** Listener heartbeat; the web player pings it while tuned in. */
  app.post('/api/v1/radio/stations/:slug/listen', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!LIVE_RADIO_STATIONS.some((s) => s.slug === slug)) {
      return reply.code(404).send({ error: 'not found' });
    }
    const body = (req.body ?? {}) as { clientId?: unknown };
    const clientId = typeof body.clientId === 'string' ? body.clientId.trim().slice(0, 64) : '';
    const key = clientId || `ip:${req.ip ?? 'unknown'}`;
    const now = Date.now();
    let map = listeners.get(slug);
    if (!map) {
      map = new Map();
      listeners.set(slug, map);
    }
    map.set(key, now + LISTENER_TTL_MS);
    // Keep the map from growing without bound on a busy station.
    if (map.size > 5000) {
      for (const [k, expiresAt] of map) if (expiresAt <= now) map.delete(k);
    }
    return { slug, listeners: countListeners(slug, now) };
  });

  /** Listener Dashboard: Streak, Taste DNA (top genres & artists), and Continue Listening. */
  app.get('/api/v1/me/dashboard', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });

    const [plays, likesCount, playlistsCount, followsCount] = await Promise.all([
      prisma.playEvent.findMany({
        where: { userId: user.id },
        orderBy: { playedAt: 'desc' },
        take: 120,
        select: { playedAt: true, track: { select: TRACK_PUBLIC_SELECT } },
      }),
      prisma.like.count({ where: { userId: user.id } }),
      prisma.playlist.count({ where: { ownerId: user.id } }),
      prisma.artistFollow.count({ where: { userId: user.id } }),
    ]);

    const daySet = new Set<string>();
    const genreCounts = new Map<string, number>();
    const artistCounts = new Map<string, number>();
    const recentTracks: ReturnType<typeof publicTrack>[] = [];
    const seenTrackIds = new Set<string>();

    for (const p of plays) {
      // Local calendar day, the same key the metrics series and the SQL day
      // buckets use. `toISOString()` is UTC, so a play at 01:00 Tehran landed on
      // the previous day and broke the streak.
      daySet.add(dayKey(p.playedAt));
      if (p.track) {
        if (!seenTrackIds.has(p.track.id) && recentTracks.length < 10) {
          seenTrackIds.add(p.track.id);
          recentTracks.push(publicTrack(p.track));
        }
        // An untagged track must not inflate «پاپ» in the listener's Taste DNA.
        const g = p.track.genre?.trim() || 'نامشخص';
        genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
        artistCounts.set(p.track.artistName, (artistCounts.get(p.track.artistName) ?? 0) + 1);
      }
    }

    let streakDays = 0;
    const today = new Date();
    for (let i = 0; i < 60; i += 1) {
      const d = dayKey(new Date(today.getTime() - i * 86_400_000));
      if (daySet.has(d)) streakDays += 1;
      else if (i > 0) break;
    }

    const totalPlays = plays.length;
    const topGenres = [...genreCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([genre, count]) => ({
        genre,
        count,
        percent: totalPlays > 0 ? Math.round((count / totalPlays) * 100) : 0,
      }));
    const topArtists = [...artistCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([artist, count]) => ({ artist, count }));

    return {
      streakDays,
      totalPlays,
      likesCount,
      playlistsCount,
      followsCount,
      topGenres,
      topArtists,
      recentTracks,
    };
  });
}
