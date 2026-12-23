import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GITHUB_TOKEN_URL,
  GITHUB_USER_URL,
  GITHUB_EMAILS_URL,
  GITHUB_AUTHORIZE_URL,
  GITHUB_CALLBACK_PATH,
  OAUTH_STATE_TTL_MS,
  OAUTH_DISABLED_ERROR,
  createOAuthState,
  verifyOAuthState,
  pkceChallenge,
  isValidPkceVerifier,
  isValidPkceChallenge,
  deriveRedirectUri,
  buildGithubAuthorizeUrl,
  fetchGithubIdentity,
  oauthConfig,
  oauthStatus,
  randomUnusablePassword,
  selectGithubEmail,
  safeClientRedirect,
  safeWidgetRedirect,
  inlineScriptJson,
  type GithubFetch,
  type GithubHttpResponse,
} from './oauth';

// ── configuration: the feature is entirely off without both env vars ──────

test('oauthConfig requires BOTH credentials and nothing is fabricated', () => {
  assert.equal(oauthConfig({}), null);
  assert.equal(oauthConfig({ GITHUB_CLIENT_ID: 'id' }), null);
  assert.equal(oauthConfig({ GITHUB_CLIENT_SECRET: 'secret' }), null);
  assert.equal(oauthConfig({ GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: '  ' }), null);
  assert.equal(oauthConfig({ GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: 'secret' }), null);
  assert.deepEqual(oauthConfig({ GITHUB_CLIENT_ID: ' id ', GITHUB_CLIENT_SECRET: ' secret ' }), {
    clientId: 'id', clientSecret: 'secret', redirectUri: null,
  });
});

test('oauthStatus reports disabled with no provider when off', () => {
  assert.deepEqual(oauthStatus({}), { enabled: false, provider: null });
  assert.deepEqual(oauthStatus({ GITHUB_CLIENT_ID: 'id' }), { enabled: false, provider: null });
  assert.deepEqual(oauthStatus({ GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 's' }), { enabled: true, provider: 'github' });
  assert.ok(OAUTH_DISABLED_ERROR.includes('not configured'));
});

// ── state: HMAC + short expiry ─────────────────────────────────────────────

const NOW = 1_700_000_000_000;

test('state round-trips with a valid signature and a short expiry', () => {
  const state = createOAuthState('top-secret', { now: NOW, nonce: 'nonce-1', clientId: 'client-1' });
  const verified = verifyOAuthState(state, 'top-secret', { now: NOW + 1000, clientId: 'client-1' });
  assert.equal(verified.ok, true);
  assert.ok(verified.ok && verified.payload.exp === NOW + OAUTH_STATE_TTL_MS);
  assert.ok(verified.ok && verified.payload.nonce === 'nonce-1');
  // Two states for the same instant still differ (random nonce).
  assert.notEqual(state, createOAuthState('top-secret', { now: NOW, clientId: 'client-1' }));
});

test('state rejects a wrong secret, tampering and a different client id', () => {
  const state = createOAuthState('top-secret', { now: NOW, nonce: 'n', clientId: 'client-1' });
  assert.deepEqual(verifyOAuthState(state, 'other-secret', { now: NOW, clientId: 'client-1' }), { ok: false, error: 'invalid oauth state' });
  // Flip the first base64url char of the payload (changing only the last char
  // can be a no-op: trailing bits do not affect the decoded bytes).
  const tampered = (state[0] === 'A' ? 'B' : 'A') + state.slice(1);
  assert.deepEqual(verifyOAuthState(tampered, 'top-secret', { now: NOW, clientId: 'client-1' }), { ok: false, error: 'invalid oauth state' });
  assert.deepEqual(verifyOAuthState(state, 'top-secret', { now: NOW, clientId: 'client-2' }), { ok: false, error: 'invalid oauth state' });
});

test('state rejects replay after expiry and states from the future', () => {
  const state = createOAuthState('s', { now: NOW, nonce: 'n' });
  assert.deepEqual(verifyOAuthState(state, 's', { now: NOW + OAUTH_STATE_TTL_MS }), { ok: false, error: 'oauth state expired' });
  const future = createOAuthState('s', { now: NOW + OAUTH_STATE_TTL_MS * 3, nonce: 'n' });
  assert.deepEqual(verifyOAuthState(future, 's', { now: NOW }), { ok: false, error: 'invalid oauth state' });
});

test('state rejects malformed input without throwing', () => {
  for (const bad of [undefined, null, '', 42, {}, 'abc', 'a.b.c', '.', '....', '!!!.???']) {
    const result = verifyOAuthState(bad, 's', { now: NOW });
    assert.equal(result.ok, false);
  }
  const valid = createOAuthState('s', { now: NOW, nonce: 'n' });
  assert.deepEqual(verifyOAuthState(valid, '', { now: NOW }), { ok: false, error: 'oauth is not configured' });
});

// ── fixed URLs and redirect URI ────────────────────────────────────────────

test('authorize URL targets github.com and carries state, client and scope', () => {
  const url = new URL(buildGithubAuthorizeUrl({ clientId: 'cid', state: 'st.ate', redirectUri: 'https://app.test/cb' }));
  assert.equal(`${url.origin}${url.pathname}`, GITHUB_AUTHORIZE_URL);
  assert.equal(url.searchParams.get('client_id'), 'cid');
  assert.equal(url.searchParams.get('state'), 'st.ate');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.test/cb');
  assert.equal(url.searchParams.get('scope'), 'read:user user:email');
  const withoutRedirect = new URL(buildGithubAuthorizeUrl({ clientId: 'cid', state: 'x' }));
  assert.equal(withoutRedirect.searchParams.has('redirect_uri'), false);
});

test('redirect URI is configured or derived from the request, never from a query param', () => {
  assert.equal(deriveRedirectUri({ protocol: 'http', host: 'localhost:4001' }), `http://localhost:4001${GITHUB_CALLBACK_PATH}`);
  assert.equal(deriveRedirectUri({ protocol: 'https', host: 'music.example.test' }), `https://music.example.test${GITHUB_CALLBACK_PATH}`);
  assert.equal(deriveRedirectUri({ protocol: 'http', host: ['a.test', 'b.test'] }), `http://a.test${GITHUB_CALLBACK_PATH}`);
  assert.equal(deriveRedirectUri({ protocol: 'http', host: 'evil.test' }, 'https://real.test/cb'), 'https://real.test/cb');
  assert.equal(GITHUB_TOKEN_URL, 'https://api.github.com/login/oauth/access_token');
  assert.equal(GITHUB_USER_URL, 'https://api.github.com/user');
  assert.equal(GITHUB_EMAILS_URL, 'https://api.github.com/user/emails');
});

// ── email selection ────────────────────────────────────────────────────────

test('selectGithubEmail prefers a verified primary address', () => {
  assert.equal(selectGithubEmail([
    { email: 'other@Example.test', verified: true, primary: false },
    { email: 'Primary@Example.test', verified: true, primary: true },
    { email: 'spoof@Example.test', verified: false, primary: true },
    { email: 'nope', verified: true, primary: true },
  ]), 'primary@example.test');
  assert.equal(selectGithubEmail([{ email: 'only@Example.test', verified: false }]), null);
  assert.equal(selectGithubEmail([{ email: 'a@b.test', verified: true }]), 'a@b.test');
  assert.equal(selectGithubEmail(null), null);
  assert.equal(selectGithubEmail({ email: 'a@b.test' }), null);
});

test('OAuth password placeholders are long and unique', () => {
  const a = randomUnusablePassword();
  const b = randomUnusablePassword();
  assert.equal(a.length, 96);
  assert.notEqual(a, b);
  assert.match(a, /^[0-9a-f]+$/);
});

// ── the exchange, exercised with a fake fetch ─────────────────────────────

function jsonResponse(payload: unknown, ok = true, status = ok ? 200 : 500): GithubHttpResponse {
  return { ok, status, json: async () => payload };
}

function fakeFetch(handler: (url: string, init?: Record<string, unknown>) => GithubHttpResponse | Promise<GithubHttpResponse>) {
  const calls: Array<{ url: string; init?: Record<string, unknown> }> = [];
  const impl: GithubFetch = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { impl, calls };
}

test('fetchGithubIdentity exchanges the code at the fixed URL and reads a verified email', async () => {
  const { impl, calls } = fakeFetch((url) => {
    if (url === GITHUB_TOKEN_URL) return jsonResponse({ access_token: 'gho_test' });
    if (url === GITHUB_EMAILS_URL) return jsonResponse([
      { email: 'SECOND@Example.test', verified: true, primary: false },
      { email: 'First@Example.test', verified: true, primary: true },
    ]);
    if (url === GITHUB_USER_URL) return jsonResponse({ id: 4242, name: 'Ada', login: 'ada' });
    throw new Error(`unexpected URL ${url}`);
  });
  const result = await fetchGithubIdentity({ clientId: 'cid', clientSecret: 'sec', redirectUri: null }, 'code-1', impl);
  assert.deepEqual(result, { ok: true, email: 'first@example.test', displayName: 'Ada', githubId: '4242' });
  assert.equal(calls[0]!.url, GITHUB_TOKEN_URL);
  assert.deepEqual(JSON.parse(calls[0]!.init!.body as string), { client_id: 'cid', client_secret: 'sec', code: 'code-1' });
  assert.deepEqual(calls.slice(1).map((call) => call.url).sort(), [GITHUB_EMAILS_URL, GITHUB_USER_URL].sort());
  const profileHeaders = calls[1]!.init!.headers as Record<string, string>;
  assert.ok(profileHeaders.authorization.includes('gho_test'));
});

test('fetchGithubIdentity surfaces token-exchange failures', async () => {
  const badStatus = fakeFetch(() => jsonResponse({}, false, 401));
  assert.deepEqual(await fetchGithubIdentity({ clientId: 'c', clientSecret: 's', redirectUri: null }, 'x', badStatus.impl), {
    ok: false, status: 502, error: 'GitHub token exchange failed (HTTP 401)',
  });
  const noToken = fakeFetch(() => jsonResponse({ error: 'bad_verification_code' }));
  assert.deepEqual(await fetchGithubIdentity({ clientId: 'c', clientSecret: 's', redirectUri: null }, 'x', noToken.impl), {
    ok: false, status: 401, error: 'GitHub did not return an access token',
  });
  const throwing: GithubFetch = async () => { throw new Error('network down'); };
  assert.deepEqual(await fetchGithubIdentity({ clientId: 'c', clientSecret: 's', redirectUri: null }, 'x', throwing), {
    ok: false, status: 502, error: 'GitHub token exchange failed',
  });
});

test('fetchGithubIdentity refuses an unverified profile email (account-takeover guard)', async () => {
  const fallback = fakeFetch((url) => {
    if (url === GITHUB_TOKEN_URL) return jsonResponse({ access_token: 't' });
    if (url === GITHUB_EMAILS_URL) return jsonResponse([{ email: 'hidden@x.test', verified: false }]);
    return jsonResponse({ login: 'octo', email: 'PUBLIC@Example.test' });
  });
  assert.deepEqual(await fetchGithubIdentity({ clientId: 'c', clientSecret: 's', redirectUri: null }, 'x', fallback.impl), {
    ok: false, status: 400, error: 'GitHub account has no email we can use',
  });

  const none = fakeFetch((url) => {
    if (url === GITHUB_TOKEN_URL) return jsonResponse({ access_token: 't' });
    if (url === GITHUB_EMAILS_URL) return jsonResponse([]);
    return jsonResponse({ login: 'noemail' });
  });
  assert.deepEqual(await fetchGithubIdentity({ clientId: 'c', clientSecret: 's', redirectUri: null }, 'x', none.impl), {
    ok: false, status: 400, error: 'GitHub account has no email we can use',
  });
});

test('fetchGithubIdentity refuses a profile without a provider id', async () => {
  const noId = fakeFetch((url) => {
    if (url === GITHUB_TOKEN_URL) return jsonResponse({ access_token: 't' });
    if (url === GITHUB_EMAILS_URL) return jsonResponse([{ email: 'ok@example.test', verified: true, primary: true }]);
    return jsonResponse({ login: 'no-id', name: 'No Id' });
  });
  assert.deepEqual(await fetchGithubIdentity({ clientId: 'c', clientSecret: 's', redirectUri: null }, 'x', noId.impl), {
    ok: false, status: 400, error: 'GitHub account has no usable id',
  });
});

// ── redirect safety (open redirect + widget XSS) ────────────────────────────

test('safeClientRedirect accepts only relative paths, app schemes and allowlisted origins', () => {
  const env = { CORS_ORIGINS: 'https://app.example.test', PUBLIC_ORIGIN: 'https://music.example.test' };
  assert.equal(safeClientRedirect('/profile', env), '/profile');
  assert.equal(safeClientRedirect('/room/1?x=1#y', env), '/room/1?x=1#y');
  assert.equal(safeClientRedirect('jamiomusic://auth', env), 'jamiomusic://auth');
  assert.equal(safeClientRedirect('kanzhe://auth', env), 'kanzhe://auth');
  assert.equal(safeClientRedirect('https://app.example.test/u/1', env), 'https://app.example.test/u/1');
  assert.equal(safeClientRedirect('https://music.example.test/', env), 'https://music.example.test/');
  for (const bad of [
    '//evil.test',
    '/\\evil.test',
    '/\\/evil.test',
    '/\tevil',
    '/\r\nevil',
    'https://evil.test/',
    'http:/\\evil.test',
    'javascript:alert(1)',
    'kanzhe://auth evil',
    '',
    null,
    42,
  ]) {
    assert.equal(safeClientRedirect(bad, env), undefined, `must reject ${JSON.stringify(bad)}`);
  }
});

test('safeWidgetRedirect rejects markup, quotes, backslashes and control chars', () => {
  const origin = 'https://kanzhe.ir';
  assert.equal(safeWidgetRedirect('/profile', origin), '/profile');
  assert.equal(safeWidgetRedirect('https://kanzhe.ir/room', origin), 'https://kanzhe.ir/room');
  for (const bad of [
    '/</script><script>alert(1)</script>',
    '/x"><script>',
    "/x'><img>",
    '/\\evil.test',
    '//evil.test',
    '/\nevil',
    'https://evil.test/',
    'https://kanzhe.ir.evil.test/',
  ]) {
    assert.equal(safeWidgetRedirect(bad, origin), '/', `must reject ${JSON.stringify(bad)}`);
  }
});

test('inlineScriptJson cannot break out of a script tag', () => {
  const encoded = inlineScriptJson('/</script><script>alert(1)</script>');
  assert.ok(!encoded.includes('<'));
  assert.ok(!encoded.includes('>'));
  assert.ok(encoded.includes('\\u003c'));
  assert.equal(JSON.parse(encoded.replace(/\\u003c/g, '<').replace(/\\u003e/g, '>')), '/</script><script>alert(1)</script>');
});


test('PKCE S256 helpers match a fixed vector and reject weak inputs', () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  assert.equal(pkceChallenge(verifier), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  assert.equal(isValidPkceVerifier(verifier), true);
  assert.equal(isValidPkceChallenge(pkceChallenge(verifier)), true);
  assert.equal(isValidPkceVerifier('short'), false);
  assert.equal(isValidPkceChallenge('has spaces and /+=' + 'x'.repeat(50)), false);
});

test('OAuth state carries a validated PKCE challenge only when supplied', () => {
  const secret = 'state-secret';
  const challenge = pkceChallenge('a'.repeat(64));
  const withChallenge = createOAuthState(secret, { clientId: 'cid', redirect: '/', codeChallenge: challenge });
  const verified = verifyOAuthState(withChallenge, secret, { clientId: 'cid' });
  assert.equal(verified.ok, true);
  if (verified.ok) assert.equal(verified.payload.challenge, challenge);
  const without = createOAuthState(secret, { clientId: 'cid' });
  const plain = verifyOAuthState(without, secret, { clientId: 'cid' });
  assert.equal(plain.ok, true);
  if (plain.ok) assert.equal(plain.payload.challenge, undefined);
});
