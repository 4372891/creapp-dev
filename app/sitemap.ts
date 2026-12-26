import type { MetadataRoute } from 'next'

// Public pages of creapp.dev. Please add new public pages here as they appear.
const APP_URL = `https://${process.env.NEXT_PUBLIC_SITES_DOMAIN || 'creapp.dev'}`

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${APP_URL}/`, changeFrequency: 'weekly', priority: 1 },
    { url: `${APP_URL}/ai-visibility`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${APP_URL}/pricing`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${APP_URL}/terms`, changeFrequency: 'yearly', priority: 0.2 },
  ]
}
