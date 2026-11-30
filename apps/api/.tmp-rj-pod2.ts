import 'dotenv/config';
const COOKIE = process.env.JAMIO_IMPORT_COOKIE ?? '';
const UA = process.env.JAMIO_IMPORT_USER_AGENT || 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
const H = { Cookie: COOKIE, 'User-Agent': UA };
for (const url of ['https://play.radiojavan.com/browse/podcasts', 'https://play.radiojavan.com/podcast/show/time-lapse', 'https://play.radiojavan.com/podcast/time-lapse-21']) {
  const res = await fetch(url, { headers: H });
  const html = await res.text();
  const shows = [...new Set([...html.matchAll(/\/podcast\/show\/([a-z0-9-]{2,50})/gi)].map(m => m[1]))];
  const eps = [...new Set([...html.matchAll(/\/podcast\/(?!show\/)([a-z0-9-]{2,60})/gi)].map(m => m[1]))];
  const mp3 = [...new Set([...html.matchAll(/https:\/\/[^"'\\s]+\.mp3[^"'\\s]*/g)].map(m => m[0]))];
  const og = html.match(/property="og:(?:title|image)" content="([^"]+)"/g);
  const ld = html.match(/application\/ld\+json[^>]*>(\{[\s\S]{0,300}?\})</);
  console.log(`\n${url}\n  ${res.status} ${html.length}B | shows=${shows.length} [${shows.slice(0,4)}] | eps=${eps.length} [${eps.slice(0,4)}] | mp3=${mp3.length}`);
  if (mp3[0]) console.log('  mp3:', mp3[0].slice(0, 90));
  if (og) console.log('  og:', og.slice(0, 2).join(' ; ').slice(0, 200));
  if (ld) console.log('  ld:', ld[1].slice(0, 200));
}
process.exit(0);
