import { NextResponse } from 'next/server'
import { rejectUnauthorizedCron } from '@/lib/server/cron-auth'
import { applyDueChangeRequests } from '@/lib/server/super-admins'

// Daily: apply super admin edit/removal requests left unanswered for 7 days
export async function GET(request: Request) {
  const rejected = rejectUnauthorizedCron(request)
  if (rejected) return rejected
  try {
    const applied = await applyDueChangeRequests()
    return NextResponse.json({ success: true, applied })
  } catch (err) {
    console.error('Failed to apply super admin requests:', err)
    return NextResponse.json({ error: 'Failed' }, { status: 500 })
  }
}
