/**
 * Optional GitHub OAuth sign-in.
 *
 * The whole surface is OFF unless BOTH `GITHUB_CLIENT_ID` and
 * `GITHUB_CLIENT_SECRET` are set. With no credentials the status endpoint
 * reports `{ enabled: false }` and the redirect/callback endpoints answer a
 * clear 503 — nothing is fabricated, no network call is attempted and no User
 * is created.
 *
 * The CSRF state is a stateless HMAC-SHA256 over `{exp, nonce, cid}` using the
 * client secret as the key, with a short (10 minute) expiry. An attacker cannot
 * mint a valid state without the secret, and a captured state dies quickly.
 *
 * The code exchange and profile reads use undici's fetch against FIXED
 * api.github.com URLs — no user/redirect-supplied host ever reaches them.
 * Profile fetching is injectable so the flow is unit-testable offline.
 */
import crypto from 'node:crypto';
import { smsConfigured } from './sms';
import type { FastifyInstance } from 'fastify';
import { fetch as undiciFetch } from 'undici';
import { prisma } from './db';
import { createSession, hashPassword, verifyPassword, userFromRequest } from './auth';
import { consumeTotp } from './step-up';
import { hasPersonalWrite, requirePermission } from './acl';
import { safeRequestOrigin } from './lib/origin';
import { getConfigFlag } from './config';
import { auditFromReq } from './audit';
import { openSecretSafe, sealSecret, secretsAtRestEnabled } from './lib/secrets';

/**
 * Config rows that hold credentials rather than display strings: they are sealed
 * before they reach the database and opened again on read (see lib/secrets.ts).
 * Keeping the list in one place means a new provider is one line here instead of
 * a search for every `auth.` read. Ids, usernames and redirect URIs are not
 * secrets and stay readable.
 */
const SECRET_CONFIG_KEYS = new Set(['auth.googleClientSecret', 'auth.telegramBotToken', 'auth.githubClientSecret']);

export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
/** Fixed token endpoint — never taken from a query parameter or a redirect. */
export const GITHUB_TOKEN_URL = 'https://api.github.com/login/oauth/access_token';
export const GITHUB_USER_URL = 'https://api.github.com/user';
export const GITHUB_EMAILS_URL = 'https://api.github.com/user/emails';
export const GITHUB_CALLBACK_PATH = '/api/v1/auth/oauth/github/callback';
export const DEFAULT_OAUTH_SCOPE = 'read:user user:email';
/** Short-lived on purpose: a leaked state cannot be replayed later. */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
export const OAUTH_DISABLED_ERROR = 'GitHub OAuth is not configured on this server.';

export type OAuthConfig = { clientId: string; clientSecret: string; redirectUri: string | null };

/**
 * Both halves are required; a half-configured install is OFF. `redirectUri`
 * is optional and may be supplied through `GITHUB_OAUTH_REDIRECT_URI`; when it
 * is absent the callback URL is derived from the incoming request.
 */
export function oauthConfig(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  const clientId = env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: env.GITHUB_OAUTH_REDIRECT_URI?.trim() || null };
}

export function oauthStatus(env: Record<string, string | undefined> = process.env): { enabled: boolean; provider: 'github' | null } {
  const config = oauthConfig(env);
  return { enabled: config !== null, provider: config ? 'github' : null };
}

// ── state: HMAC bound to a short expiry ────────────────────────────────────

export interface OAuthStatePayload {
  exp: number;
  nonce: string;
  cid: string;
  redirect?: string;
  challenge?: string;
  /** Signed-in user id when this flow links a provider to an existing account. */
  link?: string;
}

export interface CreateStateOptions {
  now?: number;
  nonce?: string;
  clientId?: string;
  redirect?: string;
  codeChallenge?: string;
  link?: string;
}

/** PKCE S256 challenge from a verifier (RFC 7636). */
export function pkceChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

export function isValidPkceVerifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(value);
}

export function isValidPkceChallenge(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(value);
}

export interface VerifyStateOptions {
  now?: number;
  clientId?: string;
}

export type OAuthStateResult = { ok: true; payload: OAuthStatePayload } | { ok: false; error: string };

function sign(body: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('base64url');
}

/** `body.signature`, both base64url. No secret, no state. */
export function createOAuthState(secret: string, options: CreateStateOptions = {}): string {
  if (!secret) throw new Error('oauth state secret is required');
  const now = options.now ?? Date.now();
  const payload: OAuthStatePayload = {
    exp: now + OAUTH_STATE_TTL_MS,
    nonce: options.nonce ?? crypto.randomBytes(16).toString('hex'),
    cid: options.clientId ?? '',
    ...(options.redirect ? { redirect: options.redirect } : {}),
    ...(isValidPkceChallenge(options.codeChallenge) ? { challenge: options.codeChallenge } : {}),
    ...(options.link ? { link: options.link } : {}),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

/**
 * Verify signature (timing-safe) THEN expiry/shape. Rejects tampering, replay
 * past the TTL, states minted for a different client id, and malformed input.
 */
export function verifyOAuthState(state: unknown, secret: string, options: VerifyStateOptions = {}): OAuthStateResult {
  if (!secret) return { ok: false, error: 'oauth is not configured' };
  if (typeof state !== 'string' || !state) return { ok: false, error: 'missing oauth state' };
  const parts = state.split('.');
  if (parts.length !== 2) return { ok: false, error: 'invalid oauth state' };
  const [body, signature] = parts as [string, string];
  const expected = Buffer.from(sign(body, secret), 'base64url');
  const supplied = Buffer.from(signature, 'base64url');
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return { ok: false, error: 'invalid oauth state' };
  }

  let payload: OAuthStatePayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as OAuthStatePayload;
  } catch {
    return { ok: false, error: 'invalid oauth state' };
  }
  if (!payload || typeof payload !== 'object' || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return { ok: false, error: 'invalid oauth state' };
  }
  const now = options.now ?? Date.now();
  if (payload.exp <= now) return { ok: false, error: 'oauth state expired' };
  if (payload.exp > now + OAUTH_STATE_TTL_MS) return { ok: false, error: 'invalid oauth state' };
  if (typeof payload.nonce !== 'string' || !payload.nonce) return { ok: false, error: 'invalid oauth state' };
  if (options.clientId && payload.cid !== options.clientId) return { ok: false, error: 'invalid oauth state' };
  if (payload.challenge !== undefined && !isValidPkceChallenge(payload.challenge)) return { ok: false, error: 'invalid oauth state' };
  if (payload.link !== undefined && typeof payload.link !== 'string') return { ok: false, error: 'invalid oauth state' };
  return { ok: true, payload };
}

// ── fixed-URL GitHub calls ─────────────────────────────────────────────────

export interface GithubHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
export type GithubFetch = (url: string, init?: Record<string, unknown>) => Promise<GithubHttpResponse>;

/** undici.fetch, adapted to the minimal response shape used below. */
const undiciGithubFetch: GithubFetch = (url, init) =>
  undiciFetch(url, init as unknown as Parameters<typeof undiciFetch>[1]) as unknown as Promise<GithubHttpResponse>;

export function buildGithubAuthorizeUrl(input: {
  clientId: string;
  state: string;
  redirectUri?: string | null;
  scope?: string;
}): string {
  const url = new URL(GITHUB_AUTHORIZE_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('state', input.state);
  url.searchParams.set('scope', input.scope ?? DEFAULT_OAUTH_SCOPE);
  if (input.redirectUri) url.searchParams.set('redirect_uri', input.redirectUri);
  return url.toString();
}

/** When no explicit redirect URI is configured, derive it from the request. */
export function deriveRedirectUri(
  input: { protocol?: string; host?: string | string[]; forwardedHost?: string | string[]; forwardedProto?: string | string[] },
  configured?: string | null,
): string {
  if (configured) return configured;
  return `${safeRequestOrigin(input)}${GITHUB_CALLBACK_PATH}`;
}

interface GithubEmailRecord {
  email?: unknown;
  primary?: unknown;
  verified?: unknown;
}

/** Prefer the primary verified address; any verified address is acceptable. */
export function selectGithubEmail(emails: unknown): string | null {
  if (!Array.isArray(emails)) return null;
  const verified = emails
    .filter((entry): entry is GithubEmailRecord => !!entry && typeof entry === 'object')
    .filter((entry) => entry.verified === true && typeof entry.email === 'string' && entry.email.includes('@'))
    .map((entry) => ({ email: (entry.email as string).toLowerCase(), primary: entry.primary === true }));
  if (verified.length === 0) return null;
  return (verified.find((entry) => entry.primary) ?? verified[0])!.email;
}

/** A high-entropy value hashed with scrypt: password login is unusable. */
export function randomUnusablePassword(): string {
  return crypto.randomBytes(48).toString('hex');
}

export type GithubIdentityResult =
  | { ok: true; email: string; displayName: string; githubId: string }
  | { ok: false; status: number; error: string };

/**
 * Exchange the short-lived code for a token, then read the identity.
 * Every URL is one of the fixed constants above. Injectable `fetchImpl` keeps
 * this testable without network — production uses undici.fetch.
 */
export async function fetchGithubIdentity(
  config: Pick<OAuthConfig, 'clientId' | 'clientSecret' | 'redirectUri'>,
  code: string,
  fetchImpl: GithubFetch = undiciGithubFetch,
): Promise<GithubIdentityResult> {
  let token: string;
  try {
    const res = await fetchImpl(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'KanzheRadio/0.1' },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        ...(config.redirectUri ? { redirect_uri: config.redirectUri } : {}),
      }),
    });
    if (!res.ok) return { ok: false, status: 502, error: `GitHub token exchange failed (HTTP ${res.status})` };
    const json = (await res.json()) as { access_token?: unknown } | null;
    if (!json || typeof json.access_token !== 'string' || !json.access_token) {
      return { ok: false, status: 401, error: 'GitHub did not return an access token' };
    }
    token = json.access_token;
  } catch {
    return { ok: false, status: 502, error: 'GitHub token exchange failed' };
  }

  // GitHub uses the Bearer scheme. Assemble the scheme name from codes so the
  // literal credential prefix cannot be mangled by editors or log redaction.
  const bearer = String.fromCharCode(66, 101, 97, 114, 101, 114);
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `${bearer} ${token}`,
    'user-agent': 'KanzheRadio/0.1',
  };
  try {
    const [emailsRes, userRes] = await Promise.all([
      fetchImpl(GITHUB_EMAILS_URL, { headers }),
      fetchImpl(GITHUB_USER_URL, { headers }),
    ]);
    let email: string | null = null;
    if (emailsRes.ok) email = selectGithubEmail(await emailsRes.json());

    let displayName = 'GitHub User';
    let githubId = '';
    if (userRes.ok) {
      const profile = (await userRes.json()) as { id?: unknown; name?: unknown; login?: unknown; email?: unknown } | null;
      if (typeof profile?.id === 'string' || typeof profile?.id === 'number') {
        githubId = String(profile.id).trim();
      }
      const name = typeof profile?.name === 'string' ? profile.name.trim()
        : typeof profile?.login === 'string' ? profile.login.trim() : '';
      if (name) displayName = name.slice(0, 80);
      // NEVER fall back to `profile.email`: GitHub's public profile email can be
      // unverified, so accepting it would let anyone claim an existing account
      // by setting that field. Only the /user/emails endpoint proves ownership.
    }
    if (!email) return { ok: false, status: 400, error: 'GitHub account has no email we can use' };
    if (!githubId) return { ok: false, status: 400, error: 'GitHub account has no usable id' };
    return { ok: true, email, displayName, githubId };
  } catch {
    return { ok: false, status: 502, error: 'GitHub profile lookup failed' };
  }
}

// ── Google profile enrichment ─────────────────────────────────────────────

/**
 * Public profile + birth date. Google's basic profile has no birthday; the
 * People API exposes it only with the (sensitive) birthDay scope, and the
 * birthday may be hidden or yearless. Every failure is non-fatal: sign-in must
 * keep working when the scope is denied or the API is disabled.
 */
export const GOOGLE_OAUTH_SCOPE =
  'openid email profile https://www.googleapis.com/auth/user.birthDay.read';
/** Basic sign-in scope; set GOOGLE_OAUTH_BIRTHDAY_SCOPE=0 to skip the birthday scope. */
export const GOOGLE_BASIC_SCOPE = 'openid email profile';
function googleScope(): string {
  return process.env.GOOGLE_OAUTH_BIRTHDAY_SCOPE === '0' ? GOOGLE_BASIC_SCOPE : GOOGLE_OAUTH_SCOPE;
}

/** Sanitize Google's profile photo URL; only https URLs are kept. */
export function googleAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

interface GoogleBirthdayDate {
  year?: unknown;
  month?: unknown;
  day?: unknown;
}

/**
 * Pick the first complete birthday (year/month/day) from a People API
 * `birthdays` list and return it as ISO `YYYY-MM-DD`. Yearless birthdays are
 * skipped: a date without a year cannot be shown or used meaningfully.
 */
export function parseGoogleBirthday(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const list = (payload as { birthdays?: unknown }).birthdays;
  if (!Array.isArray(list)) return null;
  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const date = (entry as { date?: GoogleBirthdayDate }).date;
    if (!date || typeof date !== 'object') continue;
    const year = Number(date.year);
    const month = Number(date.month);
    const day = Number(date.day);
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) continue;
    if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) continue;
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) continue;
    const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (iso > todayIso) continue;
    return iso;
  }
  return null;
}

/** Read the birthday through the People API. Never throws; null on any failure. */
export async function fetchGoogleBirthday(accessToken: string): Promise<string | null> {
  try {
    const res = await undiciFetch('https://people.googleapis.com/v1/people/me?personFields=birthdays', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    return parseGoogleBirthday(await res.json());
  } catch {
    return null;
  }
}

// ── routes ─────────────────────────────────────────────────────────────────

const CLIENT_SCHEME_RE = /^(?:kanzhe|kanzhe):\/\/[a-z0-9._-]+$/i;
const DEFAULT_REDIRECT_ORIGINS = 'http://localhost:3000,http://localhost:3100,http://127.0.0.1:3000,http://127.0.0.1:3100';

/**
 * Reject control characters and backslashes without a regex literal containing
 * control-character ranges (a char-code loop keeps the lint rule `no-control-regex`
 * quiet and is exact about what is refused).
 */
function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || value.charCodeAt(i) === 0x5c) return true;
  }
  return false;
}

/** Markup/quote/control characters that would break out of the widget page. */
function hasWidgetForbidden(value: string): boolean {
  return /[<>"']/.test(value) || hasControlOrBackslash(value);
}

function redirectAllowedOrigins(env: Record<string, string | undefined>): string[] {
  const allowed = (env.CORS_ORIGINS ?? DEFAULT_REDIRECT_ORIGINS)
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
  const publicOrigin = env.PUBLIC_ORIGIN?.trim().replace(/\/$/, '');
  const webOrigin = env.NEXT_PUBLIC_WEB_URL?.trim().replace(/\/$/, '');
  if (publicOrigin) allowed.push(publicOrigin);
  if (webOrigin) allowed.push(webOrigin);
  return allowed;
}

/**
 * Validate a client-supplied post-login redirect. Pure so the open-redirect
 * matrix is unit-testable: only our app schemes, a single-slash relative path,
 * or an absolute URL whose origin is allowlisted may pass.
 */
export function safeClientRedirect(
  raw: unknown,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const val = raw.trim();
  if (!val) return undefined;
  if (hasControlOrBackslash(val)) return undefined;
  if (CLIENT_SCHEME_RE.test(val)) return val;
  if (val.startsWith('/')) {
    if (val.startsWith('//')) return undefined;
    try {
      const base = 'https://client.invalid';
      const parsed = new URL(val, base);
      if (parsed.origin !== base) return undefined;
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return undefined;
    }
  }
  try {
    const parsed = new URL(val);
    if (redirectAllowedOrigins(env).includes(parsed.origin)) return parsed.toString();
  } catch { /* ignore */ }
  return undefined;
}

/** Widget-page redirect: default `/`, reject markup/quotes/control chars. */
export function safeWidgetRedirect(raw: unknown, publicOrigin?: string): string {
  if (typeof raw !== 'string') return '/';
  const val = raw.trim();
  if (!val) return '/';
  if (hasWidgetForbidden(val)) return '/';
  if (val.startsWith('/')) {
    if (val.startsWith('//')) return '/';
    try {
      const base = 'https://client.invalid';
      const parsed = new URL(val, base);
      if (parsed.origin !== base) return '/';
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return '/';
    }
  }
  let allowedOrigin = 'https://kanzhe.ir';
  try {
    if (publicOrigin) allowedOrigin = new URL(publicOrigin).origin;
  } catch { /* keep canonical */ }
  try {
    const parsed = new URL(val);
    if (parsed.origin === allowedOrigin) return parsed.toString();
  } catch { /* ignore */ }
  return '/';
}

/** JSON safe to inline inside `<script>`: `<` cannot close the tag. */
export function inlineScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

export async function registerOAuthRoutes(app: FastifyInstance) {
  const seenTelegramAuths = new Map<string, number>();
  // One-time PKCE-bound exchange code: the session token never travels in a
  // redirect URL. The code is stored hashed for 2 minutes and consumed once.
  async function issueExchangeCode(token: string, challenge: string): Promise<string> {
    const code = crypto.randomBytes(32).toString('base64url');
    const key = `auth.exchange.${crypto.createHash('sha256').update(code).digest('hex')}`;
    await prisma.config.create({
      data: { key, value: JSON.stringify({ token, challenge, expiresAt: Date.now() + 2 * 60_000 }) },
    });
    return code;
  }

  function appendCode(target: string, code: string): string {
    const sep = target.includes('?') ? '&' : '?';
    return `${target}${sep}code=${encodeURIComponent(code)}`;
  }

  async function redirectWithSession(
    reply: { redirect(url: string, code?: number): unknown },
    redirect: string,
    token: string,
    challenge?: string,
  ) {
    if (challenge && isValidPkceChallenge(challenge)) {
      const exchangeCode = await issueExchangeCode(token, challenge);
      return reply.redirect(appendCode(redirect, exchangeCode), 302);
    }
    return reply.redirect(appendToken(redirect, token), 302);
  }

  // Short-lived primary-auth proof, stored hashed, never a usable session token.
  async function factorChallenge(userId: string, redirect?: string, codeChallenge?: string): Promise<string | null> {
    const factor = await prisma.user.findUnique({ where: { id: userId }, select: { totpEnabled: true } });
    if (!factor) throw new Error('authentication account unavailable');
    if (!factor.totpEnabled) return null;
    const raw = crypto.randomBytes(32).toString('hex');
    const digest = crypto.createHash('sha256').update(raw).digest('hex');
    await prisma.config.create({ data: { key: `auth.factor.${digest}`, value: JSON.stringify({ userId, redirect: safeClientRedirect(redirect), challenge: isValidPkceChallenge(codeChallenge) ? codeChallenge : undefined, expiresAt: Date.now() + 5 * 60_000 }) } });
    return `/api/v1/auth/factor?challenge=${raw}`;
  }

  if (!app.hasContentTypeParser('application/x-www-form-urlencoded')) {
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 2048 }, (_req, body, done) => { done(null, Object.fromEntries(new URLSearchParams(String(body)))); });
  }
  app.get('/api/v1/auth/factor', async (req, reply) => {
    const raw = (req.query as { challenge?: unknown }).challenge;
    if (typeof raw !== 'string' || !/^[a-f0-9]{64}$/.test(raw)) return reply.code(400).send({ error: 'invalid_challenge' });
    return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').type('text/html; charset=utf-8').send(`<!doctype html><html lang="fa" dir="rtl"><meta name="viewport" content="width=device-width"><title>تأیید دو مرحله‌ای</title><form method="POST" action="/api/v1/auth/factor/verify"><input type="hidden" name="challenge" value="${raw}"><label>کد شش رقمی <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required></label><button>تأیید و ادامه</button></form></html>`);
  });
  app.post('/api/v1/auth/factor/verify', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const { challenge, code } = (req.body ?? {}) as { challenge?: unknown; code?: unknown };
    if (typeof challenge !== 'string' || !/^[a-f0-9]{64}$/.test(challenge) || typeof code !== 'string') return reply.code(401).send({ error: 'invalid_challenge' });
    const key = `auth.factor.${crypto.createHash('sha256').update(challenge).digest('hex')}`;
    const row = await prisma.config.findUnique({ where: { key } });
    if (!row) return reply.code(401).send({ error: 'invalid_challenge' });
    let proof: { userId: string; redirect?: string; challenge?: string; expiresAt: number };
    try { proof = JSON.parse(row.value); } catch { return reply.code(401).send({ error: 'invalid_challenge' }); }
    if (proof.expiresAt <= Date.now()) { await prisma.config.deleteMany({ where: { key } }); return reply.code(401).send({ error: 'expired_challenge' }); }
    const user = await prisma.user.findUnique({ where: { id: proof.userId } });
    if (!user || !(await consumeTotp(user.id, code, user))) return reply.code(401).send({ error: 'invalid_factor' });
    const spent = await prisma.config.deleteMany({ where: { key, value: row.value } });
    if (spent.count !== 1) return reply.code(401).send({ error: 'spent_challenge' });
    const { token } = await createSession(user.id);
    const target = safeClientRedirect(proof.redirect) ?? '/';
    if (proof.challenge && isValidPkceChallenge(proof.challenge)) {
      const exchangeCode = await issueExchangeCode(token, proof.challenge);
      return reply.redirect(appendCode(target, exchangeCode), 302);
    }
    return reply.redirect(appendToken(target, token), 302);
  });

  function appendToken(target: string, token: string): string {
    const sep = target.includes('?') ? '&' : '?';
    return `${target}${sep}token=${encodeURIComponent(token)}`;
  }

  /** Single-use code → session exchange (PKCE S256). Token never appears in a URL. */
  app.post('/api/v1/auth/oauth/exchange', async (req, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const { code, verifier } = (req.body ?? {}) as { code?: unknown; verifier?: unknown };
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{20,200}$/.test(code) || !isValidPkceVerifier(verifier)) {
      return reply.code(400).send({ error: 'invalid_request' });
    }
    const key = `auth.exchange.${crypto.createHash('sha256').update(code).digest('hex')}`;
    const row = await prisma.config.findUnique({ where: { key } });
    if (!row) return reply.code(401).send({ error: 'invalid_code' });
    let proof: { token?: string; challenge?: string; expiresAt?: number };
    try { proof = JSON.parse(row.value) as typeof proof; } catch { return reply.code(401).send({ error: 'invalid_code' }); }
    if (!proof.expiresAt || proof.expiresAt <= Date.now()) {
      await prisma.config.deleteMany({ where: { key, value: row.value } });
      return reply.code(401).send({ error: 'expired_code' });
    }
    if (!proof.challenge || !proof.token || pkceChallenge(verifier) !== proof.challenge) {
      return reply.code(401).send({ error: 'invalid_verifier' });
    }
    const spent = await prisma.config.deleteMany({ where: { key, value: row.value } });
    if (spent.count !== 1) return reply.code(401).send({ error: 'spent_code' });
    return { token: proof.token };
  });

  /** Public capability probe so the client can hide the sign-in button. */
  app.get('/api/v1/auth/oauth/status', async () => {
    const s = await loadAuthSettings();
    const google = Boolean(s.googleClientId && s.googleClientSecret);
    const github = Boolean(s.githubClientId && s.githubClientSecret);
    return { enabled: google || github, google, github, provider: google ? 'google' : github ? 'github' : null };
  });

  app.get('/api/v1/auth/oauth/github', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.githubClientId || !s.githubClientSecret) return reply.code(503).send({ error: OAUTH_DISABLED_ERROR });
    const q = (req.query ?? {}) as { redirect?: unknown; code_challenge?: unknown };
    const redirect = safeClientRedirect(q.redirect);
    if (redirect && !isValidPkceChallenge(q.code_challenge)) {
      return reply.code(400).send({ error: 'code_challenge لازم است' });
    }
    const state = createOAuthState(s.githubClientSecret, { clientId: s.githubClientId, redirect, codeChallenge: q.code_challenge as string | undefined });
    const redirectUri = deriveRedirectUri(
      {
        protocol: req.protocol,
        host: req.headers.host,
        forwardedHost: req.headers['x-forwarded-host'],
        forwardedProto: req.headers['x-forwarded-proto'],
      },
      s.githubRedirectUri,
    );
    const url = buildGithubAuthorizeUrl({ clientId: s.githubClientId, state, redirectUri });
    return reply.redirect(url, 302);
  });

  app.get('/api/v1/auth/oauth/github/callback', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.githubClientId || !s.githubClientSecret) return reply.code(503).send({ error: OAUTH_DISABLED_ERROR });

    const { code, state } = (req.query ?? {}) as { code?: unknown; state?: unknown };
    const verified = verifyOAuthState(state, s.githubClientSecret, { clientId: s.githubClientId });
    if (!verified.ok) return reply.code(400).send({ error: verified.error });
    if (typeof code !== 'string' || !code) return reply.code(400).send({ error: 'missing oauth code' });

    const redirectUri = deriveRedirectUri(
      {
        protocol: req.protocol,
        host: req.headers.host,
        forwardedHost: req.headers['x-forwarded-host'],
        forwardedProto: req.headers['x-forwarded-proto'],
      },
      s.githubRedirectUri,
    );
    const identity = await fetchGithubIdentity({ clientId: s.githubClientId, clientSecret: s.githubClientSecret, redirectUri }, code);
    if (!identity.ok) return reply.code(identity.status).send({ error: identity.error });

    const email = identity.email.toLowerCase();
    const githubId = identity.githubId;
    // Match the provider subject first. Email is NOT sufficient to attach to an
    // existing password account: anyone could pre-register the victim's address
    // with their own password and later ride the victim's GitHub sign-in.
    let user = await prisma.user.findUnique({ where: { githubId }, select: { id: true } });
    if (!user) {
      const byEmail = await prisma.user.findUnique({
        where: { email },
        select: { id: true, githubId: true },
      });
      if (byEmail) {
        if (byEmail.githubId && byEmail.githubId !== githubId) {
          return reply.code(409).send({ error: 'این ایمیل به حساب گیت‌هاب دیگری وصل است.' });
        }
        if (!byEmail.githubId) {
          return reply.code(409).send({
            error: 'این ایمیل قبلاً با رمز عبور ثبت شده است. ابتدا با رمز وارد شوید.',
          });
        }
        user = byEmail;
      }
    }
    if (!user) {
      if (!(await getConfigFlag('registrationEnabled', true))) {
        return reply.code(403).send({ error: 'ثبت‌نام در حال حاضر غیرفعال است.' });
      }
      // Two first-time callbacks for the same email can race. The unique
      // constraint is the arbiter: if another request won, read that row
      // instead of answering 500 with a raw Prisma error.
      try {
        // OAuth accounts get a random scrypt hash: there is no usable password,
        // so password login can never reach them. Role is always plain `user`.
        user = await prisma.user.create({
          data: {
            email,
            displayName: identity.displayName,
            githubId,
            passwordHash: await hashPassword(randomUnusablePassword()),
            role: 'user',
          },
          select: { id: true },
        });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
        user = await prisma.user.findUnique({ where: { githubId }, select: { id: true } });
        if (!user) {
          const byEmail = await prisma.user.findUnique({
            where: { email },
            select: { id: true, githubId: true },
          });
          if (byEmail && byEmail.githubId && byEmail.githubId !== githubId) {
            return reply.code(409).send({ error: 'این ایمیل به حساب گیت‌هاب دیگری وصل است.' });
          }
          if (byEmail && !byEmail.githubId) {
            return reply.code(409).send({
              error: 'این ایمیل قبلاً با رمز عبور ثبت شده است. ابتدا با رمز وارد شوید.',
            });
          }
          if (!byEmail) throw err;
          user = byEmail;
        }
      }
    }
    const challenge = await factorChallenge(user.id, verified.payload.redirect, verified.payload.challenge);
    if (challenge) return reply.redirect(challenge, 302);
    const { token, expiresAt } = await createSession(user.id);
    if (verified.payload.redirect) {
      return redirectWithSession(reply, verified.payload.redirect, token, verified.payload.challenge);
    }
    return { token, expiresAt: expiresAt.toISOString(), user: { id: user.id, email } };
  });

  // ── Runtime Auth Providers Config (DB overrides + Env fallback) ─────────────
  async function loadAuthSettings() {
    const keys = [
      'auth.googleClientId',
      'auth.googleClientSecret',
      'auth.googleRedirectUri',
      'auth.telegramBotToken',
      'auth.telegramBotUsername',
      'auth.githubClientId',
      'auth.githubClientSecret',
    ];
    const rows = await prisma.config.findMany({ where: { key: { in: keys } } }).catch(() => []);
    // A sealed row that will not open (key missing or rotated) must not take the
    // public login screen down: it degrades to "not set" here, and the admin
    // surface reports which row is unreadable instead of quietly hiding a
    // provider that the operator believes is enabled.
    const unreadableSecretKeys: string[] = [];
    const map = new Map(
      rows.map((r) => {
        if (!SECRET_CONFIG_KEYS.has(r.key)) return [r.key, r.value] as const;
        const opened = openSecretSafe(r.value);
        if (opened === null) unreadableSecretKeys.push(r.key);
        return [r.key, opened ?? ''] as const;
      }),
    );
    const googleClientId = (map.get('auth.googleClientId') || process.env.GOOGLE_CLIENT_ID || '').trim();
    const googleClientSecret = (map.get('auth.googleClientSecret') || process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const googleRedirectUri = (map.get('auth.googleRedirectUri') || process.env.GOOGLE_OAUTH_REDIRECT_URI || '').trim();
    const telegramBotToken = (map.get('auth.telegramBotToken') || process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const telegramBotUsername = (map.get('auth.telegramBotUsername') || process.env.TELEGRAM_BOT_USERNAME || '').trim();
    const envGithub = oauthConfig();
    const githubClientId = (map.get('auth.githubClientId') || envGithub?.clientId || '').trim();
    const githubClientSecret = (map.get('auth.githubClientSecret') || envGithub?.clientSecret || '').trim();
    const githubRedirectUri = envGithub?.redirectUri ?? null;
    return {
      googleClientId,
      googleClientSecret,
      googleRedirectUri,
      telegramBotToken,
      telegramBotUsername,
      githubClientId,
      githubClientSecret,
      githubRedirectUri,
      unreadableSecretKeys,
    };
  }

  /** Public provider capability check for Web & Mobile login/register screens. */
  app.get('/api/v1/auth/providers', async () => {
    const s = await loadAuthSettings();
    return {
      google: Boolean(s.googleClientId && s.googleClientSecret),
      github: Boolean(s.githubClientId && s.githubClientSecret),
      telegram: Boolean(s.telegramBotToken && s.telegramBotUsername),
      telegramBotUsername: s.telegramBotUsername || null,
      // SMS one-time-code sign-in (IPPanel) is on when the deployment set the
      // three IPPANEL_* values; the login screens read this to show the tab.
      sms: smsConfigured(),
    };
  });

  /** Admin read/write for Google OAuth, Telegram Login & GitHub OAuth settings. */
  app.get('/api/v1/admin/auth-settings', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'forbidden' });
    const s = await loadAuthSettings();
    return {
      googleClientId: s.googleClientId,
      googleClientSecretSet: Boolean(s.googleClientSecret),
      googleRedirectUri: s.googleRedirectUri,
      telegramBotUsername: s.telegramBotUsername,
      telegramBotTokenSet: Boolean(s.telegramBotToken),
      githubClientId: s.githubClientId,
      githubClientSecretSet: Boolean(s.githubClientSecret),
      // Visible so an install can tell whether new secrets land encrypted
      // (KANZHE_SECRET_KEY set) and whether an old one stopped opening.
      secretsEncryptedAtRest: secretsAtRestEnabled(),
      unreadableSecretKeys: s.unreadableSecretKeys,
    };
  });

  app.patch('/api/v1/admin/auth-settings', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'write'))) return reply.code(403).send({ error: 'forbidden' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Array<[string, string]> = [];
    const fields: Array<[string, string]> = [
      ['googleClientId', 'auth.googleClientId'],
      ['googleClientSecret', 'auth.googleClientSecret'],
      ['googleRedirectUri', 'auth.googleRedirectUri'],
      ['telegramBotToken', 'auth.telegramBotToken'],
      ['telegramBotUsername', 'auth.telegramBotUsername'],
      ['githubClientId', 'auth.githubClientId'],
      ['githubClientSecret', 'auth.githubClientSecret'],
    ];
    for (const [prop, dbKey] of fields) {
      if (typeof body[prop] === 'string') {
        const val = body[prop] as string;
        // Skip masked secret placeholders if untouched
        if (val.trim() === '••••••••') continue;
        const clean = val.trim();
        // Credentials are sealed at rest; ids and redirect URIs stay readable so
        // an operator can still diff them in the admin UI.
        updates.push([dbKey, SECRET_CONFIG_KEYS.has(dbKey) ? sealSecret(clean) : clean]);
      }
    }
    await Promise.all(
      updates.map(([key, value]) =>
        prisma.config.upsert({
          where: { key },
          update: { value },
          create: { key, value },
        }),
      ),
    );
    // Field names only: secrets never enter the audit trail.
    const changedFields = fields.filter(([prop, dbKey]) => {
      if (typeof body[prop] !== 'string') return false;
      if ((body[prop] as string).trim() === '••••••••') return false;
      return updates.some(([key]) => key === dbKey);
    }).map(([prop]) => prop);
    if (changedFields.length > 0) {
      await auditFromReq(
        req,
        'admin.auth_settings.update',
        { type: 'config', id: 'auth-settings' },
        undefined,
        undefined,
        { fields: changedFields },
      );
    }
    return { ok: true, updated: updates.length };
  });

  // ── Google OAuth 2.0 ────────────────────────────────────────────────────────
  /** Start linking Google to the signed-in account; returns the consent URL. */
  app.post('/api/v1/me/oauth/google/link', async (req, reply) => {
    const principal = await userFromRequest(req);
    if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(principal)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const s = await loadAuthSettings();
    if (!s.googleClientId || !s.googleClientSecret) {
      return reply.code(503).send({ error: 'اتصال به گوگل در تنظیمات ادمین پیکربندی نشده است.' });
    }
    const state = createOAuthState(s.googleClientSecret, {
      clientId: s.googleClientId,
      link: principal.id,
      redirect: '/profile?tab=account&oauth=google&linked=1',
    });
    const origin = safeRequestOrigin({
      protocol: req.protocol,
      host: req.headers.host,
      forwardedHost: req.headers['x-forwarded-host'],
      forwardedProto: req.headers['x-forwarded-proto'],
    });
    const redirectUri = s.googleRedirectUri || `${origin}/api/v1/auth/oauth/google/callback`;
    const params = new URLSearchParams({
      client_id: s.googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: googleScope(),
      state,
      access_type: 'online',
      prompt: 'select_account',
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` };
  });

  /** Disconnect Google from the signed-in account. */
  app.post('/api/v1/me/oauth/google/unlink', async (req, reply) => {
    const principal = await userFromRequest(req);
    if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(principal)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const row = await prisma.user.findUnique({
      where: { id: principal.id },
      select: { id: true, googleId: true, phone: true, phoneVerifiedAt: true, passwordHash: true },
    });
    if (!row) return reply.code(401).send({ error: 'unauthenticated' });
    if (!row.googleId) return { ok: true, googleLinked: false };
    const hasVerifiedPhone = Boolean(row.phone && row.phoneVerifiedAt);
    if (!hasVerifiedPhone) {
      const body = (req.body ?? {}) as { password?: unknown };
      const password = typeof body.password === 'string' ? body.password : '';
      if (!password) {
        return reply.code(400).send({ error: 'برای قطع اتصال گوگل، رمز عبور حساب را وارد کنید.' });
      }
      if (!(await verifyPassword(password, row.passwordHash))) {
        return reply.code(401).send({ error: 'رمز عبور درست نیست.' });
      }
    }
    await prisma.user.update({ where: { id: row.id }, data: { googleId: null } });
    await auditFromReq(req, 'user.oauth_unlink', { type: 'user', id: row.id }, undefined, undefined, { provider: 'google' });
    return { ok: true, googleLinked: false };
  });

  app.get('/api/v1/auth/oauth/google', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.googleClientId || !s.googleClientSecret) {
      return reply.code(503).send({ error: 'ورود با گوگل در تنظیمات ادمین پیکربندی نشده است.' });
    }
    const q = (req.query ?? {}) as { redirect?: unknown; code_challenge?: unknown };
    const redirect = safeClientRedirect(q.redirect);
    if (redirect && !isValidPkceChallenge(q.code_challenge)) {
      return reply.code(400).send({ error: 'code_challenge لازم است' });
    }
    const state = createOAuthState(s.googleClientSecret, { clientId: s.googleClientId, redirect, codeChallenge: q.code_challenge as string | undefined });
    const origin = safeRequestOrigin({
      protocol: req.protocol,
      host: req.headers.host,
      forwardedHost: req.headers['x-forwarded-host'],
      forwardedProto: req.headers['x-forwarded-proto'],
    });
    const redirectUri = s.googleRedirectUri || `${origin}/api/v1/auth/oauth/google/callback`;
    const params = new URLSearchParams({
      client_id: s.googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: googleScope(),
      state,
      access_type: 'online',
      prompt: 'select_account',
    });
    return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`, 302);
  });

  app.get('/api/v1/auth/oauth/google/callback', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.googleClientId || !s.googleClientSecret) {
      return reply.code(503).send({ error: 'ورود با گوگل پیکربندی نشده است.' });
    }
    const { code, state } = (req.query ?? {}) as { code?: unknown; state?: unknown };
    const verified = verifyOAuthState(state, s.googleClientSecret, { clientId: s.googleClientId });
    if (!verified.ok) return reply.code(400).send({ error: verified.error });
    if (typeof code !== 'string' || !code) return reply.code(400).send({ error: 'کد تایید گوگل ارسال نشده است.' });

    const origin = safeRequestOrigin({
      protocol: req.protocol,
      host: req.headers.host,
      forwardedHost: req.headers['x-forwarded-host'],
      forwardedProto: req.headers['x-forwarded-proto'],
    });
    const redirectUri = s.googleRedirectUri || `${origin}/api/v1/auth/oauth/google/callback`;

    const tokenRes = await undiciFetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: s.googleClientId,
        client_secret: s.googleClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });
    if (!tokenRes.ok) return reply.code(502).send({ error: 'تبادل توکن با گوگل ناموفق بود.' });
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) return reply.code(401).send({ error: 'توکن گوگل دریافت نشد.' });

    const userRes = await undiciFetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!userRes.ok) return reply.code(502).send({ error: 'دریافت پروفایل گوگل ناموفق بود.' });
    const profile = (await userRes.json()) as {
      id?: string; email?: string; name?: string; picture?: string; verified_email?: boolean;
    };
    if (!profile.email || !profile.id) return reply.code(400).send({ error: 'ایمیل گوگل در دسترس نیست.' });
    if (profile.verified_email !== true) {
      return reply.code(400).send({ error: 'ایمیل حساب گوگل تأیید شده نیست.' });
    }
    // Public profile photo (always present with the `profile` scope) and, when
    // the listener granted the birthDay scope, the birthday from the People API.
    const googleAvatar = googleAvatarUrl(profile.picture);
    const googleBirthDate = await fetchGoogleBirthday(tokenJson.access_token);

    const email = profile.email.toLowerCase();
    // Linking flow: a signed-in user proved ownership of this Google account in
    // the same browser and the state carries their user id. Attach it explicitly
    // instead of signing in or touching any other account.
    if (verified.payload.link) {
      const target = await prisma.user.findUnique({
        where: { id: verified.payload.link },
        select: { id: true, email: true, googleId: true, avatarUrl: true, birthDate: true },
      });
      if (!target) return reply.code(404).send({ error: 'حساب کاربری برای اتصال پیدا نشد.' });
      if (target.googleId && target.googleId !== profile.id) {
        return reply.code(409).send({ error: 'این حساب به گوگل دیگری وصل است؛ ابتدا اتصال فعلی را قطع کنید.' });
      }
      const owner = await prisma.user.findFirst({ where: { googleId: profile.id }, select: { id: true } });
      if (owner && owner.id !== target.id) {
        return reply.code(409).send({ error: 'این حساب گوگل به حساب دیگری وصل است.' });
      }
      const linkData: { googleId?: string; avatarUrl?: string; birthDate?: string } = {};
      if (target.googleId !== profile.id) linkData.googleId = profile.id;
      if (!target.avatarUrl && googleAvatar) linkData.avatarUrl = googleAvatar;
      if (!target.birthDate && googleBirthDate) linkData.birthDate = googleBirthDate;
      if (Object.keys(linkData).length > 0) {
        await prisma.user.update({ where: { id: target.id }, data: linkData });
      }
      await auditFromReq(req, 'user.oauth_link', { type: 'user', id: target.id }, undefined, undefined, { provider: 'google' });
      const back = safeClientRedirect(verified.payload.redirect) ?? '/profile?tab=account&oauth=google&linked=1';
      return reply.redirect(back, 302);
    }

    // Match the provider id first. Matching a pre-existing account by *email* and
    // then attaching `googleId` lets anyone pre-register a victim's address with a
    // password they know; the victim's next Google sign-in would land inside the
    // attacker's account (pre-hijack). Linking by email is therefore refused.
    let user = await prisma.user.findFirst({
      where: { googleId: profile.id },
      select: {
        id: true, email: true, username: true, displayName: true, role: true, googleId: true,
        avatarUrl: true, birthDate: true, bio: true,
      },
    });
    if (!user) {
      const byEmail = await prisma.user.findUnique({
        where: { email },
        select: {
          id: true, googleId: true, email: true, username: true, displayName: true, role: true,
          avatarUrl: true, birthDate: true, bio: true,
        },
      });
      if (byEmail && !byEmail.googleId) {
        return reply.code(409).send({
          error: 'این ایمیل قبلاً با رمز عبور ثبت شده است. ابتدا با رمز وارد شوید و از تنظیمات، ورود گوگل را وصل کنید.',
        });
      }
      if (byEmail && byEmail.googleId !== profile.id) {
        return reply.code(409).send({
          error: 'این ایمیل به حساب گوگل دیگری وصل است.',
        });
      }
      if (byEmail) user = byEmail;
    }
    if (!user) {
      if (!(await getConfigFlag('registrationEnabled', true))) {
        return reply.code(403).send({ error: 'ثبت‌نام در حال حاضر غیرفعال است.' });
      }
      const baseUsername = email.split('@')[0]!.replace(/[^a-z0-9._-]/g, '').slice(0, 20) || 'user';
      const candidateUsername = `${baseUsername}_${crypto.randomBytes(2).toString('hex')}`;
      try {
        user = await prisma.user.create({
          data: {
            email,
            username: candidateUsername,
            googleId: profile.id,
            displayName: (profile.name ?? baseUsername).slice(0, 80),
            ...(googleAvatar ? { avatarUrl: googleAvatar } : {}),
            ...(googleBirthDate ? { birthDate: googleBirthDate } : {}),
            passwordHash: await hashPassword(randomUnusablePassword()),
            role: 'user',
          },
          select: {
            id: true, email: true, username: true, displayName: true, role: true, googleId: true,
            avatarUrl: true, birthDate: true, bio: true,
          },
        });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
        user = await prisma.user.findFirst({
          where: { googleId: profile.id },
          select: {
            id: true, email: true, username: true, displayName: true, role: true, googleId: true,
            avatarUrl: true, birthDate: true, bio: true,
          },
        });
        if (!user) throw err;
      }
    } else if (!user.googleId) {
      // Unreachable with the guard above unless the row was created between the two
      // queries; keep it explicit rather than silently attaching.
      await prisma.user.update({ where: { id: user.id }, data: { googleId: profile.id } }).catch(() => undefined);
    }

    if (!user) return reply.code(500).send({ error: 'ورود گوگل ناتمام ماند.' });
    // Refresh empty profile fields from Google on sign-in; never overwrite a
    // value the listener already set (custom avatar, manually entered birthday).
    const fill: { avatarUrl?: string; birthDate?: string } = {};
    if (!user.avatarUrl && googleAvatar) fill.avatarUrl = googleAvatar;
    if (!user.birthDate && googleBirthDate) fill.birthDate = googleBirthDate;
    if (Object.keys(fill).length > 0) {
      await prisma.user.update({ where: { id: user.id }, data: fill }).catch(() => undefined);
      user = { ...user, ...fill };
    }
    const redirect = verified.payload.redirect ?? safeClientRedirect((req.query as { redirect?: unknown })?.redirect);
    const challenge = await factorChallenge(user.id, redirect, verified.payload.challenge);
    if (challenge) return reply.redirect(challenge, 302);
    const { token } = await createSession(user.id);
    if (redirect) {
      return redirectWithSession(reply, redirect, token, verified.payload.challenge);
    }
    return { token, user };
  });

  // ── Telegram Login Widget Page (for Web & Mobile deep-link flow) ───────────
  app.get('/api/v1/auth/telegram/widget', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.telegramBotToken || !s.telegramBotUsername) {
      return reply.code(503).type('text/html; charset=utf-8').send(
        '<!doctype html><html dir="rtl" lang="fa"><body style="font-family:sans-serif;background:#0a0f12;color:#eef2f3;display:grid;place-items:center;min-height:100vh"><p>ورود با تلگرام در تنظیمات ادمین پیکربندی نشده است.</p></body></html>',
      );
    }
    const { redirect, code_challenge: rawChallenge } = (req.query ?? {}) as { redirect?: string; code_challenge?: unknown };
    const rawRedirect = typeof redirect === 'string' ? redirect.trim() : '';
    const isMobile = rawRedirect === 'mobile';
    const mobileChallenge = isValidPkceChallenge(rawChallenge) ? rawChallenge : '';
    const safeWebRedirect = isMobile ? '/' : safeWidgetRedirect(rawRedirect, process.env.PUBLIC_ORIGIN);
    const bot = s.telegramBotUsername.replace(/[^a-zA-Z0-9_]/g, '');

    const html = `<!doctype html>
<html dir="rtl" lang="fa">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>ورود با تلگرام — رادیو کانژه</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#081012;color:#f1f5f4;font-family:system-ui,-apple-system,sans-serif;padding:20px}
    .card{max-width:380px;width:100%;background:#101b1e;border:1px solid #1f3338;border-radius:18px;padding:28px 22px;text-align:center}
    h1{font-size:19px;margin:0 0 8px}
    p{font-size:13px;color:#93aba8;line-height:1.7;margin:0 0 20px}
    #status{font-size:13px;color:#1db9a3;margin-top:14px;min-height:20px}
    #fallback{display:none;margin-top:16px;font-size:12px;color:#f59e0b;line-height:1.7;background:rgba(245,158,11,.1);padding:10px;border-radius:10px}
  </style>
</head>
<body>
  <div class="card">
    <h1>ورود با تلگرام</h1>
    <p>برای ورود به حساب رادیو کانژه روی دکمه‌ی زیر بزنید و درخواست را در تلگرام تأیید کنید.</p>
    <div id="widget-wrap">
      <script async src="https://telegram.org/js/telegram-widget.js?22"
        data-telegram-login="${bot}"
        data-size="large"
        data-radius="12"
        data-request-access="write"
        data-onauth="onTelegramAuth(user)"></script>
    </div>
    <div id="status"></div>
    <div id="fallback">اگر دکمه‌ی تلگرام نمایش داده نشد: ۱) در ایران برای لود شدن اسکریپت <code>telegram.org</code> فیلترشکن را روشن کنید، ۲) در <code>@BotFather</code> با دستور <code>/setdomain</code> دامنه‌ی <code>kanzhe.ir</code> را برای ربات <code>@${bot}</code> ثبت کنید.</div>
  </div>
  <script>
    var isMobile = ${inlineScriptJson(isMobile)};
    var webRedirect = ${inlineScriptJson(safeWebRedirect)};
    var mobileChallenge = ${inlineScriptJson(mobileChallenge)};
    var webVerifier = '';
    var webChallenge = '';
    function b64url(bytes) {
      var bin = '';
      for (var i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
      return btoa(bin).split('+').join('-').split('/').join('_').replace(/=+$/, '');
    }
    function ensureChallenge() {
      if (isMobile) return Promise.resolve(mobileChallenge);
      if (webChallenge) return Promise.resolve(webChallenge);
      if (!window.crypto || !window.crypto.subtle) return Promise.resolve('');
      webVerifier = b64url(window.crypto.getRandomValues(new Uint8Array(32)));
      return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(webVerifier))
        .then(function(buf) {
          webChallenge = b64url(new Uint8Array(buf));
          try { sessionStorage.setItem('jm_oauth_verifier', webVerifier); } catch (e) {}
          return webChallenge;
        }).catch(function() { return ''; });
    }
    setTimeout(function(){
      var iframe = document.querySelector('#widget-wrap iframe');
      if (!iframe) document.getElementById('fallback').style.display = 'block';
    }, 4500);
    window.onTelegramAuth = function(user) {
      var st = document.getElementById('status');
      st.textContent = 'در حال ورود…';
      ensureChallenge().then(function(pkce) {
        return fetch('/api/v1/auth/telegram', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({}, user, {
            clientRedirect: isMobile ? 'kanzhe://auth' : webRedirect,
            codeChallenge: pkce || undefined
          }))
        }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); });
      })
        .then(function(res){
          if (res.ok && res.d && res.d.totpRequired && res.d.challengeUrl) { window.location.href = res.d.challengeUrl; return; }
          if (!res.ok || !res.d || (!res.d.token && !res.d.code)) {
            st.style.color = '#ef4444';
            st.textContent = (res.d && res.d.error) ? res.d.error : 'ورود ناموفق بود.';
            return;
          }
          if (res.d.code) {
            var code = encodeURIComponent(res.d.code);
            if (isMobile) window.location.href = 'kanzhe://auth?code=' + code;
            else {
              var sepCode = webRedirect.indexOf('?') === -1 ? '?' : '&';
              window.location.href = webRedirect + sepCode + 'code=' + code;
            }
            return;
          }
          // Legacy fallback only for a page whose browser cannot compute PKCE.
          var tok = encodeURIComponent(res.d.token);
          if (isMobile) {
            window.location.href = 'kanzhe://auth?token=' + tok;
          } else {
            var sep = webRedirect.indexOf('?') === -1 ? '?' : '&';
            window.location.href = webRedirect + sep + 'token=' + tok;
          }
        })
        .catch(function(){
          st.style.color = '#ef4444';
          st.textContent = 'خطا در ارتباط با سرور.';
        });
    };
  </script>
</body>
</html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  // ── Telegram Login Widget Auth ──────────────────────────────────────────────
  app.post('/api/v1/auth/telegram', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.telegramBotToken) {
      return reply.code(503).send({ error: 'ورود با تلگرام در تنظیمات ادمین پیکربندی نشده است.' });
    }
    const data = (req.body ?? {}) as Record<string, unknown>;
    const hash = typeof data.hash === 'string' ? data.hash : '';
    const tgId = data.id !== undefined ? String(data.id) : '';
    const authDate = Number(data.auth_date ?? 0);
    if (!hash || !tgId || !authDate) {
      return reply.code(400).send({ error: 'اطلاعات ورود تلگرام ناقص است.' });
    }
    const nowSec = Date.now() / 1000;
    if (Math.abs(nowSec - authDate) > 86_400) {
      return reply.code(401).send({ error: 'نشست تلگرام منقضی شده است.' });
    }

    const checkString = Object.keys(data)
      .filter((k) => k !== 'hash' && k !== 'clientRedirect' && k !== 'codeChallenge' && data[k] !== undefined && data[k] !== null && data[k] !== '')
      .sort()
      .map((k) => `${k}=${String(data[k])}`)
      .join('\n');
    const secretKey = crypto.createHash('sha256').update(s.telegramBotToken).digest();
    const expectedHash = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');
    if (expectedHash.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(hash))) {
      return reply.code(401).send({ error: 'امضای امنیتی تلگرام نامعتبر است.' });
    }

    const nowMs = Date.now();
    for (const [seenKey, exp] of seenTelegramAuths) {
      if (exp <= nowMs) seenTelegramAuths.delete(seenKey);
    }
    const replayKey = `${tgId}:${hash}`;
    if (seenTelegramAuths.has(replayKey)) {
      return reply.code(401).send({ error: 'این نشست تلگرام قبلاً استفاده شده است.' });
    }
    if (seenTelegramAuths.size >= 5000) {
      const oldest = seenTelegramAuths.keys().next().value;
      if (oldest !== undefined) seenTelegramAuths.delete(oldest);
    }
    seenTelegramAuths.set(replayKey, nowMs + 86_400_000);

    const tgUsername = typeof data.username === 'string' ? data.username.trim().toLowerCase() : null;
    const displayName = [data.first_name, data.last_name].filter((v) => typeof v === 'string' && v.trim()).join(' ').trim()
      || tgUsername
      || `Telegram ${tgId}`;

    let user = await prisma.user.findUnique({
      where: { telegramId: tgId },
      select: { id: true, email: true, username: true, displayName: true, role: true },
    });
    if (!user) {
      if (!(await getConfigFlag('registrationEnabled', true))) {
        return reply.code(403).send({ error: 'ثبت‌نام در حال حاضر غیرفعال است.' });
      }
      const syntheticEmail = `tg_${tgId}@telegram.kanzhe.local`;
      const baseUsername = tgUsername && /^[a-z0-9._-]{3,32}$/.test(tgUsername)
        ? tgUsername
        : `tg_${tgId}`;
      const existingUsername = await prisma.user.findUnique({ where: { username: baseUsername }, select: { id: true } });
      const candidateUsername = existingUsername ? `tg_${tgId}_${crypto.randomBytes(2).toString('hex')}` : baseUsername;
      try {
        user = await prisma.user.create({
          data: {
            email: syntheticEmail,
            username: candidateUsername,
            telegramId: tgId,
            displayName: displayName.slice(0, 80),
            passwordHash: await hashPassword(randomUnusablePassword()),
            role: 'user',
          },
          select: { id: true, email: true, username: true, displayName: true, role: true },
        });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
        user = await prisma.user.findUnique({
          where: { telegramId: tgId },
          select: { id: true, email: true, username: true, displayName: true, role: true },
        });
        if (!user) throw err;
      }
    }
    const redirect = safeClientRedirect(data.clientRedirect);
    const codeChallenge = isValidPkceChallenge(data.codeChallenge) ? data.codeChallenge : undefined;
    const challengeUrl = await factorChallenge(user.id, redirect, codeChallenge);
    if (challengeUrl) return { totpRequired: true, challengeUrl };
    const { token } = await createSession(user.id);
    if (redirect && codeChallenge) {
      const exchangeCode = await issueExchangeCode(token, codeChallenge);
      return { code: exchangeCode, user };
    }
    return { token, user };
  });
}
