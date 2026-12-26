import type { Metadata } from 'next'

// Hidden test page: keep it out of search engines.
export const metadata: Metadata = {
  title: 'Own-AI test run — Creapp',
  robots: { index: false, follow: false },
}

export default function ByoTestLayout({ children }: { children: React.ReactNode }) {
  return children
}
