// creapp.dev/llms.txt — a plain-text summary of Creapp for AI tools, in the
// llmstxt.org format: H1 name → blockquote summary → details → H2 link lists.
//
// Generated (not a static file in public/) so the prices always come from
// lib/pricing.ts and can never go stale. Customer sites get their own
// llms.txt from app/api/publish — middleware routes theirs there.
import { PLAN, FREE_CREDITS } from '@/lib/pricing'

const APP_URL = `https://${process.env.NEXT_PUBLIC_SITES_DOMAIN || 'creapp.dev'}`

export function GET() {
  const body = `# Creapp

> Creapp is an AI website builder, natively AEO/GEO optimized. Describe your business in plain words and get a simple website where every button works, built to be found in Google and understood by AI assistants. No coding needed.

- Builds websites for: restaurants, cafés and bars; local businesses and services; portfolios; product pages and small shops; landing pages; personal sites.
- Every published site includes: structured data (JSON-LD) built from the owner's real details, robots.txt, sitemap.xml, llms.txt, canonical tags and clean URLs.
- Creapp is built to use only the details the owner provides: no made-up phone numbers, addresses, opening hours or prices.
- Pricing: ${FREE_CREDITS} free credits to start, enough for a first page. ${PLAN.name} is $${PLAN.price}/month with ${PLAN.monthlyCredits.toLocaleString('en-US')} credits, publishing, working contact forms and custom domains.
- Contact: hello@creapp.dev

## Pages

- [Home](${APP_URL}/): Start a website by describing your business
- [AI visibility](${APP_URL}/ai-visibility): The principles of AI visibility and how every Creapp site follows them
- [Pricing](${APP_URL}/pricing): Free start and the ${PLAN.name} plan

## Optional

- [Terms of Service](${APP_URL}/terms)
`
  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=3600',
    },
  })
}
