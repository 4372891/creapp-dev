// lib/ownAi.ts
//
// Builds a site in the BROWSER, on the visitor's own AI account (through
// TensorPass AI Connect, see lib/aiConnect.ts), with exactly the same prompts
// as the server path (lib/prompts.ts).
//
// Every request is made in short rounds that continue automatically:
//   - AI Wallet in Firefox stops an answer after about 31 seconds
//     (tensorpass/aiconnect#1596), so each round asks for at most
//     ROUND_TOKENS tokens and normally ends well before that;
//   - Claude 4.6 and later refuse "prefill", so a round continues with the
//     text so far as the AI's earlier reply plus a user message (see
//     CONTINUE_PROMPT in lib/prompts.ts);
//   - a round that gets cut off anyway (wallet stopped, network) loses
//     nothing: the next round carries on from its last character.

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

/** Tokens per round. At the speeds measured on a Claude plan (~13,000
 *  characters in 30 s) a round takes about 15 s. */
const ROUND_TOKENS = 2500
/** A 24,000-token page is about 10 rounds; this leaves room for interruptions. */
const MAX_ROUNDS = 16
/** Rounds in a row that bring no text before giving up. */
const MAX_EMPTY_ROUNDS = 3
/** Ignored: the visitor picks the model in their wallet. */
const MODEL_HINT = 'claude-sonnet-5'

export interface RoundOptions {
  signal?: AbortSignal
  /** Called as text arrives, with the total number of characters so far. */
  onProgress?: (characters: number) => void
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
  request: { system: string; userContent: string },
  opts: RoundOptions = {}
): Promise<{ text: string; complete: boolean }> {
  const { signal, onProgress } = opts
  const original: Anthropic.MessageParam = { role: 'user', content: request.userContent }
  let full = ''
  let emptyRounds = 0
  let lastError: unknown = null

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
    try {
      const stream = ai.messages.stream(
        { model: MODEL_HINT, max_tokens: ROUND_TOKENS, system: request.system, messages },
        { signal }
      )
      stream.on('text', (delta) => {
        chunk += delta
        onProgress?.(full.length + chunk.length)
      })
      const msg = await stream.finalMessage()
      stop = msg.stop_reason ?? 'end_turn'
    } catch (err) {
      if (signal?.aborted) throw abortError()
      const status = statusOf(err)
      // Not connected, declined, out of plan, bad request: another round
      // would get the same answer, so stop here.
      if (status !== undefined && status >= 400 && status < 500) throw err
      // Anything else interrupted the answer: keep what arrived and continue.
      lastError = err
    }

    full = joinContinuation(full, chunk)

    if (stop && stop !== 'max_tokens') return { text: full, complete: true }

    if (chunk) emptyRounds = 0
    else if (++emptyRounds >= MAX_EMPTY_ROUNDS) {
      // Nothing at all came back: report the AI's own error, not a vague
      // "incomplete" (for example "TensorPass cannot complete the request").
      if (!full && lastError) throw lastError
      break
    }
  }

  return { text: full, complete: false }
}

// ─── The five steps, mirroring lib/claude.ts ────────────────────

export async function stylesOwn(ai: Anthropic, prompt: string, opts?: RoundOptions): Promise<StylesResult> {
  const { text } = await generateRounds(ai, { system: STYLES_PROMPT, userContent: prompt }, opts)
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
    { system: PLAN_PROMPT, userContent: planUserContent(prompt, chosenStyle, siteType, facts, pageSelection) },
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
    { system: NAV_FOOTER_PROMPT, userContent: navFooterUserContent(plan, userPrompt) },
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
  const { text, complete } = await generateRounds(ai, { system, userContent: pageUserContent(plan, pageIndex) }, opts)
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
    { system: PAGE_PROMPT, userContent: editUserContent(currentHtml, request, plan) },
    opts
  )
  const html = extractHtml(text)
  const requireFooter = /<footer[\s>]/i.test(currentHtml)
  if (!complete || isCompletePage(html, requireFooter)) {
    throw new Error('That edit came out incomplete, so I left the page as it was. Please try asking again.')
  }
  return html
}
