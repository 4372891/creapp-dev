'use client'
import Link from 'next/link'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { PLAN, CREDIT_PACKS, canCreateProject, isPaidPlan, canBuyCredits } from '@/lib/pricing'
import { fireGoogleAdsConversion } from '@/lib/google-ads'
import { getAiSource, setAiSource } from '@/lib/aiSource'

interface Project {
  id: string
  name: string
  slug: string
  published_url: string | null
  created_at: string
}

interface Submission {
  id: string
  project_id: string
  form_name: string
  sender_name: string | null
  sender_email: string | null
  data: Record<string, string>
  read: boolean
  created_at: string
}

const ADMIN_EMAIL = process.env.NEXT_PUBLIC_ADMIN_EMAIL || ''

function makeProjectName(prompt: string): string {
  return prompt.split(/\s+/).slice(0, 4).join(' ')
}

function formatWhen(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return sameDay ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} · ${time}`
}

export default function Dashboard() {
  const router = useRouter()
  const [user, setUser] = useState<any>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [credits, setCredits] = useState(0)
  const [creating, setCreating] = useState(false)
  const [subLoaded, setSubLoaded] = useState(false)
  const [showUpgrade, setShowUpgrade] = useState(false)
  // Sites built on the visitor's own AI (TensorPass AI Connect) need no credits.
  const [ownAi, setOwnAi] = useState(false)
  useEffect(() => { setOwnAi(getAiSource() === 'own') }, [])
  const [userPlan, setUserPlan] = useState('free')

  // Buying credits from the dashboard.
  const [showCredits, setShowCredits] = useState(false)
  const [checkoutLoading, setCheckoutLoading] = useState<string | null>(null)
  const [banner, setBanner] = useState('')

  // Messages (contact-form submissions from published sites)
  const [view, setView] = useState<'projects' | 'messages'>('projects')
  const [submissions, setSubmissions] = useState<Submission[]>([])
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [visits, setVisits] = useState<Record<string, number>>({})

  const isAdmin = (user?.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase() && ADMIN_EMAIL !== ''
  // Free accounts get one page in total, so once the starter credits are gone
  // there is nothing a new project could do.
  // Until the balance is actually known, assume the user may create. credits
  // starts at 0, so gating on it directly showed a padlock to everyone for the
  // first moment of every page load — and permanently if the lookup failed.
  // The server enforces the real rule, so guessing generously here is safe.
  const mayCreate = isAdmin || !subLoaded || ownAi || canCreateProject(userPlan, credits)
  const unreadCount = submissions.filter(s => !s.read).length

  useEffect(() => {
    // Email confirmation and Google OAuth both land here (that is what
    // Supabase's allow-list permits). If the visitor typed a prompt on the
    // homepage before signing up, hand them straight to /start, which turns
    // that prompt into a project. This keeps the one-step signup flow while
    // using a redirect URL Supabase will actually send email to.
    let forwarded = false
    try {
      if (localStorage.getItem('creapp_initial_prompt')) {
        forwarded = true
        router.replace('/start')
      }
    } catch { /* storage blocked — just stay on the dashboard */ }
    if (forwarded) return

    supabase.auth.getSession().then(({ data }) => {
      if (!data.session) { router.push('/'); return }
      setUser(data.session.user)
      loadProjects(data.session.user.id)
      loadSubmissions(data.session.user.id)
      loadVisits()
      checkSubscription(data.session.user.id)
    })
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session) {
        // Same forward, for the case where the session arrives a moment later.
        try {
          if (localStorage.getItem('creapp_initial_prompt')) { router.replace('/start'); return }
        } catch { /* ignore */ }
        setUser(session.user)
        loadProjects(session.user.id)
        loadSubmissions(session.user.id)
        checkSubscription(session.user.id)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router])

  /** One balance lookup. Returns null when the answer is UNKNOWN — a failed
   *  request must never be read as an empty account. */
  async function fetchBalance(): Promise<{ plan: string; credits: number } | null> {
    try {
      const { data: s } = await supabase.auth.getSession()
      const token = s.session?.access_token
      if (!token) return null
      const res = await fetch('/api/subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      })
      const data = await res.json()
      if (typeof data.credits !== 'number') return null
      return { plan: data.plan || 'free', credits: data.credits }
    } catch {
      return null
    }
  }

  async function checkSubscription(userId: string) {
    if (!userId) return
    const balance = await fetchBalance()
    if (balance) {
      setCredits(balance.credits)
      setUserPlan(balance.plan)
      setSubLoaded(true)
    }
    // Otherwise leave the balance unknown rather than claiming zero — see subLoaded.
  }

  // ── Coming back from Stripe ──
  //
  // Checkout returns to /dashboard?upgraded=1 or ?credits=500. Until now the
  // page ignored both, so a purchase landed you here with no confirmation and,
  // worse, possibly the OLD balance: the credits are granted by the Stripe
  // webhook, which frequently has not fired by the time the browser follows
  // the redirect. Reading the balance once made a working purchase look
  // broken. So: say what happened, then re-read the balance a few times until
  // the webhook lands.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const upgraded = params.get('upgraded')
    const bought = params.get('credits')
    if (!upgraded && !bought) return

    setBanner(
      bought
        ? `Payment received — ${Number(bought).toLocaleString()} credits are on their way to your account.`
        : `Welcome to ${PLAN.name}. Your ${PLAN.monthlyCredits.toLocaleString()} credits are on their way.`
    )

    // Report the purchase to Google Ads — subscription only. Credit
    // top-ups (?credits=…) intentionally do not fire this: they're an
    // add-on for existing subscribers, not a new customer, so counting them
    // as "Purchase" would inflate the conversion count with people who
    // already converted once. The query string is the de-dupe key (it only
    // ever appears once, right after Stripe redirects back), and it's gone
    // from the URL a line below, so a refresh can't double-report it.
    //
    // `order_id` is generated in /api/checkout and stored in Stripe metadata
    // too. Google Ads uses it to recognise two reports of the same sale as
    // one — a refresh here, and any later server-side upload sending the
    // same id. Google caps this at 64 characters; a UUID is 36.
    if (upgraded) {
      const orderId = params.get('order_id')
      fireGoogleAdsConversion({
        label: process.env.NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL || '',
        value: PLAN.price,
        transactionId: orderId || undefined,
      })
    }

    // Drop the query string so a refresh does not re-announce the purchase.
    router.replace('/dashboard')

    let cancelled = false
    let tries = 0
    const poll = async () => {
      if (cancelled) return
      tries++
      const balance = await fetchBalance()
      if (cancelled) return
      if (balance) {
        setCredits(balance.credits)
        setUserPlan(balance.plan)
        setSubLoaded(true)
      }
      if (tries < 6) setTimeout(poll, 2500)
    }
    setTimeout(poll, 1500)

    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Send the visitor to Stripe for a one-off credit pack. */
  async function buyCredits(packKey: string) {
    if (checkoutLoading) return
    if (!user?.id) return
    setCheckoutLoading(packKey)
    try {
      // Identity travels in the token now, not the body — /api/checkout reads
      // the buyer's plan to decide whether top-ups are allowed at all, and a
      // body it cannot verify is no basis for that decision.
      const { data: s } = await supabase.auth.getSession()
      const token = s.session?.access_token
      if (!token) {
        setBanner('Your session has expired. Please sign in again.')
        setShowCredits(false)
        return
      }

      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ item: packKey, returnUrl: window.location.origin }),
      })
      const data = await res.json()
      if (data.url) window.location.href = data.url
      else {
        setBanner(data.message || data.error || 'Could not start checkout. Please try again.')
        setShowCredits(false)
      }
    } catch {
      setBanner('Could not start checkout. Please try again.')
      setShowCredits(false)
    } finally {
      setCheckoutLoading(null)
    }
  }

  async function loadProjects(userId: string) {
    const { data } = await supabase
      .from('projects')
      .select('id, name, slug, published_url, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
    setProjects(data || [])
    setLoading(false)
    // Creating a project from a homepage prompt used to happen HERE, which is
    // why signing up flashed "My projects" on the way to the new project.
    // That job now belongs to /start, which goes straight to the project.
  }

  async function loadSubmissions(userId: string) {
    // RLS limits this to the signed-in owner's rows.
    const { data } = await supabase
      .from('form_submissions')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(200)
    setSubmissions((data || []) as Submission[])
  }

  async function loadVisits() {
    // RLS scopes rows to sites the signed-in user owns.
    const since = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10)
    const { data } = await supabase.from('site_visits').select('project_id, count').gte('day', since)
    const totals: Record<string, number> = {}
    for (const row of (data || []) as { project_id: string; count: number }[]) {
      totals[row.project_id] = (totals[row.project_id] || 0) + row.count
    }
    setVisits(totals)
  }

  function projectName(projectId: string): string {
    return projects.find(p => p.id === projectId)?.name || 'Deleted project'
  }

  async function openSubmission(sub: Submission) {
    setExpandedId(prev => (prev === sub.id ? null : sub.id))
    if (!sub.read) {
      setSubmissions(prev => prev.map(s => s.id === sub.id ? { ...s, read: true } : s))
      await supabase.from('form_submissions').update({ read: true }).eq('id', sub.id)
    }
  }

  async function deleteSubmission(e: React.MouseEvent, subId: string) {
    e.stopPropagation()
    setSubmissions(prev => prev.filter(s => s.id !== subId))
    await supabase.from('form_submissions').delete().eq('id', subId)
  }

  async function createProject(initialPrompt?: string, aiSource = getAiSource()) {
    if (creating) return
    setCreating(true)
    try {
      const { data: s } = await supabase.auth.getSession()
      const token = s.session?.access_token
      if (!token) return

      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: initialPrompt ? makeProjectName(initialPrompt) : 'Untitled project',
          initialPrompt,
          aiSource,
        }),
      })
      const data = await res.json().catch(() => ({}))

      if (res.status === 402 || data.error === 'upgrade_required') {
        setShowUpgrade(true)
        return
      }
      if (!res.ok || !data.id) { console.error('Failed to create project:', data.error); return }
      router.push(`/project/${data.id}`)
    } finally {
      setCreating(false)
    }
  }

  async function deleteProject(e: React.MouseEvent, projectId: string) {
    e.stopPropagation()
    if (!confirm('Delete this project? This cannot be undone.')) return
    await supabase.from('messages').delete().eq('project_id', projectId)
    await supabase.from('projects').delete().eq('id', projectId)
    setProjects(prev => prev.filter(p => p.id !== projectId))
  }

  async function startRename(e: React.MouseEvent, project: Project) {
    e.stopPropagation()
    setEditingId(project.id)
    setEditName(project.name)
  }

  async function saveRename(projectId: string) {
    const trimmed = editName.trim()
    if (!trimmed) { setEditingId(null); return }
    await supabase.from('projects').update({ name: trimmed }).eq('id', projectId)
    setProjects(prev => prev.map(p => p.id === projectId ? { ...p, name: trimmed } : p))
    setEditingId(null)
  }

  async function signOut() {
    await supabase.auth.signOut()
    router.push('/')
  }

  if (loading) return <div className="min-h-screen flex items-center justify-center"><p className="text-gray-400 text-sm">Loading...</p></div>

  return (
    <div className="min-h-screen bg-white">
      {/* Nav — everything here has to survive a 360px-wide screen, so the
          email hides on phones and Sign out never gets pushed off the edge. */}
      <nav className="flex items-center justify-between gap-2 px-4 sm:px-8 py-4 sm:py-5 border-b border-gray-100">
        <Link href="/" className="text-lg sm:text-xl font-semibold text-gray-900 tracking-tight flex-shrink-0">Creapp</Link>
        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          {!isAdmin && (
            <span className={`text-[11px] sm:text-xs px-2 py-1 rounded-full font-medium whitespace-nowrap ${credits > 200 ? 'bg-emerald-50 text-emerald-700' : credits > 0 ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>
              {credits}<span className="hidden sm:inline"> credits</span>
            </span>
          )}
          {/* Top-ups are for subscribers. A free account sees Upgrade instead
              — offering it a "Buy credits" link would have led to a Stripe
              page the server refuses to create. */}
          {!isAdmin && canBuyCredits(userPlan) && (
            <button onClick={() => setShowCredits(true)}
              className="text-xs text-blue-600 hover:underline whitespace-nowrap">
              Buy credits
            </button>
          )}
          {!isAdmin && !isPaidPlan(userPlan) && (
            <Link href="/pricing" className="text-xs text-blue-600 hover:underline whitespace-nowrap">Upgrade</Link>
          )}
          {isAdmin && <span className="text-xs bg-gray-900 text-white px-2 py-1 rounded-full">Admin</span>}
          <span className="hidden md:block text-sm text-gray-500 truncate max-w-[180px]">{user?.email}</span>
          {isAdmin && <Link href="/admin" className="text-sm text-gray-400 hover:text-gray-600">Admin</Link>}
          <button onClick={signOut} className="text-xs sm:text-sm text-gray-500 hover:text-gray-900 whitespace-nowrap flex-shrink-0">Sign out</button>
        </div>
      </nav>

      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
        {banner && (
          <div className="mb-6 flex items-start gap-3 p-4 rounded-xl bg-emerald-50 border border-emerald-100">
            <p className="text-sm text-emerald-800 flex-1">{banner}</p>
            <button onClick={() => setBanner('')}
              className="text-emerald-600 hover:text-emerald-800 text-sm leading-none">✕</button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-8">
          <div className="flex items-center gap-1">
            <button onClick={() => setView('projects')}
              className={`text-sm font-medium px-4 py-2 rounded-lg transition-colors ${view === 'projects' ? 'bg-gray-100 text-gray-900' : 'text-gray-400 hover:text-gray-700'}`}>
              My projects
            </button>
            <button onClick={() => setView('messages')}
              className={`text-sm font-medium px-4 py-2 rounded-lg transition-colors flex items-center gap-2 ${view === 'messages' ? 'bg-gray-100 text-gray-900' : 'text-gray-400 hover:text-gray-700'}`}>
              Messages
              {unreadCount > 0 && (
                <span className="text-[11px] bg-red-500 text-white px-1.5 py-0.5 rounded-full font-semibold">{unreadCount}</span>
              )}
            </button>
          </div>
          {view === 'projects' && (
            mayCreate ? (
              <button onClick={() => createProject()} disabled={creating}
                className="btn-dark text-sm px-5 py-2.5 rounded-lg font-medium disabled:opacity-50">
                {creating ? 'Creating…' : '+ New project'}
              </button>
            ) : (
              <button onClick={() => setShowUpgrade(true)}
                title={`Starting another project comes with ${PLAN.name}`}
                className="text-sm px-5 py-2.5 rounded-lg font-medium border border-gray-200 text-gray-500 hover:bg-gray-50 flex items-center gap-1.5">
                <span>&#128274;</span> New project
              </button>
            )
          )}
        </div>

        {view === 'projects' && (
          projects.length === 0 ? (
            <div className="text-center py-20">
              <p className="text-gray-400 mb-4">No projects yet</p>
              {mayCreate ? (
                <button onClick={() => createProject()} disabled={creating}
                  className="text-sm text-gray-500 hover:text-gray-900 underline disabled:opacity-50">
                  {creating ? 'Creating…' : 'Create your first website'}
                </button>
              ) : (
                <button onClick={() => setShowUpgrade(true)} className="text-sm text-gray-500 hover:text-gray-900 underline">
                  Upgrade to start a project
                </button>
              )}
            </div>
          ) : (
            <div className="grid gap-3">
              {projects.map((p) => (
                <div key={p.id} onClick={() => { if (editingId !== p.id) router.push(`/project/${p.id}`) }}
                  className="flex items-center gap-2 sm:gap-3 p-3 sm:p-4 rounded-xl border border-gray-100 hover:bg-gray-50 text-left w-full cursor-pointer group">
                  <div className={`w-2 h-2 rounded-full flex-shrink-0 ${p.published_url ? 'bg-emerald-500' : 'bg-gray-300'}`} />
                  {editingId === p.id ? (
                    <input value={editName} onChange={e => setEditName(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') saveRename(p.id); if (e.key === 'Escape') setEditingId(null) }}
                      onBlur={() => saveRename(p.id)} onClick={e => e.stopPropagation()} autoFocus
                      className="text-sm font-medium text-gray-900 flex-1 outline-none bg-white border border-gray-300 rounded-lg px-2 py-1" />
                  ) : (
                    <span className="text-sm font-medium text-gray-900 flex-1 min-w-0 truncate">{p.name}</span>
                  )}
                  {visits[p.id] > 0 && <span className="hidden sm:block text-xs text-gray-400 whitespace-nowrap">{visits[p.id]} page view{visits[p.id] === 1 ? '' : 's'} this week</span>}
                  <span className="text-xs text-gray-400 sm:mr-2">{p.published_url ? 'Live' : 'Draft'}</span>
                  {/* Hover-only controls are invisible on a phone, so these
                      stay on screen below md and fade in on desktop. */}
                  <div className="flex items-center gap-1 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                    <button onClick={(e) => startRename(e, p)} className="text-xs text-gray-400 hover:text-gray-600 px-2 py-1 rounded hover:bg-gray-100">Rename</button>
                    <button onClick={(e) => deleteProject(e, p.id)} className="text-xs text-gray-400 hover:text-red-500 px-2 py-1 rounded hover:bg-red-50">Delete</button>
                  </div>
                </div>
              ))}
            </div>
          )
        )}

        {view === 'messages' && (
          submissions.length === 0 ? (
            <div className="text-center py-20">
              <p className="text-gray-400 mb-2">No messages yet</p>
              <p className="text-sm text-gray-300 max-w-sm mx-auto">When someone fills a contact form on any of your published sites, their message lands here.</p>
            </div>
          ) : (
            <div className="grid gap-2">
              {submissions.map((s) => (
                <div key={s.id} onClick={() => openSubmission(s)}
                  className="p-4 rounded-xl border border-gray-100 hover:bg-gray-50 cursor-pointer group">
                  <div className="flex items-center gap-3">
                    <div className={`w-2 h-2 rounded-full flex-shrink-0 ${s.read ? 'bg-gray-200' : 'bg-blue-500'}`} />
                    <span className={`text-sm flex-1 truncate ${s.read ? 'text-gray-600' : 'font-semibold text-gray-900'}`}>
                      {s.sender_name || s.sender_email || 'Anonymous'}
                      <span className="text-gray-400 font-normal"> · {projectName(s.project_id)}</span>
                    </span>
                    <span className="text-[11px] text-gray-400 bg-gray-50 border border-gray-100 px-2 py-0.5 rounded-full">{s.form_name}</span>
                    <span className="text-xs text-gray-400">{formatWhen(s.created_at)}</span>
                    <button onClick={(e) => deleteSubmission(e, s.id)}
                      className="text-xs text-gray-300 hover:text-red-500 px-1 md:opacity-0 md:group-hover:opacity-100 transition-opacity">✕</button>
                  </div>
                  {expandedId !== s.id && s.data?.message && (
                    <p className="text-xs text-gray-400 truncate mt-1.5 ml-5">{s.data.message}</p>
                  )}
                  {expandedId === s.id && (
                    <div className="mt-3 ml-5 space-y-1.5 border-t border-gray-100 pt-3">
                      {Object.entries(s.data || {}).filter(([, v]) => v).map(([k, v]) => (
                        <div key={k} className="flex gap-2 text-sm">
                          <span className="text-gray-400 w-24 flex-shrink-0 capitalize">{k.replace(/_/g, ' ')}</span>
                          <span className="text-gray-800 whitespace-pre-wrap break-words">{v}</span>
                        </div>
                      ))}
                      {s.sender_email && (
                        <a href={`mailto:${s.sender_email}`} onClick={e => e.stopPropagation()}
                          className="inline-block mt-2 text-xs text-blue-600 hover:underline">Reply by email →</a>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        )}
      </div>

      {/* Credit top-ups — subscribers only.
          The nav link that opens this is already hidden from free accounts,
          but the modal checks the plan for itself: state can go stale (a plan
          that lapsed while this tab sat open), and the packs should not be
          the thing that finds out. */}
      {showCredits && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto"
          style={{ background: 'rgba(0,0,0,0.25)', backdropFilter: 'blur(4px)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowCredits(false) }}>
          <div className="bg-white rounded-2xl w-full max-w-sm p-6 sm:p-8 shadow-xl my-auto">
            {canBuyCredits(userPlan) ? (
              <>
                <h2 className="text-xl font-semibold text-gray-900 mb-2">Buy credits</h2>
                <p className="text-sm text-gray-500 mb-5">
                  A one-off top-up, added to your balance straight away. You have {credits.toLocaleString()} right now.
                </p>

                <div className="grid gap-2 mb-5">
                  {CREDIT_PACKS.map((pack) => (
                    <button key={pack.key} onClick={() => buyCredits(pack.key)}
                      disabled={checkoutLoading !== null}
                      className="flex items-center justify-between w-full p-4 rounded-xl border border-gray-200 hover:border-gray-900 hover:bg-gray-50 transition-colors text-left disabled:opacity-50">
                      <span>
                        <span className="block text-sm font-medium text-gray-900">
                          {pack.credits.toLocaleString()} credits
                        </span>
                        <span className="block text-xs text-gray-400 mt-0.5">
                          about {Math.floor(pack.credits / 100)} pages
                        </span>
                      </span>
                      <span className="text-sm font-semibold text-gray-900">
                        {checkoutLoading === pack.key ? '…' : `$${pack.price}`}
                      </span>
                    </button>
                  ))}
                </div>

                <p className="text-xs text-gray-400 mb-4 leading-relaxed">
                  Top-ups join the same balance as your monthly credits and last as long as
                  your plan does.
                </p>
              </>
            ) : (
              <>
                <h2 className="text-xl font-semibold text-gray-900 mb-2">Credits come with the plan</h2>
                <p className="text-sm text-gray-500 mb-5 leading-relaxed">
                  {PLAN.name} includes {PLAN.monthlyCredits.toLocaleString()} credits every month
                  for ${PLAN.price}, and unlocks publishing. Once you are on it you
                  can top up with extra credits any time.
                </p>
                <Link href="/pricing"
                  className="block w-full py-3 mb-4 rounded-xl text-sm font-medium text-center bg-gray-900 text-white hover:bg-gray-800">
                  See the plan
                </Link>
              </>
            )}

            <button onClick={() => setShowCredits(false)}
              className="w-full text-center text-sm text-gray-400 hover:text-gray-600">Close</button>
          </div>
        </div>
      )}

      {/* Upgrade prompt — shown when a free account has spent its one page. */}
      {showUpgrade && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto"
          style={{ background: 'rgba(0,0,0,0.25)', backdropFilter: 'blur(4px)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowUpgrade(false) }}>
          <div className="bg-white rounded-2xl w-full max-w-sm p-6 sm:p-8 shadow-xl my-auto">
            <h2 className="text-xl font-semibold text-gray-900 mb-2">You&apos;ve used your free page</h2>
            <p className="text-sm text-gray-500 mb-5">
              The {credits} credits you have left aren&apos;t enough to build another page.
              {PLAN.name} gives you {PLAN.monthlyCredits.toLocaleString()} credits a month, plus
              publishing and editing.
            </p>
            <ul className="space-y-2 mb-6">
              {PLAN.features.slice(0, 4).map((f) => (
                <li key={f} className="flex items-start gap-2 text-sm text-gray-600">
                  <svg className="w-4 h-4 text-gray-900 flex-shrink-0 mt-0.5" viewBox="0 0 16 16" fill="none">
                    <path d="M3 8l3.5 3.5L13 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>{f}
                </li>
              ))}
            </ul>
            <Link href="/pricing"
              className="block w-full py-3 rounded-xl text-sm font-medium bg-gray-900 text-white hover:bg-gray-800 text-center">
              See {PLAN.name} — ${PLAN.price}/mo
            </Link>
            {/* The free alternative: build on the visitor's own AI account. */}
            <button onClick={() => { setAiSource('own'); setOwnAi(true); setShowUpgrade(false); createProject(undefined, 'own') }}
              className="block w-full py-3 rounded-xl text-sm font-medium border border-gray-200 text-gray-900 hover:bg-gray-50 text-center mt-2">
              Or build with your own AI, free
            </button>
            <p className="text-[11px] text-gray-400 text-center mt-1.5">Uses your ChatGPT, Claude, Gemini or other AI account through TensorPass AI Connect.</p>
            <button onClick={() => setShowUpgrade(false)}
              className="w-full text-center text-sm text-gray-400 mt-3 hover:text-gray-600">Maybe later</button>
          </div>
        </div>
      )}
    </div>
  )
}
