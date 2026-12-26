import type { Metadata } from "next"
import { Geist, Geist_Mono } from "next/font/google"
import "./globals.css"
import XPageView from "@/components/XPageView"
import GoogleAdsSignup from "@/components/GoogleAdsSignup"
import Script from "next/script"
import { SpeedInsights } from "@vercel/speed-insights/next"

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
})

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
})

// The app lives on the apex of the sites domain (see middleware.ts).
const APP_URL = `https://${process.env.NEXT_PUBLIC_SITES_DOMAIN || "creapp.dev"}`

const TITLE = "Creapp — AI website builder, natively AEO/GEO optimized"
const DESCRIPTION =
  "Describe your business and get a website where every button works, natively optimized for Google and AI answers (AEO/GEO). No coding needed."

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { siteName: "Creapp", type: "website", title: TITLE, description: DESCRIPTION },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
}

// Who runs creapp.dev, in the same machine-readable form Creapp gives its
// customers' sites. "<" is escaped as the Next.js JSON-LD guide recommends.
const ORG_JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${APP_URL}/#organization`,
      name: "Creapp",
      url: `${APP_URL}/`,
      email: "hello@creapp.dev",
      description: DESCRIPTION,
    },
    {
      "@type": "WebSite",
      "@id": `${APP_URL}/#website`,
      name: "Creapp",
      url: `${APP_URL}/`,
      publisher: { "@id": `${APP_URL}/#organization` },
    },
  ],
}).replace(/</g, "\\u003c")

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ORG_JSON_LD }} />
        <Script src="https://accounts.google.com/gsi/client?hl=en" strategy="afterInteractive" />
        {process.env.NEXT_PUBLIC_GOOGLE_ADS_ID && (
          <>
            {/* Google tag (gtag.js) — Google Ads conversion tracking */}
            <Script
              src={`https://www.googletagmanager.com/gtag/js?id=${process.env.NEXT_PUBLIC_GOOGLE_ADS_ID}`}
              strategy="afterInteractive"
            />
            <Script id="google-ads-gtag" strategy="afterInteractive">
              {`
                window.dataLayer = window.dataLayer || [];
                function gtag(){dataLayer.push(arguments);}
                window.gtag = gtag;
                gtag('js', new Date());
                gtag('config', '${process.env.NEXT_PUBLIC_GOOGLE_ADS_ID}');
              `}
            </Script>
          </>
        )}
        <XPageView />
        <GoogleAdsSignup />
        {children}
        <SpeedInsights />
      </body>
    </html>
  )
}
