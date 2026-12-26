import type { MetadataRoute } from 'next'

// robots.txt for creapp.dev itself. Customer sites never reach this file:
// middleware sends their /robots.txt to the copy app/api/publish uploads.
//
// Search engines and AI answer engines (OAI-SearchBot, Claude-SearchBot,
// PerplexityBot…) are all welcome on the public pages; only the logged-in
// app and the API are kept out.
const APP_URL = `https://${process.env.NEXT_PUBLIC_SITES_DOMAIN || 'creapp.dev'}`

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/admin', '/dashboard', '/project/', '/start', '/reset-password'],
    },
    sitemap: `${APP_URL}/sitemap.xml`,
  }
}
