import {
  PREVIEW_LIMITS,
  classifyPreview,
  previewSizeIssue,
  unsupportedReason,
  type PreviewClassification,
  type PreviewKind,
} from './filePreview.ts'
import { decodePreviewText } from './textFormats.ts'
import { parseDocx, parsePptx, parseXlsx, type DocxPreview, type PptxPreview, type XlsxPreview } from './ooxmlPreview.ts'
import { throwIfPreviewAborted, type PreviewProgress, type PreviewReader } from './previewReader.ts'

export type PreviewContent =
  | { kind: 'unsupported'; reason: string; detail?: string }
  | { kind: 'text' | 'markdown' | 'json' | 'csv'; text: string; truncated: boolean }
  | { kind: 'image' | 'video' | 'audio' | 'pdf'; url: string; mime: string }
  | { kind: 'docx'; docx: DocxPreview; truncated: boolean }
  | { kind: 'xlsx'; xlsx: XlsxPreview; truncated: boolean }
  | { kind: 'pptx'; pptx: PptxPreview; truncated: boolean }

export interface PreviewFileInfo {
  name: string
  type?: string
  sizeBytes: number
}

export interface LoadedPreview {
  classification: PreviewClassification
  content: PreviewContent
  totalBytes: number
}

export interface LoadPreviewOptions {
  signal?: AbortSignal
  onProgress?: PreviewProgress
  /** Called as soon as an object URL is created so callers can revoke it on cleanup. */
  registerObjectUrl?: (url: string) => void
  createObjectUrl?: (blob: Blob) => string
}

const TEXT_KINDS = new Set<PreviewKind>(['text', 'markdown', 'json', 'csv'])
const MEDIA_KINDS = new Set<PreviewKind>(['image', 'video', 'audio', 'pdf'])

/**
 * Decrypts only what is needed for the requested preview:
 * - text-like files read a bounded prefix from the first chunk(s)
 * - media and PDFs decrypt into a memory-only Blob URL
 * - Office documents decrypt into memory and are parsed into plain React data
 * Unsupported or over-limit files return an explicit fallback, never a fake preview.
 */
export async function loadPreviewContent(
  reader: PreviewReader,
  file: PreviewFileInfo,
  options: LoadPreviewOptions = {},
): Promise<LoadedPreview> {
  const classification = classifyPreview(file.name, file.type)
  const totalBytes = Math.max(reader.totalBytes, Number.isFinite(file.sizeBytes) ? file.sizeBytes : 0)
  throwIfPreviewAborted(options.signal)

  if (classification.kind === 'unsupported') {
    return {
      classification,
      totalBytes,
      content: { kind: 'unsupported', reason: unsupportedReason(classification) },
    }
  }

  if (classification.prefixOnly && TEXT_KINDS.has(classification.kind)) {
    const limit = classification.limitBytes ?? PREVIEW_LIMITS.textBytes
    const prefix = await reader.readPrefix(limit, options.signal)
    throwIfPreviewAborted(options.signal)
    const decoded = decodePreviewText(prefix.bytes)
    if (decoded.binary) {
      return {
        classification,
        totalBytes,
        content: {
          kind: 'unsupported',
          reason: 'This file appears to contain binary data rather than readable text.',
          detail: 'Download it to open it in a compatible application.',
        },
      }
    }
    return {
      classification,
      totalBytes,
      content: {
        kind: classification.kind as 'text' | 'markdown' | 'json' | 'csv',
        text: decoded.text,
        truncated: prefix.truncated || totalBytes > prefix.bytes.byteLength,
      },
    }
  }

  const issue = previewSizeIssue(classification, totalBytes)
  if (issue) {
    return {
      classification,
      totalBytes,
      content: { kind: 'unsupported', reason: issue },
    }
  }
  const limit = classification.limitBytes ?? PREVIEW_LIMITS.ooxmlBytes

  if (MEDIA_KINDS.has(classification.kind)) {
    const blob = await reader.readBlob(limit, classification.mime, options.onProgress, options.signal)
    throwIfPreviewAborted(options.signal)
    const createUrl = options.createObjectUrl ?? ((value: Blob) => URL.createObjectURL(value))
    const url = createUrl(blob)
    options.registerObjectUrl?.(url)
    return {
      classification,
      totalBytes,
      content: {
        kind: classification.kind as 'image' | 'video' | 'audio' | 'pdf',
        url,
        mime: classification.mime,
      },
    }
  }

  const bytes = await reader.readAll(limit, options.onProgress, options.signal)
  throwIfPreviewAborted(options.signal)

  if (classification.kind === 'docx') {
    const docx = await parseDocx(bytes)
    return { classification, totalBytes, content: { kind: 'docx', docx, truncated: docx.truncated } }
  }
  if (classification.kind === 'xlsx') {
    const xlsx = await parseXlsx(bytes)
    return { classification, totalBytes, content: { kind: 'xlsx', xlsx, truncated: xlsx.truncated } }
  }
  if (classification.kind === 'pptx') {
    const pptx = await parsePptx(bytes)
    return { classification, totalBytes, content: { kind: 'pptx', pptx, truncated: pptx.truncated } }
  }

  return {
    classification,
    totalBytes,
    content: { kind: 'unsupported', reason: unsupportedReason(classification) },
  }
}
