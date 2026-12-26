// lib/aiSource.ts
//
// Which AI builds a visitor's sites, remembered per browser:
//   'credits': Creapp's own AI on the server, paid with credits
//   'own':     the visitor's own AI account, through TensorPass AI Connect
// Kept apart from lib/aiConnect.ts so pages that only read the choice
// (dashboard, start) don't load the AI Connect package.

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
