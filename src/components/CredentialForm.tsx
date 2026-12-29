import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { MIN_PASSWORD, passwordStrength, validateNewPassword, type ChangeResult, type createLockout } from '../lib/credentials'

interface Props {
  id: string
  noun: string
  consequences: string[]
  acknowledge: string
  lockout: ReturnType<typeof createLockout>
  onSubmit: (current: string, next: string) => Promise<ChangeResult>
  children?: ReactNode
}

/** Passwords live only in this component's state and are dropped when it unmounts. */
export function CredentialForm({ id, noun, consequences, acknowledge, lockout, onSubmit, children }: Props) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [wait, setWait] = useState(() => lockout.remaining())
  useEffect(() => {
    if (!wait) return
    const timer = window.setTimeout(() => setWait(lockout.remaining()), 1000)
    return () => window.clearTimeout(timer)
  }, [wait, lockout])
  const strength = passwordStrength(next)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || lockout.remaining()) return
    const invalid = validateNewPassword(current, next, confirm)
    if (invalid) { setMessage({ ok: false, text: invalid }); return }
    setBusy(true); setMessage(null)
    const result = await onSubmit(current, next)
    setBusy(false)
    if (result.ok) {
      lockout.reset()
      setCurrent(''); setNext(''); setConfirm(''); setAgreed(false); setShow(false)
      setMessage({ ok: true, text: `${noun} changed.` })
      return
    }
    if (result.wrongCurrent) { lockout.fail(); setCurrent(''); setWait(lockout.remaining()) }
    setMessage({ ok: false, text: result.message })
  }

  const field = (key: string, label: string, value: string, set: (v: string) => void) => (
    <>
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <input id={`${id}-${key}`} className="ds-input" type={show ? 'text' : 'password'} autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore value={value} onChange={(e) => set(e.target.value)} disabled={busy} required />
    </>
  )

  return (
    <form className="cred-form" onSubmit={(e) => void submit(e)} aria-busy={busy}>
      <ul>{consequences.map((line) => <li key={line}>{line}</li>)}</ul>
      {children}
      {field('current', `Current ${noun.toLowerCase()}`, current, setCurrent)}
      {field('new', `New ${noun.toLowerCase()}`, next, setNext)}
      {next && <div className="cred-strength"><meter min={0} max={4} low={2} high={3} optimum={4} value={strength.score} aria-label="Password strength" /><span>{strength.label}, {next.length}/{MIN_PASSWORD} minimum</span></div>}
      {field('confirm', `Confirm new ${noun.toLowerCase()}`, confirm, setConfirm)}
      <label className="cred-check"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />Show passwords</label>
      <label className="cred-check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />{acknowledge}</label>
      {message && <p role={message.ok ? 'status' : 'alert'} data-ok={message.ok}>{message.text}</p>}
      {wait > 0 && <p role="status">Too many wrong attempts. Try again in {wait} s.</p>}
      <button type="submit" className="ds-button ds-button--primary" disabled={busy || wait > 0 || !agreed}>{busy ? 'Changing…' : `Change ${noun.toLowerCase()}`}</button>
    </form>
  )
}
