'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'

// Where the "Reset password" email lands.
//
// Supabase sends the user here with the recovery tokens in the URL fragment.
// supabase-js parses that fragment on load and establishes a session by
// itself, which is what makes updateUser() work below — updateUser can only
// change the password of an already-signed-in user, and the recovery link is
// what does the signing in.
//
// The parsing is asynchronous, so a session is not guaranteed to exist on the
// first render. Rather than reading it once and giving up, this listens for
// the auth event AND polls the existing session, then falls back to an
// "expired link" message if neither arrives. Reading it once was the obvious
// version and it fails intermittently on slow connections.

type Phase = 'checking' | 'ready' | 'invalid' | 'done'

export default function ResetPassword() {
  const router = useRouter()
  const [phase, setPhase] = useState<Phase>('checking')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let settled = false

    // Supabase reports a dead or already-used link in the fragment rather
    // than by failing the redirect, so read it before waiting on a session
    // that is never going to arrive.
    const hash = typeof window !== 'undefined' ? window.location.hash : ''
    if (hash.includes('error')) {
      settled = true
      setPhase('invalid')
      return
    }

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (session && (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN')) {
        settled = true
        setPhase('ready')
      }
    })

    supabase.auth.getSession().then(({ data }) => {
      if (data.session) {
        settled = true
        setPhase('ready')
      }
    })

    // Nothing after a few seconds means the fragment held no usable tokens.
    const timer = setTimeout(() => {
      if (!settled) setPhase('invalid')
    }, 5000)

    return () => {
      sub.subscription.unsubscribe()
      clearTimeout(timer)
    }
  }, [])

  async function save() {
    if (saving) return
    if (password.length < 6) {
      setError('Please choose a password with at least 6 characters.')
      return
    }
    if (password !== confirm) {
      setError('Those two passwords do not match.')
      return
    }

    setSaving(true)
    setError('')

    const { error: updateError } = await supabase.auth.updateUser({ password })

    if (updateError) {
      const m = (updateError.message || '').toLowerCase()
      setError(
        m.includes('should be different') || m.includes('same as the old')
          ? 'Please choose a password different from your current one.'
          : updateError.message
      )
      setSaving(false)
      return
    }

    // The recovery link already signed them in, so there is no second login
    // step — send them straight to their projects.
    setPhase('done')
    setTimeout(() => router.replace('/dashboard'), 1200)
  }

  return (
    <div className="gradient-bg min-h-screen flex flex-col items-center justify-center px-6">
      <div className="modal-card rounded-2xl p-6 sm:p-9 w-full max-w-[400px]">
        <span className="text-lg font-semibold text-gray-900 tracking-tight">Creapp</span>

        {phase === 'checking' && (
          <>
            <p className="text-xl font-semibold text-gray-900 tracking-tight mt-3">
              Checking your link…
            </p>
            <div className="w-8 h-8 rounded-full border-2 border-gray-300 border-t-gray-900 animate-spin mt-6" />
          </>
        )}

        {phase === 'invalid' && (
          <>
            <p className="text-xl font-semibold text-gray-900 tracking-tight mt-3">
              This link has expired
            </p>
            <p className="text-sm text-gray-500 mt-2 leading-relaxed">
              Password reset links can only be used once, and they stop working after a
              while. Please request a fresh one and use the newest email.
            </p>
            <Link
              href="/"
              className="btn-dark w-full py-3 rounded-xl text-sm font-medium mt-6 inline-block text-center"
            >
              Back to Creapp
            </Link>
          </>
        )}

        {phase === 'ready' && (
          <>
            <p className="text-sm text-gray-400 mt-3 mb-0.5">Almost there.</p>
            <p className="text-xl font-semibold text-gray-900 tracking-tight">
              Choose a new password
            </p>

            {error && (
              <div className="text-sm mt-4 p-3 rounded-lg bg-red-50 text-red-600">{error}</div>
            )}

            <div className="flex flex-col gap-3 mt-5 mb-5">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="New password"
                autoComplete="new-password"
                className="w-full px-4 py-3 rounded-xl border border-gray-200 text-base outline-none focus:border-gray-400"
              />
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && save()}
                placeholder="Repeat new password"
                autoComplete="new-password"
                className="w-full px-4 py-3 rounded-xl border border-gray-200 text-base outline-none focus:border-gray-400"
              />
            </div>

            <button
              onClick={save}
              disabled={saving}
              className="btn-dark w-full py-3 rounded-xl text-sm font-medium disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save new password'}
            </button>
          </>
        )}

        {phase === 'done' && (
          <>
            <p className="text-xl font-semibold text-gray-900 tracking-tight mt-3">
              Password updated
            </p>
            <p className="text-sm text-gray-500 mt-2">
              You are signed in. Taking you to your projects…
            </p>
          </>
        )}
      </div>
    </div>
  )
}
