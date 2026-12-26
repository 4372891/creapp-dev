import { NextRequest, NextResponse } from 'next/server'
import { generateStyles } from '@/lib/claude'
import { getAuthedUser } from '@/lib/serverAuth'

export async function POST(req: NextRequest) {
  try {
    // This route spends your Anthropic quota — signed-in callers only.
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { prompt } = await req.json()

    if (!prompt) {
      return NextResponse.json({ error: 'No prompt provided' }, { status: 400 })
    }

    const result = await generateStyles(prompt)
    return NextResponse.json(result) // { styles, siteType, prefill }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error('Styles error:', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
