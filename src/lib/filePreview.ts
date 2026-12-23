import { formatBytes } from './format.ts'

export type PreviewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'text'
  | 'markdown'
  | 'json'
  | 'csv'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'unsupported'

export const PREVIEW_LIMITS = {
  textBytes: 1024 * 1024,
  imageBytes: 64 * 1024 * 1024,
  mediaBytes: 256 * 1024 * 1024,
  pdfBytes: 128 * 1024 * 1024,
  ooxmlBytes: 64 * 1024 * 1024,
} as const

export interface PreviewClassification {
  kind: PreviewKind
  label: string
  extension: string
  mime: string
  limitBytes: number | null
  /** Text-like files only need a bounded plaintext prefix to render a preview. */
  prefixOnly: boolean
}

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'svg'])
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/avif', 'image/svg+xml'])

const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'm4v', 'ogv', 'mov'])
const VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/x-m4v', 'video/ogg', 'video/quicktime'])

const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'weba'])
const AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/flac',
  'audio/x-flac',
  'audio/opus',
  'audio/webm',
])

const TEXT_EXTENSIONS = new Set([
  'txt', 'log', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'py', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'go', 'rs', 'php', 'rb', 'sh', 'bash',
  'zsh', 'ps1', 'sql', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'diff',
  'patch', 'srt', 'vtt', 'jsonl', 'ndjson', 'graphql', 'vue', 'svelte',
])

const TEXT_MIMES = new Set([
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
  'application/x-sh',
  'application/sql',
  'application/jsonl',
  'application/x-ndjson',
])

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', m4v: 'video/x-m4v', ogv: 'video/ogg', mov: 'video/quicktime',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4',
  aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg', weba: 'audio/webm',
  pdf: 'application/pdf',
  md: 'text/markdown', markdown: 'text/markdown', json: 'application/json',
  csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain',
  docx: DOCX_MIME, xlsx: XLSX_MIME, pptx: PPTX_MIME,
}

export function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name
  const index = base.lastIndexOf('.')
  if (index <= 0 || index === base.length - 1) return ''
  return base.slice(index + 1).toLowerCase()
}

function normalizedMime(type: string | undefined): string {
  return (type ?? '').split(';')[0].trim().toLowerCase()
}

function result(
  kind: PreviewKind,
  label: string,
  extension: string,
  mime: string,
  limitBytes: number | null,
  prefixOnly = false,
): PreviewClassification {
  return { kind, label, extension, mime, limitBytes, prefixOnly }
}

export function classifyPreview(name: string, type?: string): PreviewClassification {
  const extension = extensionOf(name)
  const rawMime = normalizedMime(type)

  if (extension === 'pdf' || rawMime === 'application/pdf') {
    return result('pdf', 'PDF document', extension, 'application/pdf', PREVIEW_LIMITS.pdfBytes)
  }
  if (extension === 'docx' || rawMime === DOCX_MIME) {
    return result('docx', 'Word document', extension, DOCX_MIME, PREVIEW_LIMITS.ooxmlBytes)
  }
  if (extension === 'xlsx' || rawMime === XLSX_MIME) {
    return result('xlsx', 'Excel workbook', extension, XLSX_MIME, PREVIEW_LIMITS.ooxmlBytes)
  }
  if (extension === 'pptx' || rawMime === PPTX_MIME) {
    return result('pptx', 'PowerPoint presentation', extension, PPTX_MIME, PREVIEW_LIMITS.ooxmlBytes)
  }
  if (IMAGE_EXTENSIONS.has(extension) || IMAGE_MIMES.has(rawMime)) {
    return result('image', 'Image', extension, MIME_BY_EXTENSION[extension] || rawMime, PREVIEW_LIMITS.imageBytes)
  }
  if (VIDEO_EXTENSIONS.has(extension) || VIDEO_MIMES.has(rawMime)) {
    return result('video', 'Video', extension, MIME_BY_EXTENSION[extension] || rawMime, PREVIEW_LIMITS.mediaBytes)
  }
  if (AUDIO_EXTENSIONS.has(extension) || AUDIO_MIMES.has(rawMime)) {
    return result('audio', 'Audio', extension, MIME_BY_EXTENSION[extension] || rawMime, PREVIEW_LIMITS.mediaBytes)
  }
  if (extension === 'md' || extension === 'markdown' || rawMime === 'text/markdown') {
    return result('markdown', 'Markdown', extension, 'text/markdown', PREVIEW_LIMITS.textBytes, true)
  }
  if (extension === 'json' || rawMime === 'application/json' || rawMime === 'text/json') {
    return result('json', 'JSON', extension, 'application/json', PREVIEW_LIMITS.textBytes, true)
  }
  if (extension === 'csv' || extension === 'tsv' || rawMime === 'text/csv' || rawMime === 'text/tab-separated-values') {
    return result('csv', 'CSV table', extension, 'text/csv', PREVIEW_LIMITS.textBytes, true)
  }
  if (TEXT_EXTENSIONS.has(extension) || rawMime.startsWith('text/') || TEXT_MIMES.has(rawMime)) {
    return result('text', 'Text file', extension, rawMime || 'text/plain', PREVIEW_LIMITS.textBytes, true)
  }
  return result('unsupported', extension ? extension.toUpperCase() : 'File', extension, rawMime || 'application/octet-stream', null)
}

export function isTextLikeKind(kind: PreviewKind): boolean {
  return kind === 'text' || kind === 'markdown' || kind === 'json' || kind === 'csv'
}

export function previewSizeIssue(classification: PreviewClassification, sizeBytes: number): string | null {
  if (classification.kind === 'unsupported') {
    return unsupportedReason(classification)
  }
  // Text-like previews read only a bounded prefix, so file size never blocks them.
  if (classification.prefixOnly) return null
  if (classification.limitBytes !== null && sizeBytes > classification.limitBytes) {
    return `${classification.label} previews are limited to ${formatBytes(classification.limitBytes)} to protect browser memory. Download the file to open it in a desktop app.`
  }
  return null
}

export function unsupportedReason(classification: PreviewClassification): string {
  const extension = classification.extension
  if (extension === 'heic' || extension === 'heif') {
    return 'HEIC and HEIF images are not natively decoded by most browsers. Download the file to open it in a compatible app.'
  }
  if (extension === 'doc' || extension === 'xls' || extension === 'ppt') {
    return 'Legacy Office formats (.doc, .xls, .ppt) are not previewed in-app. Download the file to open it in a desktop app.'
  }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(extension)) {
    return 'Archive files are not expanded for in-app preview. Download the archive to open its contents.'
  }
  if (['exe', 'msi', 'dll', 'bat', 'cmd', 'ps1', 'sh', 'app', 'dmg', 'iso'].includes(extension)) {
    return 'Executable and disk-image files are never opened in the browser. Download only if you trust the source.'
  }
  if (extension === 'mkv' || extension === 'avi' || extension === 'wmv' || extension === 'flv') {
    return 'This video container is not consistently supported by browser players. Download the file to open it in a media app.'
  }
  return 'This format cannot be previewed safely in the browser without a dedicated native app. Download the file to open it.'
}

export function previewKindLabel(kind: PreviewKind): string {
  switch (kind) {
    case 'image': return 'Image'
    case 'video': return 'Video'
    case 'audio': return 'Audio'
    case 'pdf': return 'PDF'
    case 'text': return 'Text'
    case 'markdown': return 'Markdown'
    case 'json': return 'JSON'
    case 'csv': return 'CSV'
    case 'docx': return 'Word'
    case 'xlsx': return 'Excel'
    case 'pptx': return 'PowerPoint'
    default: return 'File'
  }
}
