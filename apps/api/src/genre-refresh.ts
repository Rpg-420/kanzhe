/**
 * Nightly genre refresh.
 *
 * The crawler panel is a manual tool: an operator picks a genre, picks a
 * language, reads a preview and imports. That leaves the catalogue frozen
 * whenever nobody is at the keyboard — the complaint that followed the last
 * manual import («با هر خزش لیست بروزرسانی نمیشه»).
 *
 * This is the unattended version: every run advances a rotating slice of the
 * taxonomy — different genres, and a later search phrase inside each genre —
 * across the three search languages, and imports only rows the catalogue does
 * not already hold.
 *
 * Source choice is measured, not assumed. From the production host:
 *   • `saavn.dev` and Deezer return no results (down / unreachable),
 *   • `api.audius.co` answers 403 and its CDN refuses every stream,
 *   • YouTube search through the EU relay answers in ~1 s and its audio proxies
 *     with a real 206.
 * So the run is a YouTube search imported through `/api/v1/discover/yt-stream/:id`,
 * the same path the manual importer uses, and the resolver queue is warmed so the
 * first tap on a new card is not a spinner.
 */
import { prisma } from './db';
import { GENRES, type GenreLang } from './genres';
import { searchYtdlp } from './ytdlp-worker';
import { resolveOrCreateArtist } from './lib/artist-match';
import { resolveAndMirrorCover } from './covers';
import { slugify } from './lib';
import { buildTrackSearchText, foldConsonants } from './lib/search-core';
import { enqueueWarm } from './warm-queue';

export interface GenreRefreshOptions {
  /** How many genres this run touches. Kept small so one run stays minutes, not hours. */
  genresPerRun?: number;
  /** Search languages to sweep. */
  langs?: GenreLang[];
  /** Results kept per (genre, language) before filtering. */
  perQuery?: number;
  /**
   * Rotation cursor. Defaults to a value derived from the calendar, so a daily
   * schedule naturally moves on even if the process restarts.
   */
  runIndex?: number;
  /** Stop starting new work after this many seconds. */
  budgetSeconds?: number;
}

export interface GenreRefreshResult {
  runIndex: number;
  genres: string[];
  imported: number;
  skipped: number;
  failed: number;
  perGenre: Array<{
    genre: string;
    lang: GenreLang;
    queries: string[];
    imported: number;
    skipped: number;
    failed: number;
    errors?: string[];
  }>;
}

const SEARCH_TERM_SUFFIX = ' official audio';

/**
 * Titles that are catalogue filler. A nightly crawl has no operator looking at
 * the list, so it must not import «Track 2 - Free Instrumental Beats Series» or
 * a nine-hour playlist.
 */
function looksLikeJunk(title: string, artist: string): boolean {
  if (artist.trim().toLowerCase() === 'unknown artist') return true;
  if (!/[a-zA-Z\u0600-\u06FF]{2,}/.test(title)) return true;             // "401636"
  if (/^(track|untitled|audio|song)\s*\d+$/i.test(title)) return true;    // "Track 2"
  if (/\b(free instrumental|royalty free|no copyright)\b/i.test(title)) return true;
  if (/\b(full album|compilation|playlist)\b/i.test(title)) return true;
  return false;
}

/** Day-granular cursor: each calendar day advances one genre slice. */
function defaultRunIndex(): number {
  return Math.floor(Date.now() / 86_400_000);
}

export async function refreshGenres(opts: GenreRefreshOptions = {}): Promise<GenreRefreshResult> {
  const perRun = Math.max(1, Math.min(Number(opts.genresPerRun) || 4, GENRES.length));
  const langs: GenreLang[] = Array.isArray(opts.langs) && opts.langs.length > 0
    ? opts.langs.filter((l): l is GenreLang => l === 'fa' || l === 'en' || l === 'finglish')
    : ['fa', 'en', 'finglish'];
  const perQuery = Math.max(1, Math.min(Number(opts.perQuery) || 3, 10));
  const runIndex = Number.isFinite(opts.runIndex) ? Number(opts.runIndex) : defaultRunIndex();
  const deadline = Date.now() + Math.max(30, Number(opts.budgetSeconds) || 600) * 1000;

  const start = (runIndex * perRun) % GENRES.length;
  const picked = Array.from({ length: perRun }, (_, i) => GENRES[(start + i) % GENRES.length]!);
  const result: GenreRefreshResult = {
    runIndex,
    genres: picked.map((g) => g.fa),
    imported: 0,
    skipped: 0,
    failed: 0,
    perGenre: [],
  };

  for (const genre of picked) {
    for (const lang of langs) {
      if (Date.now() >= deadline) {
        result.perGenre.push({ genre: genre.fa, lang, queries: [], imported: 0, skipped: 0, failed: 0 });
        continue;
      }

      const phrases = genre.queries[lang] ?? genre.queries.fa;
      // The phrase index advances with the run too, so the second time a genre
      // comes round it searches different wording instead of the same results
      // it already imported.
      const query = phrases[runIndex % Math.max(1, phrases.length)] ?? genre.fa;
      const errors: string[] = [];
      let importedHere = 0;
      let skippedHere = 0;
      let failedHere = 0;

      let hits: Array<{ id: string; url: string; title?: string; artist?: string; duration?: number; coverUrl?: string }> = [];
      try {
        hits = await searchYtdlp(`${query}${SEARCH_TERM_SUFFIX}`, Math.max(perQuery, 5) * 3);
      } catch (err) {
        failedHere += 1;
        if (errors.length < 4) errors.push(`youtube search: ${(err as Error)?.message ?? String(err)}`);
      }

      const seen = new Set<string>();
      for (const hit of hits) {
        if (Date.now() >= deadline) break;
        const videoId = String(hit.id ?? '').replace(/^yt-/, '');
        if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) continue;
        const title = String(hit.title ?? '').trim().replace(/\s*\|\s*official.*$/i, '');
        const artist = String(hit.artist ?? '').trim();
        if (!title || !artist) continue;
        // A six-second clip or a twenty-minute loop is not the song a genre promises.
        const seconds = Math.round(Number(hit.duration) || 0);
        if (seconds < 45 || seconds > 900) continue;
        if (looksLikeJunk(title, artist)) continue;

        const sourceId = `youtube-${videoId}`;
        if (seen.has(sourceId)) continue;
        seen.add(sourceId);

        const dupBySource = await prisma.track.findUnique({ where: { sourceId }, select: { id: true } }).catch(() => null);
        if (dupBySource) {
          skippedHere += 1;
          continue;
        }
        const artistRow = await resolveOrCreateArtist(artist);
        if (!artistRow) {
          failedHere += 1;
          continue;
        }
        const byName = await prisma.track.findUnique({
          where: { title_artistName: { title, artistName: artistRow.name } },
          select: { id: true },
        }).catch(() => null);
        if (byName) {
          skippedHere += 1;
          continue;
        }

        const cover = await resolveAndMirrorCover(hit.coverUrl, artistRow.name, title, 5000).catch(() => null);
        const streamUrl = `/api/v1/discover/yt-stream/${encodeURIComponent(videoId)}`;
        try {
          await prisma.track.create({
            data: {
              slug: `${slugify(`${artistRow.name}-${title}`, 'youtube')}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              title,
              artistName: artistRow.name,
              artistId: artistRow.id,
              albumTitle: null,
              genre: genre.fa,
              coverUrl: cover ?? (hit.coverUrl && /^https?:\/\//i.test(hit.coverUrl) ? hit.coverUrl : '/icon.svg'),
              streamUrl,
              duration: seconds,
              qualityBitrate: 128,
              source: 'YOUTUBE',
              sourceId,
              hasMeasuredStream: false,
              searchText: buildTrackSearchText(title, artistRow.name),
              searchFold: foldConsonants(`${title} ${artistRow.name}`),
            },
          });
          enqueueWarm(streamUrl);
          importedHere += 1;
        } catch (err) {
          if ((err as { code?: string })?.code === 'P2002') skippedHere += 1;
          else failedHere += 1;
        }
      }

      result.imported += importedHere;
      result.skipped += skippedHere;
      result.failed += failedHere;
      result.perGenre.push({ genre: genre.fa, lang, queries: [query], imported: importedHere, skipped: skippedHere, failed: failedHere, errors });
    }
  }

  return result;
}
