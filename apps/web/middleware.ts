import { NextResponse, type NextRequest } from 'next/server';

/**
 * Per-request CSP nonce for the web app.
 *
 * `script-src 'unsafe-inline'` was the only thing standing between a stored XSS
 * and the session token in localStorage. Next.js reads the nonce from this
 * request header and stamps it on its own bootstrap scripts, so the policy can
 * drop 'unsafe-inline' without breaking hydration; every inline script we write
 * ourselves (theme restore, JSON-LD, service worker) passes `nonce` explicitly.
 *
 * Only production is rewritten here: the dev server's HMR scripts are injected
 * outside Next's own render and would be blocked, so dev keeps the relaxed
 * policy from next.config.mjs.
 */
export function middleware(req: NextRequest) {
  if (process.env.NODE_ENV !== 'production') return NextResponse.next();

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const embed = req.nextUrl.pathname.startsWith('/embed');
  const csp = [
    "default-src 'self'",
    // strict-dynamic: the nonce'd bootstrap may load the chunks it needs; host
    // allowlists become irrelevant, which is exactly the point.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    // Inline event-handler attributes stay banned even though the policy above
    // is nonce-based (React never emits them).
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https: http:",
    "connect-src 'self' https: http: ws: wss:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    embed ? 'frame-ancestors *' : "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-nonce', nonce);
  // Next parses the nonce out of this header on the request side.
  requestHeaders.set('content-security-policy', csp);

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set('content-security-policy', csp);
  return res;
}

export const config = {
  // HTML documents only: static assets and API routes do not need a nonce.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon-|apple-|manifest|sw.js|api/).*)'],
};
