import { classifyPreview, extensionOf, unsupportedReason } from '../filePreview.ts'
import { parseDocx, parsePptx, parseXlsx } from '../ooxmlPreview.ts'
import { PreviewLimitError, isPreviewAbort, type PreviewReader } from '../previewReader.ts'
import { decodePreviewText } from '../textFormats.ts'
import { normalizeSearchText, tokenizeNormalized } from './normalize.ts'
import { extractPdfText } from './pdfText.ts'
import type {
  ContentIndexEntry,
  ContentSourceKind,
  SearchEntity,
} from './types.ts'

export interface SearchContentLimits {
  textBytes: number
  ooxmlBytes: number
  pdfBytes: number
  maxChars: number
  maxDecompressedBytes: number
  maxFiles: number
  maxTotalBytes: number
  concurrency: number
}

export const SEARCH_CONTENT_LIMITS: SearchContentLimits = {
  textBytes: 1024 * 1024,
  ooxmlBytes: 16 * 1024 * 1024,
  pdfBytes: 8 * 1024 * 1024,
  maxChars: 200_000,
  maxDecompressedBytes: 2 * 1024 * 1024,
  maxFiles: 200,
  maxTotalBytes: 32 * 1024 * 1024,
  concurrency: 2,
}

export type ContentSourceProfile =
  | { kind: ContentSourceKind; limitBytes: number }
  | { kind: 'unsupported'; reason: string }

export function getContentSourceProfile(name: string, type?: string): ContentSourceProfile {
  const classification = classifyPreview(name, type)
  switch (classification.kind) {
    case 'text':
    case 'markdown':
    case 'json':
    case 'csv':
      return { kind: 'text', limitBytes: SEARCH_CONTENT_LIMITS.textBytes }
    case 'docx':
    case 'xlsx':
    case 'pptx':
      return { kind: classification.kind, limitBytes: SEARCH_CONTENT_LIMITS.ooxmlBytes }
    case 'pdf':
      return { kind: 'pdf', limitBytes: SEARCH_CONTENT_LIMITS.pdfBytes }
    case 'image':
      return { kind: 'unsupported', reason: 'Images are matched by name, category, and custom keywords only.' }
    case 'audio':
    case 'video':
      return { kind: 'unsupported', reason: 'Audio and video are matched by name, category, and custom keywords only.' }
    default:
      return { kind: 'unsupported', reason: unsupportedReason(classification) }
  }
}

export function contentSignatureForEntity(
  entity: Pick<SearchEntity, 'modified' | 'size' | 'type' | 'name'>,
): string {
  return `${entity.modified ?? ''}|${entity.size ?? ''}|${entity.type ?? ''}|${extensionOf(entity.name)}`
}

export function isContentIndexEligible(
  entity: SearchEntity,
  limits: SearchContentLimits = SEARCH_CONTENT_LIMITS,
): boolean {
  if (entity.kind !== 'file' || entity.contentEligible === false || entity.unavailable) return false
  const profile = getContentSourceProfile(entity.name, entity.type)
  if (profile.kind === 'unsupported') return false
  // Text files are safely indexed from a bounded prefix, so their full size is allowed.
  if (profile.kind === 'text') return true
  const limit = profile.kind === 'pdf' ? limits.pdfBytes : limits.ooxmlBytes
  const size = Number.isFinite(entity.size) ? entity.size ?? 0 : 0
  return size <= limit
}

function cleanExtractedText(raw: string, maxChars: number): { text: string; clipped: boolean } {
  const cleaned = raw
    .split('\u0000').join('')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (cleaned.length <= maxChars) return { text: cleaned, clipped: false }
  return { text: cleaned.slice(0, maxChars).trimEnd(), clipped: true }
}

function buildEntry(
  entity: SearchEntity,
  status: ContentIndexEntry['status'],
  rawText: string,
  options: {
    signature?: string
    kind?: ContentSourceKind
    truncated?: boolean
    reason?: string
    bytesRead?: number
    maxChars?: number
  } = {},
): ContentIndexEntry {
  const cleaned = cleanExtractedText(rawText, options.maxChars ?? SEARCH_CONTENT_LIMITS.maxChars)
  const normalizedText = normalizeSearchText(cleaned.text)
  return {
    id: entity.id,
    signature: options.signature ?? contentSignatureForEntity(entity),
    status: cleaned.clipped && status === 'indexed' ? 'truncated' : status,
    kind: options.kind,
    text: cleaned.text,
    normalizedText,
    tokenSet: new Set(tokenizeNormalized(normalizedText)),
    truncated: Boolean(options.truncated || cleaned.clipped),
    reason: options.reason,
    bytesRead: options.bytesRead,
  }
}

export function contentFailureEntry(
  entity: SearchEntity,
  status: 'unsupported' | 'oversized' | 'error',
  reason: string,
): ContentIndexEntry {
  return buildEntry(entity, status, '', { reason })
}

export interface IndexContentInput {
  entity: SearchEntity
  reader: PreviewReader
  signal?: AbortSignal
  limits?: Partial<SearchContentLimits>
}

function resolveLimits(overrides?: Partial<SearchContentLimits>): SearchContentLimits {
  return { ...SEARCH_CONTENT_LIMITS, ...overrides }
}

type DocxPreviewData = Awaited<ReturnType<typeof parseDocx>>
type XlsxPreviewData = Awaited<ReturnType<typeof parseXlsx>>
type PptxPreviewData = Awaited<ReturnType<typeof parsePptx>>

function docxText(docx: DocxPreviewData): string {
  return docx.blocks.map((block) => {
    if (block.type === 'table') return block.rows.map((row) => row.join(' ')).join('\n')
    return block.text
  }).join('\n')
}

function xlsxText(xlsx: XlsxPreviewData): string {
  return xlsx.sheets.map((sheet) => [sheet.name, ...sheet.rows.map((row) => row.join(' '))].join('\n')).join('\n')
}

function pptxText(pptx: PptxPreviewData): string {
  return pptx.slides.map((slide) => [slide.title, ...slide.lines].filter(Boolean).join('\n')).join('\n')
}

/**
 * Bounded content extraction for one file. The caller supplies an existing
 * bounded PreviewReader (Local chunk decryptor or Cloud chunk preview
 * reader). Unsupported and oversized sources are rejected before any read.
 */
export async function indexContentSource(input: IndexContentInput): Promise<ContentIndexEntry> {
  const { entity, reader, signal } = input
  const limits = resolveLimits(input.limits)
  const profile = getContentSourceProfile(entity.name, entity.type)
  if (profile.kind === 'unsupported') {
    return contentFailureEntry(entity, 'unsupported', profile.reason)
  }
  const sizeBytes = Math.max(
    Number.isFinite(entity.size) ? entity.size ?? 0 : 0,
    Number.isFinite(reader.totalBytes) ? reader.totalBytes : 0,
  )
  const profileLimit = profile.kind === 'text' ? limits.textBytes
    : profile.kind === 'pdf' ? limits.pdfBytes
      : limits.ooxmlBytes
  // Text files can be arbitrarily large because only a bounded prefix is read.
  if (profile.kind !== 'text' && sizeBytes > profileLimit) {
    return contentFailureEntry(entity, 'oversized', `This file is larger than the ${Math.round(profileLimit / (1024 * 1024))} MB content-search limit.`)
  }
  const signature = contentSignatureForEntity(entity)

  try {
    if (profile.kind === 'text') {
      const prefix = await reader.readPrefix(limits.textBytes, signal)
      const decoded = decodePreviewText(prefix.bytes)
      if (decoded.binary) {
        return contentFailureEntry(entity, 'unsupported', 'This file contains binary data instead of readable text.')
      }
      return buildEntry(entity, 'indexed', decoded.text, {
        signature,
        kind: 'text',
        truncated: prefix.truncated || sizeBytes > prefix.bytes.byteLength,
        bytesRead: prefix.bytes.byteLength,
        maxChars: limits.maxChars,
      })
    }

    const bytes = await reader.readAll(profileLimit, undefined, signal)
    if (profile.kind === 'docx') {
      const docx = await parseDocx(bytes)
      return buildEntry(entity, 'indexed', docxText(docx), {
        signature,
        kind: 'docx',
        truncated: docx.truncated,
        bytesRead: bytes.byteLength,
        maxChars: limits.maxChars,
      })
    }
    if (profile.kind === 'xlsx') {
      const xlsx = await parseXlsx(bytes)
      return buildEntry(entity, 'indexed', xlsxText(xlsx), {
        signature,
        kind: 'xlsx',
        truncated: xlsx.truncated,
        bytesRead: bytes.byteLength,
        maxChars: limits.maxChars,
      })
    }
    if (profile.kind === 'pptx') {
      const pptx = await parsePptx(bytes)
      return buildEntry(entity, 'indexed', pptxText(pptx), {
        signature,
        kind: 'pptx',
        truncated: pptx.truncated,
        bytesRead: bytes.byteLength,
        maxChars: limits.maxChars,
      })
    }

    const pdf = await extractPdfText(bytes, {
      maxChars: limits.maxChars,
      maxDecompressedBytes: limits.maxDecompressedBytes,
    })
    if (!pdf.text.trim()) {
      return contentFailureEntry(
        entity,
        'unsupported',
        'No extractable text was found in this PDF. It may be scanned, encrypted, or use unsupported font encoding.',
      )
    }
    return buildEntry(entity, 'indexed', pdf.text, {
      signature,
      kind: 'pdf',
      truncated: pdf.truncated,
      bytesRead: bytes.byteLength,
      maxChars: limits.maxChars,
    })
  } catch (cause) {
    if (isPreviewAbort(cause)) throw cause
    if (cause instanceof PreviewLimitError) {
      return contentFailureEntry(entity, 'oversized', 'This file exceeded the bounded content-search read limit.')
    }
    throw cause
  }
}

export interface ContentIndexStore {
  get(id: string): ContentIndexEntry | undefined
  set(entry: ContentIndexEntry): void
  delete(id: string): void
  clear(): void
  values(): IterableIterator<ContentIndexEntry>
  readonly size: number
}

/** Memory-only content index store. Nothing here is ever serialized to storage. */
export function createContentIndexStore(): ContentIndexStore {
  const entries = new Map<string, ContentIndexEntry>()
  return {
    get(id) { return entries.get(id) },
    set(entry) { entries.set(entry.id, entry) },
    delete(id) { entries.delete(id) },
    clear() { entries.clear() },
    values() { return entries.values() },
    get size() { return entries.size },
  }
}

export interface SelectContentIndexOptions {
  limits?: Partial<SearchContentLimits>
}

const KIND_ORDER: Record<ContentSourceKind, number> = { text: 0, docx: 1, xlsx: 1, pptx: 1, pdf: 2 }

/**
 * Deterministic bounded work queue: small text files first, then Office
 * documents, then PDFs, always within per-pass file/byte budgets and skipping
 * entries whose signature is already cached.
 */
export function selectContentIndexCandidates(
  entities: readonly SearchEntity[],
  existing: Pick<ReadonlyMap<string, ContentIndexEntry>, 'get'>,
  options: SelectContentIndexOptions = {},
): SearchEntity[] {
  const limits = resolveLimits(options.limits)
  const ranked: Array<{ entity: SearchEntity; kind: ContentSourceKind; size: number }> = []
  for (const entity of entities) {
    if (!isContentIndexEligible(entity, limits)) continue
    const profile = getContentSourceProfile(entity.name, entity.type)
    if (profile.kind === 'unsupported') continue
    const signature = contentSignatureForEntity(entity)
    if (existing.get(entity.id)?.signature === signature) continue
    const size = Number.isFinite(entity.size) ? Math.max(0, entity.size ?? 0) : 0
    ranked.push({
      entity,
      kind: profile.kind,
      size: profile.kind === 'text' ? Math.min(size, limits.textBytes) : size,
    })
  }
  ranked.sort((left, right) =>
    KIND_ORDER[left.kind] - KIND_ORDER[right.kind]
    || left.size - right.size
    || (left.entity.id < right.entity.id ? -1 : left.entity.id > right.entity.id ? 1 : 0),
  )
  const selected: SearchEntity[] = []
  let totalBytes = 0
  for (const entry of ranked) {
    if (selected.length >= limits.maxFiles) break
    if (totalBytes + entry.size > limits.maxTotalBytes && selected.length > 0) continue
    selected.push(entry.entity)
    totalBytes += entry.size
  }
  return selected
}
