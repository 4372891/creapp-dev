// lib/ownAi.ts
//
// Builds a site in the BROWSER, on the visitor's own AI account (through
// TensorPass AI Connect, see lib/aiConnect.ts), with exactly the same prompts
// as the server path (lib/prompts.ts).
//
// Each step asks for its full length in ONE request (the same token limits
// as the server path), because every request counts against the visitor's
// AI limits — a TensorPass account without a plan, for example, gets 5 free
// answers a week. When an answer is cut off anyway, the next round carries
// on from its last character, so nothing is lost:
//   - AI Wallet in Firefox stops an answer after about 31 seconds
//     (tensorpass/aiconnect#1596): a page then takes ~2 rounds;
//   - an answer can hit its token limit, or the network can drop;
//   - Claude 4.6 and later refuse "prefill", so a round continues with the
//     text so far as the AI's earlier reply plus a user message (see
//     CONTINUE_PROMPT in lib/prompts.ts).

import Anthropic from '@anthropic-ai/sdk'
import { SiteFacts, SiteType } from './recipes'
import {
  STYLES_PROMPT,
  PLAN_PROMPT,
  NAV_FOOTER_PROMPT,
  PAGE_PROMPT,
  CONTINUE_PROMPT,
  joinContinuation,
  extractHtml,
  isCompletePage,
  parseStyles,
  planUserContent,
  parsePlan,
  siteContextBlock,
  navFooterUserContent,
  parseNavFooter,
  pageUserContent,
  editUserContent,
  type StyleOption,
  type SitePlan,
  type StylesResult,
  type PageSelection,
} from './prompts'

/** Output limit of each step, as in lib/claude.ts. */
const TOKENS = { styles: 2500, plan: 3000, navFooter: 6000, page: 24000, edit: 24000 }
/** Rounds per step. A 24,000-token page cut every ~31 s (Firefox wallet)
 *  takes about 6; this leaves room for a few more interruptions. */
const MAX_ROUNDS = 10
/** After this long without a first word, tell the visitor (an AI Wallet
 *  window may be waiting for them). A hint only: slow answers can be normal. */
const SLOW_HINT_MS = 45_000
/** Wait before the one retry of a request that brought nothing back. */
const RETRY_DELAY_MS = 3_000
/** Ignored: the visitor picks the model in their wallet. */
const MODEL_HINT = 'claude-sonnet-5'

export interface RoundOptions {
  signal?: AbortSignal
  /** Called as text arrives, with the total number of characters so far. */
  onProgress?: (characters: number) => void
  /** true after SLOW_HINT_MS without a first word in a round, false once text
   *  arrives or the round ends. */
  onSlow?: (slow: boolean) => void
}

/** What a failure asks of the visitor:
 *  'limit'   — the account is out of answers, credit or plan (429, 402);
 *  'connect' — the AI must be connected, unlocked or approved (401, 403);
 *  'other'   — anything else: trying again may help. */
export type OwnAiFailureKind = 'limit' | 'connect' | 'other'

export function classifyOwnAiError(err: unknown): OwnAiFailureKind {
  const status = statusOf(err)
  if (status === 429 || status === 402) return 'limit'
  if (status === 401 || status === 403) return 'connect'
  return 'other'
}

/** Waits, unless the build is stopped first. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    function onAbort() { clearTimeout(timer); reject(abortError()) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function abortError(): Error {
  const e = new Error('Build stopped')
  e.name = 'AbortError'
  return e
}

function statusOf(err: unknown): number | undefined {
  const s = (err as { status?: unknown } | null)?.status
  return typeof s === 'number' ? s : undefined
}

/** A plain-language message for an error from the visitor's AI. The wallet's
 *  own messages are already written for people, so they are passed through. */
export function ownAiErrorMessage(err: unknown): string {
  if (statusOf(err) === 401) {
    return 'Your AI is not connected to Creapp yet. Tap "Connect your AI" and try again.'
  }
  const e = err as { message?: string; error?: { message?: string; error?: { message?: string } } } | null
  const inner = e?.error?.error?.message || e?.error?.message
  if (inner) return inner
  const raw = e?.message || String(err)
  const quoted = raw.match(/"message"\s*:\s*"([^"]+)"/)
  return quoted ? quoted[1] : raw
}

/** Runs one request in rounds until the AI finishes. `complete` is false when
 *  it never reached its natural end within the rounds. */
export async function generateRounds(
  ai: Anthropic,
  request: { system: string; userContent: string; maxTokens: number },
  opts: RoundOptions = {}
): Promise<{ text: string; complete: boolean }> {
  const { signal, onProgress, onSlow } = opts
  const original: Anthropic.MessageParam = { role: 'user', content: request.userContent }
  let full = ''
  // A request that brings nothing back (for example "Claude could not be
  // reached") is tried once more after a short pause, then reported.
  let retried = false

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (signal?.aborted) throw abortError()

    const messages: Anthropic.MessageParam[] = full
      ? [
          original,
          // The text so far, as the AI's earlier reply. A user message
          // follows, so this is not a prefill.
          { role: 'assistant', content: full.replace(/\s+$/, '') },
          { role: 'user', content: CONTINUE_PROMPT },
        ]
      : [original]

    let chunk = ''
    let stop: string | null = null
    let slowTimer: ReturnType<typeof setTimeout> | undefined = onSlow
      ? setTimeout(() => onSlow(true), SLOW_HINT_MS)
      : undefined
    try {
      const stream = ai.messages.stream(
        { model: MODEL_HINT, max_tokens: request.maxTokens, system: request.system, messages },
        { signal }
      )
      stream.on('text', (delta) => {
        if (slowTimer) { clearTimeout(slowTimer); slowTimer = undefined; onSlow?.(false) }
        chunk += delta
        onProgress?.(full.length + chunk.length)
      })
      const msg = await stream.finalMessage()
      stop = msg.stop_reason ?? 'end_turn'
    } catch (err) {
      if (signal?.aborted) throw abortError()
      if (!chunk) {
        const status = statusOf(err)
        // A refusal (out of answers, not connected, locked, declined, bad
        // request) gets the same answer again: report it now.
        if (status !== undefined && status >= 400 && status < 500) throw err
        // Nothing came back for another reason: one more try after a pause.
        if (retried) throw err
        retried = true
        await pause(RETRY_DELAY_MS, signal)
        continue
      }
      // Cut off after some text (the Firefox wallet's ~31 s stop, a dropped
      // connection): keep what arrived and continue from there.
    } finally {
      if (slowTimer) clearTimeout(slowTimer)
      onSlow?.(false)
    }

    if (chunk) retried = false
    full = joinContinuation(full, chunk)

    if (stop && stop !== 'max_tokens') return { text: full, complete: true }
  }

  return { text: full, complete: false }
}

// ─── The five steps, mirroring lib/claude.ts ────────────────────

export async function stylesOwn(ai: Anthropic, prompt: string, opts?: RoundOptions): Promise<StylesResult> {
  const { text } = await generateRounds(ai, { system: STYLES_PROMPT, userContent: prompt, maxTokens: TOKENS.styles }, opts)
  return parseStyles(text)
}

export async function planOwn(
  ai: Anthropic,
  args: {
    prompt: string
    chosenStyle?: StyleOption
    siteType?: SiteType
    facts?: SiteFacts
    pageSelection?: PageSelection
  },
  opts?: RoundOptions
): Promise<SitePlan> {
  const { prompt, chosenStyle, siteType, facts, pageSelection } = args
  const { text } = await generateRounds(
    ai,
    { system: PLAN_PROMPT, userContent: planUserContent(prompt, chosenStyle, siteType, facts, pageSelection), maxTokens: TOKENS.plan },
    opts
  )
  return parsePlan(text, prompt, chosenStyle, siteType, facts, pageSelection)
}

export async function navFooterOwn(
  ai: Anthropic,
  plan: SitePlan,
  userPrompt: string,
  opts?: RoundOptions
): Promise<{ navHtml: string; footerHtml: string }> {
  const { text, complete } = await generateRounds(
    ai,
    { system: NAV_FOOTER_PROMPT, userContent: navFooterUserContent(plan, userPrompt), maxTokens: TOKENS.navFooter },
    opts
  )
  const parts = parseNavFooter(text, complete)
  if (!parts) throw new Error('The menu and footer came out incomplete. Please try again.')
  return parts
}

/** One page, complete from <!DOCTYPE html> to </html>, or an error. */
export async function pageOwn(
  ai: Anthropic,
  plan: SitePlan,
  pageIndex: number,
  navHtml: string,
  footerHtml: string,
  opts?: RoundOptions
): Promise<string> {
  const system = `${PAGE_PROMPT}\n\n${siteContextBlock(plan, navHtml, footerHtml)}`
  const { text, complete } = await generateRounds(ai, { system, userContent: pageUserContent(plan, pageIndex), maxTokens: TOKENS.page }, opts)
  const html = extractHtml(text)
  if (!complete || isCompletePage(html, true)) {
    throw new Error(`The "${plan.pages[pageIndex]?.name || 'page'}" page came out incomplete. Please try again.`)
  }
  return html
}

/** The edited page, complete, or an error. */
export async function editOwn(
  ai: Anthropic,
  currentHtml: string,
  request: string,
  plan?: SitePlan,
  opts?: RoundOptions
): Promise<string> {
  const { text, complete } = await generateRounds(
    ai,
    { system: PAGE_PROMPT, userContent: editUserContent(currentHtml, request, plan), maxTokens: TOKENS.edit },
    opts
  )
  const html = extractHtml(text)
  const requireFooter = /<footer[\s>]/i.test(currentHtml)
  if (!complete || isCompletePage(html, requireFooter)) {
    throw new Error('That edit came out incomplete, so I left the page as it was. Please try asking again.')
  }
  return html
}
