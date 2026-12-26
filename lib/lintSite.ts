// Pre-publish check: scans the site's HTML for leftover fiction so the
// owner can fix it before going live. Advisory only — never blocks.

import { countSamplePhotos } from './samplePhotos'
import { countDeadLinks } from './links'

export interface LintFinding {
  kind: 'stock-images' | 'placeholder-email' | 'placeholder-phone' | 'dead-links' | 'unwired-forms' | 'broken-anchors'
  label: string
  count: number
}

interface LintPage {
  name: string
  filename: string
  html: string
}

function countMatches(html: string, re: RegExp): number {
  const m = html.match(re)
  return m ? m.length : 0
}

/** Every id on a page, so an anchor link can be checked against it. */
function idsIn(html: string): Set<string> {
  const ids = new Set<string>()
  const re = /\sid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const id = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (id) ids.add(id)
  }
  return ids
}

/**
 * Nav links that point at a section which does not exist.
 *
 * A single-page site's nav is built as index.html#about, index.html#contact
 * and so on, but nothing guarantees the generated page actually contains an
 * element with id="about". When it doesn't, the link silently does nothing —
 * the visitor clicks ABOUT and stays exactly where they are. countDeadLinks
 * never catches this, because the href is not empty or "#": it looks like a
 * perfectly good link right up until you click it.
 */
function countBrokenAnchors(pages: LintPage[]): number {
  const idsByFile: Record<string, Set<string>> = {}
  for (const p of pages) idsByFile[p.filename] = idsIn(p.html)

  let broken = 0
  for (const p of pages) {
    const tags = p.html.match(/<a\b[^>]*>/gi) || []
    for (const tag of tags) {
      const m = tag.match(/\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
      if (!m) continue
      const href = (m[1] ?? m[2] ?? m[3] ?? '').trim()
      if (!href || href === '#') continue

      // Same-page anchor, or a link to another page of this site with one.
      let file = p.filename
      let anchor = ''
      if (href.startsWith('#')) {
        anchor = href.slice(1)
      } else {
        const parts = href.match(/^(?:\.\/)?([A-Za-z0-9._-]+\.html)#(.+)$/)
        if (!parts) continue
        file = parts[1]
        anchor = parts[2]
      }
      if (!anchor) continue

      const ids = idsByFile[file]
      // A link into a page this site does not have is a different problem,
      // and not one this check should guess about.
      if (!ids) continue
      if (!ids.has(anchor)) broken++
    }
  }
  return broken
}

export function lintSite(pages: LintPage[]): LintFinding[] {
  let stock = 0
  let phEmail = 0
  let phPhone = 0
  let dead = 0
  let unwired = 0

  for (const p of pages) {
    const h = p.html
    stock += countSamplePhotos(h)
    phEmail += countMatches(h, /(?:@example\.com|your-?email|email@|hello@example)/gi)
    phPhone += countMatches(h, /(?:\(555\)|\+?1?[ -.]?555[ -.]?\d{4}|123[ -.]?456[ -.]?7890)/g)
    dead += countDeadLinks(h)
    // Forms that don't post to the Creapp inbox (legacy Formspree/mailto/none)
    const forms = h.match(/<form[^>]*>/gi) || []
    for (const f of forms) {
      if (!/action="[^"]*\/api\/form-submit/i.test(f)) unwired++
    }
  }

  const brokenAnchors = countBrokenAnchors(pages)

  const findings: LintFinding[] = []
  if (stock > 0) findings.push({ kind: 'stock-images', count: stock, label: `${stock} photo${stock === 1 ? ' is' : 's are'} still a sample — swap in your own under "Edit site" → Photos` })
  if (phEmail > 0) findings.push({ kind: 'placeholder-email', count: phEmail, label: `${phEmail} placeholder email${phEmail === 1 ? '' : 's'} found — replace with your real address under "Edit site" → Text, or ask me in chat` })
  if (phPhone > 0) findings.push({ kind: 'placeholder-phone', count: phPhone, label: `${phPhone} placeholder phone number${phPhone === 1 ? '' : 's'} found — replace with your real number` })
  if (dead > 0) findings.push({ kind: 'dead-links', count: dead, label: `${dead} button${dead === 1 ? '' : 's'}/link${dead === 1 ? '' : 's'} lead nowhere — fix them under "Edit site" → Links` })
  if (unwired > 0) findings.push({ kind: 'unwired-forms', count: unwired, label: `${unwired} form${unwired === 1 ? ' is' : 's are'} not connected to your Creapp inbox — ask me in chat to reconnect ${unwired === 1 ? 'it' : 'them'}` })
  if (brokenAnchors > 0) findings.push({ kind: 'broken-anchors', count: brokenAnchors, label: `${brokenAnchors} menu link${brokenAnchors === 1 ? '' : 's'} point${brokenAnchors === 1 ? 's' : ''} to a section that is not on the page — ask me in chat to fix ${brokenAnchors === 1 ? 'it' : 'them'}` })
  return findings
}
