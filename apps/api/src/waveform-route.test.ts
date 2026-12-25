import { test, before, after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { IMPORT_ROOT } from './lib/media-input';
import { WAVEFORM_BINS } from './lib/waveform';

/**
 * HTTP-level tests for `GET /api/v1/tracks/:id/waveform`. They need the live
 * database (like http.test.ts) and are skipped without `DATABASE_URL`.
 *
 * The point of these cases is what the route must *not* do: spawn ffmpeg for a
 * row that has no measurable input, and re-measure a row that already carries
 * peaks.
 */
let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const created: string[] = [];

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;
});

after(async () => {
  if (!db || !app) return;
  await prisma.track.deleteMany({ where: { id: { in: created } } }).catch(() => undefined);
  await app.close();
});

const withDb = (name: string, fn: (t: TestContext) => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn(t);
  });

withDb('a track whose stream path is served by us has no measurable source', async () => {
  const track = await prisma.track.create({
    data: {
      slug: `wf-unmeasurable-${stamp}`,
      title: `Unmeasurable ${stamp}`,
      artistName: 'Waveform Test',
      streamUrl: `/api/v1/media/wf-unmeasurable-${stamp}`,
      sourceId: `wf-unmeasurable-${stamp}`,
    },
  });
  created.push(track.id);

  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}/waveform` });
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { error: 'no measurable audio source for this track' });

  // Honest null: a refused measurement must not be stored as a flat line.
  const row = await prisma.track.findUnique({ where: { id: track.id }, select: { waveform: true } });
  assert.equal(row?.waveform, null);
});

withDb('a cached waveform answers 200 straight from the database', async () => {
  const bins = [0, 12, 48, 100, 7];
  const track = await prisma.track.create({
    data: {
      slug: `wf-cached-${stamp}`,
      title: `Cached ${stamp}`,
      artistName: 'Waveform Test',
      // Deliberately unmeasurable: a cached row must never need the audio.
      streamUrl: `/api/v1/media/wf-cached-${stamp}`,
      sourceId: `wf-cached-${stamp}`,
      waveform: bins,
    },
  });
  created.push(track.id);

  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}/waveform` });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { bins });
  // ...and the cached value is untouched.
  const row = await prisma.track.findUnique({ where: { id: track.id }, select: { waveform: true } });
  assert.deepEqual(row?.waveform, bins);
});

/** Generate a 2 s tone with the same binary the route will decode it with. */
function makeTone(bin: string, file: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const child = spawn(bin, [
      '-hide_banner', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=44100',
      '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', file,
    ], { windowsHide: true });
    let failed = false;
    child.on('error', () => { failed = true; resolve(false); });
    child.on('close', (code) => resolve(!failed && code === 0));
  });
}

withDb('a measurable local file is profiled once, persisted, then served from the row', async (t) => {
  // The route only reads files inside KANZHE_IMPORT_ROOT, so the fixture lives in
  // a throwaway subdirectory of it (removed in `finally`).
  const dir = path.join(IMPORT_ROOT, `.waveform-test-${stamp}`);
  const file = path.join(dir, 'tone.mp3');
  try {
    await mkdir(dir, { recursive: true });
    if (!(await makeTone(process.env.FFMPEG_PATH ?? 'ffmpeg', file))) {
      t.skip('ffmpeg with libmp3lame is not available');
      return;
    }
    const track = await prisma.track.create({
      data: {
        slug: `wf-measured-${stamp}`,
        title: `Measured ${stamp}`,
        artistName: 'Waveform Test',
        sourceUrl: file,
        // The stream path is not measurable; only the import-root file is.
        streamUrl: `/api/v1/media/wf-measured-${stamp}`,
        sourceId: `wf-measured-${stamp}`,
      },
    });
    created.push(track.id);

    const first = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}/waveform` });
    assert.equal(first.statusCode, 200, first.body);
    const { bins } = first.json() as { bins: number[] };
    assert.equal(bins.length, WAVEFORM_BINS);
    assert.ok(bins.every((v) => Number.isInteger(v) && v >= 0 && v <= 100));
    assert.ok(Math.max(...bins) > 0, 'a real tone must not profile as silence');

    const row = await prisma.track.findUnique({ where: { id: track.id }, select: { waveform: true } });
    assert.deepEqual(row?.waveform, bins, 'the computed peaks are persisted on the row');

    // Removing the audio proves the second answer came from the database: a
    // recompute would now find nothing measurable and answer 404.
    await rm(file, { force: true });
    const second = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}/waveform` });
    assert.equal(second.statusCode, 200, second.body);
    assert.deepEqual(second.json(), { bins });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

withDb('an unknown track answers 404', async () => {
  const res = await app!.inject({ method: 'GET', url: '/api/v1/tracks/no-such-track/waveform' });
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { error: 'not found' });
});

withDb('the public track payload does not carry waveform', async () => {
  const track = await prisma.track.create({
    data: {
      slug: `wf-payload-${stamp}`,
      title: `Payload ${stamp}`,
      artistName: 'Waveform Test',
      streamUrl: `/api/v1/media/wf-payload-${stamp}`,
      sourceId: `wf-payload-${stamp}`,
      waveform: [1, 2, 3],
    },
  });
  created.push(track.id);

  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}` });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { track: Record<string, unknown> };
  assert.equal('waveform' in body.track, false, 'waveform travels only through its own endpoint');
});
