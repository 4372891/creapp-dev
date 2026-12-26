import { NextRequest, NextResponse } from 'next/server'
import { sendXConversion } from '@/lib/x-pixel'

export async function POST(req: NextRequest) {
  const eventId = process.env.X_PIXEL_EVENT_PAGEVIEW
  if (!eventId) {
    return NextResponse.json({ ok: true, skipped: 'no_pageview_event' })
  }

  let body: { twclid?: string; url?: string; conversionId?: string } = {}
  try {
    body = await req.json()
  } catch {}

  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
    req.headers.get('x-real-ip') ||
    undefined
  const userAgent = req.headers.get('user-agent') || undefined

  await sendXConversion({
    eventId,
    conversionId: body.conversionId,
    eventSourceUrl: body.url,
    identifiers: {
      ...(body.twclid ? { twclid: body.twclid } : {}),
      ...(ip ? { ip_address: ip } : {}),
      ...(userAgent ? { user_agent: userAgent } : {}),
    },
  })

  return NextResponse.json({ ok: true })
}
