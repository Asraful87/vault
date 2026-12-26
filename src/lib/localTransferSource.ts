import {
  decryptRecordChunks,
  decryptRecordMetadata,
  type EncryptedRecord,
} from './localVault.ts'
import { computeFingerprint, digestChunks, mapLocalMetadata } from './transferMetadata.ts'
import type { LocalTransferSource, TransferNode } from './transferTypes.ts'

export interface LocalTransferSourceOptions {
  key: CryptoKey
  records: EncryptedRecord[]
  ownerId: string
  /** Injected for tests; defaults to the existing Local Vault decryption API. */
  decryptMetadata?: (key: CryptoKey, record: EncryptedRecord) => Promise<Record<string, unknown>>
  /** Injected for tests; defaults to the existing chunked Local decryption API. */
  decryptChunks?: (key: CryptoKey, record: EncryptedRecord) => AsyncGenerator<ArrayBuffer>
}

/**
 * Read-only adapter over the unlocked Local Vault. It never writes to Local
 * storage, never uploads Local ciphertext, and keeps only decrypted plaintext
 * in transient memory while chunks are being read.
 */
export async function createLocalTransferSource(options: LocalTransferSourceOptions): Promise<LocalTransferSource> {
  const {
    key,
    records,
    ownerId,
    decryptMetadata = (recordKey, record) => decryptRecordMetadata<Record<string, unknown>>(recordKey, record),
    decryptChunks = (recordKey, record) => decryptRecordChunks(recordKey, record),
  } = options
  const recordsById = new Map(records.map((record) => [record.id, record]))
  const nodesById = new Map<string, TransferNode>()
  const digestCache = new Map<string, string>()
  let closed = false

  for (const record of records) {
    const metadata = await decryptMetadata(key, record)
    nodesById.set(record.id, await mapLocalMetadata(record, metadata))
  }

  const assertOpen = () => {
    if (closed) throw new Error('Local vault was locked before the transfer finished')
  }

  async function* readChunks(
    node: TransferNode,
    onProgress?: (completed: number, total: number) => void,
  ): AsyncGenerator<Uint8Array> {
    assertOpen()
    if (node.kind === 'folder') throw new Error('Folders do not contain file content')
    if (node.avatarRole === 'avatar-pointer') {
      // Pointer payloads are metadata-only; Cloud stores the active avatar ID in
      // the file metadata and never needs the Local pointer bytes.
      if (node.bytes !== 0) throw new Error('Avatar pointer has an unexpected size')
      onProgress?.(0, 0)
      yield new Uint8Array(0)
      return
    }
    const record = recordsById.get(node.id)
    if (!record) throw new Error(`Local record ${node.id} is missing`)
    if (!node.chunked) throw new Error('Non-chunked local files cannot be streamed')
    if (record.dataFormat !== 'chunked-v1') throw new Error('Encrypted local file is not chunked')
    if (node.bytes === 0) {
      onProgress?.(0, 0)
      yield new Uint8Array(0)
      return
    }

    const cloudChunkSize = 4 * 1024 * 1024
    let pending = new Uint8Array(0)
    let flushed = 0
    let received = 0
    for await (const plaintext of decryptChunks(key, record)) {
      if (closed) return
      const bytes = new Uint8Array(plaintext)
      received += bytes.byteLength
      if (pending.byteLength === 0) pending = bytes
      else {
        const next = new Uint8Array(pending.byteLength + bytes.byteLength)
        next.set(pending)
        next.set(bytes, pending.byteLength)
        pending = next
      }
      while (pending.byteLength >= cloudChunkSize) {
        const chunk = pending.slice(0, cloudChunkSize)
        pending = pending.slice(cloudChunkSize)
        flushed += chunk.byteLength
        onProgress?.(flushed, node.bytes)
        yield chunk
      }
    }
    if (pending.byteLength > 0) {
      flushed += pending.byteLength
      onProgress?.(flushed, node.bytes)
      yield pending
    }
    if (received !== node.bytes) {
      throw new Error(`Local file ${node.name} content length does not match its metadata`)
    }
    if (flushed !== node.bytes) {
      // Empty files still need exactly one zero-length Cloud chunk.
      if (node.bytes !== 0 || flushed !== 0) throw new Error('Local file content was incomplete')
      onProgress?.(0, 0)
      yield new Uint8Array(0)
    }
  }

  async function contentDigest(node: TransferNode): Promise<string> {
    assertOpen()
    if (node.kind === 'folder' || node.avatarRole === 'avatar-pointer') {
      throw new Error('Only files have a content digest')
    }
    const cached = digestCache.get(node.id)
    if (cached) return cached
    const digest = await digestChunks(readChunks(node))
    digestCache.set(node.id, digest.digest)
    return digest.digest
  }

  function fingerprint(node: TransferNode): Promise<string> {
    assertOpen()
    if (node.avatarRole === 'avatar-pointer') {
      if (!node.activeId) return Promise.reject(new Error('Avatar pointer has no active avatar'))
      return computeFingerprint(ownerId, node, null)
    }
    if (node.kind === 'folder') return computeFingerprint(ownerId, node, null)
    return contentDigest(node).then((digest) => computeFingerprint(ownerId, node, digest))
  }

  async function readFileBytes(node: TransferNode, maxBytes = 8 * 1024 * 1024): Promise<Uint8Array> {
    assertOpen()
    if (node.avatarRole !== 'avatar') throw new Error('Only avatar records can be previewed')
    if (node.bytes > maxBytes) throw new Error('Avatar is too large to preview')
    const chunks: Uint8Array[] = []
    let total = 0
    for await (const chunk of readChunks(node)) {
      total += chunk.byteLength
      if (total > maxBytes) throw new Error('Avatar is too large to preview')
      chunks.push(chunk)
    }
    const result = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      result.set(chunk, offset)
      offset += chunk.byteLength
    }
    return result
  }

  return {
    listNodes() {
      assertOpen()
      return [...nodesById.values()]
    },
    getNode(id) {
      assertOpen()
      return nodesById.get(id)
    },
    contentDigest,
    fingerprint,
    readChunks,
    readFileBytes,
    close() {
      closed = true
      recordsById.clear()
      nodesById.clear()
      digestCache.clear()
    },
  }
}