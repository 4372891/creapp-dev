// lib/aiConnect.ts
//
// The browser's connection to the visitor's own AI account, through
// TensorPass AI Connect (https://tensorpass.app/docs). One client per page
// load, created in the browser only — AI Connect's fetch does not work on a
// server.

import { useEffect, useState } from 'react'
import Anthropic from '@anthropic-ai/sdk'
import { AiConnect, type ConnectionState } from '@tensorpass/aiconnect'

const SITE_KEY = process.env.NEXT_PUBLIC_TENSORPASS_SITE_KEY || ''

let sharedClient: AiConnect | null = null

/** The page's AI Connect client, or null on the server. */
export function getAiConnect(): AiConnect | null {
  if (typeof window === 'undefined') return null
  if (!sharedClient) {
    sharedClient = new AiConnect({
      siteKey: SITE_KEY,
      // TensorPass recommends turning free answers off on pages behind a
      // login, because free models may use the data for training. Sign in
      // with TensorPass, OpenRouter and AI Wallet all stay available.
      freeAnswers: false,
    })
  }
  return sharedClient
}

/** The AI Connect client and its live connection state. */
export function useAiConnect(): { client: AiConnect | null; state: ConnectionState } {
  const [client, setClient] = useState<AiConnect | null>(null)
  const [state, setState] = useState<ConnectionState>({ status: 'checking' })

  useEffect(() => {
    const c = getAiConnect()
    if (!c) return
    setClient(c)
    setState(c.state)
    return c.subscribe(() => setState(c.state))
  }, [])

  return { client, state }
}

/** An Anthropic SDK client whose requests run on the visitor's own AI
 *  account. The wallet decides the model; the SDK's `model` field is ignored. */
export function anthropicFor(client: AiConnect): Anthropic {
  // sdkOptions = { apiKey: 'aiwallet', fetch, dangerouslyAllowBrowser: true }.
  // The cast only bridges type differences between SDK versions. Retries are
  // off so a refusal (not connected, declined, limit) shows up at once.
  const options = { ...client.sdkOptions, maxRetries: 0 } as unknown as ConstructorParameters<typeof Anthropic>[0]
  return new Anthropic(options)
}

// ── Which AI builds the site ──
// 'credits': Creapp's own AI, paid with credits (the original path).
// 'own': the visitor's own AI account, through AI Connect.
// Remembered per browser, so the homepage button can choose it before the
// project exists.

export type AiSource = 'credits' | 'own'

const AI_SOURCE_KEY = 'creapp_ai_source'

export function getAiSource(): AiSource {
  try {
    return localStorage.getItem(AI_SOURCE_KEY) === 'own' ? 'own' : 'credits'
  } catch {
    return 'credits'
  }
}

export function setAiSource(source: AiSource): void {
  try {
    localStorage.setItem(AI_SOURCE_KEY, source)
  } catch {
    /* storage unavailable — the choice lasts for this page only */
  }
}
