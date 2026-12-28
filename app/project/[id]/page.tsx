'use client'
import Link from 'next/link'

import { useState, useRef, useEffect, useMemo } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { slugify } from '@/lib/publish'
import { SiteFacts, SiteType, recipeFor } from '@/lib/recipes'
import { lintSite, LintFinding } from '@/lib/lintSite'
import { isSamplePhotoSrc, samplePhotoIndices, samplePhotoLabel } from '@/lib/samplePhotos'
import { isDeadHref, parseHref, buildHref, describeHref, deadLinkIndices, LINK_KIND_LABELS, LinkKind } from '@/lib/links'
import { applySeoAndFavicon, injectVisitPixel, buildSiteDescription } from '@/lib/seo'
import { PLAN, CREDIT_PACKS, PAGE_COST, isPaidPlan, canBuyCredits } from '@/lib/pricing'
import { replaceNavFooterInHtml } from '@/lib/navFooter'
import { fireGoogleAdsConversion } from '@/lib/google-ads'
import CustomDomain from '@/components/CustomDomain'
import type Anthropic from '@anthropic-ai/sdk'
import { useAiConnect, getAiConnect, anthropicFor, getAiSource, setAiSource, type AiSource } from '@/lib/aiConnect'
import { stylesOwn, planOwn, navFooterOwn, pageOwn, editOwn, ownAiErrorMessage, classifyOwnAiError, type OwnAiFailureKind } from '@/lib/ownAi'
import { WEB_ACCOUNT_NAMES, walletInstallUrl, visitorBrowser } from '@tensorpass/aiconnect'


interface Message { role: 'user' | 'assistant'; content: string }
interface GeneratedPage { name: string; filename: string; html: string }
interface StyleOption {
  name: string; primaryColor: string; secondaryColor: string
  accentColor: string; backgroundColor: string; fontFamily: string; mood: string
}
interface SitePlan {
  siteName: string; style: StyleOption; nav: string[]
  pages: { name: string; filename: string; purpose: string }[]
}
type BuildPhase = 'idle' | 'picking-style' | 'intake' | 'building' | 'reviewing' | 'planning' | 'done'

// A build step that can be run again: after a failure ("Try again"), or once
// the visitor connects their AI. A description, not a function, so it runs
// with the form values of the moment it runs.
// A project with a conversation but no saved site: the last build stopped
// before its first page (or an older save failed). Said once per stranding.
const RECOVER_MSG = "Your last build didn't finish, so there is no page yet. Your original request is still here: tap \"Rebuild my site\" to try again."
const RECOVER_NO_CREDITS_MSG = "Your last build didn't finish, and rebuilding it needs credits this account doesn't have right now. Upgrading tops you back up, or you can build with your own AI for free (top of the chat)."

// Shown while a TensorPass account without a plan is connected.
const TENSORPASS_NO_PLAN_WARNING = 'This TensorPass account has no plan, so it gets 5 free answers a week, and building a site uses at least 4 (styles, plan, menu, each page). To build without that limit, connect AI Wallet with your own ChatGPT, Claude or Gemini account.'

type RetryAction =
  | { kind: 'styles'; prompt?: string }
  | { kind: 'build'; skipFacts: boolean }
  | { kind: 'page'; index: number }
  | { kind: 'all' }
  | { kind: 'edit'; request: string }

// What failed last, shown with the buttons that get past it.
interface Failure { message: string; kind: OwnAiFailureKind; retry: RetryAction }

const SITES_DOMAIN = process.env.NEXT_PUBLIC_SITES_DOMAIN || 'creapp.dev'

// ── Preview links: testable, not dead ──
// The in-app preview is inside the authenticated editor and has no public URL
// (drafts live in the projects table; the public /s/[slug] route only serves
// the published `sites` bucket). So a crawler can never reach a draft, which
// means letting links work in the preview creates no SEO-abuse surface — the
// real gate is publishing, which stays paid.
//
// Three kinds of link, three behaviours:
//   - External (https://…, mailto:, tel:) → open in a new tab, real test.
//   - Internal (/about, about.html, ./contact) → the target page is NOT
//     published; it only exists as another entry in pages[]. Navigating to it
//     would resolve against the EDITOR's origin (creapp.dev/about), 404, and
//     fall through to the dashboard — which is the "redirects to my projects"
//     bug. So instead we postMessage the path to the parent, which switches
//     the previewed page, exactly as clicking the page tab would.
//   - Placeholder (#, empty, javascript:) → do nothing.
//
// The iframe stays sandboxed WITHOUT allow-same-origin / allow-top-navigation,
// so it can neither read the editor's session nor navigate the editor tab.
function makeLinksTestable(html: string): string {
  const script = `<script>(function(){
    function classify(a){
      var h=(a.getAttribute('href')||'').trim();
      if(!h) return {kind:'none'};
      var low=h.toLowerCase();
      if(low==='#'||low.charAt(0)==='#'||low.indexOf('javascript:')===0) return {kind:'none'};
      // Anything with a scheme, or protocol-relative, or mail/tel, is external.
      if(/^[a-z][a-z0-9+.-]*:/.test(low)||low.indexOf('//')===0) return {kind:'external',href:h};
      // Otherwise it's an internal page reference: /about, about.html, ./contact#team
      return {kind:'internal',href:h};
    }
    document.addEventListener('click',function(e){
      var a=e.target && e.target.closest ? e.target.closest('a') : null;
      if(!a) return;
      e.preventDefault();
      var c=classify(a);
      if(c.kind==='external') window.open(c.href,'_blank','noopener,noreferrer');
      else if(c.kind==='internal') parent.postMessage({__creapp:'nav',href:c.href},'*');
    },true);
    document.querySelectorAll('a[href]').forEach(function(a){
      var c=classify(a);
      if(c.kind==='external' && !a.title) a.title='Opens: '+c.href;
      else if(c.kind==='internal' && !a.title) a.title='Go to this page: '+c.href;
    });
  })();</script>`
  const style = `<style>a{cursor:pointer!important;}</style>`
  const inject = style + script
  return html.includes('</body>')
    ? html.replace('</body>', inject + '</body>')
    : html + inject
}

/** Turn an internal href into a page filename we can match against pages[].
 *  "/about" → "about.html", "contact" → "contact.html", "/" → "index.html",
 *  "./about.html#team" → "about.html". Returns '' if it can't be resolved. */
function hrefToFilename(href: string): string {
  let h = href.trim().split('#')[0].split('?')[0]
  if (h === '' || h === '/' || h === './' || h === 'index' ) return 'index.html'
  h = h.replace(/^\.?\//, '').replace(/^\//, '')   // strip leading ./ or /
  if (h === '') return 'index.html'
  if (!h.includes('.')) h = h + '.html'
  return h.toLowerCase()
}

// ── In-app editor (free — no API calls) ──
// The editor has two sub-modes, because text and photos want opposite things
// from the same pixels. A hero image sits UNDER a dark scrim and a headline;
// in one combined mode the scrim swallows every click meant for the photo and
// the headline hands back a text caret instead. So:
//
//   'text'   — every run of visible text is contenteditable; photos are inert.
//   'photos' — nothing is contenteditable; a floating hotspot layer is drawn
//              ABOVE the page, one hotspot per <img>, so overlaid photos are
//              reachable no matter what is stacked on top of them.
//   'links'  — nothing is contenteditable; every <a> is outlined and clicking
//              one opens a destination picker. Links are already the topmost
//              interactive thing on the page, so these bind directly rather
//              than needing an overlay.
//
// Every RUN OF VISIBLE TEXT (each text node) is wrapped in its own numbered
// span in BOTH modes — the wrapping is what gives each run a stable id, and
// keeping it identical across modes is what lets us carry unsaved edits from
// one mode into the other. Example:
//   <p>Our salon in <strong>Los Angeles</strong> is open</p>
// becomes three independent editable runs: "Our salon in ", "Los Angeles",
// " is open".
//
// The numbering happens ONCE, on the stored HTML string, BEFORE the preview
// iframe loads it — so the data-ce ids are baked into the markup. Page
// scripts that run inside the iframe (Tailwind CDN, menus, dynamic years)
// can no longer shift the numbering, which makes this safe on OLD projects
// generated by previous versions, whose pages often contain such scripts.
// On save we map the edited text back onto the ORIGINAL html by span id and
// unwrap, so the output is clean (no editor markup) and identical to the
// original except for the changed words.

type EditMode = 'text' | 'photos' | 'links'

const CE_SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE'])

// Above anything a generated page is plausibly using, but still below the
// browser's own UI. Tailwind tops out around z-50.
const PHOTO_LAYER_Z = 2147483000

const TEXT_MODE_CSS =
  '[data-ce]{display:inline;outline:1px dashed rgba(99,102,241,.35);outline-offset:1px;border-radius:2px;cursor:text;}' +
  '[data-ce]:hover{outline-color:rgba(99,102,241,.85);}' +
  '[data-ce]:focus{outline:2px solid #6366f1;background:rgba(99,102,241,.08);}' +
  'img[data-ci]{cursor:default;}'

const PHOTO_MODE_CSS =
  '[data-ce]{cursor:default;}' +
  `#__creapp_photo_layer{position:fixed;inset:0;pointer-events:none;z-index:${PHOTO_LAYER_Z};}` +
  '#__creapp_photo_layer *{box-sizing:border-box;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;}' +
  '.__creapp_hot{position:fixed;pointer-events:auto;cursor:pointer;border:2px dashed rgba(99,102,241,.75);border-radius:6px;' +
  'background:rgba(79,70,229,.10);display:flex;align-items:center;justify-content:center;transition:background .12s,border-color .12s;}' +
  '.__creapp_hot:hover{background:rgba(79,70,229,.34);border-color:#4f46e5;border-style:solid;}' +
  '.__creapp_pill{display:inline-flex;align-items:center;gap:6px;background:#ffffff;color:#1f2937;font-size:12px;font-weight:600;' +
  'line-height:1;padding:7px 11px;border-radius:9999px;box-shadow:0 2px 10px rgba(0,0,0,.28);white-space:nowrap;opacity:.94;}' +
  '.__creapp_hot:hover .__creapp_pill{opacity:1;background:#4f46e5;color:#fff;}' +
  '.__creapp_hot[data-small="1"] .__creapp_pill{font-size:11px;padding:5px 8px;}' +
  '.__creapp_hot[data-tiny="1"] .__creapp_pill span.__creapp_pilltext{display:none;}' +
  '.__creapp_tag{position:absolute;top:-9px;left:-2px;font-size:10px;font-weight:700;line-height:1;letter-spacing:.02em;' +
  'padding:4px 7px;border-radius:9999px;box-shadow:0 1px 5px rgba(0,0,0,.22);white-space:nowrap;}' +
  '.__creapp_tag[data-sample="1"]{background:#f59e0b;color:#3b2600;}' +
  '.__creapp_tag[data-sample="0"]{background:#10b981;color:#04291d;}' +
  '.__creapp_hot[data-active="1"]{border-color:#4f46e5;border-style:solid;background:rgba(79,70,229,.30);' +
  'animation:__creapp_pulse 1.1s ease-out 2;}' +
  '@keyframes __creapp_pulse{0%{box-shadow:0 0 0 0 rgba(79,70,229,.65);}100%{box-shadow:0 0 0 16px rgba(79,70,229,0);}}'

const LINK_MODE_CSS =
  '[data-ce]{cursor:default;}' +
  'a[data-cl]{outline:2px dashed rgba(99,102,241,.65)!important;outline-offset:2px;cursor:pointer!important;' +
  'border-radius:3px;transition:outline-color .12s,background .12s;}' +
  'a[data-cl]:hover{outline:2px solid #4f46e5!important;background:rgba(79,70,229,.14);}' +
  // A link that goes nowhere is the thing worth noticing, so it shouts.
  'a[data-cl][data-dead="1"]{outline:2px solid #ef4444!important;background:rgba(239,68,68,.12);}' +
  'a[data-cl][data-dead="1"]:hover{background:rgba(239,68,68,.24);}' +
  'a[data-cl][data-active="1"]{outline:3px solid #4f46e5!important;animation:__creapp_pulse 1.1s ease-out 2;}'

/** Wrap every non-empty text node in <body> in a numbered <span data-ce="N">.
 *  Deterministic document-order walk — identical every time for a given input,
 *  which is what lets edits map back by id. Mutates `doc` in place. */
function wrapTextNodes(doc: Document): void {
  const body = doc.body
  if (!body) return
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT
      let p: Node | null = node.parentNode
      while (p && p.nodeType === 1 && p !== body) {
        if (CE_SKIP.has((p as Element).tagName)) return NodeFilter.FILTER_REJECT
        p = p.parentNode
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  const textNodes: Text[] = []
  let n = walker.nextNode()
  while (n) { textNodes.push(n as Text); n = walker.nextNode() }
  textNodes.forEach((textNode, i) => {
    const span = doc.createElement('span')
    span.setAttribute('data-ce', String(i))
    textNode.parentNode?.replaceChild(span, textNode)
    span.appendChild(textNode)
  })
}

/** Build the HTML the edit iframe loads: the original page with every text
 *  run pre-wrapped, plus the editor styles for the requested sub-mode.
 *  Because the ids are serialized into the markup itself, the live document
 *  and the save path can never disagree about which run is which — and the
 *  ids are identical in both modes, so switching modes preserves edits. */
function buildEditableHtml(originalHtml: string, mode: EditMode): string {
  const doc = new DOMParser().parseFromString(originalHtml, 'text/html')
  wrapTextNodes(doc)
  doc.querySelectorAll('[data-ce]').forEach((s) => {
    if (mode === 'text') {
      s.setAttribute('contenteditable', 'true')
      s.setAttribute('spellcheck', 'false')
    }
  })
  // Tag every photo in document order so hotspots map back deterministically.
  doc.querySelectorAll('img').forEach((img, i) => {
    img.setAttribute('data-ci', String(i))
    img.setAttribute('data-sample', isSamplePhotoSrc(img.getAttribute('src')) ? '1' : '0')
    if (mode === 'text') img.setAttribute('title', 'Switch to the Photos tab to replace this photo')
    else img.removeAttribute('title')
  })
  // Same treatment for links, indexed independently of photos.
  doc.querySelectorAll('a[href]').forEach((a, i) => {
    a.setAttribute('data-cl', String(i))
    a.setAttribute('data-dead', isDeadHref(a.getAttribute('href')) ? '1' : '0')
    if (mode === 'links') a.setAttribute('title', describeHref(a.getAttribute('href')) + ' — click to change')
    else a.removeAttribute('title')
  })
  const style = doc.createElement('style')
  style.textContent = mode === 'text' ? TEXT_MODE_CSS : mode === 'photos' ? PHOTO_MODE_CSS : LINK_MODE_CSS
  ;(doc.head || doc.documentElement).appendChild(style)
  return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML
}

/** Where a position:fixed overlay can live without being trapped. An ancestor
 *  with transform/filter/contain/etc. becomes the containing block for fixed
 *  descendants, which would silently turn our viewport-anchored hotspots into
 *  absolutely-positioned ones. <body> is almost always safe; if it isn't, we
 *  hang the layer off <html> instead. */
function fixedSafeHost(doc: Document): HTMLElement {
  const body = doc.body
  if (!body) return doc.documentElement
  try {
    const cs = doc.defaultView?.getComputedStyle(body)
    if (!cs) return body
    // Some of these landed in lib.dom.d.ts only recently — read them by name.
    const prop = (k: string) => cs.getPropertyValue(k) || ''
    const set = (v: string) => v !== '' && v !== 'none' && v !== 'normal' && v !== 'auto'
    const trapped =
      set(prop('transform')) ||
      set(prop('filter')) ||
      set(prop('perspective')) ||
      set(prop('backdrop-filter')) ||
      /transform|filter|perspective/.test(prop('will-change')) ||
      /paint|layout|strict|content/.test(prop('contain')) ||
      prop('content-visibility') === 'auto'
    return trapped ? doc.documentElement : body
  } catch { return body }
}

interface PhotoLayerHandle {
  /** Re-measure every hotspot against the live layout. */
  sync: () => void
  /** Ring the given photo to show which one the checklist jumped to. */
  highlight: (ci: string) => void
  /** Refresh a single photo's sample/yours tag after a replacement. */
  markReplaced: (ci: string) => void
  destroy: () => void
}

/** Draw a clickable hotspot ABOVE every photo on the page. This is the whole
 *  point of photo mode: a hero <img> is routinely buried under a gradient
 *  scrim and a headline block, so binding the click to the <img> itself means
 *  it can never be hit. Hotspots float in a fixed-position layer on top of
 *  everything, measured from each image's viewport rect. */
function mountPhotoLayer(doc: Document, onPick: (ci: string) => void): PhotoLayerHandle {
  const win = doc.defaultView
  const imgs = Array.from(doc.querySelectorAll('img[data-ci]')) as HTMLImageElement[]

  const layer = doc.createElement('div')
  layer.id = '__creapp_photo_layer'
  fixedSafeHost(doc).appendChild(layer)

  const hotspots: { img: HTMLImageElement; el: HTMLElement; tag: HTMLElement }[] = []

  for (const img of imgs) {
    const ci = img.getAttribute('data-ci') || ''
    const isSample = img.getAttribute('data-sample') === '1'

    const hot = doc.createElement('div')
    hot.className = '__creapp_hot'
    hot.setAttribute('data-for', ci)

    const tag = doc.createElement('div')
    tag.className = '__creapp_tag'
    tag.setAttribute('data-sample', isSample ? '1' : '0')
    tag.textContent = isSample ? 'Sample photo' : 'Your photo'

    const pill = doc.createElement('div')
    pill.className = '__creapp_pill'
    const icon = doc.createElement('span')
    icon.textContent = '\u21BB'
    const label = doc.createElement('span')
    label.className = '__creapp_pilltext'
    label.textContent = isSample ? 'Add your photo' : 'Replace photo'
    pill.appendChild(icon)
    pill.appendChild(label)

    hot.appendChild(tag)
    hot.appendChild(pill)
    hot.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onPick(ci) })

    layer.appendChild(hot)
    hotspots.push({ img, el: hot, tag })
  }

  let frame = 0
  function sync() {
    for (const { img, el } of hotspots) {
      const r = img.getBoundingClientRect()
      // Not laid out yet, collapsed, or scrolled well out of view.
      const vh = win?.innerHeight || 0
      const vw = win?.innerWidth || 0
      if (r.width < 6 || r.height < 6 || r.bottom < -200 || r.top > vh + 200 || r.right < -200 || r.left > vw + 200) {
        el.style.display = 'none'
        continue
      }
      el.style.display = 'flex'
      el.style.left = `${r.left}px`
      el.style.top = `${r.top}px`
      el.style.width = `${r.width}px`
      el.style.height = `${r.height}px`
      el.setAttribute('data-small', r.height < 96 || r.width < 190 ? '1' : '0')
      el.setAttribute('data-tiny', r.width < 96 ? '1' : '0')
    }
  }

  function schedule() {
    if (!win) { sync(); return }
    if (frame) win.cancelAnimationFrame(frame)
    frame = win.requestAnimationFrame(() => { frame = 0; sync() })
  }

  win?.addEventListener('scroll', schedule, { passive: true, capture: true })
  win?.addEventListener('resize', schedule, { passive: true })
  for (const { img } of hotspots) img.addEventListener('load', schedule)

  // The page's own layout keeps moving after load — the Tailwind CDN compiles
  // styles, fonts swap in, lazy images resolve. Observe what we can, and take
  // a few timed passes for whatever the observers miss. The rAF wrapper keeps
  // ResizeObserver from tripping its own loop-limit warning.
  let ro: ResizeObserver | null = null
  const RO = (win as unknown as { ResizeObserver?: typeof ResizeObserver })?.ResizeObserver
  if (RO) {
    ro = new RO(() => schedule())
    try {
      ro.observe(doc.documentElement)
      for (const { img } of hotspots) ro.observe(img)
    } catch { /* observation is best-effort */ }
  }
  const timers = [60, 250, 700, 1500, 3000].map(ms => win?.setTimeout(schedule, ms))

  sync()

  return {
    sync: schedule,
    highlight(ci: string) {
      for (const { el } of hotspots) el.setAttribute('data-active', el.getAttribute('data-for') === ci ? '1' : '0')
      schedule()
    },
    markReplaced(ci: string) {
      const found = hotspots.find(h => h.el.getAttribute('data-for') === ci)
      if (!found) return
      found.tag.setAttribute('data-sample', '0')
      found.tag.textContent = 'Your photo'
      const txt = found.el.querySelector('.__creapp_pilltext')
      if (txt) txt.textContent = 'Replace photo'
      schedule()
    },
    destroy() {
      if (frame && win) win.cancelAnimationFrame(frame)
      for (const t of timers) if (t && win) win.clearTimeout(t)
      ro?.disconnect()
      win?.removeEventListener('scroll', schedule, true)
      win?.removeEventListener('resize', schedule)
      layer.remove()
    },
  }
}

/** Attach editor behavior to the freshly-loaded, pre-wrapped iframe document.
 *  In text mode: block Enter/rich-paste inside runs. In both modes: block
 *  navigation. No wrapping happens here — the ids are already in the markup. */
function attachEditorBehavior(doc: Document, mode: EditMode, onLinkClick?: (cl: string) => void): void {
  if (mode === 'text') {
    doc.querySelectorAll('[data-ce]').forEach((s) => {
      s.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') e.preventDefault() })
      s.addEventListener('paste', (e) => {
        e.preventDefault()
        const t = (e as ClipboardEvent).clipboardData?.getData('text') || ''
        doc.execCommand('insertText', false, t)
      })
    })
  }
  doc.addEventListener('click', (e) => {
    const el = e.target as HTMLElement
    if (!el || !el.closest) return
    const link = el.closest('a[data-cl]') as HTMLElement | null
    if (mode === 'links' && link && onLinkClick) {
      e.preventDefault()
      e.stopPropagation()
      onLinkClick(link.getAttribute('data-cl') || '')
      return
    }
    if (el.closest('a,button')) e.preventDefault()
  }, true)
  doc.addEventListener('submit', (e) => e.preventDefault(), true)
}

/** Swap edited destinations back into the saved HTML by document-order index —
 *  the same order buildEditableHtml used to tag them. */
function applyLinkEdits(html: string, edits: Record<string, string>): string {
  if (Object.keys(edits).length === 0) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('a[href]').forEach((a, i) => {
    const href = edits[String(i)]
    if (href) a.setAttribute('href', href)
  })
  const doctype = /^\s*<!DOCTYPE/i.test(html) ? '<!DOCTYPE html>\n' : ''
  return doctype + doc.documentElement.outerHTML
}

/** Read the edited text runs straight out of the live editable document. */
function readFrameEdits(doc: Document): Record<string, string> {
  const map: Record<string, string> = {}
  doc.querySelectorAll('[data-ce]').forEach((s) => {
    map[s.getAttribute('data-ce') as string] = s.textContent || ''
  })
  return map
}

/** Apply the edited text back onto the ORIGINAL html by span id, then unwrap,
 *  producing clean HTML identical to the original except for the changed words. */
function applyTextEdits(originalHtml: string, map: Record<string, string>): string {
  const doc = new DOMParser().parseFromString(originalHtml, 'text/html')
  wrapTextNodes(doc) // identical walk on the same input → identical ids
  doc.querySelectorAll('[data-ce]').forEach((span) => {
    const id = span.getAttribute('data-ce') as string
    const val = map[id]
    span.replaceWith(doc.createTextNode(val !== undefined ? val : (span.textContent || '')))
  })
  const doctype = /^\s*<!DOCTYPE/i.test(originalHtml) ? '<!DOCTYPE html>\n' : ''
  return doctype + doc.documentElement.outerHTML
}

/** Swap replaced photo URLs back into the saved HTML by document-order
 *  index — the same order buildEditableHtml used to tag them. */
function applyImageEdits(html: string, edits: Record<string, string>): string {
  if (Object.keys(edits).length === 0) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('img').forEach((img, i) => {
    const url = edits[String(i)]
    if (url) { img.setAttribute('src', url); img.removeAttribute('srcset') }
  })
  const doctype = /^\s*<!DOCTYPE/i.test(html) ? '<!DOCTYPE html>\n' : ''
  return doctype + doc.documentElement.outerHTML
}

/** Extract the nav/header and footer HTML from a full page so edits propagate to future pages */
function extractNavFooterFromHtml(html: string): { navHtml: string; footerHtml: string } | null {
  // Try <header>…</header> first, fall back to top-level <nav>…</nav>
  const navMatch = html.match(/<header[\s\S]*?<\/header>/i) || html.match(/<nav[\s\S]*?<\/nav>/i)
  const footerMatch = html.match(/<footer[\s\S]*?<\/footer>/i)
  if (!navMatch || !footerMatch) return null
  return { navHtml: navMatch[0], footerHtml: footerMatch[0] }
}

/** Replace the nav/header and footer inside an existing full-page HTML string */

const ADMIN_EMAIL = process.env.NEXT_PUBLIC_ADMIN_EMAIL || ''

export default function ProjectPage() {
  const router = useRouter()
  const params = useParams()
  const projectId = params.id as string

  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [authLoading, setAuthLoading] = useState(true)
  const [progressMessage, setProgressMessage] = useState('')

  const [slug, setSlug] = useState('')
  const [projectName, setProjectName] = useState('')

  const [buildPhase, setBuildPhase] = useState<BuildPhase>('idle')
  const [pages, setPages] = useState<GeneratedPage[]>([])
  const [plan, setPlan] = useState<SitePlan | null>(null)
  const [activePageIndex, setActivePageIndex] = useState(0)
  // Brief toast when a preview link points at a page that isn't in the project.
  const [linkNotice, setLinkNotice] = useState('')
  // Set when a project is opened but its saved site was lost to a failed
  // save — lets the placeholder offer a rebuild instead of a dead end.
  const [recoverPrompt, setRecoverPrompt] = useState('')
  const [styleOptions, setStyleOptions] = useState<StyleOption[]>([])
  const [userPrompt, setUserPrompt] = useState('')
  const [chosenStyle, setChosenStyle] = useState<StyleOption | null>(null)
  const [siteType, setSiteType] = useState<string>('landing')
  const [facts, setFacts] = useState<SiteFacts>({})
  const [offeredStyles, setOfferedStyles] = useState<StyleOption[]>([])
  const [pageSel, setPageSel] = useState<Record<string, boolean>>({})
  const [singlePage, setSinglePage] = useState(false)
  const [lintFindings, setLintFindings] = useState<LintFinding[]>([])
  const [imageEdits, setImageEdits] = useState<Record<string, string>>({})
  const [uploadingImage, setUploadingImage] = useState(false)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const pendingImageId = useRef<string>('')
  const [remainingPlanIndices, setRemainingPlanIndices] = useState<number[]>([])
  const [showApprovalButtons, setShowApprovalButtons] = useState(false)
  const [chatOpen, setChatOpen] = useState(true)
  // Shown right after a successful hand edit: the moment someone is most
  // likely to be finished and ready to go live, and the moment they used to
  // be left with no next step.
  const [justSaved, setJustSaved] = useState(false)
  // Set when Stripe sends the buyer back here instead of to the dashboard.
  const [payNote, setPayNote] = useState('')
  // Stripe's redirect carries ?publish=1; the publish window can only open
  // once the pages have loaded and the new plan is known, so the flag waits
  // here until both are true.
  const publishAfterPayRef = useRef(false)

  const [navHtml, setNavHtml] = useState('')
  const [footerHtml, setFooterHtml] = useState('')
  const navHtmlRef = useRef('')
  const footerHtmlRef = useRef('')

  // In-app editor (text / photos sub-modes)
  const [editingText, setEditingText] = useState(false)
  const [savingText, setSavingText] = useState(false)
  const [editMode, setEditMode] = useState<EditMode>('text')
  // The working copy being edited. Unsaved changes are folded into this on
  // every mode switch, so flipping between Text and Photos never loses work.
  const [editDraftHtml, setEditDraftHtml] = useState('')
  const [sampleCursor, setSampleCursor] = useState(0)
  const [linkEdits, setLinkEdits] = useState<Record<string, string>>({})
  const [deadCursor, setDeadCursor] = useState(0)
  // The link destination picker (null when closed).
  const [linkPicker, setLinkPicker] = useState<{ cl: string; text: string; kind: LinkKind; value: string } | null>(null)
  const [anchorIds, setAnchorIds] = useState<string[]>([])
  const editIframeRef = useRef<HTMLIFrameElement | null>(null)
  const photoLayerRef = useRef<PhotoLayerHandle | null>(null)
  const pendingJumpRef = useRef<number | null>(null)

  // Publishing
  const [publishedUrl, setPublishedUrl] = useState('')
  const [publishOpen, setPublishOpen] = useState(false)
  const [publishSlug, setPublishSlug] = useState('')
  const [publishBusy, setPublishBusy] = useState(false)
  const [publishError, setPublishError] = useState('')
  const [publishPathUrl, setPublishPathUrl] = useState('')

  useEffect(() => { navHtmlRef.current = navHtml }, [navHtml])
  useEffect(() => { footerHtmlRef.current = footerHtml }, [footerHtml])

  // Credits
  const [userEmail, setUserEmail] = useState('')
  const [userId, setUserId] = useState('')
  // The return-from-Stripe effect runs once, before the session has resolved,
  // so it reads the id from here rather than from state it cannot see.
  const userIdRef = useRef('')
  const [credits, setCredits] = useState(0)
  const [userPlan, setUserPlan] = useState('free')
  // Why the paywall is showing, so it can say something useful rather than
  // always claiming the user ran out of credits.
  // Set when a write to the projects row fails, so the user finds out
  // while the work is still on screen instead of after reopening.
  const [saveError, setSaveError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [saveRetrying, setSaveRetrying] = useState(false)
  // The most recent save's inputs, so "Try now" can re-attempt exactly it.
  const lastSaveRef = useRef<{ pages: GeneratedPage[]; plan?: SitePlan | null; phase?: BuildPhase } | null>(null)
  const [paywallReason, setPaywallReason] = useState<'credits' | 'publish' | 'edit' | 'download'>('credits')
  const [showPaywall, setShowPaywall] = useState(false)
  const [checkoutLoading, setCheckoutLoading] = useState<string | null>(null)
  const isAdmin = userEmail.toLowerCase() === ADMIN_EMAIL.toLowerCase() && ADMIN_EMAIL !== ''
  // Free accounts can generate a page with their 100 starter credits and look
  // at it — publishing and the hand editor are what the plan is for.
  const isPaid = isAdmin || isPaidPlan(userPlan)

  function requireUpgrade(reason: 'credits' | 'publish' | 'edit' | 'download') {
    setPaywallReason(reason)
    setShowPaywall(true)
  }

  const chatEndRef = useRef<HTMLDivElement>(null)
  const initialized = useRef(false)
  const buildInProgress = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const pagesRef = useRef<GeneratedPage[]>([])

  // ── Which AI builds this site ──
  // 'credits': Creapp's own AI on the server, paid with credits.
  // 'own': the visitor's own AI account, in this browser, through TensorPass
  // AI Connect (lib/aiConnect.ts + lib/ownAi.ts). No credits are used.
  // The ref is what the build functions read, so a choice made a moment ago
  // is seen even by a function from an earlier render.
  const [aiSource, setAiSourceState] = useState<AiSource>('credits')
  const aiSourceRef = useRef<AiSource>('credits')
  const ownMode = aiSource === 'own'
  const { client: aiClient, state: aiState } = useAiConnect()
  const aiConnected = aiState.status === 'connected'
  // The list of accounts to connect, shown while nothing is connected or
  // when the visitor asks for another account.
  const [showAccountChoices, setShowAccountChoices] = useState(false)
  // Live feedback while the visitor's AI writes.
  const [ownProgress, setOwnProgress] = useState(0)
  const [ownSlow, setOwnSlow] = useState(false)
  // A TensorPass account without a plan gets 5 free answers a week, and one
  // build needs at least 4 (styles, plan, menu + footer, each page).
  const [tensorPassNoPlan, setTensorPassNoPlan] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  // A step waiting for the visitor to connect their AI.
  const pendingOwnActionRef = useRef<RetryAction | null>(null)

  function chooseAiSource(source: AiSource) {
    aiSourceRef.current = source
    setAiSourceState(source)
    setAiSource(source)
    if (source !== 'own') pendingOwnActionRef.current = null
    setFailure(null)
  }

  /** Options for an own-AI step: the build's stop signal and live feedback. */
  function ownOpts() {
    setOwnProgress(0); setOwnSlow(false)
    return {
      signal: abortRef.current?.signal,
      onProgress: (n: number) => setOwnProgress(n),
      onSlow: (slow: boolean) => setOwnSlow(slow),
    }
  }

  /** The visitor's AI, or null when it is not connected. Waits up to 3 s
   *  while AI Connect is still checking or signing in, so a wallet that
   *  reconnects by itself on page load is not mistaken for a missing one. */
  async function ownAiReady(): Promise<Anthropic | null> {
    const c = getAiConnect()
    if (!c) return null
    const busy = () => c.state.status === 'checking' || c.state.status === 'connecting' || c.state.status === 'signingIn'
    for (let i = 0; i < 15 && busy(); i++) {
      await new Promise(r => setTimeout(r, 200))
    }
    return c.state.status === 'connected' ? anthropicFor(c) : null
  }

  /** Runs a build step again, with the current form values. */
  function runAction(action: RetryAction) {
    setFailure(null)
    switch (action.kind) {
      case 'styles': {
        const prompt = action.prompt || userPrompt || messages.find(m => m.role === 'user')?.content || ''
        if (prompt) fetchStyles(prompt, messages)
        break
      }
      case 'build': startBuild(action.skipFacts); break
      case 'page': buildOnePage(action.index); break
      case 'all': buildAllRemaining(); break
      case 'edit': editCurrentPage(action.request); break
    }
  }

  /** Asks the visitor to connect their AI; the step runs by itself once they do. */
  async function askToConnect(action: RetryAction) {
    pendingOwnActionRef.current = action
    setChatOpen(true)
    setShowAccountChoices(true)
    await addMsg('assistant', 'To build with your own AI, connect it first with the buttons at the top of this chat. I\'ll carry on by myself as soon as it\'s connected.')
    // Connected just after the wait in ownAiReady ended: carry on, once the
    // step that asked has finished (its finally must not undo the new run).
    if (getAiConnect()?.state.status === 'connected' && pendingOwnActionRef.current === action) {
      pendingOwnActionRef.current = null
      setTimeout(() => runAction(action), 0)
    }
  }

  /** "Continue with your AI": runs the step now when connected (a click lets
   *  a locked AI Wallet open its unlock window), otherwise opens the wallet's
   *  approval window and runs the step once connected. */
  function continueWithAi(action: RetryAction) {
    if (aiState.status === 'connected') { runAction(action); return }
    pendingOwnActionRef.current = action
    setChatOpen(true)
    setShowAccountChoices(true)
    if (aiClient?.walletHost) aiClient.connect().catch(() => {})
  }

  /** Switches the answering account to the AI Wallet: picks it when it can
   *  already answer, asks it to connect when installed, else offers the install. */
  function switchToWallet() {
    if (aiState.status === 'connected' && aiState.otherSource === 'wallet') { aiClient?.answerWith('wallet'); return }
    if (aiClient?.walletHost) { aiClient.connect().catch(() => {}); return }
    window.open(walletInstallUrl(visitorBrowser()), '_blank', 'noopener,noreferrer')
  }

  /** Opens TensorPass's own page to subscribe the signed-in account to a plan. */
  async function openTensorPassPlan() {
    // Opened during the click, so the browser does not block it.
    const tab = window.open('', '_blank')
    try {
      const access = getAiConnect()?.planAccess()
      if (!access) throw new Error('no TensorPass account')
      const sub = await access.subscription()
      const offer = sub.plans.find(p => p.price) || sub.plans[0]
      if (!offer) throw new Error('no plans')
      const url = await access.billingPage(offer.id)
      if (tab) tab.location.href = url; else window.location.href = url
    } catch {
      if (tab) tab.location.href = 'https://tensorpass.app'
    }
  }

  /** Shows what failed, in the chat and with buttons that get past it. */
  async function reportFailure(error: unknown, fallback: string, retry: RetryAction) {
    if ((error as Error)?.name === 'AbortError') {
      setFailure(null)
      await addMsg('assistant', 'Build stopped.')
      return
    }
    const message = errText(error, fallback)
    setFailure({ message, kind: aiSourceRef.current === 'own' ? classifyOwnAiError(error) : 'other', retry })
    await addMsg('assistant', message)
  }

  // The visitor just connected their AI: run the step that was waiting.
  useEffect(() => {
    if (!aiConnected) return
    setShowAccountChoices(false)
    const action = pendingOwnActionRef.current
    if (!action || aiSourceRef.current !== 'own') return
    pendingOwnActionRef.current = null
    runAction(action)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiConnected])

  // A TensorPass account answers: check whether it has a plan, to warn
  // before a build that its free answers may not be enough.
  const tensorPassSignIn = aiState.status === 'connected' && aiState.account === 'tensorpass' ? (aiState.signInId || 'signed-in') : null
  useEffect(() => {
    setTensorPassNoPlan(false)
    if (!tensorPassSignIn) return
    const access = getAiConnect()?.planAccess()
    if (!access) return
    let live = true
    access.subscription().then(sub => { if (live) setTensorPassNoPlan(sub.status !== 'active') }).catch(() => {})
    return () => { live = false }
  }, [tensorPassSignIn])

  /** Saves a build that has no page yet: the chosen style and details, and
   *  once they exist the plan and menu. A failed or interrupted build then
   *  resumes where it stopped instead of starting over. saveProgress takes
   *  over as soon as there is a page. */
  async function saveDraft(d: { phase: BuildPhase; style?: StyleOption | null; pageSel?: Record<string, boolean>; singlePage?: boolean; plan?: SitePlan; navHtml?: string; footerHtml?: string }) {
    if (pagesRef.current.length > 0) return
    const html = JSON.stringify({
      draft: true,
      pages: [],
      chosenStyle: d.style ?? chosenStyle,
      siteType,
      facts,
      pageSel: d.pageSel ?? pageSel,
      singlePage: d.singlePage ?? singlePage,
      userPrompt,
      offeredStyles,
      plan: d.plan,
      navHtml: d.navHtml,
      footerHtml: d.footerHtml,
      // NOT "buildPhase": /api/generate-page keeps a saved buildPhase when it
      // stores a page, and a draft's would override the 'reviewing' default.
      draftPhase: d.phase,
    })
    try {
      await fetch('/api/save', { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ projectId, html }) })
    } catch { /* best effort: the build itself goes on */ }
  }

  // The other source that could answer (AI Connect's otherSource).
  const otherSource = aiState.status === 'connected' ? aiState.otherSource : undefined

  /** Which account answers, in plain words. */
  function answeringLabel(): string {
    if (aiState.status !== 'connected') return ''
    const who = aiState.account ? `${WEB_ACCOUNT_NAMES[aiState.account]} account` : 'AI Wallet'
    const provider = aiState.providerName && aiState.providerName !== who.replace(' account', '') ? ` · ${aiState.providerName}` : ''
    return `${who}${provider}${aiState.model ? ` · ${aiState.model}` : ''}`
  }

  /** The ways to connect: the AI Wallet, and the web accounts this site offers. */
  function renderAccountChoices() {
    if (aiState.status === 'checking') return <span className="text-gray-500">Looking for your AI…</span>
    if (aiState.status === 'connecting') return <span className="text-gray-500">Approve Creapp in the AI Wallet window…</span>
    if (aiState.status === 'signingIn') return <span className="text-gray-500">Finish signing in with {WEB_ACCOUNT_NAMES[aiState.account]}…</span>
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {aiClient?.walletHost ? (
          <button onClick={() => { aiClient?.connect().catch(() => {}) }} className="btn-dark px-2.5 py-1 rounded-md">
            Connect AI Wallet
          </button>
        ) : (
          <a href={walletInstallUrl(visitorBrowser())} target="_blank" rel="noopener noreferrer" className="btn-dark px-2.5 py-1 rounded-md">
            Get AI Wallet
          </a>
        )}
        {aiClient?.webAccounts.map(id => (
          <button key={id} onClick={() => { aiClient?.signIn(id).catch(() => {}) }}
            className="px-2 py-1 rounded-md border border-gray-200 bg-white hover:bg-gray-50">
            Sign in with {WEB_ACCOUNT_NAMES[id]}
          </button>
        ))}
      </div>
    )
  }

  /** A failure, with the buttons that get past it. */
  function renderFailure() {
    if (!failure) return null
    const f = failure
    const walletAnswers = aiState.status === 'connected' && !aiState.account
    return (
      <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2.5 text-left">
        <p className="text-xs text-red-800 leading-relaxed">{f.message}</p>
        <div className="flex flex-wrap items-center gap-1.5 mt-2 text-xs">
          {f.kind === 'connect' ? (
            <button onClick={() => continueWithAi(f.retry)} className="btn-dark px-3 py-1.5 rounded-md font-medium">Continue with your AI</button>
          ) : (
            <button onClick={() => runAction(f.retry)} className="btn-dark px-3 py-1.5 rounded-md font-medium">Try again</button>
          )}
          {f.kind === 'limit' && !walletAnswers && (
            <button onClick={switchToWallet} className="px-3 py-1.5 rounded-md border border-gray-200 bg-white hover:bg-gray-50">Use AI Wallet</button>
          )}
          {f.kind === 'limit' && aiState.status === 'connected' && aiState.account === 'tensorpass' && (
            <button onClick={() => { openTensorPassPlan() }} className="px-3 py-1.5 rounded-md border border-gray-200 bg-white hover:bg-gray-50">Get a TensorPass plan</button>
          )}
          {f.kind === 'limit' && (
            <button onClick={() => { setShowAccountChoices(true); setChatOpen(true) }} className="px-3 py-1.5 rounded-md text-gray-600 hover:text-gray-900">Use another account</button>
          )}
        </div>
      </div>
    )
  }

  /** Shown when the visitor's AI has not written a word for a while. */
  function renderSlowHint() {
    return (
      <span className="block text-[11px] text-amber-700 leading-snug">
        Your AI hasn&apos;t started writing yet. If an AI Wallet window is open, approve or unlock it.{' '}
        <button onClick={stopBuild} className="underline">Stop</button>
      </span>
    )
  }

  /** The message to show for a failed step: the AI's own words in own-AI mode. */
  function errText(error: unknown, fallback: string): string {
    if (aiSourceRef.current === 'own') return ownAiErrorMessage(error)
    return error instanceof Error ? error.message : fallback
  }

  // Timer — wall-clock based so background tabs don't freeze it
  const [countdown, setCountdown] = useState(0)
  const countdownRef = useRef<NodeJS.Timeout | null>(null)
  const endTimeRef = useRef<number>(0)

  const OVERTIME_MESSAGES = [
    "Almost there, I promise I'm not stuck...",
    "Just adding the finishing touches...",
    "Building something amazing takes a moment...",
    "Putting the pixels in place...",
    "Making sure everything looks perfect...",
    "The best things take a little patience...",
    "Almost done, hang tight...",
  ]
  const [overtimeIndex, setOvertimeIndex] = useState(0)

  function tickCountdown() {
    const remaining = Math.round((endTimeRef.current - Date.now()) / 1000)
    if (remaining <= 0) {
      setCountdown(0)
      setOvertimeIndex(i => i + 1)
    } else {
      setCountdown(remaining)
    }
  }

  function startCountdown(seconds: number) {
    if (countdownRef.current) clearInterval(countdownRef.current)
    endTimeRef.current = Date.now() + seconds * 1000
    setCountdown(seconds)
    setOvertimeIndex(0)
    countdownRef.current = setInterval(tickCountdown, 1000)
  }

  // Recalculate immediately when tab regains focus
  useEffect(() => {
    function handleVisibility() {
      if (!document.hidden && endTimeRef.current > 0) tickCountdown()
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  // Rotate overtime messages every 15 seconds
  useEffect(() => {
    if (countdown !== 0 || !loading) return
    const interval = setInterval(() => {
      setOvertimeIndex(i => i + 1)
    }, 15000)
    return () => clearInterval(interval)
  }, [countdown, loading])

  function stopCountdown() {
    if (countdownRef.current) { clearInterval(countdownRef.current); countdownRef.current = null }
    endTimeRef.current = 0
    setCountdown(0)
  }

  function formatTime(seconds: number): string {
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${m}:${s.toString().padStart(2, '0')}`
  }
  useEffect(() => { pagesRef.current = pages }, [pages])

  // Internal links inside the preview iframe postMessage their target here,
  // because the iframe cannot navigate (the other page isn't published and
  // resolving /about against the editor origin lands on the dashboard). We
  // resolve the href to a page and switch the preview, like a tab click.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      const d = e.data
      if (!d || d.__creapp !== 'nav' || typeof d.href !== 'string') return
      const target = hrefToFilename(d.href)
      const idx = pagesRef.current.findIndex(p => p.filename.toLowerCase() === target)
      if (idx >= 0) {
        setActivePageIndex(idx)
      } else {
        // Link points at a page that wasn't built (or an odd path). Say so
        // rather than silently doing nothing.
        setLinkNotice(`This link points to "${d.href}", which isn't one of the pages in this project yet.`)
        setTimeout(() => setLinkNotice(''), 4000)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    const rememberedSource = getAiSource()
    aiSourceRef.current = rememberedSource
    setAiSourceState(rememberedSource)
    supabase.auth.getSession().then(async ({ data }) => {
      if (!data.session) { router.push('/'); return }
      setUserEmail(data.session.user.email || '')
      setUserId(data.session.user.id)
      userIdRef.current = data.session.user.id
      // Credits must be known BEFORE loadProject decides whether to open the
      // style picker — otherwise a user with nothing left still gets styles
      // offered and only discovers the wall after choosing one.
      const sub = await checkSubscription(data.session.user.id)
      // isAdmin derives from userEmail state, which is still empty inside
      // this callback, so the flag is computed from the session directly.
      const email = (data.session.user.email || '').toLowerCase()
      const admin = ADMIN_EMAIL !== '' && email === ADMIN_EMAIL.toLowerCase()
      loadProject(sub ?? undefined, admin)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  // The newest message has to be the one you see. This used to run only when
  // the messages changed, so a panel that opened later (or grew to its full
  // height later, as the mobile sheet does) could sit parked on an older
  // message — which is how "Pick a style direction" ended up next to the
  // Yes/No buttons. Opening the panel is now a reason to scroll too, and the
  // small delay lets the panel finish its height animation first.
  // `block: 'nearest'` keeps the scrolling inside the message list.
  useEffect(() => {
    if (!chatOpen) return
    const t = setTimeout(() => {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }, 80)
    return () => clearTimeout(t)
  }, [messages, progressMessage, showApprovalButtons, chatOpen])

  // ── What the phone shows at each step ──
  // A half-site/half-chat screen is confusing the moment there is a site to
  // look at, so on a phone the chat steps out of the way once a page is ready
  // for approval, and comes back when the next thing to do lives inside it.
  // Desktop is untouched: there the two sit side by side with room for both.
  useEffect(() => {
    if (typeof window === 'undefined' || window.innerWidth >= 768) return
    if (buildPhase === 'reviewing' && showApprovalButtons && !loading) setChatOpen(false)
    else if (buildPhase === 'planning' && !loading) setChatOpen(true)
  }, [buildPhase, showApprovalButtons, loading])

  // Clearing the "Saved" nudge on its own, so it never turns into furniture.
  useEffect(() => {
    if (!justSaved) return
    const t = setTimeout(() => setJustSaved(false), 12000)
    return () => clearTimeout(t)
  }, [justSaved])

  // ── Coming back from Stripe ──
  //
  // Checkout used to land every buyer on /dashboard, which meant the person
  // who paid *in order to publish* had to find their project again and hunt
  // for the button a second time. They now come back to this page with
  // ?upgraded=1&publish=1, so the publish window opens by itself.
  //
  // The conversion report moved with them: it used to fire on the dashboard,
  // and a purchase that never passes through the dashboard would otherwise go
  // unreported to Google Ads. Same rules as there — subscriptions only, never
  // top-ups, de-duped by order_id, and the query string is dropped straight
  // away so a refresh cannot report it twice.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const qs = new URLSearchParams(window.location.search)
    const upgraded = qs.get('upgraded')
    const bought = qs.get('credits')
    if (!upgraded && !bought) return

    setPayNote(
      bought
        ? `Payment received — ${Number(bought).toLocaleString()} credits are on their way to your account.`
        : `Welcome to ${PLAN.name}. Your site can go live now.`
    )
    if (upgraded) {
      publishAfterPayRef.current = qs.get('publish') === '1'
      fireGoogleAdsConversion({
        label: process.env.NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL || '',
        value: PLAN.price,
        transactionId: qs.get('order_id') || undefined,
      })
    }
    window.history.replaceState({}, '', window.location.pathname)

    // The plan is granted by the Stripe webhook, which often has not fired
    // yet when the browser follows the redirect. Read the balance a few times
    // rather than once, or a paid account still looks unpaid.
    let cancelled = false
    let tries = 0
    const poll = async () => {
      if (cancelled) return
      tries++
      const uid = userIdRef.current
      if (uid) await checkSubscription(uid)
      if (!cancelled && tries < 6) setTimeout(poll, 2500)
    }
    const kick = setTimeout(poll, 1500)
    return () => { cancelled = true; clearTimeout(kick) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The publish window needs a loaded site and a known plan, both of which
  // arrive after the redirect above, so the flag is honoured here instead.
  useEffect(() => {
    if (!publishAfterPayRef.current) return
    if (pages.length === 0 || !isPaid) return
    publishAfterPayRef.current = false
    openPublish()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages.length, isPaid])

  // ── Authenticated requests: routes now verify who is calling ──
  async function authHeaders(): Promise<Record<string, string>> {
    const { data } = await supabase.auth.getSession()
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (data.session?.access_token) headers['Authorization'] = `Bearer ${data.session.access_token}`
    return headers
  }

  /** Call /api/generate-page with ONE automatic retry on retryable failures
   *  (incomplete generation, transient server errors). Credit errors are
   *  returned immediately; aborts are re-thrown for the callers to handle. */
  async function callGeneratePage(body: object): Promise<{ html?: string; error?: string }> {
    let lastError = 'Something went wrong'
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch('/api/generate-page', {
          method: 'POST',
          headers: await authHeaders(),
          body: JSON.stringify(body),
          signal: abortRef.current?.signal,
        })
        const data = await res.json().catch(() => ({ error: `Server error (${res.status})` }))
        if (data.html) return data
        if (data.error === 'insufficient_credits' || data.error === 'unauthorized') return data
        lastError = data.error || lastError
        // retryable failure — loop for the second attempt
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e
        lastError = 'Network error'
      }
    }
    return { error: lastError }
  }

  /** One page from whichever AI builds this site. Same result shape as
   *  callGeneratePage, so the build functions treat both paths alike. */
  async function generatePageAny(body: { plan: SitePlan | null; pageIndex: number; navHtml: string; footerHtml: string; projectId: string }): Promise<{ html?: string; error?: string }> {
    if (aiSourceRef.current !== 'own') return callGeneratePage(body)
    const ai = await ownAiReady()
    if (!ai || !body.plan) {
      // status 401 makes the failure offer "Continue with your AI".
      throw Object.assign(new Error('Your AI is not connected anymore. Connect it again at the top of this chat, then try again.'), { status: 401 })
    }
    // Errors are thrown as they are, so the caller's failure keeps the AI's
    // status (out of answers, locked...) and offers the right buttons.
    const raw = await pageOwn(ai, body.plan, body.pageIndex, body.navHtml, body.footerHtml, ownOpts())
    // The server path does this in /api/generate-page: wire the page's
    // forms to THIS site's inbox.
    return { html: raw.split('__CREAPP_SITE_ID__').join(String(projectId)) }
  }

  /** Returns null when the balance could not be read. Null means UNKNOWN,
   *  not zero — callers must not treat a failed lookup as an empty account,
   *  which is what used to lock people out of their own free page. */
  async function checkSubscription(uid: string): Promise<{ credits: number; plan: string } | null> {
    if (!uid) return null
    try {
      const { data: s } = await supabase.auth.getSession()
      const token = s.session?.access_token
      if (!token) return null
      const res = await fetch('/api/subscription', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } })
      const data = await res.json()
      if (typeof data.credits !== 'number') return null
      const next = { credits: data.credits, plan: data.plan || 'free' }
      setCredits(next.credits)
      setUserPlan(next.plan)
      return next
    } catch { return null }
  }

  async function refreshCredits() {
    if (userId) await checkSubscription(userId)
  }

  async function startCheckout(item: string) {
    setCheckoutLoading(item)
    try {
      // authHeaders() rather than a userId in the body: /api/checkout reads
      // the buyer's plan to decide whether credit packs are allowed, and it
      // will only trust an identity it verified itself.
      // successPath / cancelPath: a buyer who came here to publish is sent
      // back to this project rather than to the dashboard, with the publish
      // window queued up. Both are optional on the server, so the pricing
      // page's own checkout keeps its old destinations.
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({
          item,
          returnUrl: window.location.origin,
          successPath: `/project/${projectId}?publish=1`,
          cancelPath: `/project/${projectId}`,
        }),
      })
      const data = await res.json()
      if (data.url) { window.location.href = data.url } else { alert(data.message || data.error || 'Failed to start checkout') }
    } catch { alert('Failed to start checkout') }
    finally { setCheckoutLoading(null) }
  }

  async function addMsg(role: 'user' | 'assistant', content: string) {
    setMessages(prev => [...prev, { role, content }])
    await supabase.from('messages').insert({ project_id: projectId, role, content })
  }

  /** Persist the site. Returns false if it did not save.
   *
   *  This used to ignore its own result, so a failed write looked exactly
   *  like a successful one — the site stayed on screen, and only vanished
   *  when the project was reopened and the row turned out to be empty.
   *  Failures are now surfaced immediately, while the work is still
   *  recoverable on screen. */
  async function saveProgress(newPages: GeneratedPage[], newPlan?: SitePlan | null, phase?: BuildPhase): Promise<boolean> {
    if (!newPages || newPages.length === 0) {
      console.error('saveProgress refused: empty page set')
      return false
    }
    lastSaveRef.current = { pages: newPages, plan: newPlan, phase }

    const html = JSON.stringify({
      pages: newPages,
      plan: newPlan ?? plan,
      navHtml: navHtmlRef.current,
      footerHtml: footerHtmlRef.current,
      offeredStyles,
      buildPhase: phase || buildPhase,
    })

    // Goes through our own /api/save, not the Supabase client: the
    // browser->Supabase hop is what the mobile-Safari "Load failed" bug
    // attacks. Note the generated page itself is ALREADY saved server-side by
    // /api/generate-page, so even a total failure here no longer loses it.
    const MAX_ATTEMPTS = 3
    let lastErr = ''
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch('/api/save', {
          method: 'POST',
          headers: await authHeaders(),
          body: JSON.stringify({ projectId, html }),
        })
        if (res.ok) { setSaveError(''); return true }
        const data = await res.json().catch(() => ({}))
        lastErr = data.error || `save failed (${res.status})`
        console.error(`saveProgress attempt ${attempt} FAILED:`, lastErr)
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e)
        console.error(`saveProgress attempt ${attempt} THREW:`, lastErr)
      }
      if (attempt < MAX_ATTEMPTS) await new Promise(r => setTimeout(r, 400 * Math.pow(2, attempt - 1)))
    }
    setSaveError(lastErr)
    return false
  }

  /** Manual retry from the banner's "Try now" button. */
  async function retryLastSave() {
    const last = lastSaveRef.current
    if (!last || saveRetrying) return
    setSaveRetrying(true)
    try {
      await saveProgress(last.pages, last.plan, last.phase)
    } finally {
      setSaveRetrying(false)
    }
  }

  async function autoNameProject(prompt: string) {
    const name = prompt.split(/\s+/).slice(0, 4).join(' ')
    setProjectName(name)
    await supabase.from('projects').update({ name }).eq('id', projectId)
  }

  async function loadProject(sub?: { credits: number; plan: string }, admin = false) {
    // A network failure here used to fall into the same branch as a genuinely
    // missing project and silently bounce the user to My projects, which looks
    // exactly like their work being deleted. Retry, and keep the two apart.
    type ProjectRow = { slug: string; name: string; html: string | null; published_url: string | null }
    let project: ProjectRow | null = null
    let readFailed = false
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const { data, error } = await supabase.from('projects').select('*').eq('id', projectId).single()
        if (data) { project = data as ProjectRow; readFailed = false; break }
        if (error && error.code === 'PGRST116') { readFailed = false; break }  // really gone
        readFailed = true
        console.error(`loadProject read attempt ${attempt} failed:`, error?.message)
      } catch (e) {
        readFailed = true
        console.error(`loadProject read attempt ${attempt} threw:`, e instanceof Error ? e.message : String(e))
      }
      if (attempt < 3) await new Promise(r => setTimeout(r, 400 * Math.pow(2, attempt - 1)))
    }

    if (!project) {
      if (readFailed) {
        setAuthLoading(false)
        setLoadError("We couldn't load this project just now — that's usually a brief connection problem, not lost work. Please reload the page.")
        return
      }
      router.push('/dashboard')
      return
    }

    const row: ProjectRow = project
    const savedHtml = row.html
    setSlug(row.slug); setProjectName(row.name)
    if (row.published_url) setPublishedUrl(row.published_url)

    if (savedHtml) {
      try {
        const parsed = JSON.parse(savedHtml)
        if (parsed.pages && parsed.pages.length > 0) {
          setPages(parsed.pages)
          const sitePlan = parsed.plan || null
          setPlan(sitePlan)
          if (parsed.navHtml) { setNavHtml(parsed.navHtml); navHtmlRef.current = parsed.navHtml }
          if (parsed.footerHtml) { setFooterHtml(parsed.footerHtml); footerHtmlRef.current = parsed.footerHtml }
          if (Array.isArray(parsed.offeredStyles)) setOfferedStyles(parsed.offeredStyles)

          // Determine the correct build phase
          if (parsed.buildPhase) {
            // Saved phase — restore exactly
            const savedPhase = parsed.buildPhase as BuildPhase
            setBuildPhase(savedPhase)

            if (sitePlan && sitePlan.pages) {
              const builtFilenames = parsed.pages.map((p: GeneratedPage) => p.filename)
              const remaining = sitePlan.pages
                .map((_: { filename: string }, i: number) => i)
                .filter((i: number) => !builtFilenames.includes(sitePlan.pages[i].filename))
              setRemainingPlanIndices(remaining)
            }

            if (savedPhase === 'reviewing') setShowApprovalButtons(true)
          } else if (sitePlan && sitePlan.pages) {
            // Legacy project without saved phase — guess from page count
            const builtFilenames = parsed.pages.map((p: GeneratedPage) => p.filename)
            const remaining = sitePlan.pages
              .map((_: { filename: string }, i: number) => i)
              .filter((i: number) => !builtFilenames.includes(sitePlan.pages[i].filename))

            if (remaining.length === 0) {
              setBuildPhase('done')
            } else {
              setRemainingPlanIndices(remaining)
              setBuildPhase('planning')
            }
          } else {
            setBuildPhase('done')
          }
        } else if (parsed.draft) {
          // A build that has no page yet (see saveDraft): resume it where it
          // stopped, with the chosen style and details, and the plan and menu
          // when they were made.
          if (parsed.chosenStyle) setChosenStyle(parsed.chosenStyle)
          if (parsed.siteType) setSiteType(parsed.siteType)
          if (parsed.facts) setFacts(parsed.facts)
          if (parsed.pageSel) setPageSel(parsed.pageSel)
          if (typeof parsed.singlePage === 'boolean') setSinglePage(parsed.singlePage)
          if (parsed.userPrompt) setUserPrompt(parsed.userPrompt)
          if (Array.isArray(parsed.offeredStyles)) setOfferedStyles(parsed.offeredStyles)
          if (parsed.plan && parsed.plan.pages && parsed.navHtml && parsed.footerHtml) {
            setPlan(parsed.plan)
            setNavHtml(parsed.navHtml); navHtmlRef.current = parsed.navHtml
            setFooterHtml(parsed.footerHtml); footerHtmlRef.current = parsed.footerHtml
            setRemainingPlanIndices(parsed.plan.pages.map((_: unknown, i: number) => i))
            setBuildPhase('planning')
          } else {
            setBuildPhase(parsed.chosenStyle ? 'intake' : 'idle')
          }
        } else { throw new Error('legacy') }
      } catch { setPages([{ name: 'Home', filename: 'index.html', html: savedHtml }]); setBuildPhase('done') }
    }

    const { data: msgs } = await supabase.from('messages').select('role, content').eq('project_id', projectId).order('created_at', { ascending: true })
    const loaded = (msgs || []) as Message[]
    setMessages(loaded); setAuthLoading(false)

    if (loaded.length === 1 && loaded[0].role === 'user' && !savedHtml) {
      if (row.name === 'Untitled project') autoNameProject(loaded[0].content)
      // No credits, no style picker. Offering styles for a build the account
      // cannot pay for wastes the user's time and ours.
      const affordable = admin || aiSourceRef.current === 'own' || (sub ? sub.credits >= PAGE_COST : true)
      if (affordable) fetchStyles(loaded[0].content, loaded)
      else {
        setBuildPhase('idle')
        await addMsg('assistant', "You've used the credits on this account, so I can't start a new site yet. Upgrading tops you back up — everything you've already made stays exactly as it is.")
        requireUpgrade('credits')
      }
    } else if (!savedHtml && loaded.length > 1) {
      // Stranded project: there is a conversation history (so a build happened)
      // but no saved site. This is the aftermath of a save that failed on a
      // flaky connection — the row was never written. Rather than leave the
      // user staring at an empty placeholder with no way out, explain it and
      // offer to rebuild from their original request. The first user message
      // is that request.
      const firstPrompt = loaded.find(m => m.role === 'user')?.content || ''
      const affordable = admin || aiSourceRef.current === 'own' || (sub ? sub.credits >= PAGE_COST : true)
      const lastMsg = loaded[loaded.length - 1]?.content
      setBuildPhase('idle')
      if (firstPrompt && affordable) {
        setRecoverPrompt(firstPrompt)
        // Said once, not again on every visit (addMsg stores it).
        if (lastMsg !== RECOVER_MSG) await addMsg('assistant', RECOVER_MSG)
      } else if (firstPrompt) {
        // History exists but no credits to rebuild.
        if (lastMsg !== RECOVER_NO_CREDITS_MSG) await addMsg('assistant', RECOVER_NO_CREDITS_MSG)
        requireUpgrade('credits')
      }
    }
  }

  // ── Styles (free) ──
  async function fetchStyles(prompt: string, msgs: Message[]) {
    setFailure(null)
    setUserPrompt(prompt)
    setLoading(true)
    const own = aiSourceRef.current === 'own' ? await ownAiReady() : null
    if (aiSourceRef.current === 'own' && !own) {
      setLoading(false); setBuildPhase('idle')
      await askToConnect({ kind: 'styles', prompt })
      return
    }
    setBuildPhase('picking-style')
    setProgressMessage('Generating style options...')
    abortRef.current = new AbortController()
    try {
      let data
      if (own) {
        data = await stylesOwn(own, prompt, ownOpts())
      } else {
        const res = await fetch('/api/styles', { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ prompt }) })
        data = await res.json()
        if (data.error) throw new Error(data.error)
      }
      setStyleOptions(data.styles)
      setOfferedStyles(data.styles || [])
      if (data.siteType) setSiteType(data.siteType)
      if (data.prefill && typeof data.prefill === 'object') setFacts(prev => ({ ...data.prefill, ...prev }))
      await addMsg('assistant', 'Pick a style direction for your site:')
    } catch (error) {
      setBuildPhase('idle')
      await reportFailure(error, 'Failed to generate styles', { kind: 'styles', prompt })
    } finally { setLoading(false); setProgressMessage(''); abortRef.current = null }
  }

  // ── Style picked → collect real details (intake) before building ──
  // A plain function: as a useCallback with [projectId] it read the siteType
  // of its first render, so the page options could come from the wrong recipe.
  async function onStylePicked(style: StyleOption) {
    if (buildInProgress.current) return
    setStyleOptions([])
    setChosenStyle(style)
    await addMsg('user', `Style: ${style.name}`)
    await addMsg('assistant', "Nice choice! One quick step before I build: add your real details on the right — they go straight onto the site and make every button actually work. You can also skip this and add details later.")
    const r0 = recipeFor(siteType)
    const init: Record<string, boolean> = {}
    r0.pageOptions.forEach(o => { init[o.filename] = o.default })
    setPageSel(init)
    setSinglePage(r0.singlePageDefault)
    setBuildPhase('intake')
    await saveDraft({ phase: 'intake', style, pageSel: init, singlePage: r0.singlePageDefault })
  }

  // ── Build: plan (free) + nav/footer (free) + homepage (100 credits) ──
  async function startBuild(skipFacts: boolean) {
    if (buildInProgress.current) return
    setFailure(null)

    // Credit check BEFORE any API calls (own-AI builds use no credits)
    if (!isAdmin && aiSourceRef.current !== 'own' && credits < 100) { requireUpgrade('credits'); return }
    buildInProgress.current = true   // held during the wait for the AI below
    const own = aiSourceRef.current === 'own' ? await ownAiReady() : null
    if (aiSourceRef.current === 'own' && !own) { buildInProgress.current = false; await askToConnect({ kind: 'build', skipFacts }); return }

    // Clean the collected facts: trim everything, drop empties.
    const f: SiteFacts = {}
    if (!skipFacts) {
      const t = (s?: string) => (s || '').trim()
      if (t(facts.businessName)) f.businessName = t(facts.businessName)
      if (t(facts.email)) f.email = t(facts.email)
      if (t(facts.phone)) { f.phone = t(facts.phone); f.whatsapp = !!facts.whatsapp }
      if (t(facts.address)) f.address = t(facts.address)
      if (t(facts.hours)) f.hours = t(facts.hours)
      if (t(facts.offerings)) f.offerings = t(facts.offerings)
      if (t(facts.links)) f.links = t(facts.links)
    }

    buildInProgress.current = true; setBuildPhase('building'); setLoading(true)
    abortRef.current = new AbortController()
    await addMsg('assistant', "On it! Give me about 2 minutes to build your homepage. Feel free to visit other tabs and come back — I'll be here when you return.\n\nOne heads-up before you see it: I'll fill the page with sample photos so the design looks real from the start. They're stand-ins, not your photos — you can swap in your own for free under \"Edit site\" → Photos whenever you're ready.")
    startCountdown(120) // ~2 minutes per page

    // Set once the plan and the menu exist, so a failed homepage does not
    // throw them away (see the catch below).
    let readyPlan: SitePlan | null = null
    try {
      const pageSelection = { singlePage, pages: recipeFor(siteType).pageOptions.filter(o => pageSel[o.filename]).map(o => ({ name: o.name, filename: o.filename })) }
      let sitePlan: SitePlan
      if (own) {
        sitePlan = await planOwn(own, { prompt: userPrompt, chosenStyle: chosenStyle || undefined, siteType: siteType as SiteType, facts: f, pageSelection }, ownOpts())
      } else {
        const planRes = await fetch('/api/plan', { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ prompt: userPrompt, chosenStyle, siteType, facts: f, pageSelection }), signal: abortRef.current.signal })
        const planData = await planRes.json()
        if (planData.error) throw new Error(planData.error)
        sitePlan = planData.plan
      }
      setPlan(sitePlan)

      let navData: { navHtml: string; footerHtml: string }
      if (own) {
        navData = await navFooterOwn(own, sitePlan, userPrompt, ownOpts())
      } else {
        const navRes = await fetch('/api/generate-nav-footer', { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ plan: sitePlan, userPrompt }), signal: abortRef.current.signal })
        const navJson = await navRes.json()
        if (navJson.error) throw new Error(navJson.error)
        navData = navJson
      }
      setNavHtml(navData.navHtml); setFooterHtml(navData.footerHtml)
      navHtmlRef.current = navData.navHtml; footerHtmlRef.current = navData.footerHtml
      readyPlan = sitePlan
      await saveDraft({ phase: 'planning', plan: sitePlan, navHtml: navData.navHtml, footerHtml: navData.footerHtml })

      const pageData = await generatePageAny({ plan: sitePlan, pageIndex: 0, navHtml: navData.navHtml, footerHtml: navData.footerHtml, projectId })
      if (pageData.error === 'insufficient_credits') { requireUpgrade('credits'); setBuildPhase('intake'); return }
      if (pageData.error || !pageData.html) throw new Error(pageData.error || 'Generation failed')

      await refreshCredits()

      // Enforce canonical nav/footer — override whatever the LLM may have altered
      const enforcedHtml = replaceNavFooterInHtml(pageData.html, navData.navHtml, navData.footerHtml, '', '')
      const homepage: GeneratedPage = { name: sitePlan.pages[0].name, filename: sitePlan.pages[0].filename, html: enforcedHtml }
      setPages([homepage]); setActivePageIndex(0)
      stopCountdown()   // page is on screen — the estimate is over
      setRemainingPlanIndices(sitePlan.pages.slice(1).map((_, i) => i + 1))
      await saveProgress([homepage], sitePlan, 'reviewing')
      await addMsg('assistant', "Here's your homepage!\n\nRemember the photos are samples — tap \"Edit text, photos & links\" and pick the Photos tab to put your own in, free. The yellow strip above your site says how many are still stand-ins.\n\nDo you like the design?")
      setBuildPhase('reviewing'); setShowApprovalButtons(true)
    } catch (error) {
      if (readyPlan) {
        // The plan and the menu are done (and saved): keep them and offer
        // every page as a button, instead of going back to the details form.
        setRemainingPlanIndices(readyPlan.pages.map((_, i) => i))
        setBuildPhase('planning')
        await reportFailure(error, 'Something went wrong', { kind: 'page', index: 0 })
        if ((error as Error).name !== 'AbortError') {
          await addMsg('assistant', `Your site plan and menu are saved, so nothing is lost. Tap "${readyPlan.pages[0].name}" below to build that page.`)
        }
      } else {
        setBuildPhase('intake')
        await reportFailure(error, 'Something went wrong', { kind: 'build', skipFacts })
      }
    } finally { setLoading(false); stopCountdown(); buildInProgress.current = false; abortRef.current = null }
  }

  // ── Approve / reject ──
  async function approvePage() {
    setShowApprovalButtons(false)
    await addMsg('user', 'Yes, looks good!')
    if (remainingPlanIndices.length === 0) {
      // Only tell the user the site is complete if it actually persisted.
      // Previously finishSite() ran unconditionally, so a failed save still
      // showed "your site is complete" — and the work vanished on reopen
      // because the row was never written. Now a failed save keeps the site
      // on screen with the retry banner instead of a false success.
      const saved = await saveProgress(pages, undefined, 'done')
      if (saved) {
        await finishSite()
      } else {
        setBuildPhase('reviewing')
        setShowApprovalButtons(true)
        await addMsg('assistant', "I couldn't save your site just now — that's usually a brief connection hiccup. Your site is still right here on screen. Tap \"Try now\" in the banner at the top, or approve again in a moment, and it'll save.")
      }
    } else {
      const pageList = remainingPlanIndices.map(i => `• ${plan!.pages[i].name}`).join('\n')
      await addMsg('assistant', `Great! Here are the remaining pages:\n\n${pageList}\n\nPick one to see next, or create them all at once.`)
      setBuildPhase('planning')
      await saveProgress(pages, undefined, 'planning')
    }
  }

  async function rejectPage() {
    setShowApprovalButtons(false)
    await addMsg('user', 'No, I want changes.')
    await addMsg('assistant', 'What would you like to change?')
    await saveProgress(pages, undefined, 'reviewing')
  }

  // ── Build one page (100 credits) ──
  async function buildOnePage(planIndex: number) {
    if (!isAdmin && aiSourceRef.current !== 'own' && credits < 100) { requireUpgrade('credits'); return }
    if (buildInProgress.current) return
    buildInProgress.current = true   // held during the wait for the AI below
    if (aiSourceRef.current === 'own' && !(await ownAiReady())) { buildInProgress.current = false; await askToConnect({ kind: 'page', index: planIndex }); return }
    setFailure(null)
    buildInProgress.current = true; setBuildPhase('building'); setLoading(true)
    abortRef.current = new AbortController()
    const pageName = plan!.pages[planIndex].name
    await addMsg('user', pageName)
    await addMsg('assistant', `Building the ${pageName} page — give me about 2 minutes. Feel free to check other tabs!`)
    startCountdown(120)
    try {
      const pageData = await generatePageAny({ plan, pageIndex: planIndex, navHtml: navHtmlRef.current, footerHtml: footerHtmlRef.current, projectId })
      if (pageData.error === 'insufficient_credits') { requireUpgrade('credits'); setBuildPhase('planning'); return }
      if (pageData.error || !pageData.html) throw new Error(pageData.error || 'Generation failed')

      await refreshCredits()

      const enforcedHtml = replaceNavFooterInHtml(pageData.html, navHtmlRef.current, footerHtmlRef.current, '', '')
      const newPage: GeneratedPage = { name: plan!.pages[planIndex].name, filename: plan!.pages[planIndex].filename, html: enforcedHtml }
      const newPages = [...pages, newPage]
      setPages(newPages); setActivePageIndex(newPages.length - 1)
      stopCountdown()
      setRemainingPlanIndices(prev => prev.filter(i => i !== planIndex))
      await saveProgress(newPages, undefined, 'reviewing')
      await addMsg('assistant', `Here's the ${pageName} page. Do you like it?`)
      setBuildPhase('reviewing'); setShowApprovalButtons(true)
    } catch (error) {
      setBuildPhase('planning')
      await reportFailure(error, 'Something went wrong', { kind: 'page', index: planIndex })
    } finally { setLoading(false); stopCountdown(); buildInProgress.current = false; abortRef.current = null }
  }

  // ── Build all remaining ──
  async function buildAllRemaining() {
    const totalCost = remainingPlanIndices.length * 100
    if (!isAdmin && aiSourceRef.current !== 'own' && credits < totalCost) {
      if (credits < 100) { requireUpgrade('credits'); return }
    }
    if (buildInProgress.current) return
    buildInProgress.current = true   // held during the wait for the AI below
    if (aiSourceRef.current === 'own' && !(await ownAiReady())) { buildInProgress.current = false; await askToConnect({ kind: 'all' }); return }
    setFailure(null)
    buildInProgress.current = true; setBuildPhase('building'); setLoading(true)
    abortRef.current = new AbortController()
    await addMsg('user', 'Create all at once')
    const indicesToBuild = [...remainingPlanIndices]
    const estMinutes = indicesToBuild.length * 2
    await addMsg('assistant', `On it! I'm building ${indicesToBuild.length} pages — this will take around ${estMinutes} minutes. Feel free to visit other tabs and come back later.`)
    startCountdown(estMinutes * 60)
    let currentPages = [...pages]
    try {
      for (let i = 0; i < indicesToBuild.length; i++) {
        if (abortRef.current.signal.aborted) break
        const planIdx = indicesToBuild[i]; const page = plan!.pages[planIdx]
        const pageData = await generatePageAny({ plan, pageIndex: planIdx, navHtml: navHtmlRef.current, footerHtml: footerHtmlRef.current, projectId })
        if (pageData.error === 'insufficient_credits') {
          await addMsg('assistant', `Ran out of credits after ${i} pages. Upgrade for more.`)
          requireUpgrade('credits'); break
        }
        if (pageData.error || !pageData.html) throw new Error(`Failed on "${page.name}": ${pageData.error || 'Generation failed'}`)
        const enforcedHtml = replaceNavFooterInHtml(pageData.html, navHtmlRef.current, footerHtmlRef.current, '', '')
        currentPages = [...currentPages, { name: page.name, filename: page.filename, html: enforcedHtml }]
        setPages(currentPages); setActivePageIndex(currentPages.length - 1)
        // NOT stopCountdown() here — one countdown covers the whole batch and
        // more pages are still to build. The finally clause stops it.
        await refreshCredits()
      }
      const built = currentPages.length - pages.length
      if (built === indicesToBuild.length) {
        setRemainingPlanIndices([])
        const saved = await saveProgress(currentPages, undefined, 'done')
        if (saved) await finishSite()
        else {
          setBuildPhase('reviewing'); setShowApprovalButtons(true)
          await addMsg('assistant', "Your pages are built and on screen, but I couldn't save them just now — likely a brief connection hiccup. Tap \"Try now\" in the top banner, or approve again shortly, to save.")
        }
      } else {
        const builtIndices = indicesToBuild.slice(0, built)
        setRemainingPlanIndices(prev => prev.filter(i => !builtIndices.includes(i)))
        await saveProgress(currentPages, undefined, 'planning')
        setBuildPhase('planning')
      }
    } catch (error) {
      await reportFailure(error, 'Something went wrong', { kind: 'all' })
      // Figure out which pages were actually built and update remaining indices
      const built = currentPages.length - pages.length
      const builtIndices = indicesToBuild.slice(0, built)
      const stillRemaining = indicesToBuild.filter(i => !builtIndices.includes(i))
      setRemainingPlanIndices(stillRemaining)
      // Only go to 'done' if everything was actually built; otherwise stay in 'planning'
      const phase = stillRemaining.length === 0 ? 'done' : 'planning'
      await saveProgress(currentPages, undefined, phase as BuildPhase); setBuildPhase(phase as BuildPhase)
    } finally { setLoading(false); stopCountdown(); buildInProgress.current = false; abortRef.current = null }
  }

  async function finishSite() {
    setBuildPhase('done')
    const count = pagesRef.current.length
    const samples = pagesRef.current.reduce((n, p) => n + samplePhotoIndices(p.html).length, 0)
    const photoStep = samples > 0
      ? `1. Swap in your photos. Every photo on the site right now is a sample — ${samplePhotoLabel(samples)} waiting. Tap the amber "photos are stand-ins" strip, or the "Edit text, photos & links" button, then the Photos tab, and it walks you through them one by one. Free.`
      : `1. Your photos are all in place — nice.`
    await addMsg('assistant', `Your site is complete — ${count} pages ready!\n\nNext steps:\n${photoStep}\n2. Tap "Edit text, photos & links" → Text to replace the generated wording with your own — also free, no coding.\n3. Tap "Publish" to put your site online at your own free web address.\n\nYour contact form already works — submissions arrive in the Messages tab on your dashboard.\n\nYou can still ask me for design changes — just select a page tab and describe what you'd like different.`)
  }

  // ── Edit (50 credits) ──
  async function editCurrentPage(changeRequest: string) {
    setFailure(null)
    setLoading(true)
    const own = aiSourceRef.current === 'own' ? await ownAiReady() : null
    if (aiSourceRef.current === 'own' && !own) {
      setLoading(false)
      await askToConnect({ kind: 'edit', request: changeRequest })
      return
    }
    const pageName = pages[activePageIndex].name; setProgressMessage(`Updating ${pageName}...`)
    abortRef.current = new AbortController()
    try {
      const data = own
        ? { html: (await editOwn(own, pages[activePageIndex].html, changeRequest, plan || undefined, ownOpts())).split('__CREAPP_SITE_ID__').join(String(projectId)), error: undefined as string | undefined }
        : await (await fetch('/api/chat', { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ message: changeRequest, currentPageHtml: pages[activePageIndex].html, plan, projectId }) })).json()
      if (data.error === 'insufficient_credits') { requireUpgrade('credits'); return }
      if (data.error === 'generation_incomplete') throw new Error('That edit came out incomplete, so I discarded it and refunded your credits. Please try asking again.')
      if (data.error) throw new Error(data.error)

      await refreshCredits()

      const updated = [...pages]; updated[activePageIndex] = { ...updated[activePageIndex], html: data.html }

      // Detect if nav or footer changed and propagate to all pages + refs
      const newParts = extractNavFooterFromHtml(data.html)
      const oldNav = navHtmlRef.current
      const oldFooter = footerHtmlRef.current
      const navChanged = newParts && newParts.navHtml !== oldNav
      const footerChanged = newParts && newParts.footerHtml !== oldFooter

      if (newParts && (navChanged || footerChanged)) {
        const updatedNav = navChanged ? newParts.navHtml : oldNav
        const updatedFooter = footerChanged ? newParts.footerHtml : oldFooter

        // Update shared refs so future page generations use the new nav/footer
        setNavHtml(updatedNav); navHtmlRef.current = updatedNav
        setFooterHtml(updatedFooter); footerHtmlRef.current = updatedFooter

        // Propagate to all already-built pages (except the one we just edited)
        for (let i = 0; i < updated.length; i++) {
          if (i === activePageIndex) continue
          updated[i] = {
            ...updated[i],
            html: replaceNavFooterInHtml(updated[i].html, updatedNav, updatedFooter, oldNav, oldFooter),
          }
        }
      }

      setPages(updated); await saveProgress(updated)
      if (buildPhase === 'reviewing') { await addMsg('assistant', 'Updated! Do you like it now?'); setShowApprovalButtons(true) }
      else { await addMsg('assistant', `Updated "${pageName}".`) }
    } catch (error) { await reportFailure(error, 'Something went wrong', { kind: 'edit', request: changeRequest }) }
    finally { setLoading(false); setProgressMessage(''); abortRef.current = null }
  }

  async function send() {
    if (!input.trim() || loading) return; const text = input.trim(); setInput('')
    await addMsg('user', text)
    if (buildPhase === 'reviewing' || buildPhase === 'done') {
      if (!isAdmin && aiSourceRef.current !== 'own' && credits < 50) { requireUpgrade('credits'); return }
      await editCurrentPage(text)
    }
    else { if (projectName === 'Untitled project') autoNameProject(text); await fetchStyles(text, [...messages, { role: 'user', content: text }]) }
  }

  function stopBuild() { abortRef.current?.abort() }

  // ── Editor lifecycle ──
  // Opening always starts from a clean draft of the active page.
  function openEditor(mode: EditMode, jumpToCi?: number) {
    if (!pages[activePageIndex]) return
    setEditDraftHtml(pages[activePageIndex].html)
    setImageEdits({})
    setLinkEdits({})
    setDeadCursor(0)
    // If we're landing the user on a photo already, "Go to next" should
    // advance past it rather than re-targeting the same one.
    setSampleCursor(jumpToCi === undefined ? 0 : 1)
    setEditMode(mode)
    pendingJumpRef.current = jumpToCi ?? null
    setEditingText(true)
  }

  function closeEditor() {
    photoLayerRef.current?.destroy()
    photoLayerRef.current = null
    pendingJumpRef.current = null
    setEditingText(false)
    setImageEdits({})
    setLinkEdits({})
    setLinkPicker(null)
    setEditDraftHtml('')
    setSampleCursor(0)
    setDeadCursor(0)
  }

  /** Fold whatever is live in the iframe back into a single HTML string.
   *  Every mode serializes the same data-ce / data-ci / data-cl ids, so this
   *  is safe to call in any of them — the passes that don't apply are no-ops. */
  function commitLiveEdits(): string {
    const base = editDraftHtml || pages[activePageIndex]?.html || ''
    const doc = editIframeRef.current?.contentDocument
    const withText = doc ? applyTextEdits(base, readFrameEdits(doc)) : base
    return applyLinkEdits(applyImageEdits(withText, imageEdits), linkEdits)
  }

  function switchEditMode(mode: EditMode) {
    if (mode === editMode) return
    const carried = commitLiveEdits()
    photoLayerRef.current?.destroy()
    photoLayerRef.current = null
    setEditDraftHtml(carried)
    setImageEdits({})   // already baked into `carried`
    setLinkEdits({})
    setLinkPicker(null)
    setSampleCursor(0)
    setDeadCursor(0)
    setEditMode(mode)
  }

  /** Wire up a freshly loaded edit iframe for the current sub-mode. */
  function onEditFrameLoad(frame: HTMLIFrameElement) {
    const doc = frame.contentDocument
    if (!doc) return
    attachEditorBehavior(doc, editMode, openLinkPicker)
    photoLayerRef.current?.destroy()
    photoLayerRef.current = editMode === 'photos' ? mountPhotoLayer(doc, onEditImageClick) : null
    if (editMode === 'links') {
      // Offer the page's real section ids as anchor destinations.
      const ids = Array.from(doc.querySelectorAll('[id]'))
        .map(el => el.id)
        .filter(id => id && !id.startsWith('__creapp'))
      setAnchorIds(Array.from(new Set(ids)))
    }
    const jump = pendingJumpRef.current
    pendingJumpRef.current = null
    if (jump !== null && editMode === 'photos') {
      // Let the page's own scripts finish laying things out before scrolling.
      frame.contentWindow?.setTimeout(() => scrollToPhoto(jump), 350)
    }
  }

  useEffect(() => () => { photoLayerRef.current?.destroy(); photoLayerRef.current = null }, [])

  // ── Link editing ──
  function openLinkPicker(cl: string) {
    const doc = editIframeRef.current?.contentDocument
    const a = doc?.querySelector(`a[data-cl="${cl}"]`) as HTMLAnchorElement | null
    if (!a) return
    const href = linkEdits[cl] ?? a.getAttribute('href') ?? ''
    const { kind, value } = parseHref(href)
    const text = (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    // A dead link has no destination to pre-fill, so start it on the most
    // common intent — pointing at another page of the site.
    setLinkPicker({ cl, text: text || 'this button', kind: kind === 'dead' ? 'page' : kind, value })
    a.setAttribute('data-active', '1')
  }

  function closeLinkPicker() {
    const doc = editIframeRef.current?.contentDocument
    doc?.querySelectorAll('a[data-active]').forEach(a => a.removeAttribute('data-active'))
    setLinkPicker(null)
  }

  function saveLinkPicker() {
    if (!linkPicker) return
    const href = buildHref(linkPicker.kind, linkPicker.value)
    if (!href) return
    const doc = editIframeRef.current?.contentDocument
    const a = doc?.querySelector(`a[data-cl="${linkPicker.cl}"]`) as HTMLAnchorElement | null
    if (a) {
      a.setAttribute('href', href)
      a.setAttribute('data-dead', '0')
      a.setAttribute('title', describeHref(href) + ' — click to change')
    }
    setLinkEdits(prev => ({ ...prev, [linkPicker.cl]: href }))
    closeLinkPicker()
  }

  function scrollToLink(cl: number) {
    const doc = editIframeRef.current?.contentDocument
    const a = doc?.querySelector(`a[data-cl="${cl}"]`)
    if (!a) return
    a.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
    doc?.querySelectorAll('a[data-active]').forEach(el => el.removeAttribute('data-active'))
    a.setAttribute('data-active', '1')
  }

  function jumpToNextDeadLink() {
    if (draftDeadLinks.length === 0) return
    const next = draftDeadLinks[deadCursor % draftDeadLinks.length]
    setDeadCursor(c => c + 1)
    scrollToLink(next)
  }

  // ── Sample-photo checklist ──
  function scrollToPhoto(ci: number) {
    const doc = editIframeRef.current?.contentDocument
    const img = doc?.querySelector(`img[data-ci="${ci}"]`)
    if (!img) return
    img.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
    photoLayerRef.current?.highlight(String(ci))
    // scrollIntoView is async; re-measure once the smooth scroll has settled.
    const win = doc?.defaultView
    win?.setTimeout(() => photoLayerRef.current?.sync(), 450)
  }

  function jumpToNextSample() {
    if (draftSampleIndices.length === 0) return
    const next = draftSampleIndices[sampleCursor % draftSampleIndices.length]
    setSampleCursor(c => c + 1)
    scrollToPhoto(next)
  }

  /** Toolbar entry point: open the Photos tab on the first page that still
   *  has a stand-in, aimed at the first one. */
  function startPhotoChecklist() {
    const target = pages.findIndex(p => samplePhotoIndices(p.html).length > 0)
    if (target === -1) { openEditor('photos'); return }
    const firstCi = samplePhotoIndices(pages[target].html)[0]
    if (target !== activePageIndex) {
      setActivePageIndex(target)
      // openEditor reads pages[activePageIndex], so seed the draft directly.
      setEditDraftHtml(pages[target].html)
      setImageEdits({})
      setSampleCursor(1)
      setEditMode('photos')
      pendingJumpRef.current = firstCi
      setEditingText(true)
      return
    }
    openEditor('photos', firstCi)
  }

  // ── Photo replacement inside the editor ──
  function onEditImageClick(id: string) {
    pendingImageId.current = id
    imageInputRef.current?.click()
  }

  async function compressImage(file: File): Promise<{ blob: Blob; type: string }> {
    try {
      const bmp = await createImageBitmap(file)
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(bmp.width * scale)
      canvas.height = Math.round(bmp.height * scale)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('canvas')
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
      const blob: Blob = await new Promise((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('toBlob'))), 'image/jpeg', 0.82))
      return { blob, type: 'image/jpeg' }
    } catch {
      return { blob: file, type: file.type }
    }
  }

  async function handleImagePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    const id = pendingImageId.current
    if (!file || !id) return
    setUploadingImage(true)
    try {
      const { blob, type } = await compressImage(file)
      const fd = new FormData()
      fd.append('file', new File([blob], 'photo.jpg', { type }))
      fd.append('projectId', projectId)
      const { data: sess } = await supabase.auth.getSession()
      const res = await fetch('/api/upload-image', { method: 'POST', headers: sess.session ? { Authorization: `Bearer ${sess.session.access_token}` } : undefined, body: fd })
      const data = await res.json()
      if (!data.url) throw new Error(data.error || 'Upload failed')
      const doc = editIframeRef.current?.contentDocument
      const img = doc?.querySelector(`img[data-ci="${id}"]`) as HTMLImageElement | null
      if (img) {
        img.src = data.url
        img.removeAttribute('srcset')
        img.setAttribute('data-sample', '0')
      }
      photoLayerRef.current?.markReplaced(id)
      setImageEdits(prev => ({ ...prev, [id]: data.url }))
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setUploadingImage(false)
      pendingImageId.current = ''
    }
  }

  // ── Save the free in-app edits (text + photos) for the active page ──
  async function saveTextEdits(): Promise<boolean> {
    if (!pages[activePageIndex]) { closeEditor(); return true }
    setSavingText(true)
    let saved = false

    {
      // Folds in the live iframe AND anything carried over from the other
      // sub-mode, so a save always captures both text and photo changes.
      const newHtml = commitLiveEdits()
      const updated = [...pages]
      updated[activePageIndex] = { ...updated[activePageIndex], html: newHtml }

      // If the edit touched the shared nav/footer (e.g. the business name),
      // propagate it to every other page so the site stays consistent.
      const newParts = extractNavFooterFromHtml(newHtml)
      const oldNav = navHtmlRef.current
      const oldFooter = footerHtmlRef.current
      const navChanged = newParts && newParts.navHtml !== oldNav
      const footerChanged = newParts && newParts.footerHtml !== oldFooter
      if (newParts && (navChanged || footerChanged)) {
        const updatedNav = navChanged ? newParts.navHtml : oldNav
        const updatedFooter = footerChanged ? newParts.footerHtml : oldFooter
        setNavHtml(updatedNav); navHtmlRef.current = updatedNav
        setFooterHtml(updatedFooter); footerHtmlRef.current = updatedFooter
        for (let i = 0; i < updated.length; i++) {
          if (i === activePageIndex) continue
          updated[i] = { ...updated[i], html: replaceNavFooterInHtml(updated[i].html, updatedNav, updatedFooter, oldNav, oldFooter) }
        }
      }

      setPages(updated)
      // pagesRef normally catches up in an effect, one render later. Publish
      // reads it, and publishing straight after a save is now a single tap,
      // so it is filled here as well — otherwise the live site could go out
      // with the edit missing.
      pagesRef.current = updated
      saved = await saveProgress(updated)
    }
    setSavingText(false)
    closeEditor()
    if (saved) setJustSaved(true)
    return saved
  }

  // ── Publish, from anywhere ──
  // The button is on screen in every mode now, including while editing, and
  // edits only exist in the browser until they are saved. So a tap saves
  // first and publishes second. Without this, publishing mid-edit would put
  // the OLD page online, and an unpaid user would be sent to Stripe — a full
  // page navigation — with their unsaved work still in the browser.
  async function handlePublishClick() {
    if (editingText) {
      const saved = await saveTextEdits()
      if (!saved) return   // the save banner explains what happened
      setJustSaved(false)  // publishing is the next step already
    }
    if (!isPaid) { requireUpgrade('publish'); return }
    openPublish()
  }

  // ── Publish ──
  function openPublish() {
    setLintFindings(lintSite(pagesRef.current))
    const suggestion = publishedUrl
      ? publishedUrl.replace(/^https?:\/\//, '').split('.')[0]
      : (slugify(plan?.siteName || projectName || '') || slug || '')
    setPublishSlug(suggestion)
    setPublishError('')
    setPublishOpen(true)
  }

  async function publishSite() {
    const chosen = publishSlug.trim().toLowerCase()
    if (!chosen) { setPublishError('Please choose a web address.'); return }
    setPublishBusy(true); setPublishError('')
    try {
      const res = await fetch('/api/publish', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({
          projectId,
          slug: chosen,
          pages: pagesRef.current.map(p => ({ filename: p.filename, html: p.html, name: p.name })),
          plan,
          projectName,
        }),
      })
      const data = await res.json()
      if (data.error === 'upgrade_required') {
        setPublishOpen(false)
        requireUpgrade('publish')
        return
      }
      if (data.error === 'slug_taken') { setPublishError('That address is already taken — please try another one.'); return }
      if (data.error === 'invalid_slug') { setPublishError('Please use 3–40 lowercase letters, numbers, or single hyphens (e.g. my-bakery).'); return }
      if (data.error === 'reserved_slug') { setPublishError('That address is reserved — please choose another one.'); return }
      if (data.error || !data.url) { setPublishError(data.error || 'Publishing failed — please try again.'); return }
      setPublishedUrl(data.url)
      setPublishPathUrl(data.pathUrl || '')
      const backupNote = data.pathUrl ? `\n\nBackup link (always works, even while DNS is settling): ${data.pathUrl}` : ''
      await addMsg('assistant', `Your site is live! 🎉\n\n${data.url}${backupNote}\n\nTry the contact form on your live site — messages land in the Messages tab on your dashboard.\n\nWhenever you change something here, just hit Publish again to update the live site.`)
      setPublishOpen(false)
    } catch {
      setPublishError('Publishing failed — please try again.')
    } finally { setPublishBusy(false) }
  }

  // PARKED — not dead code. The button that called this has been taken out
  // of the top bar for now; the function is kept whole so the feature can be
  // switched back on by restoring that one block. Do not delete this, or
  // canDownload, or the 'download' paywall copy, without agreeing that the
  // ZIP download is gone for good.
  async function downloadZip() {
    // The ZIP is the finished site — that is the product, not a sample.
    if (!isPaid) { requireUpgrade('download'); return }
    const allPages = pagesRef.current; const JSZip = (await import('jszip')).default; const zip = new JSZip()
    const zipSiteName = plan?.siteName || projectName || 'My Website'
    const zipDesc = buildSiteDescription(plan || null, zipSiteName)
    for (const page of allPages) {
      let h = page.html.split('__CREAPP_SITE_ID__').join(projectId)
      h = applySeoAndFavicon(h, { siteName: zipSiteName, pageName: page.name, description: zipDesc, primaryColor: plan?.style?.primaryColor || '#111827' })
      h = injectVisitPixel(h, `https://${SITES_DOMAIN}/api/hit?s=${projectId}`)
      zip.file(page.filename, h)
    }
    zip.file('README.txt', `${plan?.siteName || 'My Website'}\n${'='.repeat(40)}\n\nHOW TO USE:\n1. Upload this entire folder to any web hosting\n2. index.html is your homepage\n3. All pages are linked and ready to go\n\nPAGES:\n${allPages.map(p => `- ${p.filename} → ${p.name}`).join('\n')}\n\nWANT CHANGES?\nUpload these files to any AI assistant and describe the changes.\n\nBuilt with Creapp.dev\n`)
    const blob = await zip.generateAsync({ type: 'blob' }); const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url
    a.download = `${plan?.siteName?.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase() || 'website'}.zip`
    document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url)
  }

  const activeHtml = pages[activePageIndex]?.html || ''

  // Pre-wrapped editable HTML — computed only in the browser, only while
  // editing, and rebuilt when the sub-mode changes.
  const editableActiveHtml = useMemo(() => {
    if (!editingText || typeof window === 'undefined' || !editDraftHtml) return ''
    return buildEditableHtml(editDraftHtml, editMode)
  }, [editingText, editDraftHtml, editMode])

  // ── Sample-photo counts (the "photos still aren't yours" checklist) ──
  // Per saved page, so the toolbar can show a site-wide total.
  const savedSamplesPerPage = useMemo(
    () => pages.map(p => samplePhotoIndices(p.html).length),
    [pages],
  )
  // Which photos on the page being edited are still stand-ins, in document
  // order. Drives both the counter and the "next" jump.
  const draftSampleIndices = useMemo(() => {
    if (!editingText || !editDraftHtml) return []
    return samplePhotoIndices(editDraftHtml).filter(i => !imageEdits[String(i)])
  }, [editingText, editDraftHtml, imageEdits])
  // While editing, the active page's saved count is stale — swap in the live one.
  const siteSampleCount = useMemo(() => {
    const total = savedSamplesPerPage.reduce((a, b) => a + b, 0)
    if (!editingText) return total
    return total - (savedSamplesPerPage[activePageIndex] || 0) + draftSampleIndices.length
  }, [savedSamplesPerPage, editingText, activePageIndex, draftSampleIndices])
  const samplesElsewhere = Math.max(0, siteSampleCount - draftSampleIndices.length)

  // ── Dead-link counts (links that lead nowhere) ──
  const draftDeadLinks = useMemo(() => {
    if (!editingText || !editDraftHtml) return []
    return deadLinkIndices(editDraftHtml).filter(i => !linkEdits[String(i)])
  }, [editingText, editDraftHtml, linkEdits])
  // Names keyed by filename so the picker can say "Page: About" not "about.html".
  const pageNameByFile = useMemo(() => {
    const m: Record<string, string> = {}
    for (const p of pages) m[p.filename] = p.name
    return m
  }, [pages])

  if (loadError) return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 text-center gap-4">
      <p className="text-2xl" aria-hidden="true">&#128246;</p>
      <p className="text-sm text-gray-700 max-w-sm">{loadError}</p>
      <button onClick={() => window.location.reload()}
        className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-gray-900 text-white hover:bg-gray-800">Reload</button>
      <Link href="/dashboard" className="text-xs text-gray-400 hover:text-gray-600">Back to my projects</Link>
    </div>
  )

  if (authLoading) return <div className="min-h-screen flex items-center justify-center"><p className="text-gray-400 text-sm">Loading project...</p></div>

  const chatLocked = false
  // Old and interrupted projects included: anything with pages can be
  // downloaded, word-edited, and published.
  // canDownload is parked with the Download ZIP button — nothing reads it
  // while the button is out of the bar. Kept so restoring the button needs
  // no other change.
  const canDownload = pages.length > 0
  const canPublish = pages.length > 0

  const paywallCopy = {
    credits: {
      title: "You're out of credits",
      body: `You have ${credits} credits left. ${PLAN.name} tops you up with ${PLAN.monthlyCredits.toLocaleString()} every month.`,
    },
    publish: {
      title: 'Publishing is part of the plan',
      body: 'Your free credits cover generating a page so you can see the real thing. Putting it online at your own address comes with ' + PLAN.name + '.',
    },
    // Parked with the Download ZIP button: requireUpgrade('download') is now
    // only reachable from downloadZip(), which nothing calls. Left in place
    // because 'download' is still a member of the paywallReason union that
    // downloadZip() passes — deleting this entry would break the parked
    // function, which is the one thing we want to keep working.
    download: {
      title: 'The download is part of the plan',
      body: `Your free credits cover building the page and looking at it. Taking the code away — or publishing it — comes with ${PLAN.name}.`,
    },
    edit: {
      title: 'Editing is part of the plan',
      body: 'Changing text, swapping photos and fixing links yourself is unlimited and free — on ' + PLAN.name + '. Your free credits cover the first generation.',
    },
  }[paywallReason]

  return (
    /* h-dvh, not h-screen. h-screen is 100vh, which on iPhone Safari counts
       the strip behind the browser's own bottom bar: the layout was taller
       than the visible screen, so the bottom of the chat — the box you type
       in — sat underneath Safari's toolbar. h-dvh follows the part of the
       screen you can actually see, and shrinks or grows as the browser bars
       do. On desktop the two are identical. */
    <div className="h-dvh flex flex-col bg-white">
      <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={handleImagePicked} />
      {/* Top bar — the controls do not fit across a phone, so the whole row
          wraps and every label collapses to its icon below `sm`. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 sm:px-4 py-2.5 sm:py-3 border-b border-gray-100">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <Link href="/dashboard" className="text-gray-400 hover:text-gray-600 text-sm flex-shrink-0">&#8592;</Link>
          <Link href="/" className="font-semibold text-sm text-gray-900 tracking-tight flex-shrink-0">Creapp</Link>
          <span className="text-xs text-gray-400 truncate max-w-[110px] sm:max-w-none">/ {projectName}</span>
          {publishedUrl && (
            <a href={publishedUrl} target="_blank" rel="noopener noreferrer"
              className="text-xs text-emerald-700 bg-emerald-50 px-2 py-1 rounded-full hover:bg-emerald-100 flex-shrink-0">
              ● Live ↗
            </a>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-3">
          {!isAdmin && (
            <span className={`text-[11px] sm:text-xs px-2 py-1 rounded-full font-medium whitespace-nowrap ${credits > 200 ? 'bg-emerald-50 text-emerald-700' : credits > 0 ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>
              {credits}<span className="hidden sm:inline"> credits</span>
            </span>
          )}
          {isAdmin && <span className="text-xs bg-gray-900 text-white px-2 py-1 rounded-full">Admin</span>}
          {/* The "N sample photos" counter used to live here as its own button.
              It has moved into the amber hint strip below the toolbar (and into
              the editor's own Photos tab), so the toolbar can carry a single
              obvious action instead of four competing ones. */}

          {/* EDIT — the one prominent action.
              Editing text, photos and links is now FREE for everyone: it costs
              no credits (nothing is deducted until the AI "change it" chat, which
              still guards separately) and only Publish stays paid. So
              this is the single filled, gently-pulsing button in the bar. Making
              it loud is safe precisely because a free user cannot do anything
              risky with it — they can learn the platform, but not ship. */}
          {pages.length > 0 && !editingText && (
            <button onClick={() => openEditor('text')}
              title="Edit text, photos and links yourself — free, no credits"
              className="hidden md:flex edit-cta-pulse px-4 py-1.5 rounded-lg text-xs font-semibold items-center gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700">
              <span>&#9998;</span> Edit text, photos &amp; links</button>
          )}
          {/* PUBLISH — the one control that never leaves the screen.
              It used to be hidden while editing (`!editingText`) and, on a
              phone, it lived in the second row, which the editor replaces
              with Cancel/Save. So someone who opened the editor, worked for
              ten minutes and looked up for the way to go live found nothing.
              It now sits in the top row at every width and in every mode, the
              way site builders put Publish in the top corner, and the click
              saves any open edit first. */}
          {canPublish && (
            <button onClick={handlePublishClick} disabled={savingText}
              title={isPaid ? 'Put this site online' : `Publishing comes with ${PLAN.name}`}
              className={`flex px-3 sm:px-4 py-1.5 rounded-lg text-xs font-semibold items-center gap-1.5 disabled:opacity-50 ${
                isPaid ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
              }`}>
              <span>{isPaid ? '\u25B2' : '\uD83D\uDD12'}</span> {savingText ? 'Saving…' : (publishedUrl ? 'Republish' : 'Publish')}</button>
          )}
          {/* DOWNLOAD ZIP — removed from the bar on purpose, not deleted.
              The button used to sit here. The machinery behind it is still
              intact and untouched (downloadZip() below, canDownload, the
              'download' paywall copy, and jszip in package.json), so putting
              it back is a matter of restoring this one block. Nothing else
              in the app calls downloadZip(), which is why the button is the
              only thing that had to go. */}
        </div>
      </div>

      {/* Save failures used to be invisible until the project was reopened
          and turned out to be empty. */}
      {saveError && (
        <div className="px-3 sm:px-4 py-2 bg-amber-50 border-b border-amber-200 flex items-start gap-2">
          <span className="text-amber-600 text-sm leading-tight">&#9888;</span>
          <p className="text-xs text-amber-800 leading-snug flex-1">
            <strong>Couldn&apos;t reach the server to save just now.</strong> This is usually a brief
            connection hiccup — it retries on its own, and your next edit will save. If it keeps
            happening, check your connection.
            {saveRetrying ? ' Retrying…' : ''}
          </p>
          <button
            onClick={retryLastSave}
            disabled={saveRetrying}
            className="text-xs font-semibold text-amber-800 underline whitespace-nowrap disabled:opacity-50">
            {saveRetrying ? 'Saving…' : 'Try now'}
          </button>
        </div>
      )}

      {/* MOBILE ACTION BAR
          On a phone the toolbar buttons collapse to bare icons, so nothing
          told a first-time user that the site could be edited at all. This
          spells it out in words, only on small screens. Edit is free for
          everyone; only Publish stays gated. */}
      {pages.length > 0 && !editingText && (
        <div className="md:hidden flex items-stretch gap-2 px-3 py-2 border-b border-gray-100 bg-white">
          <button
            onClick={() => openEditor('text')}
            className="edit-cta-pulse flex-1 rounded-lg py-2.5 px-3 text-xs font-semibold flex items-center justify-center gap-1.5 bg-indigo-600 text-white">
            <span>&#9998;</span>
            Edit text, photos &amp; links
          </button>
          {/* Publish used to sit here as well. It has moved up into the top
              row, which stays on screen in every mode — two Publish buttons
              on one phone screen would only make people wonder whether they
              do different things. */}
        </div>
      )}

      {/* Back from Stripe. The dashboard used to say this; buyers who came
          here to publish never saw the dashboard any more. */}
      {payNote && (
        <div className="px-3 sm:px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center gap-2">
          <span className="text-emerald-700 text-xs">&#10003;</span>
          <p className="text-xs text-emerald-800 flex-1">{payNote}</p>
          <button onClick={() => setPayNote('')} aria-label="Dismiss"
            className="text-emerald-700 text-xs font-semibold px-1">&times;</button>
        </div>
      )}

      {/* Saved — and now what? Someone who has just finished tidying their
          text is as close to ready as they will ever be, and the editor used
          to close onto a screen with no next step on it. */}
      {justSaved && !editingText && (
        <button onClick={() => { setJustSaved(false); handlePublishClick() }}
          className="w-full text-left px-3 sm:px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center gap-2">
          <span className="text-emerald-700 text-xs">&#10003;</span>
          <span className="text-xs text-emerald-800 flex-1">
            <strong>Saved.</strong> Ready to go live?
          </span>
          <span className="text-emerald-700 text-xs font-semibold">
            {publishedUrl ? 'Republish' : 'Publish'} &rsaquo;
          </span>
        </button>
      )}

      {/* Stand-in photo strip. This now carries the sample count on ALL
          breakpoints (the desktop toolbar button that used to show it is gone).
          Opening the editor straight onto the photo checklist. */}
      {pages.length > 0 && !editingText && siteSampleCount > 0 && (
        <button onClick={startPhotoChecklist}
          className="w-full text-left px-3 sm:px-4 py-2 bg-amber-50 border-b border-amber-200 flex items-center gap-2">
          <span className="text-sm">&#128247;</span>
          <span className="text-xs text-amber-900 flex-1">
            {siteSampleCount} photo{siteSampleCount === 1 ? ' is a' : 's are'} stand-in{siteSampleCount === 1 ? '' : 's'} — tap to swap in your own, free
          </span>
          <span className="text-amber-700 text-xs font-semibold">Change &rsaquo;</span>
        </button>
      )}
      {pages.length > 0 && !editingText && siteSampleCount === 0 && (
        <div className="w-full px-3 sm:px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center gap-2">
          <span className="text-emerald-700 text-xs">&#10003;</span>
          <span className="text-xs text-emerald-700">Every photo on the site is yours now.</span>
        </div>
      )}

      <div className="flex-1 relative overflow-hidden">
        {/* PREVIEW */}
        {buildPhase !== 'picking-style' && buildPhase !== 'intake' && (
          <div className="absolute inset-0 bg-gray-50 flex flex-col">
            {pages.length > 1 && !editingText && (
              <div className="flex items-center gap-1 px-4 pt-3 pb-1 bg-gray-50">
                {pages.map((page, i) => (
                  <button key={page.filename} onClick={() => setActivePageIndex(i)} className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${i === activePageIndex ? 'bg-white text-gray-900 shadow-sm border border-gray-200' : 'text-gray-500 hover:text-gray-700 hover:bg-white/60'}`}>{page.name}</button>
                ))}
              </div>
            )}
            {editingText && (
              <div className="px-4 pt-3 pb-1 bg-gray-50 space-y-2">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-3 min-w-0">
                    {/* Text and photos want opposite things from the same pixels
                        (a hero photo sits under its own headline), so they get
                        separate modes rather than fighting over one click. */}
                    <div className="flex items-center bg-white border border-gray-200 rounded-lg p-0.5 flex-shrink-0">
                      <button onClick={() => switchEditMode('text')} disabled={savingText}
                        className={`px-3 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50 ${
                          editMode === 'text' ? 'bg-indigo-600 text-white' : 'text-gray-600 hover:bg-gray-50'
                        }`}>
                        <span>&#9998;</span> Text
                      </button>
                      <button onClick={() => switchEditMode('photos')} disabled={savingText}
                        className={`px-3 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50 ${
                          editMode === 'photos' ? 'bg-indigo-600 text-white' : 'text-gray-600 hover:bg-gray-50'
                        }`}>
                        <span>&#128247;</span> Photos
                        {draftSampleIndices.length > 0 && (
                          <span className={`ml-0.5 px-1.5 py-px rounded-full text-[10px] font-bold ${
                            editMode === 'photos' ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-800'
                          }`}>{draftSampleIndices.length}</span>
                        )}
                      </button>
                      <button onClick={() => switchEditMode('links')} disabled={savingText}
                        className={`px-3 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50 ${
                          editMode === 'links' ? 'bg-indigo-600 text-white' : 'text-gray-600 hover:bg-gray-50'
                        }`}>
                        <span>&#128279;</span> Links
                        {draftDeadLinks.length > 0 && (
                          <span className={`ml-0.5 px-1.5 py-px rounded-full text-[10px] font-bold ${
                            editMode === 'links' ? 'bg-white/25 text-white' : 'bg-red-100 text-red-700'
                          }`}>{draftDeadLinks.length}</span>
                        )}
                      </button>
                    </div>
                    <p className="text-xs text-gray-500 truncate">
                      <span className="font-medium text-gray-700">{pages[activePageIndex]?.name}</span>
                      {' · '}
                      {editMode === 'text'
                        ? 'Click any words to change them. Free — no credits.'
                        : editMode === 'photos'
                          ? 'Click any photo to swap in your own. Free — no credits.'
                          : 'Click any link or button to change where it goes. Free — no credits.'}
                    </p>
                  </div>
                  <div className="flex gap-2 flex-shrink-0 items-center">
                    {uploadingImage && <span className="text-xs text-gray-400">Uploading photo…</span>}
                    <button onClick={closeEditor} disabled={savingText} className="px-3 py-1.5 text-xs rounded-lg border border-gray-200 bg-white hover:bg-gray-50 disabled:opacity-50">Cancel</button>
                    <button onClick={saveTextEdits} disabled={savingText} className="px-3 py-1.5 text-xs rounded-lg bg-gray-900 text-white hover:bg-gray-800 disabled:opacity-50">{savingText ? 'Saving…' : 'Save changes'}</button>
                  </div>
                </div>

                {/* The checklist: how many photos are still stand-ins, and a
                    one-click way to go find the next one. */}
                {editMode === 'photos' && (
                  <div className={`flex items-center justify-between gap-3 flex-wrap rounded-lg border px-3 py-2 ${
                    draftSampleIndices.length > 0 ? 'bg-amber-50 border-amber-200' : 'bg-emerald-50 border-emerald-200'
                  }`}>
                    <p className={`text-xs ${draftSampleIndices.length > 0 ? 'text-amber-800' : 'text-emerald-800'}`}>
                      {draftSampleIndices.length > 0 ? (
                        <>
                          <span className="font-semibold">{samplePhotoLabel(draftSampleIndices.length)}</span> left on this page — they came with the design, not from you.
                          {samplesElsewhere > 0 && <span className="text-amber-600"> ({samplesElsewhere} more on other pages.)</span>}
                        </>
                      ) : (
                        <>
                          <span className="font-semibold">&#10003; Every photo on this page is yours.</span>
                          {samplesElsewhere > 0 && <span className="text-emerald-700"> {samplePhotoLabel(samplesElsewhere)} still to go on other pages — save, switch page, and open Photos there.</span>}
                        </>
                      )}
                    </p>
                    {draftSampleIndices.length > 0 && (
                      <button onClick={jumpToNextSample}
                        className="px-3 py-1 text-xs font-medium rounded-lg bg-amber-500 text-white hover:bg-amber-600 flex-shrink-0">
                        Go to next &rarr;
                      </button>
                    )}
                  </div>
                )}

                {/* Same checklist shape for links that go nowhere. */}
                {editMode === 'links' && (
                  <div className={`flex items-center justify-between gap-3 flex-wrap rounded-lg border px-3 py-2 ${
                    draftDeadLinks.length > 0 ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-200'
                  }`}>
                    <p className={`text-xs ${draftDeadLinks.length > 0 ? 'text-red-800' : 'text-emerald-800'}`}>
                      {draftDeadLinks.length > 0 ? (
                        <>
                          <span className="font-semibold">{draftDeadLinks.length} link{draftDeadLinks.length === 1 ? '' : 's'} {draftDeadLinks.length === 1 ? 'leads' : 'lead'} nowhere</span> — outlined in red. Click one to point it somewhere real.
                        </>
                      ) : (
                        <span className="font-semibold">&#10003; Every link on this page goes somewhere.</span>
                      )}
                    </p>
                    {draftDeadLinks.length > 0 && (
                      <button onClick={jumpToNextDeadLink}
                        className="px-3 py-1 text-xs font-medium rounded-lg bg-red-500 text-white hover:bg-red-600 flex-shrink-0">
                        Go to next &rarr;
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {/* Extra room at the bottom on a phone while the chat is closed:
                its bar is welded to the screen edge and would otherwise cover
                the last strip of the site. */}
            <div className={`flex-1 p-4 relative ${chatOpen ? '' : 'pb-20 md:pb-4'}`}>
              {linkNotice && (
                <div className="absolute top-6 left-1/2 -translate-x-1/2 z-30 max-w-[90%] bg-gray-900 text-white text-xs px-3 py-2 rounded-lg shadow-lg text-center">
                  {linkNotice}
                </div>
              )}
              {activeHtml ? (
                editingText
                  ? <iframe ref={editIframeRef} key={`edit-${activePageIndex}-${editMode}`} srcDoc={editableActiveHtml}
                      onLoad={(e) => onEditFrameLoad(e.currentTarget)}
                      className="w-full h-full bg-white rounded-xl border-2 border-indigo-300 shadow-sm" />
                  : <iframe key={`${activePageIndex}-${pages.length}`} srcDoc={makeLinksTestable(activeHtml)} className="w-full h-full bg-white rounded-xl border border-gray-200 shadow-sm" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" />
              )
              : (
                  /* The old empty state was a line of text centred in the FULL
                     container height. On a phone that put it at ~50% — exactly
                     where the chat sheet's top edge sits — so it was hidden and
                     all you saw was the "Chat" tab floating mid-screen.

                     Now it is a light grey panel sized to the visible area
                     above the sheet (small gap at the top), with the label
                     pulsing so it reads as "loading" rather than "broken". */
                  <div className="w-full h-full flex items-start md:items-center justify-center pt-4 md:pt-0">
                    <div className={`w-full rounded-xl bg-white border border-gray-200 flex flex-col items-center justify-center gap-3.5 md:h-full ${
                      chatOpen && !chatLocked ? 'h-[40%]' : 'h-full'
                    }`}>
                      {recoverPrompt ? (
                        /* The saved site was lost to a failed save. Offer a way
                           back rather than a placeholder that pulses forever. */
                        <>
                          <span className="text-2xl" aria-hidden="true">&#128260;</span>
                          <p className="text-gray-700 text-sm sm:text-base font-medium text-center px-6 max-w-sm">
                            Your last build didn&apos;t finish
                          </p>
                          <p className="text-gray-400 text-xs text-center px-6 max-w-sm -mt-1">
                            Your original request is safe. Rebuild it now:
                          </p>
                          <button
                            onClick={() => { const p = recoverPrompt; setRecoverPrompt(''); fetchStyles(p, messages) }}
                            className="mt-1 px-5 py-2.5 rounded-lg text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700">
                            Rebuild my site
                          </button>
                        </>
                      ) : failure && !loading ? (
                        /* Something stopped the build: say what, with the way past it. */
                        <div className="w-full max-w-sm px-6">{renderFailure()}</div>
                      ) : !loading && ownMode && aiState.status !== 'connected' ? (
                        /* Own AI chosen but not connected: connecting is the next step. */
                        <div className="w-full max-w-sm px-6 text-center">
                          <p className="text-gray-700 text-sm font-medium mb-1">Connect your AI to build this site</p>
                          <p className="text-gray-400 text-xs mb-3">It is built on your own AI account, with no Creapp credits.</p>
                          <div className="flex justify-center text-xs">{renderAccountChoices()}</div>
                        </div>
                      ) : !loading && buildPhase === 'idle' && messages.some(m => m.role === 'user') && (ownMode || isAdmin || credits >= PAGE_COST) ? (
                        /* Nothing running, a request waiting: say so, don't pulse. */
                        <button onClick={() => runAction({ kind: 'styles' })}
                          className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-gray-900 text-white hover:bg-gray-800">
                          Start building
                        </button>
                      ) : (
                        <>
                          {loading && (
                            <div className="flex gap-1.5" aria-hidden="true">
                              <span className="w-2 h-2 rounded-full brand-dot animate-pulse" style={{ animationDelay: '0ms' }} />
                              <span className="w-2 h-2 rounded-full brand-dot animate-pulse" style={{ animationDelay: '200ms' }} />
                              <span className="w-2 h-2 rounded-full brand-dot animate-pulse" style={{ animationDelay: '400ms' }} />
                            </div>
                          )}
                          {/* Grey on grey was unreadable. This uses the homepage
                              palette, deepened enough to actually read on white.
                              It pulses only while something is actually running. */}
                          <p className={`brand-gradient-text text-base sm:text-lg font-semibold text-center px-4 ${loading ? 'animate-pulse' : ''}`}>
                            Your website will appear here
                          </p>
                          {loading && ownMode && ownProgress > 0 && (
                            <p className="text-xs text-gray-500">{ownProgress.toLocaleString()} characters written on your AI</p>
                          )}
                          {loading && ownMode && ownSlow && <div className="px-6 text-center">{renderSlowHint()}</div>}
                        </>
                      )}
                    </div>
                  </div>
                )}
            </div>
          </div>
        )}

        {/* STYLE PICKER
            This panel used to be a fixed 320px column pushed to the right by a
            flex spacer, with no z-index. The chat panel next to it is 360px
            wide and z-10, so on any phone the styles rendered *underneath* the
            chat, off-screen to the right — the user was told to pick a style
            and then shown nothing to pick. Now it fills the width below `md`
            and sits above the chat. */}
        {buildPhase === 'picking-style' && styleOptions.length > 0 && (
          <div className={`absolute inset-0 z-20 bg-gray-50 flex ${chatLocked ? '' : chatOpen ? 'md:left-[408px]' : 'md:left-12'}`}>
            <div className="hidden md:block flex-1" />
            <div className="w-full md:w-[320px] overflow-y-auto p-4 space-y-3 md:border-l border-gray-200 bg-white">
              <p className="text-sm font-medium text-gray-700 mb-2">Choose a style:</p>
              {styleOptions.map((style, i) => (
                <button key={i} onClick={() => onStylePicked(style)} className="w-full bg-gray-50 rounded-xl border border-gray-200 p-4 text-left hover:border-gray-400 hover:shadow-md transition-all group">
                  <div className="flex gap-2 mb-3">
                    {[style.primaryColor, style.secondaryColor, style.accentColor, style.backgroundColor].map((c, ci) => (
                      <div key={ci} className="w-7 h-7 rounded-full border border-gray-100" style={{ backgroundColor: c }} />
                    ))}
                  </div>
                  <p className="font-semibold text-sm text-gray-900 mb-0.5">{style.name}</p>
                  <p className="text-xs text-gray-500">{style.fontFamily} · {style.mood}</p>
                  <link rel="stylesheet" href={`https://fonts.googleapis.com/css2?family=${encodeURIComponent(style.fontFamily)}:wght@400;600&display=swap`} />
                  <p className="mt-2 text-base text-gray-700" style={{ fontFamily: `'${style.fontFamily}', sans-serif` }}>Aa Bb Cc 123</p>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* INTAKE — real details before the first build */}
        {buildPhase === 'intake' && (() => { const r = recipeFor(siteType); return (
          <div className={`absolute inset-0 z-20 bg-gray-50 flex ${chatLocked ? '' : chatOpen ? 'md:left-[408px]' : 'md:left-12'}`}>
            <div className="hidden md:block flex-1" />
            <div className="w-full md:w-[380px] overflow-y-auto p-4 sm:p-5 md:border-l border-gray-200 bg-white">
              {failure && !loading && <div className="mb-4">{renderFailure()}</div>}
              {ownMode && (
                <div className="mb-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 text-[11px] text-gray-600">
                  {aiState.status === 'connected'
                    ? <p>Building on your own AI: {answeringLabel()}</p>
                    : <><p className="mb-1.5">Connect your AI to build:</p>{renderAccountChoices()}</>}
                  {tensorPassNoPlan && <p className="mt-1.5 text-amber-700 leading-snug">{TENSORPASS_NO_PLAN_WARNING}</p>}
                </div>
              )}
              <p className="text-sm font-semibold text-gray-900">Make it real</p>
              <p className="text-xs text-gray-500 mt-1 mb-4">{r.intro} Anything you leave blank simply won&apos;t appear — nothing gets invented.</p>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Business / site name</label>
                  <input value={facts.businessName || ''} onChange={e => setFacts(p => ({ ...p, businessName: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-gray-400" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Email</label>
                  <input type="email" value={facts.email || ''} onChange={e => setFacts(p => ({ ...p, email: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-gray-400" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Phone</label>
                  <input type="tel" value={facts.phone || ''} onChange={e => setFacts(p => ({ ...p, phone: e.target.value }))}
                    placeholder="+39 333 123 4567"
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-gray-400" />
                  <label className="flex items-center gap-2 mt-1.5 text-xs text-gray-500">
                    <input type="checkbox" checked={!!facts.whatsapp} onChange={e => setFacts(p => ({ ...p, whatsapp: e.target.checked }))} />
                    This number has WhatsApp
                  </label>
                </div>
                {r.askAddress && (
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Address</label>
                    <input value={facts.address || ''} onChange={e => setFacts(p => ({ ...p, address: e.target.value }))}
                      className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-gray-400" />
                  </div>
                )}
                {r.askHours && (
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Opening hours</label>
                    <input value={facts.hours || ''} onChange={e => setFacts(p => ({ ...p, hours: e.target.value }))}
                      placeholder="Mon-Sat 12:00-23:00, Sun closed"
                      className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-gray-400" />
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">{r.offeringsLabel}</label>
                  <textarea value={facts.offerings || ''} onChange={e => setFacts(p => ({ ...p, offerings: e.target.value }))}
                    placeholder={r.offeringsPlaceholder} rows={5}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-gray-400 resize-none" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">{r.linksLabel}</label>
                  <textarea value={facts.links || ''} onChange={e => setFacts(p => ({ ...p, links: e.target.value }))}
                    placeholder={r.linksPlaceholder} rows={2}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-gray-400 resize-none" />
                </div>
              </div>
              {r.pageOptions.length > 0 && (
                <div className="mt-4 pt-4 border-t border-gray-100">
                  <p className="text-xs font-medium text-gray-600 mb-2">Pages to build</p>
                  <label className="flex items-center gap-2 text-xs text-gray-600 mb-2">
                    <input type="checkbox" checked={singlePage} onChange={e => setSinglePage(e.target.checked)} />
                    Single-page site (everything on one scrolling page)
                  </label>
                  {!singlePage && (
                    <div className="space-y-1.5">
                      <label className="flex items-center gap-2 text-xs text-gray-400"><input type="checkbox" checked disabled readOnly /> Home</label>
                      {r.pageOptions.map(o => (
                        <label key={o.filename} className="flex items-center gap-2 text-xs text-gray-600">
                          <input type="checkbox" checked={!!pageSel[o.filename]} onChange={e => setPageSel(ps => ({ ...ps, [o.filename]: e.target.checked }))} />
                          {o.name}
                        </label>
                      ))}
                    </div>
                  )}
                  <p className="text-[11px] text-gray-400 mt-2">{(() => { const n = singlePage ? 1 : 1 + r.pageOptions.filter(o => pageSel[o.filename]).length; return ownMode ? `${n} page${n === 1 ? '' : 's'} · built on your own AI, no credits used` : `${n} page${n === 1 ? '' : 's'} ≈ ${n * 100} credits${isAdmin ? '' : ` · you have ${credits}`}` })()}</p>
                </div>
              )}
              <button onClick={() => startBuild(false)} disabled={loading}
                className="btn-dark w-full py-2.5 rounded-xl text-sm font-medium mt-4 disabled:opacity-50">
                Build my site &rarr;
              </button>
              <button onClick={() => startBuild(true)} disabled={loading}
                className="w-full text-center text-xs text-gray-400 mt-2 hover:text-gray-600">
                Skip — I&apos;ll add details later
              </button>
              <div className="mt-4 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5">
                <p className="text-[11px] text-amber-800 leading-relaxed">
                  <span className="font-semibold">&#128247; About the photos:</span> your site is built with sample photos so you can see the real design straight away. They aren&apos;t yours — swap in your own anytime under <span className="font-medium">Edit site &rarr; Photos</span>. It&apos;s free and takes a few clicks.
                </p>
              </div>
              <p className="text-[11px] text-gray-400 mt-3 leading-relaxed">Your site gets a working contact form either way — messages arrive in your Creapp dashboard, free.</p>
            </div>
          </div>
        ) })()}

        {/* DONE overlay */}
        {chatLocked && (
          <div className="absolute top-3 left-3 z-10">
            <Link href="/dashboard" className="text-xs text-gray-500 hover:text-gray-700 bg-white px-3 py-2 rounded-lg border border-gray-200 shadow-sm">← Back to projects</Link>
          </div>
        )}

        {/* CHAT PANEL
            A 360px-wide column is the whole screen on a phone, so below `md`
            the chat is a panel that slides up from the bottom edge instead.
            Two states, and both of them say which half is which:
              open   — attached to the screen edges, rounded top corners, a
                       shadow thrown upward and a header naming it
              closed — a full-width bar along the bottom, which asks the
                       yes/no question while a page is waiting for approval */}
        {!chatLocked && (
          <div className={`absolute z-10 flex flex-col transition-all duration-200
              left-0 right-0 bottom-0 ${chatOpen ? 'h-[55%]' : 'h-auto'}
              md:left-3 md:right-auto md:top-3 md:bottom-3 md:h-auto ${chatOpen ? 'md:w-[360px]' : 'md:w-0'}`}>
            {/* Desktop keeps its small chevron tab on the panel's edge. The
                phone's floating "Chat" tab is gone: it used to sit loose on
                top of the site with nothing tying it to the panel below, so
                it read as a word printed on the page. Everything the phone
                needs now lives inside the panel or on the bar below. */}
            <button onClick={() => setChatOpen(!chatOpen)}
              aria-label={chatOpen ? 'Hide chat' : 'Show chat'}
              className="hidden md:flex absolute -right-8 top-2 h-7 w-7
                bg-white border border-gray-200 rounded-r-lg
                items-center justify-center text-xs font-medium text-gray-600 hover:text-gray-900 shadow-sm z-20">
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <path d={chatOpen ? 'M7 2L3 5l4 3' : 'M3 2l4 3-4 3'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            {/* CLOSED, ON A PHONE — a full-width bar welded to the bottom of
                the screen. While a fresh page is waiting for a yes or no, the
                bar asks that question instead, so the site can be looked at
                whole rather than through the top half of the screen. */}
            {!chatOpen && (
              <div className="md:hidden bg-white border-t border-gray-200 shadow-[0_-6px_24px_rgba(0,0,0,0.13)]">
                {buildPhase === 'reviewing' && showApprovalButtons && !loading ? (
                  <div className="px-3 pt-3 pb-3">
                    <p className="text-xs text-gray-600 text-center mb-2">Do you like the design?</p>
                    <div className="flex gap-2">
                      <button onClick={approvePage}
                        className="flex-1 py-2.5 rounded-lg text-sm font-semibold bg-gray-900 text-white">Yes, looks good</button>
                      <button onClick={() => { setChatOpen(true); rejectPage() }}
                        className="flex-1 py-2.5 rounded-lg text-sm font-medium bg-white border border-gray-200 text-gray-700">No, change it</button>
                    </div>
                    <button onClick={() => setChatOpen(true)}
                      className="w-full text-center text-[11px] text-gray-400 mt-2">Open chat</button>
                  </div>
                ) : (
                  <button onClick={() => setChatOpen(true)}
                    aria-label="Show chat"
                    className="w-full flex items-center justify-center gap-2 py-3 text-sm font-medium text-gray-700">
                    <span aria-hidden="true">&#128172;</span>
                    Chat with AI
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className="rotate-180">
                      <path d="M2 3.5L5 6.5l3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                )}
              </div>
            )}

            {chatOpen && (
              /* OPEN — on a phone the panel meets the screen edges, with only
                 its top corners rounded and a shadow thrown upward, so the
                 split between "your site" above and "the chat" below is
                 something you can see. It used to float with a gap all round
                 and the same white card styling as the preview, which is why
                 the two read as one broken page. Desktop keeps its card. */
              <div className="flex-1 flex flex-col bg-white rounded-t-2xl border-t border-gray-200 shadow-[0_-6px_24px_rgba(0,0,0,0.16)]
                md:rounded-xl md:border md:border-gray-200 md:shadow-lg overflow-hidden">
                {/* The phone panel's own header: a grab bar to say "this slides",
                    a name to say what it is, and a way out. */}
                <button onClick={() => setChatOpen(false)}
                  aria-label="Hide chat"
                  className="md:hidden w-full flex flex-col items-center pt-2 pb-2 border-b border-gray-100 bg-white">
                  <span className="w-9 h-1 rounded-full bg-gray-300" aria-hidden="true" />
                  <span className="mt-1.5 flex items-center justify-between w-full px-3">
                    <span className="text-xs font-semibold text-gray-700 flex items-center gap-1.5">
                      <span aria-hidden="true">&#128172;</span> Chat with AI
                    </span>
                    <span className="text-[11px] text-gray-400 flex items-center gap-1">
                      Hide
                      <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                        <path d="M2 3.5L5 6.5l3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                  </span>
                </button>
                {/* WHICH AI BUILDS THIS SITE — Creapp's credits, or the visitor's
                    own AI account through TensorPass AI Connect. */}
                <div className="px-3 py-2 border-b border-gray-100 bg-gray-50">
                  <div className="flex items-center gap-1 text-[11px]">
                    <span className="text-gray-500 mr-1">Built with</span>
                    <button onClick={() => chooseAiSource('credits')} disabled={loading}
                      className={`px-2 py-1 rounded-md disabled:opacity-50 ${!ownMode ? 'bg-white border border-gray-200 text-gray-900 font-medium shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}>
                      Creapp credits
                    </button>
                    <button onClick={() => chooseAiSource('own')} disabled={loading}
                      className={`px-2 py-1 rounded-md disabled:opacity-50 ${ownMode ? 'bg-white border border-gray-200 text-gray-900 font-medium shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}>
                      My own AI
                    </button>
                  </div>
                  {ownMode && (
                    <div className="mt-1.5 text-[11px] text-gray-600 space-y-1.5">
                      {aiState.status === 'connected' && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate"><span className="text-emerald-600">&#9679;</span> {answeringLabel()}</span>
                          <span className="flex items-center gap-2 flex-shrink-0">
                            <button onClick={() => setShowAccountChoices(v => !v)} className="text-gray-500 hover:text-gray-800">
                              {showAccountChoices ? 'Close' : 'Change'}
                            </button>
                            <button onClick={() => { aiClient?.disconnect().catch(() => {}) }} className="text-gray-400 hover:text-gray-700">Disconnect</button>
                          </span>
                        </div>
                      )}
                      {otherSource && (
                        <button onClick={() => aiClient?.answerWith(otherSource === 'wallet' ? 'wallet' : 'web')}
                          className="underline underline-offset-2 text-gray-600 hover:text-gray-900">
                          Answer with {otherSource === 'wallet' ? 'AI Wallet' : `your ${WEB_ACCOUNT_NAMES[otherSource]} account`} instead
                        </button>
                      )}
                      {(aiState.status !== 'connected' || showAccountChoices) && renderAccountChoices()}
                      {aiState.status === 'error' && <p className="text-red-600">{aiState.message}</p>}
                      {tensorPassNoPlan && <p className="text-amber-700 leading-snug">{TENSORPASS_NO_PLAN_WARNING}</p>}
                      <p className="text-gray-400 leading-snug">Runs on your own AI account through TensorPass AI Connect. No Creapp credits are used.</p>
                    </div>
                  )}
                </div>
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {messages.length === 0 && (
                    <div className="text-center pt-16">
                      <p className="text-gray-400 text-sm">Describe the website you want to build</p>
                      <p className="text-gray-300 text-xs mt-2">e.g. &quot;A pizzeria in Naples with menu and WhatsApp reservations&quot;</p>
                    </div>
                  )}
                  {messages.map((m, i) => (
                    <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start gap-2'}`}>
                      {m.role === 'assistant' && <div className="w-5 h-5 rounded-full bg-gray-900 flex-shrink-0 mt-1" />}
                      <div className={`max-w-[240px] px-3 py-2 text-sm leading-relaxed whitespace-pre-line ${m.role === 'user' ? 'bg-gray-100 text-gray-900 rounded-2xl rounded-br-sm' : 'bg-gray-50 text-gray-800 rounded-2xl rounded-bl-sm'}`}>{m.content}</div>
                    </div>
                  ))}
                  {loading && (
                    <div className="flex gap-2 items-start">
                      <div className="w-5 h-5 rounded-full bg-gray-900 flex-shrink-0" />
                      <div className="bg-gray-50 rounded-2xl rounded-bl-sm px-3 py-2 text-sm text-gray-400">
                        {buildPhase === 'building' && countdown > 0 ? (
                          <span>⏱ {formatTime(countdown)}</span>
                        ) : buildPhase === 'building' && countdown === 0 ? (
                          <span>{OVERTIME_MESSAGES[overtimeIndex % OVERTIME_MESSAGES.length]}</span>
                        ) : (
                          <span>{progressMessage || 'Working...'}</span>
                        )}
                        {/* Last chance to set expectations before the page appears. */}
                        {buildPhase === 'building' && (
                          <span className="block mt-1 text-[11px] text-amber-600 leading-snug">
                            📷 Adding sample photos you&apos;ll swap for your own later
                          </span>
                        )}
                        {ownMode && ownProgress > 0 && (
                          <span className="block mt-1 text-[11px] text-gray-500">{ownProgress.toLocaleString()} characters written on your AI</span>
                        )}
                        {ownMode && ownSlow && <span className="block mt-1">{renderSlowHint()}</span>}
                      </div>
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </div>
                <div className="border-t border-gray-100">
                  {failure && !loading && pages.length > 0 && (
                    <div className="px-4 pt-3">{renderFailure()}</div>
                  )}
                  {buildPhase === 'reviewing' && showApprovalButtons && !loading && (
                    <div className="px-4 pt-3 flex gap-2">
                      <button onClick={approvePage} className="px-4 py-2 text-xs font-medium bg-gray-900 text-white rounded-lg hover:bg-gray-800">Yes, looks good</button>
                      <button onClick={rejectPage} className="px-4 py-2 text-xs font-medium bg-white border border-gray-200 rounded-lg hover:bg-gray-50">No, change it</button>
                    </div>
                  )}
                  {buildPhase === 'planning' && !loading && (
                    <div className="px-4 pt-3 space-y-2">
                      <div className="flex flex-wrap gap-2">
                        {remainingPlanIndices.map(idx => (
                          <button key={idx} onClick={() => buildOnePage(idx)} className="px-3 py-1.5 text-xs font-medium bg-white border border-gray-200 rounded-lg hover:bg-gray-50 hover:border-gray-300">{plan!.pages[idx].name}</button>
                        ))}
                      </div>
                      <button onClick={buildAllRemaining} className="px-4 py-2 text-xs font-medium bg-gray-900 text-white rounded-lg hover:bg-gray-800">Create all at once</button>
                    </div>
                  )}
                  <div className="p-3">
                    <div className="flex items-center gap-2 border border-gray-200 rounded-xl px-3 py-2">
                      <input value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => e.key === 'Enter' && send()}
                        disabled={loading || buildPhase === 'picking-style' || buildPhase === 'intake' || buildPhase === 'planning'}
                        placeholder={buildPhase === 'reviewing' || buildPhase === 'done' ? 'Describe what to change...' : 'Describe your website...'}
                        className="flex-1 text-sm outline-none bg-transparent placeholder:text-gray-400 disabled:opacity-40" />
                      <button onClick={send} disabled={!input.trim() || loading} className="btn-dark w-7 h-7 rounded-full flex items-center justify-center disabled:opacity-40">
                        <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M6 10V2M6 2L3 5M6 2l3 3" stroke="white" strokeWidth="1.5" strokeLinecap="round" /></svg>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* LINK DESTINATION PICKER */}
        {linkPicker && (
          <div className="absolute inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}>
            <div className="bg-white rounded-2xl max-w-md w-full mx-4 sm:mx-6 p-5 sm:p-7 shadow-2xl max-h-[85vh] overflow-y-auto">
              <h2 className="text-xl font-semibold text-gray-900 mb-1">Where should this go?</h2>
              <p className="text-sm text-gray-500 mb-5">
                Changing the destination of <span className="font-medium text-gray-700">&ldquo;{linkPicker.text}&rdquo;</span>
              </p>

              <div className="flex flex-wrap gap-1.5 mb-4">
                {LINK_KIND_LABELS.map(({ kind, label }) => (
                  <button key={kind}
                    onClick={() => setLinkPicker(lp => lp && { ...lp, kind, value: kind === lp.kind ? lp.value : '' })}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                      linkPicker.kind === kind ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400'
                    }`}>{label}</button>
                ))}
              </div>

              {linkPicker.kind === 'page' && (
                <select value={linkPicker.value}
                  onChange={e => setLinkPicker(lp => lp && { ...lp, value: e.target.value })}
                  className="w-full px-3 py-2.5 text-sm border border-gray-200 rounded-xl outline-none focus:border-gray-400 bg-white">
                  <option value="">Choose a page…</option>
                  {pages.map(p => <option key={p.filename} value={p.filename}>{p.name}</option>)}
                </select>
              )}

              {linkPicker.kind === 'anchor' && (
                anchorIds.length > 0 ? (
                  <select value={linkPicker.value}
                    onChange={e => setLinkPicker(lp => lp && { ...lp, value: e.target.value })}
                    className="w-full px-3 py-2.5 text-sm border border-gray-200 rounded-xl outline-none focus:border-gray-400 bg-white">
                    <option value="">Choose a section on this page…</option>
                    {anchorIds.map(id => <option key={id} value={id}>#{id}</option>)}
                  </select>
                ) : (
                  <p className="text-xs text-gray-500 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2.5">
                    This page has no named sections to jump to. Pick another destination, or ask me in chat to add section anchors.
                  </p>
                )
              )}

              {linkPicker.kind !== 'page' && linkPicker.kind !== 'anchor' && (
                <input
                  value={linkPicker.value}
                  onChange={e => setLinkPicker(lp => lp && { ...lp, value: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Enter') saveLinkPicker() }}
                  autoFocus
                  placeholder={
                    linkPicker.kind === 'url' ? 'instagram.com/yourbusiness'
                      : linkPicker.kind === 'email' ? 'hello@yourbusiness.com'
                      : linkPicker.kind === 'phone' ? '+39 333 123 4567'
                      : '+39 333 123 4567'
                  }
                  className="w-full px-3 py-2.5 text-sm border border-gray-200 rounded-xl outline-none focus:border-gray-400" />
              )}

              {linkPicker.kind === 'whatsapp' && (
                <p className="text-[11px] text-gray-400 mt-2">Include the country code — spaces and dashes are fine, we&apos;ll clean them up.</p>
              )}

              <div className="mt-4 rounded-xl bg-gray-50 border border-gray-200 px-3 py-2.5">
                <p className="text-[11px] text-gray-500 mb-0.5">This link will open:</p>
                <p className="text-xs text-gray-800 font-medium break-all">
                  {buildHref(linkPicker.kind, linkPicker.value)
                    ? describeHref(buildHref(linkPicker.kind, linkPicker.value), pageNameByFile)
                    : <span className="text-gray-400 font-normal">Nothing yet — fill in the field above.</span>}
                </p>
              </div>

              <div className="flex gap-2 mt-5">
                <button onClick={closeLinkPicker}
                  className="flex-1 py-2.5 rounded-xl text-sm border border-gray-200 text-gray-700 hover:bg-gray-50">Cancel</button>
                <button onClick={saveLinkPicker} disabled={!buildHref(linkPicker.kind, linkPicker.value)}
                  className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-gray-900 text-white hover:bg-gray-800 disabled:opacity-40">Set destination</button>
              </div>
              <p className="text-[11px] text-gray-400 mt-3">Nothing is saved until you hit &ldquo;Save changes&rdquo; in the toolbar.</p>
            </div>
          </div>
        )}

        {/* PUBLISH MODAL */}
        {publishOpen && (
          <div className="absolute inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}>
            <div className="bg-white rounded-2xl max-w-md w-full mx-4 sm:mx-6 p-6 sm:p-8 shadow-2xl max-h-[90vh] overflow-y-auto">
              <h2 className="text-xl font-semibold text-gray-900 mb-1">{publishedUrl ? 'Update your live site' : 'Publish your site'}</h2>
              <p className="text-sm text-gray-500 mb-6">Your site goes online instantly, for free, at the address below.</p>
              <label className="block text-xs font-medium text-gray-600 mb-1.5">Web address</label>
              <div className="flex items-center border border-gray-200 rounded-xl overflow-hidden focus-within:border-gray-400">
                <input value={publishSlug}
                  onChange={e => { setPublishSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '')); setPublishError('') }}
                  placeholder="my-site"
                  className="flex-1 px-3 py-2.5 text-sm outline-none bg-transparent" />
                <span className="px-3 py-2.5 text-sm text-gray-400 bg-gray-50 border-l border-gray-200">.{SITES_DOMAIN}</span>
              </div>
              {lintFindings.length > 0 && (
                <div className="mt-3 bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <p className="text-xs font-medium text-amber-800 mb-1.5">Worth a look before going live:</p>
                  <ul className="space-y-1">
                    {lintFindings.map(f => (
                      <li key={f.kind} className="text-[11px] text-amber-700 leading-snug">• {f.label}</li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-amber-600 mt-1.5">These are only suggestions — you can publish anyway.</p>
                </div>
              )}
              {publishError && <p className="text-xs text-red-600 mt-2">{publishError}</p>}
              {publishedUrl && !publishError && (
                <p className="text-xs text-gray-400 mt-2">Currently live at {publishedUrl.replace(/^https?:\/\//, '')}. Publishing updates the live site with your latest changes.</p>
              )}
              {publishedUrl && <CustomDomain projectId={projectId} />}
              <div className="flex gap-2 mt-6">
                <button onClick={() => setPublishOpen(false)} disabled={publishBusy}
                  className="flex-1 py-2.5 rounded-xl text-sm border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
                <button onClick={publishSite} disabled={publishBusy || !publishSlug.trim()}
                  className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">
                  {publishBusy ? 'Publishing…' : (publishedUrl ? 'Update live site' : 'Publish')}
                </button>
              </div>
              {publishPathUrl && (
                <p className="text-[11px] text-gray-400 mt-4">Backup link (works even while DNS is settling): <a className="underline" href={publishPathUrl} target="_blank" rel="noopener noreferrer">{publishPathUrl}</a></p>
              )}
            </div>
          </div>
        )}

        {/* PAYWALL MODAL */}
        {showPaywall && (
          <div className="absolute inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}>
            <div className="bg-white rounded-2xl max-w-md w-full mx-4 sm:mx-6 p-6 sm:p-8 shadow-2xl max-h-[90vh] overflow-y-auto">
              <div className="text-center mb-6">
                <h2 className="text-xl sm:text-2xl font-semibold text-gray-900 mb-2">{paywallCopy.title}</h2>
                <p className="text-gray-500 text-sm">{paywallCopy.body}</p>
              </div>

              <div className="rounded-xl border-2 border-gray-900 p-5 flex flex-col">
                <div className="flex items-baseline justify-between mb-1">
                  <h3 className="text-lg font-semibold text-gray-900">{PLAN.name}</h3>
                  <div><span className="text-2xl font-semibold text-gray-900">${PLAN.price}</span><span className="text-sm text-gray-400"> / mo</span></div>
                </div>
                <p className="text-xs text-gray-500 mb-4">{PLAN.tagline}</p>
                <ul className="space-y-2 mb-5">
                  {PLAN.features.map((f) => (
                    <li key={f} className="flex items-start gap-2 text-sm text-gray-600">
                      <svg className="w-4 h-4 text-gray-900 flex-shrink-0 mt-0.5" viewBox="0 0 16 16" fill="none"><path d="M3 8l3.5 3.5L13 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>{f}
                    </li>
                  ))}
                </ul>
                <button onClick={() => startCheckout(PLAN.key)} disabled={checkoutLoading !== null}
                  className="w-full py-2.5 rounded-xl text-sm font-medium bg-gray-900 text-white hover:bg-gray-800 disabled:opacity-50">
                  {checkoutLoading === PLAN.key ? 'Redirecting...' : `Get ${PLAN.name}`}
                </button>
              </div>

              {/* Top-ups only make sense to someone who already subscribes and
                  simply ran out this month — and, since the plan ended, they
                  are the only people the server will sell them to. */}
              {canBuyCredits(userPlan) && (
                <div className="mt-5">
                  <p className="text-xs font-medium text-gray-600 mb-2">Or add credits to this month</p>
                  <div className="grid grid-cols-3 gap-2">
                    {CREDIT_PACKS.map((pack) => (
                      <button key={pack.key} onClick={() => startCheckout(pack.key)} disabled={checkoutLoading !== null}
                        className="rounded-xl border border-gray-200 px-2 py-3 text-center hover:bg-gray-50 disabled:opacity-50">
                        <span className="block text-sm font-semibold text-gray-900">{pack.credits.toLocaleString()}</span>
                        <span className="block text-[11px] text-gray-400">${pack.price}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <p className="text-[11px] text-gray-400 text-center mt-4">100 credits = 1 page generated · 50 credits = 1 AI edit</p>
              <button onClick={() => setShowPaywall(false)} className="w-full text-center text-sm text-gray-400 mt-4 hover:text-gray-600">Maybe later</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
