import { useEffect, useState, type DragEvent, type FormEvent } from 'react'
import { cleanName, fileProblem } from '../lib/guestRules.ts'
import './guest.css'

interface Sent { id: string; file_name: string; bytes: number; created_at: string }
interface Job { name: string; percent: number; error?: string }
const size = (b: number) => b < 1048576 ? `${Math.ceil(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`

export function GuestPortal({ onExit }: { onExit: () => void }) {
  const [token, setToken] = useState(() => sessionStorage.getItem('guest-token') ?? '')
  const [guest, setGuest] = useState(() => sessionStorage.getItem('guest-name') ?? '')
  const [password, setPassword] = useState('')
  const [step, setStep] = useState<'password' | 'name'>('password')
  const [message, setMessage] = useState('')
  const [jobs, setJobs] = useState<Job[]>([])
  const [history, setHistory] = useState<Sent[]>([])
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)

  function leave(note = '') {
    sessionStorage.removeItem('guest-token')
    setToken(''); setPassword(''); setStep('password'); setJobs([]); setHistory([]); setMessage(note)
  }

  async function loadHistory(current: string) {
    const response = await fetch('/api/guest/uploads', { headers: { 'X-Guest-Token': current } })
    if (response.status === 401) return leave('Your visit timed out. Please sign in again.')
    if (response.ok) setHistory(await response.json() as Sent[])
  }

  useEffect(() => { if (token) void loadHistory(token).catch(() => setMessage('Could not load your history.')) }, [token])

  async function signIn(event: FormEvent) {
    event.preventDefault()
    setMessage('')
    if (step === 'password') return setStep('name')
    setBusy(true)
    try {
      const response = await fetch('/api/guest/login', { method: 'POST', body: JSON.stringify({ password, name: guest }) })
      const body = await response.json() as { token?: string; name?: string; error?: string }
      if (!body.token) { setMessage(body.error ?? 'Could not sign in.'); setStep('password'); return }
      sessionStorage.setItem('guest-token', body.token)
      sessionStorage.setItem('guest-name', body.name!)
      setPassword(''); setGuest(body.name!); setToken(body.token)
    } catch { setMessage('No connection. Please try again.') } finally { setBusy(false) }
  }

  function sendOne(file: File, update: (job: Partial<Job>) => void) {
    return new Promise<void>((resolve) => {
      const problem = fileProblem(cleanName(file.name, 180), file.size)
      if (problem) { update({ error: problem }); return resolve() }
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `/api/guest/uploads?name=${encodeURIComponent(file.name)}`)
      xhr.setRequestHeader('X-Guest-Token', token)
      xhr.upload.onprogress = (e) => update({ percent: Math.min(99, Math.round((e.loaded / e.total) * 100)) })
      xhr.onload = () => {
        if (xhr.status === 201) update({ percent: 100 })
        else {
          let error = 'Upload failed. Please try again.'
          try { error = (JSON.parse(xhr.responseText) as { error?: string }).error ?? error } catch { /* not JSON */ }
          update({ error })
          if (xhr.status === 401) leave(error)
        }
        resolve()
      }
      xhr.onerror = () => { update({ error: 'Connection lost. Please try again.' }); resolve() }
      xhr.send(file)
    })
  }

  async function send(files: File[]) {
    if (busy || !files.length) return
    setBusy(true)
    setJobs(files.map((f) => ({ name: f.name, percent: 0 })))
    for (const [index, file] of files.entries()) {
      await sendOne(file, (change) => setJobs((all) => all.map((j, i) => i === index ? { ...j, ...change } : j)))
    }
    setBusy(false)
    await loadHistory(token).catch(() => undefined)
  }

  const drop = (event: DragEvent) => { event.preventDefault(); setOver(false); void send(Array.from(event.dataTransfer.files)) }
  const done = !busy && jobs.length > 0 && jobs.every((j) => j.percent === 100)

  return (
    <main className="guest">
      <section className="guest-card">
        <div className="guest-logo" aria-hidden="true">A</div>
        <p className="guest-brand">Ashraful’s Vault</p>
        <h1>{token ? `Hi ${guest}, welcome` : 'Send files to Ashraful'}</h1>
        {!token ? (
          <form onSubmit={(e) => void signIn(e)}>
            {step === 'password'
              ? <label key="p">Guest password<input type="password" autoComplete="off" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
              : <label key="n">What is your name?<input autoFocus required maxLength={40} value={guest} onChange={(e) => setGuest(e.target.value)} /></label>}
            <button disabled={busy}>{busy ? 'Opening…' : step === 'password' ? 'Continue' : 'Start sending'}</button>
            <button type="button" className="guest-link" onClick={onExit}>Back</button>
          </form>
        ) : (
          <>
            <label className={`guest-drop${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}>
              <strong>Tap to choose files</strong>
              <span>or drop them here · up to 50 MB each</span>
              <input type="file" multiple disabled={busy} onChange={(e) => { void send(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            </label>
            <div aria-live="polite">
              {busy && <p className="guest-status">You are uploading to Ashraful’s Cloud Vault</p>}
              {done && <p className="guest-success">✓ Delivered to Ashraful’s Vault</p>}
              {jobs.map((job, i) => (
                <div className="guest-job" key={i}>
                  <span>{job.name}</span><b>{job.error ? '!' : `${job.percent}%`}</b>
                  <div className="guest-bar"><i style={{ width: `${job.percent}%` }} /></div>
                  {job.error && <small>{job.error}</small>}
                </div>
              ))}
            </div>
            {history.length > 0 && <><h2>Sent in this visit</h2><ul>{history.map((h) => <li key={h.id}><span>{h.file_name}</span><small>{size(h.bytes)} · {new Date(h.created_at).toLocaleTimeString()}</small></li>)}</ul></>}
            <button type="button" className="guest-link" disabled={busy} onClick={() => leave()}>Leave</button>
          </>
        )}
        {message && <p className="guest-error" role="alert">{message}</p>}
      </section>
      <footer>Owned and built by Ashraful Alam Naeem</footer>
    </main>
  )
}
