'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'

// ── Sign in with Google, without leaving creapp.dev ──
//
// signInWithOAuth sends the browser to <project-ref>.supabase.co, so that is
// the address Google shows. This loads Google's script on our own page,
// receives a signed token in the browser, and hands it to Supabase over the
// API instead. No redirect, so Google shows creapp.dev.
//
// Both flows produce the same Supabase user: Google's `sub` is stable per
// Google account, so existing accounts are matched, not duplicated.

const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID

// Google's button is not fluid. renderButton takes a pixel width, documented
// max 400, and below 200 the personalized variant is suppressed. A hardcoded
// width overflows a narrow modal, so the width is measured from the slot.
const MIN_WIDTH = 200
const MAX_WIDTH = 400
// Left over so the focus ring, drawn just outside the button's box, is not
// clipped by the slot's overflow-hidden.
const RING = 4

type GoogleAccountsId = {
  initialize: (config: Record<string, unknown>) => void
  renderButton: (parent: HTMLElement, options: Record<string, unknown>) => void
  prompt: () => void
}

function googleAccountsId(): GoogleAccountsId | undefined {
  const w = window as unknown as { google?: { accounts?: { id?: GoogleAccountsId } } }
  return w.google?.accounts?.id
}

// Google wants the nonce hashed, Supabase wants it raw. Same value, two forms.
async function makeNonce(): Promise<[string, string]> {
  const raw = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  const hashed = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return [raw, hashed]
}

type Props = {
  /** Fires the moment Google returns a credential, before the Supabase call.
   *  Use it to show progress: there is a visible pause while Supabase works. */
  onStart?: () => void
  /** Runs after Supabase has the session. Navigate from here. */
  onSignedIn: () => void
  onError: (message: string) => void
  /** Shown if Google's script is blocked or NEXT_PUBLIC_GOOGLE_CLIENT_ID is
   *  missing. Also rendered invisibly to give the slot its size. */
  fallback?: React.ReactNode
  /** Show the automatic prompt for people already signed in to Google. */
  oneTap?: boolean
}

export default function GoogleSignIn({
  onStart,
  onSignedIn,
  onError,
  fallback = null,
  oneTap = false,
}: Props) {
  const slot = useRef<HTMLDivElement>(null)
  const holder = useRef<HTMLDivElement>(null)
  const rawNonce = useRef('')
  // Two separate flags. `starting` stops init running twice; `ready` means
  // Google's initialize() has actually returned. Using one flag for both is
  // what broke the button: the await below leaves a window in which the
  // ResizeObserver called renderButton first, which Google rejects.
  const starting = useRef(false)
  const ready = useRef(false)
  const paintedWidth = useRef(0)
  const [failed, setFailed] = useState(!CLIENT_ID)

  // Draws the button at whatever width the slot currently is. Safe to call
  // repeatedly: it returns early unless the width actually changed.
  const paint = useCallback(() => {
    const accounts = googleAccountsId()
    const target = holder.current
    const box = slot.current
    if (!accounts || !target || !box || !ready.current) return

    const available = Math.floor(box.getBoundingClientRect().width) - RING
    if (available <= 0) return // slot not laid out yet

    // Under ~204px of slot the clamp wins and a few pixels are clipped. That
    // needs a viewport around 280px, narrower than any current phone.
    const width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, available))
    if (width === paintedWidth.current) return
    paintedWidth.current = width

    target.replaceChildren() // drop the previous button before redrawing
    accounts.renderButton(target, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      shape: 'pill',
      text: 'continue_with',
      logo_alignment: 'left',
      locale: 'en', // pair with ?hl=en on the library URL in app/layout.tsx
      width,
    })
  }, [])

  const init = useCallback(async () => {
    if (starting.current) return

    const accounts = googleAccountsId()
    if (!accounts || !holder.current || !CLIENT_ID) {
      setFailed(true)
      return
    }
    starting.current = true

    const [raw, hashed] = await makeNonce()
    rawNonce.current = raw

    accounts.initialize({
      client_id: CLIENT_ID,
      nonce: hashed,
      // Chrome is phasing out third-party cookies; FedCM is the replacement.
      use_fedcm_for_prompt: true,
      callback: async (response: { credential: string }) => {
        // Google's popup has closed by now, but exchanging the token with
        // Supabase and loading the next route takes a second or two.
        onStart?.()
        const { error } = await supabase.auth.signInWithIdToken({
          provider: 'google',
          token: response.credential,
          nonce: rawNonce.current,
        })
        if (error) {
          onError(error.message)
          return
        }
        onSignedIn()
      },
    })

    // Only now may the button be drawn.
    ready.current = true
    paint()
    if (oneTap) accounts.prompt()
  }, [onStart, onSignedIn, onError, oneTap, paint])

  useEffect(() => {
    if (!CLIENT_ID) return

    // The script tag lives in app/layout.tsx so it downloads on page load,
    // long before this modal opens. Usually the library is already here and
    // the button renders on the first tick; the loop only matters on a slow
    // connection. next/script's onReady is deliberately not used — it does
    // not fire reliably when several instances share one src.
    let cancelled = false
    let tries = 0

    function attempt() {
      if (cancelled) return
      if (googleAccountsId()) {
        void init()
        return
      }
      if (++tries > 100) {
        setFailed(true) // ~10s: blocked, offline, or an extension killed it
        return
      }
      window.setTimeout(attempt, 100)
    }

    attempt()
    return () => {
      cancelled = true
    }
  }, [init])

  useEffect(() => {
    const box = slot.current
    if (!box || typeof ResizeObserver === 'undefined') return

    // Rotation, keyboard open/close, and the modal's own first layout pass all
    // change the slot's width. Re-measuring keeps the button matched to it.
    // paint() ignores calls made before initialize() has returned.
    const observer = new ResizeObserver(() => paint())
    observer.observe(box)
    return () => observer.disconnect()
  }, [paint])

  if (failed) return <>{fallback}</>

  // The modal is vertically centred, so a height change re-centres the card and
  // it visibly jumps. An invisible copy of our own button fixes the slot's
  // height, and Google's button is laid over the top, anchored to the top edge
  // so its own re-render cannot shift it. `invisible` is visibility:hidden, so
  // the copy is skipped by the tab order and by screen readers.
  return (
    <div ref={slot} className="relative">
      <div className="invisible" aria-hidden="true">
        {fallback ?? <div className="h-10" />}
      </div>
      <div ref={holder} className="absolute inset-0 flex items-start justify-center overflow-hidden" />
    </div>
  )
}
