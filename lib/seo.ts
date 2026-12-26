// Deterministic post-processing applied at publish/download time: page
// titles, meta description, social-share tags, a generated favicon, and
// the visit-counter pixel. All insertions are only-if-absent so
// republishing stays idempotent, and it upgrades old projects for free.
// Regex-based (no DOM) so it runs server-side AND in the browser for ZIPs.

export interface SeoOptions {
  siteName: string
  pageName: string
  description: string
  primaryColor: string
  /** Canonical URL of this page (omit for ZIP downloads). */
  url?: string
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function faviconDataUri(primaryColor: string, initial: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${primaryColor}"/><text x="32" y="44" font-size="36" font-family="Arial, sans-serif" font-weight="700" text-anchor="middle" fill="#ffffff">${esc(initial)}</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/** Build a one-line site description from the plan's verified facts. */
export function buildSiteDescription(plan: {
  siteName?: string
  siteType?: string
  facts?: { address?: string; offerings?: string; phone?: string }
} | null | undefined, fallbackName: string): string {
  const name = plan?.siteName || fallbackName
  const typeLabels: Record<string, string> = {
    restaurant: 'Menu, hours, and reservations',
    'local-service': 'Services, prices, and appointments',
    portfolio: 'Selected work and contact',
    catalog: 'Products and orders',
    landing: 'Learn more and get in touch',
    personal: 'About and contact',
  }
  const tail = typeLabels[plan?.siteType || ''] || 'Learn more and get in touch'
  const place = plan?.facts?.address ? ` — ${plan.facts.address.split(',').slice(-1)[0].trim()}` : ''
  return `${name}${place}. ${tail}.`.slice(0, 160)
}

export function applySeoAndFavicon(html: string, opts: SeoOptions): string {
  if (!/<head[\s>]/i.test(html)) return html
  const inserts: string[] = []

  const fullTitle = opts.pageName.toLowerCase() === 'home'
    ? esc(opts.siteName)
    : `${esc(opts.pageName)} — ${esc(opts.siteName)}`

  if (!/<title[\s>]/i.test(html)) inserts.push(`<title>${fullTitle}</title>`)
  if (!/name=["']description["']/i.test(html)) inserts.push(`<meta name="description" content="${esc(opts.description)}">`)
  if (!/property=["']og:title["']/i.test(html)) {
    inserts.push(`<meta property="og:title" content="${fullTitle}">`)
    inserts.push(`<meta property="og:description" content="${esc(opts.description)}">`)
    inserts.push(`<meta property="og:type" content="website">`)
    if (opts.url) inserts.push(`<meta property="og:url" content="${esc(opts.url)}">`)
    const img = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i)
    if (img) inserts.push(`<meta property="og:image" content="${esc(img[1])}">`)
    inserts.push(`<meta name="twitter:card" content="summary_large_image">`)
  }
  if (opts.url && !/rel=["']canonical["']/i.test(html)) inserts.push(`<link rel="canonical" href="${esc(opts.url)}">`)
  if (!/rel=["'](?:icon|shortcut icon)["']/i.test(html)) {
    const initial = (opts.siteName.trim()[0] || 'C').toUpperCase()
    inserts.push(`<link rel="icon" href="${faviconDataUri(opts.primaryColor || '#111827', initial)}">`)
  }

  if (inserts.length === 0) return html
  return html.replace(/<\/head>/i, `${inserts.join('\n')}\n</head>`)
}

/** Invisible 1x1 pixel → /api/hit. No JavaScript, works from anywhere
 *  (subdomain, /s/ path, or a downloaded ZIP hosted elsewhere). */
export function injectVisitPixel(html: string, hitSrc: string): string {
  if (html.includes('/api/hit?s=')) return html
  if (!/<\/body>/i.test(html)) return html
  const pixel = `<img src="${esc(hitSrc)}" alt="" width="1" height="1" style="position:absolute;left:-9999px" loading="eager">`
  return html.replace(/<\/body>/i, `${pixel}\n</body>`)
}
