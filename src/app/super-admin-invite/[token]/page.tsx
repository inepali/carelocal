'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import {
  getSuperAdminInvite,
  acceptSuperAdminInvite,
  acceptSuperAdminInviteWithNewAccount,
} from '@/app/actions/super-admins.actions'
import { ShieldCheck, Loader2, XCircle } from 'lucide-react'

type Invite = Extract<Awaited<ReturnType<typeof getSuperAdminInvite>>, { success: true }>

export default function SuperAdminInvitePage() {
  const { token } = useParams<{ token: string }>()
  const router = useRouter()
  const supabase = createClient()
  const [invite, setInvite] = useState<Invite | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [fullName, setFullName] = useState('')
  const [password, setPassword] = useState('')

  async function load() {
    const res = await getSuperAdminInvite(token)
    if (!res.success) { setLoadError(res.error); return }
    setInvite(res)
    if (res.fullName) setFullName(current => current || res.fullName || '')
  }
  useEffect(() => { load() }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  async function goToConsole() {
    await supabase.auth.refreshSession() // pick up the new super admin flag in the session token
    router.replace('/admin/dashboard')
  }

  async function accept() {
    setBusy(true); setError('')
    const res = await acceptSuperAdminInvite(token)
    if (!res.success) { setError(res.error); setBusy(false); return }
    await goToConsole()
  }

  async function createAndAccept(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError('')
    const res = await acceptSuperAdminInviteWithNewAccount(token, fullName, password)
    if (!res.success) { setError(res.error); setBusy(false); return }
    const { error: signInError } = await supabase.auth.signInWithPassword({ email: res.email, password })
    if (signInError) { router.replace('/login?redirect=/admin/dashboard'); return }
    router.replace('/admin/dashboard')
  }

  async function signOut() {
    await supabase.auth.signOut()
    await load()
  }

  const redirectBack = `/login?redirect=${encodeURIComponent(`/super-admin-invite/${token}`)}`

  return (
    <div className="min-h-screen bg-[#f1f5f9] flex items-center justify-center px-6 py-12">
      <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 shadow-sm p-8">
        <div className="w-12 h-12 rounded-2xl bg-blue-600 flex items-center justify-center mb-6 shadow-lg shadow-blue-500/20">
          <ShieldCheck className="w-6 h-6 text-white" />
        </div>

        {loadError ? (
          <>
            <h1 className="text-2xl font-black text-slate-900 mb-2">Invitation not found</h1>
            <p className="text-slate-500">{loadError}</p>
          </>
        ) : !invite ? (
          <div className="flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
        ) : invite.state !== 'open' ? (
          <>
            <XCircle className="w-8 h-8 text-rose-500 mb-3" />
            <h1 className="text-2xl font-black text-slate-900 mb-2">
              {invite.state === 'expired' ? 'This invitation has expired' : 'This invitation is no longer open'}
            </h1>
            <p className="text-slate-500 mb-6">Ask a CareLocal super admin to send you a new one.</p>
            {invite.alreadySuperAdmin && <Link href="/admin/dashboard" className="text-blue-600 font-bold">Go to the admin console →</Link>}
          </>
        ) : (
          <>
            <h1 className="text-2xl font-black text-slate-900 mb-2">Become a CareLocal super admin</h1>
            <p className="text-slate-500 mb-6">
              <span className="font-bold text-slate-700">{invite.invitedBy}</span> invited{' '}
              <span className="font-bold text-slate-700">{invite.email}</span> to be a super admin. Super admins approve new
              sign-ups, manage every center and staff account, and change platform settings.
            </p>

            {error && <div className="mb-4 rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-700">{error}</div>}

            {invite.signedInEmail && invite.signedInEmail.toLowerCase() === invite.email.toLowerCase() ? (
              <button onClick={accept} disabled={busy} className="w-full py-3 rounded-xl bg-blue-600 text-white font-bold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center justify-center gap-2">
                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Accept invitation
              </button>
            ) : invite.signedInEmail ? (
              <div className="space-y-3">
                <p className="text-sm text-slate-600">
                  You&apos;re signed in as <span className="font-bold">{invite.signedInEmail}</span>. This invitation is for{' '}
                  <span className="font-bold">{invite.email}</span>.
                </p>
                <button onClick={signOut} className="w-full py-3 rounded-xl bg-slate-900 text-white font-bold hover:bg-slate-800">
                  Sign out and continue
                </button>
              </div>
            ) : (
              <div className="space-y-6">
                <div>
                  <Link href={redirectBack} className="block w-full text-center py-3 rounded-xl bg-blue-600 text-white font-bold hover:bg-blue-700">
                    I already have a login — sign in
                  </Link>
                  <p className="text-xs text-slate-400 mt-2">After signing in, open the invitation link from your email again if you are not brought back here.</p>
                </div>
                <div className="relative text-center text-[10px] font-black uppercase tracking-widest text-slate-300">
                  <span className="bg-white px-2 relative z-10">or create a login</span>
                  <div className="absolute inset-x-0 top-1/2 border-t border-slate-100" />
                </div>
                <form onSubmit={createAndAccept} className="space-y-3">
                  <input
                    required value={fullName} onChange={e => setFullName(e.target.value)} placeholder="Your full name"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm outline-none focus:border-blue-500"
                  />
                  <input value={invite.email} disabled className="w-full px-4 py-3 rounded-xl border border-slate-100 bg-slate-50 text-sm text-slate-500" />
                  <input
                    required type="password" minLength={10} value={password} onChange={e => setPassword(e.target.value)}
                    placeholder="Create a password (10+ characters)" autoComplete="new-password"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm outline-none focus:border-blue-500"
                  />
                  <button disabled={busy} className="w-full py-3 rounded-xl bg-slate-900 text-white font-bold hover:bg-slate-800 disabled:opacity-50 inline-flex items-center justify-center gap-2">
                    {busy && <Loader2 className="w-4 h-4 animate-spin" />} Create login and accept
                  </button>
                </form>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
