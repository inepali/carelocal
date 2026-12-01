'use server'

import { randomUUID } from 'crypto'
import { PutObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { r2 } from '@/lib/r2'
import { createClient } from '@/lib/supabase/server'
import { notifyUsers } from '@/lib/server/notify'
import { PENDING_APPROVAL_PATH, type ApprovalStatus } from '@/lib/account-approval'

/**
 * Case-by-case approval of new sign-ups.
 * Super admin actions: list / approve / reject / mark as test / request and review documents.
 * Applicant actions: read own status, upload requested documents.
 * Every write uses the service role after an explicit caller check (server actions are public endpoints).
 */

const admin = () => createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

type Fail = { success: false; error: string }
const fail = (error: string): Fail => ({ success: false, error })

const VIEW_URL_TTL_SECONDS = 300
const UPLOAD_URL_TTL_SECONDS = 600
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024
const ALLOWED_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
}

// Identity documents are as sensitive as employee files: same private bucket
function verificationBucket() {
  const bucket = process.env.R2_EMPLOYEE_BUCKET
  if (!bucket) throw new Error('Storage bucket for verification documents is not configured')
  return bucket
}

async function currentUser() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  return user
}

async function requireSuperAdmin() {
  const user = await currentUser()
  return user?.app_metadata?.is_super_admin === true ? user : null
}

/** Mirror the status into app_metadata so the proxy sees it on the next request */
async function setAuthApprovalStatus(userId: string, status: ApprovalStatus) {
  const db = admin()
  const { data: target, error: readError } = await db.auth.admin.getUserById(userId)
  if (readError || !target?.user) return readError?.message || 'Account not found'
  const { error } = await db.auth.admin.updateUserById(userId, {
    app_metadata: { ...(target.user.app_metadata ?? {}), approval_status: status },
  })
  return error?.message ?? null
}

// ─── Super admin: list ───────────────────────────────────────────────────────

export type SignupDocument = {
  id: string
  title: string
  message: string | null
  status: 'requested' | 'submitted' | 'accepted' | 'rejected'
  file_name: string | null
  review_note: string | null
  requested_at: string
  submitted_at: string | null
  reviewed_at: string | null
}

export type SignupRow = {
  user_id: string
  status: ApprovalStatus
  is_test: boolean
  email: string | null
  phone: string | null
  name: string | null
  signup_type: 'center' | 'staff' | null
  center_name: string | null
  director_name: string | null
  location: string | null
  domain_key: string | null
  requested_role: string | null
  email_confirmed: boolean
  last_sign_in_at: string | null
  signup_source: string | null
  admin_note: string | null
  decision_reason: string | null
  reviewed_at: string | null
  created_at: string
  documents: SignupDocument[]
}

export async function listSignups(): Promise<{ success: true; rows: SignupRow[] } | Fail> {
  if (!(await requireSuperAdmin())) return fail('Not allowed')
  const db = admin()

  const { data: approvals, error } = await db
    .from('account_approvals')
    .select('user_id, status, is_test, email, signup_type, admin_note, decision_reason, reviewed_at, created_at')
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) return fail(error.message)
  const ids = (approvals ?? []).map(a => a.user_id)
  if (ids.length === 0) return { success: true, rows: [] }

  const [{ data: staff }, { data: centerAdmins }, { data: docs }, { data: metros }] = await Promise.all([
    db.from('staff_profiles')
      .select('user_id, first_name, last_name, phone, email, city, state, zip, domain_key, requested_employment_class, staff_type, metro_area_id')
      .in('user_id', ids),
    db.from('center_admins')
      .select('user_id, role, centers(name, phone, email, director_name, address, city, state, zip, domain_key, metro_area_id)')
      .in('user_id', ids),
    db.from('account_verification_documents')
      .select('id, user_id, title, message, status, file_name, review_note, requested_at, submitted_at, reviewed_at')
      .in('user_id', ids)
      .order('requested_at', { ascending: true }),
    db.from('metro_areas').select('id, name, state_code'),
  ])
  const metroName = new Map((metros ?? []).map(m => [m.id, `${m.name}, ${m.state_code}`]))

  // Auth details (email confirmation, last sign-in, sign-up source) — one lookup per pending account
  const authById = new Map<string, { confirmed: boolean; lastSignIn: string | null; source: string | null }>()
  // (pending accounts first, capped, to keep the page fast as the decided list grows)
  const authIds = [
    ...(approvals ?? []).filter(a => a.status === 'pending').map(a => a.user_id),
    ...(approvals ?? []).filter(a => a.status !== 'pending').map(a => a.user_id),
  ].slice(0, 150)
  await Promise.all(authIds.map(async id => {
    const { data } = await db.auth.admin.getUserById(id)
    const u = data?.user
    if (!u) return
    const utm = u.user_metadata?.signup_utm as Record<string, string> | undefined
    const source = utm ? [utm.utm_source, utm.utm_medium, utm.utm_campaign].filter(Boolean).join(' / ') : null
    authById.set(id, {
      confirmed: !!u.email_confirmed_at,
      lastSignIn: u.last_sign_in_at ?? null,
      source: source || (u.user_metadata?.signup_landing as string | undefined) || null,
    })
  }))

  const rows: SignupRow[] = (approvals ?? []).map(a => {
    const sp = staff?.find(s => s.user_id === a.user_id)
    const ca = centerAdmins?.find(c => c.user_id === a.user_id)
    const center = (Array.isArray(ca?.centers) ? ca?.centers[0] : ca?.centers) as {
      name?: string; phone?: string; email?: string; director_name?: string; address?: string
      city?: string; state?: string; zip?: string; domain_key?: string; metro_area_id?: string
    } | null | undefined
    const auth = authById.get(a.user_id)
    const type = (a.signup_type === 'center' || a.signup_type === 'staff') ? a.signup_type : center ? 'center' : sp ? 'staff' : null

    const location = center
      ? [center.address, center.city, center.state, center.zip].filter(Boolean).join(', ')
      : sp
        ? [sp.city, sp.state, sp.zip].filter(Boolean).join(', ')
        : ''
    const metro = metroName.get((center?.metro_area_id || sp?.metro_area_id) ?? '')

    return {
      user_id: a.user_id,
      status: a.status as ApprovalStatus,
      is_test: a.is_test,
      email: a.email || sp?.email || center?.email || null,
      phone: sp?.phone || center?.phone || null,
      name: sp ? `${sp.first_name} ${sp.last_name}`.trim() : center?.director_name || null,
      signup_type: type,
      center_name: center?.name ?? null,
      director_name: center?.director_name ?? null,
      location: [location, metro ? `(${metro})` : ''].filter(Boolean).join(' ') || null,
      domain_key: center?.domain_key || sp?.domain_key || null,
      requested_role: sp?.requested_employment_class || sp?.staff_type || null,
      email_confirmed: auth?.confirmed ?? false,
      last_sign_in_at: auth?.lastSignIn ?? null,
      signup_source: auth?.source ?? null,
      admin_note: a.admin_note,
      decision_reason: a.decision_reason,
      reviewed_at: a.reviewed_at,
      created_at: a.created_at,
      documents: (docs ?? []).filter(d => d.user_id === a.user_id) as SignupDocument[],
    }
  })

  return { success: true, rows }
}

/** Count for the sidebar badge (pending, not test) */
export async function countPendingSignups(): Promise<number> {
  if (!(await requireSuperAdmin())) return 0
  const { count } = await admin()
    .from('account_approvals')
    .select('user_id', { count: 'exact', head: true })
    .eq('status', 'pending')
    .eq('is_test', false)
  return count ?? 0
}

// ─── Super admin: decisions ──────────────────────────────────────────────────

async function domainOf(userId: string) {
  const db = admin()
  const { data: sp } = await db.from('staff_profiles').select('domain_key').eq('user_id', userId).maybeSingle()
  if (sp?.domain_key) return sp.domain_key as string
  const { data: ca } = await db.from('center_admins').select('centers(domain_key)').eq('user_id', userId).limit(1).maybeSingle()
  const c = (Array.isArray(ca?.centers) ? ca?.centers[0] : ca?.centers) as { domain_key?: string } | null | undefined
  return c?.domain_key ?? null
}

export async function approveSignup(userId: string, note?: string) {
  const caller = await requireSuperAdmin()
  if (!caller) return fail('Not allowed')
  const db = admin()

  const { error } = await db.from('account_approvals').update({
    status: 'approved',
    decision_reason: null,
    admin_note: note?.trim() || undefined,
    reviewed_by: caller.id,
    reviewed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('user_id', userId)
  if (error) return fail(error.message)

  const authError = await setAuthApprovalStatus(userId, 'approved')
  if (authError) return fail(authError)

  // A center's 3-month free trial starts when it is approved, not when it signed up
  const { data: owned } = await db.from('center_admins').select('center_id').eq('user_id', userId).eq('role', 'owner')
  const centerIds = (owned ?? []).map(o => o.center_id)
  if (centerIds.length > 0) {
    await db.from('centers').update({ trial_started_at: new Date().toISOString() })
      .in('id', centerIds).eq('subscription_tier', 'trial')
  }

  try {
    await notifyUsers([userId], {
      title: 'Your account is approved',
      message: 'Welcome to CareLocal! Your account has been reviewed and approved. You can sign in and get started.',
      type: 'account_approved',
      url: '/login',
      emailCta: 'Sign in',
    }, await domainOf(userId))
  } catch (err) {
    console.error('Failed to send approval notice:', err)
  }
  return { success: true as const }
}

export async function rejectSignup(userId: string, reason: string) {
  const caller = await requireSuperAdmin()
  if (!caller) return fail('Not allowed')
  if (caller.id === userId) return fail('You cannot reject your own account')

  const { error } = await admin().from('account_approvals').update({
    status: 'rejected',
    decision_reason: reason.trim() || null,
    reviewed_by: caller.id,
    reviewed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('user_id', userId)
  if (error) return fail(error.message)

  const authError = await setAuthApprovalStatus(userId, 'rejected')
  if (authError) return fail(authError)

  try {
    await notifyUsers([userId], {
      title: 'Update on your CareLocal account',
      message: reason.trim()
        ? `We were not able to approve your account: ${reason.trim()}`
        : 'We were not able to approve your account. Reply to this email if you think this is a mistake.',
      type: 'account_rejected',
      url: PENDING_APPROVAL_PATH,
      emailCta: 'View details',
    }, await domainOf(userId))
  } catch (err) {
    console.error('Failed to send rejection notice:', err)
  }
  return { success: true as const }
}

/** Move a decided account back to pending (e.g. approved by mistake). */
export async function reopenSignup(userId: string) {
  const caller = await requireSuperAdmin()
  if (!caller) return fail('Not allowed')
  if (caller.id === userId) return fail('You cannot change your own account')
  const { error } = await admin().from('account_approvals').update({
    status: 'pending', decision_reason: null, reviewed_by: caller.id,
    reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }).eq('user_id', userId)
  if (error) return fail(error.message)
  const authError = await setAuthApprovalStatus(userId, 'pending')
  return authError ? fail(authError) : { success: true as const }
}

/**
 * Test accounts: approved (so they can be used) and hidden from the review queue.
 * Unmarking only removes the flag; the account stays approved.
 */
export async function setTestAccount(userId: string, isTest: boolean) {
  const caller = await requireSuperAdmin()
  if (!caller) return fail('Not allowed')
  const db = admin()
  const patch: Record<string, unknown> = { is_test: isTest, updated_at: new Date().toISOString() }
  if (isTest) Object.assign(patch, { status: 'approved', decision_reason: null, reviewed_by: caller.id, reviewed_at: new Date().toISOString() })
  const { error } = await db.from('account_approvals').update(patch).eq('user_id', userId)
  if (error) return fail(error.message)
  if (isTest) {
    const authError = await setAuthApprovalStatus(userId, 'approved')
    if (authError) return fail(authError)
  }
  return { success: true as const }
}

export async function saveSignupNote(userId: string, note: string) {
  if (!(await requireSuperAdmin())) return fail('Not allowed')
  const { error } = await admin().from('account_approvals')
    .update({ admin_note: note.trim() || null, updated_at: new Date().toISOString() }).eq('user_id', userId)
  return error ? fail(error.message) : { success: true as const }
}

// ─── Super admin: supporting documents ───────────────────────────────────────

export async function requestVerificationDocuments(userId: string, titles: string[], message?: string) {
  const caller = await requireSuperAdmin()
  if (!caller) return fail('Not allowed')
  const clean = Array.from(new Set(titles.map(t => t.trim()).filter(Boolean))).slice(0, 10)
  if (clean.length === 0) return fail('Choose or type at least one document.')

  const db = admin()
  const { data: approval } = await db.from('account_approvals').select('status').eq('user_id', userId).maybeSingle()
  if (!approval) return fail('Sign-up not found')

  const { error } = await db.from('account_verification_documents').insert(clean.map(title => ({
    user_id: userId,
    title,
    message: message?.trim() || null,
    requested_by: caller.id,
  })))
  if (error) return fail(error.message)

  try {
    await notifyUsers([userId], {
      title: 'Please verify your CareLocal account',
      message: `To finish reviewing your account we need: ${clean.join('; ')}.${message?.trim() ? ` ${message.trim()}` : ''}`,
      type: 'account_verification_request',
      url: PENDING_APPROVAL_PATH,
      emailCta: 'Upload documents',
    }, await domainOf(userId))
  } catch (err) {
    console.error('Failed to send verification request:', err)
  }
  return { success: true as const }
}

export async function reviewVerificationDocument(docId: string, decision: 'accepted' | 'rejected', note?: string) {
  const caller = await requireSuperAdmin()
  if (!caller) return fail('Not allowed')
  const db = admin()
  const { data: doc } = await db.from('account_verification_documents').select('id, user_id, title, status').eq('id', docId).maybeSingle()
  if (!doc) return fail('Document not found')
  if (doc.status !== 'submitted' && doc.status !== 'accepted' && doc.status !== 'rejected') return fail('Nothing has been uploaded yet.')

  // Rejecting sends it back to the applicant to upload again
  const { error } = await db.from('account_verification_documents').update({
    status: decision === 'accepted' ? 'accepted' : 'requested',
    review_note: note?.trim() || null,
    reviewed_at: new Date().toISOString(),
  }).eq('id', docId)
  if (error) return fail(error.message)

  if (decision === 'rejected') {
    try {
      await notifyUsers([doc.user_id], {
        title: 'Please upload a document again',
        message: `We could not accept "${doc.title}".${note?.trim() ? ` ${note.trim()}` : ''} Please upload it again.`,
        type: 'account_verification_request',
        url: PENDING_APPROVAL_PATH,
        emailCta: 'Upload again',
      }, await domainOf(doc.user_id))
    } catch (err) {
      console.error('Failed to send re-upload request:', err)
    }
  }
  return { success: true as const }
}

export async function cancelVerificationDocument(docId: string) {
  if (!(await requireSuperAdmin())) return fail('Not allowed')
  const { error } = await admin().from('account_verification_documents').delete().eq('id', docId).eq('status', 'requested')
  return error ? fail(error.message) : { success: true as const }
}

/** Short-lived view link. Super admins can open any; applicants their own. */
export async function getVerificationDocumentUrl(docId: string) {
  const user = await currentUser()
  if (!user) return fail('Please sign in again.')
  const { data: doc } = await admin().from('account_verification_documents')
    .select('user_id, file_bucket, file_key, file_type').eq('id', docId).maybeSingle()
  if (!doc?.file_key || !doc.file_bucket) return fail('No file uploaded yet.')
  if (user.app_metadata?.is_super_admin !== true && doc.user_id !== user.id) return fail('Not allowed')
  const url = await getSignedUrl(r2, new GetObjectCommand({ Bucket: doc.file_bucket, Key: doc.file_key }), { expiresIn: VIEW_URL_TTL_SECONDS })
  return { success: true as const, url }
}

// ─── Applicant ───────────────────────────────────────────────────────────────

export async function getMyApproval() {
  const user = await currentUser()
  if (!user) return fail('Please sign in again.')
  const db = admin()
  const [{ data: approval }, { data: docs }] = await Promise.all([
    db.from('account_approvals').select('status, decision_reason, signup_type, created_at').eq('user_id', user.id).maybeSingle(),
    db.from('account_verification_documents')
      .select('id, title, message, status, file_name, review_note, requested_at, submitted_at, reviewed_at')
      .eq('user_id', user.id).order('requested_at', { ascending: true }),
  ])
  return {
    success: true as const,
    email: user.email ?? null,
    // No row = account from before approvals existed = approved
    status: (approval?.status ?? 'approved') as ApprovalStatus,
    decisionReason: approval?.decision_reason ?? null,
    signupType: approval?.signup_type ?? null,
    createdAt: approval?.created_at ?? null,
    documents: (docs ?? []) as SignupDocument[],
  }
}

export async function getVerificationUploadUrl(docId: string, contentType: string, sizeBytes: number) {
  const user = await currentUser()
  if (!user) return fail('Please sign in again.')
  const ext = ALLOWED_TYPES[contentType]
  if (!ext) return fail('Please upload a PDF or a photo (JPG, PNG, WebP, HEIC).')
  if (!sizeBytes || sizeBytes > MAX_UPLOAD_BYTES) return fail('Files must be smaller than 15 MB.')

  const { data: doc } = await admin().from('account_verification_documents')
    .select('user_id, status').eq('id', docId).maybeSingle()
  if (!doc || doc.user_id !== user.id) return fail('Document request not found.')
  if (doc.status === 'accepted') return fail('This document has already been accepted.')

  try {
    const bucketName = verificationBucket()
    const fileKey = `account_verification/${user.id}/${randomUUID()}.${ext}`
    const uploadUrl = await getSignedUrl(r2, new PutObjectCommand({
      Bucket: bucketName, Key: fileKey, ContentType: contentType, ContentLength: sizeBytes,
    }), { expiresIn: UPLOAD_URL_TTL_SECONDS })
    return { success: true as const, uploadUrl, fileKey }
  } catch (err) {
    console.error('Error preparing verification upload:', err)
    return fail('Failed to prepare the upload.')
  }
}

export async function submitVerificationDocument(docId: string, fileKey: string, fileName: string, contentType: string) {
  const user = await currentUser()
  if (!user) return fail('Please sign in again.')
  if (!fileKey.startsWith(`account_verification/${user.id}/`) || fileKey.includes('..')) return fail('Invalid upload.')

  const db = admin()
  const { data: doc } = await db.from('account_verification_documents').select('user_id, status').eq('id', docId).maybeSingle()
  if (!doc || doc.user_id !== user.id) return fail('Document request not found.')
  if (doc.status === 'accepted') return fail('This document has already been accepted.')

  const bucket = verificationBucket()
  try {
    await r2.send(new HeadObjectCommand({ Bucket: bucket, Key: fileKey }))
  } catch {
    return fail('The upload did not finish. Please try again.')
  }

  const { error } = await db.from('account_verification_documents').update({
    status: 'submitted',
    file_bucket: bucket,
    file_key: fileKey,
    file_name: fileName.slice(0, 200),
    file_type: contentType,
    submitted_at: new Date().toISOString(),
    review_note: null,
  }).eq('id', docId)
  return error ? fail(error.message) : { success: true as const }
}
