// Site-type recipes: the single source of truth for what each kind of site
// asks for at intake, which pages it may have, which calls-to-action are
// allowed, and which features must never be faked. Read by both the
// generation prompts (lib/claude.ts) and the intake UI (project page).
// Keep this file dependency-free — it is imported client- and server-side.

export type SiteType =
  | 'restaurant'
  | 'local-service'
  | 'portfolio'
  | 'catalog'
  | 'landing'
  | 'personal'

export const SITE_TYPE_LIST =
  '"restaurant", "local-service", "portfolio", "catalog", "landing", "personal"'

export interface SiteFacts {
  businessName?: string
  email?: string
  phone?: string
  whatsapp?: boolean
  address?: string
  hours?: string
  /** Free text, one item per line: menu dishes, services, products… */
  offerings?: string
  /** Free text, one per line: booking / payment / social links */
  links?: string
}

export interface Recipe {
  type: SiteType
  label: string
  /** One-liner shown at the top of the intake form. */
  intro: string
  offeringsLabel: string
  offeringsPlaceholder: string
  linksLabel: string
  linksPlaceholder: string
  askAddress: boolean
  askHours: boolean
  /** Injected into the planner prompt. */
  planGuidance: string
  /** Injected into the page-generation context. */
  allowedActions: string
  forbidden: string
  /** Optional pages the intake step offers (Home is always included). */
  pageOptions: { name: string; filename: string; default: boolean }[]
  singlePageDefault: boolean
}

export const RECIPES: Record<SiteType, Recipe> = {
  restaurant: {
    type: 'restaurant',
    label: 'Restaurant / café / bar',
    intro: 'These details go straight onto your site — your real menu, your real phone number.',
    offeringsLabel: 'Your menu',
    offeringsPlaceholder: 'One dish per line, price optional:\nMargherita Pizza — 12\nSpaghetti Carbonara — 14\nTiramisù — 7',
    linksLabel: 'Links (optional)',
    linksPlaceholder: 'Booking link, Instagram, Google Maps… one per line',
    askAddress: true,
    askHours: true,
    planGuidance:
      'This is a RESTAURANT site. Core pages: Home, Menu, About, Contact (Gallery optional). The Menu page shows the actual dishes and prices from the facts. Reservations happen via phone call, WhatsApp, an external booking link from the facts, or the contact form — pick based on what the facts provide.',
    allowedActions:
      'call the phone number, WhatsApp message, email, directions to the address, an external booking link from the facts, the contact/reservation form, links between pages',
    forbidden:
      'online ordering system, delivery integration, cart or checkout, table-management system, loyalty accounts',
    pageOptions: [
      { name: 'Menu', filename: 'menu.html', default: true },
      { name: 'About', filename: 'about.html', default: true },
      { name: 'Contact', filename: 'contact.html', default: true },
      { name: 'Gallery', filename: 'gallery.html', default: false },
      { name: 'Our Story', filename: 'story.html', default: false },
    ],
    singlePageDefault: false,
  },
  'local-service': {
    type: 'local-service',
    label: 'Local business / service',
    intro: 'Salon, studio, gym, clinic, tradesperson — these details make every button on your site work.',
    offeringsLabel: 'Your services & prices',
    offeringsPlaceholder: "One per line, price optional:\nWomen's haircut — 45\nColor & highlights — from 90\nBlow-dry — 25",
    linksLabel: 'Links (optional)',
    linksPlaceholder: 'Booking link (Calendly, Fresha…), Instagram… one per line',
    askAddress: true,
    askHours: true,
    planGuidance:
      'This is a LOCAL SERVICE business site. Core pages: Home, Services, About, Contact (Gallery optional). The Services page lists the actual services and prices from the facts. Appointments happen via phone, WhatsApp, an external booking link from the facts, or the contact form.',
    allowedActions:
      'call, WhatsApp message, email, directions to the address, an external booking link from the facts, the contact form, links between pages',
    forbidden:
      'live scheduling/calendar system built into the site, client accounts or logins, payment processing without a provided payment link',
    pageOptions: [
      { name: 'Services', filename: 'services.html', default: true },
      { name: 'About', filename: 'about.html', default: true },
      { name: 'Contact', filename: 'contact.html', default: true },
      { name: 'Gallery', filename: 'gallery.html', default: false },
      { name: 'Pricing', filename: 'pricing.html', default: false },
    ],
    singlePageDefault: false,
  },
  portfolio: {
    type: 'portfolio',
    label: 'Portfolio',
    intro: 'For photographers, designers, artists, makers — so people who love your work can actually reach you.',
    offeringsLabel: 'What you do (optional)',
    offeringsPlaceholder: 'Types of work, notable projects or clients — a few lines',
    linksLabel: 'Links (optional)',
    linksPlaceholder: 'Instagram, Behance, Dribbble, LinkedIn… one per line',
    askAddress: false,
    askHours: false,
    planGuidance:
      'This is a PORTFOLIO site. Core pages: Home, Work (or Gallery), About, Contact. Keep it image-forward and elegant. Inquiries happen via email or the contact form; social links only if provided in the facts.',
    allowedActions:
      'email, the contact form, social/profile links from the facts, links between pages',
    forbidden:
      'client login areas, image licensing checkout, e-commerce, booking systems unless a booking link is provided',
    pageOptions: [
      { name: 'Work', filename: 'work.html', default: true },
      { name: 'About', filename: 'about.html', default: true },
      { name: 'Contact', filename: 'contact.html', default: true },
    ],
    singlePageDefault: false,
  },
  catalog: {
    type: 'catalog',
    label: 'Products / small shop',
    intro: 'A clean catalog where every Order button really works — via payment link, WhatsApp, or email.',
    offeringsLabel: 'Your products',
    offeringsPlaceholder: 'One per line: name — price — payment/order link (optional)\nLeather tote bag — 120 — https://buy.stripe.com/xxx\nCanvas backpack — 85',
    linksLabel: 'Links (optional)',
    linksPlaceholder: 'Instagram, general payment page… one per line',
    askAddress: false,
    askHours: false,
    planGuidance:
      'This is a PRODUCT CATALOG site (no cart). Core pages: Home, Products, About, Contact. The Products page is a card grid built from the actual products in the facts. Each product buy/order action uses that product payment link when provided, otherwise an order via WhatsApp or email mentioning the product name, otherwise the contact form.',
    allowedActions:
      'a product own payment/order link from the facts, order via WhatsApp or email, the contact form, links between pages',
    forbidden:
      'shopping cart, checkout flow, customer accounts, inventory or stock displays, shipping calculators',
    pageOptions: [
      { name: 'Products', filename: 'products.html', default: true },
      { name: 'About', filename: 'about.html', default: false },
      { name: 'Contact', filename: 'contact.html', default: true },
    ],
    singlePageDefault: false,
  },
  landing: {
    type: 'landing',
    label: 'Landing page',
    intro: 'For a startup, app, product, or event — with a signup form that actually reaches you.',
    offeringsLabel: 'What you offer',
    offeringsPlaceholder: 'What it is, who it is for, 3-5 key features or benefits — a few lines',
    linksLabel: 'Links (optional)',
    linksPlaceholder: 'App Store / demo / docs / social links… one per line',
    askAddress: false,
    askHours: false,
    planGuidance:
      'This is a LANDING PAGE site: 1-3 pages maximum (Home, optionally About and Contact). The primary call-to-action is the signup/contact form or an external link from the facts (demo, app store). Focused, persuasive, no filler pages.',
    allowedActions:
      'the signup/contact form, email, external links from the facts (demo, app store, docs), anchors on the page',
    forbidden:
      'user registration/login, dashboards, payment or subscription flows without a provided payment link',
    pageOptions: [
      { name: 'About', filename: 'about.html', default: false },
      { name: 'Contact', filename: 'contact.html', default: false },
    ],
    singlePageDefault: true,
  },
  personal: {
    type: 'personal',
    label: 'Personal site',
    intro: 'Your corner of the internet — about you, your work, and how to reach you.',
    offeringsLabel: 'About you (optional)',
    offeringsPlaceholder: 'What you do, current role or projects, anything you want featured — a few lines',
    linksLabel: 'Links (optional)',
    linksPlaceholder: 'LinkedIn, GitHub, X, your CV… one per line',
    askAddress: false,
    askHours: false,
    planGuidance:
      'This is a PERSONAL site: 1-3 pages (Home, optionally About and Contact). Warm and simple. Contact via email or the contact form; link only the profiles provided in the facts.',
    allowedActions:
      'email, the contact form, profile/external links from the facts, links between pages',
    forbidden:
      'blog engines or CMS features, comments, newsletters without a provided signup destination (the contact form may act as the signup)',
    pageOptions: [
      { name: 'About', filename: 'about.html', default: false },
      { name: 'Contact', filename: 'contact.html', default: false },
    ],
    singlePageDefault: true,
  },
}

export function recipeFor(type: string | undefined | null): Recipe {
  if (type && type in RECIPES) return RECIPES[type as SiteType]
  return RECIPES.landing
}

/** Render the owner-provided facts as a prompt block. The honesty rules at
 *  the end are the heart of the "it actually works" guarantee. */
export function factsBlock(facts: SiteFacts | undefined | null): string {
  const f = facts || {}
  const lines: string[] = []
  if (f.businessName) lines.push(`- Business/site name: ${f.businessName}`)
  if (f.email) lines.push(`- Email: ${f.email}`)
  if (f.phone) lines.push(`- Phone: ${f.phone}${f.whatsapp ? ' (WhatsApp available on this number)' : ' (no WhatsApp — do not create WhatsApp links)'}`)
  if (f.address) lines.push(`- Address: ${f.address}`)
  if (f.hours) lines.push(`- Opening hours: ${f.hours}`)
  if (f.offerings) lines.push(`- Offerings (menu / services / products, exactly as the owner wrote them — use these items and prices, do not add or rename items):\n"""\n${f.offerings}\n"""`)
  if (f.links) lines.push(`- Owner-provided links (booking / payment / social):\n"""\n${f.links}\n"""`)

  if (lines.length === 0) {
    return `VERIFIED BUSINESS FACTS: none were provided.
- Do NOT invent any phone number, email address, street address, opening hours, prices, or social profiles.
- The contact form is the ONLY contact channel — build the site confidently around it.
- Write copy that works without specific factual claims (no made-up years in business, awards, or team names).`
  }

  return `VERIFIED BUSINESS FACTS (real data provided by the owner — use these exact values):
${lines.join('\n')}

HONESTY RULES:
- Use ONLY the details above. NEVER invent phone numbers, emails, addresses, opening hours, prices, or social profiles.
- If a detail is not listed above, that channel/section is omitted entirely — no placeholders like "123 Main Street" or "(555) 123-4567".
- WhatsApp buttons/links only if WhatsApp is marked available above.
- The contact form always works, so it is the safe default call-to-action when other channels are missing.`
}

/** Render the recipe's action policy for the generation prompts. */
export function recipeRulesBlock(type: string | undefined | null): string {
  const r = recipeFor(type)
  return `SITE TYPE: ${r.label}
ALLOWED CALLS-TO-ACTION on this site: ${r.allowedActions}.
DO NOT BUILD (cannot work on a static site): ${r.forbidden}.
If a request or page purpose implies something from the do-not-build list, build the closest WORKING alternative from the allowed actions instead — never a non-functional imitation.`
}
