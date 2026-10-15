/* Live WS test: two users in one room; A adds → B receives the snapshot. */
import { readFileSync } from 'node:fs';

const A = (JSON.parse(readFileSync('C:/Users/Ahmad/AppData/Local/hermes/cache/scratch/tok.json', 'utf8')) as { token: string }).token;
const base = 'http://localhost:4001';

(async () => {
  // guest login (proper UTF-8 through fetch)
  const G = (await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'guest@jamiomusic.ir', password: 'guest-guest-1' }),
  }).then((r) => r.json())).token as string;
  console.log('guest login:', Boolean(G));

  const createRes = await fetch(`${base}/api/v1/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + A },
    body: JSON.stringify({ title: 'WS test' }),
  });
  const createData = await createRes.json();
  console.log('create room:', createRes.status, JSON.stringify(createData).slice(0, 120));
  const room = createData.room;

  const joinRes = await fetch(`${base}/api/v1/rooms/join`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + G },
    body: JSON.stringify({ code: room.code }),
  });
  console.log('guest join:', joinRes.status);

  const tracks = (await fetch(`${base}/api/v1/tracks`).then((r) => r.json())).tracks;
  const t = tracks[0];

  const ws = new WebSocket(`ws://localhost:4001/api/v1/rooms/ws?token=${G}`);
  let snapshots = 0;
  let sawTrack = false;
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.type === 'room') {
      snapshots += 1;
      if (d.room.queue.some((q: { track: { id: string } }) => q.track.id === t.id)) sawTrack = true;
    }
  };
  await new Promise<void>((r) => { ws.onopen = () => r(); });

  const wsA = new WebSocket(`ws://localhost:4001/api/v1/rooms/ws?token=${A}`);
  await new Promise<void>((r) => { wsA.onopen = () => r(); });
  await new Promise((r) => setTimeout(r, 300));
  wsA.send(JSON.stringify({ type: 'add', trackId: t.id }));

  await new Promise((r) => setTimeout(r, 1500));
  console.log('B snapshots:', snapshots, '| saw added track:', sawTrack);
  ws.close(); wsA.close();
  process.exit(sawTrack ? 0 : 1);
})();
