import { decryptRecordChunks, type EncryptedRecord } from './localVault.ts'
import { cloudBinary, type CloudApiItem } from './cloudApi.ts'
import {
  CLOUD_CHUNK_SIZE,
  decodeBase64,
  unwrapCloudDek,
  type CloudFileMetadata,
} from './cloudCrypto.ts'
import { decryptFileChunk, encryptedChunkId, trackUniqueChunkIv } from './chunkCrypto.ts'
import { createChunkReader, throwIfPreviewAborted, type PreviewReader } from './previewReader.ts'

/**
 * Bounded preview reader over a local IndexedDB encrypted record.
 * Decryption reuses `decryptRecordChunks` (4 MiB chunks, authenticated AAD)
 * and stops as soon as the consumer no longer requests chunks.
 */
export function createLocalPreviewReader(
  key: CryptoKey,
  record: EncryptedRecord,
  totalBytes?: number,
): PreviewReader {
  const knownTotal = totalBytes ?? record.dataLength ?? 0
  return createChunkReader(knownTotal, () => decryptRecordChunks(key, record))
}

export interface CloudPreviewReaderInput {
  token: string
  ownerId: string
  key: CryptoKey
  record: Pick<CloudApiItem, 'id' | 'chunk_count' | 'data_length'>
  metadata: Pick<CloudFileMetadata, 'bytes' | 'chunkSize' | 'chunkIvs' | 'wrappedDek' | 'dekIv'>
  fetchChunk?: (path: string, token: string, signal?: AbortSignal) => Promise<ArrayBuffer>
}

/**
 * Bounded preview reader over encrypted cloud chunks.
 * Each 4 MiB ciphertext chunk is fetched and decrypted one at a time with the
 * existing DEK envelope and chunk AAD. Media/PDF previews still need the whole
 * decrypted file in a Blob; that memory bound is enforced by the preview loader.
 */
export function createCloudPreviewReader(input: CloudPreviewReaderInput): PreviewReader {
  const { token, ownerId, key, record, metadata } = input
  if (!Number.isSafeInteger(record.chunk_count) || record.chunk_count < 1) {
    throw new Error('Cloud file has invalid chunk metadata')
  }
  if (!Number.isSafeInteger(metadata.bytes) || metadata.bytes < 0) {
    throw new Error('Cloud file has invalid plaintext length')
  }
  if (metadata.chunkSize !== CLOUD_CHUNK_SIZE) {
    throw new Error('Cloud file chunk size is not supported for in-app preview')
  }
  const expectedCount = Math.max(1, Math.ceil(metadata.bytes / metadata.chunkSize))
  if (record.chunk_count !== expectedCount) {
    throw new Error('Cloud file has an invalid chunk count')
  }
  if (metadata.chunkIvs.length !== record.chunk_count) {
    throw new Error('Cloud file is missing chunk IVs')
  }
  if (record.data_length !== undefined && record.data_length !== metadata.bytes) {
    throw new Error('Cloud file length does not match its encrypted metadata')
  }

  const fetchChunk = input.fetchChunk
    ?? ((path: string, chunkToken: string, signal?: AbortSignal) => cloudBinary(path, chunkToken, { signal }))

  return createChunkReader(metadata.bytes, (signal) => (async function* decryptCloudChunks() {
    const dek = await unwrapCloudDek(key, ownerId, record.id, metadata.wrappedDek, metadata.dekIv)
    const seenIvs = new Set<string>()
    for (let index = 0; index < record.chunk_count; index += 1) {
      throwIfPreviewAborted(signal)
      const iv = decodeBase64(metadata.chunkIvs[index])
      trackUniqueChunkIv(iv, seenIvs)
      const ciphertext = await fetchChunk(`items/${record.id}/chunks/${index}`, token, signal)
      throwIfPreviewAborted(signal)
      const plaintext = await decryptFileChunk(
        dek,
        {
          id: encryptedChunkId(record.id, index),
          fileId: record.id,
          index,
          iv,
          ciphertext,
        },
        record.chunk_count,
        metadata.bytes,
        metadata.chunkSize,
      )
      yield new Uint8Array(plaintext)
    }
  })())
}
