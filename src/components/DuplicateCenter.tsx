import { useState } from 'react'
import '../duplicates.css'

export interface DupFile { id: string; name: string; bytes: number; modified: string; hash?: string | null }
interface Props { groups: DupFile[][]; possibleGroups: DupFile[][]; files: DupFile[]; busy: boolean; onRemove: (id: string) => Promise<void> }

const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB')

export function DuplicateCenter({ groups, possibleGroups, files, busy, onRemove }: Props) {
  const [picked, setPicked] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [working, setWorking] = useState(false)
  const [failed, setFailed] = useState<string[]>([])
  const live = new Set(files.map((f) => f.id))
  const exact = groups.map((g) => g.filter((f) => live.has(f.id))).filter((g) => g.length > 1)
  const possible = possibleGroups.map((g) => g.filter((f) => live.has(f.id))).filter((g) => g.length > 1)
  const savings = exact.reduce((sum, g) => sum + g[0].bytes * (g.length - 1), 0)
  const possibleSavings = possible.reduce((sum, g) => sum + g[0].bytes * (g.length - 1), 0)
  const byName = new Map<string, DupFile[]>()
  for (const f of files) byName.set(f.name.toLowerCase(), [...(byName.get(f.name.toLowerCase()) ?? []), f])
  // Only claim "different content" when sizes or known hashes actually differ.
  const sameName = [...byName.values()].filter((g) => g.length > 1 && (new Set(g.map((f) => f.bytes)).size > 1 || new Set(g.flatMap((f) => (f.hash ? [f.hash] : []))).size > 1))
  // A selection never counts if it would remove every copy in a group.
  const selected = exact.flatMap((g) => (g.every((f) => picked.includes(f.id)) ? [] : g.filter((f) => picked.includes(f.id))))

  async function remove() {
    setWorking(true)
    const errors: string[] = []
    for (const f of selected) {
      try { await onRemove(f.id) } catch (cause) { errors.push(`${f.name}: ${cause instanceof Error ? cause.message : 'could not delete'}`) }
    }
    setFailed(errors); setPicked([]); setConfirming(false); setWorking(false)
  }

  return (
    <div className="dc">
      {exact.length > 0 && <p className="dc-save"><strong>{size(savings)}</strong> can be freed across {exact.length} exact duplicate group(s)</p>}
      {failed.length > 0 && <div className="dc-failed" role="alert"><b>{failed.length} file(s) were not deleted</b><ul>{failed.map((f) => <li key={f}>{f}</li>)}</ul></div>}
      {exact.map((g) => (
        <fieldset key={g[0].id} className="dc-group">
          <legend>Identical content · {size(g[0].bytes)} each</legend>
          {g.map((f) => {
            const checked = picked.includes(f.id)
            const last = !checked && g.filter((x) => !picked.includes(x.id)).length === 1
            return (
              <label key={f.id}>
                <input type="checkbox" checked={checked} disabled={last || working} onChange={() => { setConfirming(false); setPicked(checked ? picked.filter((i) => i !== f.id) : [...picked, f.id]) }} />
                <span>{f.name}<small>{day(f.modified)}</small></span><em>{checked ? 'Remove' : 'Keep'}</em>
              </label>
            )
          })}
        </fieldset>
      ))}
      {possible.length > 0 && (
        <div className="dc-group dc-group--possible">
          <b>Possible duplicates · content not verified</b>
          <p>{size(possibleSavings)} may be freed across {possible.length} group(s), but these entries share only a filename and size. Review them yourself; they are not counted as savings.</p>
          {possible.map((g) => <p key={g[0].id}>{g.map((f) => `${f.name} (${size(f.bytes)}, ${day(f.modified)})`).join(' · ')}</p>)}
        </div>
      )}
      {selected.length > 0 && (
        <div className="dc-bar">
          <span>{confirming ? `Permanently delete ${selected.length} file(s)? This can’t be undone.` : `${selected.length} selected`}</span>
          <button type="button" className="ds-button ds-button--primary" disabled={busy || working} onClick={() => (confirming ? void remove() : setConfirming(true))}>{working ? 'Deleting…' : confirming ? 'Yes, delete' : 'Delete selected'}</button>
          {confirming && <button type="button" className="ds-button ds-button--ghost" onClick={() => setConfirming(false)}>Cancel</button>}
        </div>
      )}
      {sameName.length > 0 && <div className="dc-group"><b>Same name, different content</b><p>Review these yourself. They are not exact copies.</p>{sameName.map((g) => <p key={g[0].id}>{g[0].name}: {g.map((f) => `${size(f.bytes)}, ${day(f.modified)}`).join(' · ')}</p>)}</div>}
    </div>
  )
}
