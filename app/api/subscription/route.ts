import { NextRequest, NextResponse } from 'next/server'
import { getAuthedUser, getOrCreateSubscription } from '@/lib/serverAuth'

// Identity comes from the verified bearer token, never from the request body.
//
// This route used to take `userId` from the JSON body and hand it straight to
// getOrCreateSubscription. Anyone could POST someone else's user id and read
// that account's plan and credit balance — and because the lookup provisions
// lazily, an unrecognised id would have a fresh row written for it. The rest
// of the API (/api/projects, /api/chat, /api/publish, /api/generate-page) had
// already moved to getAuthedUser; this one was missed.
//
// Provisioning still lives in getOrCreateSubscription so this route and
// /api/projects can never disagree about what a new user is entitled to.

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthedUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const sub = await getOrCreateSubscription(user.id)
    return NextResponse.json({ plan: sub.plan, credits: sub.credits })
  } catch (error) {
    console.error('Subscription check error:', error)
    // Deliberately NOT { credits: 0 } — a failed lookup used to look
    // identical to an empty balance and locked the user out of the UI.
    return NextResponse.json({ error: 'lookup_failed' }, { status: 500 })
  }
}
