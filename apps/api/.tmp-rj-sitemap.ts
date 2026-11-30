import 'dotenv/config';
const COOKIE = process.env.JAMIO_IMPORT_COOKIE ?? '';
const UA = process.env.JAMIO_IMPORT_USER_AGENT || 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
const get = async (u: string) => {
  const r = await fetch(u, { headers: { Cookie: COOKIE, 'User-Agent': UA } });
  return { status: r.status, body: await r.text() };
};
const root = await get('https://play.radiojavan.com/sitemap.xml');
console.log('root:', root.status, root.body.slice(0, 400));
const locs = [...root.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
console.log('locs:', locs.length, locs.slice(0, 6));
for (const u of locs.slice(0, 3)) {
  const sub = await get(u);
  const n = (sub.body.match(/<loc>/g) ?? []).length;
  console.log(`\n${u}\n  ${sub.status} ${sub.body.length}B urls=${n}`);
  const sample = [...new Set([...sub.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]))].slice(0, 4);
  console.log('  sample:', sample.join(' | '));
}
process.exit(0);
