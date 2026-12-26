import type { Metadata } from 'next'
import Link from 'next/link'

// The principles of AI visibility (AEO/GEO) and how every Creapp site
// follows them. A server component, so the whole text is in the HTML that
// crawlers download. The code behind each "In every Creapp site" line:
//   lib/seo.ts         titles, descriptions, social tags, canonical
//   lib/aiSeo.ts       JSON-LD, robots.txt, sitemap.xml, llms.txt
//   lib/recipes.ts     the "only real facts" rules for the generator
//   lib/lintSite.ts    the pre-publish check for leftover placeholders
//   lib/prettyLinks.ts clean URLs
//
// Please update LAST_UPDATED whenever the content changes.

const LAST_UPDATED = 'September 25, 2026'

const TITLE = 'AI visibility (AEO/GEO): how Creapp sites get found in AI answers'
const DESCRIPTION =
  'The principles of AI visibility — readable HTML, open doors for AI crawlers, structured data, accurate facts, sitemaps and llms.txt — and how every Creapp site follows them.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/ai-visibility' },
  openGraph: { title: TITLE, description: DESCRIPTION, url: '/ai-visibility', type: 'article' },
}

interface Principle {
  title: string
  principle: string
  creapp: string
  soon?: boolean
}

const PRINCIPLES: Principle[] = [
  {
    title: 'AI crawlers must be able to read your content',
    principle:
      "Google renders JavaScript, but most AI crawlers — including OpenAI's GPTBot, Anthropic's ClaudeBot and PerplexityBot — fetch pages without running it. Content that only appears after scripts run can be invisible to them.",
    creapp:
      'Every published page is complete, plain HTML. Your menu, services, prices and contact details are in the page itself, readable by any crawler.',
  },
  {
    title: 'Let AI search bots in',
    principle:
      'AI companies run separate bots for answering questions (OAI-SearchBot, Claude-SearchBot, PerplexityBot) and for training models (GPTBot, ClaudeBot, Google-Extended). Blocking a search bot keeps a site out of that assistant’s answers.',
    creapp:
      'Every site gets its own robots.txt that welcomes search engines and AI crawlers and points them to the sitemap.',
  },
  {
    title: 'Say who you are in a machine-readable way',
    principle:
      'Structured data (schema.org JSON-LD) states the key facts — what kind of business, its name, phone, address and profiles — so machines don’t have to guess them from the layout. Google asks that it matches what visitors see on the page.',
    creapp:
      'The home page of every site carries JSON-LD built from the owner’s own details: Restaurant, LocalBusiness, Person or Organization, with contact details, social profiles and, for restaurants, the menu page.',
  },
  {
    title: 'Accurate, consistent facts',
    principle:
      'AI assistants pull facts from many places. A made-up phone number or wrong opening hours confuses them and the people asking — and it costs trust.',
    creapp:
      'The generator is built to use only the details the owner provides: no placeholder phone numbers, addresses, hours or prices. A check before publishing flags leftovers like sample emails or phone numbers. The same facts feed the page, the structured data and llms.txt.',
  },
  {
    title: 'One clear address and summary per page',
    principle:
      'When the same page lives at several addresses, its signals split. Each page also needs a clear title and description that says what it is about.',
    creapp:
      'Every page gets a title, a meta description, social-sharing tags, a canonical tag and a clean URL (/menu, not /menu.html). When the owner connects their own domain, the canonical moves to it as soon as it is live.',
  },
  {
    title: 'Help crawlers find every page',
    principle:
      'A sitemap lists every page and when it last changed, so crawlers find new and updated content quickly. Fresh, current information matters for AI answers.',
    creapp: 'Every publish writes a fresh sitemap.xml with the publish date.',
  },
  {
    title: 'llms.txt — ready for what’s next',
    principle:
      'llms.txt is a proposed standard: a short, plain-text summary of a site written for AI tools. Its value is still unproven. Google says no special AI files are needed, and none of the crawler guides from OpenAI, Anthropic or Perplexity says their bots read it.',
    creapp:
      'Because it costs nothing and never hurts, every site includes one, built from the same verified facts as everything else — including opening hours exactly as the owner wrote them.',
  },
  {
    title: 'A Markdown version of every page',
    principle:
      'The llms.txt proposal also suggests a clean Markdown copy of each page (for example /menu.md), which is simpler for AI tools to read than a full web page.',
    creapp: 'Coming soon to every Creapp site.',
    soon: true,
  },
  {
    title: 'What a website can’t do alone',
    principle:
      'The strongest AI-visibility signals live off-site. In Ahrefs’ study of 75,000 brands, mentions of a brand across the web lined up with AI Overview visibility far more than backlinks did. Reviews, community discussions and business listings all count.',
    creapp:
      'Your Creapp site is the accurate source those mentions point back to. Please keep your Google Business Profile and Bing Places details the same as on your site.',
  },
]

const SOURCES: { label: string; url: string }[] = [
  { label: 'Google Search Central — AI features and your website', url: 'https://developers.google.com/search/docs/appearance/ai-features' },
  { label: 'Google Search Central — Local business structured data', url: 'https://developers.google.com/search/docs/appearance/structured-data/local-business' },
  { label: 'OpenAI — Overview of OpenAI crawlers', url: 'https://developers.openai.com/api/docs/bots' },
  { label: 'Anthropic — How site owners can control Claude’s crawlers', url: 'https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler' },
  { label: 'Perplexity — Perplexity crawlers', url: 'https://docs.perplexity.ai/guides/bots' },
  { label: 'Vercel — The rise of the AI crawler', url: 'https://vercel.com/blog/the-rise-of-the-ai-crawler' },
  { label: 'llmstxt.org — The /llms.txt file', url: 'https://llmstxt.org/' },
  { label: 'Ahrefs — AI Overview brand visibility factors (75K brands)', url: 'https://ahrefs.com/blog/ai-overview-brand-correlation/' },
  { label: 'Bing Webmaster Blog — AI Performance in Bing Webmaster Tools', url: 'https://blogs.bing.com/webmaster/February-2026/Introducing-AI-Performance-in-Bing-Webmaster-Tools-Public-Preview' },
]

export default function AiVisibilityPage() {
  return (
    <div className="min-h-screen bg-white flex flex-col">
      <nav className="flex items-center justify-between gap-3 px-5 sm:px-8 py-4 sm:py-5 border-b border-gray-100">
        <Link href="/" className="text-lg sm:text-xl font-semibold text-gray-900 tracking-tight">Creapp</Link>
        <div className="flex items-center gap-4">
          <Link href="/pricing" className="text-sm text-gray-500 hover:text-gray-900">Pricing</Link>
          <Link href="/" className="btn-dark text-sm px-4 sm:px-5 py-2 rounded-lg font-medium whitespace-nowrap">Build a site</Link>
        </div>
      </nav>

      <main className="w-full max-w-2xl mx-auto px-5 py-12 sm:py-16">
        <p className="text-xs sm:text-sm font-medium text-gray-400 uppercase tracking-wider mb-3">AEO · GEO · AI search</p>
        <h1 className="text-3xl sm:text-4xl font-semibold text-gray-900 tracking-tight leading-tight mb-4">
          <span className="brand-gradient-text">AI visibility:</span> how Creapp sites get found in AI answers
        </h1>
        <p className="text-sm text-gray-400 mb-8">Last updated: {LAST_UPDATED}</p>

        <div className="space-y-4 text-sm sm:text-base text-gray-600 leading-relaxed mb-12">
          <p>
            More and more people ask ChatGPT, Claude, Perplexity, Copilot or Google’s AI Overviews instead of
            scrolling through search results. Answer engine optimization (AEO) and generative engine
            optimization (GEO) are about making sure those assistants can find a website, understand it,
            and use it as a source.
          </p>
          <p>
            Most of it is good SEO, done carefully — with a few differences in how AI crawlers read pages and
            which signals they weigh. Here are the principles, and how every site built with Creapp follows them
            from the moment it is published.
          </p>
        </div>

        <ol className="space-y-5">
          {PRINCIPLES.map((p, i) => (
            <li key={p.title} className="rounded-2xl border border-gray-200 p-5 sm:p-6">
              <h2 className="text-base sm:text-lg font-semibold text-gray-900 mb-3 flex items-start gap-3">
                <span className="brand-dot flex-shrink-0 w-7 h-7 rounded-full text-white text-sm font-semibold flex items-center justify-center">
                  {i + 1}
                </span>
                <span className="pt-0.5">
                  {p.title}
                  {p.soon && (
                    <span className="ml-2 align-middle text-[11px] font-medium uppercase tracking-wide text-gray-500 border border-gray-200 rounded-full px-2 py-0.5">
                      Coming soon
                    </span>
                  )}
                </span>
              </h2>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">The principle</p>
              <p className="text-sm sm:text-base text-gray-600 leading-relaxed mb-4">{p.principle}</p>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">In every Creapp site</p>
              <p className="text-sm sm:text-base text-gray-900 leading-relaxed">{p.creapp}</p>
            </li>
          ))}
        </ol>

        <section className="mt-12 rounded-2xl bg-gray-50 p-5 sm:p-6">
          <h2 className="text-lg font-semibold text-gray-900 mb-2">Check it yourself</h2>
          <p className="text-sm sm:text-base text-gray-600 leading-relaxed">
            Open any Creapp site and add <code className="text-gray-900">/robots.txt</code>,{' '}
            <code className="text-gray-900">/sitemap.xml</code> or <code className="text-gray-900">/llms.txt</code>{' '}
            to its address. To see the structured data, paste the site’s address into Google’s{' '}
            <a href="https://search.google.com/test/rich-results" className="text-gray-900 underline">Rich Results Test</a>{' '}
            or the <a href="https://validator.schema.org/" className="text-gray-900 underline">Schema Markup Validator</a>.
            Creapp itself follows the same rules — see <a href="/llms.txt" className="text-gray-900 underline">creapp.dev/llms.txt</a>.
          </p>
        </section>

        <section className="mt-12">
          <h2 className="text-lg font-semibold text-gray-900 mb-3">Sources</h2>
          <ul className="space-y-2 text-sm text-gray-600">
            {SOURCES.map((s) => (
              <li key={s.url}>
                <a href={s.url} className="underline hover:text-gray-900" rel="noopener">{s.label}</a>
              </li>
            ))}
          </ul>
        </section>

        <div className="mt-14 text-center">
          <Link href="/" className="btn-dark inline-block text-sm px-6 py-3 rounded-xl font-medium">
            Build your AI-ready website
          </Link>
        </div>
      </main>

      <footer className="mt-auto px-5 sm:px-8 py-6 border-t border-gray-100">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs sm:text-sm text-gray-400">&copy; {new Date().getFullYear()} Creapp</span>
          <div className="flex items-center gap-4 sm:gap-5">
            <Link href="/" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Home</Link>
            <Link href="/pricing" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Pricing</Link>
            <Link href="/terms" className="text-xs sm:text-sm text-gray-400 hover:text-gray-600">Terms</Link>
          </div>
        </div>
      </footer>
    </div>
  )
}
