import { createHash, randomBytes } from 'crypto'
import { createClient } from '@supabase/supabase-js'
import { sendEmail, escapeHtml, siteForDomain } from '@/lib/server/notify'

/**
 * Super admin roster helpers. Server-only, service role: import from server actions and cron routes.
 * Not a 'use server' module on purpose, so none of this is callable from the browser directly.
 */

export const admin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

export const REQUEST_WINDOW_DAYS = 7

export type EditChanges = { full_name?: string | null; email?: string; phone?: string | null }

export type ChangeRequest = {
  id: string
  target_user_id: string
  kind: 'edit' | 'remove'
  changes: EditChanges | null
  reason: string | null
  requested_by: string | null
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'auto_applied' | 'failed'
  objection: string | null
  auto_apply_at: string
  created_at: string
  decided_at: string | null
  error: string | null
}

export function newInviteToken() {
  const token = randomBytes(32).toString('base64url')
  return { token, hash: hashToken(token) }
}

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

export function appUrl() {
  return siteForDomain('childcare').appUrl
}

/** Simple branded email: a heading, a few paragraphs and an optional button. */
export async function emailSuperAdmin(to: string | null | undefined, subject: string, paragraphs: string[], cta?: { label: string; url: string }) {
  if (!to) return
  const body = paragraphs.map(p => `<p style="margin:0 0 14px;color:#334155;font-size:15px;line-height:1.5">${escapeHtml(p)}</p>`).join('')
  const button = cta
    ? `<p style="margin:22px 0"><a href="${cta.url}" style="background:#2563eb;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700;display:inline-block">${escapeHtml(cta.label)}</a></p>`
    : ''
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:520px;margin:0 auto;padding:24px">
    <div style="font-weight:800;color:#0f172a;font-size:18px;margin-bottom:18px">CareLocal · Super Admin</div>
    ${body}${button}
    <p style="margin-top:28px;color:#94a3b8;font-size:12px">If you weren't expecting this, contact another CareLocal super admin.</p>
  </div>`
  await sendEmail({ to, subject, html, domainKey: 'childcare' })
}

export async function displayName(userId: string | null | undefined) {
  if (!userId) return 'A super admin'
  const { data } = await admin().from('super_admins').select('full_name, email').eq('user_id', userId).maybeSingle()
  return data?.full_name || data?.email || 'A super admin'
}

async function superAdminEmails(excludeIds: string[] = []) {
  const { data } = await admin().from('super_admins').select('user_id, email')
  return (data ?? []).filter(a => !excludeIds.includes(a.user_id)).map(a => a.email as string)
}

/** Grant or revoke the permission flag that every existing check reads. */
export async function setSuperAdminFlag(userId: string, isSuperAdmin: boolean) {
  const db = admin()
  const { data: target, error: readError } = await db.auth.admin.getUserById(userId)
  if (readError || !target?.user) return readError?.message || 'Account not found'
  const meta: Record<string, unknown> = { ...(target.user.app_metadata ?? {}), is_super_admin: isSuperAdmin }
  // A super admin never waits on sign-up approval
  if (isSuperAdmin) meta.approval_status = 'approved'
  const { error } = await db.auth.admin.updateUserById(userId, { app_metadata: meta })
  if (error) return error.message
  if (isSuperAdmin) {
    await db.from('account_approvals')
      .update({ status: 'approved', reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('user_id', userId)
  }
  return null
}

/**
 * Apply an accepted (or overdue) request. The row is claimed first with a conditional update,
 * so two callers (the admin clicking Accept and the cron) can never apply it twice.
 */
export async function applyChangeRequest(requestId: string, outcome: 'accepted' | 'auto_applied', decidedBy: string | null) {
  const db = admin()
  const { data: claimed } = await db.from('super_admin_change_requests')
    .update({ status: outcome, decided_at: new Date().toISOString(), decided_by: decidedBy })
    .eq('id', requestId).eq('status', 'pending')
    .select('*').maybeSingle()
  const req = claimed as ChangeRequest | null
  if (!req) return 'This request is no longer open.'

  const failWith = async (message: string) => {
    await db.from('super_admin_change_requests').update({ status: 'failed', error: message }).eq('id', requestId)
    return message
  }

  const { data: target } = await db.from('super_admins').select('user_id, full_name, email, phone').eq('user_id', req.target_user_id).maybeSingle()
  if (!target) return failWith('This person is no longer a super admin.')

  if (req.kind === 'edit') {
    const c = req.changes ?? {}
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (c.full_name !== undefined) patch.full_name = c.full_name
    if (c.phone !== undefined) patch.phone = c.phone
    if (c.email !== undefined && c.email.toLowerCase() !== String(target.email).toLowerCase()) {
      // The sign-in email changes too; the affected admin agreed (or did not object within the window)
      const { error } = await db.auth.admin.updateUserById(req.target_user_id, { email: c.email, email_confirm: true })
      if (error) return failWith(`Could not change the sign-in email: ${error.message}`)
      patch.email = c.email
    }
    const { error } = await db.from('super_admins').update(patch).eq('user_id', req.target_user_id)
    if (error) return failWith(error.message)
  } else {
    const { count } = await db.from('super_admins').select('user_id', { count: 'exact', head: true })
    if ((count ?? 0) <= 1) return failWith('CareLocal must always have at least one super admin.')
    const flagError = await setSuperAdminFlag(req.target_user_id, false)
    if (flagError) return failWith(flagError)
    await db.from('super_admins').delete().eq('user_id', req.target_user_id)
    // End their sessions so the old token cannot be refreshed
    await db.rpc('revoke_user_sessions', { p_user_id: req.target_user_id })
  }

  // Let everyone involved know
  const requester = await displayName(req.requested_by)
  const how = outcome === 'auto_applied' ? `after ${REQUEST_WINDOW_DAYS} days without a response` : 'after it was accepted'
  if (req.kind === 'edit') {
    await emailSuperAdmin(target.email, 'Your super admin details were updated',
      [`The change ${requester} requested to your details was applied ${how}.`], { label: 'Open Super Admins', url: `${appUrl()}/admin/super-admins` })
  } else {
    await emailSuperAdmin(target.email, 'You are no longer a CareLocal super admin',
      [`Your super admin access was removed ${how}. Your regular account, if you have one, is not affected.`])
    for (const email of await superAdminEmails([req.target_user_id])) {
      await emailSuperAdmin(email, `${target.full_name || target.email} was removed as super admin`,
        [`The removal requested by ${requester} was applied ${how}.`])
    }
  }
  return null
}

/** Apply every request whose window has passed. Called by the daily cron and when the page loads. */
export async function applyDueChangeRequests() {
  const { data } = await admin().from('super_admin_change_requests')
    .select('id').eq('status', 'pending').lte('auto_apply_at', new Date().toISOString()).limit(50)
  let applied = 0
  for (const r of data ?? []) {
    if (!(await applyChangeRequest(r.id, 'auto_applied', null))) applied++
  }
  return applied
}
