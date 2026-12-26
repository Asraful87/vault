import { decryptFileChunk, encryptedChunkId, trackUniqueChunkIv } from './chunkCrypto.ts'
import {
  decodeBase64,
  unwrapCloudDek,
  type CloudFileMetadata,
} from './cloudCrypto.ts'
import { decryptRecordChunks, type EncryptedRecord } from './localVault.ts'
import { throwIfAborted } from './zipWriter.ts'

/** Streams a locally encrypted file as plaintext chunks without buffering the whole file. */
export async function* openLocalZipFile(
  key: CryptoKey,
  record: EncryptedRecord,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  if (record.kind !== 'file') throw new Error('Folder entries cannot be read as files')
  throwIfAborted(signal)
  for await (const chunk of decryptRecordChunks(key, record)) {
    throwIfAborted(signal)
    const bytes = new Uint8Array(chunk)
    if (bytes.byteLength > 0) {
      yield bytes
      throwIfAborted(signal)
    }
  }
  throwIfAborted(signal)
}

export interface CloudZipFileRecord {
  id: string
  item_kind: 'file' | 'folder'
  status: 'uploading' | 'complete' | 'deleting' | 'trashed'
  chunk_count: number
}

export type CloudChunkFetcher = (
  path: string,
  token: string,
  init?: RequestInit,
) => Promise<ArrayBuffer>

export interface OpenCloudZipFileOptions {
  key: CryptoKey
  ownerId: string
  token: string
  record: CloudZipFileRecord
  metadata: CloudFileMetadata
  signal?: AbortSignal
  fetchChunk: CloudChunkFetcher
}

/** Streams and decrypts one cloud file chunk at a time for direct ZIP output. */
export async function* openCloudZipFile(
  options: OpenCloudZipFileOptions,
): AsyncGenerator<Uint8Array> {
  const { key, ownerId, token, record, metadata, signal, fetchChunk } = options
  if (record.item_kind !== 'file') throw new Error('Folder entries cannot be read as files')
  if (record.status !== 'complete') throw new Error('This cloud file is not complete')
  const chunkCount = record.chunk_count
  if (!Number.isSafeInteger(chunkCount) || chunkCount < 1) {
    throw new Error('Cloud file has invalid chunk metadata')
  }
  if (!Array.isArray(metadata.chunkIvs) || metadata.chunkIvs.length < chunkCount) {
    throw new Error('Cloud file chunk IV list is incomplete')
  }
  throwIfAborted(signal)
  const dek = await unwrapCloudDek(
    key,
    ownerId,
    record.id,
    metadata.wrappedDek,
    metadata.dekIv,
  )
  throwIfAborted(signal)
  const seenIvs = new Set<string>()
  for (let index = 0; index < chunkCount; index += 1) {
    throwIfAborted(signal)
    const ciphertext = await fetchChunk(
      `items/${record.id}/chunks/${index}`,
      token,
      { signal },
    )
    throwIfAborted(signal)
    const iv = decodeBase64(metadata.chunkIvs[index])
    trackUniqueChunkIv(iv, seenIvs)
    const plaintext = await decryptFileChunk(
      dek,
      {
        id: encryptedChunkId(record.id, index),
        fileId: record.id,
        index,
        iv,
        ciphertext,
      },
      chunkCount,
      metadata.bytes,
      metadata.chunkSize,
    )
    throwIfAborted(signal)
    const bytes = new Uint8Array(plaintext)
    if (bytes.byteLength > 0) yield bytes
  }
}
