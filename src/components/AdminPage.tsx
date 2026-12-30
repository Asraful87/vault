import { useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, Gauge, LockKeyhole, LogOut, ScanSearch, ShieldCheck, Users } from 'lucide-react'
import { cloudJson } from '../lib/cloudApi'
import { clientSummary, expiryAlerts, timeline, type AdminFile, type Upload } from '../lib/admin'
import { formatBytes } from '../lib/format'
import '../admin.css'

const NAV = [
  { name: 'Overview', icon: Gauge, subs: ['Storage', 'Counts', 'Health summary'] },
  { name: 'Guest', icon: Users, subs: ['Upload & PINs', 'Guest Inbox', 'Clients'] },
  { name: 'Security', icon: ShieldCheck, subs: ['Session & Password', 'Backup & Restore', 'Local Vault'] },
  { name: 'Intelligence', icon: ScanSearch, subs: ['Health', 'Expiry', 'Timeline', 'Duplicates'] },
] as const
const VAULT_REFERENCE = 10 * 1024 ** 3 // R2 free storage allowance, not an enforced limit
const GUEST_LIMIT = 2 * 1024 ** 3 // enforced by guest_reserve

interface Props { token: string; files: AdminFile[]; guest: (view: 'upload' | 'inbox') => ReactNode; security: { session: ReactNode; backup: ReactNode; local: ReactNode }; duplicates: ReactNode; messages: ReactNode; onLock: () => void; onSignOut: () => void; onExit: () => void; onLocal: () => void }

export function AdminPage({ token, files, guest, security, duplicates, messages, onLock, onSignOut, onExit, onLocal }: Props) {
  const [at, setAt] = useState({ cat: 0, sub: 0 })
  const category = NAV[at.cat]
  const view: string = category.subs[at.sub]
  const [uploads, setUploads] = useState<Upload[] | null>(null)
  const [settings, setSettings] = useState<{ enabled: boolean; hasPassword: boolean } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    Promise.all([
      cloudJson<Upload[]>('../guest/owner/history', token),
      cloudJson<{ enabled: boolean; hasPassword: boolean }>('../guest/owner/settings', token),
    ]).then(([history, current]) => { if (live) { setUploads(history); setSettings(current); setFailed(false) } })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [token, at])

  const real = files.filter((f) => !f.folder)
  const used = real.reduce((sum, f) => sum + f.bytes, 0)
  const waiting = (uploads ?? []).filter((u) => u.status === 'ready')
  const waitingBytes = waiting.reduce((sum, u) => sum + u.bytes, 0)
  const alerts = expiryAlerts(files, new Date().toLocaleDateString('en-CA'))
  const unfinished = files.filter((f) => f.status === 'uploading' || f.status === 'deleting').length
  const health = [
    { ok: unfinished === 0, text: unfinished ? `${unfinished} item(s) have an unfinished upload or delete` : 'No unfinished uploads or deletes' },
    { ok: !failed, text: failed ? 'Guest service did not respond' : 'Guest service responding' },
    { ok: !settings?.enabled || settings.hasPassword, text: settings?.enabled && !settings.hasPassword ? 'Guest upload is on without 5 PINs' : 'Guest PIN setup is consistent' },
    { ok: waitingBytes < GUEST_LIMIT * 0.8, text: waitingBytes < GUEST_LIMIT * 0.8 ? 'Guest inbox has room' : 'Guest inbox is nearly full' },
    { ok: !alerts.some((a) => a.days < 0), text: alerts.some((a) => a.days < 0) ? 'Some documents have expired' : 'No expired documents' },
  ]
  const meter = (label: string, value: number, max: number, note: string) => (
    <section className="cloud-panel">
      <h2>{label}</h2>
      <strong className="admin-figure">{formatBytes(value)}</strong>
      <meter min={0} max={max} value={Math.min(value, max)} aria-label={label} />
      <p>{note}</p>
    </section>
  )

  const categories = NAV.map(({ name, icon: Icon }, i) => (
    <button key={name} type="button" className="admin-cat" aria-current={at.cat === i ? 'true' : undefined} onClick={() => setAt({ cat: i, sub: 0 })}><Icon size={18} aria-hidden="true" />{name}</button>
  ))
  const subs = category.subs.map((name, i) => (
    <button key={name} type="button" className="admin-sub" aria-current={at.sub === i ? 'page' : undefined} onClick={() => setAt({ cat: at.cat, sub: i })}>{name}</button>
  ))
  const clients = clientSummary(uploads ?? [])
  const attention = health.filter((h) => !h.ok)
  const checks = (list: typeof health) => <ul className="admin-list">{list.map((h) => <li key={h.text} data-ok={h.ok}><span>{h.text}</span><b>{h.ok ? 'OK' : 'Check'}</b></li>)}</ul>

  return (
    <main className="admin-page">
      <header className="admin-header">
        <h1>Mili Admin Panel</h1>
        <button type="button" className="ds-button ds-button--primary" onClick={onExit}><ArrowLeft size={16} />Back to Cloud</button>
        <button type="button" className="ds-button ds-button--secondary" onClick={onLocal}>Local vault</button>
        <button type="button" className="ds-button ds-button--secondary" onClick={onLock}><LockKeyhole size={16} />Lock</button>
        <button type="button" className="ds-button ds-button--secondary" onClick={onSignOut}><LogOut size={16} />Sign out</button>
      </header>
      <nav className="admin-side" aria-label="Admin sections">
        {categories.map((button, i) => <div key={NAV[i].name}>{button}{at.cat === i && <div className="admin-subs">{subs}</div>}</div>)}
      </nav>
      <nav className="admin-chips" aria-label="Admin sections">
        <div>{categories}</div>
        <div>{subs}</div>
      </nav>
      <div className="admin-content">
        {messages}
        {failed && <p className="cloud-error" role="alert">Guest data could not be loaded. Choose another section to try again.</p>}
        <p className="admin-crumb">{category.name} / {view}</p>
        {view === 'Storage' && <>
          {meter('Vault storage', used, VAULT_REFERENCE, 'Measured against 10 GB, the R2 free storage allowance.')}
          {meter('Guest inbox', waitingBytes, GUEST_LIMIT, 'Limit of 2 GB across all waiting guest files.')}
        </>}
        {view === 'Counts' && <dl className="admin-counts">
          <div><dt>Files</dt><dd>{real.length}</dd></div>
          <div><dt>Folders</dt><dd>{files.length - real.length}</dd></div>
          <div><dt>Guests</dt><dd>{uploads ? clients.length : '…'}</dd></div>
          <div><dt>Waiting files</dt><dd>{uploads ? waiting.length : '…'}</dd></div>
        </dl>}
        {view === 'Health summary' && <section className="cloud-panel"><h2>Health summary</h2>
          <strong className="admin-figure">{health.length - attention.length} of {health.length} checks OK</strong>
          {attention.length ? checks(attention) : <p>Nothing needs attention.</p>}
        </section>}
        {(view === 'Upload & PINs' || view === 'Guest Inbox') && guest(view === 'Upload & PINs' ? 'upload' : 'inbox')}
        {view === 'Clients' && <section className="cloud-panel"><h2>Client summary</h2>
          <ul className="admin-list">{clients.map((c) => <li key={c.name}><span>{c.name}<small>{c.files} sent, {formatBytes(c.bytes)}, last {new Date(c.last).toLocaleDateString()}</small></span><b>{c.waiting} waiting</b></li>)}</ul>
          {!uploads?.length && <p>No guest has sent a file yet.</p>}
        </section>}
        {view === 'Session & Password' && security.session}
        {view === 'Backup & Restore' && security.backup}
        {view === 'Local Vault' && security.local}
        {view === 'Health' && <section className="cloud-panel"><h2>Health check</h2>{checks(health)}</section>}
        {view === 'Expiry' && <section className="cloud-panel"><h2>Expiry alerts</h2>
          <ul className="admin-list">{alerts.map((a) => <li key={a.id} data-ok={a.days >= 0}><span>{a.name}<small>{a.date}</small></span><b>{a.days < 0 ? 'Expired' : `${a.days} days`}</b></li>)}</ul>
          {!alerts.length && <p>Nothing expires in the next 30 days.</p>}
        </section>}
        {view === 'Timeline' && <section className="cloud-panel"><h2>Activity timeline</h2>
          <ul className="admin-list">{timeline(files, uploads ?? []).map((e) => <li key={e.key}><span>{e.text}<small>{new Date(e.at).toLocaleString()}</small></span></li>)}</ul>
        </section>}
        {view === 'Duplicates' && duplicates}
      </div>
    </main>
  )
}
