/**
 * Ingest a local audio file into the content-addressed archive model.
 *
 * Steps: validate extension → sha256 + size → upsert MediaObject → upsert a
 * PENDING MediaReplica per target backend (Hot / Master) → link the Track when
 * asked. Uploads are performed by the worker (`worker.ts`), never here, so a
 * crash between the DB writes and the upload leaves PENDING rows the worker can
 * retry — never a READY row for bytes that are not on the host.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../db';
import { AUDIO_EXTENSIONS, COVER_EXTENSIONS, audioKey, coverKey } from './keys';
import { ensureMediaObject, ensureReplica } from './replicas';
import { sha256OfSource } from './source';
import { StorageError, type StorageBackend } from './types';
import { storageRuntime } from './registry';

const MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  weba: 'audio/webm',
};

export interface IngestBackends {
  /** Driver that serves playback (replica backend name taken from driver.name). */
  hot?: StorageBackend | null;
  /** Master copy driver. */
  master?: StorageBackend | null;
}

export interface IngestAudioOptions {
  filePath: string;
  /** Link the resulting MediaObject onto this track. */
  trackId?: string;
  /** Derivative parent object (for transcoded rungs). */
  sourceObjectId?: string | null;
  bitrate?: number | null;
  durationMs?: number | null;
  /** Override drivers (tests); default comes from the storage runtime. */
  backends?: IngestBackends;
}

export interface IngestAudioResult {
  objectId: string;
  sha256: string;
  sizeBytes: number;
  key: string;
  ext: string;
  replicas: Array<{ id: string; backend: string; status: string; key: string }>;
}

/** Backends the runtime is configured to feed (plus injected ones for tests). */
export function defaultIngestBackends(): IngestBackends {
  const rt = storageRuntime();
  return {
    hot: rt.config.hotConfigured ? rt.backends.hot : null,
    master: rt.config.master ? rt.backends.master : null,
  };
}

export function audioMimeForExt(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Identify the real container from its leading bytes. audio-cache stores every
 * warmed stream under a `.mp3` filename even when the upstream content-type was
 * m4a/ogg, so trusting the file extension would archive an m4a body under an
 * `audio/v1/<sha>.mp3` key and serve it with the wrong MIME type forever
 * (content-addressed keys are immutable).
 */
export function sniffAudioExtension(head: Uint8Array): string | null {
  const b = Buffer.from(head);
  if (b.length < 4) return null;
  if (b.subarray(0, 3).toString('ascii') === 'ID3') return 'mp3';
  if (b[0] === 0xff && (b[1] & 0xf0) === 0xf0) {
    // MPEG frame sync (layer bits nonzero) vs ADTS AAC (layer bits 00).
    return (b[1] & 0x06) === 0 ? 'aac' : 'mp3';
  }
  if (b.length >= 8 && b.subarray(4, 8).toString('ascii') === 'ftyp') return 'm4a';
  if (b.subarray(0, 4).toString('ascii') === 'OggS') return 'ogg';
  if (b.subarray(0, 4).toString('ascii') === 'fLaC') return 'flac';
  if (b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WAVE') return 'wav';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'weba';
  return null;
}

async function sniffFileExtension(filePath: string): Promise<string | null> {
  let handle: fsp.FileHandle | null = null;
  try {
    handle = await fsp.open(filePath, 'r');
    const head = Buffer.alloc(16);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return sniffAudioExtension(head.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function ingestAudioFile(opts: IngestAudioOptions): Promise<IngestAudioResult> {
  const nameExt = path.extname(opts.filePath).replace(/^\./, '').toLowerCase();
  // The bytes win over the filename: a cache entry named .mp3 may hold m4a/ogg.
  const sniffed = await sniffFileExtension(opts.filePath);
  const ext = sniffed && (AUDIO_EXTENSIONS as readonly string[]).includes(sniffed) ? sniffed : nameExt;
  if (!(AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new StorageError(`unsupported audio extension: ${ext || '(none)'}`, false);
  }
  const st = await fsp.stat(opts.filePath).catch(() => null);
  if (!st?.isFile()) throw new StorageError('ingest source file is missing', false);
  const { sha256, sizeBytes } = await sha256OfSource({ filePath: opts.filePath });
  const key = audioKey(sha256, ext);
  const object = await ensureMediaObject({
    sha256,
    sizeBytes,
    mimeType: audioMimeForExt(ext),
    kind: 'audio',
    ext,
    bitrate: opts.bitrate ?? null,
    durationMs: opts.durationMs ?? null,
    sourceObjectId: opts.sourceObjectId ?? null,
  });

  const targets = opts.backends ?? defaultIngestBackends();
  const drivers = [targets.hot, targets.master].filter((d): d is StorageBackend => d !== null && d !== undefined);
  const replicas: IngestAudioResult['replicas'] = [];
  for (const driver of drivers) {
    const replica = await ensureReplica({ objectId: object.id, backend: driver.name, key });
    replicas.push({ id: replica.id, backend: replica.backend, status: replica.status, key: replica.key });
  }
  if (opts.trackId) {
    await prisma.track.update({ where: { id: opts.trackId }, data: { mediaObjectId: object.id } });
  }
  return { objectId: object.id, sha256, sizeBytes, key, ext, replicas };
}

const COVER_MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

export function coverMimeForExt(ext: string): string {
  return COVER_MIME_BY_EXT[ext.toLowerCase()] ?? 'application/octet-stream';
}

export interface IngestCoverOptions {
  filePath: string;
  /** Link the resulting cover MediaObject onto this track. */
  trackId?: string;
  /** Override drivers (tests); default comes from the storage runtime. */
  backends?: IngestBackends;
}

export type IngestCoverResult = IngestAudioResult;

/**
 * Ingest a mirrored cover file into the content-addressed archive model.
 * Mirrors `ingestAudioFile`: bytes are hashed and PENDING replicas are queued;
 * the worker performs the verified upload. Only raster formats accepted by
 * `coverKey` are archived (generated SVG placeholders stay on the API origin).
 */
export async function ingestCoverFile(opts: IngestCoverOptions): Promise<IngestCoverResult> {
  const ext = path.extname(opts.filePath).replace(/^\./, '').toLowerCase();
  if (!(COVER_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new StorageError(`unsupported cover extension: ${ext || '(none)'}`, false);
  }
  const st = await fsp.stat(opts.filePath).catch(() => null);
  if (!st?.isFile()) throw new StorageError('cover source file is missing', false);
  const { sha256, sizeBytes } = await sha256OfSource({ filePath: opts.filePath });
  const key = coverKey(sha256, ext);
  const object = await ensureMediaObject({
    sha256,
    sizeBytes,
    mimeType: coverMimeForExt(ext),
    kind: 'cover',
    ext,
    bitrate: null,
    durationMs: null,
    sourceObjectId: null,
  });
  const targets = opts.backends ?? defaultIngestBackends();
  const drivers = [targets.hot, targets.master].filter((d): d is StorageBackend => d !== null && d !== undefined);
  const replicas: IngestAudioResult['replicas'] = [];
  for (const driver of drivers) {
    const replica = await ensureReplica({ objectId: object.id, backend: driver.name, key });
    replicas.push({ id: replica.id, backend: replica.backend, status: replica.status, key: replica.key });
  }
  if (opts.trackId) {
    await prisma.track.update({ where: { id: opts.trackId }, data: { coverMediaObjectId: object.id } });
  }
  return { objectId: object.id, sha256, sizeBytes, key, ext, replicas };
}
