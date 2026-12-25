/**
 * Quick WS sanity check against a running API.
 *
 * Portable: logs in over HTTP. KANZHE_EMAIL and KANZHE_PASSWORD are required —
 * there is no default guest account, so the script never authenticates as a
 * well-known user by accident. Tokens never ride in the URL, and no
 * machine-local token file is read.
 *
 *   KANZHE_API=http://localhost:4001 KANZHE_EMAIL=you@example.com KANZHE_PASSWORD=… \
 *     npx tsx scripts/ws-sanity.ts
 *
 * Exit codes: 0 snapshot received · 2 authenticated but not in a room · 1 failure.
 */
export {};

const base = (process.env.KANZHE_API ?? 'http://localhost:4001').replace(/\/+$/, '');
const email = process.env.KANZHE_EMAIL;
const password = process.env.KANZHE_PASSWORD;
if (!email || !password) {
  console.log('Set KANZHE_EMAIL and KANZHE_PASSWORD to an existing account (no guest default).');
  process.exit(1);
}

const timer = setTimeout(() => { console.log('timeout'); process.exit(1); }, 8000);

(async () => {
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!login.ok) { console.log('login failed:', login.status); process.exit(1); }
  const { token } = (await login.json()) as { token: string };

  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/v1/rooms/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
  ws.onmessage = (e) => {
    const d = JSON.parse(String(e.data)) as { type?: string; room?: { queue?: unknown[] } };
    console.log('WS snapshot OK:', d.type, '| queue:', d.room?.queue?.length ?? 0);
    clearTimeout(timer);
    ws.close();
    process.exit(0);
  };
  ws.onclose = (e) => {
    clearTimeout(timer);
    if (e.code === 4404) { console.log('not in a room — acceptable for a sanity check'); process.exit(2); }
    console.log('WS closed:', e.code, e.reason);
    process.exit(1);
  };
})().catch((err) => { console.log('sanity failed:', err?.message ?? err); process.exit(1); });