import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Download, File as FileIcon, X } from 'lucide-react'
import {
  classifyPreview,
  previewKindLabel,
  type PreviewClassification,
} from '../../lib/filePreview.ts'
import { formatBytes, formatDateTime } from '../../lib/format.ts'
import { startPreviewRun, type PreviewSessionHandle } from '../../lib/previewFlow.ts'
import type { PreviewRequest } from '../../lib/previewRequest.ts'
import type { LoadedPreview } from '../../lib/previewLoader.ts'
import { FileTypeIcon } from '../FileTypeIcon.tsx'
import { ImageViewer } from './ImageViewer.tsx'
import { AudioPlayer, VideoPlayer } from './MediaPlayers.tsx'
import { DocxView, MarkdownView, PptxView, XlsxView } from './DocumentViews.tsx'
import { CsvView, JsonView, TextView } from './TextViews.tsx'

export type { PreviewRequest } from '../../lib/previewRequest.ts'

interface DialogStateBase {
  request: PreviewRequest
  run: number
}

type DialogState = DialogStateBase & (
  | { status: 'loading'; completed: number; total: number }
  | { status: 'ready'; loaded: LoadedPreview }
  | { status: 'error'; message: string }
)

function loadingState(request: PreviewRequest, run: number): DialogState {
  return { request, run, status: 'loading', completed: 0, total: request.sizeBytes }
}

function truncationLabel(classification: PreviewClassification): string {
  if (classification.prefixOnly) return `Showing the first ${formatBytes(classification.limitBytes ?? 0)} of this file.`
  return 'This preview is bounded for browser responsiveness.'
}

/**
 * Universal encrypted file preview dialog.
 * Decryption happens in this effect only, is bound to a preview session, and
 * every object URL is revoked through that session on close, unmount, abort,
 * lock, sign-out, file switch, or error. Decrypted bytes are never persisted.
 */
export function PreviewDialog({
  request,
  onClose,
  onDownload,
  sessionHandle,
}: {
  request: PreviewRequest
  onClose: () => void
  onDownload?: () => void
  /** Optional parent-owned handle so locking/sign-out can close synchronously. */
  sessionHandle?: PreviewSessionHandle
}) {
  const [rawState, setRawState] = useState<DialogState>(() => loadingState(request, 0))
  const runRef = useRef(0)
  const titleRef = useRef<HTMLHeadingElement>(null)

  // If a parent swaps the request without remounting, show loading immediately
  // instead of stale decrypted content from the previous file.
  const state: DialogState = rawState.request === request
    ? rawState
    : loadingState(request, rawState.run)

  useEffect(() => {
    runRef.current += 1
    const run = runRef.current
    const activeRequest = request
    const previewRun = startPreviewRun(activeRequest, {
      onProgress: (completed, total) => {
        setRawState({ request: activeRequest, run, status: 'loading', completed, total })
      },
      onReady: (loaded) => {
        setRawState({ request: activeRequest, run, status: 'ready', loaded })
      },
      onError: (message) => {
        setRawState({ request: activeRequest, run, status: 'error', message })
      },
    })
    sessionHandle?.attach(previewRun.session)

    return () => {
      previewRun.close()
      sessionHandle?.detach(previewRun.session)
    }
  }, [request, sessionHandle])

  useEffect(() => {
    titleRef.current?.focus()
  }, [request.id])

  const classification = classifyPreview(request.name, request.type)
  const percent = state.status === 'loading' && state.total > 0
    ? Math.min(100, Math.round((state.completed / state.total) * 100))
    : null

  return (
    <>
      <div className="dialog-title-row preview-title-row pv-header">
        <FileTypeIcon name={request.name} type={request.type} size={20} className="pv-file-badge" />
        <div className="preview-heading pv-heading">
          <span className="pv-eyebrow">{previewKindLabel(classification.kind)} preview</span>
          <h2 id="file-preview-title" ref={titleRef} tabIndex={-1}>{request.name}</h2>
          <p>
            {classification.label} · {formatBytes(request.sizeBytes)}
            {request.modified ? ` · ${formatDateTime(request.modified)}` : ''}
          </p>
        </div>
        <button type="button" className="dialog-close pv-close" onClick={onClose} aria-label="Close preview"><X size={18} /></button>
      </div>

      <div className={`pv-body pv-body-${state.status}`} aria-busy={state.status === 'loading'}>
        {state.status === 'loading' && (
          <div className="pv-loading" role="status" aria-live="polite">
            <span className="pv-spinner" aria-hidden="true" />
            <strong>{classification.prefixOnly ? 'Decrypting the first chunk…' : 'Decrypting for preview…'}</strong>
            <span>Encrypted chunks are decrypted locally in this browser. Nothing is uploaded.</span>
            {percent !== null && (
              <div className="pv-progress">
                <div className="pv-progress-track"><span style={{ width: `${percent}%` }} /></div>
                <span>{percent}% · {formatBytes(state.completed)} of {formatBytes(state.total)}</span>
              </div>
            )}
          </div>
        )}

        {state.status === 'error' && (
          <div className="pv-fallback" role="alert">
            <span className="pv-fallback-icon"><AlertTriangle size={24} /></span>
            <strong>Preview unavailable</strong>
            <p>{state.message}</p>
            <p className="pv-fallback-hint">The file remains encrypted. You can still download it and open it in a compatible app.</p>
          </div>
        )}

        {state.status === 'ready' && (
          <ReadyPreview key={`${request.id}-${state.run}`} loaded={state.loaded} name={request.name} />
        )}
      </div>

      <div className="dialog-actions preview-actions pv-footer">
        <span className="pv-privacy-note">Decrypted in memory only · Object URLs are revoked when closed</span>
        <div className="pv-footer-buttons">
          <button type="button" className="button-secondary" onClick={onClose}>Close</button>
          {onDownload && (
            <button type="button" className="button-primary" onClick={onDownload}>
              <Download size={15} />Download file
            </button>
          )}
        </div>
      </div>
    </>
  )
}

function ReadyPreview({ loaded, name }: { loaded: LoadedPreview; name: string }) {
  const { content, classification, totalBytes } = loaded

  if (content.kind === 'unsupported') {
    return (
      <div className="pv-fallback">
        <span className="pv-fallback-icon"><FileIcon size={24} /></span>
        <strong>No in-app preview for this format</strong>
        <p>{content.reason}</p>
        {content.detail && <p className="pv-fallback-hint">{content.detail}</p>}
        <p className="pv-fallback-hint">{classification.label} · {formatBytes(totalBytes)}. Download the file to open it in a compatible app.</p>
      </div>
    )
  }

  const partial = 'truncated' in content && content.truncated

  return (
    <div className={`pv-ready pv-ready-${content.kind}`}>
      {partial && (
        <div className="pv-partial-note" role="status">
          <AlertTriangle size={14} />
          <span>
            {truncationLabel(classification)} {formatBytes(totalBytes)} total
            {content.kind === 'docx' || content.kind === 'xlsx' || content.kind === 'pptx' ? ' · Some sections are omitted.' : '.'}
          </span>
        </div>
      )}
      {content.kind === 'image' && <ImageViewer url={content.url} name={name} />}
      {content.kind === 'video' && <VideoPlayer url={content.url} name={name} mime={content.mime} />}
      {content.kind === 'audio' && <AudioPlayer url={content.url} name={name} mime={content.mime} />}
      {content.kind === 'pdf' && (
        <div className="pv-pdf">
          <iframe className="pv-pdf-frame" src={content.url} title="PDF document preview" />
          <p className="pv-hint">Rendered by your browser’s built-in PDF viewer from a memory-only Blob URL. Password-protected or damaged PDFs may not display.</p>
        </div>
      )}
      {content.kind === 'text' && <TextView text={content.text} />}
      {content.kind === 'json' && <JsonView text={content.text} />}
      {content.kind === 'csv' && <CsvView text={content.text} />}
      {content.kind === 'markdown' && <MarkdownView text={content.text} />}
      {content.kind === 'docx' && <DocxView docx={content.docx} />}
      {content.kind === 'xlsx' && <XlsxView xlsx={content.xlsx} />}
      {content.kind === 'pptx' && <PptxView pptx={content.pptx} />}
    </div>
  )
}
