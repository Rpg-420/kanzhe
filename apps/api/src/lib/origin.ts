/**
 * Turn a request's Host into a public origin without trusting the header blindly.
 *
 * `Host` and `X-Forwarded-*` are attacker-controlled. Used raw in an exported
 * M3U file or an OAuth `redirect_uri`, they can point a token or an audio URL at
 * another host. When the operator has declared `CORS_ORIGINS`, the header must
 * match that allowlist; in a local/dev install with no allowlist we still
 * shape-check it so CRLF, path segments and nonsense ports cannot be echoed.
 */
const DEV_ORIGINS = [
  'http://localhost:3000', 'http://localhost:3100',
  'http://127.0.0.1:3000', 'http://127.0.0.1:3100',
];
const CANONICAL_PROD_ORIGIN = 'https://kanzhe.ir';

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

function allowedOrigins(): string[] {
  const configured = process.env.CORS_ORIGINS?.trim();
  if (!configured) return DEV_ORIGINS;
  return configured.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
}

/** A syntactically valid host[:port] — no spaces, CRLF, paths or userinfo. */
function validHost(host: string): boolean {
  if (!host || host.length > 255 || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) return false;
  const ipv6 = host.startsWith('[');
  if (ipv6 && host.indexOf(']') < 0) return false;
  if (!ipv6 && host.split(':').length > 2) return false;
  const port = ipv6 ? host.slice(host.indexOf(']') + 1).replace(/^:/, '') : (host.split(':')[1] ?? '');
  if (port && (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)) return false;
  return true;
}

/**
 * Resolve the origin safe to embed in a URL. Explicit operator configuration
 * wins; otherwise a valid request host is accepted in development and checked
 * against CORS_ORIGINS in production. Never returns an unvalidated header.
 */
export function safeRequestOrigin(input: {
  protocol?: string | string[];
  host?: string | string[];
  forwardedHost?: string | string[];
  forwardedProto?: string | string[];
}): string {
  const explicit = process.env.PUBLIC_ORIGIN?.trim() || process.env.NEXT_PUBLIC_WEB_URL?.trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
    } catch { /* fall through to the request-derived origin */ }
  }

  const allowed = allowedOrigins();
  const configuredAllowlist = Boolean(process.env.CORS_ORIGINS?.trim());
  const isProduction = process.env.NODE_ENV === 'production';
  const host = first(input.forwardedHost) || first(input.host);
  if (host && validHost(host)) {
    const hinted = first(input.forwardedProto) || first(input.protocol);
    const proto = hinted === 'https' ? 'https' : 'http';
    const candidate = `${proto}://${host}`;
    // In production an undeclared Host header is attacker-controlled: only
    // accept it when it matches CORS_ORIGINS. Development keeps the local
    // header-derived origin so localhost ports just work.
    if (!isProduction && !configuredAllowlist) return candidate;
    if (configuredAllowlist && allowed.includes(candidate)) return candidate;
  }
  // A hostile or absent header must never become a URL: use a known origin.
  if (isProduction) return CANONICAL_PROD_ORIGIN;
  return allowed[0] ?? 'http://localhost:3100';
}
