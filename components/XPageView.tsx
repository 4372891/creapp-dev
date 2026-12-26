'use client'

import { useEffect } from 'react'

export default function XPageView() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const twclidFromUrl = params.get('twclid')
    if (twclidFromUrl) {
      document.cookie = `twclid=${encodeURIComponent(twclidFromUrl)}; path=/; max-age=${60 * 60 * 24 * 90}; SameSite=Lax`
    }

    const twclid =
      twclidFromUrl ||
      document.cookie
        .split('; ')
        .find((c) => c.startsWith('twclid='))
        ?.split('=')[1]

    fetch('/api/x-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        twclid: twclid ? decodeURIComponent(twclid) : undefined,
        url: window.location.href,
        conversionId: `pv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      }),
    }).catch(() => {})
  }, [])

  return null
}
