import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '@supabase/supabase-js'
import { PLAN, packFor, isPaidPlan } from '@/lib/pricing'

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!
)

/** Add credits to a user, creating the row if it does not exist yet.
 *  `newPlan` is only written when supplied, so a credit top-up never
 *  changes someone's plan. */
async function grantCredits(userId: string, amount: number, newPlan?: string, extra?: Record<string, unknown>) {
  const { data: existing } = await supabaseAdmin
    .from('subscriptions')
    .select('credits, plan')
    .eq('user_id', userId)
    .maybeSingle()

  await supabaseAdmin.from('subscriptions').upsert(
    {
      user_id: userId,
      plan: newPlan || existing?.plan || 'free',
      credits: (existing?.credits || 0) + amount,
      updated_at: new Date().toISOString(),
      ...(extra || {}),
    },
    { onConflict: 'user_id' }
  )
}

/** Subscription statuses that mean the plan is over.
 *
 *  Stripe's own guidance is to revoke access on `canceled` and `unpaid`, and
 *  to notify rather than revoke on `past_due` — a past_due subscription is
 *  still being retried, and Smart Retries routinely succeed on the second or
 *  third attempt days later. `past_due` is deliberately absent from this list
 *  for that reason: wiping someone's balance mid-dunning would punish them
 *  for a card that is about to go through.
 *
 *  `paused` is here because a paused subscription stops generating invoices
 *  altogether, and `incomplete_expired` because that first payment never
 *  landed at all. */
const ENDED_STATUSES = new Set(['canceled', 'unpaid', 'incomplete_expired', 'paused'])

/** The plan has ended, so the balance ends with it.
 *
 *  Credits are the plan — that is what the pricing page now says and what
 *  /api/checkout enforces on the way in. Leaving a balance behind after
 *  cancellation would have let someone subscribe for one month, buy 5,000
 *  credits at the end of it, cancel, and keep generating for a year.
 *
 *  Matching on stripe_subscription_id rather than user_id is what keeps this
 *  safe for a user who has cancelled and then resubscribed: the new
 *  subscription has a new id, so a late event about the OLD one cannot zero
 *  the balance the new one just paid for. */
async function endPlan(subscriptionId: string, reason: string) {
  const { data: row } = await supabaseAdmin
    .from('subscriptions')
    .select('user_id, credits, plan')
    .eq('stripe_subscription_id', subscriptionId)
    .maybeSingle()

  if (!row) {
    console.error('endPlan: no subscriptions row for', subscriptionId)
    return
  }

  // Already free with an empty balance — nothing to do. Stripe sends
  // customer.subscription.updated (status: canceled) AND
  // customer.subscription.deleted for the same cancellation, so this runs
  // twice for every ending plan.
  if (!isPaidPlan(row.plan) && (row.credits || 0) === 0) return

  await supabaseAdmin
    .from('subscriptions')
    .update({ plan: 'free', credits: 0, updated_at: new Date().toISOString() })
    .eq('stripe_subscription_id', subscriptionId)

  console.log(`Plan ended (${reason}) for user ${row.user_id}: ${row.credits || 0} credits cleared`)
}

export async function POST(req: NextRequest) {
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) {
    return NextResponse.json({ error: 'Stripe not configured' }, { status: 500 })
  }

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

  const body = await req.text()
  const sig = req.headers.get('stripe-signature')
  if (!sig) return NextResponse.json({ error: 'No signature' }, { status: 400 })

  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET!)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Webhook verification failed'
    console.error('Webhook sig error:', msg)
    return NextResponse.json({ error: msg }, { status: 400 })
  }

  try {
    switch (event.type) {
      // First payment: either the subscription, or a one-off credit pack.
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session
        const userId = session.metadata?.userId
        if (!userId) break

        const kind = session.metadata?.kind || 'subscription'

        if (kind === 'credits') {
          const pack = packFor(session.metadata?.pack || '')
          const credits = pack ? pack.credits : Number(session.metadata?.credits || 0)
          if (credits > 0) {
            // /api/checkout already refused this purchase unless the buyer was
            // on the plan — but that check ran when the session was created,
            // and a plan can lapse in the minutes someone spends on Stripe's
            // payment page. The money has been taken by the time this fires,
            // so the credits are granted regardless; refusing here would be
            // taking payment for nothing. Logged so it can be spotted if it
            // ever stops being rare.
            const { data: row } = await supabaseAdmin
              .from('subscriptions')
              .select('plan')
              .eq('user_id', userId)
              .maybeSingle()
            if (!isPaidPlan(row?.plan)) {
              console.warn(`Credit pack paid by user ${userId} whose plan is no longer active — granting anyway`)
            }
            await grantCredits(userId, credits)
          }
          break
        }

        await grantCredits(userId, PLAN.monthlyCredits, PLAN.key, {
          stripe_customer_id: session.customer as string,
          stripe_subscription_id: session.subscription as string,
          credits_reset_at: new Date().toISOString(),
        })
        break
      }

      // Every following month: top the balance back up.
      // (Without this, a subscriber gets credits once and never again.)
      case 'invoice.payment_succeeded': {
        // Stripe moved the subscription reference in the 2025-03-31 "Basil"
        // API version: it used to sit at invoice.subscription, and now lives
        // at invoice.parent.subscription_details.subscription. Which one
        // arrives depends on the API version set on the webhook ENDPOINT, not
        // on the SDK version installed here. Reading both means this keeps
        // working whichever version the endpoint is pinned to — and, more to
        // the point, a mismatch here fails silently: the handler would just
        // return 200 and never top the balance up.
        const invoice = event.data.object as Stripe.Invoice & {
          subscription?: string | Stripe.Subscription | null
          parent?: {
            subscription_details?: { subscription?: string | Stripe.Subscription | null } | null
          } | null
          billing_reason?: string | null
        }
        if (invoice.billing_reason !== 'subscription_cycle') break

        const rawSub =
          invoice.subscription ?? invoice.parent?.subscription_details?.subscription
        const subId = typeof rawSub === 'string' ? rawSub : rawSub?.id
        if (!subId) {
          console.error('invoice.payment_succeeded: no subscription id on invoice', invoice.id)
          break
        }

        const { data: row } = await supabaseAdmin
          .from('subscriptions')
          .select('user_id, credits')
          .eq('stripe_subscription_id', subId)
          .maybeSingle()
        if (!row) {
          console.error('invoice.payment_succeeded: no subscriptions row for', subId)
          break
        }

        await supabaseAdmin
          .from('subscriptions')
          .update({
            plan: PLAN.key,
            credits: (row.credits || 0) + PLAN.monthlyCredits,
            credits_reset_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', row.user_id)
        break
      }

      // Fires on every subscription change, including each status transition.
      case 'customer.subscription.updated': {
        const sub = event.data.object as Stripe.Subscription
        if (sub.status === 'active' || sub.status === 'trialing') {
          await supabaseAdmin
            .from('subscriptions')
            .update({ plan: PLAN.key, updated_at: new Date().toISOString() })
            .eq('stripe_subscription_id', sub.id)
        } else if (ENDED_STATUSES.has(sub.status)) {
          // This is the one that catches a lapse for non-payment. Waiting for
          // customer.subscription.deleted would have missed it entirely when
          // the dunning setting is "mark as unpaid" rather than "cancel",
          // because nothing is ever deleted in that case — the subscription
          // just sits there, unpaid, generating draft invoices forever.
          await endPlan(sub.id, `status ${sub.status}`)
        }
        break
      }

      // The plan ended: cancelled by the customer, cancelled at period end, or
      // cancelled by Stripe after the retries ran out. Back to free, balance
      // cleared.
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription
        await endPlan(sub.id, 'subscription deleted')
        break
      }

      // A trial that ended with no payment method on file. No invoices will be
      // generated from here, so it is a lapse like any other.
      case 'customer.subscription.paused': {
        const sub = event.data.object as Stripe.Subscription
        await endPlan(sub.id, 'subscription paused')
        break
      }
    }
  } catch (error) {
    console.error('Webhook handler error:', error)
    return NextResponse.json({ error: 'Webhook handler failed' }, { status: 500 })
  }

  return NextResponse.json({ received: true })
}
