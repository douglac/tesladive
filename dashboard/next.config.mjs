// SPDX-License-Identifier: GPL-3.0-only
export default {
  generateBuildId: async () => process.env.DIVE_BUILD_COMMIT || null,
  basePath: '/app',
  outputFileTracingRoot: import.meta.dirname,
  poweredByHeader: false,
  devIndicators: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
          },
        ],
      },
    ]
  },
}
