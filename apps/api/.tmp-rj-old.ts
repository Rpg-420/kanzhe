import 'dotenv/config';
const COOKIE = process.env.JAMIO_IMPORT_COOKIE ?? '';
const UA = process.env.JAMIO_IMPORT_USER_AGENT || 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
const targets = [
  'https://www.radiojavan.com/artist/shadmehr-aghili',
  'https://play.radiojavan.com/artists',
  'https://play.radiojavan.com/sitemap.xml',
];
for (const url of targets) {
  try {
    const res = await fetch(url, { headers: { Cookie: COOKIE, 'User-Agent': UA, Accept: 'text/html,application/xml' }, redirect: 'follow' });
    const body = await res.text();
    const imgs = [...new Set([...body.matchAll(/https:\/\/assets\.rjassets\.com\/(static\/(?:artists|app)[^"'\\s)]+)/g)].map(m => m[1]))];
    const og = body.match(/property="og:image"\s+content="([^"]+)"/);
    console.log(`${url}\n  ${res.status} ${body.length}B | og:image=${og ? og[1] : 'none'}`);
    console.log('  artist assets:', imgs.slice(0, 4).join(' | ') || 'none');
  } catch (e) { console.log(`${url}\n  FAILED ${(e as Error).message.slice(0, 60)}`); }
}
process.exit(0);
