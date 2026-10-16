/* Verify the Telegram bot token (token itself never printed). */
import fs from 'node:fs';
const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/^TELEGRAM_BOT_TOKEN=(.+)$/m);
if (!m) { console.log('TOKEN NOT FOUND in .env'); process.exit(1); }
const t = m[1].trim();
console.log('token found, length', t.length);
const j = await fetch(`https://api.telegram.org/bot${t}/getMe`).then((r) => r.json());
console.log('getMe ok:', j.ok, '| bot:', j.result?.username, '| name:', j.result?.first_name);
const upd = await fetch(`https://api.telegram.org/bot${t}/getUpdates?limit=3`).then((r) => r.json());
console.log('pending updates:', Array.isArray(upd.result) ? upd.result.length : upd);
