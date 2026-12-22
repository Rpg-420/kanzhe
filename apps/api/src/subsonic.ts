/**
 * Subsonic / OpenSubsonic compatibility layer.
 *
 * Translates the standard `/rest/*` protocol onto Kanzhe's catalogue and Hot/CDN
 * stream store so existing clients (DSub, Symfonium, Feishin, Sonixd, Amperfy,
 * play:Sub, …) can browse and play the archive without a new UI.
 *
 * Auth: Subsonic token scheme `t = md5(SUBSONIC_PASSWORD + s)` (or legacy `p`)
 * against the single operator-configured account in env. Empty password = the
 * gateway is disabled and answers error 50.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { hotUrlForObject } from './storage/serve';

const SUBSONIC_VERSION = '1.16.1';
const SERVER_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.1.0';
  } catch { return '0.1.0'; }
})();

export interface SubsonicAuthEnv {
  user: string;
  password: string;
}

export function subsonicEnv(): SubsonicAuthEnv | null {
  const password = process.env.SUBSONIC_PASSWORD ?? '';
  if (!password) return null;
  const user = (process.env.SUBSONIC_USER ?? 'kanzhe').trim() || 'kanzhe';
  return { user, password };
}

function timingSafeEqualText(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/** Verify Subsonic password/token params against the configured account. */
export function verifySubsonicAuth(
  params: Record<string, unknown>,
  env: SubsonicAuthEnv | null = subsonicEnv(),
): boolean {
  if (!env) return false;
  const u = typeof params.u === 'string' ? params.u : '';
  if (!timingSafeEqualText(u, env.user)) return false;
  const salt = typeof params.s === 'string' ? params.s : undefined;
  const token = typeof params.t === 'string' ? params.t.toLowerCase() : undefined;
  if (token && salt !== undefined) {
    const expected = crypto.createHash('md5').update(env.password + salt).digest('hex');
    return timingSafeEqualText(token, expected);
  }
  const p = typeof params.p === 'string' ? params.p : '';
  if (!p) return false;
  let plain = p;
  if (p.startsWith('enc:')) {
    try { plain = Buffer.from(p.slice(4), 'hex').toString('utf8'); } catch { return false; }
  }
  return timingSafeEqualText(plain, env.password);
}

export function encodeAlbumId(artist: string, album: string): string {
  return `al_${Buffer.from(`${artist}\u0000${album}`, 'utf8').toString('base64url')}`;
}
export function decodeAlbumId(id: unknown): { artist: string; album: string } | null {
  if (typeof id !== 'string' || !id.startsWith('al_')) return null;
  try {
    const raw = Buffer.from(id.slice(3), 'base64url').toString('utf8');
    const idx = raw.indexOf('\u0000');
    if (idx < 0) return null;
    return { artist: raw.slice(0, idx), album: raw.slice(idx + 1) };
  } catch { return null; }
}
export function encodeArtistId(name: string): string {
  return `ar_${Buffer.from(name, 'utf8').toString('base64url')}`;
}
export function decodeArtistId(id: unknown): string | null {
  if (typeof id !== 'string' || !id.startsWith('ar_')) return null;
  try { return Buffer.from(id.slice(3), 'base64url').toString('utf8') || null; } catch { return null; }
}

export interface LrcLine { start: number; value: string }
export function parseLrcLines(text: string | null | undefined): LrcLine[] {
  if (!text) return [];
  const out: LrcLine[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const min = Number(m[1]);
    const sec = Number(m[2]);
    const frac = m[3] ? Number(`0.${m[3]}`) : 0;
    if (Number.isFinite(min) && Number.isFinite(sec)) {
      out.push({ start: Math.round((min * 60 + sec + frac) * 1000), value: m[4] ?? '' });
    }
  }
  return out;
}

export function stripLrcTimestamps(text: string): string {
  return text.split(/\r?\n/).map((line) => line.replace(/^\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*/g, '')).join('\n').trim();
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** Minimal generic XML serializer for Subsonic responses. */
export function toSubsonicXml(response: Record<string, unknown>): string {
  const attrs: string[] = [];
  const render = (tag: string, value: unknown): string => {
    if (value === undefined || value === null) return '';
    if (Array.isArray(value)) return value.map((v) => render(tag, v)).join('');
    if (tag === 'error' && typeof value === 'object') {
      const e = value as { code?: unknown; message?: unknown };
      return `<error code="${xmlEscape(String(e.code ?? 0))}" message="${xmlEscape(String(e.message ?? ''))}"/>`;
    }
    if (typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null);
      return `<${tag}>${entries.map(([k, v]) => render(k, v)).join('')}</${tag}>`;
    }
    if (typeof value === 'boolean') return `<${tag}>${value ? 'true' : 'false'}</${tag}>`;
    return `<${tag}>${xmlEscape(String(value))}</${tag}>`;
  };
  const entries = Object.entries(response).filter(([, v]) => v !== undefined && v !== null);
  for (const key of ['status', 'version', 'type', 'serverVersion', 'openSubsonic', 'xmlns']) {
    const v = response[key];
    if (v === undefined || v === null) continue;
    attrs.push(`${key}="${xmlEscape(typeof v === 'boolean' ? String(v) : String(v))}"`);
  }
  const body = entries.filter(([k]) => !['status', 'version', 'type', 'serverVersion', 'openSubsonic', 'xmlns'].includes(k))
    .map(([k, v]) => render(k, v)).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><subsonic-response ${attrs.join(' ')}>${body}</subsonic-response>`;
}

const SONG_SELECT = {
  id: true, title: true, artistName: true, albumTitle: true, trackNumber: true, discNumber: true,
  releaseYear: true, genre: true, coverMediaObjectId: true, coverUrl: true, duration: true,
  qualityBitrate: true, createdAt: true,
  mediaObject: { select: { sizeBytes: true, ext: true, mimeType: true } },
} as const;

type SongRow = {
  id: string; title: string; artistName: string; albumTitle: string | null; trackNumber: number | null;
  discNumber: number | null; releaseYear: number | null; genre: string | null;
  coverMediaObjectId: string | null; coverUrl: string | null; duration: number; qualityBitrate: number;
  createdAt: Date; mediaObject?: { sizeBytes: bigint; ext: string; mimeType: string } | null;
};

function songDto(t: SongRow): Record<string, unknown> {
  const ext = t.mediaObject?.ext ?? 'mp3';
  return {
    id: t.id,
    parent: t.albumTitle ? encodeAlbumId(t.artistName, t.albumTitle) : undefined,
    isDir: false,
    title: t.title,
    album: t.albumTitle ?? 'Singles',
    artist: t.artistName,
    artistId: encodeArtistId(t.artistName),
    track: t.trackNumber ?? 1,
    discNumber: t.discNumber ?? 1,
    year: t.releaseYear ?? undefined,
    genre: t.genre ?? undefined,
    coverArt: t.coverMediaObjectId || t.coverUrl ? t.id : undefined,
    size: t.mediaObject ? Number(t.mediaObject.sizeBytes) : undefined,
    contentType: t.mediaObject?.mimeType ?? (ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg'),
    suffix: ext,
    duration: t.duration > 0 ? t.duration : undefined,
    bitRate: t.qualityBitrate > 0 ? t.qualityBitrate : undefined,
    path: `Kanzhe/${t.artistName}/${t.title}.${ext}`,
    mediaType: 'song',
    type: 'music',
    created: t.createdAt.toISOString(),
  };
}

function albumDto(artist: string, album: string, opts: {
  songCount?: number; duration?: number; year?: number | null; created?: Date | null; songs?: Record<string, unknown>[];
} = {}): Record<string, unknown> {
  return {
    id: encodeAlbumId(artist, album),
    name: album,
    artist,
    artistId: encodeArtistId(artist),
    coverArt: encodeAlbumId(artist, album),
    songCount: opts.songCount,
    duration: opts.duration,
    year: opts.year ?? undefined,
    created: opts.created?.toISOString(),
    song: opts.songs,
  };
}

function firstLetter(name: string): string {
  const first = [...name.trim()][0] ?? '#';
  if (/[A-Za-z]/.test(first)) return first.toUpperCase();
  if (first === 'آ' || first === 'ا') return 'ا';
  return first || '#';
}

interface SubQuery { [k: string]: unknown }

function send(req: FastifyRequest, reply: FastifyReply, payload: Record<string, unknown> = {}, opts: {
  failed?: { code: number; message: string }; statusCode?: number;
} = {}) {
  const p = req.query as SubQuery;
  const version = typeof p.v === 'string' && /^\d+\.\d+\.\d+$/.test(p.v) ? p.v : SUBSONIC_VERSION;
  const base: Record<string, unknown> = {
    status: opts.failed ? 'failed' : 'ok',
    version,
    type: 'kanzhe',
    serverVersion: SERVER_VERSION,
    openSubsonic: true,
  };
  if (opts.failed) base.error = opts.failed;
  const response = { ...base, ...payload };
  const format = typeof p.f === 'string' ? p.f.toLowerCase() : 'xml';
  if (format === 'json' || format === 'jsonp') {
    const json = JSON.stringify({ 'subsonic-response': response });
    reply.header('content-type', 'application/json; charset=utf-8');
    if (format === 'jsonp' && typeof p.callback === 'string' && /^[A-Za-z_$][\w$.]*$/.test(p.callback)) {
      return reply.send(`${p.callback}(${json});`);
    }
    return reply.send(json);
  }
  reply.header('content-type', 'application/xml; charset=utf-8');
  return reply.send(toSubsonicXml({ ...response, xmlns: 'http://subsonic.org/restapi' }));
}

function originOf(req: FastifyRequest): string {
  const host = typeof req.headers.host === 'string' && req.headers.host ? req.headers.host : 'kanzhe.ir';
  return `https://${host}`;
}

async function subsonicOwnerId(): Promise<string | null> {
  const admin = await prisma.user.findFirst({
    where: { role: { in: ['superadmin', 'admin'] } },
    orderBy: { createdAt: 'asc' }, select: { id: true },
  });
  if (admin) return admin.id;
  const anyUser = await prisma.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } });
  return anyUser?.id ?? null;
}

/** Repeated query values (Fastify's onRequest hook keeps only the first string). */
function allValues(req: FastifyRequest, key: string): string[] {
  const url = req.raw?.url ?? '';
  const idx = url.indexOf('?');
  const out: string[] = [];
  if (idx >= 0) {
    try {
      for (const v of new URLSearchParams(url.slice(idx + 1)).getAll(key)) out.push(v);
    } catch { /* malformed URL -> empty */ }
  }
  return out;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export async function registerSubsonicRoutes(app: FastifyInstance): Promise<void> {
  // Subsonic clients sometimes POST form-urlencoded credentials; Fastify has no
  // built-in parser for it.
  try {
    if (!app.hasContentTypeParser('application/x-www-form-urlencoded')) {
      app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
        try { done(null, Object.fromEntries(new URLSearchParams(String(body)))); } catch (err) { done(err as Error, undefined); }
      });
    }
  } catch { /* parser already registered by another plugin */ }

  app.all('/rest/*', async (req, reply) => {
    const wildcard = (req.params as { '*': string })['*'] ?? '';
    const method = wildcard.replace(/\.view$/i, '').replace(/^\/+/, '');
    const q = req.query as SubQuery;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as SubQuery;
    const params: SubQuery = { ...body, ...q };

    if (method === 'getOpenSubsonicExtensions') {
      return send(req, reply, {
        openSubsonicExtensions: [
          { name: 'songLyrics', versions: [1] },
        ],
      });
    }
    if (!verifySubsonicAuth(params)) {
      return send(req, reply, {}, { failed: { code: 50, message: 'Wrong username or password, or Subsonic gateway is not configured' } });
    }
    const origin = originOf(req);
    const err = (code: number, message: string) => send(req, reply, {}, { failed: { code, message } });

    try {
      switch (method) {
        case 'ping':
          return send(req, reply);
        case 'getLicense':
          return send(req, reply, { license: { valid: true } });
        case 'getUser': {
          const env = subsonicEnv();
          return send(req, reply, {
            user: {
              username: env?.user ?? 'kanzhe',
              email: `${env?.user ?? 'kanzhe'}@kanzhe.ir`,
              scrobblingEnabled: false,
              adminRole: true,
              settingsRole: true,
              downloadRole: true,
              uploadRole: false,
              playlistRole: true,
              coverArtRole: true,
              commentRole: false,
              podcastRole: false,
              shareRole: false,
              videoConversionRole: false,
              folder: [1],
            },
          });
        }
        case 'getMusicFolders':
          return send(req, reply, { musicFolders: { musicFolder: [{ id: 1, name: process.env.SUBSONIC_LIBRARY_NAME?.trim() || 'Kanzhe Archive' }] } });
        case 'getScanStatus': {
          const count = await prisma.track.count({ where: { hiddenFromPublic: false } });
          return send(req, reply, { scanStatus: { scanning: false, count } });
        }
        case 'getGenres': {
          const rows = await prisma.track.groupBy({
            by: ['genre'],
            where: { hiddenFromPublic: false, genre: { not: null } },
            _count: { _all: true },
            orderBy: { _count: { genre: 'desc' } },
            take: 100,
          });
          return send(req, reply, { genres: { genre: rows.filter((r) => r.genre).map((r) => ({ value: r.genre, songCount: r._count._all })) } });
        }
        case 'getArtists':
        case 'getIndexes': {
          const [artistRows, albumRows] = await Promise.all([
            prisma.track.groupBy({ by: ['artistName'], where: { hiddenFromPublic: false }, _count: { _all: true }, orderBy: { artistName: 'asc' } }),
            prisma.track.groupBy({ by: ['artistName', 'albumTitle'], where: { hiddenFromPublic: false, albumTitle: { not: null } }, _count: { _all: true } }),
          ]);
          const albumCount = new Map<string, number>();
          for (const r of albumRows) albumCount.set(r.artistName, (albumCount.get(r.artistName) ?? 0) + 1);
          const groups = new Map<string, Array<Record<string, unknown>>>();
          for (const r of artistRows) {
            const cur = groups.get(firstLetter(r.artistName)) ?? [];
            cur.push({
              id: encodeArtistId(r.artistName),
              name: r.artistName,
              albumCount: albumCount.get(r.artistName) ?? 0,
              coverArt: encodeArtistId(r.artistName),
              songCount: r._count._all,
            });
            groups.set(firstLetter(r.artistName), cur);
          }
          const index = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, 'fa')).map(([name, artist]) => ({ name, artist }));
          if (method === 'getIndexes') {
            return send(req, reply, {
              indexes: {
                lastModified: Date.now(),
                ignoredArticles: 'The El La Los Las Le Les',
                index,
              },
            });
          }
          return send(req, reply, { artists: { ignoredArticles: 'The El La Los Las Le Les', index } });
        }
        case 'getArtist': {
          const artist = decodeArtistId(params.id);
          if (!artist) return err(70, 'Artist not found');
          const tracks = await prisma.track.findMany({
            where: { artistName: artist, hiddenFromPublic: false },
            select: { ...SONG_SELECT, albumTitle: true },
            orderBy: [{ discNumber: 'asc' }, { trackNumber: 'asc' }, { createdAt: 'asc' }],
            take: 5000,
          });
          if (tracks.length === 0) return err(70, 'Artist not found');
          const albums = new Map<string, SongRow[]>();
          for (const t of tracks) {
            if (!t.albumTitle) continue;
            const list = albums.get(t.albumTitle) ?? [];
            list.push(t as SongRow);
            albums.set(t.albumTitle, list);
          }
          return send(req, reply, {
            artist: {
              id: encodeArtistId(artist),
              name: artist,
              coverArt: encodeArtistId(artist),
              albumCount: albums.size,
              album: [...albums.entries()].map(([name, list]) => albumDto(artist, name, {
                songCount: list.length,
                duration: list.reduce((s, x) => s + (x.duration || 0), 0),
                year: list.map((x) => x.releaseYear).find((y): y is number => typeof y === 'number') ?? null,
                created: list[0]?.createdAt ?? null,
              })),
            },
          });
        }
        case 'getAlbum': {
          const decoded = decodeAlbumId(params.id);
          if (!decoded) return err(70, 'Album not found');
          const tracks = await prisma.track.findMany({
            where: { artistName: decoded.artist, albumTitle: decoded.album, hiddenFromPublic: false },
            select: SONG_SELECT,
            orderBy: [{ discNumber: 'asc' }, { trackNumber: 'asc' }, { createdAt: 'asc' }],
            take: 2000,
          });
          if (tracks.length === 0) return err(70, 'Album not found');
          const songs = tracks.map((t) => songDto(t as SongRow));
          return send(req, reply, {
            album: albumDto(decoded.artist, decoded.album, {
              songCount: tracks.length,
              duration: tracks.reduce((s, t) => s + (t.duration || 0), 0),
              year: tracks.map((t) => t.releaseYear).find((y): y is number => typeof y === 'number') ?? null,
              created: tracks[0]?.createdAt ?? null,
              songs,
            }),
          });
        }
        case 'getAlbumList':
        case 'getAlbumList2': {
          const type = typeof params.type === 'string' ? params.type : 'alphabeticalByName';
          const size = clampInt(params.size, 20, 1, 500);
          const offset = clampInt(params.offset, 0, 0, 1_000_000);
          const groups = await prisma.track.groupBy({
            by: ['artistName', 'albumTitle'],
            where: { hiddenFromPublic: false, albumTitle: { not: null } },
            _count: { _all: true },
            _sum: { duration: true },
            _min: { releaseYear: true },
            _max: { createdAt: true },
          });
          let albums = groups.filter((g) => g.albumTitle).map((g) => ({
            artist: g.artistName, album: g.albumTitle as string, songCount: g._count._all,
            duration: g._sum.duration ?? 0, year: g._min.releaseYear ?? null, created: g._max.createdAt ?? null,
          }));
          if (type === 'newest' || type === 'recent' || type === 'frequent') {
            albums.sort((a, b) => (b.created?.getTime() ?? 0) - (a.created?.getTime() ?? 0));
          } else if (type === 'random') {
            albums = albums.sort(() => Math.random() - 0.5);
          } else if (type === 'alphabeticalByName') {
            albums.sort((a, b) => a.album.localeCompare(b.album, 'fa'));
          } else if (type === 'alphabeticalByArtist') {
            albums.sort((a, b) => a.artist.localeCompare(b.artist, 'fa'));
          } else if (type === 'byYear') {
            albums.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
          } else {
            albums.sort((a, b) => a.album.localeCompare(b.album, 'fa'));
          }
          const page = albums.slice(offset, offset + size).map((a) => albumDto(a.artist, a.album, {
            songCount: a.songCount, duration: a.duration, year: a.year, created: a.created,
          }));
          return send(req, reply, method === 'getAlbumList' ? { albumList: { album: page } } : { albumList2: { album: page } });
        }
        case 'getSong': {
          if (typeof params.id !== 'string') return err(10, 'Missing id');
          const track = await prisma.track.findFirst({ where: { id: params.id, hiddenFromPublic: false }, select: SONG_SELECT });
          if (!track) return err(70, 'Song not found');
          return send(req, reply, { song: songDto(track as SongRow) });
        }
        case 'search2':
        case 'search3': {
          const query = typeof params.query === 'string' ? params.query.trim() : '';
          const artistCount = clampInt(params.artistCount, 20, 0, 100);
          const albumCount = clampInt(params.albumCount, 20, 0, 100);
          const songCount = clampInt(params.songCount, 20, 0, 200);
          if (!query) {
            return send(req, reply, method === 'search2' ? { searchResult2: { artist: [], album: [], song: [] } } : { searchResult3: { artist: [], album: [], song: [] } });
          }
          const tokens = query.split(/\s+/).map((t) => t.trim()).filter(Boolean).slice(0, 6);
          const where = {
            hiddenFromPublic: false,
            AND: tokens.map((token) => ({
              OR: [
                { title: { contains: token, mode: 'insensitive' as const } },
                { artistName: { contains: token, mode: 'insensitive' as const } },
                { albumTitle: { contains: token, mode: 'insensitive' as const } },
                { searchText: { contains: token.toLowerCase(), mode: 'insensitive' as const } },
              ],
            })),
          };
          const tracks = await prisma.track.findMany({
            where, select: SONG_SELECT,
            orderBy: { createdAt: 'desc' }, take: Math.max(songCount, albumCount * 5, artistCount * 5, 20),
          });
          const songs = tracks.slice(0, songCount).map((t) => songDto(t as SongRow));
          const albumMap = new Map<string, { artist: string; album: string; created: Date; year: number | null; count: number; duration: number }>();
          const artistMap = new Map<string, { name: string; albums: Set<string> }>();
          for (const t of tracks) {
            const set = artistMap.get(t.artistName) ?? { name: t.artistName, albums: new Set<string>() };
            if (t.albumTitle) set.albums.add(t.albumTitle);
            artistMap.set(t.artistName, set);
            if (t.albumTitle) {
              const key = `${t.artistName}\u0000${t.albumTitle}`;
              const cur = albumMap.get(key) ?? { artist: t.artistName, album: t.albumTitle, created: t.createdAt, year: t.releaseYear, count: 0, duration: 0 };
              cur.count += 1; cur.duration += t.duration || 0;
              albumMap.set(key, cur);
            }
          }
          const artists = [...artistMap.values()].slice(0, artistCount).map((a) => ({
            id: encodeArtistId(a.name), name: a.name, albumCount: a.albums.size,
            coverArt: encodeArtistId(a.name),
          }));
          const albums = [...albumMap.values()].slice(0, albumCount).map((a) => albumDto(a.artist, a.album, {
            songCount: a.count, duration: a.duration, year: a.year, created: a.created,
          }));
          return send(req, reply, method === 'search2'
            ? { searchResult2: { artist: artists, album: albums, song: songs } }
            : { searchResult3: { artist: artists, album: albums, song: songs } });
        }
        case 'getRandomSongs': {
          const size = clampInt(params.size, 20, 1, 500);
          const total = await prisma.track.count({ where: { hiddenFromPublic: false } });
          const skip = total > size ? Math.floor(Math.random() * (total - size)) : 0;
          const tracks = await prisma.track.findMany({ where: { hiddenFromPublic: false }, select: SONG_SELECT, skip, take: size, orderBy: { createdAt: 'desc' } });
          return send(req, reply, { randomSongs: { song: tracks.map((t) => songDto(t as SongRow)) } });
        }
        case 'getSongsByGenre': {
          const genre = typeof params.genre === 'string' ? params.genre.trim() : '';
          const count = clampInt(params.count, 20, 1, 500);
          if (!genre) return send(req, reply, { songsByGenre: { song: [] } });
          const tracks = await prisma.track.findMany({
            where: { hiddenFromPublic: false, genre: { equals: genre, mode: 'insensitive' } },
            select: SONG_SELECT, take: count, orderBy: { createdAt: 'desc' },
          });
          return send(req, reply, { songsByGenre: { song: tracks.map((t) => songDto(t as SongRow)) } });
        }
        case 'getPlaylists': {
          const rows = await prisma.playlist.findMany({
            select: { id: true, title: true, isPublic: true, updatedAt: true, _count: { select: { items: true } } },
            orderBy: { updatedAt: 'desc' }, take: 200,
          });
          return send(req, reply, {
            playlists: {
              playlist: rows.map((p) => ({
                id: p.id, name: p.title, songCount: p._count.items, public: p.isPublic,
                owner: subsonicEnv()?.user ?? 'kanzhe', created: p.updatedAt.toISOString(), changed: p.updatedAt.toISOString(),
              })),
            },
          });
        }
        case 'getPlaylist': {
          if (typeof params.id !== 'string') return err(10, 'Missing playlist id');
          const p = await prisma.playlist.findUnique({
            where: { id: params.id },
            select: { id: true, title: true, isPublic: true, updatedAt: true, items: { orderBy: { position: 'asc' }, select: { track: { select: SONG_SELECT } } } },
          });
          if (!p) return err(70, 'Playlist not found');
          return send(req, reply, {
            playlist: {
              id: p.id, name: p.title, public: p.isPublic, owner: subsonicEnv()?.user ?? 'kanzhe',
              created: p.updatedAt.toISOString(), changed: p.updatedAt.toISOString(),
              entry: p.items.map((it) => songDto(it.track as SongRow)),
            },
          });
        }
        case 'getLyrics': {
          const artist = typeof params.artist === 'string' ? params.artist.trim() : '';
          const title = typeof params.title === 'string' ? params.title.trim() : '';
          const track = title ? await prisma.track.findFirst({
            where: { title: { equals: title, mode: 'insensitive' }, ...(artist ? { artistName: { equals: artist, mode: 'insensitive' } } : {}), hiddenFromPublic: false },
            select: { title: true, artistName: true, syncedLyrics: true },
          }) : null;
          return send(req, reply, {
            lyrics: track?.syncedLyrics
              ? { artist: track.artistName, title: track.title, value: stripLrcTimestamps(track.syncedLyrics) }
              : { artist: artist || undefined, title: title || undefined },
          });
        }
        case 'getLyricsBySongId': {
          if (typeof params.id !== 'string') return err(10, 'Missing song id');
          const track = await prisma.track.findFirst({ where: { id: params.id, hiddenFromPublic: false }, select: { title: true, artistName: true, syncedLyrics: true } });
          if (!track) return err(70, 'Song not found');
          const lines = parseLrcLines(track.syncedLyrics);
          const structured = track.syncedLyrics ? [{
            displayArtist: track.artistName,
            displayTitle: track.title,
            lang: 'und',
            synced: lines.length > 0,
            line: lines.length > 0
              ? lines.map((l) => ({ start: l.start, value: l.value }))
              : stripLrcTimestamps(track.syncedLyrics).split(/\r?\n/).filter((v) => v.trim()).map((value) => ({ start: 0, value })),
          }] : [];
          return send(req, reply, { lyricsList: { structuredLyrics: structured } });
        }
        case 'stream':
        case 'download': {
          if (typeof params.id !== 'string') return err(10, 'Missing song id');
          const track = await prisma.track.findFirst({ where: { id: params.id, hiddenFromPublic: false }, select: { id: true, mediaObjectId: true } });
          if (!track) return err(70, 'Song not found');
          if (method === 'stream') {
            const hot = await hotUrlForObject(track.mediaObjectId);
            if (hot) return reply.code(302).header('location', hot).send();
            return reply.code(302).header('location', `${origin}/api/v1/stream/${encodeURIComponent(track.id)}`).send();
          }
          return reply.code(302).header('location', `${origin}/api/v1/stream/${encodeURIComponent(track.id)}?download=1`).send();
        }
        case 'getCoverArt': {
          if (typeof params.id !== 'string') return err(10, 'Missing cover art id');
          let track: { coverMediaObjectId: string | null; coverUrl: string | null } | null = null;
          const album = decodeAlbumId(params.id);
          const artistName = decodeArtistId(params.id);
          if (album) {
            track = await prisma.track.findFirst({
              where: { artistName: album.artist, albumTitle: album.album, hiddenFromPublic: false, OR: [{ coverMediaObjectId: { not: null } }, { coverUrl: { not: null } }] },
              select: { coverMediaObjectId: true, coverUrl: true },
            });
          } else if (artistName) {
            track = await prisma.track.findFirst({
              where: { artistName, hiddenFromPublic: false, OR: [{ coverMediaObjectId: { not: null } }, { coverUrl: { not: null } }] },
              select: { coverMediaObjectId: true, coverUrl: true },
            });
          } else {
            track = await prisma.track.findUnique({
              where: { id: params.id },
              select: { coverMediaObjectId: true, coverUrl: true },
            });
          }
          if (track?.coverMediaObjectId) {
            const hot = await hotUrlForObject(track.coverMediaObjectId);
            if (hot) return reply.code(302).header('location', hot).send();
          }
          if (track?.coverUrl) {
            const target = track.coverUrl.startsWith('http') ? track.coverUrl : `${origin}${track.coverUrl.startsWith('/') ? '' : '/'}${track.coverUrl}`;
            return reply.code(302).header('location', target).send();
          }
          return reply.code(302).header('location', `${origin}/icon.svg`).send();
        }
        case 'createPlaylist': {
          const name = typeof params.name === 'string' ? params.name.trim() : '';
          if (!name) return err(10, 'Missing playlist name');
          const ownerId = await subsonicOwnerId();
          if (!ownerId) return err(70, 'No owner account available');
          const p = await prisma.playlist.create({ data: { ownerId, title: name.slice(0, 200), isPublic: false } });
          const songIds = allValues(req, 'songId');
          if (songIds.length > 0) {
            const tracks = await prisma.track.findMany({ where: { id: { in: songIds }, hiddenFromPublic: false }, select: { id: true } });
            const valid = new Set(tracks.map((t) => t.id));
            const rows = songIds.filter((id, idx) => valid.has(id) && songIds.indexOf(id) === idx).map((trackId, position) => ({ playlistId: p.id, trackId, position }));
            if (rows.length > 0) await prisma.playlistItem.createMany({ data: rows, skipDuplicates: true });
          }
          return send(req, reply, { playlist: { id: p.id, name: p.title, owner: subsonicEnv()?.user ?? 'kanzhe', public: false, songCount: songIds.length, created: p.createdAt.toISOString(), changed: p.updatedAt.toISOString() } });
        }
        case 'updatePlaylist': {
          if (typeof params.playlistId !== 'string') return err(10, 'Missing playlist id');
          const existing = await prisma.playlist.findUnique({ where: { id: params.playlistId }, select: { id: true, items: { orderBy: { position: 'asc' }, select: { trackId: true } } } });
          if (!existing) return err(70, 'Playlist not found');
          const data: { title?: string; isPublic?: boolean } = {};
          if (typeof params.name === 'string' && params.name.trim()) data.title = params.name.trim().slice(0, 200);
          if (typeof params.public === 'string') data.isPublic = params.public === 'true' || params.public === '1';
          if (Object.keys(data).length > 0) await prisma.playlist.update({ where: { id: existing.id }, data });
          const order = existing.items.map((it) => it.trackId);
          const removeIdx = allValues(req, 'songIndexToRemove').map((v) => Number(v)).filter((n) => Number.isInteger(n) && n >= 0).sort((a, b) => b - a);
          for (const idx of removeIdx) { if (idx < order.length) order.splice(idx, 1); }
          const toAdd = allValues(req, 'songIdToAdd');
          if (toAdd.length > 0) {
            const tracks = await prisma.track.findMany({ where: { id: { in: toAdd }, hiddenFromPublic: false }, select: { id: true } });
            const valid = new Set(tracks.map((t) => t.id));
            for (const id of toAdd) { if (valid.has(id) && !order.includes(id)) order.push(id); }
          }
          await prisma.$transaction(async (tx) => {
            await tx.playlistItem.deleteMany({ where: { playlistId: existing.id } });
            if (order.length > 0) {
              await tx.playlistItem.createMany({ data: order.map((trackId, position) => ({ playlistId: existing.id, trackId, position })) });
            }
          });
          return send(req, reply);
        }
        case 'deletePlaylist': {
          const id = typeof params.id === 'string' ? params.id : '';
          if (!id) return err(10, 'Missing playlist id');
          const r = await prisma.playlist.deleteMany({ where: { id } });
          if (r.count === 0) return err(70, 'Playlist not found');
          return send(req, reply);
        }
        case 'star':
        case 'unstar': {
          const songId = typeof params.id === 'string' ? params.id : '';
          const ownerId = await subsonicOwnerId();
          if (!ownerId) return err(70, 'No owner account available');
          if (songId) {
            const track = await prisma.track.findFirst({ where: { id: songId, hiddenFromPublic: false }, select: { id: true } });
            if (track) {
              if (method === 'star') await prisma.like.upsert({ where: { userId_trackId: { userId: ownerId, trackId: track.id } }, create: { userId: ownerId, trackId: track.id }, update: {} });
              else await prisma.like.deleteMany({ where: { userId: ownerId, trackId: track.id } });
            }
          }
          return send(req, reply);
        }
        case 'setRating': {
          const songId = typeof params.id === 'string' ? params.id : '';
          const rating = Number(params.rating);
          const ownerId = await subsonicOwnerId();
          if (!ownerId) return err(70, 'No owner account available');
          if (songId && Number.isFinite(rating)) {
            const track = await prisma.track.findFirst({ where: { id: songId, hiddenFromPublic: false }, select: { id: true } });
            if (track) {
              if (rating >= 4) await prisma.like.upsert({ where: { userId_trackId: { userId: ownerId, trackId: track.id } }, create: { userId: ownerId, trackId: track.id }, update: {} });
              else await prisma.like.deleteMany({ where: { userId: ownerId, trackId: track.id } });
            }
          }
          return send(req, reply);
        }
        case 'getStarred':
        case 'getStarred2': {
          const ownerId = await subsonicOwnerId();
          const likes = ownerId ? await prisma.like.findMany({
            where: { userId: ownerId, track: { hiddenFromPublic: false } },
            select: { track: { select: SONG_SELECT } }, orderBy: { createdAt: 'desc' }, take: 500,
          }) : [];
          const songs = likes.map((l) => songDto(l.track as SongRow));
          return send(req, reply, method === 'getStarred' ? { starred: { artist: [], album: [], song: songs } } : { starred2: { artist: [], album: [], song: songs } });
        }
        case 'scrobble': {
          const songId = typeof params.id === 'string' ? params.id : '';
          const ownerId = await subsonicOwnerId();
          if (songId && ownerId) {
            const track = await prisma.track.findFirst({ where: { id: songId, hiddenFromPublic: false }, select: { id: true } });
            if (track) {
              const time = Number(params.time);
              const playedAt = Number.isFinite(time) && time > 0 ? new Date(time) : new Date();
              await prisma.playEvent.create({ data: { userId: ownerId, trackId: track.id, playedAt } }).catch(() => undefined);
            }
          }
          return send(req, reply);
        }
        case 'savePlayQueue':
        case 'getNowPlaying':
        case 'getPlayQueue':
          return send(req, reply, method === 'getNowPlaying' ? { nowPlaying: { entry: [] } } : {});
        default:
          return err(0, 'A message with this endpoint is not supported');
      }
    } catch (error) {
      req.log.error({ err: error }, 'subsonic request failed');
      return err(0, 'Internal server error');
    }
  });
}
