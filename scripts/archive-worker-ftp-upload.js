// Hot FTP upload helper for the off-Iran archive worker (basic-ftp).
// Usage: node ftp-upload.js <key> <file> [envPath]
const fs = require('fs');
const path = require('path');
const { Client } = require('basic-ftp');
const envFile = process.argv[4] || process.env.ARCHIVE_ENV_FILE || '/opt/kanzhe-archive/.env';
const env = {};
for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const s = line.trim(); if (!s || s.startsWith('#') || !s.includes('=')) continue;
  const i = s.indexOf('='); env[s.slice(0, i).trim()] = s.slice(i + 1).trim().replace(/^["']|["']$/g, '');
}
async function main() {
  const [key, file] = process.argv.slice(2, 4);
  if (!key || !file) { console.error('usage: ftp-upload.js <key> <file>'); process.exit(2); }
  const root = '/' + (env.MEDIA_HOT_FTP_ROOT || '/').replace(/^\/+|\/+$/g, '');
  const rootPath = root === '//' ? '/' : root;
  const remote = rootPath === '/' ? '/' + key : rootPath + '/' + key;
  const expected = fs.statSync(file).size;
  // Long uploads over a slow link keep the data socket busy; a short control
  // timeout made basic-ftp drop the connection mid-upload.
  const client = new Client(240000);
  try {
    const opts = { host: env.MEDIA_HOT_FTP_HOST, port: Number(env.MEDIA_HOT_FTP_PORT || 21), user: env.MEDIA_HOT_FTP_USER, password: env.MEDIA_HOT_FTP_PASS, secure: env.MEDIA_HOT_FTP_TLS !== 'false' };
    if (env.MEDIA_HOT_FTP_ALLOW_SELF_SIGNED === 'true') opts.secureOptions = { rejectUnauthorized: false };
    await client.access(opts);
    await client.cd(rootPath);
    try { const existing = await client.size(remote); if (existing === expected) { console.log(JSON.stringify({ ok: true, skipped: true, size: expected })); return; } } catch {}
    await client.ensureDir(path.posix.dirname(remote));
    const tmp = remote + '.part-' + process.pid + '-' + Date.now().toString(36);
    try {
      await client.uploadFrom(file, tmp);
      const uploaded = await client.size(tmp);
      if (uploaded !== expected) throw new Error(`size mismatch local=${expected} remote=${uploaded}`);
      try { await client.remove(remote); } catch {}
      await client.rename(tmp, remote);
    } catch (e) { try { await client.remove(tmp); } catch {} throw e; }
    console.log(JSON.stringify({ ok: true, skipped: false, size: expected, key }));
  } finally { client.close(); }
}
main().catch((e) => { console.error(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 240) })); process.exit(1); });
