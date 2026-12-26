import { NextRequest, NextResponse } from 'next/server'
import { planSite } from '@/lib/claude'
import { getAuthedUser } from '@/lib/serverAuth'

export async function POST(req: NextRequest) {
  try {
    // This route spends your Anthropic quota — signed-in callers only.
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { prompt, chosenStyle, siteType, facts, pageSelection } = await req.json()

    if (!prompt) {
      return NextResponse.json({ error: 'No prompt provided' }, { status: 400 })
    }

    const plan = await planSite(prompt, chosenStyle, siteType, facts, pageSelection)
    return NextResponse.json({ plan })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error('Plan error:', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
