'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'

interface DnsRow { type: string; name: string; value: string; note?: string }
interface Conflict { name: string; pointsTo: string }
interface DomainState {
  domain: string | null
  live?: boolean
  wwwLive?: boolean | null
  conflicts?: Conflict[]
  records?: DnsRow[]
}

/** What currently answers for a name that should be reaching us.
 *
 *  This is deliberately free of provider names. The cause differs
 *  everywhere — a parking page, an old host, a redirect record, a default
 *  that came back on its own — but the instruction is always the same, and
 *  showing the value turns it into something the customer can search for in
 *  their own dashboard. */
function Conflicts({ items }: { items?: Conflict[] }) {
  if (!items?.length) return null
  return (
    <div className="mt-2 space-y-1">
      {items.map(c => (
        <p key={c.name} className="text-[11px] text-amber-700">
          {c.name} currently points to <span className="font-mono">{c.pointsTo}</span>. Please
          find the record holding that value and change it to the row below, rather than adding
          a second record with the same name.
        </p>
      ))}
    </div>
  )
}

/** One row of the table a customer copies into their registrar. The copy
 *  button is not decoration: the value is an address or a long machine name,
 *  and a single typo puts the domain in a broken state that looks identical
 *  to "not propagated yet". */
function Row({ row }: { row: DnsRow }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(row.value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard blocked — the value is on screen and can be selected.
    }
  }

  return (
    <div className="bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex gap-4 text-[11px]">
            <span><span className="text-gray-400">Type </span><span className="font-mono text-gray-900">{row.type}</span></span>
            <span><span className="text-gray-400">Name </span><span className="font-mono text-gray-900">{row.name}</span></span>
          </div>
          <div className="text-[11px]">
            <span className="text-gray-400">Value </span>
            <span className="font-mono text-gray-900 break-all">{row.value}</span>
          </div>
          {row.note && <p className="text-[10px] text-gray-400">{row.note}</p>}
        </div>
        <button
          onClick={copy}
          className="shrink-0 text-[11px] px-2 py-1 rounded-md border border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  )
}

/** Everything a customer needs to put their site on their own address:
 *  type it in, copy the rows into their registrar, and wait.
 *
 *  Two things about the checking are deliberate. It refreshes on its own,
 *  because someone who has just edited DNS has no idea when to press
 *  anything — but it stops after ten minutes, since DNS can take a day and
 *  a page left open overnight should not sit there calling an API. And the
 *  button is here because waiting passively with no control is the thing
 *  people complain about; only the button asks Vercel to re-check
 *  ownership, which is capped for the whole account rather than per
 *  customer. */
export default function CustomDomain({ projectId }: { projectId: string }) {
  const [state, setState] = useState<DomainState | null>(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const [justConnected, setJustConnected] = useState(false)
  const [autoChecks, setAutoChecks] = useState(0)
  const [showRecords, setShowRecords] = useState(false)
  const wasLive = useRef(false)

  const call = useCallback(async (method: string, body?: unknown, verify = false) => {
    const { data } = await supabase.auth.getSession()
    const token = data.session?.access_token
    const query = `projectId=${encodeURIComponent(projectId)}${verify ? '&verify=1' : ''}`
    const res = await fetch(`/api/domain?${query}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { ok: res.ok, json: await res.json().catch(() => ({})) }
  }, [projectId])

  const refresh = useCallback(async (verify = false) => {
    const { ok, json } = await call('GET', undefined, verify)
    if (ok) setState(json)
  }, [call])

  useEffect(() => { refresh() }, [refresh])

  // Twenty auto-checks at thirty seconds each: ten minutes, then it stops
  // and leaves the button.
  useEffect(() => {
    if (!state?.domain || state.live || autoChecks >= 20) return
    const timer = setTimeout(() => {
      setAutoChecks(n => n + 1)
      refresh()
    }, 30000)
    return () => clearTimeout(timer)
  }, [state?.domain, state?.live, autoChecks, refresh])

  // The canonical tag is written at publish time, so a site published before
  // the domain went live still points search engines at the subdomain.
  useEffect(() => {
    if (state?.live && !wasLive.current) setJustConnected(true)
    wasLive.current = !!state?.live
  }, [state?.live])

  async function connect() {
    setBusy(true); setError('')
    const { ok, json } = await call('POST', { projectId, domain: input })
    setBusy(false)
    if (!ok) {
      const messages: Record<string, string> = {
        invalid_domain: 'Please enter a domain like example.com.',
        reserved_domain: 'Please use a domain you own.',
        domain_taken: 'That domain is already connected to another site.',
        not_published: 'Please publish the site first, then connect a domain.',
        upgrade_required: 'Connecting a domain is part of the paid plan.',
        vercel_auth: 'Domains are not set up correctly on this site yet. Please get in touch.',
        vercel_plan: 'This site cannot take more domains right now. Please get in touch.',
        too_many_requests: 'Too many domains added just now. Please try again in a few minutes.',
        vercel_rejected: 'That domain could not be added — please check the spelling.',
        not_configured: 'Domains are not set up on this site yet.',
      }
      // The detail line is a debugging aid. Please remove both it and the
      // paragraph below once domains are working.
      const detail = json.detail ? ` (${json.detail})` : ''
      setError((messages[json.error as string] || 'Something went wrong — please try again.') + detail)
      return
    }
    setState(json); setInput(''); setAutoChecks(0)
  }

  async function checkNow() {
    setChecking(true)
    await refresh(true)
    setChecking(false)
    setAutoChecks(0)
  }

  async function disconnect() {
    setBusy(true)
    await call('DELETE')
    setBusy(false)
    setState({ domain: null })
    setJustConnected(false)
  }

  if (!state) return null

  if (!state.domain) {
    return (
      <div className="mt-5 pt-5 border-t border-gray-100">
        <label className="block text-xs font-medium text-gray-600 mb-1.5">Use your own domain (optional)</label>
        <div className="flex gap-2">
          <input
            value={input}
            onChange={e => { setInput(e.target.value); setError('') }}
            placeholder="example.com"
            className="flex-1 px-3 py-2.5 text-sm border border-gray-200 rounded-xl outline-none focus:border-gray-400"
          />
          <button
            onClick={connect}
            disabled={busy || !input.trim()}
            className="px-4 py-2.5 rounded-xl text-sm border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {busy ? 'Adding…' : 'Connect'}
          </button>
        </div>
        <p className="text-[11px] text-gray-400 mt-1.5">
          A domain you already bought. Your .creapp.dev address keeps working either way.
        </p>
        {error && <p className="text-xs text-red-600 mt-2">{error}</p>}
      </div>
    )
  }

  return (
    <div className="mt-5 pt-5 border-t border-gray-100">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-gray-600">{state.domain}</span>
        <button onClick={disconnect} disabled={busy} className="text-[11px] text-gray-400 underline hover:text-gray-600">
          Remove
        </button>
      </div>

      {state.live ? (
        <>
          <p className="text-xs text-emerald-600">Live at https://{state.domain}</p>
          {state.wwwLive === false && (
            <>
              <p className="text-[11px] text-amber-700 mt-1.5">
                www.{state.domain} is not reaching us yet, so the www row below is still needed.
              </p>
              <Conflicts items={state.conflicts} />
            </>
          )}
          {justConnected && (
            <p className="text-[11px] text-gray-500 mt-1.5">
              Please press Publish once more so search engines treat this as the main address.
            </p>
          )}
          {/* The first record is enough to make the site live, so this panel
              used to switch to the green state and take the remaining rows
              off screen mid-copy. They stay reachable now: the www row is a
              second, separate record, and without it www keeps going
              wherever it went before. */}
          <button
            onClick={() => setShowRecords(v => !v)}
            className="mt-2 text-[11px] text-gray-500 underline hover:text-gray-700"
          >
            {showRecords ? 'Hide DNS records' : 'Show DNS records'}
          </button>
          {showRecords && (
            <>
              <p className="text-[11px] text-gray-500 mt-2">
                Please keep all of these in place. Each row is separate — if the www row is
                missing, www may still be served by your previous host rather than by us.
              </p>
              <div className="space-y-1.5 mt-1.5">
                {state.records?.map((r, i) => <Row key={i} row={r} />)}
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <p className="text-xs text-gray-500 mb-2.5">
            Please sign in where you bought the domain, open its DNS settings, and add these.
          </p>

          <Conflicts items={state.conflicts} />

          <div className="space-y-1.5 mt-2">
            {state.records?.map((r, i) => <Row key={i} row={r} />)}
          </div>

          <div className="flex items-center gap-3 mt-2.5">
            <button
              onClick={checkNow}
              disabled={checking}
              className="text-[11px] px-2.5 py-1.5 rounded-md border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
            >
              {checking ? 'Checking…' : 'Check now'}
            </button>
            <span className="text-[11px] text-gray-400">
              {autoChecks >= 20
                ? 'Please press check when the records are in.'
                : 'Checking every so often on its own.'}
            </span>
          </div>

          <div className="mt-2.5 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            <p className="text-[11px] text-amber-800 leading-relaxed">
              A subdomain usually works within the hour. A whole domain can take up to two days.
              A name can only have one owner, so if a row above will not take effect, something
              else already holds that name — please change that record rather than adding a
              second one with the same name. Two other things block the certificate: a proxy
              sitting in front of the domain, which needs turning off for these rows, and a CAA
              record that does not allow Let&apos;s Encrypt.
            </p>
          </div>
        </>
      )}
    </div>
  )
}
