/**
 * Audio Fingerprinting via Chromaprint (fpcalc) + AcoustID lookup.
 * Identifies mislabeled tracks, detects upsampled/low-bitrate duplicates,
 * and enriches canonical title/artist/album metadata.
 */
import type { FastifyInstance } from 'fastify';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { prisma } from './db';
import { requirePermission } from './acl';
import { resolveMeasurableInput } from './lib/media-input';
import { resolveOrCreateArtist } from './lib/artist-match';
import { buildTrackSearchText } from './lib/search-core';
import { publicTrack } from './lib';

const execFileAsync = promisify(execFile);

export interface ChromaprintResult {
  duration: number;
  fingerprint: string;
}

export interface AcoustIdMatch {
  acoustidId: string;
  score: number;
  title?: string;
  artist?: string;
  album?: string;
}

export class FpcalcUnavailableError extends Error {
  constructor() {
    super('fpcalc (Chromaprint) در سیستم نصب نیست');
  }
}

export interface AudioQualityReport {
  measuredBitrateKbps: number | null;
  sampleRateHz: number | null;
  codec: string | null;
  isSuspectedUpsample: boolean;
}

/** Probe real stream/file bitrate via ffprobe to detect fake upsampled 320kbps files. */
export async function probeAudioQuality(input: string, reportedBitrate: number): Promise<AudioQualityReport> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-select_streams', 'a:0', input],
      { timeout: 15000 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ bit_rate?: string; sample_rate?: string; codec_name?: string }>;
    };
    const stream = parsed.streams?.[0];
    const measuredBitrateKbps = stream?.bit_rate ? Math.round(Number(stream.bit_rate) / 1000) : null;
    const sampleRateHz = stream?.sample_rate ? Number(stream.sample_rate) : null;
    const codec = stream?.codec_name ?? null;
    const isSuspectedUpsample = Boolean(
      measuredBitrateKbps && reportedBitrate >= 256 && measuredBitrateKbps < 160,
    );
    return { measuredBitrateKbps, sampleRateHz, codec, isSuspectedUpsample };
  } catch {
    return { measuredBitrateKbps: null, sampleRateHz: null, codec: null, isSuspectedUpsample: false };
  }
}

export async function computeChromaprint(input: string): Promise<ChromaprintResult> {
  try {
    const { stdout } = await execFileAsync('fpcalc', ['-json', input], { timeout: 25000 });
    const parsed = JSON.parse(stdout) as { duration?: number; fingerprint?: string };
    if (!parsed.fingerprint || !parsed.duration) {
      throw new Error('خروجی fpcalc نامعتبر است');
    }
    return {
      duration: Math.round(parsed.duration),
      fingerprint: parsed.fingerprint,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') throw new FpcalcUnavailableError();
    throw err;
  }
}

export function parseAcoustIdResponse(data: unknown): AcoustIdMatch | null {
  if (!data || typeof data !== 'object') return null;
  const results = (data as { results?: Array<Record<string, unknown>> }).results;
  if (!Array.isArray(results) || results.length === 0) return null;

  const top = results[0]!;
  const score = Number(top.score ?? 0);
  const acoustidId = typeof top.id === 'string' ? top.id : '';
  if (!acoustidId || score < 0.5) return null;

  const recordings = Array.isArray(top.recordings) ? (top.recordings as Array<Record<string, unknown>>) : [];
  const rec = recordings[0];
  const title = typeof rec?.title === 'string' ? rec.title.trim() : undefined;
  const artists = Array.isArray(rec?.artists) ? (rec.artists as Array<{ name?: string }>) : [];
  const artist = artists[0]?.name?.trim();
  const rgs = Array.isArray(rec?.releasegroups) ? (rec.releasegroups as Array<{ title?: string }>) : [];
  const album = rgs[0]?.title?.trim();

  return { acoustidId, score, title, artist, album };
}

export async function lookupAcoustId(
  fingerprint: string,
  duration: number,
  apiKey: string,
): Promise<AcoustIdMatch | null> {
  const url =
    `https://api.acoustid.org/v2/lookup?client=${encodeURIComponent(apiKey)}` +
    `&meta=recordings+releasegroups+compress` +
    `&duration=${encodeURIComponent(String(duration))}` +
    `&fingerprint=${encodeURIComponent(fingerprint)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`AcoustID HTTP ${res.status}`);
  return parseAcoustIdResponse(await res.json());
}

export async function registerFingerprintRoutes(app: FastifyInstance) {
  /** Fingerprint a track via Chromaprint and optionally enrich via AcoustID. */
  app.post('/api/v1/admin/tracks/:id/fingerprint', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id } });
    if (!track) return reply.code(404).send({ error: 'not found' });

    const source = await resolveMeasurableInput(track);
    if ('error' in source) {
      return reply.code(404).send({ error: 'فایل صوتی قابل‌اندازه‌گیری برای این ترک یافت نشد' });
    }

    const quality = await probeAudioQuality(source.input, track.qualityBitrate);

    let fp: ChromaprintResult;
    try {
      fp = await computeChromaprint(source.input);
    } catch (err) {
      if (err instanceof FpcalcUnavailableError) {
        return reply.code(503).send({ error: err.message, quality });
      }
      return reply.code(502).send({ error: (err as Error)?.message ?? 'خطا در تولید اثر انگشت', quality });
    }

    const apiKey = process.env.ACOUSTID_API_KEY?.trim();
    if (!apiKey) {
      return { ok: true, fingerprint: fp.fingerprint, duration: fp.duration, quality, acoustidConfigured: false };
    }

    const match = await lookupAcoustId(fp.fingerprint, fp.duration, apiKey).catch(() => null);
    if (!match) {
      return { ok: true, fingerprint: fp.fingerprint, duration: fp.duration, quality, matched: false };
    }

    const nextTitle = match.title || track.title;
    const nextArtistName = match.artist || track.artistName;
    const artistRow = await resolveOrCreateArtist(nextArtistName);

    const betterExisting = await prisma.track.findFirst({
      where: {
        id: { not: track.id },
        title: { equals: nextTitle, mode: 'insensitive' },
        artistName: { equals: nextArtistName, mode: 'insensitive' },
      },
      orderBy: { qualityBitrate: 'desc' },
      select: { id: true, qualityBitrate: true },
    });

    const updated = await prisma.track.update({
      where: { id: track.id },
      data: {
        title: nextTitle,
        artistName: nextArtistName,
        artistId: artistRow?.id ?? track.artistId,
        albumTitle: match.album ?? track.albumTitle,
        searchText: buildTrackSearchText(nextTitle, nextArtistName),
      },
    }).catch(() => track);

    return {
      ok: true,
      matched: true,
      match,
      quality,
      duplicateCandidate: betterExisting,
      track: publicTrack(updated),
    };
  });
}
