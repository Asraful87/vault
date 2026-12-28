import { useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { parseDates, daysLeft, type DateKind, type FoundDate } from '../lib/expiryDates'
import '../expiry.css'

export interface ExpiryEntry { id: string; name: string; expiryDate: string | null }
interface Props { entries: ExpiryEntry[]; compact?: boolean; onOpen?: () => void; onSave: (id: string, date: string | null) => void }

const STAGES = [
  { key: 'expired', label: 'Expired', max: -1 },
  { key: 'd1', label: 'Today or tomorrow', max: 1 },
  { key: 'd7', label: 'Within 7 days', max: 7 },
  { key: 'd15', label: 'Within 15 days', max: 15 },
  { key: 'd30', label: 'Within 30 days', max: 30 },
  { key: 'later', label: 'Later', max: Infinity },
]
const pretty = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const due = (n: number) => (n < 0 ? `${-n}d overdue` : n === 0 ? 'Today' : `${n}d left`)

export function ExpiryCenter({ entries, compact, onOpen, onSave }: Props) {
  const [target, setTarget] = useState('')
  const [manual, setManual] = useState('')
  const [text, setText] = useState('')
  const [found, setFound] = useState<FoundDate[]>([])
  const dated = entries.flatMap((e) => (e.expiryDate ? [{ ...e, date: e.expiryDate, left: daysLeft(e.expiryDate) }] : [])).sort((a, b) => a.left - b.left)
  const groups = STAGES.map((s, i) => ({ ...s, rows: dated.filter((d) => d.left <= s.max && (i === 0 || d.left > STAGES[i - 1].max)) }))

  const summary = (
    <div className="xp-stages">
      {groups.slice(0, 5).map((g) => (
        <button type="button" key={g.key} className={`xp-stage xp-${g.key}`} onClick={onOpen}>
          <strong>{g.rows.length}</strong><span>{g.label}</span>
        </button>
      ))}
    </div>
  )
  if (compact) return <section className="xp" aria-label="Expiry summary"><h2>Expiring documents</h2>{summary}</section>

  const chosen = found.filter((f) => f.kind === 'expiry')
  const ready = !!target && found.every((f) => f.kind) && chosen.length === 1
  const save = (date: string) => { onSave(target, date); setManual(''); setText(''); setFound([]) }

  return (
    <section className="xp" aria-labelledby="xp-title">
      <header><CalendarClock size={28} /><div><h1 id="xp-title">Smart Expiry</h1><p>Reminders at 30, 15, 7 and 1 day. Nothing is saved until you confirm it.</p></div></header>
      {summary}
      <div className="xp-cols">
        <div className="xp-panel">
          <h2>Add an expiry date</h2>
          <label>Document<select className="ds-select" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Choose a file</option>{entries.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
          <label>Expiry date<input className="ds-input" type="date" value={manual} onChange={(e) => setManual(e.target.value)} /></label>
          <button type="button" className="ds-button ds-button--primary" disabled={!target || !manual} onClick={() => save(manual)}>Save date</button>
          <h2>Or find dates in text</h2>
          <label>Paste the document’s text<textarea className="ds-textarea" rows={4} value={text} onChange={(e) => { setText(e.target.value); setFound(parseDates(e.target.value)) }} /></label>
          {text && found.length === 0 && <p role="status">No full dates found. Enter the date above.</p>}
          {found.map((f, i) => (
            <label key={`${f.raw}-${i}`} className="xp-found">
              <span><b>{pretty(f.iso)}</b><small>“{f.context}”{f.ambiguous ? ' · Read as day/month. Check the document.' : ''}</small></span>
              <select className="ds-select" value={f.kind} onChange={(e) => setFound(found.map((x, j) => (j === i ? { ...x, kind: e.target.value as DateKind } : x)))}>
                <option value="">What is this date?</option><option value="dob">Date of birth</option><option value="issue">Issue date</option><option value="expiry">Expiry date</option><option value="other">Something else</option>
              </select>
            </label>
          ))}
          {chosen.length === 1 && daysLeft(chosen[0].iso) < -365 && <p className="xp-warn" role="alert">That expiry is over a year old. Make sure it isn’t a birth or issue date.</p>}
          {found.length > 0 && <button type="button" className="ds-button ds-button--primary" disabled={!ready} onClick={() => save(chosen[0].iso)}>Confirm expiry date</button>}
        </div>
        <div className="xp-panel">
          {dated.length === 0 && <p>No expiry dates yet. Add one to start getting reminders.</p>}
          {groups.filter((g) => g.rows.length).map((g) => (
            <div key={g.key}>
              <h2>{g.label}</h2>
              {g.rows.map((r) => (
                <div className={`xp-row xp-${g.key}`} key={r.id}>
                  <span><b>{r.name}</b><small>{pretty(r.date)}</small></span><em>{due(r.left)}</em>
                  <button type="button" className="ds-button ds-button--ghost" onClick={() => onSave(r.id, null)} aria-label={`Remove expiry date for ${r.name}`}>Remove</button>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
