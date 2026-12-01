'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  listSignups,
  approveSignup,
  rejectSignup,
  reopenSignup,
  setTestAccount,
  saveSignupNote,
  requestVerificationDocuments,
  reviewVerificationDocument,
  cancelVerificationDocument,
  getVerificationDocumentUrl,
  type SignupRow,
  type SignupDocument,
} from '@/app/actions/account-approval.actions'
import { VERIFICATION_DOCUMENT_PRESETS } from '@/lib/account-approval'
import { showAlert, showConfirm, showPrompt } from '@/lib/dialog'
import {
  Building2, User, Mail, Phone, MapPin, Clock, Search, CheckCircle2, XCircle, FileText,
  FlaskConical, RotateCcw, Eye, X, Loader2, ShieldAlert, MailCheck, MailWarning,
} from 'lucide-react'

type Tab = 'pending' | 'approved' | 'rejected' | 'test'

export default function AdminSignupsPage() {
  const [rows, setRows] = useState<SignupRow[]>([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<Tab>('pending')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  async function load() {
    const res = await listSignups()
    if (!res.success) { showAlert(res.error); setLoading(false); return }
    setRows(res.rows)
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  const counts = useMemo(() => ({
    pending: rows.filter(r => !r.is_test && r.status === 'pending').length,
    approved: rows.filter(r => !r.is_test && r.status === 'approved').length,
    rejected: rows.filter(r => !r.is_test && r.status === 'rejected').length,
    test: rows.filter(r => r.is_test).length,
  }), [rows])

  const visible = rows.filter(r => {
    // Test accounts live only under their own tab
    if (tab === 'test' ? !r.is_test : r.is_test || r.status !== tab) return false
    const q = search.trim().toLowerCase()
    if (!q) return true
    return [r.name, r.email, r.phone, r.center_name, r.location].some(v => v?.toLowerCase().includes(q))
  })

  const selected = rows.find(r => r.user_id === selectedId) ?? null

  if (loading) return <div className="animate-pulse space-y-4 pt-10 px-8"><div className="h-10 w-48 bg-slate-200 rounded-lg mb-8"></div><div className="h-96 bg-white rounded-3xl border border-slate-200"></div></div>

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
        <div>
          <h1 className="text-4xl font-black text-slate-900 tracking-tight mb-2">New Sign-ups</h1>
          <p className="text-slate-500 font-medium">Every new account waits here until you approve it. Request documents to verify identity when needed.</p>
        </div>
        <div className="bg-white px-4 py-2.5 rounded-2xl border border-slate-200 flex items-center gap-2 focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition-all">
          <Search className="w-5 h-5 text-slate-400" />
          <input
            type="text"
            placeholder="Search name, email, phone, center…"
            className="bg-transparent border-none outline-none text-sm font-bold text-slate-700 w-64"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {([
          ['pending', 'Pending'],
          ['approved', 'Approved'],
          ['rejected', 'Rejected'],
          ['test', 'Test accounts'],
        ] as [Tab, string][]).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest border transition ${tab === key ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-500 border-slate-200 hover:text-slate-900'}`}
          >
            {label} <span className={`ml-1.5 ${tab === key ? 'text-blue-300' : 'text-slate-400'}`}>{counts[key]}</span>
          </button>
        ))}
      </div>

      <div className="bg-white rounded-[2.5rem] border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/50">
                <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400">Applicant</th>
                <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400">Contact</th>
                <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400">Location</th>
                <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400">Documents</th>
                <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-slate-400 text-right">Signed up</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map(r => (
                <tr key={r.user_id} onClick={() => setSelectedId(r.user_id)} className="hover:bg-slate-50 transition-colors cursor-pointer">
                  <td className="px-8 py-5">
                    <div className="flex items-center gap-3">
                      <TypeIcon type={r.signup_type} />
                      <div>
                        <div className="font-extrabold text-slate-900 text-sm tracking-tight">{r.center_name || r.name || 'Unfinished sign-up'}</div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          {r.signup_type === 'center' ? `Center${r.director_name ? ` · ${r.director_name}` : ''}` : r.signup_type === 'staff' ? `Staff${r.requested_role ? ` · ${r.requested_role}` : ''}` : 'Unknown type'}
                          {r.domain_key && r.domain_key !== 'childcare' ? ` · ${r.domain_key}` : ''}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-8 py-5 text-xs font-bold text-slate-600 space-y-1">
                    <div className="flex items-center gap-1.5"><Mail className="w-3.5 h-3.5 text-slate-400" />{r.email || '—'}</div>
                    <div className="flex items-center gap-1.5"><Phone className="w-3.5 h-3.5 text-slate-400" />{r.phone || '—'}</div>
                  </td>
                  <td className="px-8 py-5 text-xs font-bold text-slate-600">{r.location || '—'}</td>
                  <td className="px-8 py-5"><DocSummary docs={r.documents} /></td>
                  <td className="px-8 py-5 text-right text-xs font-bold text-slate-500 whitespace-nowrap">{timeAgo(r.created_at)}</td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr><td colSpan={5} className="px-8 py-16 text-center text-sm font-bold text-slate-400">
                  {tab === 'pending' ? 'No sign-ups waiting for review.' : 'Nothing here.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selected && (
        <SignupDrawer row={selected} onClose={() => setSelectedId(null)} onChanged={load} />
      )}
    </div>
  )
}

// ─── Detail drawer ───────────────────────────────────────────────────────────

function SignupDrawer({ row, onClose, onChanged }: { row: SignupRow; onClose: () => void; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(row.admin_note ?? '')
  const [picked, setPicked] = useState<string[]>([])
  const [custom, setCustom] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => { setNote(row.admin_note ?? '') }, [row.user_id, row.admin_note])

  async function run(fn: () => Promise<{ success: boolean; error?: string }>) {
    setBusy(true)
    const res = await fn()
    if (!res.success) showAlert(res.error || 'Something went wrong')
    await onChanged()
    setBusy(false)
    return res.success
  }

  const label = row.center_name || row.name || row.email || 'this account'

  async function approve() {
    if (!await showConfirm(`Approve ${label}? They will get an email and can start using CareLocal right away.`, { title: 'Approve account', confirmLabel: 'Approve' })) return
    if (await run(() => approveSignup(row.user_id))) onClose()
  }
  async function reject() {
    const reason = await showPrompt('Reason shown to the applicant (optional)', '', { title: `Reject ${label}` })
    if (reason === null) return
    if (await run(() => rejectSignup(row.user_id, reason))) onClose()
  }
  async function reopen() {
    if (!await showConfirm(`Move ${label} back to pending? They lose access until approved again.`, { title: 'Back to pending', tone: 'danger', confirmLabel: 'Move to pending' })) return
    await run(() => reopenSignup(row.user_id))
  }
  async function toggleTest() {
    const making = !row.is_test
    if (making && !await showConfirm(`Mark ${label} as a test account? It will be approved and hidden from the review list.`, { title: 'Test account', confirmLabel: 'Mark as test' })) return
    if (await run(() => setTestAccount(row.user_id, making)) && making) onClose()
  }
  async function sendRequest() {
    const titles = [...picked, ...(custom.trim() ? [custom.trim()] : [])]
    if (titles.length === 0) { showAlert('Pick a document or type one.'); return }
    if (await run(() => requestVerificationDocuments(row.user_id, titles, message))) {
      setPicked([]); setCustom(''); setMessage('')
      showAlert('Request sent. The applicant got an email with a link to upload.')
    }
  }
  async function view(doc: SignupDocument) {
    const res = await getVerificationDocumentUrl(doc.id)
    if (!res.success) { showAlert(res.error); return }
    window.open(res.url, '_blank', 'noopener,noreferrer')
  }
  async function reviewDoc(doc: SignupDocument, decision: 'accepted' | 'rejected') {
    let reviewNote: string | null = ''
    if (decision === 'rejected') {
      reviewNote = await showPrompt('What should they fix? (sent to the applicant)', '', { title: `Ask again for: ${doc.title}` })
      if (reviewNote === null) return
    }
    await run(() => reviewVerificationDocument(doc.id, decision, reviewNote ?? ''))
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40" onClick={onClose}>
      <div className="w-full max-w-xl h-full bg-white shadow-2xl overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b border-slate-100 px-8 py-5 flex items-start justify-between gap-4 z-10">
          <div className="flex items-center gap-3">
            <TypeIcon type={row.signup_type} />
            <div>
              <div className="font-black text-slate-900 text-lg tracking-tight">{label}</div>
              <StatusBadge row={row} />
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-slate-100 text-slate-400"><X className="w-5 h-5" /></button>
        </div>

        <div className="px-8 py-6 space-y-8">
          {/* Details */}
          <section className="space-y-2.5 text-sm">
            <Detail icon={Mail} label="Email">
              {row.email ? <a className="text-blue-600 font-bold" href={`mailto:${row.email}`}>{row.email}</a> : '—'}
              <span className={`ml-2 inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-widest ${row.email_confirmed ? 'text-emerald-600' : 'text-amber-600'}`}>
                {row.email_confirmed ? <><MailCheck className="w-3 h-3" /> confirmed</> : <><MailWarning className="w-3 h-3" /> not confirmed</>}
              </span>
            </Detail>
            <Detail icon={Phone} label="Phone">{row.phone ? <a className="text-blue-600 font-bold" href={`tel:${row.phone}`}>{row.phone}</a> : '—'}</Detail>
            {row.signup_type === 'center' && <Detail icon={User} label="Director">{row.director_name || '—'}</Detail>}
            {row.signup_type === 'staff' && <Detail icon={User} label="Name">{row.name || '—'}{row.requested_role ? ` · ${row.requested_role}` : ''}</Detail>}
            <Detail icon={MapPin} label="Location">{row.location || '—'}</Detail>
            <Detail icon={Clock} label="Signed up">{new Date(row.created_at).toLocaleString()}{row.last_sign_in_at ? ` · last sign-in ${timeAgo(row.last_sign_in_at)}` : ''}</Detail>
            {row.signup_source && <Detail icon={FileText} label="Source">{row.signup_source}</Detail>}
            {row.decision_reason && <Detail icon={ShieldAlert} label="Reason given">{row.decision_reason}</Detail>}
            {!row.center_name && !row.name && (
              <p className="text-xs font-bold text-amber-600 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">
                This person created a login but did not finish the sign-up form (no center or staff profile).
              </p>
            )}
          </section>

          {/* Decision */}
          <section className="flex flex-wrap gap-2">
            {row.status !== 'approved' && (
              <button disabled={busy} onClick={approve} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-50">
                <CheckCircle2 className="w-4 h-4" /> Approve
              </button>
            )}
            {row.status !== 'rejected' && (
              <button disabled={busy} onClick={reject} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white border border-rose-200 text-rose-600 text-sm font-bold hover:bg-rose-50 disabled:opacity-50">
                <XCircle className="w-4 h-4" /> Reject
              </button>
            )}
            {row.status !== 'pending' && (
              <button disabled={busy} onClick={reopen} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-sm font-bold hover:bg-slate-50 disabled:opacity-50">
                <RotateCcw className="w-4 h-4" /> Back to pending
              </button>
            )}
            <button disabled={busy} onClick={toggleTest} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-sm font-bold hover:bg-slate-50 disabled:opacity-50">
              <FlaskConical className="w-4 h-4" /> {row.is_test ? 'Not a test account' : 'Mark as test'}
            </button>
            {busy && <Loader2 className="w-5 h-5 animate-spin text-slate-400 self-center" />}
          </section>

          {/* Documents */}
          <section>
            <h3 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Supporting documents</h3>
            {row.documents.length === 0 ? (
              <p className="text-sm text-slate-400 font-medium mb-4">None requested yet.</p>
            ) : (
              <ul className="space-y-2 mb-6">
                {row.documents.map(doc => (
                  <li key={doc.id} className="rounded-2xl border border-slate-200 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-slate-900">{doc.title}</div>
                        <div className="text-[11px] text-slate-400 font-bold mt-0.5">
                          Requested {timeAgo(doc.requested_at)}{doc.submitted_at ? ` · uploaded ${timeAgo(doc.submitted_at)}` : ''}
                        </div>
                        {doc.review_note && <div className="text-xs text-rose-600 mt-1">Note: {doc.review_note}</div>}
                      </div>
                      <DocChip status={doc.status} />
                    </div>
                    <div className="flex flex-wrap gap-3 mt-3 text-xs font-black uppercase tracking-widest">
                      {doc.file_name && doc.status !== 'requested' && (
                        <button onClick={() => view(doc)} className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700"><Eye className="w-3.5 h-3.5" /> View</button>
                      )}
                      {doc.status === 'submitted' && (
                        <>
                          <button disabled={busy} onClick={() => reviewDoc(doc, 'accepted')} className="text-emerald-600 hover:text-emerald-700">Accept</button>
                          <button disabled={busy} onClick={() => reviewDoc(doc, 'rejected')} className="text-rose-600 hover:text-rose-700">Ask again</button>
                        </>
                      )}
                      {doc.status === 'requested' && (
                        <button disabled={busy} onClick={() => run(() => cancelVerificationDocument(doc.id))} className="text-slate-400 hover:text-slate-600">Cancel request</button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-3">
              <div className="text-xs font-black uppercase tracking-widest text-slate-500">Request documents</div>
              <div className="flex flex-wrap gap-2">
                {VERIFICATION_DOCUMENT_PRESETS.map(p => {
                  const on = picked.includes(p)
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPicked(prev => on ? prev.filter(x => x !== p) : [...prev, p])}
                      className={`text-left text-xs font-bold px-3 py-1.5 rounded-lg border transition ${on ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:border-blue-300'}`}
                    >
                      {p}
                    </button>
                  )
                })}
              </div>
              <input
                value={custom}
                onChange={e => setCustom(e.target.value)}
                placeholder="Or type another document…"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-medium outline-none focus:border-blue-500"
              />
              <textarea
                value={message}
                onChange={e => setMessage(e.target.value)}
                rows={2}
                placeholder="Message to the applicant (optional)"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-medium outline-none focus:border-blue-500"
              />
              <button disabled={busy} onClick={sendRequest} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-black uppercase tracking-widest hover:bg-slate-800 disabled:opacity-50">
                Send request
              </button>
            </div>
          </section>

          {/* Internal note */}
          <section>
            <h3 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Internal note (only super admins see this)</h3>
            <textarea
              value={note}
              onChange={e => setNote(e.target.value)}
              onBlur={() => { if (note !== (row.admin_note ?? '')) run(() => saveSignupNote(row.user_id, note)) }}
              rows={3}
              placeholder="e.g. Called the director on 12/1, license number checks out on NCDCDEE"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-medium outline-none focus:border-blue-500"
            />
          </section>
        </div>
      </div>
    </div>
  )
}

// ─── Small pieces ────────────────────────────────────────────────────────────

function TypeIcon({ type }: { type: SignupRow['signup_type'] }) {
  const Icon = type === 'center' ? Building2 : User
  return (
    <div className={`w-10 h-10 rounded-full flex items-center justify-center border ${type === 'center' ? 'bg-blue-50 border-blue-100 text-blue-600' : 'bg-slate-100 border-slate-200 text-slate-500'}`}>
      <Icon className="w-5 h-5" />
    </div>
  )
}

function StatusBadge({ row }: { row: SignupRow }) {
  if (row.is_test) return <span className="text-[10px] font-black uppercase tracking-widest text-violet-600">Test account</span>
  const cls = row.status === 'approved' ? 'text-emerald-600' : row.status === 'rejected' ? 'text-rose-600' : 'text-amber-600'
  return <span className={`text-[10px] font-black uppercase tracking-widest ${cls}`}>{row.status}{row.reviewed_at && row.status !== 'pending' ? ` · ${timeAgo(row.reviewed_at)}` : ''}</span>
}

function DocSummary({ docs }: { docs: SignupDocument[] }) {
  if (docs.length === 0) return <span className="text-xs font-bold text-slate-300">—</span>
  const waiting = docs.filter(d => d.status === 'requested').length
  const toReview = docs.filter(d => d.status === 'submitted').length
  const accepted = docs.filter(d => d.status === 'accepted').length
  return (
    <div className="flex flex-wrap gap-1.5 text-[10px] font-black uppercase tracking-widest">
      {toReview > 0 && <span className="px-2 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-100">{toReview} to review</span>}
      {waiting > 0 && <span className="px-2 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-100">{waiting} waiting</span>}
      {accepted > 0 && <span className="px-2 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100">{accepted} ok</span>}
    </div>
  )
}

function DocChip({ status }: { status: SignupDocument['status'] }) {
  const map: Record<SignupDocument['status'], [string, string]> = {
    requested: ['Waiting', 'bg-amber-50 text-amber-700 border-amber-100'],
    submitted: ['To review', 'bg-blue-50 text-blue-700 border-blue-100'],
    accepted: ['Accepted', 'bg-emerald-50 text-emerald-700 border-emerald-100'],
    rejected: ['Rejected', 'bg-rose-50 text-rose-700 border-rose-100'],
  }
  const [text, cls] = map[status]
  return <span className={`shrink-0 text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-full border ${cls}`}>{text}</span>
}

function Detail({ icon: Icon, label, children }: { icon: React.ComponentType<{ className?: string }>; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <Icon className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
      <div className="w-24 shrink-0 text-[10px] font-black uppercase tracking-widest text-slate-400 mt-0.5">{label}</div>
      <div className="font-medium text-slate-700 min-w-0 break-words">{children}</div>
    </div>
  )
}

function timeAgo(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}d ago`
  return new Date(iso).toLocaleDateString()
}
