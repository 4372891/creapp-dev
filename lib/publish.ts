// Shared between the publish API route (Node) and middleware (Edge) —
// keep this file dependency-free.

/** Subdomains that must never become user sites. */
export const RESERVED_SLUGS = new Set([
  'www', 'api', 'app', 'admin', 'dashboard', 'mail', 'email', 'smtp', 'ftp',
  'blog', 'docs', 'help', 'support', 'status', 'dev', 'staging', 'test',
  'assets', 'cdn', 'static', 'img', 'images', 'files', 'download',
  'login', 'signup', 'auth', 'account', 'billing', 'pricing', 'checkout',
  'creapp', 's', 'sites', 'site', 'preview', 'demo', 'vercel', 'ns1', 'ns2',
])

/** Lowercase letters, digits and inner hyphens; 3–40 chars. */
export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug) && !slug.includes('--')
}

/** Turn any string into a usable slug suggestion (may return ''). */
export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
}
