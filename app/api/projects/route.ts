import { NextRequest, NextResponse } from 'next/server'
import { getAuthedUser, supabaseAdmin, getOrCreateSubscription } from '@/lib/serverAuth'
import { canCreateProject } from '@/lib/pricing'

// Both handlers previously trusted a userId supplied by the caller — a header
// on GET, a body field on POST — so anyone could read or write against another
// account by changing one value. Identity now comes from the verified bearer
// token, the same way the other routes do it.

/** Every project belonging to the signed-in user. */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { data, error } = await supabaseAdmin
      .from('projects')
      .select('id, name, slug, published_url, created_at, updated_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })

    if (error) throw error
    return NextResponse.json({ projects: data })
  } catch (error) {
    console.error('Projects GET error:', error)
    return NextResponse.json({ error: 'Failed to load projects' }, { status: 500 })
  }
}

/** Create a project. Free accounts get one page in total, so a new project is
 *  only allowed while they can still pay for the page it would generate —
 *  unless it will be built on the visitor's own AI. */
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { name, initialPrompt, aiSource } = await req.json()

    // A site built on the visitor's own AI (TensorPass AI Connect) costs
    // Creapp no AI credits, so it does not need any to start.
    if (!user.isAdmin && aiSource !== 'own') {
      // A brand-new user has no subscriptions row yet — it is created lazily.
      // Reading the row directly and treating "missing" as zero credits
      // paywalled every new signup before their first free page.
      const sub = await getOrCreateSubscription(user.id)
      if (!canCreateProject(sub.plan, sub.credits)) {
        return NextResponse.json({ error: 'upgrade_required' }, { status: 402 })
      }
    }

    const id = Math.random().toString(36).slice(2, 10)
    const slug = Math.random().toString(36).slice(2, 10)

    const { error: projectError } = await supabaseAdmin.from('projects').insert({
      id,
      user_id: user.id,
      name: name || 'Untitled project',
      slug,
    })
    if (projectError) throw projectError

    if (initialPrompt) {
      await supabaseAdmin.from('messages').insert({
        project_id: id,
        role: 'user',
        content: initialPrompt,
      })
    }

    return NextResponse.json({ id, slug })
  } catch (error) {
    console.error('Projects POST error:', error)
    return NextResponse.json({ error: 'Failed to create project' }, { status: 500 })
  }
}
