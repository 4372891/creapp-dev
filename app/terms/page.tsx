import type { Metadata } from 'next'
import Link from 'next/link'
import { PLAN, CREDIT_PACKS, FREE_CREDITS, PAGE_COST, EDIT_COST } from '@/lib/pricing'

// Placeholder terms for the marketing test. Stripe receipts link to
// creapp.dev/terms/ (Next.js redirects the trailing slash to /terms).
// Replace with full terms before scaling up sales.

export const metadata: Metadata = {
  title: 'Terms of Service — Creapp',
}

export default function TermsPage() {
  const smallestPack = CREDIT_PACKS[0]

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <nav className="flex items-center justify-between gap-3 px-5 sm:px-8 py-4 sm:py-5 border-b border-gray-100">
        <Link href="/" className="text-lg sm:text-xl font-semibold text-gray-900 tracking-tight">Creapp</Link>
        <Link href="/pricing" className="text-sm text-gray-500 hover:text-gray-900">Pricing</Link>
      </nav>

      <main className="w-full max-w-2xl mx-auto px-5 py-12 sm:py-16">
        <h1 className="text-3xl font-semibold text-gray-900 tracking-tight mb-2">Terms of Service</h1>
        <p className="text-sm text-gray-400 mb-10">Last updated: September 17, 2026</p>

        <div className="space-y-8 text-sm sm:text-base text-gray-600 leading-relaxed">
          <section>
            <h2 className="text-lg font-semibold text-gray-900 mb-2">Using Creapp</h2>
            <p>
              Creapp lets you build and publish websites with AI. By creating an account, you agree to these terms.
              You are responsible for the content you create and publish with Creapp.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-gray-900 mb-2">Plans and credits</h2>
            <p>
              New accounts get {FREE_CREDITS} free credits, once. {PLAN.name} costs ${PLAN.price} per month
              and includes {PLAN.monthlyCredits.toLocaleString()} credits each month. Generating a page
              uses {PAGE_COST} credits and an AI edit uses {EDIT_COST}. Subscribers can buy extra credits,
              starting at {smallestPack.credits} credits for ${smallestPack.price}.
              Credits end when your plan ends.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-gray-900 mb-2">Cancelling and refunds</h2>
            <p>
              You can cancel your plan at any time. To cancel or to ask about a refund, please email{' '}
              <a href="mailto:hello@creapp.dev" className="text-gray-900 underline">hello@creapp.dev</a>.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-gray-900 mb-2">Contact</h2>
            <p>
              Questions about these terms? Please email{' '}
              <a href="mailto:hello@creapp.dev" className="text-gray-900 underline">hello@creapp.dev</a>.
            </p>
          </section>
        </div>
      </main>

      <footer className="mt-auto px-5 sm:px-8 py-6 border-t border-gray-100">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs sm:text-sm text-gray-400">&copy; {new Date().getFullYear()} Creapp</span>
          <Link href="/" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Home</Link>
        </div>
      </footer>
    </div>
  )
}
