export type PreviewChunk = Uint8Array | ArrayBuffer

export interface PreviewPrefix {
  bytes: Uint8Array
  truncated: boolean
}

export type PreviewProgress = (completed: number, total: number) => void

export interface PreviewReader {
  /** Plaintext size in bytes. May be 0 when only ciphertext metadata is available. */
  readonly totalBytes: number
  readPrefix(maxBytes: number, signal?: AbortSignal): Promise<PreviewPrefix>
  readAll(maxBytes: number, onProgress?: PreviewProgress, signal?: AbortSignal): Promise<Uint8Array>
  readBlob(maxBytes: number, mime: string, onProgress?: PreviewProgress, signal?: AbortSignal): Promise<Blob>
}

export class PreviewLimitError extends Error {
  readonly maxBytes: number

  constructor(maxBytes: number) {
    super(`Preview exceeds the ${maxBytes} byte memory limit`)
    this.name = 'PreviewLimitError'
    this.maxBytes = maxBytes
  }
}

export function throwIfPreviewAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Preview cancelled', 'AbortError')
}

export function isPreviewAbort(cause: unknown): boolean {
  return cause instanceof DOMException && cause.name === 'AbortError'
}

function toBytes(chunk: PreviewChunk): Uint8Array {
  return chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
}

async function closeIterator(iterator: AsyncIterator<PreviewChunk>): Promise<void> {
  try {
    await iterator.return?.()
  } catch {
    // Closing a cancelled reader must not mask the cancellation itself.
  }
}

/**
 * Builds a bounded reader over an encrypted file's plaintext chunk stream.
 * Chunks are decrypted lazily by `openChunks` and never persisted.
 */
export function createChunkReader(
  totalBytes: number,
  openChunks: (signal?: AbortSignal) => AsyncIterable<PreviewChunk>,
): PreviewReader {
  const safeTotal = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0

  async function readPrefix(maxBytes: number, signal?: AbortSignal): Promise<PreviewPrefix> {
    const limit = Math.max(0, Math.floor(maxBytes))
    throwIfPreviewAborted(signal)
    const parts: Uint8Array[] = []
    let collected = 0
    let clipped = false
    const iterator = openChunks(signal)[Symbol.asyncIterator]()
    try {
      while (collected < limit) {
        throwIfPreviewAborted(signal)
        const next = await iterator.next()
        if (next.done) break
        const chunk = toBytes(next.value)
        const remaining = limit - collected
        if (chunk.byteLength > remaining) {
          parts.push(chunk.subarray(0, remaining))
          collected += remaining
          clipped = true
          break
        }
        parts.push(chunk)
        collected += chunk.byteLength
      }
    } finally {
      await closeIterator(iterator)
    }
    const output = new Uint8Array(collected)
    let offset = 0
    for (const part of parts) {
      output.set(part, offset)
      offset += part.byteLength
    }
    return {
      bytes: output,
      truncated: clipped || safeTotal > collected,
    }
  }

  async function readParts(
    maxBytes: number,
    onProgress: PreviewProgress | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array[]> {
    const limit = Math.max(0, Math.floor(maxBytes))
    if (safeTotal > limit) throw new PreviewLimitError(limit)
    throwIfPreviewAborted(signal)
    const parts: Uint8Array[] = []
    let collected = 0
    const iterator = openChunks(signal)[Symbol.asyncIterator]()
    try {
      onProgress?.(0, safeTotal)
      for (;;) {
        throwIfPreviewAborted(signal)
        const next = await iterator.next()
        if (next.done) break
        const chunk = toBytes(next.value)
        if (collected + chunk.byteLength > limit) throw new PreviewLimitError(limit)
        // Retain an owned copy so generator scratch buffers can be released.
        parts.push(chunk.slice())
        collected += chunk.byteLength
        onProgress?.(collected, safeTotal || collected)
      }
    } finally {
      await closeIterator(iterator)
    }
    return parts
  }

  async function readAll(
    maxBytes: number,
    onProgress?: PreviewProgress,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const parts = await readParts(maxBytes, onProgress, signal)
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
    const output = new Uint8Array(total)
    let offset = 0
    for (const part of parts) {
      output.set(part, offset)
      offset += part.byteLength
    }
    return output
  }

  async function readBlob(
    maxBytes: number,
    mime: string,
    onProgress?: PreviewProgress,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const parts = await readParts(maxBytes, onProgress, signal)
    throwIfPreviewAborted(signal)
    return new Blob(parts as BlobPart[], { type: mime })
  }

  return { totalBytes: safeTotal, readPrefix, readAll, readBlob }
}
