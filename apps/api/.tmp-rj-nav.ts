import 'dotenv/config';
const COOKIE = process.env.JAMIO_IMPORT_COOKIE ?? '';
const UA = process.env.JAMIO_IMPORT_USER_AGENT || 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
const html = await (await fetch('https://play.radiojavan.com/', { headers: { Cookie: COOKIE, 'User-Agent': UA } })).text();
const links = [...new Set([...html.matchAll(/href="(\/[a-z0-9\/_-]{2,50})"/gi)].map(m => m[1]))];
console.log('internal links:', links.length);
console.log(links.filter(l => !l.startsWith('/_next')).slice(0, 40).join('\n'));
process.exit(0);
