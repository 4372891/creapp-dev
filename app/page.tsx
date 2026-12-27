'use client'
import Link from 'next/link'

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { getAiSource, setAiSource, type AiSource } from '@/lib/aiSource'
import GoogleSignIn from '@/components/GoogleSignIn'

const PENDING_KEY = 'creapp_initial_prompt'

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
  // A signed-up-but-never-confirmed account is a dead end without this: signing
  // up again sends no second email, and logging in is refused. The wording
  // contains "confirmation" so the banner shows the resend link beneath it.
  if (m.includes('not confirmed') || m.includes('email_not_confirmed')) {
    return 'This account still needs its email confirmed. Please use the link below to get a new confirmation email.'
  }
  if (m.includes('invalid login')) {
    return 'That email and password did not match.'
  }
  if (m.includes('password') && m.includes('6')) {
    return 'Please choose a password with at least 6 characters.'
  }
  return msg
}

export default function Home() {
  const router = useRouter()
  const [showAuth, setShowAuth] = useState(false)
  // 'signup' and 'login' show the same controls with honest wording.
  const [authIntent, setAuthIntent] = useState<'signup' | 'login'>('signup')
  const [input, setInput] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authMode, setAuthMode] = useState<'options' | 'email' | 'forgot'>('options')
  const [authError, setAuthError] = useState('')
  const [loading, setLoading] = useState(false)
  const [loggedIn, setLoggedIn] = useState(false)
  // Which AI builds the site: Creapp's (credits) or the visitor's own AI
  // account through TensorPass AI Connect. Saved in the browser, so the
  // choice survives sign-up and the builder opens with it already set.
  const [aiSource, setAiSourceState] = useState<AiSource>('credits')
  const promptRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { setAiSourceState(getAiSource()) }, [])

  function chooseAiSource(source: AiSource) {
    setAiSource(source)
    setAiSourceState(source)
  }

  /** From the "Bring your own AI" section: switch to own AI, back to the box. */
  function tryOwnAi() {
    chooseAiSource('own')
    window.scrollTo({ top: 0, behavior: 'smooth' })
    setTimeout(() => promptRef.current?.focus(), 400)
  }

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session) {
        setLoggedIn(true)
        // Only navigate if THIS tab still owns the pending prompt. When the
        // confirmation email is opened in a new tab, that tab claims the
        // prompt first and this one simply stays put instead of racing it.
        if (localStorage.getItem(PENDING_KEY)) router.replace('/start')
      }
    })
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) setLoggedIn(true)
    })
    return () => sub.subscription.unsubscribe()
  }, [router])

  const suggestions = [
    'Restaurant with menu & WhatsApp reservations',
    'Salon website with booking link',
    'Photography portfolio with contact form',
    'Landing page for my startup',
    'Product page with Stripe payment link',
    'Yoga studio with schedule & contact',
  ]

  function openAuth(intent: 'signup' | 'login') {
    setAuthIntent(intent)
    setAuthMode('options')
    setAuthError('')
    setShowAuth(true)
  }

  function begin(text: string) {
    if (!text.trim()) return
    localStorage.setItem(PENDING_KEY, text)
    if (loggedIn) router.push('/start')
    else openAuth('signup')
  }

  function handleSubmit() { begin(input) }

  function handleSuggestion(text: string) {
    setInput(text)
    begin(text)
  }

  async function signInWithGoogle() {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      // Same allow-list rule as above — /dashboard is registered, /start is not.
      options: { redirectTo: `${window.location.origin}/dashboard` },
    })
    if (error) setAuthError(error.message)
  }

  // Sends the "Reset password" email. The link in it lands on /reset-password,
  // which MUST be registered under Authentication → URL Configuration →
  // Redirect URLs in Supabase, or no email is sent at all — the same
  // allow-list rule that forces signup confirmations through /dashboard.
  async function sendReset() {
    if (!email) { setAuthError('Please enter your email address.'); return }
    if (loading) return
    setLoading(true)
    setAuthError('')

    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    })

    // Supabase deliberately does not reveal whether an address has an account,
    // so the confirmation is worded identically either way. The wording starts
    // with "Check your email" because the banner below styles that green.
    if (error) setAuthError(authErrorMessage(error.message))
    else setAuthError('Check your email for a link to set a new password.')
    setLoading(false)
  }

  // Sends a fresh confirmation email for an account that exists but was never
  // confirmed. Signing up a second time with the same address does NOT produce
  // another email, so without this the user is stuck for good. Each resend
  // issues a new token and invalidates the previous link, which also rescues
  // accounts whose original link has since expired.
  async function resendConfirmation() {
    if (!email) { setAuthError('Please enter your email address.'); return }
    if (loading) return
    setLoading(true)

    const { error } = await supabase.auth.resend({ type: 'signup', email })

    if (error) setAuthError(authErrorMessage(error.message))
    else setAuthError('Check your email — we sent the confirmation link again.')
    setLoading(false)
  }

  async function signInWithEmail() {
    if (!email || !password) return
    if (loading) return
    setLoading(true)
    setAuthError('')

    // Log in and sign up are now separate calls.
    //
    // Previously this always tried signInWithPassword first and, on
    // "Invalid login", fell through to signUp. That fired a signUp on every
    // mistyped password — and Supabase counts a failed signUp against the
    // hourly auth-email quota even when no email is actually sent. A few
    // typos were enough to lock the whole app out of sending mail.
    if (authIntent === 'login') {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) {
        setAuthError(
          error.message.toLowerCase().includes('invalid login')
            ? 'That email and password did not match. Please try again, or use "Get started" to create an account.'
            : authErrorMessage(error.message)
        )
      } else {
        setLoggedIn(true)
        setShowAuth(false)
        router.push(localStorage.getItem(PENDING_KEY) ? '/start' : '/dashboard')
      }
      setLoading(false)
      return
    }

    const { data, error } = await supabase.auth.signUp({
      email, password,
      // MUST be a URL in Supabase's Redirect URLs allow-list, or Supabase
      // silently sends no email. /dashboard is allow-listed; /start is not.
      // /dashboard forwards to /start on arrival when a prompt is pending.
      options: { emailRedirectTo: `${window.location.origin}/dashboard` },
    })

    if (error) {
      setAuthError(authErrorMessage(error.message))
    } else if (data.session) {
      // Email confirmation is switched off — straight in.
      setLoggedIn(true)
      setShowAuth(false)
      router.push(localStorage.getItem(PENDING_KEY) ? '/start' : '/dashboard')
    } else {
      setAuthError('Check your email for a confirmation link — opening it brings you straight into your new project.')
    }
    setLoading(false)
  }

  return (
    <div className="gradient-bg min-h-screen flex flex-col">
      {/* Nav — deliberately short on phones: a logo and two actions.
          Pricing lives in the footer, one scroll away. */}
      <nav className="flex items-center justify-between gap-3 px-5 sm:px-8 py-4 sm:py-5">
        <Link href="/" className="text-lg sm:text-xl font-semibold text-gray-900 tracking-tight">Creapp</Link>
        <div className="flex items-center gap-2 sm:gap-4">
          <a href="#own-ai" className="text-sm text-gray-600 px-2 py-2 rounded-lg hover:text-gray-900 whitespace-nowrap">
            <span className="hidden sm:inline">Use your own AI</span>
            <span className="sm:hidden">Own AI</span>
          </a>
          {loggedIn ? (
            <Link href="/dashboard" className="btn-dark text-sm px-4 sm:px-5 py-2 rounded-lg font-medium">
              My projects
            </Link>
          ) : (
            <>
              <button
                onClick={() => openAuth('login')}
                className="text-sm text-gray-600 px-2 py-2 rounded-lg hover:text-gray-900"
              >
                Log in
              </button>
              <button
                onClick={() => openAuth('signup')}
                className="btn-dark text-sm px-4 sm:px-5 py-2 rounded-lg font-medium whitespace-nowrap"
              >
                Get started
              </button>
            </>
          )}
        </div>
      </nav>

      {/* Hero */}
      <main className="flex-1 min-h-[calc(100svh-5rem)] flex flex-col items-center justify-center px-5 sm:px-6 py-10 sm:pb-16">
        <h1 className="text-3xl sm:text-5xl font-semibold text-gray-900 tracking-tight text-center mb-3 leading-tight">
          What will you build?
        </h1>
        <p className="text-sm sm:text-base text-gray-500 text-center mb-8 sm:mb-10 max-w-md">
          Describe your business — get a website where every button works,{' '}
          <span className="brand-gradient-text font-medium">natively AEO/GEO optimized</span>. No coding needed.
        </p>

        {/* Prompt box */}
        <div className="input-card w-full max-w-[600px] rounded-2xl p-4 sm:p-5 mb-6">
          <textarea
            ref={promptRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                handleSubmit()
              }
            }}
            placeholder="Describe your idea, and we'll bring it to life..."
            className="w-full bg-transparent text-base text-gray-900 placeholder:text-gray-400 outline-none resize-none min-h-[60px]"
            rows={2}
          />
          <div className="flex items-center justify-between gap-2 mt-2">
            {/* Which AI builds the site */}
            <div className="flex items-center gap-1 text-xs" role="group" aria-label="Which AI builds your site">
              <button
                onClick={() => chooseAiSource('credits')}
                aria-pressed={aiSource === 'credits'}
                className={`px-2.5 py-1.5 rounded-full ${aiSource === 'credits' ? 'bg-gray-900 text-white' : 'text-gray-500 hover:text-gray-800'}`}
              >
                Creapp AI
              </button>
              <button
                onClick={() => chooseAiSource('own')}
                aria-pressed={aiSource === 'own'}
                className={`px-2.5 py-1.5 rounded-full ${aiSource === 'own' ? 'bg-gray-900 text-white' : 'text-gray-500 hover:text-gray-800'}`}
              >
                My own AI · free
              </button>
            </div>
            <button
              onClick={handleSubmit}
              aria-label="Start building"
              className="btn-dark w-9 h-9 rounded-full flex items-center justify-center"
            >
              <svg width="14" height="14" viewBox="0 0 12 12" fill="none">
                <path d="M6 10V2M6 2L3 5M6 2l3 3" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>

        {/* Suggestion chips */}
        <div className="flex flex-wrap gap-2 justify-center max-w-[600px]">
          {suggestions.map((s) => (
            <button
              key={s}
              onClick={() => handleSuggestion(s)}
              className="chip px-4 sm:px-5 py-2.5 rounded-full text-xs sm:text-sm text-gray-500 cursor-pointer"
            >
              {s}
            </button>
          ))}
        </div>
      </main>

      {/* Bring your own AI — TensorPass AI Connect */}
      <section id="own-ai" aria-labelledby="own-ai-heading" className="w-full max-w-4xl mx-auto px-5 sm:px-6 pb-16 sm:pb-20 scroll-mt-6">
        <h2 id="own-ai-heading" className="text-xl sm:text-2xl font-semibold text-gray-900 tracking-tight text-center mb-2">
          Bring your own AI
        </h2>
        <p className="text-sm sm:text-base text-gray-500 text-center mb-8 max-w-xl mx-auto">
          Already pay for ChatGPT, Claude, Gemini or another AI? Build your Creapp site on it,
          and use no Creapp credits.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[
            {
              title: '1. Connect your AI',
              text: 'Link the AI account you already have, with the AI Wallet browser extension or by signing in with TensorPass or OpenRouter.',
            },
            {
              title: '2. Describe your business',
              text: 'Creapp plans your site, writes every page and builds the menu, all on your own AI account, right in your browser.',
            },
            {
              title: '3. No credits needed',
              text: 'Building and editing your site uses no Creapp credits. Your AI account does the work.',
            },
          ].map((c) => (
            <div key={c.title} className="input-card rounded-2xl p-5">
              <h3 className="text-sm sm:text-base font-semibold text-gray-900 mb-1.5">{c.title}</h3>
              <p className="text-sm text-gray-500 leading-relaxed">{c.text}</p>
            </div>
          ))}
        </div>
        <div className="text-center mt-6">
          <button onClick={tryOwnAi} className="btn-dark text-sm px-5 py-2.5 rounded-lg font-medium">
            Build with my own AI
          </button>
          <p className="text-xs text-gray-400 mt-3">
            Powered by{' '}
            <a href="https://tensorpass.app" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-gray-600">
              TensorPass AI Connect
            </a>
          </p>
        </div>
      </section>

      {/* Built for AI search — the short version of /ai-visibility */}
      <section aria-labelledby="ai-search-heading" className="w-full max-w-4xl mx-auto px-5 sm:px-6 pb-16 sm:pb-20">
        <h2 id="ai-search-heading" className="text-xl sm:text-2xl font-semibold text-gray-900 tracking-tight text-center mb-2">
          Built for AI search
        </h2>
        <p className="text-sm sm:text-base text-gray-500 text-center mb-8 max-w-xl mx-auto">
          Every Creapp site is made to be found in Google and understood by AI assistants
          like ChatGPT, Claude, Perplexity and Copilot.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[
            {
              title: 'Readable by AI',
              text: 'Plain HTML that every AI crawler can read — no JavaScript needed to see your content.',
            },
            {
              title: 'Facts, not fiction',
              text: 'Only your real details, with structured data that tells AI who you are and how to reach you.',
            },
            {
              title: 'Easy to find',
              text: 'A sitemap, robots.txt, llms.txt, clean URLs and canonical tags on every site.',
            },
          ].map((c) => (
            <div key={c.title} className="input-card rounded-2xl p-5">
              <h3 className="text-sm sm:text-base font-semibold text-gray-900 mb-1.5">{c.title}</h3>
              <p className="text-sm text-gray-500 leading-relaxed">{c.text}</p>
            </div>
          ))}
        </div>
        <p className="text-center mt-6">
          <Link href="/ai-visibility" className="text-sm font-medium text-gray-900 underline underline-offset-4 hover:text-gray-600">
            How Creapp sites get found by AI →
          </Link>
        </p>
      </section>

      {/* Footer */}
      <footer className="px-5 sm:px-8 py-6 border-t border-gray-200/40">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs sm:text-sm text-gray-400">&copy; {new Date().getFullYear()} Creapp</span>
          <div className="flex items-center gap-4 sm:gap-5">
            <Link href="/ai-visibility" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">AI visibility</Link>
            <Link href="/pricing" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Pricing</Link>
            <a href="mailto:hello@creapp.dev" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Contact</a>
            <Link href="/terms" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Terms</Link>
          </div>
        </div>
      </footer>

      {/* Auth modal */}
      {showAuth && (
        <div
          className="modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowAuth(false)
              setAuthMode('options')
              setAuthError('')
            }
          }}
        >
          <div className="modal-card rounded-2xl p-6 sm:p-9 w-full max-w-[400px] my-auto">
            <div className="flex justify-between items-start mb-6">
              <div>
                <span className="text-lg font-semibold text-gray-900 tracking-tight">Creapp</span>
                <p className="text-sm text-gray-400 mt-3 mb-0.5">
                  {authMode === 'forgot'
                    ? 'It happens.'
                    : authIntent === 'login' ? 'Welcome back.' : 'Start building.'}
                </p>
                <p className="text-xl font-semibold text-gray-900 tracking-tight">
                  {authMode === 'forgot'
                    ? 'Reset your password'
                    : authIntent === 'login' ? 'Log in' : 'Create free account'}
                </p>
              </div>
              <button
                onClick={() => { setShowAuth(false); setAuthMode('options'); setAuthError('') }}
                aria-label="Close"
                className="w-7 h-7 rounded-full border border-gray-200 flex items-center justify-center hover:bg-gray-50 flex-shrink-0"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <path d="M2 2l6 6M8 2l-6 6" stroke="#999" strokeWidth="1.2" />
                </svg>
              </button>
            </div>

            {authError && (
              <div className={`text-sm mb-4 p-3 rounded-lg ${
                authError.includes('Check your email')
                  ? 'bg-green-50 text-green-700'
                  : 'bg-red-50 text-red-600'
              }`}>
                {authError}
                {authError.includes('confirmation') && (
                  <button
                    onClick={resendConfirmation}
                    disabled={loading}
                    className="block mt-2 underline disabled:opacity-50"
                  >
                    {loading ? 'Sending…' : "Didn't get it? Send it again"}
                  </button>
                )}
              </div>
            )}

            {authMode === 'options' ? (
              loading ? (
                <p className="text-sm text-gray-500 text-center py-8">Signing you in…</p>
              ) : (
              <>
                <div className="flex flex-col gap-2.5 mb-5">
                  <GoogleSignIn
                    onStart={() => setLoading(true)}
                    onSignedIn={() => router.push(localStorage.getItem(PENDING_KEY) ? '/start' : '/dashboard')}
                    onError={(m) => { setLoading(false); setAuthError(authErrorMessage(m)) }}
                    fallback={(
                      <button
                        onClick={signInWithGoogle}
                        className="auth-btn flex items-center justify-center gap-2.5 py-3 rounded-xl text-sm text-gray-900"
                      >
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

                <button
                  onClick={() => setAuthMode('email')}
                  className="btn-dark w-full py-3 rounded-xl text-sm font-medium"
                >
                  Continue with email
                </button>
              </>
              )
            ) : authMode === 'forgot' ? (
              <>
                <p className="text-sm text-gray-500 mb-5 leading-relaxed">
                  Enter the email you signed up with and we will send you a link to set a
                  new password.
                </p>

                <input
                  type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && sendReset()}
                  placeholder="Email" autoComplete="email" autoFocus
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 text-base outline-none focus:border-gray-400 mb-5"
                />

                <button onClick={sendReset} disabled={loading}
                  className="btn-dark w-full py-3 rounded-xl text-sm font-medium disabled:opacity-50">
                  {loading ? 'Sending...' : 'Send reset link'}
                </button>

                <button
                  onClick={() => { setAuthMode('email'); setAuthIntent('login'); setAuthError('') }}
                  className="w-full text-center text-sm text-gray-400 mt-3 hover:text-gray-600">
                  ← Back to log in
                </button>
              </>
            ) : (
              <>
                <div className="flex flex-col gap-3 mb-5">
                  <input
                    type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                    placeholder="Email" autoComplete="email"
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 text-base outline-none focus:border-gray-400"
                  />
                  <input
                    type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && signInWithEmail()}
                    placeholder="Password"
                    autoComplete={authIntent === 'login' ? 'current-password' : 'new-password'}
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 text-base outline-none focus:border-gray-400"
                  />
                </div>

                <button onClick={signInWithEmail} disabled={loading}
                  className="btn-dark w-full py-3 rounded-xl text-sm font-medium disabled:opacity-50">
                  {loading ? 'Loading...' : authIntent === 'login' ? 'Log in' : 'Create account'}
                </button>

                {authIntent === 'login' && (
                  <button onClick={() => { setAuthMode('forgot'); setAuthError('') }}
                    className="w-full text-center text-sm text-gray-400 mt-3 hover:text-gray-600">
                    Forgot your password?
                  </button>
                )}

                <button
                  onClick={() => { setAuthIntent(authIntent === 'login' ? 'signup' : 'login'); setAuthError('') }}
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
