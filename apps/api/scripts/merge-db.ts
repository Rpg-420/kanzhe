/* eslint-disable no-console */
/**
 * Merge one Jamio database into another without destroying either side.
 *
 * `jamio_fresh` (source) holds the real archive; `jamiomusic` (target) is the older
 * database the other agent works with. Same schema, parents before children, and
 * `ON CONFLICT DO NOTHING` so an existing row always wins: nothing is deleted or
 * updated, and every table the target already fills keeps its rows.
 *
 * Usage: SRC=... DST=... tsx scripts/merge-db.ts [--dry] [--backup <dir>]
 */
import { PrismaClient } from '@prisma/client';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = process.env.SRC;
const DST = process.env.DST;
if (!SRC || !DST) {
  console.error('SRC and DST must be set');
  process.exit(1);
}
const dryRun = process.argv.includes('--dry');
const backupIdx = process.argv.indexOf('--backup');
const backupDir = backupIdx > -1 ? process.argv[backupIdx + 1] : null;

// Parents before children. `_prisma_migrations` is deliberately untouched: the two
// databases have their own histories and copying it would corrupt both.
const TABLE_ORDER = [
  'Artist',
  'User',
  'Profile',
  'SourceConfig',
  'Config',
  'Track',
  'TrackArtist',
  'TrackVariant',
  'Playlist',
  'PlaylistItem',
  'PodcastShow',
  'PodcastEpisode',
  'PodcastSubscription',
  'ArtistFollow',
  'UserFollow',
  'LastfmLink',
  'TelegramLink',
  'Like',
  'ProfileLike',
  'ProfilePlay',
  'PlayEvent',
  'Scrobble',
  'StreamResolution',
  'IngestJob',
  'ScheduledJob',
  'DownloadTask',
  'DeviceSync',
  'AuditLog',
  'Room',
  'RoomMember',
  'RoomMessage',
  'RoomQueueItem',
  'PlaylistRule',
  'PlaylistMember',
  'PlaylistReaction',
  'TrackComment',
  'Webhook',
  'WebhookDelivery',
];

// Sessions are per-database credentials: copying them would hand one database's
// logins to the other. ApiKey is a secret with a unique label per install.
const SKIP = new Set(['_prisma_migrations', 'Session', 'ApiKey', 'SearchQuery', 'Approval']);

const src = new PrismaClient({ datasources: { db: { url: SRC } } } as never);
const dst = new PrismaClient({ datasources: { db: { url: DST } } } as never);

type Col = { name: string; udt: string; nullable: unknown };

async function columns(client: PrismaClient, table: string): Promise<Col[]> {
  return (await client.$queryRawUnsafe(
    `select column_name as name, udt_name as udt, is_nullable as nullable
       from information_schema.columns
      where table_schema = 'public' and table_name = $1
      order by ordinal_position`,
    table,
  )) as Col[];
}

function quote(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

function literal(value: unknown, udt: string): string {
  if (value === null || value === undefined) return 'NULL';
  if (udt === 'bool') return value ? 'TRUE' : 'FALSE';
  if (udt === 'json' || udt === 'jsonb') return `${quote(JSON.stringify(value))}::${udt}`;
  if (['int2', 'int4', 'int8', 'float4', 'float8', 'numeric'].includes(udt)) return String(value);
  if (['timestamptz', 'timestamp', 'date'].includes(udt)) {
    const iso = value instanceof Date ? value.toISOString() : String(value);
    return `${quote(iso)}::${udt}`;
  }
  if (Array.isArray(value)) {
    const items = value.map((v) => (v === null ? 'NULL' : quote(String(v)))).join(',');
    return `ARRAY[${items}]::${udt.replace(/^_/, '')}[]`;
  }
  if (typeof value === 'object') return `${quote(JSON.stringify(value))}::jsonb`;
  return quote(String(value));
}

async function count(client: PrismaClient, table: string): Promise<number> {
  const rows = (await client.$queryRawUnsafe(`select count(*)::int as c from "${table}"`)) as Array<{ c: number }>;
  return rows[0]?.c ?? 0;
}

/**
 * Track.artistId is a foreign key into this database's own Artist rows, and roughly
 * 300 artists collide on slug — so they are skipped by ON CONFLICT and their source
 * ids never exist here. Every track pointing at one of them failed its insert and
 * took 199 innocent rows down with it. Remap by slug, the field both sides agree on.
 */
let artistRemap = new Map<string, string>();

async function buildArtistRemap() {
  const srcRows = (await src.$queryRawUnsafe(`select id, slug from "Artist"`)) as Array<{ id: string; slug: string }>;
  const dstRows = (await dst.$queryRawUnsafe(`select id, slug from "Artist"`)) as Array<{ id: string; slug: string }>;
  const bySlug = new Map(dstRows.map((r) => [r.slug, r.id]));
  artistRemap = new Map();
  for (const row of srcRows) {
    const target = bySlug.get(row.slug);
    if (target) artistRemap.set(row.id, target);
  }
  console.log(`artist remap: ${artistRemap.size} of ${srcRows.length} map to an existing row by slug`);
}

function remapRows(table: string, rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  if (table !== 'Track' && table !== 'TrackArtist' && table !== 'Playlist' && table !== 'ProfilePlay') return rows;
  const out: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const artistId = row.artistId as string | undefined;
    if (artistId && artistRemap.has(artistId)) row.artistId = artistRemap.get(artistId);
    else if (artistId && !artistRemap.has(artistId)) {
      // Not in this database at all: drop the pointer rather than the row.
      row.artistId = null;
    }
    out.push(row);
  }
  return out;
}

async function main() {
  const results: Array<{ table: string; source: number; inserted: number; before: number; after: number }> = [];

  if (backupDir) {
    mkdirSync(backupDir, { recursive: true });
    for (const table of TABLE_ORDER) {
      const rows = (await dst.$queryRawUnsafe(`select * from "${table}"`)) as unknown[];
      writeFileSync(join(backupDir, `${table}.json`), JSON.stringify(rows));
    }
    console.log(`backup written to ${backupDir}`);
  }

  for (const table of TABLE_ORDER) {
    if (SKIP.has(table)) continue;
    const cols = await columns(src, table);
    if (cols.length === 0) continue;
    const before = await count(dst, table);
    const rows = (await src.$queryRawUnsafe(`select * from "${table}"`)) as Array<Record<string, unknown>>;
    if (rows.length === 0) {
      results.push({ table, source: 0, inserted: 0, before, after: before });
      continue;
    }

    const names = cols.map((c) => `"${c.name}"`).join(', ');
    const remapped = remapRows(table, rows);
    let inserted = 0;
    let skipped = 0;
    const batchSize = 200;
    for (let i = 0; i < remapped.length; i += batchSize) {
      const batch = remapped.slice(i, i + batchSize);
      const values = batch.map((row) => `(${cols.map((c) => literal(row[c.name], c.udt)).join(', ')})`).join(',\n');
      const sql = `INSERT INTO "${table}" (${names}) VALUES ${values} ON CONFLICT DO NOTHING`;
      if (dryRun) continue;
      try {
        inserted += await dst.$executeRawUnsafe(sql);
      } catch {
        // One bad foreign key must not cost the other 199 rows: retry singly.
        for (const row of batch) {
          const single = `INSERT INTO "${table}" (${names}) VALUES (${cols
            .map((c) => literal(row[c.name], c.udt))
            .join(', ')}) ON CONFLICT DO NOTHING`;
          try {
            inserted += await dst.$executeRawUnsafe(single);
          } catch {
            skipped += 1;
          }
        }
      }
    }
    const after = dryRun ? before : await count(dst, table);
    results.push({ table, source: rows.length, inserted, before, after });
    console.log(`${table}: source ${rows.length}, inserted ${inserted}, skipped ${skipped}, ${before} -> ${after}`);
    if (table === 'Artist') await buildArtistRemap();
  }

  console.log('\nsummary');
  for (const r of results) {
    if (r.source > 0 || r.inserted > 0) console.log(`  ${r.table.padEnd(20)} ${r.before} -> ${r.after}  (+${r.inserted})`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await src.$disconnect();
    await dst.$disconnect();
  });
