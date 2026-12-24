// Fills searchText / searchFold / slug for aparat-import rows using the repo's canonical
// normaliser (apps/api/src/lib/search-core.ts) — never a second copy.
// Usage: npx tsx tools/music-catalog/gen_search_fields.ts in.json out.json
import fs from 'node:fs';
import { buildTrackSearchText, foldConsonants } from '../../apps/api/src/lib/search-core';
import { slugify } from '../../apps/api/src/lib';

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error('usage: gen_search_fields.ts in.json out.json');
  process.exit(2);
}
const rows = JSON.parse(fs.readFileSync(inPath, 'utf8')) as Array<{ apmId: string; title: string; artistName: string; [k: string]: unknown }>;
for (const r of rows) {
  r.searchText = buildTrackSearchText(r.title, r.artistName);
  r.searchFold = foldConsonants(`${r.title} ${r.artistName}`);
  const base = slugify(`${r.artistName} ${r.title}`).slice(0, 60).replace(/-+$/, '') || 'track';
  r.slug = `apm-${base}-${r.apmId}`.slice(0, 90);
}
fs.writeFileSync(outPath, JSON.stringify(rows));
console.log(JSON.stringify({ n: rows.length }));
