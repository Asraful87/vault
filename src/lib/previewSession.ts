export interface ObjectUrlApi {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
}

const defaultUrlApi: ObjectUrlApi = {
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
}

/**
 * Tracks every preview object URL so decrypted content can be revoked on
 * close, replacement, lock, sign-out, abort, or unmount.
 */
export class ObjectUrlRegistry {
  private readonly urls = new Set<string>()
  private readonly api: ObjectUrlApi

  constructor(api: ObjectUrlApi = defaultUrlApi) {
    this.api = api
  }

  get size(): number {
    return this.urls.size
  }

  has(url: string): boolean {
    return this.urls.has(url)
  }

  create(blob: Blob): string {
    const url = this.api.createObjectURL(blob)
    this.urls.add(url)
    return url
  }

  add(url: string): void {
    this.urls.add(url)
  }

  revoke(url: string): void {
    if (!this.urls.delete(url)) return
    this.api.revokeObjectURL(url)
  }

  revokeAll(): void {
    for (const url of this.urls) this.api.revokeObjectURL(url)
    this.urls.clear()
  }
}

export interface PreviewSession {
  readonly signal: AbortSignal
  readonly objectUrls: ObjectUrlRegistry
  readonly closed: boolean
  /** Aborts in-flight loading and revokes every object URL. Idempotent. */
  close(): void
}

export function createPreviewSession(options: { urlApi?: ObjectUrlApi; controller?: AbortController } = {}): PreviewSession {
  const controller = options.controller ?? new AbortController()
  const objectUrls = new ObjectUrlRegistry(options.urlApi)
  let closed = false
  return {
    signal: controller.signal,
    objectUrls,
    get closed() {
      return closed
    },
    close() {
      if (closed) return
      closed = true
      controller.abort()
      objectUrls.revokeAll()
    },
  }
}
