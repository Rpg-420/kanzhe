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
/** Lightweight UA sniff: enough to pick the mobile host, not a device database. */
function isMobileUA(ua: string): boolean {
  return /Android.+Mobile|iPhone|iPod|Windows Phone|BlackBerry|Opera Mini|IEMobile|Mobile Safari|SamsungBrowser.+Mobile/i.test(ua);
}

export function middleware(req: NextRequest) {
  // Mobile browsers on the bare domain go to the mobile host (m.kanzhe.ir),
  // which serves the same Next.js app with the mobile shell/PWA. API routes,
  // downloads and the admin panel stay on their host.
  const host = (req.headers.get('host') || '').split(':')[0].toLowerCase();
  if ((host === 'kanzhe.ir' || host === 'www.kanzhe.ir') && req.method === 'GET') {
    const p = req.nextUrl.pathname;
    if (!p.startsWith('/api/') && !p.startsWith('/admin') && !p.startsWith('/downloads/') && !p.startsWith('/embed') && !p.startsWith('/_next/')) {
      const ua = req.headers.get('user-agent') || '';
      if (isMobileUA(ua)) {
        const url = req.nextUrl.clone();
        url.protocol = 'https:';
        url.host = 'm.kanzhe.ir';
        url.port = '';
        return NextResponse.redirect(url, 307);
      }
    }
  }
  // Desktop browsers on the mobile host go back to the main site.
  if (host === 'm.kanzhe.ir' && req.method === 'GET') {
    const p2 = req.nextUrl.pathname;
    if (!p2.startsWith('/api/') && !p2.startsWith('/admin') && !p2.startsWith('/downloads/') && !p2.startsWith('/embed') && !p2.startsWith('/_next/')) {
      const ua = req.headers.get('user-agent') || '';
      if (ua && !isMobileUA(ua)) {
        const url = req.nextUrl.clone();
        url.protocol = 'https:';
        url.host = 'kanzhe.ir';
        url.port = '';
        return NextResponse.redirect(url, 307);
      }
    }
  }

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
