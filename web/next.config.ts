import type { NextConfig } from 'next'
import { BACKEND } from './lib/backend.ts'

const config: NextConfig = {
  poweredByHeader: false,
  // Both off, or `next dev` writes an AGENTS.md into the project.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // On Vercel, vercel.json sends these paths to the backend. Everywhere else Next.js has to.
  rewrites: async () =>
    process.env.VERCEL
      ? []
      : ['/api/:path*', '/mcp', '/docs', '/openapi.json'].map((source) => ({ source, destination: BACKEND + source })),
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'same-origin' },
      ],
    },
  ],
}

export default config
