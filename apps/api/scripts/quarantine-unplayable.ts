import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

/**
 * Quarantine tracks whose audio cannot be fetched.
 *
 * A dead file is a catalogue fact, not a reason to lose the row: the metadata,
 * cover and credits are still true, so the row is kept and hidden from public
 * lists instead (see `publicTracks` in src/lib.ts). Nothing is deleted, and
 * `--restore` puts everything back.
 *
 * Only direct http(s) files are probed. A `/api/v1/...` stream resolves through
 * this API on demand (and a YouTube resolve costs ~10s), so probing those here
 * would measure our resolver, not the file.
 *
 * A 403/503 that is a Cloudflare challenge says the PROBER's address is
 * blocked, not that the file is gone (Audius answers 403 to the server but
 * serves a phone), so those rows are counted apart and never hidden.
 *
 *   npx tsx scripts/quarantine-unplayable.ts [--apply] [--restore] [limit]
 */
const apply = process.argv.includes('--apply');
const restore = process.argv.includes('--restore');
const limitArg = process.argv.slice(2).find((a) => /^\d+$/.test(a));
const limit = Math.max(1, Number(limitArg ?? 20000));
const CONCURRENCY = 8;
const UA =
  process.env.KANZHE_IMPORT_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const db = new PrismaClient();

/** A short range request: the file exists and serves bytes, or it does not. */
async function probeOnce(url: string): Promise<{ ok: boolean; reason?: string }> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-2047', 'User-Agent': UA, Referer: 'https://play.radiojavan.com/' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 200 || res.status === 206) {
      const buf = await res.arrayBuffer().catch(() => new ArrayBuffer(0));
      await res.body?.cancel().catch(() => undefined);
      if (buf.byteLength > 0) return { ok: true };
      return { ok: false, reason: 'empty-body' };
    }
    if (res.status === 403 || res.status === 503) {
      // A Cloudflare challenge is about the PROBER's address, not the file:
      // Audius answers 302 from a phone while the Iranian server gets 403.
      // Such a row must never be hidden on this evidence.
      const body = await res.text().catch(() => '');
      if (/cloudflare|cf-error|Just a moment|Attention Required/i.test(body)) {
        return { ok: false, reason: 'blocked' };
      }
      return { ok: false, reason: `http-${res.status}` };
    }
    return { ok: false, reason: `http-${res.status}` };
  } catch (error) {
    const message = (error as Error)?.name === 'TimeoutError' ? 'timeout' : 'network';
    return { ok: false, reason: message };
  }
}

/**
 * A timeout or a dropped connection is the network's mood, not a fact about the
 * file: retried once before a row is called dead. A 4xx/5xx answer is a fact and
 * is never retried.
 */
async function probe(url: string): Promise<{ ok: boolean; reason?: string }> {
  const first = await probeOnce(url);
  if (first.ok || (first.reason !== 'timeout' && first.reason !== 'network')) return first;
  await new Promise((resolve) => setTimeout(resolve, 800));
  return probeOnce(url);
}

async function main(): Promise<void> {
  if (restore) {
    // Only rows this script hid: the reason carries its own prefix, so a row the
    // crawler hid on purpose (import-junk-title) is never made public again.
    if (!apply) {
      const candidates = await db.track.count({ where: { hiddenFromPublic: true, hiddenReason: { startsWith: 'quarantine:' } } });
      console.log(`[dry run] would restore ${candidates} quarantined tracks`);
      return;
    }
    const restored = await db.track.updateMany({
      where: { hiddenFromPublic: true, hiddenReason: { startsWith: 'quarantine:' } },
      data: { hiddenFromPublic: false, hiddenReason: null },
    });
    console.log(`restored ${restored.count} quarantined tracks`);
    return;
  }

  const rows = await db.track.findMany({
    where: {
      hiddenFromPublic: false,
      streamUrl: { startsWith: 'http' },
    },
    select: { id: true, title: true, artistName: true, streamUrl: true, source: true },
    take: limit,
  });
  console.log(`${apply ? '' : '[dry run] '}probing ${rows.length} direct streams with concurrency ${CONCURRENCY}`);

  let cursor = 0;
  let ok = 0;
  let blocked = 0;
  const dead: Array<{ id: string; reason: string; title: string; artist: string }> = [];

  const worker = async () => {
    while (cursor < rows.length) {
      const row = rows[cursor];
      cursor += 1;
      if (!row?.streamUrl) continue;
      const result = await probe(row.streamUrl);
      if (result.ok) {
        ok += 1;
      } else if (result.reason !== 'http-404' && result.reason !== 'http-410') {
        blocked += 1;
      } else {
        dead.push({ id: row.id, reason: result.reason ?? 'unknown', title: row.title, artist: row.artistName });
      }
      if ((ok + dead.length) % 200 === 0) {
        console.log(`  … ${ok} playable / ${dead.length} dead of ${cursor}`);
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const byReason = dead.reduce<Record<string, number>>((acc, row) => {
    acc[row.reason] = (acc[row.reason] ?? 0) + 1;
    return acc;
  }, {});
  console.log(`playable ${ok}, dead ${dead.length}, blocked by the prober's address ${blocked} (kept)`, byReason);
  for (const row of dead.slice(0, 5)) console.log(`  · ${row.artist} — ${row.title} (${row.reason})`);

  if (apply && dead.length > 0) {
    // Count what was ACTUALLY hidden, not what we attempted: a failed update used
    // to be swallowed and the summary still claimed `quarantined N`, reporting rows
    // as hidden in the catalogue when they never were. A failed hide is a real
    // operational problem (a dead row stays playable) so surface it.
    let hiddenNow = 0;
    let failedHide = 0;
    for (const row of dead) {
      try {
        await db.track.update({ where: { id: row.id }, data: { hiddenFromPublic: true, hiddenReason: `quarantine:${row.reason}` } });
        hiddenNow += 1;
      } catch (err) {
        failedHide += 1;
        console.warn(`  quarantine hide failed for ${row.artist} — ${row.title} (${row.id}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const hidden = await db.track.count({ where: { hiddenFromPublic: true } });
    console.log(`quarantined ${hiddenNow} of ${dead.length} tracks${failedHide ? ` | FAILED to hide: ${failedHide}` : ''} | hidden in catalogue now: ${hidden}`);
  }
}

try {
  await main();
} finally {
  await db.$disconnect();
}
