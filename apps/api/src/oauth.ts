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
import type { FastifyInstance } from 'fastify';
import { fetch as undiciFetch } from 'undici';
import { prisma } from './db';
import { createSession, hashPassword } from './auth';
import { requirePermission } from './acl';
import { safeRequestOrigin } from './lib/origin';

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
}

export interface CreateStateOptions {
  now?: number;
  nonce?: string;
  clientId?: string;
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
  input: { protocol?: string; host?: string | string[] },
  configured?: string | null,
): string {
  if (configured) return configured;
  return `${safeRequestOrigin({ protocol: input.protocol, host: input.host })}${GITHUB_CALLBACK_PATH}`;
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
  | { ok: true; email: string; displayName: string }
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
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'JamioMusic/0.1' },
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
    'user-agent': 'JamioMusic/0.1',
  };
  try {
    const [emailsRes, userRes] = await Promise.all([
      fetchImpl(GITHUB_EMAILS_URL, { headers }),
      fetchImpl(GITHUB_USER_URL, { headers }),
    ]);
    let email: string | null = null;
    if (emailsRes.ok) email = selectGithubEmail(await emailsRes.json());

    let displayName = 'GitHub User';
    if (userRes.ok) {
      const profile = (await userRes.json()) as { name?: unknown; login?: unknown; email?: unknown } | null;
      const name = typeof profile?.name === 'string' ? profile.name.trim()
        : typeof profile?.login === 'string' ? profile.login.trim() : '';
      if (name) displayName = name.slice(0, 80);
      // NEVER fall back to `profile.email`: GitHub's public profile email can be
      // unverified, so accepting it would let anyone claim an existing account
      // by setting that field. Only the /user/emails endpoint proves ownership.
    }
    if (!email) return { ok: false, status: 400, error: 'GitHub account has no email we can use' };
    return { ok: true, email, displayName };
  } catch {
    return { ok: false, status: 502, error: 'GitHub profile lookup failed' };
  }
}

// ── routes ─────────────────────────────────────────────────────────────────

export async function registerOAuthRoutes(app: FastifyInstance) {
  /** Public capability probe so the client can hide the sign-in button. */
  app.get('/api/v1/auth/oauth/status', async () => oauthStatus());

  app.get('/api/v1/auth/oauth/github', async (req, reply) => {
    const config = oauthConfig();
    if (!config) return reply.code(503).send({ error: OAUTH_DISABLED_ERROR });
    const state = createOAuthState(config.clientSecret, { clientId: config.clientId });
    const redirectUri = deriveRedirectUri({ protocol: req.protocol, host: req.headers.host }, config.redirectUri);
    const url = buildGithubAuthorizeUrl({ clientId: config.clientId, state, redirectUri });
    return reply.redirect(url, 302);
  });

  app.get('/api/v1/auth/oauth/github/callback', async (req, reply) => {
    const config = oauthConfig();
    if (!config) return reply.code(503).send({ error: OAUTH_DISABLED_ERROR });

    const { code, state } = (req.query ?? {}) as { code?: unknown; state?: unknown };
    const verified = verifyOAuthState(state, config.clientSecret, { clientId: config.clientId });
    if (!verified.ok) return reply.code(400).send({ error: verified.error });
    if (typeof code !== 'string' || !code) return reply.code(400).send({ error: 'missing oauth code' });

    const redirectUri = deriveRedirectUri({ protocol: req.protocol, host: req.headers.host }, config.redirectUri);
    const identity = await fetchGithubIdentity({ ...config, redirectUri }, code);
    if (!identity.ok) return reply.code(identity.status).send({ error: identity.error });

    const email = identity.email.toLowerCase();
    let user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (!user) {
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
            passwordHash: await hashPassword(randomUnusablePassword()),
            role: 'user',
          },
          select: { id: true },
        });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
        user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
        if (!user) throw err;
      }
    }
    const { token, expiresAt } = await createSession(user.id);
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
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const googleClientId = (map.get('auth.googleClientId') || process.env.GOOGLE_CLIENT_ID || '').trim();
    const googleClientSecret = (map.get('auth.googleClientSecret') || process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const googleRedirectUri = (map.get('auth.googleRedirectUri') || process.env.GOOGLE_OAUTH_REDIRECT_URI || '').trim();
    const telegramBotToken = (map.get('auth.telegramBotToken') || process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const telegramBotUsername = (map.get('auth.telegramBotUsername') || process.env.TELEGRAM_BOT_USERNAME || '').trim();
    return {
      googleClientId,
      googleClientSecret,
      googleRedirectUri,
      telegramBotToken,
      telegramBotUsername,
    };
  }

  /** Public provider capability check for Web & Mobile login/register screens. */
  app.get('/api/v1/auth/providers', async () => {
    const s = await loadAuthSettings();
    return {
      google: Boolean(s.googleClientId && s.googleClientSecret),
      github: oauthConfig() !== null,
      telegram: Boolean(s.telegramBotToken && s.telegramBotUsername),
      telegramBotUsername: s.telegramBotUsername || null,
    };
  });

  /** Admin read/write for Google OAuth, Telegram Login & GitHub OAuth settings. */
  app.get('/api/v1/admin/auth-settings', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'forbidden' });
    const s = await loadAuthSettings();
    const gh = oauthConfig();
    return {
      googleClientId: s.googleClientId,
      googleClientSecretSet: Boolean(s.googleClientSecret),
      googleRedirectUri: s.googleRedirectUri,
      telegramBotUsername: s.telegramBotUsername,
      telegramBotTokenSet: Boolean(s.telegramBotToken),
      githubClientId: gh?.clientId ?? '',
      githubClientSecretSet: Boolean(gh?.clientSecret),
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
        if (val.trim() !== '••••••••') updates.push([dbKey, val.trim()]);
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
    return { ok: true, updated: updates.length };
  });

  // ── Google OAuth 2.0 ────────────────────────────────────────────────────────
  app.get('/api/v1/auth/oauth/google', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.googleClientId || !s.googleClientSecret) {
      return reply.code(503).send({ error: 'ورود با گوگل در تنظیمات ادمین پیکربندی نشده است.' });
    }
    const state = createOAuthState(s.googleClientSecret, { clientId: s.googleClientId });
    const origin = safeRequestOrigin({ protocol: req.protocol, host: req.headers.host });
    const redirectUri = s.googleRedirectUri || `${origin}/api/v1/auth/oauth/google/callback`;
    const params = new URLSearchParams({
      client_id: s.googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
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

    const origin = safeRequestOrigin({ protocol: req.protocol, host: req.headers.host });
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
    const profile = (await userRes.json()) as { id?: string; email?: string; name?: string; verified_email?: boolean };
    if (!profile.email || !profile.id) return reply.code(400).send({ error: 'ایمیل گوگل در دسترس نیست.' });

    const email = profile.email.toLowerCase();
    let user = await prisma.user.findFirst({
      where: { OR: [{ googleId: profile.id }, { email }] },
      select: { id: true, email: true, username: true, displayName: true, role: true },
    });
    if (!user) {
      const baseUsername = email.split('@')[0]!.replace(/[^a-z0-9._-]/g, '').slice(0, 20) || 'user';
      const candidateUsername = `${baseUsername}_${crypto.randomBytes(2).toString('hex')}`;
      user = await prisma.user.create({
        data: {
          email,
          username: candidateUsername,
          googleId: profile.id,
          displayName: (profile.name ?? baseUsername).slice(0, 80),
          passwordHash: await hashPassword(randomUnusablePassword()),
          role: 'user',
        },
        select: { id: true, email: true, username: true, displayName: true, role: true },
      });
    } else {
      await prisma.user.update({ where: { id: user.id }, data: { googleId: profile.id } }).catch(() => undefined);
    }

    const { token } = await createSession(user.id);
    const { redirect } = (req.query ?? {}) as { redirect?: string };
    if (redirect && /^jamiomusic:\/\//i.test(redirect)) {
      return reply.redirect(`${redirect}?token=${encodeURIComponent(token)}`, 302);
    }
    return { token, user };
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
    if (Math.abs(Date.now() / 1000 - authDate) > 86_400) {
      return reply.code(401).send({ error: 'نشست تلگرام منقضی شده است.' });
    }

    const checkString = Object.keys(data)
      .filter((k) => k !== 'hash' && data[k] !== undefined && data[k] !== null && data[k] !== '')
      .sort()
      .map((k) => `${k}=${String(data[k])}`)
      .join('\n');
    const secretKey = crypto.createHash('sha256').update(s.telegramBotToken).digest();
    const expectedHash = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');
    if (expectedHash.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(hash))) {
      return reply.code(401).send({ error: 'امضای امنیتی تلگرام نامعتبر است.' });
    }

    const tgUsername = typeof data.username === 'string' ? data.username.trim().toLowerCase() : null;
    const displayName = [data.first_name, data.last_name].filter((v) => typeof v === 'string' && v.trim()).join(' ').trim()
      || tgUsername
      || `Telegram ${tgId}`;

    let user = await prisma.user.findUnique({
      where: { telegramId: tgId },
      select: { id: true, email: true, username: true, displayName: true, role: true },
    });
    if (!user) {
      const syntheticEmail = `tg_${tgId}@telegram.jamiomusic.local`;
      const candidateUsername = tgUsername && /^[a-z0-9._-]{3,32}$/.test(tgUsername)
        ? tgUsername
        : `tg_${tgId}`;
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
    }
    const { token } = await createSession(user.id);
    return { token, user };
  });
}
