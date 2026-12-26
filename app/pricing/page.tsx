'use client'
import Link from 'next/link'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import GoogleSignIn from '@/components/GoogleSignIn'
import { PLAN, CREDIT_PACKS, FREE_CREDITS, isPaidPlan, canBuyCredits } from '@/lib/pricing'

function authErrorMessage(msg: string): string {
  const m = (msg || '').toLowerCase()
  // Supabase caps auth emails per hour for the WHOLE project, not per
  // address, and failed signup attempts count toward it even when no mail
  // goes out. Testing repeatedly is enough to trip it.
  if (m.includes('rate limit') || m.includes('over_email_send')) {
    return 'Too many sign-up emails have been sent from this app in the last hour. Please wait an hour and try again — this is a limit on our side, not on your account.'
  }
  if (m.includes('already registered') || m.includes('user already')) {
    return 'There is already an account with this email. Please use "Log in" instead.'
  }
  if (m.includes('invalid login')) {
    return 'That email and password did not match.'
  }
  if (m.includes('password') && m.includes('6')) {
    return 'Please choose a password with at least 6 characters.'
  }
  return msg
}

export default function Pricing() {
  const [sessionReady, setSessionReady] = useState(false)
  const [loggedIn, setLoggedIn] = useState(false)
  const [userPlan, setUserPlan] = useState('free')
  const [checkoutLoading, setCheckoutLoading] = useState<string | null>(null)

  // Auth modal
  const [showAuth, setShowAuth] = useState(false)
  const [authMode, setAuthMode] = useState<'options' | 'email'>('options')
  const [authIntent, setAuthIntent] = useState<'signup' | 'login'>('signup')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [authLoading, setAuthLoading] = useState(false)

  useEffect(() => {
    function adopt(session: { access_token?: string; user: { id: string; email?: string } } | null) {
      if (!session) return
      setLoggedIn(true)
      fetch('/api/subscription', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
      })
        .then(r => r.json())
        .then(d => setUserPlan(d.plan || 'free'))
        .catch(() => {})
    }

    supabase.auth.getSession().then(({ data }) => {
      adopt(data.session)
      setSessionReady(true)
    })

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session) {
        adopt(session)
        setShowAuth(false)
        const pending = localStorage.getItem('creapp_pending_item')
        if (pending) {
          localStorage.removeItem('creapp_pending_item')
          doCheckout(pending, session.access_token)
        }
      }
      setSessionReady(true)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // /api/checkout now identifies the buyer from the token rather than from
  // the body, because the credit packs are gated on the buyer's plan. The
  // token is passed in on the just-signed-in path, where getSession() can
  // still be a moment behind the event that woke us up.
  async function doCheckout(item: string, token?: string) {
    setCheckoutLoading(item)
    try {
      let accessToken = token
      if (!accessToken) {
        const { data } = await supabase.auth.getSession()
        accessToken = data.session?.access_token
      }
      if (!accessToken) { alert('Please sign in before checking out.'); return }

      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ item, returnUrl: window.location.origin }),
      })
      const data = await res.json()
      if (data.url) { window.location.href = data.url }
      else { alert(data.message || data.error || 'Failed to start checkout') }
    } catch { alert('Failed to start checkout') }
    finally { setCheckoutLoading(null) }
  }

  function handleBuy(item: string) {
    if (loggedIn) {
      doCheckout(item)
    } else {
      // Only the subscription can be pending across a signup — the packs are
      // hidden from signed-out visitors, since a brand-new account is on the
      // free plan and the server would refuse the purchase on arrival.
      localStorage.setItem('creapp_pending_item', item)
      setAuthIntent('signup')
      setShowAuth(true)
    }
  }

  async function signInWithGoogle() {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/pricing` },
    })
    if (error) setAuthError(error.message)
  }

  async function signInWithEmail() {
    if (!email || !password) return
    if (authLoading) return
    setAuthLoading(true)
    setAuthError('')

    // Separate calls — see the note in app/page.tsx. Falling through from a
    // failed sign-in to signUp burned the project's hourly email quota.
    if (authIntent === 'login') {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) setAuthError(authErrorMessage(error.message))
      setAuthLoading(false)
      return
    }

    const { error } = await supabase.auth.signUp({
      email, password,
      options: { emailRedirectTo: `${window.location.origin}/pricing` },
    })
    if (error) setAuthError(authErrorMessage(error.message))
    else setAuthError('Check your email for a confirmation link!')
    setAuthLoading(false)
  }

  const subscribed = isPaidPlan(userPlan)
  const canBuy = canBuyCredits(userPlan)

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <nav className="flex items-center justify-between gap-3 px-5 sm:px-8 py-4 sm:py-5 border-b border-gray-100">
        <Link href="/" className="text-lg sm:text-xl font-semibold text-gray-900 tracking-tight">Creapp</Link>
        <div className="flex items-center gap-3 sm:gap-5">
          {loggedIn ? (
            <Link href="/dashboard" className="text-sm text-gray-500 hover:text-gray-900">My projects</Link>
          ) : (
            <>
              <button onClick={() => { setAuthIntent('login'); setShowAuth(true) }}
                className="text-sm text-gray-600 hover:text-gray-900">Log in</button>
              <button onClick={() => { setAuthIntent('signup'); setShowAuth(true) }}
                className="btn-dark text-sm px-4 sm:px-5 py-2 rounded-lg font-medium whitespace-nowrap">Get started</button>
            </>
          )}
        </div>
      </nav>

      <div className="text-center pt-12 sm:pt-16 pb-3 px-5">
        <h1 className="text-3xl sm:text-4xl font-semibold text-gray-900 tracking-tight mb-3">One plan. That&apos;s it.</h1>
        <p className="text-sm sm:text-base text-gray-500 max-w-lg mx-auto">
          Every new account gets {FREE_CREDITS} free credits — enough to generate your first page and see
          exactly what you&apos;d be paying for. Publishing and editing come with the plan.
        </p>
      </div>

      <div className="text-center pb-8 sm:pb-10 px-5">
        <p className="text-xs sm:text-sm text-gray-400">100 credits = 1 page generated · 50 credits = 1 AI edit · editing by hand is free</p>
      </div>

      {/* The plan */}
      <div className="w-full max-w-lg mx-auto px-5 pb-12">
        <div className="rounded-2xl border-2 border-gray-900 p-6 sm:p-8 flex flex-col">
          <h2 className="text-lg font-semibold text-gray-900 mb-1">{PLAN.name}</h2>
          <p className="text-sm text-gray-500 mb-5">{PLAN.tagline}</p>
          <div className="mb-6">
            <span className="text-4xl font-semibold text-gray-900">${PLAN.price}</span>
            <span className="text-sm text-gray-400"> / month</span>
          </div>
          <ul className="space-y-3 mb-8">
            {PLAN.features.map((f) => (
              <li key={f} className="flex items-start gap-2.5 text-sm text-gray-600">
                <svg className="w-4 h-4 text-gray-900 flex-shrink-0 mt-0.5" viewBox="0 0 16 16" fill="none">
                  <path d="M3 8l3.5 3.5L13 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>{f}
              </li>
            ))}
          </ul>
          {subscribed ? (
            <div className="w-full py-3 rounded-xl text-sm font-medium text-center bg-emerald-50 text-emerald-700 border border-emerald-200">
              ✓ You&apos;re on this plan
            </div>
          ) : (
            <button onClick={() => handleBuy(PLAN.key)} disabled={!sessionReady || checkoutLoading !== null}
              className="w-full py-3 rounded-xl text-sm font-medium text-center bg-gray-900 text-white hover:bg-gray-800 disabled:opacity-50">
              {checkoutLoading === PLAN.key ? 'Redirecting to Stripe...' : !sessionReady ? 'Loading...' : `Get ${PLAN.name} — $${PLAN.price}/mo`}
            </button>
          )}
          <p className="text-[11px] text-gray-400 text-center mt-3">Cancel any time. Credits come with the plan — when it ends, any balance goes with it.</p>
        </div>
      </div>

      {/* Top-ups — rendered only for subscribers.
          A first-time visitor comparing prices does not benefit from seeing
          three packs they cannot buy: it reads as a second pricing tier and
          invites the question "so do I need the plan or not?". The plan's
          feature list carries the one fact they actually need — that topping
          up is possible — so nothing is lost by hiding this block. */}
      {canBuy && (
      <div className="w-full max-w-3xl mx-auto px-5 pb-20">
        <div className="text-center mb-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-1.5">Need more this month?</h2>
          <p className="text-sm text-gray-500">Buy extra credits as a one-off. They stack on top of your monthly allowance.</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {CREDIT_PACKS.map((pack) => (
            <div key={pack.key} className="rounded-xl border border-gray-200 p-5 flex flex-col text-center">
              <p className="text-2xl font-semibold text-gray-900">{pack.credits.toLocaleString()}</p>
              <p className="text-xs text-gray-500 mb-3">credits · about {Math.floor(pack.credits / 100)} pages</p>
              <p className="text-lg font-semibold text-gray-900 mb-4">${pack.price}</p>
              <button onClick={() => handleBuy(pack.key)} disabled={!sessionReady || checkoutLoading !== null}
                className="mt-auto w-full py-2.5 rounded-xl text-sm font-medium border border-gray-200 text-gray-900 hover:bg-gray-50 disabled:opacity-50">
                {checkoutLoading === pack.key ? 'Redirecting...' : 'Buy credits'}
              </button>
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-400 text-center mt-5">
          Top-ups are added to the same balance as your monthly credits, and last as long as your plan does.
        </p>
      </div>
      )}

      <footer className="mt-auto px-5 sm:px-8 py-6 border-t border-gray-100">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs sm:text-sm text-gray-400">&copy; {new Date().getFullYear()} Creapp</span>
          <div className="flex items-center gap-4 sm:gap-5">
            <Link href="/" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Home</Link>
            <a href="mailto:hello@creapp.dev" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Contact</a>
            <Link href="/terms" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Terms</Link>
          </div>
        </div>
      </footer>

      {/* Auth Modal */}
      {showAuth && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto"
          style={{ background: 'rgba(0,0,0,0.25)', backdropFilter: 'blur(4px)' }}
          onClick={(e) => { if (e.target === e.currentTarget) { setShowAuth(false); setAuthMode('options'); setAuthError('') } }}>
          <div className="bg-white rounded-2xl p-6 sm:p-9 w-full max-w-[400px] my-auto shadow-xl">
            <div className="flex justify-between items-start mb-6">
              <div>
                <span className="text-lg font-semibold text-gray-900 tracking-tight">Creapp</span>
                <p className="text-sm text-gray-400 mt-3 mb-0.5">
                  {authIntent === 'login' ? 'Welcome back.' : 'Start building.'}
                </p>
                <p className="text-xl font-semibold text-gray-900 tracking-tight">
                  {authIntent === 'login' ? 'Log in' : 'Create free account'}
                </p>
              </div>
              <button onClick={() => { setShowAuth(false); setAuthMode('options'); setAuthError('') }}
                aria-label="Close"
                className="w-7 h-7 rounded-full border border-gray-200 flex items-center justify-center hover:bg-gray-50 flex-shrink-0">
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <path d="M2 2l6 6M8 2l-6 6" stroke="#999" strokeWidth="1.2" />
                </svg>
              </button>
            </div>

            {authError && (
              <div className={`text-sm mb-4 p-3 rounded-lg ${authError.includes('Check your email') ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-600'}`}>
                {authError}
              </div>
            )}

          {authMode === 'options' ? (
              authLoading ? (
                <p className="text-sm text-gray-500 text-center py-8">Signing you in…</p>
              ) : (
              <>
                <div className="flex flex-col gap-2.5 mb-5">
                  <GoogleSignIn
                    onStart={() => setAuthLoading(true)}
                    onSignedIn={() => {}}
                    onError={(m) => { setAuthLoading(false); setAuthError(authErrorMessage(m)) }}
                    fallback={(
                      <button onClick={signInWithGoogle}
                        className="auth-btn flex items-center justify-center gap-2.5 py-3 rounded-xl text-sm text-gray-900">
                        <svg width="16" height="16" viewBox="0 0 16 16">
                          <path d="M15.68 8.18c0-.57-.05-1.12-.15-1.64H8v3.1h4.31a3.68 3.68 0 01-1.6 2.42v2h2.59c1.51-1.4 2.38-3.45 2.38-5.88z" fill="#4285F4" />
                          <path d="M8 16c2.16 0 3.97-.72 5.3-1.94l-2.59-2a4.82 4.82 0 01-7.18-2.53H.96v2.06A8 8 0 008 16z" fill="#34A853" />
                          <path d="M3.53 9.53a4.8 4.8 0 010-3.06V4.41H.96a8 8 0 000 7.18l2.57-2.06z" fill="#FBBC05" />
                          <path d="M8 3.18a4.33 4.33 0 013.07 1.2l2.3-2.3A7.72 7.72 0 008 0 8 8 0 00.96 4.41l2.57 2.06A4.77 4.77 0 018 3.18z" fill="#EA4335" />
                        </svg>
                        Continue with Google
                      </button>
                    )}
                  />
                </div>

                <div className="flex items-center gap-3 mb-5">
                  <div className="flex-1 h-px bg-gray-100" />
                  <span className="text-xs text-gray-300">OR</span>
                  <div className="flex-1 h-px bg-gray-100" />
                </div>

                <button onClick={() => setAuthMode('email')}
                  className="btn-dark w-full py-3 rounded-xl text-sm font-medium">
                  Continue with email
                </button>
              </>
              )
            ) : (
              <>
                <div className="flex flex-col gap-3 mb-5">
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                    placeholder="Email" autoComplete="email"
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 text-base outline-none focus:border-gray-400" />
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && signInWithEmail()}
                    placeholder="Password"
                    autoComplete={authIntent === 'login' ? 'current-password' : 'new-password'}
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 text-base outline-none focus:border-gray-400" />
                </div>

                <button onClick={signInWithEmail} disabled={authLoading}
                  className="btn-dark w-full py-3 rounded-xl text-sm font-medium disabled:opacity-50">
                  {authLoading ? 'Loading...' : authIntent === 'login' ? 'Log in' : 'Create account'}
                </button>

                <button onClick={() => { setAuthIntent(authIntent === 'login' ? 'signup' : 'login'); setAuthError('') }}
                  className="w-full text-center text-sm text-gray-400 mt-3 hover:text-gray-600">
                  {authIntent === 'login' ? 'No account yet? Create one' : 'Already have an account? Log in'}
                </button>

                <button onClick={() => { setAuthMode('options'); setAuthError('') }}
                  className="w-full text-center text-sm text-gray-400 mt-2 hover:text-gray-600">
                  ← Back to options
                </button>
              </>
            )}

            <p className="text-[11px] text-gray-400 text-center mt-4 leading-relaxed">
              By continuing, you agree to our Terms of Service and Privacy Policy.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
