import { createHash } from 'crypto'

const X_API_VERSION = '12'

export type XIdentifiers = {
  twclid?: string
  hashed_email?: string
  hashed_phone_number?: string
  ip_address?: string
  user_agent?: string
}

export type XConversionInput = {
  eventId: string
  conversionId?: string
  eventSourceUrl?: string
  conversionTime?: string
  identifiers: XIdentifiers
}

export function hashSHA256(raw: string): string {
  return createHash('sha256').update(raw.trim().toLowerCase()).digest('hex')
}

export async function sendXConversions(
  events: XConversionInput[]
): Promise<boolean> {
  const pixelId = process.env.X_PIXEL_ID
  const token = process.env.X_PIXEL_TOKEN

  if (!pixelId || !token) {
    console.warn('[x-pixel] X_PIXEL_ID or X_PIXEL_TOKEN not set — skipping.')
    return false
  }

  const conversions = events
    .filter((e) => {
      const id = e.identifiers
      return (
        id.twclid ||
        id.hashed_email ||
        id.hashed_phone_number ||
        (id.ip_address && id.user_agent)
      )
    })
    .map((e) => ({
      conversion_time: e.conversionTime || new Date().toISOString(),
      event_id: e.eventId,
      ...(e.eventSourceUrl ? { event_source_url: e.eventSourceUrl } : {}),
      ...(e.conversionId ? { conversion_id: e.conversionId } : {}),
      identifiers: [e.identifiers],
    }))

  if (conversions.length === 0) return false

  try {
    const res = await fetch(
      `https://ads-api.x.com/${X_API_VERSION}/measurement/conversions/${pixelId}`,
      {
        method: 'POST',
        headers: {
          'X-Pixel-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ conversions }),
      }
    )

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      console.error('[x-pixel] X API error', res.status, text)
      return false
    }
    return true
  } catch (err) {
    console.error('[x-pixel] request failed', err)
    return false
  }
}

export function sendXConversion(input: XConversionInput): Promise<boolean> {
  return sendXConversions([input])
}
