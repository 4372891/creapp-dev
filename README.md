# Creapp — AI website builder, natively AEO/GEO optimized

![Creapp homepage](docs/screenshot.png)

Creapp turns a plain-language description of a business into a simple, working website — and publishes it ready to be found in Google **and** understood by AI assistants (ChatGPT, Claude, Perplexity, Copilot, Google AI Overviews).

**Live:** [creapp.dev](https://creapp.dev) · **How AI visibility works:** [creapp.dev/ai-visibility](https://creapp.dev/ai-visibility)

## AI visibility, built in

Every site Creapp publishes gets the following automatically, at publish time — no settings, no plugins:

| Principle | What every published site gets | Code |
|---|---|---|
| AI crawlers must be able to read the content | Complete, plain HTML — nothing hidden behind JavaScript (most AI crawlers don't run it) | `app/s/[slug]/[[...path]]/route.ts` |
| Let AI search bots in | `robots.txt` welcoming search engines and AI crawlers, pointing to the sitemap | `lib/aiSeo.ts` |
| Say who you are, machine-readably | Schema.org JSON-LD (Restaurant / LocalBusiness / Person / Organization) built from the owner's real details | `lib/aiSeo.ts` |
| Accurate, consistent facts | The generator only uses owner-provided facts; a pre-publish check flags placeholder phones and emails | `lib/recipes.ts`, `lib/lintSite.ts` |
| One clear address and summary per page | Title, meta description, Open Graph, canonical (moves to the custom domain once live), clean URLs | `lib/seo.ts`, `lib/prettyLinks.ts` |
| Help crawlers find every page | `sitemap.xml` with the publish date | `lib/aiSeo.ts` |
| llms.txt | Plain-text site summary for AI tools ([llmstxt.org](https://llmstxt.org) format), from the same verified facts | `lib/aiSeo.ts` |
| Markdown version of each page | *Coming soon* | — |

creapp.dev follows the same rules itself: [`/robots.txt`](https://creapp.dev/robots.txt), [`/sitemap.xml`](https://creapp.dev/sitemap.xml), [`/llms.txt`](https://creapp.dev/llms.txt) and Organization JSON-LD.

## How it fits together

1. **Intake** — the owner picks a site type and enters their real details (`lib/recipes.ts`).
2. **Generation** — Claude plans and writes the pages under strict "only verified facts" rules (`lib/claude.ts`).
3. **Publish** — `app/api/publish` adds SEO tags (`lib/seo.ts`), structured data, `robots.txt`, `sitemap.xml` and `llms.txt` (`lib/aiSeo.ts`), then uploads everything to storage.
4. **Serving** — `middleware.ts` maps `yoursite.creapp.dev` or a connected custom domain to `app/s/[slug]/[[...path]]`, which serves the stored files.

## Stack

Next.js 15 (App Router) · React 19 · Tailwind CSS 4 · Supabase (auth, database, storage) · Anthropic Claude API · Stripe · Vercel

## Running it

Copy `env.example` to `.env.local`, fill in the values, then `npm install` and `npm run dev`.


## License

© 2027 Fabio Torre. All rights reserved.

This code is shared publicly for review. No license is granted to copy, modify, or distribute it.
