import { decryptAesGcm, deriveAesKey, encryptAesGcm, randomBytes } from './crypto.ts'

export const CLOUD_KDF_ITERATIONS = 600_000
export const CLOUD_CHUNK_SIZE = 4 * 1024 * 1024

export interface CloudKeyConfig {
  format_version: 1
  kdf_salt: string
  wrapped_vmk: string
  wrap_iv: string
  kdf_iterations: number
  recovery_wrapped_vmk: string
  recovery_iv: string
  pending_kdf_salt?: string | null
  pending_wrapped_vmk?: string | null
  pending_wrap_iv?: string | null
  pending_kdf_iterations?: number | null
}

export interface CloudFileMetadata {
  kind: 'file'
  name: string
  type: string
  bytes: number
  modified: string
  parentId?: string
  /** Optional encrypted custom search aliases. Omitted in older records. */
  keywords?: string[]
  starred?: boolean
  pinned?: boolean
  tags?: string[]
  /** SHA-256 hex digest of decrypted file content (client-side, stored encrypted). */
  contentFingerprint?: string
  /** The `modified` timestamp at which contentFingerprint was computed. */
  fingerprintModified?: string
  /** Expiry date as ISO YYYY-MM-DD. */
  expiryDate?: string | null
  reminderEnabled?: boolean
  reminderDays?: number[]
  documentCategory?: string
  avatarRole?: 'avatar' | 'avatar-pointer'
  /** Active avatar file ID for encrypted avatar-pointer records. */
  activeId?: string
  chunkSize: number
  chunkIvs: string[]
  wrappedDek: string
  dekIv: string
  migrationSourceId?: string
  migrationFingerprint?: string
}

export interface CloudFolderMetadata {
  kind: 'folder'
  name: string
  parentId?: string
  /** Optional encrypted custom search aliases. Omitted in older records. */
  keywords?: string[]
  modified: string
  starred?: boolean
  pinned?: boolean
  tags?: string[]
  expiryDate?: string | null
  reminderEnabled?: boolean
  reminderDays?: number[]
  documentCategory?: string
  migrationSourceId?: string
  migrationFingerprint?: string
}

export type CloudMetadata = CloudFileMetadata | CloudFolderMetadata

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

export function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

const RECOVERY_CREDENTIAL_TIMESTAMP = /^\d{8}-\d{6}-[0-9A-Za-z]{4}-[0-9A-Za-z]{4}$/

export function decodeRecoveryCredential(value: string): Uint8Array {
  const normalized = value.trim().replace(/\s+/g, '')
  if (RECOVERY_CREDENTIAL_TIMESTAMP.test(normalized)) {
    throw new Error('Recovery credential looks like a date/time stamp, not a key. Use the credential shown when the vault was created.')
  }
  const base64 = normalized.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  if (!/^[A-Za-z0-9+/]+$/.test(base64) || base64.length < 43 || base64.length > 44) {
    throw new Error('Recovery credential is invalid. Use the credential shown when the vault was created.')
  }
  try {
    const bytes = decodeBase64(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
    if (bytes.byteLength !== 32) {
      throw new Error('Recovery credential is invalid. Use the credential shown when the vault was created.')
    }
    return bytes
  } catch {
    throw new Error('Recovery credential is invalid. Use the credential shown when the vault was created.')
  }
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

export function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function wrapAdditionalData(ownerId: string): Uint8Array {
  return encoder.encode(`cloud-vmk-wrap:v1:${ownerId}`)
}

function metadataAdditionalData(ownerId: string, itemId: string, kind: CloudMetadata['kind']): Uint8Array {
  return encoder.encode(`cloud-metadata:v1:${ownerId}:${itemId}:${kind}`)
}

function dekAdditionalData(ownerId: string, itemId: string): Uint8Array {
  return encoder.encode(`cloud-dek-wrap:v1:${ownerId}:${itemId}`)
}

function recoveryAdditionalData(ownerId: string): Uint8Array {
  return encoder.encode(`cloud-vmk-recovery:v1:${ownerId}`)
}

function backupVmkAdditionalData(ownerId: string): Uint8Array {
  return encoder.encode(`cloud-backup-vmk:v1:${ownerId}`)
}

async function passwordWrapper(
  password: string,
  ownerId: string,
  vmkBytes: Uint8Array,
): Promise<Pick<CloudKeyConfig, 'kdf_salt' | 'wrapped_vmk' | 'wrap_iv' | 'kdf_iterations'>> {
  const salt = randomBytes(16)
  const wrappingKey = await deriveAesKey(password, salt, CLOUD_KDF_ITERATIONS)
  const wrapped = await encryptAesGcm(
    arrayBuffer(vmkBytes),
    wrappingKey,
    randomBytes(12),
    wrapAdditionalData(ownerId),
  )
  return {
    kdf_salt: encodeBase64(salt),
    wrapped_vmk: encodeBase64(new Uint8Array(wrapped.ciphertext)),
    wrap_iv: encodeBase64(wrapped.iv),
    kdf_iterations: CLOUD_KDF_ITERATIONS,
  }
}

function importCloudKey(vmkBytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', bytesToArrayBuffer(vmkBytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function createCloudKey(password: string, ownerId: string): Promise<{
  config: CloudKeyConfig
  key: CryptoKey
  recoveryCode: string
}> {
  return createCloudKeyFromVmk(password, ownerId, randomBytes(32))
}

export async function createCloudKeyFromVmk(
  password: string,
  ownerId: string,
  sourceVmk: Uint8Array,
): Promise<{ config: CloudKeyConfig; key: CryptoKey; recoveryCode: string }> {
  if (sourceVmk.byteLength !== 32) throw new Error('Cloud vault key has an invalid length')
  const vmkBytes = Uint8Array.from(sourceVmk)
  sourceVmk.fill(0)
  const recoveryBytes = randomBytes(32)
  const recoveryKey = await crypto.subtle.importKey(
    'raw',
    bytesToArrayBuffer(recoveryBytes),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  )
  const recoveryWrapper = await encryptAesGcm(
    arrayBuffer(vmkBytes),
    recoveryKey,
    randomBytes(12),
    recoveryAdditionalData(ownerId),
  )
  const wrapper = await passwordWrapper(password, ownerId, vmkBytes)
  const key = await importCloudKey(vmkBytes)
  vmkBytes.fill(0)
  const recoveryCode = encodeBase64(recoveryBytes)
  recoveryBytes.fill(0)
  return {
    config: {
      format_version: 1,
      ...wrapper,
      recovery_wrapped_vmk: encodeBase64(new Uint8Array(recoveryWrapper.ciphertext)),
      recovery_iv: encodeBase64(recoveryWrapper.iv),
    },
    key,
    recoveryCode,
  }
}

async function unwrapVmk(password: string, ownerId: string, config: CloudKeyConfig): Promise<Uint8Array> {
  const wrappingKey = await deriveAesKey(password, decodeBase64(config.kdf_salt), config.kdf_iterations)
  const vmkBytes = new Uint8Array(await decryptAesGcm(
    arrayBuffer(decodeBase64(config.wrapped_vmk)),
    wrappingKey,
    decodeBase64(config.wrap_iv),
    wrapAdditionalData(ownerId),
  ))
  if (vmkBytes.byteLength !== 32) throw new Error('Cloud vault key has an invalid length')
  return vmkBytes
}

export async function wrapCloudVmkForBackup(
  password: string,
  ownerId: string,
  config: CloudKeyConfig,
  backupKey: CryptoKey,
): Promise<{ wrappedVmk: string; iv: string }> {
  const vmkBytes = await unwrapVmk(password, ownerId, config)
  try {
    const wrapped = await encryptAesGcm(
      arrayBuffer(vmkBytes),
      backupKey,
      randomBytes(12),
      backupVmkAdditionalData(ownerId),
    )
    return {
      wrappedVmk: encodeBase64(new Uint8Array(wrapped.ciphertext)),
      iv: encodeBase64(wrapped.iv),
    }
  } finally {
    vmkBytes.fill(0)
  }
}

export async function recoverVmkFromBackup(
  backupKey: CryptoKey,
  ownerId: string,
  wrappedVmk: string,
  iv: string,
): Promise<Uint8Array> {
  const vmkBytes = new Uint8Array(await decryptAesGcm(
    arrayBuffer(decodeBase64(wrappedVmk)),
    backupKey,
    decodeBase64(iv),
    backupVmkAdditionalData(ownerId),
  ))
  if (vmkBytes.byteLength !== 32) throw new Error('Backup contains an invalid cloud vault key')
  return vmkBytes
}

export async function unlockCloudKey(
  password: string,
  ownerId: string,
  config: CloudKeyConfig,
): Promise<CryptoKey> {
  if (config.format_version !== 1) throw new Error('Unsupported cloud vault key format')
  const salt = decodeBase64(config.kdf_salt)
  const wrappingKey = await deriveAesKey(password, salt, config.kdf_iterations)
  const vmkBytes = new Uint8Array(await decryptAesGcm(
    arrayBuffer(decodeBase64(config.wrapped_vmk)),
    wrappingKey,
    decodeBase64(config.wrap_iv),
    wrapAdditionalData(ownerId),
  ))
  if (vmkBytes.byteLength !== 32) throw new Error('Cloud vault key has an invalid length')
  const key = await crypto.subtle.importKey('raw', bytesToArrayBuffer(vmkBytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  vmkBytes.fill(0)
  return key
}

export async function recoverCloudKey(
  recoveryCode: string,
  newPassword: string,
  ownerId: string,
  config: CloudKeyConfig,
): Promise<{ config: CloudKeyConfig; key: CryptoKey }> {
  const recoveryBytes = decodeRecoveryCredential(recoveryCode)
  if (recoveryBytes.byteLength !== 32) throw new Error('Recovery credential is invalid')
  const recoveryKey = await crypto.subtle.importKey(
    'raw',
    bytesToArrayBuffer(recoveryBytes),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  )
  recoveryBytes.fill(0)
  const vmkBytes = new Uint8Array(await decryptAesGcm(
    arrayBuffer(decodeBase64(config.recovery_wrapped_vmk)),
    recoveryKey,
    decodeBase64(config.recovery_iv),
    recoveryAdditionalData(ownerId),
  ))
  if (vmkBytes.byteLength !== 32) throw new Error('Recovered cloud vault key has an invalid length')
  const wrapper = await passwordWrapper(newPassword, ownerId, vmkBytes)
  const key = await importCloudKey(vmkBytes)
  vmkBytes.fill(0)
  return { config: { ...config, ...wrapper }, key }
}

export async function rewrapCloudKey(
  oldPassword: string,
  newPassword: string,
  ownerId: string,
  config: CloudKeyConfig,
): Promise<{ config: CloudKeyConfig; key: CryptoKey }> {
  const vmkBytes = await unwrapVmk(oldPassword, ownerId, config)
  try {
    const wrapper = await passwordWrapper(newPassword, ownerId, vmkBytes)
    const key = await importCloudKey(vmkBytes)
    return { config: { ...config, ...wrapper }, key }
  } finally {
    vmkBytes.fill(0)
  }
}

export async function encryptCloudMetadata(
  key: CryptoKey,
  ownerId: string,
  itemId: string,
  metadata: CloudMetadata,
): Promise<{ encrypted_metadata: string; metadata_iv: string }> {
  const envelope = await encryptAesGcm(
    encoder.encode(JSON.stringify(metadata)).buffer,
    key,
    randomBytes(12),
    metadataAdditionalData(ownerId, itemId, metadata.kind),
  )
  return {
    encrypted_metadata: encodeBase64(new Uint8Array(envelope.ciphertext)),
    metadata_iv: encodeBase64(envelope.iv),
  }
}

export async function decryptCloudMetadata(
  key: CryptoKey,
  ownerId: string,
  itemId: string,
  kind: CloudMetadata['kind'],
  encryptedMetadata: string,
  metadataIv: string,
): Promise<CloudMetadata> {
  const plaintext = await decryptAesGcm(
    arrayBuffer(decodeBase64(encryptedMetadata)),
    key,
    decodeBase64(metadataIv),
    metadataAdditionalData(ownerId, itemId, kind),
  )
  const value: unknown = JSON.parse(decoder.decode(plaintext))
  if (!value || typeof value !== 'object' || !('name' in value) || typeof value.name !== 'string') {
    throw new Error('Encrypted cloud metadata is malformed')
  }
  if (!('kind' in value) || value.kind !== kind) throw new Error('Cloud item type does not match its encrypted metadata')
  return value as CloudMetadata
}

export async function wrapCloudDek(
  key: CryptoKey,
  ownerId: string,
  itemId: string,
  dekBytes: Uint8Array,
): Promise<{ wrappedDek: string; dekIv: string }> {
  const envelope = await encryptAesGcm(
    arrayBuffer(dekBytes),
    key,
    randomBytes(12),
    dekAdditionalData(ownerId, itemId),
  )
  return {
    wrappedDek: encodeBase64(new Uint8Array(envelope.ciphertext)),
    dekIv: encodeBase64(envelope.iv),
  }
}

export async function unwrapCloudDek(
  key: CryptoKey,
  ownerId: string,
  itemId: string,
  wrappedDek: string,
  dekIv: string,
): Promise<CryptoKey> {
  const raw = new Uint8Array(await decryptAesGcm(
    arrayBuffer(decodeBase64(wrappedDek)),
    key,
    decodeBase64(dekIv),
    dekAdditionalData(ownerId, itemId),
  ))
  if (raw.byteLength !== 32) throw new Error('Encrypted file key has an invalid length')
  const fileKey = await crypto.subtle.importKey('raw', bytesToArrayBuffer(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  raw.fill(0)
  return fileKey
}
