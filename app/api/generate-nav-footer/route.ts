import { NextRequest, NextResponse } from 'next/server'
import { generateNavFooter } from '@/lib/claude'
import { getAuthedUser } from '@/lib/serverAuth'

export const maxDuration = 300
const TIME_BUDGET_MS = 240_000

export async function POST(req: NextRequest) {
  const deadline = Date.now() + TIME_BUDGET_MS

  try {
    // A 300s unauthenticated LLM call was the most expensive hole of the three.
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { plan, userPrompt } = await req.json()

    if (!plan) {
      return NextResponse.json({ error: 'Missing plan' }, { status: 400 })
    }

    const { navHtml, footerHtml } = await generateNavFooter(plan, userPrompt, deadline)
    return NextResponse.json({ navHtml, footerHtml })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error('Nav/footer generation error:', msg)
    return NextResponse.json({ error: msg, retryable: true }, { status: 500 })
  }
}
