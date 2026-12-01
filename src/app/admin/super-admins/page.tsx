'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useRouter } from 'next/navigation'
import {
  getSuperAdminsPage,
  inviteSuperAdmin,
  resendSuperAdminInvite,
  revokeSuperAdminInvite,
  requestSuperAdminEdit,
  requestSuperAdminRemoval,
  stepDownAsSuperAdmin,
  respondToSuperAdminRequest,
  cancelSuperAdminRequest,
  type SuperAdminRow,
  type InviteRow,
  type RequestRow,
} from '@/app/actions/super-admins.actions'
import { showAlert, showConfirm, showPrompt } from '@/lib/dialog'
import { ShieldCheck, UserPlus, Mail, Phone, Pencil, UserMinus, Send, X, Loader2, Clock, AlertTriangle, LogOut } from 'lucide-react'

type PageData = Extract<Awaited<ReturnType<typeof getSuperAdminsPage>>, { success: true }>

export default function SuperAdminsPage() {
  const router = useRouter()
  const supabase = createClient()
  const [data, setData] = useState<PageData | null>(null)
  const [busy, setBusy] = useState(false)
  const [inviting, setInviting] = useState(false)
  const [editing, setEditing] = useState<SuperAdminRow | null>(null)

  async function load() {
    const res = await getSuperAdminsPage()
    if (!res.success) { showAlert(res.error); return }
    setData(res)
  }
  useEffect(() => { load() }, [])

  async function run(fn: () => Promise<{ success: boolean; error?: string }>, done?: string) {
    setBusy(true)
    const res = await fn()
    setBusy(false)
    if (!res.success) { showAlert(res.error || 'Something went wrong'); return false }
    if (done) showAlert(done)
    await load()
    return true
  }

  if (!data) return <div className="animate-pulse space-y-4 pt-10 px-8"><div className="h-10 w-48 bg-slate-200 rounded-lg mb-8"></div><div className="h-96 bg-white rounded-3xl border border-slate-200"></div></div>

  const pending = data.requests.filter(r => r.status === 'pending')
  const forMe = pending.filter(r => r.target_user_id === data.me)
  const othersOpen = pending.filter(r => r.target_user_id !== data.me)
  const history = data.requests.filter(r => r.status !== 'pending').slice(0, 15)
  const nameOf = (a: SuperAdminRow) => a.full_name || a.email

  async function remove(a: SuperAdminRow) {
    const reason = await showPrompt(`Why are you removing ${nameOf(a)}? (sent to them)`, '', { title: 'Remove super admin' })
    if (reason === null) return
    await run(() => requestSuperAdminRemoval(a.user_id, reason),
      `Request sent. ${nameOf(a)} can accept it now; otherwise it takes effect automatically in 7 days.`)
  }

  async function stepDown() {
    if (!await showConfirm('Step down as super admin? You lose access to the admin console right away.', { title: 'Step down', tone: 'danger', confirmLabel: 'Step down' })) return
    if (await run(() => stepDownAsSuperAdmin())) {
      await supabase.auth.refreshSession()
      router.replace('/login')
    }
  }

  async function respond(r: RequestRow, response: 'accept' | 'decline' | 'object') {
    if (response === 'accept') {
      const msg = r.kind === 'remove'
        ? 'Accept your removal? You lose access to the admin console right away.'
        : 'Accept this change to your details?'
      if (!await showConfirm(msg, { title: 'Accept request', tone: r.kind === 'remove' ? 'danger' : 'default', confirmLabel: 'Accept' })) return
      if (await run(() => respondToSuperAdminRequest(r.id, 'accept')) && r.kind === 'remove') {
        await supabase.auth.signOut()
        router.replace('/login')
      }
      return
    }
    const note = await showPrompt(
      response === 'decline' ? 'Note for the requester (optional)' : 'Why do you object? This is sent to every super admin.',
      '', { title: response === 'decline' ? 'Decline change' : 'Object to removal' })
    if (note === null) return
    await run(() => respondToSuperAdminRequest(r.id, response, note), response === 'object' ? 'Your objection was sent to every super admin.' : undefined)
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
        <div>
          <h1 className="text-4xl font-black text-slate-900 tracking-tight mb-2">Super Admins</h1>
          <p className="text-slate-500 font-medium max-w-2xl">
            Invite people to join, and request edits or removals. The affected admin accepts changes about them;
            anything left unanswered for 7 days applies automatically.
          </p>
        </div>
        <button onClick={() => setInviting(true)} className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 shadow-lg shadow-blue-500/20">
          <UserPlus className="w-4 h-4" /> Invite super admin
        </button>
      </div>

      {/* Waiting on me */}
      {forMe.length > 0 && (
        <div className="space-y-3">
          {forMe.map(r => (
            <div key={r.id} className={`rounded-3xl border p-6 ${r.kind === 'remove' ? 'bg-rose-50 border-rose-200' : 'bg-amber-50 border-amber-200'}`}>
              <div className="flex items-start gap-3">
                <AlertTriangle className={`w-5 h-5 mt-0.5 ${r.kind === 'remove' ? 'text-rose-600' : 'text-amber-600'}`} />
                <div className="flex-1 min-w-0">
                  <div className="font-black text-slate-900">
                    {r.kind === 'remove' ? `${r.requested_by_name} requested to remove you as super admin` : `${r.requested_by_name} wants to change your details`}
                  </div>
                  {r.kind === 'edit' && <ChangeList r={r} />}
                  {r.reason && <div className="text-sm text-slate-600 mt-1">Reason: {r.reason}</div>}
                  {r.objection && <div className="text-sm text-slate-600 mt-1">Your objection: {r.objection}</div>}
                  <div className="text-xs font-bold text-slate-500 mt-2 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" /> Applies automatically on {fmtDate(r.auto_apply_at)} if you don&apos;t respond
                  </div>
                  <div className="flex flex-wrap gap-2 mt-4">
                    <button disabled={busy} onClick={() => respond(r, 'accept')} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50">Accept</button>
                    {r.kind === 'edit'
                      ? <button disabled={busy} onClick={() => respond(r, 'decline')} className="px-4 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 text-xs font-black uppercase tracking-widest disabled:opacity-50">Decline</button>
                      : <button disabled={busy} onClick={() => respond(r, 'object')} className="px-4 py-2 rounded-xl bg-white border border-rose-200 text-rose-600 text-xs font-black uppercase tracking-widest disabled:opacity-50">Object</button>}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Roster */}
      <div className="bg-white rounded-[2.5rem] border border-slate-200 shadow-sm overflow-hidden">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/50">
              <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400">Super admin</th>
              <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400">Contact</th>
              <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400">Status</th>
              <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.admins.map(a => {
              const isMe = a.user_id === data.me
              const open = pending.filter(r => r.target_user_id === a.user_id)
              return (
                <tr key={a.user_id} className="hover:bg-slate-50">
                  <td className="px-8 py-5">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-blue-50 border border-blue-100 flex items-center justify-center"><ShieldCheck className="w-5 h-5 text-blue-600" /></div>
                      <div>
                        <div className="font-extrabold text-slate-900 text-sm">{a.full_name || '—'}{isMe && <span className="ml-2 text-[10px] font-black uppercase tracking-widest text-blue-600">You</span>}</div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          Since {fmtDate(a.created_at)}{a.added_by_name ? ` · added by ${a.added_by_name}` : ''}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-8 py-5 text-xs font-bold text-slate-600 space-y-1">
                    <div className="flex items-center gap-1.5"><Mail className="w-3.5 h-3.5 text-slate-400" />{a.email}</div>
                    <div className="flex items-center gap-1.5"><Phone className="w-3.5 h-3.5 text-slate-400" />{a.phone || '—'}</div>
                  </td>
                  <td className="px-8 py-5">
                    {open.length === 0 ? <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Active</span> : open.map(r => (
                      <div key={r.id} className={`text-[10px] font-black uppercase tracking-widest ${r.kind === 'remove' ? 'text-rose-600' : 'text-amber-600'}`}>
                        {r.kind === 'remove' ? 'Removal' : 'Edit'} pending · {fmtDate(r.auto_apply_at)}
                      </div>
                    ))}
                  </td>
                  <td className="px-8 py-5 text-right">
                    <div className="flex items-center justify-end gap-4 text-xs font-black uppercase tracking-widest">
                      <button onClick={() => setEditing(a)} className="inline-flex items-center gap-1 text-slate-500 hover:text-blue-600"><Pencil className="w-3.5 h-3.5" /> Edit</button>
                      {isMe
                        ? <button onClick={stepDown} className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-600"><LogOut className="w-3.5 h-3.5" /> Step down</button>
                        : <button onClick={() => remove(a)} className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-600"><UserMinus className="w-3.5 h-3.5" /> Remove</button>}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Invites */}
      {data.invites.length > 0 && (
        <Section title="Pending invitations">
          {data.invites.map((i: InviteRow) => (
            <Item key={i.id}
              title={`${i.full_name ? `${i.full_name} · ` : ''}${i.email}`}
              meta={`Invited by ${i.invited_by_name} · expires ${fmtDate(i.expires_at)}${new Date(i.expires_at) < new Date() ? ' (expired)' : ''}`}
            >
              <button disabled={busy} onClick={() => run(() => resendSuperAdminInvite(i.id), 'Invitation sent again.')} className="inline-flex items-center gap-1 text-blue-600"><Send className="w-3.5 h-3.5" /> Resend</button>
              <button disabled={busy} onClick={async () => { if (await showConfirm(`Revoke the invitation for ${i.email}?`, { title: 'Revoke invitation', tone: 'danger', confirmLabel: 'Revoke' })) run(() => revokeSuperAdminInvite(i.id)) }} className="text-slate-400 hover:text-rose-600">Revoke</button>
            </Item>
          ))}
        </Section>
      )}

      {/* Open requests about others */}
      {othersOpen.length > 0 && (
        <Section title="Open requests">
          {othersOpen.map(r => (
            <Item key={r.id}
              title={`${r.kind === 'remove' ? 'Remove' : 'Edit'} ${r.target_name}`}
              meta={`Requested by ${r.requested_by_name} · applies ${fmtDate(r.auto_apply_at)} if not answered`}
              extra={<>{r.kind === 'edit' && <ChangeList r={r} />}{r.reason && <div className="text-xs text-slate-500 mt-1">Reason: {r.reason}</div>}{r.objection && <div className="text-xs text-rose-600 mt-1">Objection: {r.objection}</div>}</>}
            >
              <button disabled={busy} onClick={async () => { if (await showConfirm('Cancel this request?', { title: 'Cancel request', confirmLabel: 'Cancel request' })) run(() => cancelSuperAdminRequest(r.id)) }} className="text-slate-400 hover:text-rose-600">Cancel</button>
            </Item>
          ))}
        </Section>
      )}

      {/* History */}
      {history.length > 0 && (
        <Section title="Recent activity">
          {history.map(r => (
            <Item key={r.id}
              title={`${r.kind === 'remove' ? 'Remove' : 'Edit'} ${r.target_name} — ${STATUS_LABEL[r.status]}`}
              meta={`Requested by ${r.requested_by_name} · ${fmtDate(r.created_at)}${r.decided_at ? ` → ${fmtDate(r.decided_at)}` : ''}${r.error ? ` · ${r.error}` : ''}`}
            />
          ))}
        </Section>
      )}

      {inviting && (
        <InviteModal busy={busy} onClose={() => setInviting(false)} onSubmit={async v => {
          if (await run(() => inviteSuperAdmin(v), `Invitation sent to ${v.email}.`)) setInviting(false)
        }} />
      )}
      {editing && (
        <EditModal admin={editing} isMe={editing.user_id === data.me} busy={busy} onClose={() => setEditing(null)} onSubmit={async (v, reason) => {
          setBusy(true)
          const res = await requestSuperAdminEdit(editing.user_id, v, reason)
          setBusy(false)
          if (!res.success) { showAlert(res.error); return }
          setEditing(null)
          showAlert(res.applied ? 'Saved.' : `Change requested. ${nameOf(editing)} needs to accept it (or it applies in 7 days).`)
          await load()
        }} />
      )}
    </div>
  )
}

const STATUS_LABEL: Record<RequestRow['status'], string> = {
  pending: 'pending', accepted: 'accepted', declined: 'declined', cancelled: 'cancelled', auto_applied: 'applied automatically', failed: 'failed',
}

function ChangeList({ r }: { r: RequestRow }) {
  const c = r.changes ?? {}
  return (
    <ul className="text-sm text-slate-700 mt-1 space-y-0.5">
      {c.full_name !== undefined && <li>Name → <b>{c.full_name || '—'}</b></li>}
      {c.email !== undefined && <li>Sign-in email → <b>{c.email}</b></li>}
      {c.phone !== undefined && <li>Phone → <b>{c.phone || '—'}</b></li>}
    </ul>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3 px-2">{title}</h2>
      <div className="bg-white rounded-3xl border border-slate-200 divide-y divide-slate-100">{children}</div>
    </div>
  )
}

function Item({ title, meta, extra, children }: { title: string; meta: string; extra?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="px-6 py-4 flex items-start justify-between gap-4">
      <div className="min-w-0">
        <div className="font-bold text-sm text-slate-900">{title}</div>
        <div className="text-[11px] font-bold text-slate-400 mt-0.5">{meta}</div>
        {extra}
      </div>
      {children && <div className="flex items-center gap-4 text-xs font-black uppercase tracking-widest shrink-0">{children}</div>}
    </div>
  )
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl p-8" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-xl font-black text-slate-900">{title}</h3>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-slate-100 text-slate-400"><X className="w-5 h-5" /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

const input = 'w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-medium outline-none focus:border-blue-500'

function InviteModal({ busy, onClose, onSubmit }: { busy: boolean; onClose: () => void; onSubmit: (v: { email: string; full_name: string; phone: string }) => void }) {
  const [v, setV] = useState({ email: '', full_name: '', phone: '' })
  return (
    <Modal title="Invite super admin" onClose={onClose}>
      <form className="space-y-3" onSubmit={e => { e.preventDefault(); onSubmit(v) }}>
        <input required type="email" placeholder="Email" value={v.email} onChange={e => setV({ ...v, email: e.target.value })} className={input} />
        <input placeholder="Full name" value={v.full_name} onChange={e => setV({ ...v, full_name: e.target.value })} className={input} />
        <input type="tel" placeholder="Phone" value={v.phone} onChange={e => setV({ ...v, phone: e.target.value })} className={input} />
        <p className="text-xs text-slate-400">They get an email link (valid 7 days) and become a super admin only after accepting. Every super admin is told when they join.</p>
        <button disabled={busy} className="w-full py-3 rounded-xl bg-blue-600 text-white font-bold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center justify-center gap-2">
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} Send invitation
        </button>
      </form>
    </Modal>
  )
}

function EditModal({ admin, isMe, busy, onClose, onSubmit }: {
  admin: SuperAdminRow; isMe: boolean; busy: boolean; onClose: () => void
  onSubmit: (v: { full_name: string; email: string; phone: string }, reason: string) => void
}) {
  const [v, setV] = useState({ full_name: admin.full_name ?? '', email: admin.email, phone: admin.phone ?? '' })
  const [reason, setReason] = useState('')
  return (
    <Modal title={isMe ? 'Edit your details' : `Edit ${admin.full_name || admin.email}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={e => { e.preventDefault(); onSubmit(v, reason) }}>
        <input placeholder="Full name" value={v.full_name} onChange={e => setV({ ...v, full_name: e.target.value })} className={input} />
        <input required type="email" placeholder="Email" value={v.email} onChange={e => setV({ ...v, email: e.target.value })} className={input} />
        <input type="tel" placeholder="Phone" value={v.phone} onChange={e => setV({ ...v, phone: e.target.value })} className={input} />
        {!isMe && <textarea rows={2} placeholder="Reason (optional, sent to them)" value={reason} onChange={e => setReason(e.target.value)} className={input} />}
        <p className="text-xs text-slate-400">
          {isMe ? 'Changing the email changes the address you sign in with.' : 'They must accept this change (it applies automatically after 7 days without an answer). Changing the email changes their sign-in address.'}
        </p>
        <button disabled={busy} className="w-full py-3 rounded-xl bg-slate-900 text-white font-bold hover:bg-slate-800 disabled:opacity-50 inline-flex items-center justify-center gap-2">
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} {isMe ? 'Save' : 'Request change'}
        </button>
      </form>
    </Modal>
  )
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
