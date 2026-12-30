import { useEffect, useState } from 'react'
import { cloudBinary, cloudJson } from '../lib/cloudApi'
import { newPin } from '../lib/admin'

export interface GuestInboxItem { id: string; guest_name: string; file_name: string; bytes: number; created_at: string }
const G = '../guest/owner'

export function GuestOwnerPanel({ token, onImport, onToast, view, importOnly = false }: { importOnly?: boolean; view: 'upload' | 'inbox'; token: string; onToast: (message: string, bad?: boolean) => void; onImport: (file: File, item: GuestInboxItem) => Promise<void> }) {
  const [settings, setSettings] = useState({ enabled: false, hasPassword: false, nextPassword: null as number | null, pins: [] as string[] })
  const [inbox, setInbox] = useState<GuestInboxItem[]>([])
  const [passwords, setPasswords] = useState(['', '', '', '', ''])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmId, setConfirmId] = useState('')

  async function load() {
    const settingsData = (await cloudJson(`${G}/settings`, token)) as { enabled: boolean; hasPassword: boolean; nextPassword: number | null; pins?: string[] } | null
    const normalized = settingsData ?? { enabled: false, hasPassword: false, nextPassword: null, pins: [] }
    setSettings(normalized as typeof settings)
    setPasswords(Array.isArray(normalized.pins) && normalized.pins.length === 5 ? normalized.pins : ['', '', '', '', ''])
    const inboxData = await cloudJson(`${G}/inbox`, token)
    setInbox(Array.isArray(inboxData) ? inboxData : [])
  }
  async function run(action: () => Promise<unknown>, success: string) {
    if (success.endsWith('copied')) {
      await action().then(() => onToast(success), () => onToast('Could not copy', true))
      return
    }
    setBusy(true); setNote('')
    try { await action(); if (success) onToast(success) } catch (cause) { onToast(cause instanceof Error ? cause.message : 'Something went wrong', true) }
    await load().catch(() => undefined)
    setBusy(false)
    setConfirmId('')
  }
  useEffect(() => { void load().catch(() => setNote('Guest drop-box is not available yet.')) }, [token])

  const save = (enabled: boolean, next?: string[]) => cloudJson(`${G}/settings`, token, { method: 'PUT', body: JSON.stringify({ enabled, passwords: next }) })
  const importOne = async (item: GuestInboxItem) => {
    const data = await cloudBinary(`${G}/files/${item.id}`, token)
    if (data.byteLength !== item.bytes) throw new Error('Download was incomplete. Nothing was removed.')
    await onImport(new File([data], item.file_name), item)
    await cloudJson(`${G}/files/${item.id}`, token, { method: 'DELETE' })
  }

  return (
    <section className="cloud-panel">
      <div className="cloud-panel-heading"><div><h2>{view === 'upload' ? 'Upload and PINs' : 'Guest inbox'}</h2>{view === 'upload' && <p>Share <code>https://asrf.me/guest</code> with your password. Guests can only send files.</p>}</div></div>
      {note && <p role="status">{note}</p>}
      {view === 'upload' && <>
      <label className="cloud-toggle"><input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => void run(() => save(e.target.checked), 'Saved')} /> Allow guest uploads</label>
      <div className="cloud-panel-actions">
        <button type="button" className="ds-button ds-button--secondary" onClick={() => void run(() => navigator.clipboard.writeText(`https://asrf.me/guest`), 'Guest link copied')}>Copy guest link</button>
      </div>
      {settings.nextPassword && <p role="status">Next guest PIN: #{settings.nextPassword}</p>}
      {passwords.map((value, index) => (
        <div key={index} className={settings.nextPassword === index + 1 ? 'admin-pin next' : 'admin-pin'}>
          <label htmlFor={`guest-pin-${index}`}>PIN {index + 1}{settings.nextPassword === index + 1 ? ' (next)' : ''}</label>
          <input id={`guest-pin-${index}`} className="ds-input" type="password" autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore placeholder="4+ characters" value={value} onChange={(e) => setPasswords((current) => current.map((item, i) => i === index ? e.target.value : item))} />
          <button type="button" className="ds-button ds-button--secondary" disabled={!value} onClick={() => void run(() => navigator.clipboard.writeText(value), `PIN ${index + 1} copied`)}>Copy</button>
          <button type="button" className="ds-button ds-button--secondary" onClick={() => setPasswords((current) => current.map((item, i) => i === index ? newPin() : item))}>Regenerate</button>
        </div>
      ))}
      <p>Saving restarts the rotation at PIN 1 and signs guests out.</p>
      <div className="cloud-panel-actions">
        <button type="button" className="ds-button ds-button--secondary" disabled={busy} onClick={() => setPasswords(Array.from({ length: 5 }, newPin))}>Regenerate all</button>
        <button type="button" className="ds-button ds-button--primary" disabled={busy || passwords.some((value) => value.length < 4)} onClick={() => void run(() => save(settings.enabled, passwords), 'PINs saved. Guests must sign in again.')}>Save 5 PINs</button>
      </div>
      </>}
      {view === 'inbox' && <>
      <div className="cloud-panel-actions">
        <button type="button" className="ds-button ds-button--secondary" disabled={busy} onClick={() => void run(load, '')}>Refresh inbox</button>
        {!importOnly && inbox.length > 0 && <button type="button" className="ds-button ds-button--primary" disabled={busy} onClick={() => void run(async () => {
          for (const item of inbox) await importOne(item)
        }, `Imported ${inbox.length} file(s)`)}>Import all ({inbox.length})</button>}
      </div>
      <h3>Inbox ({inbox.length})</h3>
      <p>Files are not virus scanned. Import only from people you trust.</p>
      {inbox.length === 0 && <p className="cv-guest-empty">No files waiting. Share your guest link to receive some.</p>}
      {Array.from(new Set(inbox.map((item) => item.guest_name))).map((guest) => {
        const items = inbox.filter((entry) => entry.guest_name === guest)
        return (
          <article key={guest} className="cv-guest">
            <header>
              <span className="cv-guest-initial" aria-hidden="true">{guest.slice(0, 1).toUpperCase()}</span>
              <div><h4>{guest}</h4><small>{items.length} file(s) · {(items.reduce((sum, item) => sum + item.bytes, 0) / 1048576).toFixed(1)} MB</small></div>
              <button type="button" className="ds-button cv-guest-all" disabled={busy} onClick={() => void run(async () => {
                for (const item of items) await importOne(item)
              }, `Imported ${items.length} file(s) from ${guest}`)}>Import all from this guest</button>
            </header>
            <ul>
              {items.map((item) => (
                <li key={item.id}>
                  <div><strong>{item.file_name}</strong><small>{(item.bytes / 1048576).toFixed(1)} MB · {new Date(item.created_at).toLocaleString()}</small></div>
                  <button type="button" className="ds-button ds-button--secondary" disabled={busy} onClick={() => void run(() => importOne(item), 'File imported and encrypted')}>Import</button>
                  {!importOnly && <button type="button" className="ds-button ds-button--danger" disabled={busy} onClick={() => confirmId === item.id ? void run(() => cloudJson(`${G}/files/${item.id}`, token, { method: 'DELETE' }), 'Guest file removed') : setConfirmId(item.id)}>{confirmId === item.id ? 'Tap again' : 'Remove'}</button>}
                </li>
              ))}
            </ul>
          </article>
        )
      })}
      </>}
    </section>
  )
}