// app/s/[slug]/[[...path]]/route.ts
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { isValidSlug, RESERVED_SLUGS } from '@/lib/publish'

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!
)

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  xml: 'application/xml',
  webmanifest: 'application/manifest+json',
}

function notFound(): NextResponse {
  return new NextResponse(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Site not found</title></head>
<body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#fafafa">
<div style="text-align:center"><h1 style="font-size:20px;color:#111">Site not found</h1>
<p style="color:#777;font-size:14px">This site doesn't exist or hasn't been published yet.</p>
<p style="font-size:13px"><a href="https://creapp.dev" style="color:#4f46e5">Build your own with Creapp →</a></p></div>
</body></html>`,
    { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  )
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ slug: string; path?: string[] }> }
) {
  const { slug: segment, path } = await ctx.params

  // Middleware hands us a slug for creapp.dev subdomains and a bare hostname
  // for a customer's own domain. A dot tells them apart, since slugs never
  // contain one. One extra query, only on custom-domain traffic.
  let slug = segment
  if (segment.includes('.')) {
    const { data } = await supabaseAdmin
      .from('published_sites')
      .select('slug')
      .eq('custom_domain', segment.toLowerCase())
      .maybeSingle()
    if (!data) return notFound()
    slug = data.slug
  }

  if (!isValidSlug(slug) || RESERVED_SLUGS.has(slug)) return notFound()

  // Resolve the requested file. "/" → index.html, "/about" → about.html.
  let file = (path || []).join('/')
  if (file.includes('..') || file.startsWith('/')) return notFound()
  if (file === '') file = 'index.html'
  else if (!file.includes('.')) file = `${file}.html`

  const { data, error } = await supabaseAdmin.storage.from('sites').download(`${slug}/${file}`)
  if (error || !data) return notFound()

  const ext = file.split('.').pop()?.toLowerCase() || ''
  const contentType = CONTENT_TYPES[ext] || 'application/octet-stream'

  return new NextResponse(data, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      // Cache on Vercel's CDN for 60s so republishing shows up quickly,
      // while repeated visits don't hit Supabase every time.
      'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
    },
  })
}
