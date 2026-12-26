'use client'
import Link from 'next/link'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { PLAN, isPaidPlan } from '@/lib/pricing'

const ADMIN_EMAIL = process.env.NEXT_PUBLIC_ADMIN_EMAIL || ''

interface Subscriber {
  user_id: string
  plan: string
  credits: number
  stripe_customer_id: string | null
  email: string
  project_count: number
  updated_at: string
}

export default function AdminPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [subscribers, setSubscribers] = useState<Subscriber[]>([])
  const [stats, setStats] = useState({ total: 0, free: 0, paid: 0, mrr: 0, totalCredits: 0 })

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (!data.session) { router.push('/'); return }
      const email = data.session.user.email || ''
      if (email.toLowerCase() !== ADMIN_EMAIL.toLowerCase() || ADMIN_EMAIL === '') {
        router.push('/dashboard'); return
      }
      loadData(data.session.access_token)
    })
  }, [router])

  async function loadData(token: string) {
    try {
      const res = await fetch('/api/admin', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
      const data = await res.json()
      if (data.error) { console.error(data.error); setLoading(false); return }

      const subs: Subscriber[] = data.subscribers || []
      setSubscribers(subs)

      // One plan now. Anything that is not 'free' is a paying subscriber —
      // that keeps rows created under the old starter/pro/agency keys counted.
      const free = subs.filter(s => !isPaidPlan(s.plan)).length
      const paid = subs.length - free
      const totalCredits = subs.reduce((sum, s) => sum + (s.credits || 0), 0)

      setStats({
        total: subs.length, free, paid,
        mrr: paid * PLAN.price,
        totalCredits,
      })
    } catch (err) { console.error(err) }
    finally { setLoading(false) }
  }

  if (loading) return <div className="min-h-screen flex items-center justify-center"><p className="text-gray-400 text-sm">Loading...</p></div>

  return (
    <div className="min-h-screen bg-white">
      <nav className="flex items-center justify-between px-8 py-5 border-b border-gray-100">
        <Link href="/" className="text-xl font-semibold text-gray-900 tracking-tight">Creapp</Link>
        <div className="flex items-center gap-4">
          <span className="text-xs bg-gray-900 text-white px-2 py-1 rounded-full">Admin</span>
          <Link href="/dashboard" className="text-sm text-gray-500 hover:text-gray-900">My projects</Link>
        </div>
      </nav>

      <div className="max-w-5xl mx-auto px-6 py-12">
        <h1 className="text-2xl font-semibold text-gray-900 mb-8">Admin Dashboard</h1>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
          <div className="border border-gray-200 rounded-xl p-4">
            <p className="text-xs text-gray-500 mb-1">Total Users</p>
            <p className="text-2xl font-semibold text-gray-900">{stats.total}</p>
          </div>
          <div className="border border-gray-200 rounded-xl p-4">
            <p className="text-xs text-gray-500 mb-1">Paying</p>
            <p className="text-2xl font-semibold text-gray-900">{stats.paid}</p>
          </div>
          <div className="border border-gray-200 rounded-xl p-4">
            <p className="text-xs text-gray-500 mb-1">MRR</p>
            <p className="text-2xl font-semibold text-emerald-600">${stats.mrr}</p>
          </div>
          <div className="border border-gray-200 rounded-xl p-4">
            <p className="text-xs text-gray-500 mb-1">Free Users</p>
            <p className="text-2xl font-semibold text-gray-400">{stats.free}</p>
          </div>
        </div>

        <div className="border border-gray-200 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200">
                <th className="text-left px-4 py-3 font-medium text-gray-500">Email</th>
                <th className="text-left px-4 py-3 font-medium text-gray-500">Plan</th>
                <th className="text-left px-4 py-3 font-medium text-gray-500">Credits</th>
                <th className="text-left px-4 py-3 font-medium text-gray-500">Projects</th>
                <th className="text-left px-4 py-3 font-medium text-gray-500">Stripe</th>
                <th className="text-left px-4 py-3 font-medium text-gray-500">Updated</th>
              </tr>
            </thead>
            <tbody>
              {subscribers.map((s) => (
                <tr key={s.user_id} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-3 text-gray-700">{s.email || s.user_id.slice(0, 12) + '...'}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${
                      s.plan === 'free' ? 'bg-gray-100 text-gray-500'
                      : s.plan === 'starter' ? 'bg-blue-50 text-blue-700'
                      : s.plan === 'pro' ? 'bg-purple-50 text-purple-700'
                      : 'bg-amber-50 text-amber-700'
                    }`}>{s.plan}</span>
                  </td>
                  <td className="px-4 py-3 text-gray-700">{s.credits}</td>
                  <td className="px-4 py-3 text-gray-700">{s.project_count}</td>
                  <td className="px-4 py-3 text-gray-400 text-xs">
                    {s.stripe_customer_id ? (
                      <a href={`https://dashboard.stripe.com/customers/${s.stripe_customer_id}`}
                        target="_blank" rel="noopener noreferrer" className="hover:text-gray-700 hover:underline">
                        View ↗
                      </a>
                    ) : '—'}
                  </td>
                  <td className="px-4 py-3 text-gray-400">{new Date(s.updated_at).toLocaleDateString()}</td>
                </tr>
              ))}
              {subscribers.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400">No subscribers yet</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
