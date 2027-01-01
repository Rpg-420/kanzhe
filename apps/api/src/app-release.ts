/**
 * The published Android build, served from the API.
 *
 * A sideloaded app cannot update itself, and this deployment updates by
 * `scp`-ing a new APK to `/music/downloads`. That left users with no way to know
 * a newer build exists: they had to be told out of band. The release script
 * writes `release.json` next to the APKs on every publish, and this endpoint
 * exposes it so the phone can say «نسخهٔ تازه موجود است» with the right file for
 * its ABI.
 *
 * Kept deliberately dumb and public: version metadata is not a secret, and a
 * stale or missing file must degrade to «unknown» rather than an error.
 */
import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';

export interface AppRelease {
  versionCode: number;
  versionName: string;
  /** arm64-v8a build — the default download for modern devices. */
  apkUrl: string | null;
  /** 32-bit build, for older phones. */
  apkUrl32: string | null;
  /** Universal build, for anything unusual. */
  apkUrlUniversal: string | null;
  /** Android App Bundle for store uploads (Google Play / Bazaar / Myket). */
  aabUrl: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  notes: string | null;
  publishedAt: string | null;
}

const RELEASE_FILE = (process.env.APP_RELEASE_FILE ?? '/music/downloads/release.json').trim();

/** Bounded cache: the file changes only when a build is published. */
let cached: { at: number; value: AppRelease | null } | null = null;
const CACHE_MS = 60_000;

export async function readPublishedRelease(): Promise<AppRelease | null> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const raw = await readFile(RELEASE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<AppRelease>;
    const value: AppRelease = {
      versionCode: Number(parsed.versionCode) || 0,
      versionName: String(parsed.versionName ?? ''),
      apkUrl: parsed.apkUrl ?? null,
      apkUrl32: parsed.apkUrl32 ?? null,
      apkUrlUniversal: parsed.apkUrlUniversal ?? null,
      aabUrl: parsed.aabUrl ?? null,
      sha256: parsed.sha256 ?? null,
      sizeBytes: Number(parsed.sizeBytes) || null,
      notes: parsed.notes ?? null,
      publishedAt: parsed.publishedAt ?? null,
    };
    cached = { at: Date.now(), value };
    return value;
  } catch {
    cached = { at: Date.now(), value: null };
    return null;
  }
}

export async function registerAppReleaseRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/app/release', async () => {
    const release = await readPublishedRelease();
    // The update policy is optional metadata: a missing DB row or an offline
    // table must never turn the release feed into an error.
    const { getMobileAppConfig } = await import('./config');
    const { publicUpdatePolicy } = await import('./lib/mobile-update');
    const cfg = await getMobileAppConfig().catch(() => null);
    return { ok: true, release, policy: publicUpdatePolicy(cfg) };
  });
}
