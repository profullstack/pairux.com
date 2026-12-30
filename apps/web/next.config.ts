import type { NextConfig } from 'next';
import withSerwistInit from '@serwist/next';
import createNextIntlPlugin from 'next-intl/plugin';

// Request-scoped locale + messages (cookie > Accept-Language > en); no
// locale-prefixed routes, so every URL is unchanged.
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const withSerwist = withSerwistInit({
  swSrc: 'src/app/sw.ts',
  swDest: 'public/sw.js',
  disable: process.env.NODE_ENV === 'development',
});

const nextConfig: NextConfig = {
  // Enable React strict mode for better development experience
  reactStrictMode: true,

  // Don't advertise the framework in the X-Powered-By header.
  poweredByHeader: false,

  // Enable Turbopack (Next.js 16+ default)
  turbopack: {},

  // Standalone output for Docker deployment
  output: 'standalone',

  // Transpile shared packages
  transpilePackages: [
    '@pairux/shared-types',
    '@pairux/meeting-translation',
    '@pairux/meeting-copilot',
  ],

  // Image optimization
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co',
      },
    ],
  },

  // Headers for security
  headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          // X-Frame-Options intentionally omitted so PairUX can be embedded as
          // an iframe inside the TronBrowser extension (Chat → PairUX tab).
          // X-Frame-Options can't express "extensions only" (no chrome-extension
          // allowance), so framing is governed by the CSP frame-ancestors
          // directive below — scoped to 'self' + chrome-extension: (NOT '*', so
          // arbitrary websites can't frame us → no clickjacking).
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          // Content-Security-Policy is set per-request in middleware.ts so it can
          // carry a script nonce (drops 'unsafe-inline' from script-src).
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Permissions-Policy',
            value:
              'camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), display-capture=(self)',
          },
        ],
      },
      {
        // The OAuth consent page must never be framed (clickjacking an Allow).
        // middleware.ts also sends frame-ancestors 'none' for it.
        source: '/oauth/authorize',
        headers: [{ key: 'X-Frame-Options', value: 'DENY' }],
      },
      {
        // `curl -fsSL https://pairux.com/install.sh | sh`: serve the installer
        // as a shell script so browsers show it instead of guessing.
        source: '/install.sh',
        headers: [
          { key: 'Content-Type', value: 'text/x-sh; charset=utf-8' },
          { key: 'Cache-Control', value: 'public, max-age=300' },
        ],
      },
    ];
  },

  // The path-suffixed discovery forms some MCP clients try first
  // (/.well-known/oauth-protected-resource/mcp, RFC 9728 §3.1) answer
  // the same documents as the bare paths (lib/mcp-oauth.ts).
  rewrites() {
    return [
      {
        source: '/.well-known/oauth-protected-resource/api/v1/mcp',
        destination: '/api/oauth/legacy-mcp-resource',
      },
      {
        source: '/.well-known/oauth-protected-resource/:path*',
        destination: '/.well-known/oauth-protected-resource',
      },
      {
        source: '/.well-known/oauth-authorization-server/:path*',
        destination: '/.well-known/oauth-authorization-server',
      },
    ];
  },

  // Redirects
  redirects() {
    return [
      {
        source: '/github',
        destination: 'https://github.com/profullstack/pairux.com',
        permanent: false,
      },
    ];
  },
};

export default withNextIntl(withSerwist(nextConfig));
