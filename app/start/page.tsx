'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { getAiSource } from '@/lib/aiSource'

// ── The single landing spot after signing in ──
//
// Every auth redirect (email confirmation link, Google OAuth) now comes back
// here instead of /dashboard. This page does one thing: if the visitor typed
// a prompt on the homepage before signing up, it creates the project and
// REPLACES itself with the project page.
//
// The old flow bounced through /dashboard, which rendered "My projects",
// then created the project, then pushed to it — three screens for one
// intention. Using router.replace also keeps Back pointing at the homepage
// rather than at a half-finished step.

const PENDING_KEY = 'creapp_initial_prompt'

function makeProjectName(prompt: string): string {
  return prompt.split(/\s+/).slice(0, 4).join(' ') || 'Untitled project'
}

export default function StartPage() {
  const router = useRouter()
  const ran = useRef(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (ran.current) return
    ran.current = true

    // Claim the prompt straight away. If a second tab is doing the same
    // thing (the original tab plus the one opened from the email), only
    // the first one through here creates a project.
    let prompt = ''
    try {
      prompt = localStorage.getItem(PENDING_KEY) || ''
      if (prompt) localStorage.removeItem(PENDING_KEY)
    } catch { /* storage unavailable — treat as no prompt */ }

    async function go() {
      const { data } = await supabase.auth.getSession()
      const session = data.session

      if (!session) {
        // The email link can land here a beat before the session is written.
        // Give the auth listener one chance before giving up.
        const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
          if (event === 'SIGNED_IN' && s) { sub.subscription.unsubscribe(); run() }
        })
        setTimeout(() => {
          supabase.auth.getSession().then(({ data: d }) => {
            if (!d.session) router.replace(prompt ? '/' : '/dashboard')
          })
        }, 4000)
        return
      }
      run()
    }

    async function run() {
      if (!prompt) { router.replace('/dashboard'); return }

      const { data: s } = await supabase.auth.getSession()
      const token = s.session?.access_token

      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ name: makeProjectName(prompt), initialPrompt: prompt, aiSource: getAiSource() }),
      })
      const data = await res.json().catch(() => ({}))

      // Free account with nothing left to spend — the plan page explains why.
      if (res.status === 402 || data.error === 'upgrade_required') {
        router.replace('/pricing?from=new-project')
        return
      }

      if (!res.ok || !data.id) {
        console.error('Failed to create project:', data.error)
        setError('We could not start your project. Please try again from the dashboard.')
        setTimeout(() => router.replace('/dashboard'), 2500)
        return
      }

      router.replace(`/project/${data.id}`)
    }

    go()
  }, [router])

  return (
    <div className="gradient-bg min-h-screen flex flex-col items-center justify-center px-6 text-center">
      <div className="w-10 h-10 rounded-full border-2 border-gray-300 border-t-gray-900 animate-spin mb-5" />
      <p className="text-base font-medium text-gray-900">
        {error ? 'Something went wrong' : 'Setting up your project…'}
      </p>
      <p className="text-sm text-gray-500 mt-1.5 max-w-xs">
        {error || 'One moment — we are opening the chat where your site gets built.'}
      </p>
    </div>
  )
}
