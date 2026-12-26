// app/api/publish/route.ts
import { NextRequest, NextResponse } from 'next/server'
import { getAuthedUser, supabaseAdmin } from '@/lib/serverAuth'
import { isValidSlug, RESERVED_SLUGS } from '@/lib/publish'
import { applySeoAndFavicon, injectVisitPixel, buildSiteDescription } from '@/lib/seo'
import { prettifyLinks } from '@/lib/prettyLinks'
import { isPaidPlan } from '@/lib/pricing'
import {
  buildSiteJsonLd, injectJsonLd, buildRobotsTxt, buildSitemapXml, buildLlmsTxt,
  pageUrlFor, orderPages, type AiSeoPlan, type AiSeoPage,
} from '@/lib/aiSeo'

export const maxDuration = 60

const SITES_DOMAIN = process.env.NEXT_PUBLIC_SITES_DOMAIN || 'creapp.dev'

interface PublishPage {
  filename: string
  html: string
  name?: string
}

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    // Publishing is a paid feature. Gating only the button would leave the
    // endpoint open to anyone willing to open the network tab, so the real
    // check lives here.
    if (!user.isAdmin) {
      const { data: sub } = await supabaseAdmin
        .from('subscriptions')
        .select('plan')
        .eq('user_id', user.id)
        .maybeSingle()
      if (!isPaidPlan(sub?.plan)) {
        return NextResponse.json({ error: 'upgrade_required' }, { status: 402 })
      }
    }

    const { projectId, slug, pages, plan, projectName } = (await req.json()) as {
      projectId?: string
      slug?: string
      pages?: PublishPage[]
      plan?: (AiSeoPlan & { style?: { primaryColor?: string } }) | null
      projectName?: string
    }

    if (!projectId || !slug || !pages || !Array.isArray(pages) || pages.length === 0) {
      return NextResponse.json({ error: 'Missing projectId, slug, or pages' }, { status: 400 })
    }

    const cleanSlug = slug.toLowerCase().trim()
    if (!isValidSlug(cleanSlug)) {
      return NextResponse.json({ error: 'invalid_slug' }, { status: 400 })
    }
    if (RESERVED_SLUGS.has(cleanSlug)) {
      return NextResponse.json({ error: 'reserved_slug' }, { status: 400 })
    }

    // The caller must own the project they are publishing.
    const { data: project } = await supabaseAdmin
      .from('projects')
      .select('id, user_id')
      .eq('id', projectId)
      .single()
    if (!project) return NextResponse.json({ error: 'project_not_found' }, { status: 404 })
    if (project.user_id !== user.id && !user.isAdmin) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    // The slug must be free, or already belong to this project.
    const { data: slugRow } = await supabaseAdmin
      .from('published_sites')
      .select('project_id')
      .eq('slug', cleanSlug)
      .maybeSingle()
    if (slugRow && slugRow.project_id !== projectId) {
      return NextResponse.json({ error: 'slug_taken' }, { status: 409 })
    }

    // If this project was previously published under a different slug,
    // clean up the old files (best effort) so the old URL stops serving.
    const { data: existing } = await supabaseAdmin
      .from('published_sites')
      .select('slug, custom_domain, custom_domain_live')
      .eq('project_id', projectId)
      .maybeSingle()
    if (existing && existing.slug !== cleanSlug) {
      try {
        const { data: oldFiles } = await supabaseAdmin.storage.from('sites').list(existing.slug)
        if (oldFiles && oldFiles.length > 0) {
          await supabaseAdmin.storage
            .from('sites')
            .remove(oldFiles.map((f) => `${existing.slug}/${f.name}`))
        }
      } catch (err) {
        console.error('Old slug cleanup failed:', err)
      }
    }

    // Which address search engines should treat as the real one. A site
    // reachable at both mysite.creapp.dev and mysite.com would otherwise be
    // counted twice and rank as neither.
    //
    // Only once the domain actually answers, never the moment it is
    // connected — a canonical tag pointing at a name that does not resolve
    // yet is worse than one pointing at the subdomain.
    const siteBase = existing?.custom_domain && existing?.custom_domain_live
      ? `https://${existing.custom_domain}`
      : `https://${cleanSlug}.${SITES_DOMAIN}`

    // Upload every page under the slug — with SEO tags, favicon, the
    // visit pixel, and the form-token belt-and-braces applied.
    const siteName = plan?.siteName || projectName || cleanSlug
    const description = buildSiteDescription(plan, siteName)
    const primary = plan?.style?.primaryColor || '#111827'

    // Which pages this site actually has, so links are only rewritten when
    // there is a real page on the other end.
    const pageFilenames = new Set(
      pages
        .map((p) => String(p.filename || '').replace(/[^a-zA-Z0-9._-]/g, ''))
        .filter((f) => f.endsWith('.html'))
    )

    const publishedPages: AiSeoPage[] = []
    for (const page of pages) {
      const filename = String(page.filename || '').replace(/[^a-zA-Z0-9._-]/g, '')
      if (!filename || !filename.endsWith('.html') || typeof page.html !== 'string') continue

      let html = page.html.split('__CREAPP_SITE_ID__').join(projectId)
      const pageUrl = pageUrlFor(siteBase, filename)
      html = applySeoAndFavicon(html, {
        siteName,
        pageName: (page as PublishPage & { name?: string }).name || filename.replace('.html', ''),
        description,
        primaryColor: primary,
        url: pageUrl,
      })
      // AI visibility: structured data on the home page, built only from the
      // owner's verified facts (lib/aiSeo.ts, explained on /ai-visibility).
      if (filename === 'index.html') {
        html = injectJsonLd(html, buildSiteJsonLd({
          plan, siteName, description, siteBase, pageFilenames, homeHtml: html,
        }))
      }
      html = injectVisitPixel(html, `https://${SITES_DOMAIN}/api/hit?s=${projectId}`)
      // Last, so it only ever touches the copy being uploaded. The project's
      // stored HTML keeps its .html links, which is what the ZIP download
      // hands to the customer.
      html = prettifyLinks(html, filename, pageFilenames)

      const { error } = await supabaseAdmin.storage
        .from('sites')
        .upload(`${cleanSlug}/${filename}`, Buffer.from(html, 'utf-8'), {
          upsert: true,
          contentType: 'text/html; charset=utf-8',
          cacheControl: '60',
        })
      if (error) throw error
      publishedPages.push({ filename, name: page.name || filename.replace('.html', '') })
    }

    // AI visibility: robots.txt, sitemap.xml and llms.txt next to the pages.
    // The /s/ route already serves .txt and .xml files, and middleware sends
    // /robots.txt, /sitemap.xml and /llms.txt on every site address here.
    const ordered = orderPages(publishedPages)
    const siteFiles = [
      { name: 'robots.txt', type: 'text/plain; charset=utf-8', body: buildRobotsTxt(siteBase) },
      {
        name: 'sitemap.xml', type: 'application/xml; charset=utf-8',
        body: buildSitemapXml(ordered.map((p) => pageUrlFor(siteBase, p.filename)), new Date().toISOString()),
      },
      {
        name: 'llms.txt', type: 'text/plain; charset=utf-8',
        body: buildLlmsTxt({ plan, siteName, description, siteBase, pages: ordered }),
      },
    ]
    for (const f of siteFiles) {
      const { error } = await supabaseAdmin.storage
        .from('sites')
        .upload(`${cleanSlug}/${f.name}`, Buffer.from(f.body, 'utf-8'), {
          upsert: true,
          contentType: f.type,
          cacheControl: '60',
        })
      // Not worth failing the publish over: the pages themselves are live.
      if (error) console.error(`Upload of ${f.name} failed:`, error)
    }

    // Record the publication (one live site per project).
    const now = new Date().toISOString()
    const { error: upsertError } = await supabaseAdmin
      .from('published_sites')
      .upsert(
        {
          project_id: projectId,
          user_id: project.user_id,
          slug: cleanSlug,
          page_count: pages.length,
          updated_at: now,
        },
        { onConflict: 'project_id' }
      )
    if (upsertError) throw upsertError

    const url = `https://${cleanSlug}.${SITES_DOMAIN}`
    const origin = req.nextUrl.origin
    const pathUrl = `${origin}/s/${cleanSlug}/`

    // Let the dashboard show the live link with zero extra queries.
    await supabaseAdmin
      .from('projects')
      .update({ published_url: url, updated_at: now })
      .eq('id', projectId)

    return NextResponse.json({ url, pathUrl, slug: cleanSlug })
  } catch (error) {
    console.error('Publish error:', error)
    return NextResponse.json({ error: 'Failed to publish' }, { status: 500 })
  }
}
