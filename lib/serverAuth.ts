import { NextRequest } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { FREE_CREDITS } from '@/lib/pricing'

// Service-role client: verifies user tokens and performs privileged writes.
export const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!
)

const ADMIN_EMAIL = (process.env.NEXT_PUBLIC_ADMIN_EMAIL || '').toLowerCase()

export interface AuthedUser {
  id: string
  email: string
  isAdmin: boolean
}

/** Verify the caller from the Authorization: Bearer <supabase access token>
 *  header. Returns null when the token is missing or invalid. Routes must
 *  use THIS identity — never a userId/userEmail taken from the request
 *  body, which anyone could fake to spend another user's credits or to
 *  impersonate the admin. */
export async function getAuthedUser(req: NextRequest): Promise<AuthedUser | null> {
  const header = req.headers.get('authorization') || ''
  const token = header.replace(/^Bearer\s+/i, '').trim()
  if (!token) return null

  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (error || !data.user) return null

  const email = (data.user.email || '').toLowerCase()
  return {
    id: data.user.id,
    email,
    isAdmin: ADMIN_EMAIL !== '' && email === ADMIN_EMAIL,
  }
}

/** Read a user's subscription, creating the free row on first sight.
 *
 *  Subscription rows are created lazily — a brand-new user has no row at all
 *  until something asks for one. Any caller that reads the row directly and
 *  treats "missing" as "zero credits" will wrongly paywall a user who has
 *  never spent anything. Every read goes through here so that cannot happen. */
export async function getOrCreateSubscription(userId: string): Promise<{ plan: string; credits: number }> {
  const { data: existing } = await supabaseAdmin
    .from('subscriptions')
    .select('plan, credits')
    .eq('user_id', userId)
    .maybeSingle()

  if (existing) return { plan: existing.plan || 'free', credits: existing.credits ?? 0 }

  // ignoreDuplicates keeps two simultaneous first requests from colliding.
  await supabaseAdmin
    .from('subscriptions')
    .upsert(
      { user_id: userId, plan: 'free', credits: FREE_CREDITS },
      { onConflict: 'user_id', ignoreDuplicates: true }
    )

  const { data: fresh } = await supabaseAdmin
    .from('subscriptions')
    .select('plan, credits')
    .eq('user_id', userId)
    .maybeSingle()

  return { plan: fresh?.plan || 'free', credits: fresh?.credits ?? FREE_CREDITS }
}

/** Deduct credits before generation. Returns the remaining balance or
 *  null when the user cannot afford the cost. */
export async function deductCredits(userId: string, cost: number): Promise<number | null> {
  const { data: sub } = await supabaseAdmin
    .from('subscriptions')
    .select('credits')
    .eq('user_id', userId)
    .single()

  if (!sub || sub.credits < cost) return null

  const remaining = sub.credits - cost
  await supabaseAdmin
    .from('subscriptions')
    .update({ credits: remaining, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
  return remaining
}

/** Give credits back when a generation fails AFTER they were deducted.
 *  A user must never pay for a page they did not receive. */
export async function refundCredits(userId: string, amount: number): Promise<void> {
  try {
    const { data: sub } = await supabaseAdmin
      .from('subscriptions')
      .select('credits')
      .eq('user_id', userId)
      .single()
    if (!sub) return
    await supabaseAdmin
      .from('subscriptions')
      .update({ credits: sub.credits + amount, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
  } catch (err) {
    console.error('refundCredits failed:', err)
  }
}
