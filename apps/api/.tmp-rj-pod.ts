import 'dotenv/config';
const COOKIE = process.env.JAMIO_IMPORT_COOKIE ?? '';
const UA = process.env.JAMIO_IMPORT_USER_AGENT || 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
const H = { Cookie: COOKIE, 'User-Agent': UA, Accept: 'text/html' };
for (const url of ['https://play.radiojavan.com/podcasts', 'https://play.radiojavan.com/podcast', 'https://play.radiojavan.com/podcasts/']) {
  const res = await fetch(url, { headers: H, redirect: 'follow' });
  const html = await res.text();
  const links = [...new Set([...html.matchAll(/\/podcast\/([a-z0-9-]{3,60})/gi)].map(m => m[1]))];
  const mp3 = [...new Set([...html.matchAll(/https:\/\/[^"'\s]+\.mp3/g)].map(m => m[0]))];
  console.log(`${url} -> ${res.status} ${html.length}B | podcast links=${links.length} ${links.slice(0,5).join(',')} | mp3=${mp3.length}`);
}
process.exit(0);
