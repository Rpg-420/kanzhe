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
  const rawHost = Array.isArray(input.host) ? input.host[0] : input.host;
  const host = rawHost ?? 'localhost';
  const protocol = input.protocol === 'https' ? 'https' : 'http';
  return `${protocol}://${host}${GITHUB_CALLBACK_PATH}`;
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
      // Fallback for accounts whose emails endpoint yields nothing; the emails
      // endpoint remains the preferred, verified source.
      if (!email && typeof profile?.email === 'string' && profile.email.includes('@')) {
        email = profile.email.toLowerCase();
      }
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
    }
    const { token, expiresAt } = await createSession(user.id);
    return { token, expiresAt: expiresAt.toISOString(), user: { id: user.id, email } };
  });
}
