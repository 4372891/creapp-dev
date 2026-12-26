// AI visibility (AEO/GEO) for PUBLISHED customer sites.
//
// Applied at publish time by app/api/publish, next to lib/seo.ts (titles,
// descriptions, social tags, canonical). This file adds what AI answer
// engines — ChatGPT, Claude, Perplexity, Copilot, Google AI Overviews — use
// to find a site and understand the business behind it:
//
//   • JSON-LD structured data on the home page
//   • robots.txt that lets search and AI crawlers in and points to the sitemap
//   • sitemap.xml listing every page
//   • llms.txt, a plain-text summary of the site for AI tools (llmstxt.org)
//
// Every value comes from the owner's verified facts or from the published
// pages themselves — nothing is invented, same rule as the page generator.
// Explained for visitors on /ai-visibility.
//
// Keep this file dependency-free: plain string building, easy to test.

export interface AiSeoFacts {
  businessName?: string
  email?: string
  phone?: string
  whatsapp?: boolean
  address?: string
  hours?: string
  offerings?: string
  links?: string
}

export interface AiSeoPlan {
  siteName?: string
  siteType?: string
  facts?: AiSeoFacts
}

export interface AiSeoPage {
  filename: string
  name: string
}

/** Public URL of one page — the same address lib/seo.ts puts in the canonical tag. */
export function pageUrlFor(siteBase: string, filename: string): string {
  return `${siteBase}/${filename === 'index.html' ? '' : filename.replace(/\.html$/, '')}`
}

/** Home page first, then the rest in the order the owner has them. */
export function orderPages<T extends { filename: string }>(pages: T[]): T[] {
  return [...pages.filter((p) => p.filename === 'index.html'), ...pages.filter((p) => p.filename !== 'index.html')]
}

// ─── Structured data (JSON-LD) ───

// Profiles that identify the business ("sameAs" in schema.org terms).
// Booking and payment links are left out: they are not the business itself.
const PROFILE_HOSTS = [
  'instagram.com', 'facebook.com', 'x.com', 'twitter.com', 'linkedin.com',
  'tiktok.com', 'youtube.com', 'pinterest.com', 'threads.net', 'github.com',
  'behance.net', 'dribbble.com', 'vimeo.com', 'soundcloud.com', 'tripadvisor.com',
  'yelp.com',
]

function urlsIn(text: string | undefined): string[] {
  if (!text) return []
  const out: string[] = []
  for (const raw of text.match(/https?:\/\/[^\s"'<>]+/gi) || []) {
    const url = raw.replace(/[),.;]+$/, '')
    try { new URL(url) } catch { continue }
    if (!out.includes(url)) out.push(url)
  }
  return out
}

export function profileLinks(links: string | undefined): string[] {
  return urlsIn(links).filter((url) => {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    return PROFILE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
  })
}

/** schema.org type per Creapp site type. Anything that is not clearly a
 *  local business or a person stays a plain Organization — no guessing. */
function schemaTypeFor(siteType: string | undefined): string {
  switch (siteType) {
    case 'restaurant': return 'Restaurant'
    case 'local-service': return 'LocalBusiness'
    case 'personal': return 'Person'
    default: return 'Organization'
  }
}

/** Opening hours are left out on purpose: the intake form takes them as free
 *  text and schema.org expects a strict format, so a wrong guess would do
 *  harm. They go into llms.txt instead, exactly as the owner wrote them. */
export function buildSiteJsonLd(opts: {
  plan: AiSeoPlan | null | undefined
  siteName: string
  description: string
  siteBase: string
  pageFilenames: Set<string>
  homeHtml: string
}): Record<string, unknown> {
  const f = opts.plan?.facts || {}
  const homeUrl = `${opts.siteBase}/`
  const entity: Record<string, unknown> = {
    '@type': schemaTypeFor(opts.plan?.siteType),
    '@id': `${homeUrl}#main`,
    name: opts.siteName,
    url: homeUrl,
    description: opts.description,
  }
  if (f.phone) entity.telephone = f.phone
  if (f.email) entity.email = f.email
  if (f.address) entity.address = f.address
  const img = opts.homeHtml.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i)
  if (img) entity.image = img[1]
  const sameAs = profileLinks(f.links)
  if (sameAs.length) entity.sameAs = sameAs
  if (opts.plan?.siteType === 'restaurant' && opts.pageFilenames.has('menu.html')) {
    // "menu" is the property Google's LocalBusiness documentation lists.
    entity.menu = pageUrlFor(opts.siteBase, 'menu.html')
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      entity,
      {
        '@type': 'WebSite',
        '@id': `${homeUrl}#website`,
        name: opts.siteName,
        url: homeUrl,
        publisher: { '@id': `${homeUrl}#main` },
      },
    ],
  }
}

/** Serialise so owner-typed text can never close the <script> tag. */
export function jsonLdScript(data: unknown): string {
  const json = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
  return `<script type="application/ld+json">${json}</script>`
}

/** Insert before </head>, only if the page has no JSON-LD yet — so
 *  republishing stays idempotent and hand-written markup is respected. */
export function injectJsonLd(html: string, data: unknown): string {
  if (/application\/ld\+json/i.test(html)) return html
  if (!/<\/head>/i.test(html)) return html
  return html.replace(/<\/head>/i, `${jsonLdScript(data)}\n</head>`)
}

// ─── robots.txt and sitemap.xml ───

export function buildRobotsTxt(siteBase: string): string {
  return [
    '# Search engines and AI answer engines are welcome',
    '# (Googlebot, Bingbot, OAI-SearchBot, Claude-SearchBot, PerplexityBot…).',
    'User-agent: *',
    'Allow: /',
    '',
    `Sitemap: ${siteBase}/sitemap.xml`,
    '',
  ].join('\n')
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** lastmod is the publish date: publishing is when changes go live. */
export function buildSitemapXml(urls: string[], publishedAt: string): string {
  const day = publishedAt.slice(0, 10)
  const body = urls
    .map((u) => `  <url><loc>${xmlEsc(u)}</loc><lastmod>${day}</lastmod></url>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`
}

// ─── llms.txt (format: https://llmstxt.org) ───
// H1 site name → blockquote summary → plain details → H2 link lists →
// an "Optional" section AI tools may skip when short on space.

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

function mdLinkText(s: string): string {
  return oneLine(s).replace(/[[\]]/g, '')
}

function offeringsLabel(siteType: string | undefined): string {
  switch (siteType) {
    case 'restaurant': return 'Menu'
    case 'local-service': return 'Services'
    case 'catalog': return 'Products'
    default: return 'Highlights'
  }
}

export function buildLlmsTxt(opts: {
  plan: AiSeoPlan | null | undefined
  siteName: string
  description: string
  siteBase: string
  pages: AiSeoPage[]
}): string {
  const f = opts.plan?.facts || {}
  const out: string[] = []

  out.push(`# ${oneLine(opts.siteName)}`, '')
  out.push(`> ${oneLine(opts.description)}`, '')

  const details: string[] = []
  if (f.phone) details.push(`- Phone: ${oneLine(f.phone)}${f.whatsapp ? ' (also on WhatsApp)' : ''}`)
  if (f.email) details.push(`- Email: ${oneLine(f.email)}`)
  if (f.address) details.push(`- Address: ${oneLine(f.address)}`)
  if (f.hours) details.push(`- Opening hours: ${oneLine(f.hours)}`)
  if (details.length) out.push(...details, '')

  // The owner's own list — menu, services, products — word for word.
  const offerings = (f.offerings || '').split('\n').map(oneLine).filter(Boolean)
  if (offerings.length) {
    out.push(`${offeringsLabel(opts.plan?.siteType)}:`, '')
    for (const o of offerings) out.push(`- ${o}`)
    out.push('')
  }

  out.push('## Pages', '')
  for (const p of orderPages(opts.pages)) {
    out.push(`- [${mdLinkText(p.name || p.filename.replace(/\.html$/, ''))}](${pageUrlFor(opts.siteBase, p.filename)})`)
  }
  out.push('')

  // Booking, payment and social links the owner provided.
  const links = urlsIn(f.links)
  if (links.length) {
    out.push('## Optional', '')
    for (const l of links) out.push(`- [${mdLinkText(new URL(l).hostname.replace(/^www\./, ''))}](${l})`)
    out.push('')
  }

  return out.join('\n')
}
