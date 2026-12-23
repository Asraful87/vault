import type { EncryptedRecord } from './localVault.ts'
import type { PreviewRequest } from './previewRequest.ts'
import { createLocalPreviewReader } from './previewSources.ts'

export interface LocalPreviewMetadata {
  name: string
  bytes?: number
  type?: string
  modified?: string
}

/**
 * Builds a preview request for one local vault record using the existing
 * chunk-authenticated decryptor. Every file gets a request, even when the
 * format is unsupported or oversized: the preview loader renders an explicit
 * fallback in that case instead of reading chunks.
 */
export function createLocalPreviewRequest(
  key: CryptoKey,
  record: EncryptedRecord,
  metadata: LocalPreviewMetadata,
): PreviewRequest {
  if (record.kind !== 'file') {
    throw new Error('Only files can be opened in the preview dialog')
  }
  const sizeBytes = typeof metadata.bytes === 'number' && Number.isFinite(metadata.bytes) && metadata.bytes >= 0
    ? metadata.bytes
    : record.dataLength ?? 0
  return {
    id: record.id,
    name: metadata.name.trim() || 'Untitled file',
    type: metadata.type,
    sizeBytes,
    modified: metadata.modified,
    reader: createLocalPreviewReader(key, record, sizeBytes),
  }
}
