'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { getDomainConfig, getDomainKey, type DomainKey } from '@/lib/domain-config'
import {
  getMyApproval,
  getVerificationUploadUrl,
  submitVerificationDocument,
  type SignupDocument,
} from '@/app/actions/account-approval.actions'
import { CheckCircle2, Clock, FileUp, Loader2, LogOut, ShieldCheck, XCircle } from 'lucide-react'

type Approval = Extract<Awaited<ReturnType<typeof getMyApproval>>, { success: true }>

const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp,image/heic'

export default function PendingApprovalPage() {
  const router = useRouter()
  const supabase = createClient()
  const [domainKey, setDomainKey] = useState<DomainKey>('childcare')
  const [data, setData] = useState<Approval | null>(null)
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState<string | null>(null)

  useEffect(() => {
    setDomainKey(getDomainKey(window.location.host))
  }, [])
  const config = getDomainConfig(domainKey)

  const load = useCallback(async () => {
    const res = await getMyApproval()
    if (!res.success) {
      router.replace('/login?redirect=/pending-approval')
      return
    }
    setData(res)
  }, [router])

  useEffect(() => {
    load()
    // Check again every minute so an approval shows up without a reload
    const timer = setInterval(load, 60_000)
    return () => clearInterval(timer)
  }, [load])

  async function upload(doc: SignupDocument, file: File) {
    setError('')
    setUploading(doc.id)
    try {
      const prep = await getVerificationUploadUrl(doc.id, file.type, file.size)
      if (!prep.success) { setError(prep.error); return }
      const put = await fetch(prep.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file })
      if (!put.ok) { setError('The upload failed. Please try again.'); return }
      const saved = await submitVerificationDocument(doc.id, prep.fileKey, file.name, file.type)
      if (!saved.success) { setError(saved.error); return }
      await load()
    } catch {
      setError('The upload failed. Please check your connection and try again.')
    } finally {
      setUploading(null)
    }
  }

  async function continueToApp() {
    // Pick up the new approval status in the session token, then go in
    await supabase.auth.refreshSession()
    router.replace(data?.signupType === 'center' ? '/center/dashboard' : data?.signupType === 'staff' ? '/staff/shifts' : '/login')
  }

  async function signOut() {
    await supabase.auth.signOut()
    router.replace('/login')
  }

  const openDocs = data?.documents.filter(d => d.status === 'requested') ?? []

  return (
    <div className="min-h-screen bg-surface flex flex-col items-center justify-center px-6 py-12">
      <div className="w-full max-w-lg">
        <Link href="/" className="flex items-center gap-2 mb-10">
          <div className="w-8 h-8 rounded-lg bg-brand-600 flex items-center justify-center">
            <span className="text-white font-bold text-sm">{config.logoShort}</span>
          </div>
          <span className="font-bold text-brand-900 text-lg">{config.appName}</span>
        </Link>

        {!data ? (
          <div className="flex items-center gap-2 text-muted"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
        ) : data.status === 'approved' ? (
          <div className="bg-white rounded-2xl border border-border p-8">
            <CheckCircle2 className="w-10 h-10 text-emerald-600 mb-4" />
            <h1 className="text-2xl font-extrabold text-brand-900 mb-2">You&apos;re approved</h1>
            <p className="text-muted mb-6">Your account is ready. Welcome to {config.appName}!</p>
            <button onClick={continueToApp} className="w-full py-3 rounded-xl bg-brand-600 text-white font-semibold hover:bg-brand-700 transition">
              Continue
            </button>
          </div>
        ) : data.status === 'rejected' ? (
          <div className="bg-white rounded-2xl border border-border p-8">
            <XCircle className="w-10 h-10 text-rose-600 mb-4" />
            <h1 className="text-2xl font-extrabold text-brand-900 mb-2">We couldn&apos;t approve this account</h1>
            {data.decisionReason && <p className="text-text-main mb-3">{data.decisionReason}</p>}
            <p className="text-muted mb-6">
              If you think this is a mistake, please <Link href="/contact" className="text-brand-600 font-semibold underline">contact us</Link>.
            </p>
            <button onClick={signOut} className="inline-flex items-center gap-2 text-sm font-semibold text-muted hover:text-text-main">
              <LogOut className="w-4 h-4" /> Sign out
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-border p-8">
              <Clock className="w-10 h-10 text-amber-500 mb-4" />
              <h1 className="text-2xl font-extrabold text-brand-900 mb-2">Your account is under review</h1>
              <p className="text-muted">
                Thanks for signing up! To keep {config.appName} safe for centers and staff, our team reviews every new
                account before it goes live. We&apos;ll email <span className="font-semibold text-text-main">{data.email}</span> as
                soon as you&apos;re approved — usually within one business day.
              </p>
            </div>

            {data.documents.length > 0 && (
              <div className="bg-white rounded-2xl border border-border p-8">
                <div className="flex items-center gap-2 mb-1">
                  <ShieldCheck className="w-5 h-5 text-brand-600" />
                  <h2 className="text-lg font-bold text-brand-900">Verify your identity</h2>
                </div>
                <p className="text-sm text-muted mb-5">
                  {openDocs.length > 0
                    ? 'Please upload the documents below so we can finish reviewing your account. PDF or photo, up to 15 MB.'
                    : 'Thanks — we have everything we asked for and are reviewing it.'}
                </p>
                {error && <div className="mb-4 rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-700">{error}</div>}
                <ul className="space-y-3">
                  {data.documents.map(doc => (
                    <li key={doc.id} className="rounded-xl border border-border p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-text-main">{doc.title}</div>
                          {doc.message && <div className="text-sm text-muted mt-0.5">{doc.message}</div>}
                          {doc.status === 'requested' && doc.review_note && (
                            <div className="text-sm text-rose-600 mt-1">Please upload again: {doc.review_note}</div>
                          )}
                          {doc.file_name && doc.status !== 'requested' && (
                            <div className="text-xs text-muted mt-1 truncate">{doc.file_name}</div>
                          )}
                        </div>
                        <StatusChip status={doc.status} />
                      </div>
                      {doc.status === 'requested' && (
                        <label className={`mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold cursor-pointer transition ${uploading === doc.id ? 'bg-slate-100 text-muted' : 'bg-brand-600 text-white hover:bg-brand-700'}`}>
                          {uploading === doc.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4" />}
                          {uploading === doc.id ? 'Uploading…' : 'Upload'}
                          <input
                            type="file"
                            accept={ACCEPT}
                            className="hidden"
                            disabled={uploading !== null}
                            onChange={e => {
                              const file = e.target.files?.[0]
                              e.target.value = ''
                              if (file) upload(doc, file)
                            }}
                          />
                        </label>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <button onClick={signOut} className="inline-flex items-center gap-2 text-sm font-semibold text-muted hover:text-text-main">
              <LogOut className="w-4 h-4" /> Sign out
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function StatusChip({ status }: { status: SignupDocument['status'] }) {
  const styles: Record<SignupDocument['status'], [string, string]> = {
    requested: ['Needed', 'bg-amber-50 text-amber-700 border-amber-200'],
    submitted: ['Uploaded', 'bg-blue-50 text-blue-700 border-blue-200'],
    accepted: ['Accepted', 'bg-emerald-50 text-emerald-700 border-emerald-200'],
    rejected: ['Needs attention', 'bg-rose-50 text-rose-700 border-rose-200'],
  }
  const [label, cls] = styles[status]
  return <span className={`shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full border ${cls}`}>{label}</span>
}
