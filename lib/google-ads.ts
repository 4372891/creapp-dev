// ── Google Ads conversion tracking ──
//
// The Google tag (gtag.js) itself is loaded once, site-wide, from
// app/layout.tsx. This file only fires the actual conversion *events*:
//   • purchase — from app/dashboard/page.tsx and app/project/[id]/page.tsx,
//     right after Stripe redirects back;
//   • free trial signup — from components/GoogleAdsSignup.tsx.
//
// Nothing fires if NEXT_PUBLIC_GOOGLE_ADS_ID isn't set, so this is safe to
// call in every environment, including local dev without the env var.

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void
  }
}

export const GOOGLE_ADS_ID = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID || ''

export type GoogleAdsConversion = {
  /** The conversion label from Google Ads, e.g. "AbC-D_efGhIjKlmNo". */
  label: string
  /** Optional monetary value of the conversion. */
  value?: number
  currency?: string
  /** A unique id (e.g. a Stripe session id) so Google Ads can de-duplicate
   *  if the event ever fires twice for the same real-world action. */
  transactionId?: string
}

// gtag.js is loaded with strategy="afterInteractive", so on a slow connection
// it can arrive a moment after the page code that wants to report a
// conversion. Wait for it briefly instead of dropping the conversion.
const GTAG_WAIT_MS = 10_000
const GTAG_POLL_MS = 250

function waitForGtag(): Promise<boolean> {
  return new Promise((resolve) => {
    if (window.gtag) return resolve(true)
    const started = Date.now()
    const timer = setInterval(() => {
      if (window.gtag) {
        clearInterval(timer)
        resolve(true)
      } else if (Date.now() - started >= GTAG_WAIT_MS) {
        clearInterval(timer)
        resolve(false)
      }
    }, GTAG_POLL_MS)
  })
}

/** Reports one conversion. Resolves true once it has been handed to gtag,
 *  false if it was skipped (no ID/label, or gtag never loaded — for example
 *  when an ad blocker is on). Existing callers can keep ignoring the result. */
export async function fireGoogleAdsConversion({
  label,
  value,
  currency = 'USD',
  transactionId,
}: GoogleAdsConversion): Promise<boolean> {
  if (typeof window === 'undefined') return false
  if (!GOOGLE_ADS_ID || !label) return false

  await waitForGtag()
  const gtag = window.gtag
  if (!gtag) {
    console.warn('[google-ads] gtag not loaded — skipping conversion', label)
    return false
  }

  gtag('event', 'conversion', {
    send_to: `${GOOGLE_ADS_ID}/${label}`,
    ...(value !== undefined ? { value, currency } : {}),
    ...(transactionId ? { transaction_id: transactionId } : {}),
  })
  return true
}
