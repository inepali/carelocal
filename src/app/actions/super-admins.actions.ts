'use server'

import { createClient } from '@/lib/supabase/server'
import {
  admin, appUrl, applyChangeRequest, applyDueChangeRequests, displayName, emailSuperAdmin, hashToken,
  newInviteToken, setSuperAdminFlag, REQUEST_WINDOW_DAYS, type ChangeRequest, type EditChanges,
} from '@/lib/server/super-admins'

/**
 * Super admin management.
 *   Add    → invite by email; they become a super admin only when they accept.
 *   Edit   → change request the affected admin accepts or declines (applies after 7 days without an answer).
 *   Remove → change request the affected admin accepts; they can object but not block it
 *            (applies after 7 days). Nobody can remove the last super admin.
 * Editing your own details applies immediately; stepping down yourself does too.
 */

type Fail = { success: false; error: string }
const fail = (error: string): Fail => ({ success: false, error })
const ok = { success: true as const }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

async function currentUser() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  return user
}

async function requireSuperAdmin() {
  const user = await currentUser()
  return user?.app_metadata?.is_super_admin === true ? user : null
}

function clean(value: string | null | undefined, max = 120) {
  const v = (value ?? '').trim().slice(0, max)
  return v || null
}

// ─── Roster ──────────────────────────────────────────────────────────────────

export type SuperAdminRow = { user_id: string; full_name: string | null; email: string; phone: string | null; created_at: string; added_by_name: string | null }
export type InviteRow = { id: string; email: string; full_name: string | null; phone: string | null; invited_by_name: string; expires_at: string; created_at: string }
export type RequestRow = ChangeRequest & { target_name: string; requested_by_name: string }

export async function getSuperAdminsPage() {
  const me = await requireSuperAdmin()
  if (!me) return fail('Not allowed')

  // Settle anything whose 7-day window has passed (the daily cron does the same)
  await applyDueChangeRequests()

  const db = admin()
  const [{ data: admins }, { data: invites }, { data: requests }] = await Promise.all([
    db.from('super_admins').select('user_id, full_name, email, phone, created_at, added_by').order('created_at'),
    db.from('super_admin_invites').select('id, email, full_name, phone, invited_by, expires_at, created_at')
      .eq('status', 'pending').order('created_at', { ascending: false }),
    db.from('super_admin_change_requests').select('*').order('created_at', { ascending: false }).limit(40),
  ])

  // Make sure the signed-in super admin is on the roster (e.g. flagged by hand before this feature)
  let roster = admins ?? []
  if (!roster.some(a => a.user_id === me.id)) {
    const { data: added } = await db.from('super_admins')
      .upsert({ user_id: me.id, email: me.email ?? '', full_name: me.user_metadata?.full_name ?? null })
      .select('user_id, full_name, email, phone, created_at, added_by').maybeSingle()
    if (added) roster = [...roster, added]
  }

  const nameOf = (id: string | null | undefined) => {
    const a = roster.find(x => x.user_id === id)
    return a ? (a.full_name || a.email) : id ? 'Former super admin' : 'System'
  }

  return {
    success: true as const,
    me: me.id,
    admins: roster.map(a => ({ ...a, added_by_name: a.added_by ? nameOf(a.added_by) : null })) as SuperAdminRow[],
    invites: (invites ?? []).map(i => ({ ...i, invited_by_name: nameOf(i.invited_by) })) as InviteRow[],
    requests: ((requests ?? []) as ChangeRequest[]).map(r => ({
      ...r, target_name: nameOf(r.target_user_id), requested_by_name: nameOf(r.requested_by),
    })) as RequestRow[],
  }
}

/** Requests waiting on the signed-in super admin (for the banner on every admin page). */
export async function getMyOpenRequests() {
  const me = await requireSuperAdmin()
  if (!me) return [] as RequestRow[]
  const { data } = await admin().from('super_admin_change_requests')
    .select('*').eq('target_user_id', me.id).eq('status', 'pending').order('created_at')
  const rows = (data ?? []) as ChangeRequest[]
  return Promise.all(rows.map(async r => ({ ...r, target_name: '', requested_by_name: await displayName(r.requested_by) }))) as Promise<RequestRow[]>
}

// ─── Add (invite) ────────────────────────────────────────────────────────────

async function sendInviteEmail(email: string, token: string, inviterName: string, name: string | null) {
  await emailSuperAdmin(email, `${inviterName} invited you to be a CareLocal super admin`, [
    `Hi${name ? ` ${name}` : ''},`,
    `${inviterName} invited you to be a super admin of CareLocal. Super admins can approve new sign-ups, manage every center and staff account, and change platform settings.`,
    `The invitation expires in ${REQUEST_WINDOW_DAYS} days. Sign in (or create a login) with this email address to accept.`,
  ], { label: 'Review invitation', url: `${appUrl()}/super-admin-invite/${token}` })
}

export async function inviteSuperAdmin(input: { email: string; full_name?: string; phone?: string }) {
  const me = await requireSuperAdmin()
  if (!me) return fail('Not allowed')
  const email = input.email.trim().toLowerCase()
  if (!EMAIL_RE.test(email)) return fail('Enter a valid email address.')

  const db = admin()
  const { data: existing } = await db.from('super_admins').select('user_id').ilike('email', email).maybeSingle()
  if (existing) return fail('This person is already a super admin.')

  // Replace an older open invite for the same email
  await db.from('super_admin_invites').update({ status: 'revoked', decided_at: new Date().toISOString() })
    .ilike('email', email).eq('status', 'pending')

  const { token, hash } = newInviteToken()
  const fullName = clean(input.full_name)
  const { error } = await db.from('super_admin_invites').insert({
    email, full_name: fullName, phone: clean(input.phone, 30), token_hash: hash, invited_by: me.id,
    expires_at: new Date(Date.now() + REQUEST_WINDOW_DAYS * 86400_000).toISOString(),
  })
  if (error) return fail(error.message)

  await sendInviteEmail(email, token, await displayName(me.id), fullName)
  return ok
}

export async function resendSuperAdminInvite(inviteId: string) {
  const me = await requireSuperAdmin()
  if (!me) return fail('Not allowed')
  const { token, hash } = newInviteToken()
  const { data: invite, error } = await admin().from('super_admin_invites')
    .update({ token_hash: hash, expires_at: new Date(Date.now() + REQUEST_WINDOW_DAYS * 86400_000).toISOString() })
    .eq('id', inviteId).eq('status', 'pending').select('email, full_name').maybeSingle()
  if (error) return fail(error.message)
  if (!invite) return fail('This invitation is no longer open.')
  await sendInviteEmail(invite.email, token, await displayName(me.id), invite.full_name)
  return ok
}

export async function revokeSuperAdminInvite(inviteId: string) {
  if (!(await requireSuperAdmin())) return fail('Not allowed')
  const { error } = await admin().from('super_admin_invites')
    .update({ status: 'revoked', decided_at: new Date().toISOString() }).eq('id', inviteId).eq('status', 'pending')
  return error ? fail(error.message) : ok
}

// ─── Invite page (the invitee; not a super admin yet) ────────────────────────

async function findInvite(token: string) {
  if (!token || token.length < 20) return null
  const { data } = await admin().from('super_admin_invites')
    .select('id, email, full_name, phone, status, invited_by, expires_at').eq('token_hash', hashToken(token)).maybeSingle()
  return data
}

export async function getSuperAdminInvite(token: string) {
  const invite = await findInvite(token)
  if (!invite) return fail('This invitation link is not valid.')
  const user = await currentUser()
  const state = invite.status !== 'pending' ? 'closed' : new Date(invite.expires_at) < new Date() ? 'expired' : 'open'
  return {
    success: true as const,
    state: state as 'open' | 'closed' | 'expired',
    email: invite.email as string,
    fullName: invite.full_name as string | null,
    invitedBy: await displayName(invite.invited_by),
    signedInEmail: user?.email ?? null,
    alreadySuperAdmin: user?.app_metadata?.is_super_admin === true,
  }
}

async function grantFromInvite(invite: NonNullable<Awaited<ReturnType<typeof findInvite>>>, userId: string, fullName: string | null) {
  const db = admin()
  // Claim the invite first so it can only be used once
  const { data: claimed } = await db.from('super_admin_invites')
    .update({ status: 'accepted', accepted_by: userId, decided_at: new Date().toISOString() })
    .eq('id', invite.id).eq('status', 'pending').select('id').maybeSingle()
  if (!claimed) return 'This invitation was already used or revoked.'

  const flagError = await setSuperAdminFlag(userId, true)
  if (flagError) {
    await db.from('super_admin_invites').update({ status: 'pending', accepted_by: null, decided_at: null }).eq('id', invite.id)
    return flagError
  }
  await db.from('super_admins').upsert({
    user_id: userId, email: invite.email, full_name: fullName || invite.full_name, phone: invite.phone, added_by: invite.invited_by,
  })

  const newName = fullName || invite.full_name || invite.email
  const { data: others } = await db.from('super_admins').select('user_id, email').neq('user_id', userId)
  for (const a of others ?? []) {
    await emailSuperAdmin(a.email, `${newName} is now a CareLocal super admin`,
      [`${newName} accepted the invitation from ${await displayName(invite.invited_by)}.`],
      { label: 'Open Super Admins', url: `${appUrl()}/admin/super-admins` })
  }
  return null
}

/** Accept while signed in with the invited email. */
export async function acceptSuperAdminInvite(token: string) {
  const invite = await findInvite(token)
  if (!invite || invite.status !== 'pending') return fail('This invitation is no longer open.')
  if (new Date(invite.expires_at) < new Date()) return fail('This invitation has expired. Ask a super admin to send a new one.')
  const user = await currentUser()
  if (!user) return fail('Please sign in first.')
  if ((user.email ?? '').toLowerCase() !== invite.email.toLowerCase()) {
    return fail(`This invitation is for ${invite.email}. Sign in with that email to accept it.`)
  }
  const error = await grantFromInvite(invite, user.id, null)
  return error ? fail(error) : ok
}

/**
 * Accept by creating a new login. The invite link was emailed to this address, so the email is
 * treated as confirmed. If a login already exists for it, the person must sign in instead.
 */
export async function acceptSuperAdminInviteWithNewAccount(token: string, fullName: string, password: string) {
  const invite = await findInvite(token)
  if (!invite || invite.status !== 'pending') return fail('This invitation is no longer open.')
  if (new Date(invite.expires_at) < new Date()) return fail('This invitation has expired. Ask a super admin to send a new one.')
  if (password.length < 10) return fail('Use a password of at least 10 characters.')

  const { data, error } = await admin().auth.admin.createUser({
    email: invite.email,
    password,
    email_confirm: true,
    user_metadata: { full_name: clean(fullName) },
  })
  if (error || !data.user) {
    return fail(/registered|exists/i.test(error?.message ?? '')
      ? 'A login already exists for this email. Sign in with it, then open this link again to accept.'
      : error?.message || 'Could not create your login.')
  }
  const grantError = await grantFromInvite(invite, data.user.id, clean(fullName))
  return grantError ? fail(grantError) : { success: true as const, email: invite.email }
}

// ─── Edit ────────────────────────────────────────────────────────────────────

export async function requestSuperAdminEdit(targetId: string, input: { full_name?: string; email?: string; phone?: string }, reason?: string) {
  const me = await requireSuperAdmin()
  if (!me) return fail('Not allowed')
  const db = admin()
  const { data: target } = await db.from('super_admins').select('user_id, full_name, email, phone').eq('user_id', targetId).maybeSingle()
  if (!target) return fail('Super admin not found.')

  const changes: EditChanges = {}
  const name = clean(input.full_name)
  const phone = clean(input.phone, 30)
  const email = input.email?.trim().toLowerCase()
  if (input.full_name !== undefined && name !== (target.full_name ?? null)) changes.full_name = name
  if (input.phone !== undefined && phone !== (target.phone ?? null)) changes.phone = phone
  if (email !== undefined && email !== String(target.email).toLowerCase()) {
    if (!EMAIL_RE.test(email)) return fail('Enter a valid email address.')
    changes.email = email
  }
  if (Object.keys(changes).length === 0) return fail('Nothing changed.')

  // Your own details: no approval needed
  if (targetId === me.id) {
    const { data: req, error } = await db.from('super_admin_change_requests')
      .insert({ target_user_id: me.id, kind: 'edit', changes, requested_by: me.id }).select('id').single()
    if (error) return fail(error.message)
    const applyError = await applyChangeRequest(req.id, 'accepted', me.id)
    return applyError ? fail(applyError) : { success: true as const, applied: true }
  }

  const { error } = await db.from('super_admin_change_requests').insert({
    target_user_id: targetId, kind: 'edit', changes, reason: clean(reason, 500), requested_by: me.id,
    auto_apply_at: new Date(Date.now() + REQUEST_WINDOW_DAYS * 86400_000).toISOString(),
  })
  if (error) return fail(/one_open|duplicate/i.test(error.message) ? 'There is already an open edit request for this person.' : error.message)

  const summary = describeChanges(changes, target)
  await emailSuperAdmin(target.email, 'Please approve a change to your super admin details', [
    `${await displayName(me.id)} wants to update your details: ${summary}.`,
    ...(reason?.trim() ? [`Reason: ${reason.trim()}`] : []),
    `Accept or decline it in the admin console. If you don't respond within ${REQUEST_WINDOW_DAYS} days, it will be applied automatically.`,
  ], { label: 'Review change', url: `${appUrl()}/admin/super-admins` })
  return { success: true as const, applied: false }
}

function describeChanges(c: EditChanges, current: { full_name?: string | null; email?: string; phone?: string | null }) {
  const parts: string[] = []
  if (c.full_name !== undefined) parts.push(`name "${current.full_name || '—'}" → "${c.full_name || '—'}"`)
  if (c.email !== undefined) parts.push(`sign-in email ${current.email} → ${c.email}`)
  if (c.phone !== undefined) parts.push(`phone ${current.phone || '—'} → ${c.phone || '—'}`)
  return parts.join('; ')
}

// ─── Remove ──────────────────────────────────────────────────────────────────

export async function requestSuperAdminRemoval(targetId: string, reason?: string) {
  const me = await requireSuperAdmin()
  if (!me) return fail('Not allowed')
  if (targetId === me.id) return fail('Use "Step down" to remove yourself.')
  const db = admin()
  const { data: target } = await db.from('super_admins').select('user_id, email').eq('user_id', targetId).maybeSingle()
  if (!target) return fail('Super admin not found.')

  const { error } = await db.from('super_admin_change_requests').insert({
    target_user_id: targetId, kind: 'remove', reason: clean(reason, 500), requested_by: me.id,
    auto_apply_at: new Date(Date.now() + REQUEST_WINDOW_DAYS * 86400_000).toISOString(),
  })
  if (error) return fail(/one_open|duplicate/i.test(error.message) ? 'A removal is already pending for this person.' : error.message)

  await emailSuperAdmin(target.email, 'Your CareLocal super admin access is being removed', [
    `${await displayName(me.id)} requested to remove your super admin access.`,
    ...(reason?.trim() ? [`Reason: ${reason.trim()}`] : []),
    `Please accept it in the admin console. If you don't respond, it takes effect automatically in ${REQUEST_WINDOW_DAYS} days. If you disagree, you can record an objection, which is sent to every super admin.`,
  ], { label: 'Review request', url: `${appUrl()}/admin/super-admins` })
  return ok
}

/** Remove yourself (immediate). */
export async function stepDownAsSuperAdmin() {
  const me = await requireSuperAdmin()
  if (!me) return fail('Not allowed')
  const db = admin()
  const { count } = await db.from('super_admins').select('user_id', { count: 'exact', head: true })
  if ((count ?? 0) <= 1) return fail('You are the only super admin. Invite someone else first.')
  const { data: req, error } = await db.from('super_admin_change_requests')
    .insert({ target_user_id: me.id, kind: 'remove', reason: 'Stepped down', requested_by: me.id }).select('id').single()
  if (error) return fail(/one_open|duplicate/i.test(error.message) ? 'A removal is already pending for you — accept it instead.' : error.message)
  const applyError = await applyChangeRequest(req.id, 'accepted', me.id)
  return applyError ? fail(applyError) : ok
}

// ─── Respond / cancel ────────────────────────────────────────────────────────

/**
 * The affected super admin responds.
 *   accept  → applied now (edit or remove)
 *   decline → edits only: closes the request
 *   object  → removals only: records the objection and tells every super admin; it still applies on schedule
 */
export async function respondToSuperAdminRequest(requestId: string, response: 'accept' | 'decline' | 'object', note?: string) {
  const me = await requireSuperAdmin()
  if (!me) return fail('Not allowed')
  const db = admin()
  const { data } = await db.from('super_admin_change_requests').select('*').eq('id', requestId).maybeSingle()
  const req = data as ChangeRequest | null
  if (!req || req.status !== 'pending') return fail('This request is no longer open.')
  if (req.target_user_id !== me.id) return fail('Only the person this request is about can respond to it.')

  if (response === 'accept') {
    const error = await applyChangeRequest(req.id, 'accepted', me.id)
    return error ? fail(error) : ok
  }

  const requesterEmail = (await db.from('super_admins').select('email').eq('user_id', req.requested_by ?? '').maybeSingle()).data?.email
  const myName = await displayName(me.id)

  if (response === 'decline') {
    if (req.kind !== 'edit') return fail('A removal cannot be declined. You can record an objection instead.')
    const { error } = await db.from('super_admin_change_requests')
      .update({ status: 'declined', decided_at: new Date().toISOString(), decided_by: me.id, objection: clean(note, 500) })
      .eq('id', req.id).eq('status', 'pending')
    if (error) return fail(error.message)
    await emailSuperAdmin(requesterEmail, `${myName} declined your edit`,
      [`${myName} declined the change you requested to their details.`, ...(note?.trim() ? [`Their note: ${note.trim()}`] : [])])
    return ok
  }

  if (req.kind !== 'remove') return fail('Objections are for removals.')
  if (!note?.trim()) return fail('Please say why you object.')
  const { error } = await db.from('super_admin_change_requests').update({ objection: clean(note, 1000) }).eq('id', req.id)
  if (error) return fail(error.message)
  const { data: others } = await db.from('super_admins').select('email').neq('user_id', me.id)
  for (const a of others ?? []) {
    await emailSuperAdmin(a.email, `${myName} objects to being removed as super admin`, [
      `${myName} objected to the removal requested by ${await displayName(req.requested_by)}: ${note.trim()}`,
      `The removal still applies on ${new Date(req.auto_apply_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} unless a super admin cancels it.`,
    ], { label: 'Review', url: `${appUrl()}/admin/super-admins` })
  }
  return ok
}

/** Withdraw a pending request. Anyone but the affected admin can cancel (so nobody can cancel their own removal). */
export async function cancelSuperAdminRequest(requestId: string) {
  const me = await requireSuperAdmin()
  if (!me) return fail('Not allowed')
  const db = admin()
  const { data: req } = await db.from('super_admin_change_requests').select('target_user_id, kind, status').eq('id', requestId).maybeSingle()
  if (!req || req.status !== 'pending') return fail('This request is no longer open.')
  if (req.target_user_id === me.id) return fail(req.kind === 'edit' ? 'Decline it instead.' : 'You cannot cancel your own removal.')
  const { error } = await db.from('super_admin_change_requests')
    .update({ status: 'cancelled', decided_at: new Date().toISOString(), decided_by: me.id })
    .eq('id', requestId).eq('status', 'pending')
  return error ? fail(error.message) : ok
}
