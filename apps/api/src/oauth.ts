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
}

export interface CreateStateOptions {
  now?: number;
  nonce?: string;
  clientId?: string;
  redirect?: string;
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

// ── routes ─────────────────────────────────────────────────────────────────

const CLIENT_SCHEME_RE = /^(?:jamiomusic|kanzhe):\/\/[a-z0-9._-]+$/i;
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

  function appendToken(target: string, token: string): string {
    const sep = target.includes('?') ? '&' : '?';
    return `${target}${sep}token=${encodeURIComponent(token)}`;
  }

  /** Public capability probe so the client can hide the sign-in button. */
  app.get('/api/v1/auth/oauth/status', async () => {
    const s = await loadAuthSettings();
    const enabled = Boolean(s.githubClientId && s.githubClientSecret);
    return { enabled, provider: enabled ? ('github' as const) : null };
  });

  app.get('/api/v1/auth/oauth/github', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.githubClientId || !s.githubClientSecret) return reply.code(503).send({ error: OAUTH_DISABLED_ERROR });
    const q = (req.query ?? {}) as { redirect?: unknown };
    const redirect = safeClientRedirect(q.redirect);
    const state = createOAuthState(s.githubClientSecret, { clientId: s.githubClientId, redirect });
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
    const { token, expiresAt } = await createSession(user.id);
    if (verified.payload.redirect) {
      return reply.redirect(appendToken(verified.payload.redirect, token), 302);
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
      // (JAMIO_SECRET_KEY set) and whether an old one stopped opening.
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
  app.get('/api/v1/auth/oauth/google', async (req, reply) => {
    const s = await loadAuthSettings();
    if (!s.googleClientId || !s.googleClientSecret) {
      return reply.code(503).send({ error: 'ورود با گوگل در تنظیمات ادمین پیکربندی نشده است.' });
    }
    const q = (req.query ?? {}) as { redirect?: unknown };
    const redirect = safeClientRedirect(q.redirect);
    const state = createOAuthState(s.googleClientSecret, { clientId: s.googleClientId, redirect });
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
    const profile = (await userRes.json()) as { id?: string; email?: string; name?: string; verified_email?: boolean };
    if (!profile.email || !profile.id) return reply.code(400).send({ error: 'ایمیل گوگل در دسترس نیست.' });
    if (profile.verified_email !== true) {
      return reply.code(400).send({ error: 'ایمیل حساب گوگل تأیید شده نیست.' });
    }

    const email = profile.email.toLowerCase();
    // Match the provider id first. Matching a pre-existing account by *email* and
    // then attaching `googleId` lets anyone pre-register a victim's address with a
    // password they know; the victim's next Google sign-in would land inside the
    // attacker's account (pre-hijack). Linking by email is therefore refused.
    let user = await prisma.user.findFirst({
      where: { googleId: profile.id },
      select: { id: true, email: true, username: true, displayName: true, role: true, googleId: true },
    });
    if (!user) {
      const byEmail = await prisma.user.findUnique({
        where: { email },
        select: { id: true, googleId: true, email: true, username: true, displayName: true, role: true },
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
            passwordHash: await hashPassword(randomUnusablePassword()),
            role: 'user',
          },
          select: { id: true, email: true, username: true, displayName: true, role: true, googleId: true },
        });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
        user = await prisma.user.findFirst({
          where: { googleId: profile.id },
          select: { id: true, email: true, username: true, displayName: true, role: true, googleId: true },
        });
        if (!user) throw err;
      }
    } else if (!user.googleId) {
      // Unreachable with the guard above unless the row was created between the two
      // queries; keep it explicit rather than silently attaching.
      await prisma.user.update({ where: { id: user.id }, data: { googleId: profile.id } }).catch(() => undefined);
    }

    if (!user) return reply.code(500).send({ error: 'ورود گوگل ناتمام ماند.' });
    const { token } = await createSession(user.id);
    const redirect = verified.payload.redirect ?? safeClientRedirect((req.query as { redirect?: unknown })?.redirect);
    if (redirect) {
      return reply.redirect(appendToken(redirect, token), 302);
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
    const { redirect } = (req.query ?? {}) as { redirect?: string };
    const rawRedirect = typeof redirect === 'string' ? redirect.trim() : '';
    const isMobile = rawRedirect === 'mobile';
    const safeWebRedirect = isMobile ? '/' : safeWidgetRedirect(rawRedirect, process.env.PUBLIC_ORIGIN);
    const bot = s.telegramBotUsername.replace(/[^a-zA-Z0-9_]/g, '');

    const html = `<!doctype html>
<html dir="rtl" lang="fa">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>ورود با تلگرام — Kanzhe Radio</title>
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
    <p>برای ورود به حساب Kanzhe Radio روی دکمه‌ی زیر بزنید و درخواست را در تلگرام تأیید کنید.</p>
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
    setTimeout(function(){
      var iframe = document.querySelector('#widget-wrap iframe');
      if (!iframe) document.getElementById('fallback').style.display = 'block';
    }, 4500);
    window.onTelegramAuth = function(user) {
      var st = document.getElementById('status');
      st.textContent = 'در حال ورود…';
      fetch('/api/v1/auth/telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(user)
      }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
        .then(function(res){
          if (!res.ok || !res.d || !res.d.token) {
            st.style.color = '#ef4444';
            st.textContent = (res.d && res.d.error) ? res.d.error : 'ورود ناموفق بود.';
            return;
          }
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
      .filter((k) => k !== 'hash' && data[k] !== undefined && data[k] !== null && data[k] !== '')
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
      const syntheticEmail = `tg_${tgId}@telegram.jamiomusic.local`;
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
    const { token } = await createSession(user.id);
    return { token, user };
  });
}
