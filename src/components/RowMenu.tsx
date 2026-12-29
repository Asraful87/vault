import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, Eye, KeyRound, Pencil, Pin, Star, Tag, Trash2, X } from 'lucide-react'

interface Props {
  name: string
  tags: string[]
  pinned: boolean
  starred: boolean
  busy: boolean
  deleteLabel: string
  downloadLabel: string
  onClose: () => void
  onPreview?: () => void
  onDownload?: () => void
  onPin: () => void
  onStar: () => void
  onTag: (tag: string) => void
  onRename: (name: string) => void
  onKeywords: () => void
  onDelete: () => void
}

export function RowMenu(props: Props) {
  const [form, setForm] = useState<'' | 'tag' | 'rename'>('')
  const [draft, setDraft] = useState('')
  const run = (action: () => void) => () => { props.onClose(); action() }
  const open = (next: 'tag' | 'rename') => () => { setForm(next); setDraft(next === 'rename' ? props.name : '') }
  // Portal: the list's blur/transform would otherwise trap the fixed sheet inside it.
  return createPortal(
    <>
      <button type="button" className="cv-scrim cloud-row-more" aria-label="Close menu" onClick={props.onClose} />
      <div className="cloud-row-menu" role="menu" aria-label={`Actions for ${props.name}`} onKeyDown={(event) => { if (event.key === 'Escape') props.onClose() }}>
        <div className="cv-menu-title"><strong>{props.name}</strong><button type="button" aria-label="Close" onClick={props.onClose}><X size={16} /></button></div>
        {form ? (
          <form className="cv-menu-form" onSubmit={(event) => { event.preventDefault(); const value = draft.trim(); if (value) run(() => (form === 'tag' ? props.onTag(value) : props.onRename(value)))() }}>
            <input className="ds-input" autoFocus value={draft} maxLength={form === 'tag' ? 32 : 255} placeholder={form === 'tag' ? 'Tag name' : 'New name'} aria-label={form === 'tag' ? 'Tag name' : 'New name'} onChange={(event) => setDraft(event.target.value)} />
            <button type="submit" className="ds-button ds-button--secondary">Save</button>
          </form>
        ) : (
          <>
            {props.onPreview && <button type="button" role="menuitem" onClick={run(props.onPreview)}><Eye size={17} />Preview</button>}
            {props.onDownload && <button type="button" role="menuitem" disabled={props.busy} onClick={run(props.onDownload)}><Download size={17} />{props.downloadLabel}</button>}
            <button type="button" role="menuitem" disabled={props.busy} onClick={run(props.onStar)}><Star size={17} />{props.starred ? 'Remove from favorites' : 'Add to favorites'}</button>
            <button type="button" role="menuitem" disabled={props.busy} onClick={run(props.onPin)}><Pin size={17} />{props.pinned ? 'Unpin' : 'Pin'}</button>
            <button type="button" role="menuitem" onClick={open('tag')}><Tag size={17} />Add tag</button>
            {props.tags.map((tag) => <button key={tag} type="button" role="menuitem" onClick={run(() => props.onTag(tag))}><X size={17} />Remove tag “{tag}”</button>)}
            <button type="button" role="menuitem" onClick={open('rename')}><Pencil size={17} />Rename</button>
            <button type="button" role="menuitem" onClick={run(props.onKeywords)}><KeyRound size={17} />Search keywords</button>
            <button type="button" role="menuitem" className="danger" disabled={props.busy} onClick={run(props.onDelete)}><Trash2 size={17} />{props.deleteLabel}</button>
          </>
        )}
      </div>
    </>,
    document.querySelector('.cloud-workspace') ?? document.body,
  )
}
