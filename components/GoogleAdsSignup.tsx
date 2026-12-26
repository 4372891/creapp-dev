'use client'

import { useEffect } from 'react'
import type { User } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { fireGoogleAdsConversion } from '@/lib/google-ads'

// ── Google Ads: "Free trial signup" conversion ──
//
// Why this lives in the root layout instead of next to supabase.auth.signUp():
// a new account can be created in four places — the email form, the email
// confirmation link, the Google button / One Tap (signInWithIdToken) and
// Google OAuth — and every one of them ends on the same pages a returning
// user sees (/dashboard, /start). One listener here covers every path.
//
// Why "new" is read from the account, not from the event: Supabase fires
// SIGNED_IN whenever a session is confirmed or re-established, returning
// users included, so the event alone cannot tell a signup from a login. An
// account created in the last 24 hours counts as a signup. The window is wide
// on purpose: a confirmation email can be opened hours after the form.
//
// Double reports are stopped twice:
//   1. a localStorage flag per user, so each browser reports it once;
//   2. transaction_id "signup-<user id>", so Google Ads discards a second
//      report of the same signup from another tab, browser or device.
//
// No value is sent: Google Ads applies the fixed value set on the conversion
// action itself.

const SIGNUP_LABEL = process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL || ''
const NEW_ACCOUNT_WINDOW_MS = 24 * 60 * 60 * 1000
const flagKey = (userId: string) => `creapp_gads_signup_${userId}`

// The stored-session check and a SIGNED_IN event can arrive in the same page
// load; this stops them reporting the same signup side by side.
const inFlight = new Set<string>()

function alreadyReported(userId: string): boolean {
  try {
    return localStorage.getItem(flagKey(userId)) === '1'
  } catch {
    return false // storage blocked — transaction_id still de-dupes
  }
}

function markReported(userId: string) {
  try {
    localStorage.setItem(flagKey(userId), '1')
  } catch {
    /* storage blocked — transaction_id still de-dupes */
  }
}

async function reportIfNewAccount(user: User | null | undefined) {
  if (!SIGNUP_LABEL || !user?.id || !user.created_at) return

  // A client clock running slow can make a brand-new account look a few
  // seconds "in the future"; that still counts as new.
  const age = Date.now() - new Date(user.created_at).getTime()
  if (Number.isNaN(age) || age > NEW_ACCOUNT_WINDOW_MS) return
  if (inFlight.has(user.id) || alreadyReported(user.id)) return

  inFlight.add(user.id)
  try {
    const sent = await fireGoogleAdsConversion({
      label: SIGNUP_LABEL,
      transactionId: `signup-${user.id}`, // 43 chars; Google's limit is 64
    })
    if (sent) markReported(user.id)
  } finally {
    inFlight.delete(user.id)
  }
}

export default function GoogleAdsSignup() {
  useEffect(() => {
    // The stored session covers a signup that finished on an earlier page
    // load; the listener covers one that finishes on this page.
    supabase.auth.getSession().then(({ data }) => {
      void reportIfNewAccount(data.session?.user)
    })

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      // Supabase warns against awaiting its own methods inside this callback.
      // Nothing below calls Supabase, and the report runs in the background.
      if (event === 'SIGNED_IN') void reportIfNewAccount(session?.user)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  return null
}
