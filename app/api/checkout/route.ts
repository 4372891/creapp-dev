import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import Stripe from 'stripe'
import { PLAN, packFor, canBuyCredits } from '@/lib/pricing'
import { getAuthedUser, getOrCreateSubscription } from '@/lib/serverAuth'

// Two kinds of purchase:
//   - the single subscription  → item = PLAN.key ('pro'), mode 'subscription'
//   - a one-off credit top-up  → item = a CREDIT_PACKS key, mode 'payment'
//
// Identity comes from the verified bearer token, never from the request body.
// This route used to read `userId` and `userEmail` straight out of the JSON,
// which was harmless while anyone could buy anything — but the credit packs
// are now gated on the buyer's plan, and a gate that reads its subject from
// the request it is meant to be guarding is not a gate at all: send a
// subscriber's id, get their plan, pass the check.
//
// `plan` is still accepted as an alias for `item` so older clients keep working.

export async function POST(req: NextRequest) {
  try {
    if (!process.env.STRIPE_SECRET_KEY) {
      return NextResponse.json({ error: 'Stripe is not configured yet. Please add STRIPE_SECRET_KEY to your environment variables.' }, { status: 500 })
    }

    const user = await getAuthedUser(req)
    if (!user) {
      return NextResponse.json({ error: 'Please sign in before checking out.' }, { status: 401 })
    }

    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

    const body = await req.json()
    const item: string = body.item || body.plan || ''
    const { returnUrl, successPath, cancelPath } = body as {
      returnUrl?: string; successPath?: string; cancelPath?: string
    }

    const origin = returnUrl || req.headers.get('origin') || ''

    // Where Stripe sends the buyer afterwards.
    //
    // Everyone used to land on /dashboard, which is the wrong door for the
    // person who paid *in order to publish*: they had to find their project
    // again and hunt for the button a second time. The project page now asks
    // to be sent back to itself, so publishing carries straight on.
    //
    // Both paths are optional and both are checked here rather than trusted:
    // they are pasted onto our own origin, so anything that could point at
    // another site (a scheme, a host, a backslash) is thrown away and the old
    // destinations are used instead. The pricing page sends neither and keeps
    // behaving exactly as before.
    const safePath = (p?: string): string => {
      if (typeof p !== 'string') return ''
      if (p.length > 200) return ''
      if (!p.startsWith('/') || p.startsWith('//')) return ''
      if (p.includes('\\') || p.includes(':')) return ''
      return p
    }
    const successBase = safePath(successPath)
    const cancelBase = safePath(cancelPath)
    // The path may already carry a query (…/project/abc?publish=1), so the
    // first extra parameter needs the right joiner.
    const join = (base: string) => (base.includes('?') ? '&' : '?')

    // ── The subscription ──
    if (item === PLAN.key || item === 'starter' /* legacy key */) {
      const priceId = process.env.NEXT_PUBLIC_STRIPE_PLAN_PRICE_ID || ''
      if (!priceId) {
        return NextResponse.json({ error: 'The subscription price is not configured. Please add NEXT_PUBLIC_STRIPE_PLAN_PRICE_ID.' }, { status: 500 })
      }
      // One id for this purchase, used in two places:
      //   1. the browser tag, as Google Ads `transaction_id`
      //   2. Stripe metadata, so a later server-to-server upload can send the
      //      SAME id and Google recognises the two reports as one sale.
      //
      // Not the Stripe session id: those run 64-66 characters and Google caps
      // transaction_id at 64, so long ones would be rejected. A UUID is 36.
      const orderId = randomUUID()

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer_email: user.email,
        // `kind` tells the webhook which branch to take.
        metadata: { userId: user.id, kind: 'subscription', plan: PLAN.key, orderId },
        subscription_data: { metadata: { userId: user.id, plan: PLAN.key, orderId } },
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: successBase
          ? `${origin}${successBase}${join(successBase)}upgraded=1&order_id=${orderId}`
          : `${origin}/dashboard?upgraded=1&order_id=${orderId}`,
        cancel_url: cancelBase ? `${origin}${cancelBase}` : `${origin}/pricing`,
      })
      return NextResponse.json({ url: session.url })
    }

    // ── A credit top-up ──
    const pack = packFor(item)
    if (pack) {
      // Subscribers only. The UI hides the packs from everyone else, but the
      // UI is not the rule — this is.
      const sub = await getOrCreateSubscription(user.id)
      if (!user.isAdmin && !canBuyCredits(sub.plan)) {
        return NextResponse.json(
          {
            error: 'plan_required',
            message: `Credit top-ups are part of ${PLAN.name}. Please start the plan first — it includes ${PLAN.monthlyCredits.toLocaleString()} credits a month.`,
          },
          { status: 403 }
        )
      }

      const PACK_PRICE_IDS: Record<string, string> = {
        credits_500: process.env.NEXT_PUBLIC_STRIPE_CREDITS_500_PRICE_ID || '',
        credits_1500: process.env.NEXT_PUBLIC_STRIPE_CREDITS_1500_PRICE_ID || '',
        credits_5000: process.env.NEXT_PUBLIC_STRIPE_CREDITS_5000_PRICE_ID || '',
      }
      const priceId = PACK_PRICE_IDS[pack.key]
      if (!priceId) {
        return NextResponse.json({ error: 'That credit pack is not configured yet. Please add its Stripe price ID.' }, { status: 500 })
      }
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer_email: user.email,
        metadata: { userId: user.id, kind: 'credits', pack: pack.key, credits: String(pack.credits) },
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: successBase
          ? `${origin}${successBase}${join(successBase)}credits=${pack.credits}`
          : `${origin}/dashboard?credits=${pack.credits}`,
        cancel_url: cancelBase ? `${origin}${cancelBase}` : `${origin}/pricing`,
      })
      return NextResponse.json({ url: session.url })
    }

    return NextResponse.json({ error: 'Unknown item' }, { status: 400 })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error('Checkout error:', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
