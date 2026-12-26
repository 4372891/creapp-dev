import { NextRequest, NextResponse } from 'next/server'
import { getAuthedUser, supabaseAdmin } from '@/lib/serverAuth'

export async function POST(req: NextRequest) {
  try {
    // Identity comes from the verified Supabase access token, never from the
    // request body. NEXT_PUBLIC_ADMIN_EMAIL is compiled into the browser
    // bundle, so anyone could previously post it here and read every row.
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    if (!user.isAdmin) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

    const { data: subs } = await supabaseAdmin
      .from('subscriptions')
      .select('*')
      .order('updated_at', { ascending: false })

    const { data: authData } = await supabaseAdmin.auth.admin.listUsers()
    const emailMap: Record<string, string> = {}
    if (authData?.users) {
      for (const u of authData.users) {
        emailMap[u.id] = u.email || ''
      }
    }

    const { data: projects } = await supabaseAdmin.from('projects').select('user_id')
    const projectCounts: Record<string, number> = {}
    if (projects) {
      for (const p of projects) {
        projectCounts[p.user_id] = (projectCounts[p.user_id] || 0) + 1
      }
    }

    const subscribers = (subs || []).map(s => ({
      ...s,
      email: emailMap[s.user_id] || '',
      project_count: projectCounts[s.user_id] || 0,
    }))

    return NextResponse.json({ subscribers })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error('Admin API error:', msg)
    // Log the detail, return a generic message — internal errors leak schema.
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
