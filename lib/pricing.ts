// ── One plan, plus credit top-ups ──
// Everything about money lives here so the pricing page, the in-app paywall,
// the checkout route and the Stripe webhook can never drift apart.
//
// Credit costs (enforced in app/api/*): 100 credits = 1 page generated,
// 50 credits = 1 AI edit. Editing text/photos/links by hand and publishing
// cost nothing.
//
// ── Credits belong to the plan ──
// Two rules, and they are two halves of the same idea:
//   1. Top-ups are for subscribers only  → canBuyCredits() below, enforced in
//      app/api/checkout before a Stripe session is ever created.
//   2. When the plan ends, the balance ends with it → the Stripe webhook
//      zeroes credits on cancellation, non-payment and pause.
// The 100 starter credits are the one exception: they are granted once, at
// signup, and are not re-granted after a plan lapses.

export const FREE_CREDITS = 100

/** What each AI action costs. Enforced in app/api/* and mirrored in the UI. */
export const PAGE_COST = 100
export const EDIT_COST = 50

export interface Plan {
  key: 'pro'
  name: string
  price: number
  monthlyCredits: number
  tagline: string
  features: string[]
}

export interface CreditPack {
  key: string
  credits: number
  price: number
}

/** One-off credit top-ups. Priced a little above the subscription rate so
 *  the monthly plan stays the better deal. */
export const CREDIT_PACKS: CreditPack[] = [
  { key: 'credits_500', credits: 500, price: 15 },
  { key: 'credits_1500', credits: 1500, price: 40 },
  { key: 'credits_5000', credits: 5000, price: 120 },
]

/** The only subscription. */
export const PLAN: Plan = {
  key: 'pro',
  name: 'Creapp Pro',
  price: 20,
  monthlyCredits: 1000,
  tagline: '1,000 credits every month',
  features: [
    '~10 pages generated, or ~20 AI edits, every month',
    'Publish to your own address (yoursite.creapp.dev)',
    'Edit text, photos and links yourself — free, unlimited',
    'Working contact forms — messages land in your dashboard',
    'Visitor counts for every published site',
    // "· Download as ZIP" was here until the download button was taken out
    // of the project toolbar. Nothing should be sold that a buyer cannot
    // find — put the words back the day the button comes back.
    'Unlimited projects',
    // Non-subscribers never see the top-up packs on the pricing page, so
    // this line is the only place a prospective buyer learns that running
    // out mid-month is solvable. The price is quoted from CREDIT_PACKS
    // rather than typed out, so it cannot drift.
    `Need more? Top up any time — ${CREDIT_PACKS[0].credits} extra credits for $${CREDIT_PACKS[0].price}`,
    // This used to read "available on request", from back when the DNS and
    // certificate work was still only a plan. It is built and self-serve now:
    // components/CustomDomain.tsx in the publish dialog, app/api/domain
    // talking to Vercel, and middleware.ts routing the customer's hostname.
    // It needs VERCEL_TOKEN and VERCEL_PROJECT_ID set in the environment —
    // without them /api/domain answers not_configured and the customer is
    // told domains are not set up, so please do not promise this on a
    // deployment where those are missing.
    //
    // Kept LAST for layout reasons: the dashboard upgrade modal renders
    // features.slice(0, 4), so anything inserted higher silently pushes a
    // feature out of that preview.
    'Connect your own domain (yoursite.com)',
  ],
}

export function packFor(key: string): CreditPack | undefined {
  return CREDIT_PACKS.find((p) => p.key === key)
}

/** A user counts as paying once their subscription row leaves the free plan. */
export function isPaidPlan(plan: string | null | undefined): boolean {
  return !!plan && plan !== 'free'
}

/** Credit top-ups are a subscriber benefit, not a way around the plan.
 *
 *  Selling credits to someone with no subscription would have made the plan
 *  optional — a free account could have bought 5,000 credits and generated
 *  fifty pages without ever subscribing. Top-ups now only add to an
 *  allowance that already exists.
 *
 *  This is the single source of truth for that rule: /api/checkout calls it
 *  before creating a Stripe session (that is the enforcement), and the
 *  pricing page, dashboard and in-app paywall call it to decide whether to
 *  offer the packs at all (that is only the presentation). */
export function canBuyCredits(plan: string | null | undefined): boolean {
  return isPaidPlan(plan)
}

// ── What a free account may do ──
// The free tier exists to let someone see one real page built from their own
// description. That is the whole of it: one page, look at it, decide. Starting
// another project, downloading the code, editing it or publishing it are all
// things the plan is for.

/** Free accounts may start a project only while they can still afford the page
 *  it would generate — so once the 100 starter credits are spent, no more. */
export function canCreateProject(plan: string | null | undefined, credits: number): boolean {
  return isPaidPlan(plan) || credits >= PAGE_COST
}

/** Downloading the ZIP hands over the finished site. Paid only.
 *
 *  PARKED, and already uncalled before that: the project page checks isPaid
 *  directly rather than going through here. Kept alongside the parked
 *  download button so the rule survives in one place. */
export function canDownloadZip(plan: string | null | undefined): boolean {
  return isPaidPlan(plan)
}

/** Human-readable estimate for a credit balance. */
export function creditsToPages(credits: number): number {
  return Math.floor(credits / 100)
}
