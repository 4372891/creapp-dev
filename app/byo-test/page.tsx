'use client'

// ── Own-AI test run (Step 1) ──
// A hidden page that builds ONE Creapp-style page in the browser, on the
// visitor's own AI account through TensorPass AI Connect. Nothing is saved
// and Creapp's own Anthropic key is never used.
//
// It answers the open questions before the real feature is built:
//   1. Which account and model actually answer (the wallet picks the model).
//   2. How long a page can get, and whether it finishes on its own.
//   3. Whether "continue a cut-off page" (assistant prefill) works.

import { useEffect, useRef, useState } from 'react'
import Anthropic from '@anthropic-ai/sdk'
import { AiConnect, type ConnectionState } from '@tensorpass/aiconnect'

const SITE_KEY = process.env.NEXT_PUBLIC_TENSORPASS_SITE_KEY || ''

// A shortened version of Creapp's page prompt (lib/claude.ts), enough to
// produce a realistic, long page.
const SYSTEM = `You are a great web developer. Generate a COMPLETE, single HTML file for the home page of a small business website. The page should look bold, modern, and clean.

Rules:
- Output ONLY the raw HTML. No markdown, no backticks, no explanation.
- Always include <!DOCTYPE html> and a full valid HTML structure, ending with </html>.
- Use Tailwind CSS via CDN: <script src="https://cdn.tailwindcss.com"></script>
- Import one Google Font via <link> in the <head>.
- Include a header with navigation, 5-7 strong sections, and a footer.
- Every photo is an <img> pointing at https://picsum.photos/seed/UNIQUE-KEYWORD/800/600 with a descriptive alt text.
- NEVER invent phone numbers, emails, street addresses, opening hours or prices. If a detail is not given, leave it out.
- No custom <script> blocks besides the Tailwind CDN.`

const DEFAULT_DESCRIPTION =
  'Luna Bakery, a small family bakery that bakes sourdough bread, croissants and custom birthday cakes every morning.'

type Line = { t: number; text: string }

function errorText(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { status?: number; message?: string; name?: string }
    return `${e.name || 'Error'}${e.status ? ` (status ${e.status})` : ''}: ${e.message || String(err)}`
  }
  return String(err)
}

export default function ByoTestPage() {
  const clientRef = useRef<AiConnect | null>(null)
  const [state, setState] = useState<ConnectionState>({ status: 'checking' })
  const [description, setDescription] = useState(DEFAULT_DESCRIPTION)
  const [busy, setBusy] = useState(false)
  const [chars, setChars] = useState(0)
  const [html, setHtml] = useState('')
  const [log, setLog] = useState<Line[]>([])
  const [copied, setCopied] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const startRef = useRef(0)

  // One AI Connect client per page load, created in the browser only.
  useEffect(() => {
    const client = new AiConnect({ siteKey: SITE_KEY })
    clientRef.current = client
    setState(client.state)
    return client.subscribe(() => setState(client.state))
  }, [])

  function note(text: string) {
    const t = startRef.current ? Math.round((Date.now() - startRef.current) / 100) / 10 : 0
    setLog((l) => [...l, { t, text }])
  }

  function anthropic(): Anthropic {
    const client = clientRef.current
    if (!client) throw new Error('AI Connect is not ready yet')
    // AI Connect's sdkOptions = { apiKey: 'aiwallet', fetch, dangerouslyAllowBrowser: true }.
    // The cast only bridges type differences between SDK versions.
    const options = { ...client.sdkOptions, maxRetries: 0 } as unknown as ConstructorParameters<typeof Anthropic>[0]
    return new Anthropic(options)
  }

  // ── Test 1: build one full page ──
  async function runBuild() {
    setBusy(true)
    setHtml('')
    setChars(0)
    setLog([])
    startRef.current = Date.now()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    note('TEST 1: build a full page (max_tokens 24000)')
    let text = ''
    try {
      const stream = anthropic().messages.stream(
        {
          model: 'claude-sonnet-5', // ignored: the wallet decides the model
          max_tokens: 24000,
          system: SYSTEM,
          messages: [{ role: 'user', content: `Build the home page for: ${description}` }],
        },
        { signal: ctrl.signal }
      )
      let first = true
      stream.on('text', (delta) => {
        if (first) {
          note('first text arrived')
          first = false
        }
        text += delta
        setChars(text.length)
      })
      const msg = await stream.finalMessage()
      note(`model reported: ${msg.model}`)
      note(`stop_reason: ${msg.stop_reason}`)
      note(`output tokens: ${msg.usage?.output_tokens ?? 'n/a'} · characters: ${text.length}`)
      note(`ends with </html>: ${/<\/html>\s*$/i.test(text.trim()) ? 'YES' : 'NO'}`)
      setHtml(text)
    } catch (err) {
      note(`FAILED after ${text.length} characters → ${errorText(err)}`)
      if (text) setHtml(text)
    } finally {
      setBusy(false)
      abortRef.current = null
    }
  }

  // ── Test 2: does "continue where you stopped" (prefill) work? ──
  async function runContinue() {
    setBusy(true)
    setLog([])
    startRef.current = Date.now()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    note('TEST 2: continue a cut-off page (assistant prefill)')
    try {
      const ai = anthropic()
      const user = { role: 'user' as const, content: `Build the home page for: ${description}` }

      // Step A: ask for a deliberately short answer so it gets cut off.
      const partMsg = await ai.messages.stream(
        { model: 'claude-sonnet-5', max_tokens: 600, system: SYSTEM, messages: [user] },
        { signal: ctrl.signal }
      ).finalMessage()
      const part = partMsg.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
        .replace(/\s+$/, '')
      note(`A) model: ${partMsg.model} · stop_reason: ${partMsg.stop_reason} · ${part.length} characters`)
      if (partMsg.stop_reason !== 'max_tokens') {
        note('A) the account ignored the 600-token limit, so the answer was not cut off (that is fine: it means long pages finish in one go on this account)')
      }

      // Step B: send the cut-off text back as the start of the AI's reply.
      const contMsg = await ai.messages.stream(
        {
          model: 'claude-sonnet-5',
          max_tokens: 800,
          system: SYSTEM,
          messages: [user, { role: 'assistant', content: part }],
        },
        { signal: ctrl.signal }
      ).finalMessage()
      const cont = contMsg.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
      const restarted = /^\s*(```|<!DOCTYPE|<html)/i.test(cont)
      note(`B) stop_reason: ${contMsg.stop_reason} · ${cont.length} characters`)
      note(`B) last 80 characters of A: ${JSON.stringify(part.slice(-80))}`)
      note(`B) first 120 characters of B: ${JSON.stringify(cont.slice(0, 120))}`)
      note(
        restarted
          ? 'RESULT: B started over from the top → continuing with prefill does NOT work on this account'
          : 'RESULT: B picked up where A stopped → continuing with prefill WORKS on this account'
      )
    } catch (err) {
      note(`FAILED → ${errorText(err)}`)
    } finally {
      setBusy(false)
      abortRef.current = null
    }
  }

  function results(): string {
    const who = state.status === 'connected' ? `${state.providerName} · ${state.model || 'default model'}` : state.status
    return [`Connection: ${who}`, `Browser: ${navigator.userAgent}`, ...log.map((l) => `[${l.t}s] ${l.text}`)].join('\n')
  }

  async function copyResults() {
    await navigator.clipboard.writeText(results())
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const connected = state.status === 'connected'
  const client = clientRef.current

  return (
    <main className="mx-auto max-w-3xl px-5 py-10 text-gray-900">
      <h1 className="text-2xl font-semibold">Own-AI test run</h1>
      <p className="mt-1 text-sm text-gray-500">
        Builds one page on your own AI account through TensorPass AI Connect. Nothing is saved.
      </p>

      {!SITE_KEY && (
        <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          NEXT_PUBLIC_TENSORPASS_SITE_KEY is not set in this deployment.
        </p>
      )}

      {/* 1. Connection */}
      <section className="mt-6 rounded-xl border border-gray-200 p-4">
        <h2 className="font-medium">1. Connect your AI</h2>
        <p className="mt-1 text-sm">
          Status: <strong>{state.status}</strong>
          {connected && (
            <>
              {' '}· {state.providerName} · {state.model || 'default model'}
            </>
          )}
          {state.status === 'error' && <> · {state.message}</>}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {!connected && (
            <button
              className="btn-dark rounded-lg px-4 py-2 text-sm"
              disabled={!client || state.status === 'connecting'}
              onClick={() => client?.connect().catch((e) => note(`connect failed → ${errorText(e)}`))}
            >
              Connect AI Wallet
            </button>
          )}
          {!connected &&
            client?.webAccounts.map((id) => (
              <button
                key={id}
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm"
                onClick={() => client.signIn(id).catch((e) => note(`sign-in failed → ${errorText(e)}`))}
              >
                Sign in with {id}
              </button>
            ))}
          {connected && (
            <button className="rounded-lg border border-gray-300 px-4 py-2 text-sm" onClick={() => client?.disconnect()}>
              Disconnect
            </button>
          )}
        </div>
        {state.status === 'noWallet' && (
          <p className="mt-2 text-xs text-gray-500">
            No AI Wallet found in this browser. Install it from tensorpass.app, then reload this page.
          </p>
        )}
      </section>

      {/* 2. Tests */}
      <section className="mt-4 rounded-xl border border-gray-200 p-4">
        <h2 className="font-medium">2. Run the tests</h2>
        <label className="mt-2 block text-sm text-gray-600">Site description</label>
        <textarea
          className="mt-1 w-full rounded-lg border border-gray-300 p-2 text-sm"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-dark rounded-lg px-4 py-2 text-sm" disabled={!connected || busy} onClick={runBuild}>
            Test 1: build a page
          </button>
          <button
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm"
            disabled={!connected || busy}
            onClick={runContinue}
          >
            Test 2: continue a cut-off page
          </button>
          {busy && (
            <button className="rounded-lg border border-gray-300 px-4 py-2 text-sm" onClick={() => abortRef.current?.abort()}>
              Stop
            </button>
          )}
        </div>
        {busy && <p className="mt-2 text-sm text-gray-500">Working… {chars.toLocaleString()} characters so far</p>}
      </section>

      {/* 3. Results */}
      {log.length > 0 && (
        <section className="mt-4 rounded-xl border border-gray-200 p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">3. Results</h2>
            <button className="rounded-lg border border-gray-300 px-3 py-1 text-sm" onClick={copyResults}>
              {copied ? 'Copied!' : 'Copy results'}
            </button>
          </div>
          <pre className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-gray-50 p-3 text-xs">
            {log.map((l) => `[${l.t}s] ${l.text}`).join('\n')}
          </pre>
        </section>
      )}

      {html && (
        <section className="mt-4">
          <h2 className="font-medium">Preview</h2>
          <iframe
            title="Generated page preview"
            className="mt-2 h-[700px] w-full rounded-xl border border-gray-200"
            sandbox="allow-scripts"
            srcDoc={html}
          />
        </section>
      )}
    </main>
  )
}
