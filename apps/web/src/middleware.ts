import { gate } from '@/lib/crawl-gateway';
import { NextResponse, type NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/middleware';
import { CORS_HEADERS } from '@/lib/cors';

/** @profullstack/affiliates REF_COOKIE (the @profullstack/referrals cookie). */
const REF_COOKIE_NAME = 'referral_code';

// Content-Security-Policy is built per-request here (not in next.config) so it
// can carry a fresh script nonce — that lets us drop 'unsafe-inline' from
// script-src. Next.js reads the nonce from the request's CSP header and applies
// it to its inline bootstrap scripts; our own inline <script>s read x-nonce.

// Session recordings are uploaded to Supabase Storage and streamed straight
// from there by /l/<code> and the embeddable player, so that origin has to be
// in media-src on EVERY page — scoping it to /embed/* left the site's own
// replay pages silently blocking their <video> (nothing plays, console-only
// error). Derived from the same env var that builds the playback URLs, with
// the project wildcard as a fallback so a missing var can't re-break replay.
function mediaOrigin(): string {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return 'https://*.supabase.co';
  try {
    return new URL(base).origin;
  } catch {
    return 'https://*.supabase.co';
  }
}

// The OAuth consent page (/oauth/authorize, lib/mcp-oauth.ts) posts its form to
// /api/oauth/authorize, which answers 303 to the connecting app's redirect_uri
// (claude.ai, chatgpt.com, a loopback port for Claude Code). Chrome applies
// form-action to the redirect after a submit too, so that one page allows any
// https target and loopback; it may never be framed.
const OAUTH_CONSENT_PATH = '/oauth/authorize';

/**
 * OAuth discovery, registration, token and revoke are called by ChatGPT and
 * Claude backends with no session and a 10 s budget: no crawl gateway, no
 * Supabase session refresh.
 */
function isOAuthMachinePath(path: string): boolean {
  return (
    path.startsWith('/.well-known/oauth-') ||
    path.startsWith('/.well-known/openid-configuration') ||
    path === '/api/oauth/legacy-mcp-resource' ||
    path === '/api/oauth/register' ||
    path === '/api/oauth/token' ||
    path === '/api/oauth/revoke'
  );
}

function buildCsp(nonce: string, embeddable: boolean, consent = false): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' https://crawlproof.com https://datafa.st https://cdn.jsdelivr.net`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    `media-src 'self' blob: ${mediaOrigin()}`,
    "connect-src 'self' https: wss: https://crawlproof.com",
    // The home page ad.network unit is an iframe to crawlproof's ad frame.
    "frame-src 'self' https://crawlproof.com",
    // /embed/* is the public player — any site may frame it. That is the whole
    // point of the surface, and it is safe because the page is read-only: it
    // renders a <video> plus outbound links, and performs no authenticated
    // action, so there is nothing for a framing site to clickjack. Every other
    // path keeps the restrictive list.
    embeddable
      ? 'frame-ancestors *'
      : consent
        ? "frame-ancestors 'none'"
        : "frame-ancestors 'self' chrome-extension:",
    "base-uri 'self'",
    // The footer's newsletter form posts to pit.world when script is off. The
    // checkout pages (/upgrade/<plan>, /settings/copilot/add-credit) post to
    // this site, which answers 303 to the CoinPay payment page; Chrome applies
    // form-action to that redirect too.
    consent
      ? "form-action 'self' https: http://localhost:* http://127.0.0.1:* http://[::1]:*"
      : "form-action 'self' https://pit.world https://coinpayportal.com",
  ].join('; ');
}

export async function middleware(request: NextRequest) {
  if (isOAuthMachinePath(request.nextUrl.pathname)) return NextResponse.next();

  // Crawl gateway first: AI training crawlers get 402 Payment Required (or the
  // sales page at /crawl) unless they present a paid pass. People, Googlebot
  // and retrieval crawlers fall through to everything below.
  const answer = await gate(request);
  if (answer) return answer;

  const { pathname } = request.nextUrl;

  const isEmbed = pathname === '/embed' || pathname.startsWith('/embed/');

  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce, isEmbed, pathname === OAUTH_CONSENT_PATH);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);
  // Lets the root layout drop chrome (analytics, PWA prompt)
  // that has no business rendering inside someone else's page.
  if (isEmbed) requestHeaders.set('x-embed', '1');

  // Vanity channel URL: pairux.com/@handle serves the channel page (/c/handle).
  const vanity = /^\/@([A-Za-z0-9_]{3,30})$/.exec(pathname);
  if (vanity) {
    const url = request.nextUrl.clone();
    url.pathname = `/c/${vanity[1] ?? ''}`;
    const rewrite = NextResponse.rewrite(url, { request: { headers: requestHeaders } });
    rewrite.headers.set('content-security-policy', csp);
    return rewrite;
  }

  // Handle CORS preflight for API routes (desktop app uses file:// origin)
  if ((pathname.startsWith('/api/') || pathname === '/mcp') && request.method === 'OPTIONS') {
    return new NextResponse(null, {
      status: 204,
      headers: CORS_HEADERS,
    });
  }

  const response = await updateSession(request, requestHeaders);
  response.headers.set('content-security-policy', csp);

  // ?ref=<affiliate code>: first touch wins, kept in @profullstack/referrals'
  // cookie name so a signup is attributed once (lib/credits.ts onSignedIn).
  const ref = request.nextUrl.searchParams.get('ref');
  if (ref && /^[A-Za-z0-9_-]{4,40}$/.test(ref) && !request.cookies.get(REF_COOKIE_NAME)) {
    response.cookies.set(REF_COOKIE_NAME, ref, {
      path: '/',
      maxAge: 30 * 24 * 60 * 60,
      sameSite: 'lax',
      secure: request.nextUrl.protocol === 'https:',
      httpOnly: true,
    });
  }

  // Add CORS headers for API routes
  if (pathname.startsWith('/api/') || pathname === '/mcp') {
    for (const [key, value] of Object.entries(CORS_HEADERS)) {
      response.headers.set(key, value);
    }
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder assets
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
