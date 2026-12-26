import { useState, type FormEvent } from 'react'
import { Plus, Tag, Trash2 } from 'lucide-react'
import {
  MAX_CUSTOM_KEYWORDS,
  MAX_KEYWORD_LENGTH,
  normalizeCustomKeywords,
} from '../../lib/search/keywords.ts'
import { normalizeSearchText } from '../../lib/search/normalize.ts'
import { Modal } from '../Modal.tsx'
import './search.css'

export interface KeywordDialogProps {
  itemName: string
  initialKeywords: readonly string[]
  onSave: (keywords: string[]) => Promise<void>
  onClose: () => void
}

/**
 * Accessible add/edit/remove dialog for per-file custom search keywords.
 * Values are normalized and deduplicated before being saved into encrypted
 * metadata by the caller.
 */
export function KeywordDialog({ itemName, initialKeywords, onSave, onClose }: KeywordDialogProps) {
  const [drafts, setDrafts] = useState<string[]>(() =>
    initialKeywords.length > 0 ? [...initialKeywords] : [''],
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function updateDraft(index: number, value: string) {
    setDrafts((current) => current.map((draft, draftIndex) => draftIndex === index ? value : draft))
  }

  function removeDraft(index: number) {
    setDrafts((current) => current.filter((_, draftIndex) => draftIndex !== index))
  }

  function addDraft() {
    setError('')
    if (drafts.length >= MAX_CUSTOM_KEYWORDS) {
      setError(`A file can have up to ${MAX_CUSTOM_KEYWORDS} custom keywords.`)
      return
    }
    setDrafts((current) => [...current, ''])
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    for (const draft of drafts) {
      const trimmed = draft.trim()
      if (!trimmed) continue
      if (trimmed.length > MAX_KEYWORD_LENGTH) {
        setError(`Each keyword can be up to ${MAX_KEYWORD_LENGTH} characters.`)
        return
      }
      if (!normalizeSearchText(trimmed)) {
        setError('Each keyword needs at least one letter or number.')
        return
      }
    }
    const keywords = normalizeCustomKeywords(drafts)
    if (keywords.length > MAX_CUSTOM_KEYWORDS) {
      setError(`A file can have up to ${MAX_CUSTOM_KEYWORDS} custom keywords.`)
      return
    }
    setBusy(true)
    try {
      await onSave(keywords)
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save custom keywords.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal labelledBy="keyword-dialog-title" onClose={busy ? undefined : onClose} className="keyword-dialog">
      <form onSubmit={(event) => void submit(event)}>
        <div className="dialog-title-row">
          <div>
            <div className="keyword-dialog-eyebrow">CUSTOM SEARCH KEYWORDS</div>
            <h2 id="keyword-dialog-title">Aliases for {itemName}</h2>
          </div>
          <span className="keyword-dialog-icon" aria-hidden="true"><Tag size={18} /></span>
        </div>
        <p className="dialog-copy">
          Add names people might search for, in English or Bengali. Keywords are saved only inside this
          item&apos;s encrypted metadata, survive rename, move and encrypted backups, and are never sent as plaintext.
        </p>
        <div className="keyword-dialog-list">
          {drafts.length === 0 && <p className="keyword-dialog-empty">No custom keywords yet. Add one below.</p>}
          {drafts.map((draft, index) => (
            <div className="keyword-dialog-row" key={index}>
              <label className="sr-only" htmlFor={`keyword-${index}`}>Keyword {index + 1}</label>
              <input
                id={`keyword-${index}`}
                className="dialog-input"
                value={draft}
                onChange={(event) => updateDraft(index, event.target.value)}
                placeholder={index % 2 === 0 ? 'e.g. NID, passport, জন্ম সনদ' : 'e.g. resume, ব্যাংক স্টেটমেন্ট'}
                maxLength={MAX_KEYWORD_LENGTH + 16}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
              <button
                type="button"
                className="keyword-dialog-remove"
                onClick={() => removeDraft(index)}
                disabled={busy}
                aria-label={`Remove keyword ${index + 1}${draft.trim() ? `: ${draft.trim()}` : ''}`}
                title="Remove keyword"
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
        <p className="password-hint keyword-dialog-hint">
          <Tag size={14} /> Up to {MAX_CUSTOM_KEYWORDS} keywords, each up to {MAX_KEYWORD_LENGTH} characters.
          Duplicates and punctuation-only entries are ignored when saving.
        </p>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <div className="dialog-actions keyword-dialog-actions">
          <button type="button" className="button-secondary" onClick={addDraft} disabled={busy || drafts.length >= MAX_CUSTOM_KEYWORDS}>
            <Plus size={15} />Add keyword
          </button>
          <span className="keyword-dialog-spacer" />
          <button type="button" className="button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="button-primary" disabled={busy}>{busy ? 'Encrypting…' : 'Save keywords'}</button>
        </div>
      </form>
    </Modal>
  )
}
