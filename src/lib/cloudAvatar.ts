/**
 * Cloud avatar orchestration.
 *
 * The actual Cloud storage operations are injected through {@link CloudAvatarStore}
 * so the replacement/removal sequencing can be tested without a Supabase/R2
 * backend. The Cloud Vault component implements the store on top of the existing
 * encrypted chunk upload/download pipeline.
 */

export interface CloudAvatarStore {
  createId(): string
  /** Reload the encrypted item list so newly uploaded records are visible. */
  refresh(): Promise<void>
  uploadAvatar(bytes: Uint8Array, mimeType: string, id: string): Promise<void>
  readAvatar(id: string): Promise<{ bytes: Uint8Array; mimeType: string }>
  readPointerId(): Promise<string | null>
  ensurePointer(): Promise<void>
  writePointerId(id: string): Promise<void>
  deletePointer(): Promise<void>
  listAvatarIds(): Promise<string[]>
  deleteItem(id: string): Promise<void>
}

export interface CloudAvatar {
  bytes: Uint8Array
  mimeType: string
  id: string
}

/**
 * Reads the active avatar through the encrypted pointer. Returns null when no
 * avatar is configured or the pointer/avatar data cannot be read.
 */
export async function loadCloudAvatar(store: CloudAvatarStore): Promise<CloudAvatar | null> {
  const id = await store.readPointerId()
  if (!id) return null
  try {
    const avatar = await store.readAvatar(id)
    return { ...avatar, id }
  } catch {
    return null
  }
}

/**
 * Replaces the avatar without ever removing the previous one first.
 *
 * 1. Upload the new avatar under a unique ID.
 * 2. Reload and verify the new record decrypts with the expected size.
 * 3. Atomically update the encrypted pointer to the new ID.
 * 4. Only then delete the previous avatar.
 *
 * If any step fails, the new record is cleaned up and the old avatar remains
 * active. A failure while deleting the old avatar is non-fatal because the
 * pointer already references the new avatar.
 */
export async function replaceCloudAvatar(
  store: CloudAvatarStore,
  bytes: Uint8Array,
  mimeType: string,
): Promise<CloudAvatar> {
  const previous = await loadCloudAvatar(store)
  const id = store.createId()
  try {
    await store.uploadAvatar(bytes, mimeType, id)
    await store.refresh()
    const verified = await store.readAvatar(id)
    if (!verified || verified.bytes.byteLength !== bytes.byteLength) {
      throw new Error('Avatar verification failed: size mismatch.')
    }
    await store.ensurePointer()
    await store.writePointerId(id)
  } catch (cause) {
    try {
      await store.deleteItem(id)
    } catch {
      // Best-effort cleanup of the incomplete record.
    }
    throw cause
  }

  if (previous && previous.id !== id) {
    try {
      await store.deleteItem(previous.id)
    } catch {
      // The pointer already references the new avatar; an orphan is harmless.
    }
  }

  return { bytes, mimeType, id }
}

/**
 * Removes the pointer and all avatar records. If the pointer cannot be
 * removed, the existing avatar is left intact and the error is surfaced.
 */
export async function removeCloudAvatar(store: CloudAvatarStore): Promise<void> {
  const pointerId = await store.readPointerId()
  if (!pointerId) {
    const ids = await store.listAvatarIds()
    await Promise.all(ids.map((id) => store.deleteItem(id).catch(() => undefined)))
    return
  }

  await store.deletePointer()
  const ids = await store.listAvatarIds()
  for (const id of ids) {
    try {
      await store.deleteItem(id)
    } catch {
      // Orphaned ciphertext cleanup is best effort; the avatar is already unlinked.
    }
  }
}