import { useState } from 'react'
import { archivedAt, outsideRetention, seriesOf, type Versioned } from '../lib/versions'
import '../versions.css'

interface Props<T> {
  current: T[]; previous: T[]; busy: boolean
  onUpload: (item: T, file: File) => void
  onRestore: (current: T, version: T) => void
  onDelete: (versions: T[]) => void
  onPreview: (item: T) => void
  onDownload: (item: T) => void
}
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
const stored = (key: string) => { try { return Number(localStorage.getItem(key)) || 0 } catch { return 0 } }

export function VersionCenter<T extends Versioned>({ current, previous, busy, onUpload, onRestore, onDelete, onPreview, onDownload }: Props<T>) {
  const [selected, setSelected] = useState('')
  const [keepLast, setKeepLast] = useState(() => stored('cloud-keep-last'))
  const [maxDays, setMaxDays] = useState(() => stored('cloud-keep-days'))
  const [pending, setPending] = useState<{ label: string; run: () => void } | null>(null)
  const file = current.find((i) => i.record.id === selected) ?? current[0]
  if (!file) return <section className="vh"><h1>Version history</h1><p>Upload a file first. Its versions will appear here.</p></section>
  const versions = previous.filter((i) => seriesOf(i) === seriesOf(file)).sort((a, b) => (archivedAt(b) ?? '').localeCompare(archivedAt(a) ?? ''))
  const extra = outsideRetention(versions, keepLast, maxDays)
  const rule = (key: string, value: number, set: (n: number) => void) => { set(value); setPending(null); void key }

  return (
    <section className="vh">
      <header><h1>Version history</h1><p>Every previous version stays encrypted. Restoring keeps the current one too.</p></header>
      <div className="vh-bar">
        <select className="ds-select" aria-label="File" value={file.record.id} onChange={(e) => { setSelected(e.target.value); setPending(null) }}>{current.map((i) => <option key={i.record.id} value={i.record.id}>{i.metadata.name}</option>)}</select>
        <label className="ds-button ds-button--primary">Upload new version<input type="file" hidden disabled={busy} onChange={(e) => { const next = e.target.files?.[0]; e.target.value = ''; if (next) { setSelected(''); onUpload(file, next) } }} /></label>
      </div>
      <ol className="vh-line">
        {[file, ...versions].map((item, index) => (
          <li key={item.record.id} className={index === 0 ? 'vh-now' : ''}>
            <div><b>{index === 0 ? 'Current version' : `Version ${versions.length - index + 1}`}</b><span>{item.metadata.name}</span><small>{when(archivedAt(item) ?? item.metadata.modified)}</small></div>
            <button type="button" className="ds-button ds-button--ghost" onClick={() => onPreview(item)}>Preview</button>
            <button type="button" className="ds-button ds-button--ghost" onClick={() => onDownload(item)}>Download</button>
            {index > 0 && <button type="button" className="ds-button ds-button--secondary" disabled={busy} onClick={() => onRestore(file, item)}>Restore</button>}
            {index > 0 && <button type="button" className="ds-button ds-button--ghost" disabled={busy} onClick={() => setPending({ label: `Permanently delete the version from ${when(archivedAt(item) ?? item.metadata.modified)}?`, run: () => onDelete([item]) })}>Delete</button>}
          </li>
        ))}
      </ol>
      {versions.length === 0 && <p>No previous versions yet.</p>}
      <div className="vh-bar">
        <label>Keep last<select className="ds-select" value={keepLast} onChange={(e) => rule('cloud-keep-last', Number(e.target.value), setKeepLast)}><option value={0}>All</option><option value={3}>3</option><option value={5}>5</option><option value={10}>10</option></select></label>
        <label>Remove older than<select className="ds-select" value={maxDays} onChange={(e) => rule('cloud-keep-days', Number(e.target.value), setMaxDays)}><option value={0}>Never</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option></select></label>
        <button type="button" className="ds-button ds-button--secondary" disabled={busy || extra.length === 0} onClick={() => setPending({ label: `Permanently delete ${extra.length} old version(s) of this file?`, run: () => onDelete(extra) })}>Clean up {extra.length}</button>
      </div>
      {pending && <div className="vh-bar vh-confirm" role="alert"><span>{pending.label} This can’t be undone.</span><button type="button" className="ds-button ds-button--primary" disabled={busy} onClick={() => { pending.run(); setPending(null) }}>Delete</button><button type="button" className="ds-button ds-button--ghost" onClick={() => setPending(null)}>Cancel</button></div>}
    </section>
  )
}
