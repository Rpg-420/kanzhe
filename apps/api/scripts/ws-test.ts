/**
 * Live WS test: two users in one room; A adds a track → B receives the snapshot.
 *
 * Portable: user A comes from KANZHE_EMAIL / KANZHE_PASSWORD and user B from
 * KANZHE_GUEST_EMAIL / KANZHE_GUEST_PASSWORD (all required — no hard-coded guest
 * credentials). Both sockets authenticate with a first message — tokens never
 * ride in the URL, and no machine-local token file is read.
 *
 *   KANZHE_API=http://localhost:4001 KANZHE_EMAIL=you@example.com KANZHE_PASSWORD=… \
 *     KANZHE_GUEST_EMAIL=guest@example.com KANZHE_GUEST_PASSWORD=… npx tsx scripts/ws-test.ts
 */
export {};

const base = (process.env.KANZHE_API ?? 'http://localhost:4001').replace(/\/+$/, '');
const wsUrl = `${base.replace(/^http/, 'ws')}/api/v1/rooms/ws`;
const email = process.env.KANZHE_EMAIL;
const password = process.env.KANZHE_PASSWORD;
if (!email || !password) {
  console.log('Set KANZHE_EMAIL and KANZHE_PASSWORD for user A (any account).');
  process.exit(1);
}
const guestEmail = process.env.KANZHE_GUEST_EMAIL;
const guestPassword = process.env.KANZHE_GUEST_PASSWORD;
if (!guestEmail || !guestPassword) {
  console.log('Set KANZHE_GUEST_EMAIL and KANZHE_GUEST_PASSWORD for user B (no default guest account).');
  process.exit(1);
}

const json = { 'Content-Type': 'application/json' };
const login = async (e: string, p: string): Promise<string | null> => {
  const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: e, password: p }) });
  if (!res.ok) return null;
  return ((await res.json()) as { token: string }).token;
};

/** Open a socket, authenticate with the first message, resolve on the first
 * snapshot (server accepted) — or reject when the server closes it. */
const connect = (token: string): Promise<WebSocket> => new Promise((resolve, reject) => {
  const ws = new WebSocket(wsUrl);
  ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
  ws.onmessage = () => resolve(ws);
  ws.onclose = (e) => reject(new Error(`socket closed: ${e.code} ${e.reason}`));
});

(async () => {
  const A = await login(email, password);
  if (!A) { console.log('user A login failed'); process.exit(1); }

  // User B logs in with explicitly supplied credentials. A well-known guest
  // account is never auto-created in production: registration is an opt-in for
  // fresh local deployments only.
  let G = await login(guestEmail, guestPassword);
  if (!G) {
    const production = process.env.NODE_ENV === 'production';
    if (production || process.env.KANZHE_GUEST_ALLOW_REGISTER !== '1') {
      console.log('guest login failed');
      if (production) console.log('Auto-registration is disabled in production — provision the account first.');
      else console.log('Set KANZHE_GUEST_ALLOW_REGISTER=1 to create it on a local target.');
      process.exit(1);
    }
    const reg = await fetch(`${base}/api/v1/auth/register`, {
      method: 'POST', headers: json,
      body: JSON.stringify({ email: guestEmail, password: guestPassword, displayName: 'Guest' }),
    });
    if (!reg.ok) { console.log('guest register failed:', reg.status); process.exit(1); }
    G = ((await reg.json()) as { token: string }).token;
  }
  console.log('logins OK');

  const createRes = await fetch(`${base}/api/v1/rooms`, {
    method: 'POST', headers: { ...json, Authorization: `Bearer ${A}` },
    body: JSON.stringify({ title: 'WS test' }),
  });
  const createData = await createRes.json();
  if (!createRes.ok) { console.log('create room failed:', createRes.status); process.exit(1); }
  const room = createData.room;

  const joinRes = await fetch(`${base}/api/v1/rooms/join`, {
    method: 'POST', headers: { ...json, Authorization: `Bearer ${G}` },
    body: JSON.stringify({ code: room.code }),
  });
  if (!joinRes.ok) { console.log('guest join failed:', joinRes.status); process.exit(1); }
  console.log('room ready:', room.code);

  const tracks = ((await fetch(`${base}/api/v1/tracks`).then((r) => r.json())) as { tracks: Array<{ id: string }> }).tracks;
  const t = tracks[0];
  if (!t) { console.log('catalogue empty — seed tracks first'); process.exit(1); }

  const wsB = await connect(G);
  let snapshots = 0;
  let sawTrack = false;
  wsB.onmessage = (e) => {
    const d = JSON.parse(String(e.data)) as { type?: string; room?: { queue: Array<{ track: { id: string } }> } };
    if (d.type === 'room') {
      snapshots += 1;
      if (d.room?.queue.some((q) => q.track.id === t.id)) sawTrack = true;
    }
  };

  const wsA = await connect(A);
  wsA.send(JSON.stringify({ type: 'add', trackId: t.id }));

  await new Promise((r) => setTimeout(r, 1500));
  console.log('B snapshots:', snapshots, '| saw added track:', sawTrack);
  wsB.close(); wsA.close();
  process.exit(sawTrack ? 0 : 1);
})().catch((err) => { console.log('ws-test failed:', err?.message ?? err); process.exit(1); });