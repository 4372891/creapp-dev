'use client'

// ── Own-AI test run (Step 1) ──
// A hidden page that builds ONE Creapp-style page in the browser, on the
// visitor's own AI account through TensorPass AI Connect. Nothing is saved
// and Creapp's own Anthropic key is never used.
//
// It answers the open questions before the real feature is built:
//   1. Which account and model actually answer (the wallet picks the model).
//   2. How long a page can get, and whether it finishes on its own.
//   3. Whether a page can be built in short rounds that auto-continue.
//
// Why rounds: Claude 4.6+ rejects "prefill" (finishing a partial reply), and
// AI Wallet in Firefox stops an answer after ~31 s. So the page is built in
// short rounds: each round sends the page so far as Claude's earlier reply,
// plus a user message asking it to continue. A cut-off round (token limit or
// wallet stop) loses nothing: the next round carries on from its last
// character.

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

// Each round asks for at most this many tokens, so it normally ends well
// before the ~31 s at which the Firefox wallet stops an answer.
const ROUND_TOKENS = 2500
const MAX_ROUNDS = 15
const MAX_EMPTY_FAILURES = 3

const CONTINUE_PROMPT =
  'Your previous reply was cut off before the end. Continue the HTML exactly where it stopped. ' +
  'Output ONLY the remaining part, starting with the very next character after where you stopped. ' +
  'Do not repeat anything already written, do not start over, no explanations, no backticks.'

function isCompleteHtml(text: string): boolean {
  return /<\/html>\s*$/i.test(text.trim())
}

/** Joins a continuation onto the page so far, dropping a stray code fence
 *  and any part the model repeated from the end of the previous round. */
function joinParts(full: string, next: string): string {
  const cleaned = next.replace(/^\s*```(?:html)?\s*\n?/i, '')
  if (!full) return cleaned
  const max = Math.min(400, full.length, cleaned.length)
  for (let k = max; k >= 20; k--) {
    if (full.endsWith(cleaned.slice(0, k))) return full + cleaned.slice(k)
  }
  return full + cleaned
}

/** Keeps only <!DOCTYPE ...> ... </html>, like extractHtml in lib/claude.ts. */
function extractHtml(raw: string): string {
  let text = raw.replace(/^\s*```(?:html)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
  const start = text.indexOf('<!DOCTYPE')
  if (start > 0) text = text.slice(start)
  const end = text.toLowerCase().lastIndexOf('</html>')
  if (end !== -1) text = text.slice(0, end + '</html>'.length)
  return text
}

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

  // ── Test 2: build the page in short rounds that auto-continue ──
  async function runRounds() {
    setBusy(true)
    setHtml('')
    setChars(0)
    setLog([])
    startRef.current = Date.now()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    note(`TEST 2: build in rounds of up to ${ROUND_TOKENS} tokens, auto-continue`)
    const user = { role: 'user' as const, content: `Build the home page for: ${description}` }
    let full = ''
    let emptyFailures = 0
    try {
      const ai = anthropic()
      for (let round = 1; round <= MAX_ROUNDS; round++) {
        const messages: Anthropic.MessageParam[] = full
          ? [
              user,
              // The page so far, as Claude's earlier reply (not a prefill: a user message follows).
              { role: 'assistant', content: full.replace(/\s+$/, '') },
              { role: 'user', content: CONTINUE_PROMPT },
            ]
          : [user]

        let chunk = ''
        let stop = ''
        const roundStart = Date.now()
        try {
          const stream = ai.messages.stream(
            { model: 'claude-sonnet-5', max_tokens: ROUND_TOKENS, system: SYSTEM, messages },
            { signal: ctrl.signal }
          )
          stream.on('text', (delta) => {
            chunk += delta
            setChars(full.length + chunk.length)
          })
          const msg = await stream.finalMessage()
          stop = msg.stop_reason ?? 'unknown'
          if (round === 1) note(`model reported: ${msg.model}`)
        } catch (err) {
          if (ctrl.signal.aborted) throw err
          stop = `interrupted (${errorText(err)})`
        }

        full = joinParts(full, chunk)
        const secs = Math.round((Date.now() - roundStart) / 100) / 10
        note(`round ${round}: +${chunk.length} characters in ${secs}s (total ${full.length}) · ${stop}`)

        if (isCompleteHtml(full)) {
          note(`DONE in ${round} round(s): ${full.length} characters, page ends with </html>`)
          break
        }
        if (!chunk) {
          emptyFailures++
          if (emptyFailures >= MAX_EMPTY_FAILURES) {
            note(`STOPPED: ${MAX_EMPTY_FAILURES} rounds in a row brought no text`)
            break
          }
        } else {
          emptyFailures = 0
        }
        if (round === MAX_ROUNDS) note(`STOPPED: reached ${MAX_ROUNDS} rounds without </html>`)
      }
    } catch (err) {
      note(`FAILED → ${errorText(err)}`)
    } finally {
      const page = extractHtml(full)
      note(`final page: ${page.length} characters · complete: ${isCompleteHtml(page) ? 'YES' : 'NO'}`)
      if (page) setHtml(page)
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
            onClick={runRounds}
          >
            Test 2: build in rounds (auto-continue)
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
