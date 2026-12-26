import {
  decryptRecordData,
  decryptRecordMetadata,
  deleteEncryptedRecord,
  getVaultFingerprint,
  listEncryptedRecords,
  saveEncryptedFile,
  updateEncryptedRecordMetadata,
} from './localVault.ts'

const AVATAR_POINTER_ID = 'avatar-pointer'
const AVATAR_LEGACY_ID = 'avatar'
const AVATAR_ID_PREFIX = 'avatar-'

export interface LocalAvatar {
  bytes: Uint8Array
  mimeType: string
}

interface AvatarPointerMetadata {
  kind: 'avatar-pointer'
  activeId?: string
  name?: string
  type?: string
  bytes?: number
  starred?: boolean
  trashed?: boolean
}

function isImageMetadata(metadata: { type?: string; kind?: string } | undefined): boolean {
  if (!metadata) return false
  if (metadata.kind === 'avatar-pointer') return false
  return (metadata.type?.startsWith('image/') ?? false) || metadata.kind === 'avatar'
}

/**
 * Saves an encrypted avatar to the local vault.
 *
 * Safety: a new avatar record is written and verified under a unique ID before
 * the pointer is updated. The old avatar is only removed after the pointer
 * successfully references the new record. Any failure leaves the previous
 * avatar (and its pointer) untouched; the incomplete new record is cleaned up.
 */
export async function saveLocalAvatar(key: CryptoKey, bytes: Uint8Array, mimeType: string): Promise<void> {
  const fingerprint = await getVaultFingerprint()
  const records = await listEncryptedRecords()
  const pointer = records.find((record) => record.id === AVATAR_POINTER_ID)
  const newId = `${AVATAR_ID_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const metadata = {
    name: 'avatar.webp',
    bytes: bytes.byteLength,
    type: mimeType,
    starred: false,
    trashed: false,
    kind: 'avatar',
  }

  try {
    // 1. Encrypt and save the new avatar under a unique ID.
    await saveEncryptedFile(key, newId, new Blob([bytes as unknown as ArrayBufferView<ArrayBuffer>]), metadata, fingerprint)

    // 2. Read it back and verify it decrypts with the expected size.
    const saved = (await listEncryptedRecords()).find((record) => record.id === newId)
    if (!saved) throw new Error('Avatar record was not persisted.')
    const decrypted = await decryptRecordData(key, saved)
    if (new Uint8Array(decrypted).byteLength !== bytes.byteLength) {
      throw new Error('Avatar verification failed: size mismatch.')
    }
    const savedMetadata = await decryptRecordMetadata<{ type?: string }>(key, saved)
    if (!savedMetadata?.type) throw new Error('Avatar metadata verification failed.')

    // 3. Point the encrypted pointer at the verified new avatar.
    const nextPointer: AvatarPointerMetadata = {
      kind: 'avatar-pointer',
      name: 'avatar-pointer.json',
      type: 'application/json',
      bytes: 0,
      starred: false,
      trashed: false,
      activeId: newId,
    }
    if (pointer) {
      await updateEncryptedRecordMetadata(key, pointer, nextPointer, fingerprint)
    } else {
      await saveEncryptedFile(
        key,
        AVATAR_POINTER_ID,
        new Blob([new TextEncoder().encode('{}') as unknown as ArrayBufferView<ArrayBuffer>]),
        nextPointer,
        fingerprint,
      )
    }

    // 4. Only now remove the previous avatar image records.
    for (const record of records) {
      if (record.id === newId) continue
      if (record.id === AVATAR_POINTER_ID) continue
      const isPreviousAvatar = record.id === AVATAR_LEGACY_ID
        || record.id.startsWith(`${AVATAR_ID_PREFIX}`)
        || record.id === AVATAR_POINTER_ID
      if (!isPreviousAvatar) continue
      try {
        await deleteEncryptedRecord(record.id, fingerprint)
      } catch {
        // Removal of an obsolete avatar is non-fatal; the pointer is authoritative.
      }
    }
  } catch (error) {
    // Clean up the new record so a failed replacement cannot leave orphans.
    try {
      await deleteEncryptedRecord(newId, fingerprint)
    } catch {
      // Best-effort cleanup; the old avatar remains active.
    }
    throw error
  }
}

/**
 * Loads the encrypted avatar from the local vault.
 * Returns null when no avatar exists or the stored data is unreadable.
 */
export async function loadLocalAvatar(key: CryptoKey): Promise<LocalAvatar | null> {
  const records = await listEncryptedRecords()
  const pointer = records.find((record) => record.id === AVATAR_POINTER_ID)
  if (pointer) {
    try {
      const metadata = await decryptRecordMetadata<AvatarPointerMetadata>(key, pointer)
      const activeId = metadata?.activeId
      if (activeId) {
        const avatarRecord = records.find((record) => record.id === activeId)
        if (avatarRecord) {
          const avatarMetadata = await decryptRecordMetadata<{ type?: string; kind?: string }>(key, avatarRecord)
          if (isImageMetadata(avatarMetadata)) {
            const data = await decryptRecordData(key, avatarRecord)
            return {
              bytes: new Uint8Array(data),
              mimeType: avatarMetadata?.type ?? 'image/webp',
            }
          }
        }
      }
    } catch {
      // Fall through to the legacy layout below.
    }
  }

  // Backward compatibility: older vaults stored the image directly as 'avatar'.
  const legacy = records.find((record) => record.id === AVATAR_LEGACY_ID)
  if (legacy) {
    try {
      const metadata = await decryptRecordMetadata<{ type?: string; kind?: string }>(key, legacy)
      if (isImageMetadata(metadata)) {
        const data = await decryptRecordData(key, legacy)
        return {
          bytes: new Uint8Array(data),
          mimeType: metadata?.type ?? 'image/webp',
        }
      }
    } catch {
      return null
    }
  }

  return null
}

/**
 * Removes the avatar and its pointer from the local vault.
 */
export async function removeLocalAvatar(): Promise<void> {
  const fingerprint = await getVaultFingerprint()
  const records = await listEncryptedRecords()
  for (const record of records) {
    if (record.id !== AVATAR_POINTER_ID && record.id !== AVATAR_LEGACY_ID && !record.id.startsWith(AVATAR_ID_PREFIX)) continue
    try {
      await deleteEncryptedRecord(record.id, fingerprint)
    } catch {
      // Ignore missing records; removal is best effort.
    }
  }
}

export function createAvatarObjectUrl(bytes: Uint8Array, mimeType: string): string {
  const blob = new Blob([bytes as unknown as ArrayBufferView<ArrayBuffer>], { type: mimeType })
  return URL.createObjectURL(blob)
}

export function revokeAvatarObjectUrl(url: string | null): void {
  if (url) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      // Already revoked or unavailable; nothing to do.
    }
  }
}