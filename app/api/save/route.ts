import { NextRequest, NextResponse } from 'next/server'
import { getAuthedUser, supabaseAdmin } from '@/lib/serverAuth'

// ── Server-side project save ──
// The browser used to write the project row by calling Supabase directly.
// On mobile Safari that hop intermittently dies with "TypeError: Load failed"
// (a documented iOS fetch bug around visibility/backgrounding), which lost
// generated pages the user had already paid for — confirmed by the save-error
// banner appearing with exactly that message, on mobile only.
//
// Routing the save through this same-origin API removes the fragile hop:
// browser → this route is a short same-origin request, and this route →
// Supabase is server-to-server, where the Safari bug does not exist.
//
// The client sends the already-serialised `html` string (the same shape it
// used to write itself), so this route is a thin, verified passthrough and
// the serialisation logic stays in one place.

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { projectId, html } = await req.json()

    if (!projectId || typeof html !== 'string' || html.length === 0) {
      return NextResponse.json({ error: 'missing projectId or html' }, { status: 400 })
    }

    // Ownership check — a user may only write their own project.
    const { data: proj } = await supabaseAdmin
      .from('projects')
      .select('user_id')
      .eq('id', projectId)
      .single()

    if (!proj || (proj.user_id !== user.id && !user.isAdmin)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    const { error } = await supabaseAdmin
      .from('projects')
      .update({ html, updated_at: new Date().toISOString() })
      .eq('id', projectId)

    if (error) {
      console.error('save route update failed:', error.message)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ ok: true })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error('save route error:', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
