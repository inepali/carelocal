import type { User } from '@supabase/supabase-js'

/**
 * Account approval (case-by-case review of new sign-ups by a super admin).
 * New accounts get app_metadata.approval_status = 'pending' from a database trigger; accounts
 * created before the feature have no status and count as approved.
 */
export type ApprovalStatus = 'pending' | 'approved' | 'rejected'

export const PENDING_APPROVAL_PATH = '/pending-approval'

export function getApprovalStatus(user: Pick<User, 'app_metadata'> | null | undefined): ApprovalStatus {
  const status = user?.app_metadata?.approval_status
  return status === 'pending' || status === 'rejected' ? status : 'approved'
}

export function isApproved(user: Pick<User, 'app_metadata'> | null | undefined) {
  return user?.app_metadata?.is_super_admin === true || getApprovalStatus(user) === 'approved'
}

/** Quick picks for the "Request a document" form in Super Admin → New Sign-ups */
export const VERIFICATION_DOCUMENT_PRESETS = [
  "Government-issued photo ID (driver's license, state ID or passport)",
  'Selfie holding your photo ID',
  'Childcare license or permit',
  'Business registration / EIN letter',
  'Proof of address (utility bill or bank statement, last 90 days)',
  'Proof of employment at the center (pay stub or letter)',
  'Professional credential or certificate',
] as const
