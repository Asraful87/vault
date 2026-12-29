import { useEffect, useState } from 'react'
import { cloudBinary, cloudJson } from '../lib/cloudApi'

export interface GuestInboxItem { id: string; guest_name: string; file_name: string; bytes: number; created_at: string }
const G = '../guest/owner'

export function GuestOwnerPanel({ token, onImport }: { token: string; onImport: (file: File, item: GuestInboxItem) => Promise<void> }) {
  const [settings, setSettings] = useState({ enabled: false, hasPassword: false, nextPassword: null as number | null })
  const [inbox, setInbox] = useState<GuestInboxItem[]>([])
  const [passwords, setPasswords] = useState(['', '', '', '', ''])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmId, setConfirmId] = useState('')

  async function load() {
    setSettings(await cloudJson(`${G}/settings`, token))
    setInbox(await cloudJson(`${G}/inbox`, token))
  }
  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true); setNote('')
    try { await action(); setNote(success) } catch (cause) { setNote(cause instanceof Error ? cause.message : 'Something went wrong') }
    await load().catch(() => undefined)
    setBusy(false)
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
      <div className="cloud-panel-heading"><div><h2>Guest drop-box</h2><p>Share <code>{location.origin}/guest</code> with your password. Guests can only send files.</p></div></div>
      <label className="cloud-toggle"><input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => void run(() => save(e.target.checked), 'Saved')} /> Allow guest uploads</label>
      {settings.nextPassword && <p role="status">Next guest password #{settings.nextPassword}</p>}
      {passwords.map((value, index) => (
        <input key={index} className="ds-input" type="password" autoComplete="new-password" aria-label={`Guest password ${index + 1}`} placeholder={`Password ${index + 1} (4+ characters)`} value={value} onChange={(e) => setPasswords((current) => current.map((item, i) => i === index ? e.target.value : item))} />
      ))}
      <div className="cloud-panel-actions">
        <button type="button" className="ds-button ds-button--secondary" disabled={busy || passwords.some((value) => value.length < 4)} onClick={() => void run(async () => { await save(settings.enabled, passwords); setPasswords(['', '', '', '', '']) }, 'Passwords saved. Guests must sign in again.')} >Save 5 passwords</button>
        <button type="button" className="ds-button ds-button--secondary" disabled={busy} onClick={() => void run(load, '')}>Refresh inbox</button>
      </div>
      {note && <p role="status">{note}</p>}
      <h3>Inbox ({inbox.length})</h3>
      <p>Files are not virus scanned. Import only from people you trust.</p>
      {Array.from(new Map(inbox.map((item) => [item.guest_name, inbox.filter((entry) => entry.guest_name === item.guest_name)])).entries()).map(([guest, items]) => (
        <div key={guest} className="cloud-panel">
          <div className="cloud-panel-heading"><div><h3>{guest} ({items.length})</h3></div>
            <button type="button" className="ds-button ds-button--secondary" disabled={busy} onClick={() => void run(async () => {
              for (const item of items) await importOne(item)
            }, `Imported ${items.length} file(s) from ${guest}`)}>Import all from this guest</button>
          </div>
          {items.map((item) => (
            <div key={item.id} className="cloud-panel-actions">
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{item.file_name} · {new Date(item.created_at).toLocaleString()} · {(item.bytes / 1048576).toFixed(1)} MB</span>
              <button type="button" className="ds-button ds-button--secondary" disabled={busy} onClick={() => void run(() => importOne(item), 'Imported and encrypted')}>Import</button>
              <button type="button" className="ds-button ds-button--danger" disabled={busy} onClick={() => confirmId === item.id ? void run(() => cloudJson(`${G}/files/${item.id}`, token, { method: 'DELETE' }), 'Removed') : setConfirmId(item.id)}>{confirmId === item.id ? 'Tap again to remove' : 'Remove'}</button>
            </div>
          ))}
        </div>
      ))}
    </section>
  )
}