// app/api/domain/route.ts
import { promises as dns } from 'node:dns'
import { NextRequest, NextResponse } from 'next/server'
import { getAuthedUser, supabaseAdmin } from '@/lib/serverAuth'
import { isPaidPlan } from '@/lib/pricing'

// Vercel is the only place that knows how to answer for a domain, so
// connecting one means two things happening together: telling Vercel to
// accept traffic for it, and recording here which site that traffic belongs
// to. Both live in this file.
//
// Environment variables:
//   VERCEL_TOKEN       — the only one you have to create yourself.
//                        vercel.com/account/tokens
//   VERCEL_PROJECT_ID  — set by Vercel automatically. Nothing to do, as
//                        long as "Enable access to System Environment
//                        Variables" is ticked in the project's environment
//                        variable settings.
//   VERCEL_TEAM_ID     — only needed when the project belongs to a team.
//                        On a personal account, leave it unset and every
//                        call below simply omits it.
// A pasted value can carry a trailing newline or space, which turns the
// header into "Bearer abc123<newline>" and fails with exactly the same
// message as a dead token. Trimming removes a whole class of confusion.
const VERCEL_TOKEN = (process.env.VERCEL_TOKEN || '').trim()
const VERCEL_PROJECT_ID = (process.env.VERCEL_PROJECT_ID || '').trim()

// A token reaches your personal account by default. Vercel now puts new
// accounts under a generated scope instead — the middle segment of the
// dashboard URL, vercel.com/<scope>/<project> — and without naming that
// scope every call looks in the wrong place and comes back "Not
// authorized". Set ONE of these:
//
//   VERCEL_TEAM_SLUG  the scope from the URL, e.g. acme-projects-1a2b3c4d
//   VERCEL_TEAM_ID    the team's id, from its Settings → General
//
// The slug is easier, since it is already on screen. Leave both unset only
// if the scope in the URL is your own username.
const VERCEL_TEAM_ID = (process.env.VERCEL_TEAM_ID || '').trim()
const VERCEL_TEAM_SLUG = (process.env.VERCEL_TEAM_SLUG || '').trim()

const SITES_DOMAIN = (process.env.NEXT_PUBLIC_SITES_DOMAIN || 'creapp.dev').toLowerCase()

interface VercelReply {
  ok: boolean
  status: number
  body: Record<string, unknown>
}

async function vercel(path: string, init: RequestInit = {}): Promise<VercelReply> {
  const url = new URL(`https://api.vercel.com${path}`)
  if (VERCEL_TEAM_ID) url.searchParams.set('teamId', VERCEL_TEAM_ID)
  else if (VERCEL_TEAM_SLUG) url.searchParams.set('slug', VERCEL_TEAM_SLUG)

  const res = await fetch(url.toString(), {
    ...init,
    headers: {
      Authorization: `Bearer ${VERCEL_TOKEN}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
    cache: 'no-store',
  })
  const body = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, body: body as Record<string, unknown> }
}

/** "https://WWW.Example.com/shop/" → "example.com".
 *  www is stripped on purpose: it is handled automatically below, so the
 *  customer never has to decide which of the two forms to type. */
function cleanDomain(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '')
}

/** The final label allows digits so punycode endings such as xn--p1ai
 *  (the .рф domain) are accepted, but must start with a letter so an IP
 *  address cannot pass as a domain. */
function isDomain(d: string): boolean {
  return d.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(d)
}

/** The caller must own the project, and the project must already be live —
 *  a domain has nothing to point at otherwise. */
async function ownedSite(projectId: string, userId: string, isAdmin: boolean) {
  const { data } = await supabaseAdmin
    .from('published_sites')
    .select('project_id, user_id, slug, custom_domain')
    .eq('project_id', projectId)
    .maybeSingle()
  if (!data) return null
  if (data.user_id !== userId && !isAdmin) return null
  return data
}

interface Challenge { type: string; domain: string; value: string }

/** What a name currently answers with in the customer's own DNS.
 *
 *  When a row below does not take effect, it is almost always because some
 *  other record already holds that name. The reasons are endless and
 *  provider-specific — parking pages, old hosts, redirect records, defaults
 *  that reappear — and listing them in the interface would mean maintaining
 *  a guide to every registrar on earth. Reporting the value instead says
 *  the same thing everywhere: here is what answers today, find the record
 *  holding it, change that one. */
async function currentTarget(name: string): Promise<string | null> {
  try {
    const cname = await dns.resolveCname(name)
    if (cname.length) return cname[0]
  } catch {
    // No CNAME. Fall through to an address lookup.
  }
  try {
    const a = await dns.resolve4(name)
    if (a.length) return a[0]
  } catch {
    // Nothing answers for this name at all.
  }
  return null
}

/** Vercel returns its recommendations ranked, and the array is not
 *  guaranteed to arrive in rank order, so pick rank 1 rather than the first
 *  element. Never hard-code these: the address of Vercel's network now
 *  differs between projects, and the constants are only a last resort. */
function bestIPv4(config: Record<string, unknown>): string | undefined {
  const list = (config.recommendedIPv4 as Array<{ rank: number; value: string[] }>) || []
  return [...list].sort((a, b) => Number(a.rank ?? 99) - Number(b.rank ?? 99))[0]?.value?.[0]
}

function bestCNAME(config: Record<string, unknown>): string | undefined {
  const list = (config.recommendedCNAME as Array<{ rank: number; value: string }>) || []
  return [...list].sort((a, b) => Number(a.rank ?? 99) - Number(b.rank ?? 99))[0]?.value
}

/** Turn Vercel's answer into the rows a customer types into their registrar. */
function dnsRecords(
  domain: string,
  apexName: string,
  config: Record<string, unknown>,
  verification: Challenge[]
) {
  const rows: Array<{ type: string; name: string; value: string; note?: string }> = []
  const ipv4 = bestIPv4(config)
  const cname = bestCNAME(config)

  if (domain === apexName) {
    // A root domain cannot use a CNAME, so it needs an address.
    rows.push({
      type: 'A',
      name: '@',
      value: ipv4 || '76.76.21.21',
      note: `This field may be called Host or Name. Providers disagree on how to write the root: enter @, or leave it empty, or type ${domain} — whichever yours accepts`,
    })
    // The www version is added to the project automatically, so the record
    // for it goes on the list without the customer having to ask.
    rows.push({
      type: 'CNAME',
      name: 'www',
      value: cname || 'cname.vercel-dns.com',
      note: `Some providers want the whole name here instead: www.${domain}`,
    })
  } else {
    rows.push({
      type: 'CNAME',
      name: domain.slice(0, -(apexName.length + 1)),
      value: cname || 'cname.vercel-dns.com',
      note: `Some providers want the whole name here instead: ${domain}`,
    })
  }

  // Only present when the domain is already attached to some other Vercel
  // account, which is the one case that needs proof of ownership.
  for (const v of verification || []) {
    rows.push({
      type: v.type,
      name: v.domain,
      value: v.value,
      note: `Proves the domain is yours. Some providers want only the first part: ${v.domain.split('.')[0]}`,
    })
  }

  return rows
}

/** Current state of a connected domain: the records to add, and whether
 *  they have landed yet. The live flag is written back so the publish route
 *  knows which address to put in the canonical tag.
 *
 *  `runVerify` is off by default. Verification is capped at 50 calls per
 *  hour for the whole account — not per customer — so it runs only when
 *  someone presses the check button, never on a timer.
 *
 *  `fallbackChallenges` exists because Vercel does not always return the
 *  challenge in the same place; the add call sometimes carries it when the
 *  lookup does not. */
async function status(
  domain: string,
  projectId: string,
  opts: { runVerify?: boolean; fallbackChallenges?: Challenge[] } = {}
) {
  if (opts.runVerify) {
    // A failure here is expected while the record is still missing, and the
    // lookup below reports the real state either way.
    await vercel(`/v9/projects/${VERCEL_PROJECT_ID}/domains/${domain}/verify`, { method: 'POST' })
  }

  const [project, config] = await Promise.all([
    vercel(`/v9/projects/${VERCEL_PROJECT_ID}/domains/${domain}`),
    vercel(`/v6/domains/${domain}/config?projectIdOrName=${VERCEL_PROJECT_ID}`),
  ])

  const apexName = (project.body.apexName as string) || domain
  const verification =
    (project.body.verification as Challenge[])?.length
      ? (project.body.verification as Challenge[])
      : opts.fallbackChallenges || []

  // Two separate things have to be true. `verified` means Vercel accepts
  // that the domain is ours; `misconfigured: false` means the records point
  // here and a certificate can be issued. Either one alone is not enough.
  const live = project.body.verified === true && config.body.misconfigured === false

  // Whether www reaches us as well. Worth its own call, but only for a root
  // domain and only once the main address works — a site that is live while
  // www quietly still points at the old host is where the "my site is
  // broken" messages come from, and nothing else here can see it.
  let wwwLive: boolean | null = null
  if (live && domain === apexName) {
    const wwwConfig = await vercel(
      `/v6/domains/www.${domain}/config?projectIdOrName=${VERCEL_PROJECT_ID}`
    )
    wwwLive = wwwConfig.body.misconfigured === false
  }

  // For anything not reaching us yet, say what does answer for it today.
  // This replaces every provider-specific instruction with one fact the
  // customer can act on wherever their DNS lives.
  const conflicts: Array<{ name: string; pointsTo: string }> = []
  const toCheck: string[] = []
  if (!live) toCheck.push(domain)
  if (wwwLive === false) toCheck.push(`www.${domain}`)

  for (const name of toCheck) {
    const pointsTo = await currentTarget(name)
    if (pointsTo) conflicts.push({ name, pointsTo })
  }

  await supabaseAdmin
    .from('published_sites')
    .update({ custom_domain_live: live })
    .eq('project_id', projectId)

  return {
    domain,
    live,
    wwwLive,
    conflicts,
    records: dnsRecords(domain, apexName, config.body, verification),
  }
}

// ── Read the current domain and its DNS state ──
export async function GET(req: NextRequest) {
  const user = await getAuthedUser(req)
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const projectId = req.nextUrl.searchParams.get('projectId') || ''
  const site = await ownedSite(projectId, user.id, user.isAdmin)
  if (!site) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (!site.custom_domain) return NextResponse.json({ domain: null })

  // Only the check button asks for verification.
  const runVerify = req.nextUrl.searchParams.get('verify') === '1'
  return NextResponse.json(await status(site.custom_domain, projectId, { runVerify }))
}

// ── Connect a domain ──
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    if (!VERCEL_TOKEN || !VERCEL_PROJECT_ID) {
      return NextResponse.json({ error: 'not_configured' }, { status: 500 })
    }

    // Same gate as publishing: checked here, not only on the button.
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

    const { projectId, domain: raw } = (await req.json()) as { projectId?: string; domain?: string }
    const domain = cleanDomain(raw)

    if (!projectId || !isDomain(domain)) {
      return NextResponse.json({ error: 'invalid_domain' }, { status: 400 })
    }
    if (domain === SITES_DOMAIN || domain.endsWith(`.${SITES_DOMAIN}`) || domain.endsWith('.vercel.app')) {
      return NextResponse.json({ error: 'reserved_domain' }, { status: 400 })
    }

    const site = await ownedSite(projectId, user.id, user.isAdmin)
    if (!site) return NextResponse.json({ error: 'not_published' }, { status: 404 })

    // Claim the domain here first. The unique index is what stops two
    // customers from claiming the same name, so it has to win the race
    // before Vercel is told anything.
    const { error: claimError } = await supabaseAdmin
      .from('published_sites')
      .update({ custom_domain: domain, custom_domain_live: false })
      .eq('project_id', projectId)
    if (claimError) {
      return NextResponse.json({ error: 'domain_taken' }, { status: 409 })
    }

    const added = await vercel(`/v10/projects/${VERCEL_PROJECT_ID}/domains`, {
      method: 'POST',
      body: JSON.stringify({ name: domain }),
    })

    // Vercel has three ways of saying no, and they mean different things to
    // the customer. 409 is the ordinary one and is also what a retry looks
    // like, so it is allowed through to the status check below.
    if (!added.ok && added.status !== 409) {
      await supabaseAdmin
        .from('published_sites')
        .update({ custom_domain: site.custom_domain })
        .eq('project_id', projectId)

      // Vercel puts the real cause in error.code and error.message. Read it
      // rather than guessing from the status number, because 403 is what
      // Vercel returns whenever authentication fails — a wrong, expired or
      // wrongly scoped token — and not, as the name might suggest, because
      // the domain belongs to somebody else.
      const err = (added.body.error || {}) as { code?: string; message?: string }
      console.error('Vercel add-domain failed', {
        status: added.status,
        code: err.code,
        message: err.message,
        domain,
        scopeSent: VERCEL_TEAM_ID ? `teamId=${VERCEL_TEAM_ID}` : VERCEL_TEAM_SLUG ? `slug=${VERCEL_TEAM_SLUG}` : '(none — personal account)',
        projectId: VERCEL_PROJECT_ID,
        // Length only, never the token. A value that is far shorter than
        // the one on the tokens page was truncated on paste.
        tokenLength: VERCEL_TOKEN.length,
      })

      const reason =
        added.status === 401 || added.status === 403 ? 'vercel_auth'
        : added.status === 402 ? 'vercel_plan'
        : added.status === 429 ? 'too_many_requests'
        : 'vercel_rejected'

      // `detail` carries Vercel's own wording to the screen so the cause is
      // visible without opening the logs. Please delete it, and the line
      // that shows it in CustomDomain.tsx, once domains are working — it is
      // a debugging aid, not something customers should read.
      return NextResponse.json(
        { error: reason, detail: [err.code, err.message].filter(Boolean).join(': ') },
        { status: 400 }
      )
    }

    // Add the www version too, redirecting to the bare name. This is the
    // single biggest source of "my site is broken" messages: a customer
    // types their domain with www out of habit, lands nowhere, and writes
    // in. Vercel's own guidance is to add both and redirect one.
    // A 409 here is expected on a retry and is not worth reporting.
    if ((added.body.apexName as string) === domain || added.status === 409) {
      const www = await vercel(`/v10/projects/${VERCEL_PROJECT_ID}/domains`, {
        method: 'POST',
        body: JSON.stringify({ name: `www.${domain}`, redirect: domain, redirectStatusCode: 308 }),
      })
      // Not fatal — the main address still works without it — but silence
      // here meant a www that never got added looked identical to a www
      // whose DNS record was missing.
      if (!www.ok && www.status !== 409) {
        const wwwErr = (www.body.error || {}) as { code?: string; message?: string }
        console.error('Vercel add-www failed', {
          status: www.status,
          code: wwwErr.code,
          message: wwwErr.message,
          domain: `www.${domain}`,
        })
      }
    }

    return NextResponse.json(
      await status(domain, projectId, {
        fallbackChallenges: (added.body.verification as Challenge[]) || [],
      })
    )
  } catch (error) {
    console.error('Domain connect error:', error)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}

// ── Disconnect ──
export async function DELETE(req: NextRequest) {
  const user = await getAuthedUser(req)
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const projectId = req.nextUrl.searchParams.get('projectId') || ''
  const site = await ownedSite(projectId, user.id, user.isAdmin)
  if (!site) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  if (site.custom_domain) {
    // Detach both names from the project first, then drop them from the
    // account. Leaving them attached to the account would quietly eat into
    // the domain allowance for every customer who ever cancels.
    // Failures are ignored on purpose — the site must come off the
    // customer's domain either way.
    await Promise.all([
      vercel(`/v9/projects/${VERCEL_PROJECT_ID}/domains/${site.custom_domain}`, { method: 'DELETE' }),
      vercel(`/v9/projects/${VERCEL_PROJECT_ID}/domains/www.${site.custom_domain}`, { method: 'DELETE' }),
    ])
    await Promise.all([
      vercel(`/v6/domains/${site.custom_domain}`, { method: 'DELETE' }),
      vercel(`/v6/domains/www.${site.custom_domain}`, { method: 'DELETE' }),
    ])
  }
  await supabaseAdmin
    .from('published_sites')
    .update({ custom_domain: null, custom_domain_live: false })
    .eq('project_id', projectId)

  return NextResponse.json({ domain: null })
}
