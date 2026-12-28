import { decryptAesGcm, randomBytes } from './crypto.ts'
import { bytesToArrayBuffer, decodeRecoveryCredential } from './cloudCrypto.ts'
import type { CloudApiItem } from './cloudApi.ts'

const MAGIC = new Uint8Array([65, 86, 67, 76, 79, 85, 68, 49])
const HEADER_SIZE = MAGIC.byteLength + 12 + 4
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024
const encoder = new TextEncoder()

function isCloudApiItem(value: unknown): value is CloudApiItem {
  if (!value || typeof value !== 'object') return false
  return 'id' in value && typeof value.id === 'string'
    && 'item_kind' in value && (value.item_kind === 'file' || value.item_kind === 'folder')
    && 'encrypted_metadata' in value && typeof value.encrypted_metadata === 'string'
    && 'metadata_iv' in value && typeof value.metadata_iv === 'string'
    && 'chunk_count' in value && Number.isSafeInteger(value.chunk_count)
    && 'chunk_size' in value && Number.isSafeInteger(value.chunk_size)
    && 'data_length' in value && Number.isSafeInteger(Number(value.data_length))
    && 'created_at' in value && typeof value.created_at === 'string'
    && 'updated_at' in value && typeof value.updated_at === 'string'
}

function isChunkMap(value: unknown): value is Record<string, CloudBackupChunk[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every((chunks) => Array.isArray(chunks)
    && chunks.every((chunk) => Boolean(chunk) && typeof chunk === 'object'
      && 'length' in chunk && Number.isSafeInteger(chunk.length)
      && 'sha256' in chunk && typeof chunk.sha256 === 'string'
      && /^[0-9a-f]{64}$/.test(chunk.sha256)))
}

export interface CloudBackupChunk {
  length: number
  sha256: string
}

export interface CloudBackupManifest {
  format: 1
  ownerId: string
  items: CloudApiItem[]
  chunks: Record<string, CloudBackupChunk[]>
  wrappedVmk: string
  vmkIv: string
}

export async function encryptCloudBackupManifest(
  manifest: CloudBackupManifest,
  backupKey: CryptoKey,
  ownerId: string,
): Promise<{ header: Uint8Array; ciphertext: Uint8Array }> {
  const plaintext = encoder.encode(JSON.stringify(manifest))
  if (plaintext.byteLength > MAX_MANIFEST_BYTES) throw new Error('Cloud backup manifest is too large')
  const iv = randomBytes(12)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: bytesToArrayBuffer(iv),
      additionalData: encoder.encode(`cloud-backup-manifest:v1:${ownerId}`),
    },
    backupKey,
    plaintext,
  ))
  const header = new Uint8Array(HEADER_SIZE)
  header.set(MAGIC)
  header.set(iv, MAGIC.byteLength)
  new DataView(header.buffer).setUint32(MAGIC.byteLength + 12, ciphertext.byteLength)
  return { header, ciphertext }
}

export async function readCloudBackupManifest(
  file: File,
  recoveryCode: string,
  ownerId: string,
): Promise<{ manifest: CloudBackupManifest; backupKey: CryptoKey; nextOffset: number }> {
  if (file.size < HEADER_SIZE) throw new Error('Cloud backup file is truncated')
  const header = new Uint8Array(await file.slice(0, HEADER_SIZE).arrayBuffer())
  if (!MAGIC.every((byte, index) => byte === header[index])) throw new Error('This is not a supported Ashraful cloud backup')
  const iv = header.slice(MAGIC.byteLength, MAGIC.byteLength + 12)
  const encryptedLength = new DataView(header.buffer).getUint32(MAGIC.byteLength + 12)
  if (encryptedLength < 16 || encryptedLength > MAX_MANIFEST_BYTES + 16 || HEADER_SIZE + encryptedLength > file.size) {
    throw new Error('Cloud backup manifest length is invalid')
  }
  const recoveryBytes = decodeRecoveryCredential(recoveryCode)
  if (recoveryBytes.byteLength !== 32) throw new Error('Backup recovery credential is invalid')
  const backupKey = await crypto.subtle.importKey('raw', bytesToArrayBuffer(recoveryBytes), { name: 'AES-GCM' }, false, ['decrypt'])
  recoveryBytes.fill(0)
  const ciphertext = await file.slice(HEADER_SIZE, HEADER_SIZE + encryptedLength).arrayBuffer()
  const plaintext = await decryptAesGcm(
    ciphertext,
    backupKey,
    iv,
    encoder.encode(`cloud-backup-manifest:v1:${ownerId}`),
  )
  const parsed: unknown = JSON.parse(new TextDecoder().decode(plaintext))
  if (!parsed || typeof parsed !== 'object' || !('format' in parsed) || parsed.format !== 1
    || !('ownerId' in parsed) || parsed.ownerId !== ownerId
    || !('items' in parsed) || !Array.isArray(parsed.items) || !parsed.items.every(isCloudApiItem)
    || !('chunks' in parsed) || !isChunkMap(parsed.chunks)
    || !('wrappedVmk' in parsed) || typeof parsed.wrappedVmk !== 'string'
    || !('vmkIv' in parsed) || typeof parsed.vmkIv !== 'string') {
    throw new Error('Cloud backup manifest is invalid or belongs to a different account')
  }
  return {
    manifest: parsed as CloudBackupManifest,
    backupKey,
    nextOffset: HEADER_SIZE + encryptedLength,
  }
}

export async function readCloudBackupChunk(
  file: File,
  offset: number,
  expectedLength: number,
): Promise<{ ciphertext: ArrayBuffer; nextOffset: number }> {
  if (!Number.isSafeInteger(expectedLength) || expectedLength < 16 || expectedLength > 4 * 1024 * 1024 + 16) {
    throw new Error('Cloud backup contains an invalid chunk length')
  }
  if (offset + 4 + expectedLength > file.size) throw new Error('Cloud backup is truncated')
  const lengthBytes = new Uint8Array(await file.slice(offset, offset + 4).arrayBuffer())
  const actualLength = new DataView(lengthBytes.buffer).getUint32(0)
  if (actualLength !== expectedLength) throw new Error('Cloud backup chunk order or length is invalid')
  const ciphertext = await file.slice(offset + 4, offset + 4 + actualLength).arrayBuffer()
  return { ciphertext, nextOffset: offset + 4 + actualLength }
}

export function cloudBackupChunkPrefix(length: number): Uint8Array {
  const prefix = new Uint8Array(4)
  new DataView(prefix.buffer).setUint32(0, length)
  return prefix
}
