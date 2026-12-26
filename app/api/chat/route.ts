import { NextRequest, NextResponse } from 'next/server'
import { editPage, GenerationIncompleteError } from '@/lib/claude'
import { getAuthedUser, deductCredits, refundCredits, supabaseAdmin } from '@/lib/serverAuth'

export const maxDuration = 300
const TIME_BUDGET_MS = 240_000

const CREDIT_COST = 50

export async function POST(req: NextRequest) {
  const deadline = Date.now() + TIME_BUDGET_MS

  try {
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { message, currentPageHtml, plan, projectId } = await req.json()

    if (!message || !currentPageHtml || !projectId) {
      return NextResponse.json({ error: 'Missing message, page HTML, or projectId' }, { status: 400 })
    }

    const { data: proj } = await supabaseAdmin.from('projects').select('user_id').eq('id', projectId).single()
    if (!proj || (proj.user_id !== user.id && !user.isAdmin)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    // Admin bypasses credits
    let charged = false
    if (!user.isAdmin) {
      const remaining = await deductCredits(user.id, CREDIT_COST)
      if (remaining === null) {
        return NextResponse.json({ error: 'insufficient_credits' }, { status: 402 })
      }
      charged = true
    }

    try {
      const html = await editPage(currentPageHtml, message, plan, deadline)
      return NextResponse.json({ html: html.split('__CREAPP_SITE_ID__').join(String(projectId)) })
    } catch (genError) {
      if (charged) await refundCredits(user.id, CREDIT_COST)

      if (genError instanceof GenerationIncompleteError) {
        console.error('Edit incomplete:', genError.message)
        return NextResponse.json(
          { error: 'generation_incomplete', retryable: true },
          { status: 500 }
        )
      }
      throw genError
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error('Edit error:', msg)
    return NextResponse.json({ error: msg, retryable: true }, { status: 500 })
  }
}
