/**
 * Dependency-free microphone recorder for the karaoke page.
 *
 * getUserMedia → MediaRecorder → in-memory Blob → object URL. Nothing is
 * uploaded and nothing touches the server. The caller owns the returned URL
 * and must stop using it after `cancel()`/`dispose()` revokes it.
 */

export type MicErrorCode =
  | 'unsupported'
  | 'insecure'
  | 'denied'
  | 'not-found'
  | 'in-use'
  | 'failed';

export class MicError extends Error {
  readonly code: MicErrorCode;

  constructor(code: MicErrorCode, message: string) {
    super(message);
    this.name = 'MicError';
    this.code = code;
  }
}

export interface Recording {
  blob: Blob;
  /** Local object URL for <audio src> / an anchor's `download` href. */
  url: string;
  mimeType: string;
  extension: string;
  durationMs: number;
  fileName: string;
}

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
] as const;

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const candidate of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) return candidate;
    } catch {
      // Older engines throw for unknown strings; try the next one.
    }
  }
  return '';
}

function extensionFor(mime: string): string {
  if (mime.includes('mp4')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  return 'webm';
}

function codeOf(err: unknown): MicErrorCode {
  if (err instanceof MicError) return err.code;
  const name = (err as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'not-found';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'in-use';
  return 'failed';
}

/** Localized explanation for microphone failures without adding catalog keys. */
export function describeMicError(err: unknown, locale: 'fa' | 'en' = 'fa'): string {
  const code = codeOf(err);
  if (locale === 'en') {
    switch (code) {
      case 'unsupported': return 'This browser does not support audio recording.';
      case 'insecure': return 'Audio recording requires a secure (HTTPS) connection.';
      case 'denied': return 'Microphone access was denied. Allow it in your browser settings.';
      case 'not-found': return 'No microphone was found. Connect one and try again.';
      case 'in-use': return 'Another application is using the microphone.';
      default: return 'Audio recording failed. Please try again.';
    }
  }
  switch (code) {
    case 'unsupported': return 'مرورگر شما ضبط صدا را پشتیبانی نمی کند.';
    case 'insecure': return 'ضبط صدا به اتصال امن (HTTPS) نیاز دارد.';
    case 'denied': return 'دسترسی به میکروفن رد شد. اجازه میکروفن را در تنظیمات مرورگر فعال کنید.';
    case 'not-found': return 'هیچ میکروفنی پیدا نشد. لطفاً میکروفنی متصل کنید.';
    case 'in-use': return 'میکروفن در حال استفاده توسط برنامه دیگری است.';
    default: return 'ضبط صدا با خطا مواجه شد. دوباره تلاش کنید.';
  }
}

/** One take at a time. Reuse a single instance for the page's lifetime. */
export class MicRecorder {
  private generation = 0;
  private disposed = false;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private url: string | null = null;
  private stopping: Promise<Recording | null> | null = null;

  get isRecording(): boolean {
    return this.recorder?.state === 'recording';
  }

  /** Ask for the mic and begin capturing. Replaces (and revokes) any old take. */
  async start(): Promise<void> {
    if (this.disposed || this.isRecording) return;
    this.cancel();
    const generation = this.generation;

    if (typeof MediaRecorder === 'undefined' || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new MicError('unsupported', 'MediaRecorder/getUserMedia unavailable');
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      throw new MicError('insecure', 'Insecure context');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      throw new MicError(codeOf(err), 'getUserMedia failed');
    }

    if (this.disposed || generation !== this.generation) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const mimeType = pickMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      throw new MicError('unsupported', 'MediaRecorder construction failed');
    }

    this.stream = stream;
    this.recorder = recorder;
    this.chunks = [];
    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) this.chunks.push(event.data);
    };

    try {
      recorder.start();
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
      this.recorder = null;
      throw new MicError('failed', 'MediaRecorder.start failed');
    }
    this.startedAt = Date.now();
  }

  /** Stop capturing and resolve with the finished take (or null if empty). */
  stop(): Promise<Recording | null> {
    if (this.stopping) return this.stopping;
    const recorder = this.recorder;
    if (!recorder) return Promise.resolve(null);

    const durationMs = Math.max(0, Date.now() - this.startedAt);
    const mimeType = recorder.mimeType || pickMimeType();

    const finalize = (): Recording | null => {
      this.stream?.getTracks().forEach((track) => track.stop());
      this.stream = null;
      this.recorder = null;
      this.stopping = null;
      const chunks = this.chunks;
      this.chunks = [];
      if (chunks.length === 0) return null;

      const blob = new Blob(chunks, { type: mimeType });
      this.revoke();
      const url = URL.createObjectURL(blob);
      this.url = url;
      const extension = extensionFor(mimeType);
      return {
        blob,
        url,
        mimeType,
        extension,
        durationMs,
        fileName: `karaoke-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`,
      };
    };

    if (recorder.state === 'inactive') return Promise.resolve(finalize());

    this.stopping = new Promise<Recording | null>((resolve) => {
      recorder.onstop = () => resolve(finalize());
      recorder.stop();
    });
    return this.stopping;
  }

  /** Drop the current take without producing a file; also frees the mic. */
  cancel(): void {
    this.generation += 1;
    const recorder = this.recorder;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* already stopped */ }
      }
    }
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.stopping = null;
    this.revoke();
  }

  /** Call on unmount: releases the mic and revokes the object URL. */
  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private revoke(): void {
    if (this.url) {
      try { URL.revokeObjectURL(this.url); } catch { /* already gone */ }
      this.url = null;
    }
  }
}

/* ── take upload + timing score (pure where possible) ──────────────────── */

/**
 * Stable, dependency-free fingerprint of the synced-lyrics snapshot a take was
 * sung against (FNV-1a over UTF-16 code units → 8 hex chars). The server stores
 * it with the take; changing the lyrics means a different snapshot hash.
 */
export function hashLyrics(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Read a recorded Blob as bare base64 (no `data:` prefix) for the JSON upload. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('reader returned no data'));
        return;
      }
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('could not read recording'));
    reader.readAsDataURL(blob);
  });
}

/** Minimal shape needed from a parsed LRC cue: `at` is in seconds (LrcLine.at). */
export interface TimedCue {
  at: number;
}

/** One observed active-line change, measured on the recording clock. */
export interface LineChange {
  lineIndex: number;
  atMs: number;
}

export interface TimingReport {
  /** 0–100: each cue contributes 1 when hit exactly, 0 when missed or off by the tolerance. */
  score: number;
  hits: number;
  missed: number;
  expected: number;
  meanAbsErrorMs: number;
}

/**
 * Simple, pure timing score: compare each active-line change to the cue's real
 * time. A line is credited once (the first in-tolerance change); a late or
 * absent line earns proportionally less. `changes` and `cues` are never mutated.
 */
export function timingScore(
  cues: readonly TimedCue[],
  changes: readonly LineChange[],
  toleranceMs = 700,
): TimingReport {
  const tolerance = Number.isFinite(toleranceMs) && toleranceMs > 0 ? toleranceMs : 700;
  const errors: number[] = [];
  const credited = new Set<number>();
  for (const change of changes) {
    if (!Number.isInteger(change.lineIndex) || credited.has(change.lineIndex)) continue;
    const cue = cues[change.lineIndex];
    if (!cue || !Number.isFinite(cue.at) || !Number.isFinite(change.atMs) || change.atMs < 0) continue;
    const error = Math.abs(change.atMs - cue.at * 1000);
    if (error <= tolerance) {
      credited.add(change.lineIndex);
      errors.push(error);
    }
  }
  const earned = errors.reduce((sum, error) => sum + (1 - error / tolerance), 0);
  const expected = cues.length;
  const score = expected === 0
    ? 0
    : Math.max(0, Math.min(100, Math.round((earned / expected) * 100)));
  const sum = errors.reduce((acc, error) => acc + error, 0);
  return {
    score,
    hits: errors.length,
    missed: Math.max(0, expected - errors.length),
    expected,
    meanAbsErrorMs: errors.length > 0 ? Math.round(sum / errors.length) : 0,
  };
}
