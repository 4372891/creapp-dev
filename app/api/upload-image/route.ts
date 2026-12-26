import { NextRequest, NextResponse } from 'next/server'
import { getAuthedUser, supabaseAdmin } from '@/lib/serverAuth'

export const maxDuration = 60

const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
const MAX_BYTES = 5 * 1024 * 1024

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const form = await req.formData()
    const file = form.get('file')
    const projectId = String(form.get('projectId') || '')

    if (!(file instanceof File) || !projectId) {
      return NextResponse.json({ error: 'Missing file or projectId' }, { status: 400 })
    }
    if (!ALLOWED.has(file.type)) {
      return NextResponse.json({ error: 'Unsupported image type' }, { status: 400 })
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'Image too large (max 5MB)' }, { status: 400 })
    }

    const { data: proj } = await supabaseAdmin.from('projects').select('user_id').eq('id', projectId).single()
    if (!proj || (proj.user_id !== user.id && !user.isAdmin)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : file.type === 'image/gif' ? 'gif' : 'jpg'
    // 'assets' is a reserved slug, so this folder can never collide with a
    // published site's files inside the same public bucket.
    const path = `assets/${projectId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`

    const bytes = Buffer.from(await file.arrayBuffer())
    const { error } = await supabaseAdmin.storage.from('sites').upload(path, bytes, {
      contentType: file.type,
      cacheControl: '31536000',
      upsert: false,
    })
    if (error) throw error

    const { data } = supabaseAdmin.storage.from('sites').getPublicUrl(path)
    return NextResponse.json({ url: data.publicUrl })
  } catch (err) {
    console.error('upload-image error:', err)
    return NextResponse.json({ error: 'Upload failed' }, { status: 500 })
  }
}
