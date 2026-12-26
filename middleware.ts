// middleware.ts
import { NextRequest, NextResponse } from 'next/server'
import { isValidSlug, RESERVED_SLUGS } from '@/lib/publish'

// Published sites live on subdomains of this domain (e.g. mysite.creapp.dev),
// and — once a customer connects one — on their own domain too.
const SITES_DOMAIN = process.env.NEXT_PUBLIC_SITES_DOMAIN || 'creapp.dev'

export function middleware(req: NextRequest) {
  const host = (req.headers.get('host') || '').toLowerCase().split(':')[0]

  // The app itself: apex, www, Vercel preview URLs, local dev.
  if (
    host === SITES_DOMAIN ||
    host === `www.${SITES_DOMAIN}` ||
    host.endsWith('.vercel.app') ||
    host === 'localhost' ||
    host.endsWith('.localhost')
  ) {
    return NextResponse.next()
  }

  // A subdomain of the sites domain → serve the published site.
  if (host.endsWith(`.${SITES_DOMAIN}`)) {
    const slug = host.slice(0, -(SITES_DOMAIN.length + 1))

    // www.mysite.creapp.dev. The wildcard certificate covers one level
    // only, so the browser has already shown a warning by the time this
    // runs and nothing here can undo that. Sending them to the address
    // that does work is the most that can be done — without this they land
    // on the Creapp homepage, since a slug with a dot fails validation and
    // falls through.
    if (slug.startsWith('www.')) {
      const target = `https://${slug.slice(4)}.${SITES_DOMAIN}${req.nextUrl.pathname}${req.nextUrl.search}`
      return NextResponse.redirect(target, 308)
    }

    if (isValidSlug(slug) && !RESERVED_SLUGS.has(slug)) {
      const url = req.nextUrl.clone()
      url.pathname = `/s/${slug}${req.nextUrl.pathname}`
      return NextResponse.rewrite(url)
    }
    return NextResponse.next()
  }

  // Anything else is a customer's own domain. Vercel only sends us traffic
  // for domains that were added to the project, so a host cannot reach this
  // line unless someone connected it on purpose.
  //
  // The hostname is passed straight through as the [slug] segment and the
  // route turns it into a real slug. A hostname always contains a dot and a
  // slug never does, so the route can tell the two apart — which keeps the
  // database lookup out of middleware, where it would run on every single
  // request to every site.
  const url = req.nextUrl.clone()
  url.pathname = `/s/${host}${req.nextUrl.pathname}`
  return NextResponse.rewrite(url)
}

export const config = {
  // Skip Next.js internals, Vercel's own scripts and API routes; everything
  // else may be a site path.
  matcher: ['/((?!_next/|_vercel/|api/).*)'],
}
