import { useMemo } from 'react'
import { AlertTriangle } from 'lucide-react'
import { formatJsonPreview, parseCsvPreview } from '../../lib/textFormats.ts'

const MAX_RENDERED_TEXT = 300_000

export function TextView({ text }: { text: string }) {
  const clipped = text.length > MAX_RENDERED_TEXT
  const shown = clipped ? text.slice(0, MAX_RENDERED_TEXT) : text
  return (
    <div className="pv-text-wrap">
      <pre className="pv-code pv-text-preview" tabIndex={0} aria-label="File text content"><code>{shown}</code></pre>
      {clipped && <p className="pv-truncated-note">Preview rendering was capped at {MAX_RENDERED_TEXT.toLocaleString()} characters for responsiveness.</p>}
    </div>
  )
}

export function JsonView({ text }: { text: string }) {
  const result = useMemo(() => formatJsonPreview(text), [text])
  const clipped = result.formatted.length > MAX_RENDERED_TEXT
  const shown = clipped ? result.formatted.slice(0, MAX_RENDERED_TEXT) : result.formatted
  return (
    <div className="pv-text-wrap">
      {!result.valid && (
        <div className="pv-warning" role="status">
          <AlertTriangle size={16} />
          <span>This file is not valid JSON. Showing the raw text instead.</span>
        </div>
      )}
      <pre className="pv-code pv-json-preview" tabIndex={0} aria-label="Formatted JSON content"><code>{shown}</code></pre>
      {clipped && <p className="pv-truncated-note">Preview rendering was capped at {MAX_RENDERED_TEXT.toLocaleString()} characters for responsiveness.</p>}
    </div>
  )
}

export function CsvView({ text }: { text: string }) {
  const parsed = useMemo(() => parseCsvPreview(text), [text])
  if (parsed.rows.length === 0) {
    return <p className="pv-empty-note">This delimited file has no data rows to display.</p>
  }
  const columns = parsed.rows.reduce((max, row) => Math.max(max, row.length), 0)
  return (
    <div className="pv-csv">
      <div className="pv-table-scroll pv-csv-scroll">
        <table className="pv-table pv-csv-table">
          <thead>
            <tr>
              <th className="pv-corner" aria-hidden="true" />
              {Array.from({ length: columns }, (_, column) => <th key={column} scope="col">Column {column + 1}</th>)}
            </tr>
          </thead>
          <tbody>
            {parsed.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <th scope="row">{rowIndex + 1}</th>
                {Array.from({ length: columns }, (_, column) => <td key={column}>{row[column] ?? ''}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="pv-hint">
        Delimiter: {parsed.delimiter === '\t' ? 'tab' : 'comma'} · Showing {parsed.rows.length} rows{parsed.truncated ? ' (preview truncated at 200 rows or 40 columns)' : ''}
      </p>
    </div>
  )
}
