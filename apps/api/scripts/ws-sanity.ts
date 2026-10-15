/* Quick WS sanity against the running :4001 (uses the existing guest account's room). */
import { readFileSync } from 'node:fs';
const A = (JSON.parse(readFileSync('C:/Users/Ahmad/AppData/Local/hermes/cache/scratch/tok.json', 'utf8')) as { token: string }).token;
const ws = new WebSocket(`ws://localhost:4001/api/v1/rooms/ws?token=${A}`);
ws.onmessage = (e) => { const d = JSON.parse(e.data); console.log('WS snapshot OK:', d.type, '| queue:', d.room?.queue?.length ?? 0); ws.close(); process.exit(0); };
ws.onerror = () => { console.log('WS error (probably not in a room — acceptable)'); process.exit(2); };
setTimeout(() => { console.log('timeout'); process.exit(1); }, 8000);
