import {
  ZipWriter,
  createAbortError,
  isAbortError,
  throwIfAborted,
  type ZipSink,
} from './zipWriter.ts'

export interface FolderArchiveItem {
  id: string
  kind: 'file' | 'folder'
  name: string
  parentId?: string
  size?: number
  modified?: string
  trashed?: boolean
  /** Set when an otherwise-visible item cannot be downloaded (for example, a pending deletion). */
  unavailable?: string
}

export interface FolderArchiveEntry {
  kind: 'file' | 'folder'
  path: string
  itemId: string
  name: string
  size: number
  modified?: string
  item: FolderArchiveItem
}

export interface FolderArchiveSkip {
  itemId: string
  name: string
  reason: string
}

export interface FolderArchivePlan {
  rootId: string
  rootName: string
  entries: FolderArchiveEntry[]
  files: FolderArchiveEntry[]
  skipped: FolderArchiveSkip[]
  excludedTrashed: number
  totalBytes: number
  fileCount: number
  folderCount: number
}

export interface FolderZipProgress {
  folderName: string
  currentPath: string
  filesDone: number
  filesTotal: number
  bytesDone: number
  bytesTotal: number
}

export interface FolderZipOutcomeDescription {
  message: string
  partial: boolean
}

export interface FolderZipFailure {
  itemId: string
  path: string
  reason: string
}

export interface FolderZipSummary {
  folderName: string
  foldersTotal: number
  filesTotal: number
  bytesTotal: number
  foldersWritten: number
  filesWritten: number
  fileBytesWritten: number
  archiveBytes: number
  failed: FolderZipFailure[]
  skipped: FolderArchiveSkip[]
  excludedTrashed: number
}

export interface FolderZipResult extends FolderZipSummary {
  finalized: boolean
}

export interface WriteFolderZipOptions {
  items: readonly FolderArchiveItem[]
  rootId: string
  sink: ZipSink
  openFile: (entry: FolderArchiveEntry) => AsyncIterable<Uint8Array> | Iterable<Uint8Array> | Promise<AsyncIterable<Uint8Array> | Iterable<Uint8Array>>
  signal?: AbortSignal
  onProgress?: (progress: FolderZipProgress) => void
  /** Returning false abandons the archive so the caller can discard the partial output. */
  shouldFinalize?: (summary: FolderZipSummary) => boolean
  now?: () => Date
}

function describeError(cause: unknown): string {
  return cause instanceof Error && cause.message.trim() ? cause.message : 'Unknown error'
}

/** Returns a single path component that cannot escape the archive root or spoof folders. */
export function sanitizeZipSegment(name: string, fallback: string): string {
  const raw = String(name ?? '')
  let withoutControls = ''
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) continue
    withoutControls += raw[index]
  }
  const cleaned = withoutControls
    .replace(/[\\/]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback
  return cleaned
}

export function zipFileNameForFolder(name: string): string {
  const base = sanitizeZipSegment(name, 'Folder')
  return /\.zip$/i.test(base) ? base : `${base}.zip`
}

export function initialFolderZipProgress(plan: FolderArchivePlan): FolderZipProgress {
  return {
    folderName: plan.rootName,
    currentPath: plan.rootName,
    filesDone: 0,
    filesTotal: plan.fileCount,
    bytesDone: 0,
    bytesTotal: plan.totalBytes,
  }
}

export function folderZipProgressPercent(progress: FolderZipProgress): number {
  if (progress.bytesTotal > 0) {
    return Math.min(100, Math.max(0, Math.floor((progress.bytesDone / progress.bytesTotal) * 100)))
  }
  if (progress.filesTotal > 0) {
    return Math.min(100, Math.max(0, Math.floor((progress.filesDone / progress.filesTotal) * 100)))
  }
  return 0
}

export function describeFolderZipOutcome(
  result: FolderZipSummary & { finalized?: boolean },
): FolderZipOutcomeDescription {
  const finalized = result.finalized !== false
  const fileWord = result.filesTotal === 1 ? 'file' : 'files'
  let message = finalized
    ? `Downloaded ${result.filesWritten} of ${result.filesTotal} ${fileWord} from "${result.folderName}" as ZIP.`
    : `No files from "${result.folderName}" could be downloaded, so the ZIP was not saved.`
  const notes: string[] = []
  if (result.failed.length > 0) {
    const shown = result.failed.slice(0, 2).map((failure) => `${failure.path} (${failure.reason})`)
    const extra = result.failed.length > shown.length ? `, +${result.failed.length - shown.length} more` : ''
    notes.push(`${result.failed.length} failed: ${shown.join(', ')}${extra}`)
  }
  if (result.skipped.length > 0) {
    const shown = result.skipped.slice(0, 2).map((entry) => `${entry.name} (${entry.reason})`)
    const extra = result.skipped.length > shown.length ? `, +${result.skipped.length - shown.length} more` : ''
    notes.push(`${result.skipped.length} skipped: ${shown.join(', ')}${extra}`)
  }
  if (result.excludedTrashed > 0) {
    notes.push(`${result.excludedTrashed} trashed ${result.excludedTrashed === 1 ? 'item' : 'items'} excluded`)
  }
  if (notes.length > 0) message = `${message} ${notes.join('; ')}.`
  return {
    message,
    partial: !finalized || result.failed.length > 0 || result.skipped.length > 0,
  }
}

function compareItems(left: FolderArchiveItem, right: FolderArchiveItem): number {
  if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1
  const byName = left.name.localeCompare(right.name)
  if (byName !== 0) return byName
  return left.id.localeCompare(right.id)
}

export function planFolderArchive(items: readonly FolderArchiveItem[], rootId: string): FolderArchivePlan {
  const byId = new Map(items.map((item) => [item.id, item]))
  const root = byId.get(rootId)
  if (!root || root.kind !== 'folder' || root.trashed || root.unavailable) {
    throw new Error('The selected folder is no longer available')
  }

  const children = new Map<string, FolderArchiveItem[]>()
  for (const item of items) {
    if (item.id === rootId || !item.parentId) continue
    const siblings = children.get(item.parentId)
    if (siblings) siblings.push(item)
    else children.set(item.parentId, [item])
  }

  const rootName = sanitizeZipSegment(root.name, 'Folder')
  const entries: FolderArchiveEntry[] = []
  const files: FolderArchiveEntry[] = []
  const skipped: FolderArchiveSkip[] = []
  const visitedFolders = new Set<string>([rootId])
  let excludedTrashed = 0
  let totalBytes = 0

  entries.push({
    kind: 'folder',
    path: rootName,
    itemId: root.id,
    name: root.name,
    size: 0,
    modified: root.modified,
    item: root,
  })

  const visit = (folderId: string, folderPath: string): void => {
    const childItems = [...(children.get(folderId) ?? [])].sort(compareItems)
    for (const item of childItems) {
      if (item.trashed) {
        excludedTrashed += 1
        continue
      }
      const fallback = item.kind === 'folder' ? 'Folder' : 'File'
      const segment = sanitizeZipSegment(item.name, fallback)
      const path = `${folderPath}/${segment}`
      if (item.kind === 'folder') {
        if (item.unavailable) {
          skipped.push({ itemId: item.id, name: item.name, reason: item.unavailable })
          continue
        }
        if (visitedFolders.has(item.id)) {
          skipped.push({ itemId: item.id, name: item.name, reason: 'Folder loop detected' })
          continue
        }
        visitedFolders.add(item.id)
        entries.push({
          kind: 'folder',
          path,
          itemId: item.id,
          name: item.name,
          size: 0,
          modified: item.modified,
          item,
        })
        visit(item.id, path)
        continue
      }
      if (item.unavailable) {
        skipped.push({ itemId: item.id, name: item.name, reason: item.unavailable })
        continue
      }
      const size = typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0
        ? Math.floor(item.size)
        : 0
      const entry: FolderArchiveEntry = {
        kind: 'file',
        path,
        itemId: item.id,
        name: item.name,
        size,
        modified: item.modified,
        item,
      }
      entries.push(entry)
      files.push(entry)
      totalBytes += size
    }
  }
  visit(rootId, rootName)

  return {
    rootId,
    rootName,
    entries,
    files,
    skipped,
    excludedTrashed,
    totalBytes,
    fileCount: files.length,
    folderCount: entries.length - files.length,
  }
}

export async function writeFolderZip(options: WriteFolderZipOptions): Promise<FolderZipResult> {
  const plan = planFolderArchive(options.items, options.rootId)
  const writer = new ZipWriter(options.sink, { signal: options.signal, now: options.now })
  const failed: FolderZipFailure[] = []
  const filesTotal = plan.files.length
  let foldersWritten = 0
  let filesWritten = 0
  let filesDone = 0
  let bytesDone = 0
  let fileBytesWritten = 0

  const emitProgress = (currentPath: string, overrideBytes?: number): void => {
    options.onProgress?.({
      folderName: plan.rootName,
      currentPath,
      filesDone,
      filesTotal,
      bytesDone: overrideBytes ?? bytesDone,
      bytesTotal: plan.totalBytes,
    })
  }

  emitProgress(plan.rootName)

  for (const entry of plan.entries) {
    throwIfAborted(options.signal)
    if (entry.kind === 'folder') {
      await writer.addDirectory(entry.path, entry.modified)
      foldersWritten += 1
      continue
    }

    const baselineBytes = bytesDone
    const checkpoint = writer.checkpoint()
    let currentFileBytes = 0
    emitProgress(entry.path)
    try {
      const source = await options.openFile(entry)
      await writer.addFile(entry.path, source, {
        modified: entry.modified,
        signal: options.signal,
        onBytes: (byteLength) => {
          currentFileBytes += byteLength
          emitProgress(entry.path, baselineBytes + currentFileBytes)
        },
      })
      bytesDone = baselineBytes + currentFileBytes
      fileBytesWritten += currentFileBytes
      filesWritten += 1
      filesDone += 1
      emitProgress(entry.path)
    } catch (cause) {
      if (options.signal?.aborted || isAbortError(cause)) throw createAbortError()
      try {
        await writer.rollback(checkpoint)
      } catch (rollbackCause) {
        const error = new Error(
          `Could not discard the failed ZIP entry "${entry.path}": ${describeError(rollbackCause)}`,
        )
        ;(error as Error & { cause?: unknown }).cause = cause
        throw error
      }
      filesDone += 1
      bytesDone = baselineBytes
      failed.push({ itemId: entry.itemId, path: entry.path, reason: describeError(cause) })
      emitProgress(entry.path)
    }
  }

  const summary = (): FolderZipSummary => ({
    folderName: plan.rootName,
    foldersTotal: plan.folderCount,
    filesTotal,
    bytesTotal: plan.totalBytes,
    foldersWritten,
    filesWritten,
    fileBytesWritten,
    archiveBytes: writer.bytesWritten,
    failed,
    skipped: plan.skipped,
    excludedTrashed: plan.excludedTrashed,
  })

  const finalized = options.shouldFinalize ? options.shouldFinalize(summary()) : true
  if (finalized) await writer.close()
  else writer.abort()
  return { ...summary(), finalized }
}

/** Memory-only ZIP sink used for tests and as the anchor-download fallback. */
export class MemoryZipSink implements ZipSink {
  private parts: ArrayBuffer[] = []
  private length = 0

  get size(): number {
    return this.length
  }

  async write(chunk: Uint8Array): Promise<void> {
    const copy = chunk.slice()
    this.parts.push(copy.buffer)
    this.length += copy.byteLength
  }

  async truncate(size: number): Promise<void> {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.length) {
      throw new Error('Invalid ZIP truncate size')
    }
    if (size === this.length) return
    const kept: ArrayBuffer[] = []
    let remaining = size
    for (const part of this.parts) {
      if (remaining <= 0) break
      if (part.byteLength <= remaining) {
        kept.push(part)
        remaining -= part.byteLength
      } else {
        kept.push(part.slice(0, remaining))
        remaining = 0
      }
    }
    this.parts = kept
    this.length = size
  }

  toBlob(type = 'application/zip'): Blob {
    return new Blob(this.parts, { type })
  }

  toUint8Array(): Uint8Array {
    const output = new Uint8Array(this.length)
    let offset = 0
    for (const part of this.parts) {
      output.set(new Uint8Array(part), offset)
      offset += part.byteLength
    }
    return output
  }

  /** Releases retained archive buffers after the caller has created its Blob. */
  clear(): void {
    this.parts = []
    this.length = 0
  }
}

export interface ZipWritableFile {
  write(chunk: Uint8Array): Promise<void>
  truncate?(size: number): Promise<void>
  seek?(position: number): Promise<void>
}

export function createWritableZipSink(writable: ZipWritableFile): ZipSink {
  return {
    write: (chunk) => writable.write(chunk),
    ...(writable.truncate ? { truncate: (size: number) => writable.truncate!(size) } : {}),
    ...(writable.seek ? { seek: (position: number) => writable.seek!(position) } : {}),
  }
}
