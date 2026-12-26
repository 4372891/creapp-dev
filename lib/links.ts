// Turning a raw href into something a non-technical owner can edit, and back.
//
// Generated sites only ever use destinations that actually work on a static
// host: another page, an anchor, an external URL, mailto:, tel:, or WhatsApp.
// The editor exposes exactly those, so an owner can't accidentally invent a
// destination the site can't honour.

export type LinkKind = 'page' | 'anchor' | 'url' | 'email' | 'phone' | 'whatsapp' | 'dead'

export interface ParsedLink {
  kind: LinkKind
  /** The editable part: a filename, an anchor id, a URL, an address, a number. */
  value: string
}

/** Links that look like buttons but go nowhere. These are what the pre-publish
 *  linter flags, and what the editor's counter counts. */
export function isDeadHref(href: string | null | undefined): boolean {
  const h = (href || '').trim()
  if (h === '' || h === '#') return true
  return /^javascript:\s*(void\s*\(\s*0\s*\)|;)?\s*$/i.test(h)
}

/** Best-effort read of an existing href so the editor can pre-fill itself. */
export function parseHref(href: string | null | undefined): ParsedLink {
  const h = (href || '').trim()
  if (isDeadHref(h)) return { kind: 'dead', value: '' }
  if (/^mailto:/i.test(h)) return { kind: 'email', value: h.slice(7).split('?')[0] }
  if (/^tel:/i.test(h)) return { kind: 'phone', value: h.slice(4) }
  if (/^https?:\/\/(?:api\.whatsapp\.com\/send\?phone=|wa\.me\/)/i.test(h)) {
    const m = h.match(/(?:phone=|wa\.me\/)(\+?\d+)/i)
    return { kind: 'whatsapp', value: m ? m[1] : '' }
  }
  if (h.startsWith('#')) return { kind: 'anchor', value: h.slice(1) }
  if (/^https?:\/\//i.test(h)) return { kind: 'url', value: h }
  // Anything else relative is a page of this site (possibly with an anchor).
  return { kind: 'page', value: h }
}

/** Compose a working href from the editor's fields. Returns '' when the value
 *  is empty, so callers can refuse to save an incomplete link. */
export function buildHref(kind: LinkKind, value: string): string {
  const v = (value || '').trim()
  if (!v) return ''
  switch (kind) {
    case 'page': return v
    case 'anchor': return `#${v.replace(/^#/, '')}`
    case 'email': return `mailto:${v.replace(/^mailto:/i, '')}`
    case 'phone': return `tel:${v.replace(/^tel:/i, '').replace(/[^\d+]/g, '')}`
    case 'whatsapp': return `https://wa.me/${v.replace(/[^\d]/g, '')}`
    case 'url': return /^https?:\/\//i.test(v) ? v : `https://${v}`
    case 'dead': return ''
  }
}

/** A short, plain-language description of where a link goes — used on the
 *  hotspot badges and in the editor's summary line. */
export function describeHref(href: string | null | undefined, pageNames: Record<string, string> = {}): string {
  const { kind, value } = parseHref(href)
  switch (kind) {
    case 'dead': return 'Goes nowhere'
    case 'page': {
      const file = value.split('#')[0]
      return pageNames[file] ? `Page: ${pageNames[file]}` : `Page: ${file}`
    }
    case 'anchor': return `Section: #${value}`
    case 'email': return `Email: ${value}`
    case 'phone': return `Phone: ${value}`
    case 'whatsapp': return `WhatsApp: ${value}`
    case 'url': return value.replace(/^https?:\/\//i, '').replace(/\/$/, '')
  }
}

/** Label shown on the editor's destination picker. */
export const LINK_KIND_LABELS: { kind: LinkKind; label: string }[] = [
  { kind: 'page', label: 'A page' },
  { kind: 'anchor', label: 'Section' },
  { kind: 'url', label: 'Website' },
  { kind: 'email', label: 'Email' },
  { kind: 'phone', label: 'Phone' },
  { kind: 'whatsapp', label: 'WhatsApp' },
]

/** How many links on a page lead nowhere. Server-safe (regex, no DOM). */
export function countDeadLinks(html: string): number {
  if (!html) return 0
  const tags = html.match(/<a\b[^>]*>/gi) || []
  let n = 0
  for (const tag of tags) {
    const m = tag.match(/\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    if (!m) continue
    if (isDeadHref(m[1] ?? m[2] ?? m[3])) n++
  }
  return n
}

/** Document-order indices of the links that lead nowhere — the same indices
 *  the editor uses for data-cl. Browser only. */
export function deadLinkIndices(html: string): number[] {
  if (!html || typeof window === 'undefined' || typeof DOMParser === 'undefined') return []
  const out: number[] = []
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    doc.querySelectorAll('a[href]').forEach((a, i) => {
      if (isDeadHref(a.getAttribute('href'))) out.push(i)
    })
  } catch { return [] }
  return out
}
