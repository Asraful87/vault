import { useEffect, useState, type ReactNode } from 'react'
import { LockKeyhole, LogOut } from 'lucide-react'
import { cloudJson } from '../lib/cloudApi'
import { clientSummary, expiryAlerts, timeline, type AdminFile, type Upload } from '../lib/admin'
import { formatBytes } from '../lib/format'
import '../admin.css'

const TABS = ['Overview', 'Guest', 'Security', 'Intelligence'] as const
const VAULT_REFERENCE = 10 * 1024 ** 3 // R2 free storage allowance, not an enforced limit
const GUEST_LIMIT = 2 * 1024 ** 3 // enforced by guest_reserve

interface Props { token: string; files: AdminFile[]; guest: ReactNode; security: ReactNode; duplicates: ReactNode; messages: ReactNode; onLock: () => void; onSignOut: () => void }

export function AdminPage({ token, files, guest, security, duplicates, messages, onLock, onSignOut }: Props) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Overview')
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
  }, [token, tab])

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

  return (
    <main className="cloud-shell admin-page">
      <header className="admin-header">
        <h1>Mili Admin Panel</h1>
        <button type="button" className="ds-button ds-button--secondary" onClick={onLock}><LockKeyhole size={16} />Lock</button>
        <button type="button" className="ds-button ds-button--secondary" onClick={onSignOut}><LogOut size={16} />Sign out</button>
      </header>
      <nav className="admin-tabs" aria-label="Admin sections">
        {TABS.map((name) => <button key={name} type="button" aria-current={tab === name ? 'page' : undefined} onClick={() => setTab(name)}>{name}</button>)}
      </nav>
      {messages}
      {failed && <p className="cloud-error" role="alert">Guest data could not be loaded. Switch tabs to try again.</p>}
      {tab === 'Overview' && <>
        {meter('Vault storage', used, VAULT_REFERENCE, 'Measured against 10 GB, the R2 free storage allowance.')}
        {meter('Guest inbox', waitingBytes, GUEST_LIMIT, 'Limit of 2 GB across all waiting guest files.')}
        <dl className="admin-counts">
          <div><dt>Files</dt><dd>{real.length}</dd></div>
          <div><dt>Folders</dt><dd>{files.length - real.length}</dd></div>
          <div><dt>Guests</dt><dd>{uploads ? clientSummary(uploads).length : '…'}</dd></div>
          <div><dt>Waiting files</dt><dd>{uploads ? waiting.length : '…'}</dd></div>
        </dl>
      </>}
      {tab === 'Guest' && guest}
      {tab === 'Security' && security}
      {tab === 'Intelligence' && <>
        <section className="cloud-panel"><h2>Health check</h2>
          <ul className="admin-list">{health.map((h) => <li key={h.text} data-ok={h.ok}><span>{h.text}</span><b>{h.ok ? 'OK' : 'Check'}</b></li>)}</ul>
        </section>
        <section className="cloud-panel"><h2>Expiry alerts</h2>
          <ul className="admin-list">{alerts.map((a) => <li key={a.id} data-ok={a.days >= 0}><span>{a.name}<small>{a.date}</small></span><b>{a.days < 0 ? 'Expired' : `${a.days} days`}</b></li>)}</ul>
          {!alerts.length && <p>Nothing expires in the next 30 days.</p>}
        </section>
        <section className="cloud-panel"><h2>Client summary</h2>
          <ul className="admin-list">{clientSummary(uploads ?? []).map((c) => <li key={c.name}><span>{c.name}<small>{c.files} sent, {formatBytes(c.bytes)}, last {new Date(c.last).toLocaleDateString()}</small></span><b>{c.waiting} waiting</b></li>)}</ul>
          {!uploads?.length && <p>No guest has sent a file yet.</p>}
        </section>
        <section className="cloud-panel"><h2>Activity timeline</h2>
          <ul className="admin-list">{timeline(files, uploads ?? []).map((e) => <li key={e.key}><span>{e.text}<small>{new Date(e.at).toLocaleString()}</small></span></li>)}</ul>
        </section>
        {duplicates}
      </>}
    </main>
  )
}
