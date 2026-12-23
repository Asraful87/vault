import type { CloudApiItem } from './cloudApi.ts'
import { CLOUD_CHUNK_SIZE, type CloudFileMetadata } from './cloudCrypto.ts'
import type { PreviewReader } from './previewReader.ts'
import type { PreviewRequest } from './previewRequest.ts'
import { createCloudPreviewReader, type CloudPreviewReaderInput } from './previewSources.ts'

/**
 * A request for a file whose encrypted metadata cannot satisfy the chunked
 * preview reader. The dialog renders the same "Preview unavailable" fallback
 * (with Download still available) instead of crashing the vault shell.
 */
function unavailableReader(totalBytes: number, message: string): PreviewReader {
  const fail = async (): Promise<never> => {
    throw new Error(message)
  }
  return {
    totalBytes,
    readPrefix: fail,
    readAll: fail,
    readBlob: fail,
  }
}

export interface CloudPreviewRequestInput {
  token: string
  ownerId: string
  key: CryptoKey
  record: Pick<CloudApiItem, 'id' | 'chunk_count' | 'data_length'> & Partial<Pick<CloudApiItem, 'status'>>
  metadata: CloudFileMetadata
  fetchChunk?: CloudPreviewReaderInput['fetchChunk']
}

/**
 * Builds a preview request for one decrypted cloud file. The reader reuses
 * the existing DEK envelope, authenticated chunk AAD, and `cloudBinary`
 * fetch path (including AbortSignal propagation). No key or chunk is
 * persisted and no API contract changes are introduced.
 */
export function createCloudPreviewRequest(input: CloudPreviewRequestInput): PreviewRequest {
  const { token, ownerId, key, record, metadata, fetchChunk } = input
  const sizeBytes = Number.isFinite(metadata.bytes) && metadata.bytes >= 0 ? metadata.bytes : 0
  let reader: PreviewReader
  try {
    if (!Number.isFinite(metadata.chunkSize) || metadata.chunkSize !== CLOUD_CHUNK_SIZE) {
      throw new Error('Cloud file chunk size is not supported for in-app preview')
    }
    reader = createCloudPreviewReader({
      token,
      ownerId,
      key,
      record: {
        id: record.id,
        chunk_count: record.chunk_count,
        data_length: record.data_length,
      },
      metadata,
      fetchChunk,
    })
  } catch (cause) {
    reader = unavailableReader(
      sizeBytes,
      cause instanceof Error ? cause.message : 'Cloud file metadata is not valid for preview.',
    )
  }
  return {
    id: record.id,
    name: metadata.name.trim() || 'Untitled file',
    type: metadata.type,
    sizeBytes,
    modified: metadata.modified,
    reader,
  }
}
