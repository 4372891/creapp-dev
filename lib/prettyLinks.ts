// Clean URLs for published sites.
//
// Generated pages link to each other the way a static folder works:
// href="index.html", href="about.html#team". That is correct for the ZIP
// download — those files have to open from a plain folder, from file://, and
// from any dumb static host — but it is ugly on a real site, where it turns
// into salon.creapp.dev/index.html#services.
//
// The serving route already understands clean paths: "/" resolves to
// index.html and "/about" to about.html (app/s/[slug]/[[...path]]/route.ts).
// Nothing was producing those paths, so this closes the gap by rewriting the
// links on the way into storage. The stored project HTML is left untouched,
// which is what keeps the ZIP working.
//
// Links are RELATIVE rather than root-relative on purpose. A published site is
// reachable two ways — slug.creapp.dev/about and creapp.dev/s/slug/about — and
// href="/about" would break the second. href="about" resolves correctly under
// both.

const SKIP_PREFIX = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i

/** Rewrite one href. Returns null when it should be left exactly as it is. */
function rewriteHref(
  href: string,
  currentFilename: string,
  pageFilenames: Set<string>
): string | null {
  const raw = href.trim()
  if (!raw) return null

  // Absolute URLs, mailto:, tel:, protocol-relative, bare anchors and
  // already-root-relative paths are all somebody else's business.
  if (SKIP_PREFIX.test(raw)) return null

  const match = raw.match(/^(?:\.\/)?([A-Za-z0-9._-]+\.html)(#.*)?$/)
  if (!match) return null

  const file = match[1]
  const anchor = match[2] || ''

  // Only rewrite links that point at a page this site actually has. Anything
  // else might be a file we know nothing about, and a broken link is worse
  // when we are the ones who broke it.
  if (!pageFilenames.has(file)) return null

  // A link to the page you are already on becomes a pure anchor, so the
  // browser scrolls instead of reloading. This is the whole nav of a
  // single-page site: index.html#services on index.html becomes #services.
  if (file === currentFilename) return anchor || './'

  if (file === 'index.html') return `./${anchor}`

  return file.replace(/\.html$/, '') + anchor
}

/**
 * Rewrite the internal links of one published page.
 *
 * @param html            the page's HTML
 * @param currentFilename the page's own filename, e.g. "about.html"
 * @param pageFilenames   every filename in this site
 */
export function prettifyLinks(
  html: string,
  currentFilename: string,
  pageFilenames: Set<string>
): string {
  if (!html) return html

  // Only <a> tags. Deliberately not <link>, <script> or <form action>: the
  // canonical URL, the stylesheet and the form endpoint must survive intact.
  return html.replace(/<a\b[^>]*>/gi, (tag) => {
    return tag.replace(
      /(\shref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
      (whole, prefix: string, dq?: string, sq?: string, bare?: string) => {
        const value = dq ?? sq ?? bare ?? ''
        const next = rewriteHref(value, currentFilename, pageFilenames)
        if (next === null) return whole
        // Always emit double quotes — the bare form is legal but fragile once
        // a value can contain a "#".
        return `${prefix}"${next}"`
      }
    )
  })
}
