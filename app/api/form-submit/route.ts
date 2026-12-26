import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/serverAuth'

// Public endpoint: contact forms on published Creapp sites (subdomain, /s/
// path, or downloaded ZIP hosted anywhere) POST here as a plain HTML form
// navigation — no JavaScript, no CORS involved. Submissions land in the
// form_submissions table and appear in the owner's dashboard Messages tab.

export const maxDuration = 30

const RATE_LIMIT_PER_HOUR = 20
const MAX_FIELDS = 25
const MAX_VALUE_LEN = 2000

function htmlPage(title: string, body: string, status: number): NextResponse {
  return new NextResponse(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#fafafa">
<div style="text-align:center;max-width:420px;padding:24px">
<h1 style="font-size:22px;color:#111;margin-bottom:8px">${title}</h1>
<p style="color:#666;font-size:15px;line-height:1.5">${body}</p>
<p style="margin-top:20px"><a href="javascript:history.back()" style="color:#4f46e5;font-size:14px;text-decoration:none">&larr; Back to the site</a></p>
<p style="margin-top:28px;font-size:12px;color:#bbb">Powered by <a href="https://creapp.dev" style="color:#999">Creapp</a></p>
</div></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  )
}

export async function GET() {
  return htmlPage(
    'Creapp forms',
    'This address receives contact-form submissions from websites built with Creapp. There is nothing to see here — but you could build your own site in minutes.',
    200
  )
}

export async function POST(req: NextRequest) {
  try {
    let form: FormData
    try {
      form = await req.formData()
    } catch {
      return htmlPage('Something went wrong', 'The form could not be read. Please go back and try again.', 400)
    }

    const val = (k: string): string => {
      const v = form.get(k)
      return typeof v === 'string' ? v.trim() : ''
    }

    // Honeypot: bots fill the invisible "company" field — drop silently
    // with a success page so they don't learn anything.
    if (val('company')) {
      return htmlPage('Message sent', 'Thanks! Your message has been delivered.', 200)
    }

    const site = val('site')
    if (!site || site === '__CREAPP_SITE_ID__' || site.length > 60) {
      return htmlPage(
        'Form not connected',
        'This form is not linked to a site yet. If you are the site owner, please republish your site from Creapp.',
        404
      )
    }

    const { data: project } = await supabaseAdmin
      .from('projects')
      .select('id, user_id')
      .eq('id', site)
      .single()
    if (!project) {
      return htmlPage(
        'Form not connected',
        'This form is not linked to an active site. If you are the site owner, please republish your site from Creapp.',
        404
      )
    }

    // Per-site rate limit to keep abuse and storage in check.
    const hourAgo = new Date(Date.now() - 3600_000).toISOString()
    const { count } = await supabaseAdmin
      .from('form_submissions')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', project.id)
      .gte('created_at', hourAgo)
    if ((count ?? 0) >= RATE_LIMIT_PER_HOUR) {
      return htmlPage(
        'Please try again later',
        'This site has received a lot of messages in the last hour. Please try again in a little while, or contact the business directly.',
        429
      )
    }

    // Collect the visible fields into a JSON payload.
    const payload: Record<string, string> = {}
    let fields = 0
    for (const [key, value] of form.entries()) {
      if (key === 'site' || key === 'company' || key === 'form_name') continue
      if (typeof value !== 'string') continue
      if (fields >= MAX_FIELDS) break
      const cleanKey = key.slice(0, 100)
      payload[cleanKey] = value.trim().slice(0, MAX_VALUE_LEN)
      fields++
    }

    const formName = (val('form_name') || 'contact').slice(0, 50)
    const senderName = (payload.name || payload.full_name || payload.fullname || '').slice(0, 200)
    const senderEmail = (payload.email || '').slice(0, 200)

    const { error } = await supabaseAdmin.from('form_submissions').insert({
      project_id: project.id,
      user_id: project.user_id,
      form_name: formName,
      sender_name: senderName,
      sender_email: senderEmail,
      data: payload,
    })
    if (error) {
      console.error('form-submit insert error:', error)
      return htmlPage('Something went wrong', 'Your message could not be delivered. Please go back and try again.', 500)
    }

    // Best-effort email notification — never blocks the visitor's page,
    // and self-disables when RESEND_API_KEY is not configured.
    const RESEND_KEY = process.env.RESEND_API_KEY
    if (RESEND_KEY) {
      try {
        const { data: owner } = await supabaseAdmin.auth.admin.getUserById(project.user_id)
        const to = owner?.user?.email
        if (to) {
          const lines = Object.entries(payload)
            .filter(([, v]) => v)
            .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`)
            .join('\n')
          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              from: process.env.NOTIFY_FROM_EMAIL || 'Creapp <notifications@creapp.dev>',
              to,
              reply_to: senderEmail || undefined,
              subject: `New ${formName} message${senderName ? ` from ${senderName}` : ''} — your site`,
              text: `${lines}\n\n${senderEmail ? 'Reply to this email to answer directly.\n' : ''}All messages: https://${process.env.NEXT_PUBLIC_SITES_DOMAIN || 'creapp.dev'}/dashboard`,
            }),
          })
        }
      } catch (mailErr) {
        console.error('notification email failed:', mailErr)
      }
    }

    return htmlPage('Message sent ✓', 'Thanks! Your message has been delivered — you can expect a reply soon.', 200)
  } catch (err) {
    console.error('form-submit error:', err)
    return htmlPage('Something went wrong', 'Your message could not be delivered. Please go back and try again.', 500)
  }
}
