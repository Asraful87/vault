import { cloudBinary, cloudJson, type CloudApiItem } from './cloudApi.ts'
import {
  encryptCloudMetadata,
  decryptCloudMetadata,
  wrapCloudDek,
  decodeBase64,
  bytesToArrayBuffer,
  type CloudFileMetadata,
  type CloudFolderMetadata,
} from './cloudCrypto.ts'
import { decryptFileChunk, encryptFileChunk } from './chunkCrypto.ts'
import { randomBytes } from './crypto.ts'
import {
  TRANSFER_CHUNK_SIZE,
  TRANSFER_MAX_CHUNKS,
  type DecryptedCloudItem,
} from './transferTypes.ts'

export interface CloudTransport {
  json<T>(path: string, token: string, init?: RequestInit): Promise<T>
  binary(path: string, token: string, init?: RequestInit): Promise<ArrayBuffer>
}

export function fetchCloudTransport(): CloudTransport {
  return {
    json: (path, token, init) => cloudJson(path, token, init),
    binary: (path, token, init) => cloudBinary(path, token, init),
  }
}

export interface CloudFileInput {
  id: string
  name: string
  type: string
  bytes: number
  modified: string
  parentId: string | null
  keywords: string[]
  avatarRole?: 'avatar' | 'avatar-pointer'
  activeId?: string
  migrationSourceId: string
  migrationFingerprint: string
}

export interface CloudFolderInput {
  id: string
  name: string
  parentId: string | null
  keywords: string[]
  modified: string
  migrationSourceId: string
  migrationFingerprint: string
}

export interface FileUploadHandle {
  readonly itemId: string
  readonly metadata: CloudFileMetadata
  readonly chunkCount: number
  readonly bytes: number
  uploadChunk(index: number, plaintext: Uint8Array): Promise<void>
  complete(): Promise<void>
  readCipherChunk(index: number): Promise<ArrayBuffer>
  decryptChunk(index: number, ciphertext: ArrayBuffer): Promise<ArrayBuffer>
  cancel(): Promise<void>
}

export interface CloudTransferGateway {
  listItems(): Promise<DecryptedCloudItem[]>
  createFolder(input: CloudFolderInput): Promise<void>
  createFile(input: CloudFileInput): Promise<FileUploadHandle>
  cancelUpload(handle: FileUploadHandle): Promise<void>
  deleteItem(itemId: string): Promise<void>
  getItemMetadata(itemId: string): Promise<DecryptedCloudItem>
  setFavorite(itemId: string, starred: boolean): Promise<void>
}

export interface CloudTransferGatewayOptions {
  ownerId: string
  cloudKey: CryptoKey
  getAccessToken: () => string | null
  transport?: CloudTransport
}

function requireToken(getAccessToken: () => string | null): string {
  const token = getAccessToken()
  if (!token) throw new Error('Your cloud session has expired. Please sign in again.')
  return token
}

function ivIdentifier(iv: Uint8Array): string {
  let binary = ''
  for (const byte of iv) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function createCloudTransferGateway(options: CloudTransferGatewayOptions): CloudTransferGateway {
  const { ownerId, cloudKey, getAccessToken, transport = fetchCloudTransport() } = options

  async function listItems(): Promise<DecryptedCloudItem[]> {
    const token = requireToken(getAccessToken)
    const records = await transport.json<CloudApiItem[]>('items', token)
    return Promise.all(records.map(async (record) => ({
      id: record.id,
      itemKind: record.item_kind,
      parentId: record.parent_id,
      metadata: await decryptCloudMetadata(
        cloudKey,
        ownerId,
        record.id,
        record.item_kind,
        record.encrypted_metadata,
        record.metadata_iv,
      ),
    })))
  }

  async function createFolder(input: CloudFolderInput): Promise<void> {
    const token = requireToken(getAccessToken)
    const metadata: CloudFolderMetadata = {
      kind: 'folder',
      name: input.name,
      parentId: input.parentId ?? undefined,
      keywords: input.keywords,
      modified: input.modified,
      migrationSourceId: input.migrationSourceId,
      migrationFingerprint: input.migrationFingerprint,
    }
    const encrypted = await encryptCloudMetadata(cloudKey, ownerId, input.id, metadata)
    await transport.json<void>('items', token, {
      method: 'POST',
      body: JSON.stringify({
        id: input.id,
        item_kind: 'folder',
        parent_id: input.parentId,
        ...encrypted,
      }),
    })
  }

  async function createFile(input: CloudFileInput): Promise<FileUploadHandle> {
    const token = requireToken(getAccessToken)
    if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) throw new Error('Invalid file size')
    const chunkCount = Math.max(1, Math.ceil(input.bytes / TRANSFER_CHUNK_SIZE))
    if (chunkCount > TRANSFER_MAX_CHUNKS) throw new Error('This transfer is too large for the Cloud limit')

    const dekBytes = randomBytes(32)
    const dek = await crypto.subtle.importKey(
      'raw',
      bytesToArrayBuffer(dekBytes),
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt'],
    )
    const wrapped = await wrapCloudDek(cloudKey, ownerId, input.id, dekBytes)
    dekBytes.fill(0)

    const ivs: Uint8Array[] = []
    const seenIvs = new Set<string>()
    for (let index = 0; index < chunkCount; index += 1) {
      const iv = randomBytes(12)
      const identifier = ivIdentifier(iv)
      if (seenIvs.has(identifier)) throw new Error('Could not generate a unique chunk IV')
      seenIvs.add(identifier)
      ivs.push(iv)
    }

    const metadata: CloudFileMetadata = {
      kind: 'file',
      name: input.name,
      type: input.type,
      bytes: input.bytes,
      modified: input.modified,
      parentId: input.parentId ?? undefined,
      keywords: input.keywords,
      avatarRole: input.avatarRole,
      activeId: input.activeId,
      chunkSize: TRANSFER_CHUNK_SIZE,
      chunkIvs: ivs.map(ivIdentifier),
      wrappedDek: wrapped.wrappedDek,
      dekIv: wrapped.dekIv,
      migrationSourceId: input.migrationSourceId,
      migrationFingerprint: input.migrationFingerprint,
    }

    const encrypted = await encryptCloudMetadata(cloudKey, ownerId, input.id, metadata)
    await transport.json<void>('uploads', token, {
      method: 'POST',
      body: JSON.stringify({
        id: input.id,
        item_kind: 'file',
        parent_id: input.parentId,
        chunk_count: chunkCount,
        chunk_size: TRANSFER_CHUNK_SIZE,
        data_length: input.bytes,
        ...encrypted,
      }),
    })

    let uploadedBytes = 0
    let completed = false
    let cancelled = false

    const handle: FileUploadHandle = {
      itemId: input.id,
      metadata,
      chunkCount,
      bytes: input.bytes,
      async uploadChunk(index, plaintext) {
        if (completed || cancelled) throw new Error('This upload is no longer active')
        if (!Number.isSafeInteger(index) || index < 0 || index >= chunkCount) {
          throw new Error('Upload chunk index is out of range')
        }
        const expected = index === chunkCount - 1
          ? Math.max(0, input.bytes - index * TRANSFER_CHUNK_SIZE)
          : TRANSFER_CHUNK_SIZE
        if (plaintext.byteLength !== expected) {
          throw new Error('Encrypted chunk size does not match the upload manifest')
        }
        if (uploadedBytes + plaintext.byteLength > input.bytes) {
          throw new Error('Upload would exceed its declared size')
        }
        const chunk = await encryptFileChunk(
          dek,
          input.id,
          index,
          chunkCount,
          input.bytes,
          TRANSFER_CHUNK_SIZE,
          bytesToArrayBuffer(plaintext),
          ivs[index],
        )
        await transport.json<void>(`uploads/${input.id}/chunks/${index}`, token, {
          method: 'PUT',
          body: chunk.ciphertext,
        })
        uploadedBytes += plaintext.byteLength
      },
      async complete() {
        if (completed) return
        if (cancelled) throw new Error('This upload was cancelled')
        if (uploadedBytes !== input.bytes) {
          throw new Error('Upload is incomplete')
        }
        await transport.json<void>(`uploads/${input.id}/complete`, token, {
          method: 'POST',
          body: '{}',
        })
        completed = true
      },
      async readCipherChunk(index) {
        if (!completed) throw new Error('Upload has not completed')
        return transport.binary(`items/${input.id}/chunks/${index}`, token)
      },
      async decryptChunk(index, ciphertext) {
        if (!Number.isSafeInteger(index) || index < 0 || index >= chunkCount) {
          throw new Error('Cloud chunk index is out of range')
        }
        return decryptFileChunk(
          dek,
          {
            id: `${input.id}:${index.toString().padStart(10, '0')}`,
            fileId: input.id,
            index,
            iv: decodeBase64(metadata.chunkIvs[index]),
            ciphertext,
          },
          chunkCount,
          input.bytes,
          TRANSFER_CHUNK_SIZE,
        )
      },
      async cancel() {
        if (completed) throw new Error('Cannot cancel a completed upload')
        if (cancelled) return
        cancelled = true
        await transport.json<void>(`uploads/${input.id}`, token, { method: 'DELETE' })
      },
    }

    return handle
  }

  async function cancelUpload(handle: FileUploadHandle): Promise<void> {
    await handle.cancel()
  }

  async function deleteItem(itemId: string): Promise<void> {
    const token = requireToken(getAccessToken)
    await transport.json<void>(`items/${itemId}`, token, { method: 'DELETE' })
  }

  async function getItemMetadata(itemId: string): Promise<DecryptedCloudItem> {
    const items = await listItems()
    const item = items.find((entry) => entry.id === itemId)
    if (!item) throw new Error('Cloud item no longer exists')
    return item
  }

  async function setFavorite(itemId: string, starred: boolean): Promise<void> {
    const token = requireToken(getAccessToken)
    const favorites = await transport.json<CloudApiItem[]>('items/favorites', token)
    const isFavorite = favorites.some((entry) => entry.id === itemId)
    if (starred === isFavorite) return
    await transport.json<void>(`items/${itemId}/favorite`, token, {
      method: 'POST',
      body: '{}',
    })
  }

  return {
    listItems,
    createFolder,
    createFile,
    cancelUpload,
    deleteItem,
    getItemMetadata,
    setFavorite,
  }
}