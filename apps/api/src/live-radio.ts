/**
 * 24/7 Virtual Live Radio Stations & Listener Taste DNA Dashboard.
 *
 * Uses deterministic server-clock offset math over station tracklists so every
 * listener on web and mobile hears the exact same live track and second
 * without requiring continuous server-side audio transcoding.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { publicTrack } from './lib';
import { userFromRequest } from './auth';

export interface LiveRadioStationDef {
  slug: string;
  nameFa: string;
  nameEn: string;
  subtitleFa: string;
  subtitleEn: string;
  color: string;
  keywords: RegExp;
}

export const LIVE_RADIO_STATIONS: LiveRadioStationDef[] = [
  {
    slug: 'persian-pop',
    nameFa: 'رادیو پاپ فارسی ۲۴/۷',
    nameEn: 'Persian Pop 24/7',
    subtitleFa: 'برترین آثار پاپ ایرانی بدون وقفه',
    subtitleEn: 'Non-stop Persian pop hits',
    color: '#1db9a3',
    keywords: /pop|پاپ|عشق|شب|باران|moein|yeganeh|chavoshi|haydeh|shadmehr/i,
  },
  {
    slug: 'hiphop-night',
    nameFa: 'رادیو رپ و هیپ‌هاپ',
    nameEn: 'Hip-Hop & Rap Night',
    subtitleFa: 'بیت‌های سنگین و رپ فارسی و جهانی',
    subtitleEn: 'Heavy beats & rap anthems',
    color: '#e8a33d',
    keywords: /rap|hip|رپ|هیپ|khalse|tataloo|yas|pishro|ho3ein|shaye/i,
  },
  {
    slug: 'chill-lofi',
    nameFa: 'رادیو آرامش و تمرکز',
    nameEn: 'Chill & Lo-Fi Focus',
    subtitleFa: 'موزیک ملایم برای مطالعه، کار و آرامش',
    subtitleEn: 'Calm instrumentals & ambient vibes',
    color: '#6366f1',
    keywords: /chill|lofi|ambient|acoustic|calm|آرام|بی‌کلام|سنتی|pian|guitar/i,
  },
  {
    slug: 'road-nostalgia',
    nameFa: 'رادیو جاده و نوستالژی',
    nameEn: 'Road & Nostalgia',
    subtitleFa: 'خاطره‌انگیزها و همسفرهای جاده',
    subtitleEn: 'Timeless classics for the open road',
    color: '#ec4899',
    keywords: /classic|nostalg|نوستال|قدیمی|هایده|معین|ابی|داریوش|گوگوش/i,
  },
  {
    slug: 'party-dance',
    nameFa: 'رادیو مهمانی و انرژی',
    nameEn: 'Party & Dance 24/7',
    subtitleFa: 'ریتم‌های پرانرژی و شاد برای دورهمی',
    subtitleEn: 'High-energy dance & party mixes',
    color: '#f97316',
    keywords: /dance|party|edm|electro|remix|شاد|ریمیکس|باشگاه|techno/i,
  },
];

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

export async function registerLiveRadioRoutes(app: FastifyInstance) {
  app.get('/api/v1/radio/stations', async () => {
    const allTracks = await prisma.track.findMany({
      where: { hasMeasuredStream: true },
      orderBy: { createdAt: 'desc' },
      take: 150,
    });
    const nowMs = Date.now();

    const stations = LIVE_RADIO_STATIONS.map((def, sIdx) => {
      const matched = allTracks.filter((t) =>
        def.keywords.test(`${t.title} ${t.artistName} ${t.genre ?? ''} ${t.albumTitle ?? ''}`),
      );
      const pool = matched.length >= 4
        ? matched
        : allTracks.slice(sIdx * 6, sIdx * 6 + 15).length > 0
          ? allTracks.slice(sIdx * 6, sIdx * 6 + 15)
          : allTracks.slice(0, 15);
      const slot = computeLiveStationSlot(pool, nowMs);
      const publicPool = pool.map(publicTrack);
      return {
        slug: def.slug,
        nameFa: def.nameFa,
        nameEn: def.nameEn,
        subtitleFa: def.subtitleFa,
        subtitleEn: def.subtitleEn,
        color: def.color,
        trackCount: publicPool.length,
        currentTrack: slot.currentTrack ? publicTrack(slot.currentTrack) : null,
        elapsedSeconds: slot.elapsedSeconds,
        upNext: slot.upNext.map(publicTrack),
        queue: publicPool,
      };
    });

    return { stations, serverTimeMs: nowMs };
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
        include: { track: true },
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
      daySet.add(p.playedAt.toISOString().slice(0, 10));
      if (p.track) {
        if (!seenTrackIds.has(p.track.id) && recentTracks.length < 10) {
          seenTrackIds.add(p.track.id);
          recentTracks.push(publicTrack(p.track));
        }
        const g = p.track.genre?.trim() || 'پاپ';
        genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
        artistCounts.set(p.track.artistName, (artistCounts.get(p.track.artistName) ?? 0) + 1);
      }
    }

    let streakDays = 0;
    const today = new Date();
    for (let i = 0; i < 60; i += 1) {
      const d = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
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
