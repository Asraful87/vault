import type { PreviewRequest } from './previewRequest.ts'
import { isPreviewAbort } from './previewReader.ts'
import { loadPreviewContent, type LoadedPreview } from './previewLoader.ts'
import { createPreviewSession, type ObjectUrlApi, type PreviewSession } from './previewSession.ts'

export interface PreviewRunHandlers {
  onProgress?: (completed: number, total: number) => void
  onReady?: (loaded: LoadedPreview) => void
  onError?: (message: string) => void
  /** Injectable for tests; production uses the browser URL APIs. */
  urlApi?: ObjectUrlApi
}

export interface PreviewRun {
  readonly request: PreviewRequest
  readonly session: PreviewSession
  /** Resolves once loading settles (including cancellation); never rejects. */
  readonly done: Promise<void>
  readonly closed: boolean
  /** Aborts loading and revokes every object URL. Idempotent. */
  close(): void
}

/**
 * Runs one bounded preview load tied to its own session.
 *
 * Handlers are never invoked after `close()`: late asynchronous results from a
 * previous file cannot overwrite the current preview or reopen a closed one.
 * Object URLs are created through the session registry so closing revokes all
 * of them, including on errors and unmount.
 */
export function startPreviewRun(request: PreviewRequest, handlers: PreviewRunHandlers = {}): PreviewRun {
  const session = createPreviewSession({ urlApi: handlers.urlApi })
  let isClosed = false

  const close = (): void => {
    if (isClosed) return
    isClosed = true
    session.close()
  }

  const done = loadPreviewContent(
    request.reader,
    { name: request.name, type: request.type, sizeBytes: request.sizeBytes },
    {
      signal: session.signal,
      onProgress: (completed, total) => {
        if (isClosed || session.signal.aborted) return
        handlers.onProgress?.(completed, total)
      },
      createObjectUrl: (blob) => session.objectUrls.create(blob),
    },
  ).then((loaded) => {
    if (isClosed || session.signal.aborted) {
      close()
      return
    }
    handlers.onReady?.(loaded)
  }).catch((cause: unknown) => {
    const cancelled = isClosed || session.signal.aborted || isPreviewAbort(cause)
    close()
    if (cancelled) return
    handlers.onError?.(cause instanceof Error ? cause.message : 'Could not decrypt this file for preview.')
  })

  return {
    request,
    session,
    done,
    get closed() {
      return isClosed || session.closed
    },
    close,
  }
}

/**
 * Tracks the currently attached preview session for a vault screen so lock,
 * sign-out, unmount, or file switching can close it immediately.
 */
export class PreviewSessionHandle {
  private current: PreviewSession | null = null

  get active(): PreviewSession | null {
    return this.current
  }

  /** Closes any previously attached session before tracking the new one. */
  attach(session: PreviewSession): void {
    if (this.current === session) return
    const previous = this.current
    this.current = session
    previous?.close()
  }

  /** Clears tracking only when the ended session is still the active one. */
  detach(session: PreviewSession): void {
    if (this.current === session) this.current = null
  }

  /** Closes and clears the active session synchronously. Idempotent. */
  close(): void {
    const active = this.current
    this.current = null
    active?.close()
  }
}
