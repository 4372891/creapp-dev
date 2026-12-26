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

// The prompts, the request text of each step and the parsing of each answer
// live in lib/prompts.ts, shared with the browser's own-AI path
// (lib/ownAi.ts). This file only runs them on Creapp's own Anthropic key.
export type { StyleOption, SitePlan, GeneratedPage, StylesResult } from './prompts'

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY!,
})

// ─── Models ─────────────────────────────────────────────────────
// Heavy HTML generation runs on Sonnet 5 ($2/$10 per MTok intro pricing,
// $3/$15 from Sept 2026 — vs Opus 4.6 at $5/$25 and far shorter outputs).
// Cheap structured JSON steps (styles, plan) run on Haiku 4.5 ($1/$5).
// Both can be overridden via env vars without redeploying code.
const PAGE_MODEL = process.env.ANTHROPIC_PAGE_MODEL || 'claude-sonnet-5'
const CHEAP_MODEL = process.env.ANTHROPIC_CHEAP_MODEL || 'claude-haiku-4-5'

/** Thrown when the model could not produce a complete page within the
 *  continuation rounds / time budget. Routes catch this, refund credits,
 *  and return a retryable error — a truncated page is NEVER returned. */
export class GenerationIncompleteError extends Error {
  constructor(detail: string) {
    super(`generation_incomplete: ${detail}`)
    this.name = 'GenerationIncompleteError'
  }
}

// ─── Truncation-proof generation ────────────────────────────────
// Streams each request (no long non-streaming HTTP calls that risk being
// dropped), detects real truncation via stop_reason === 'max_tokens', then
// continues, looping until the model finishes, we run out of rounds, or we
// hit the time budget.
//
// How it continues: Claude 4.6 and later reject "prefill" (ending the
// request with the partial answer for the model to finish) with a 400 error.
// So a continuation round sends the partial answer as an EARLIER assistant
// message, followed by a user message asking to carry on (CONTINUE_PROMPT),
// and joinContinuation() stitches the parts together.

interface GenResult {
  text: string
  complete: boolean
}

type SystemParam = string | Anthropic.TextBlockParam[]

async function generateComplete(opts: {
  model: string
  system: SystemParam
  userContent: string
  maxTokens: number
  maxRounds?: number
  /** Epoch ms after which no NEW continuation round may start.
   *  Keeps us safely inside Vercel's function duration limit. */
  deadline?: number
}): Promise<GenResult> {
  const { model, system, userContent, maxTokens, deadline } = opts
  const maxRounds = opts.maxRounds ?? 3

  const originalUser: Anthropic.MessageParam = { role: 'user', content: userContent }
  let full = ''

  for (let round = 0; round <= maxRounds; round++) {
    // Don't start a round we may not have time to finish.
    if (deadline && Date.now() > deadline - 15_000 && full) {
      break
    }

    const messages: Anthropic.MessageParam[] = full
      ? [
          originalUser,
          { role: 'assistant', content: full.replace(/\s+$/, '') },
          { role: 'user', content: CONTINUE_PROMPT },
        ]
      : [originalUser]

    const stream = anthropic.messages.stream({
      model,
      max_tokens: maxTokens,
      system,
      messages,
    })
    const res = await stream.finalMessage()

    const chunk = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')

    full = joinContinuation(full, chunk)

    if (res.stop_reason !== 'max_tokens') {
      return { text: full, complete: true }
    }
    // else: hit the cap — loop and continue.
  }

  // Still truncated after maxRounds / out of time — flag incomplete.
  // Callers must NEVER ship this as a finished page.
  return { text: full, complete: false }
}

// ─── Step 0: Generate 3 style options ───────────────────────────

export async function generateStyles(userPrompt: string): Promise<StylesResult> {
  const { text } = await generateComplete({
    model: CHEAP_MODEL,
    system: STYLES_PROMPT,
    userContent: userPrompt,
    maxTokens: 2500,
  })
  return parseStyles(text)
}

// ─── Step 1: Plan the site ──────────────────────────────────────

export async function planSite(
  userPrompt: string,
  chosenStyle?: StyleOption,
  siteType?: SiteType,
  facts?: SiteFacts,
  pageSelection?: PageSelection
): Promise<SitePlan> {
  const { text } = await generateComplete({
    model: CHEAP_MODEL,
    system: PLAN_PROMPT,
    userContent: planUserContent(userPrompt, chosenStyle, siteType, facts, pageSelection),
    maxTokens: 3000,
  })
  return parsePlan(text, userPrompt, chosenStyle, siteType, facts, pageSelection)
}

// ─── Step 1.5: Generate nav + footer ────────────────────────────

export async function generateNavFooter(
  plan: SitePlan,
  userPrompt?: string,
  deadline?: number
): Promise<{ navHtml: string; footerHtml: string }> {
  const { text, complete } = await generateComplete({
    model: PAGE_MODEL,
    system: NAV_FOOTER_PROMPT,
    userContent: navFooterUserContent(plan, userPrompt),
    maxTokens: 6000,
    deadline,
  })

  const parts = parseNavFooter(text, complete)
  if (!parts) {
    throw new GenerationIncompleteError('nav/footer generation did not produce both components')
  }
  return parts
}

// ─── Step 2: Generate one page ──────────────────────────────────

export async function generatePage(
  plan: SitePlan,
  pageIndex: number,
  navHtml: string,
  footerHtml: string,
  deadline?: number
): Promise<string> {
  // Static instructions + per-site context are cache-marked system blocks;
  // only the small per-page part changes between the calls of a build.
  const system: Anthropic.TextBlockParam[] = [
    { type: 'text', text: PAGE_PROMPT, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: siteContextBlock(plan, navHtml, footerHtml), cache_control: { type: 'ephemeral' } },
  ]

  const { text, complete } = await generateComplete({
    model: PAGE_MODEL,
    system,
    userContent: pageUserContent(plan, pageIndex),
    maxTokens: 24000,
    maxRounds: 3,
    deadline,
  })

  const html = extractHtml(text)

  const problem = isCompletePage(html, true)
  if (!complete || problem) {
    // NEVER return a truncated page. The route refunds credits and the
    // frontend retries — shipping a visibly cut-off page is not an option.
    throw new GenerationIncompleteError(problem || 'stopped at max_tokens after all continuation rounds')
  }

  return html
}

// ─── Edit a single page ────────────────────────────────────────

export async function editPage(
  currentHtml: string,
  userRequest: string,
  plan?: SitePlan,
  deadline?: number
): Promise<string> {
  const { text, complete } = await generateComplete({
    model: PAGE_MODEL,
    system: PAGE_PROMPT,
    userContent: editUserContent(currentHtml, userRequest, plan),
    maxTokens: 24000,
    maxRounds: 3,
    deadline,
  })

  const html = extractHtml(text)

  // Legacy pages generated by older versions may not have a footer —
  // only require one if the page being edited already had one.
  const requireFooter = /<footer[\s>]/i.test(currentHtml)
  const problem = isCompletePage(html, requireFooter)
  if (!complete || problem) {
    throw new GenerationIncompleteError(problem || 'edit stopped at max_tokens after all continuation rounds')
  }

  return html
}
