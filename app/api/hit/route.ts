import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/serverAuth'

// 1x1 transparent GIF
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

function gif(): NextResponse {
  return new NextResponse(PIXEL, {
    status: 200,
    headers: {
      'Content-Type': 'image/gif',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  })
}

export async function GET(req: NextRequest) {
  try {
    const s = req.nextUrl.searchParams.get('s') || ''
    if (s && s.length <= 60) {
      // Atomic per-day increment; invalid ids fail the FK and are ignored.
      await supabaseAdmin.rpc('increment_site_visit', { p_project_id: s })
    }
  } catch {
    // Never let counting break the pixel.
  }
  return gif()
}
