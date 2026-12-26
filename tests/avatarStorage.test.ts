import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import * as vault from '../src/lib/localVault.ts'
import {
  createAvatarObjectUrl,
  loadLocalAvatar,
  removeLocalAvatar,
  revokeAvatarObjectUrl,
  saveLocalAvatar,
} from '../src/lib/avatarStorage.ts'
import { randomBytes } from '../src/lib/crypto.ts'

const databaseName = 'ashraful-vault-local'
const png1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const png2 = Buffer.concat([png1, Buffer.from('second-avatar')])

async function clearDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('Could not clear test vault'))
    request.onblocked = () => reject(new Error('Test vault database deletion was blocked'))
  })
}

async function setupVault() {
  await clearDatabase()
  const key = await vault.initializeLocalVault('avatar integration test password')
  const fingerprint = await vault.getVaultFingerprint()
  return { key, fingerprint }
}

async function avatarRecordCount(): Promise<number> {
  const records = await vault.listEncryptedRecords()
  return records.filter((record) => record.id === 'avatar' || record.id === 'avatar-pointer' || record.id.startsWith('avatar-')).length
}

test('avatar save, load, safe replacement and remove work through encrypted records', async () => {
  const { key } = await setupVault()

  assert.strictEqual(await loadLocalAvatar(key), null)

  await saveLocalAvatar(key, png1, 'image/png')
  const first = await loadLocalAvatar(key)
  assert.ok(first)
  assert.deepStrictEqual(Buffer.from(first!.bytes), png1)
  assert.strictEqual(first!.mimeType, 'image/png')

  const pointerBefore = (await vault.listEncryptedRecords()).find((record) => record.id === 'avatar-pointer')
  assert.ok(pointerBefore, 'a pointer record should be created')

  await saveLocalAvatar(key, png2, 'image/png')
  const second = await loadLocalAvatar(key)
  assert.ok(second)
  assert.deepStrictEqual(Buffer.from(second!.bytes), png2)

  const records = await vault.listEncryptedRecords()
  const pointer = records.find((record) => record.id === 'avatar-pointer')
  assert.ok(pointer)
  const pointerMetadata = await vault.decryptRecordMetadata<{ activeId?: string }>(key, pointer)
  assert.ok(pointerMetadata?.activeId)
  assert.ok(records.some((record) => record.id === pointerMetadata.activeId), 'pointer should reference the saved avatar')
  assert.strictEqual(await avatarRecordCount(), 2, 'one avatar image plus one pointer')

  // The previous avatar image must not be the active one.
  assert.notStrictEqual(pointerMetadata.activeId, 'avatar')

  await removeLocalAvatar()
  assert.strictEqual(await loadLocalAvatar(key), null)
  assert.strictEqual(await avatarRecordCount(), 0)
})

test('failed avatar replacement preserves the previous avatar and writes no orphan', async () => {
  const { key } = await setupVault()
  await saveLocalAvatar(key, png1, 'image/png')
  const before = await vault.listEncryptedRecords()
  const beforeCount = before.length

  // A key that can decrypt but not encrypt makes the new write fail before
  // anything is persisted; the old avatar must remain intact.
  const badKey = await crypto.subtle.importKey('raw', randomBytes(32), { name: 'AES-GCM' }, false, ['decrypt'])
  await assert.rejects(saveLocalAvatar(badKey, png2, 'image/png'))

  const after = await vault.listEncryptedRecords()
  assert.strictEqual(after.length, beforeCount, 'failed replacement should not add records')
  const current = await loadLocalAvatar(key)
  assert.ok(current)
  assert.deepStrictEqual(Buffer.from(current!.bytes), png1)
})

test('legacy avatar image record remains readable and is replaced safely', async () => {
  const { key, fingerprint } = await setupVault()
  await vault.saveEncryptedFile(
    key,
    'avatar',
    new Blob([png1]),
    { name: 'avatar.png', bytes: png1.byteLength, type: 'image/png', starred: false, trashed: false },
    fingerprint,
  )
  const legacy = await loadLocalAvatar(key)
  assert.ok(legacy)
  assert.deepStrictEqual(Buffer.from(legacy!.bytes), png1)

  await saveLocalAvatar(key, png2, 'image/png')
  const updated = await loadLocalAvatar(key)
  assert.ok(updated)
  assert.deepStrictEqual(Buffer.from(updated!.bytes), png2)
  const records = await vault.listEncryptedRecords()
  assert.ok(!records.some((record) => record.id === 'avatar'), 'legacy image should be removed after the pointer is active')
  assert.ok(records.some((record) => record.id === 'avatar-pointer'))
})

test('avatar object URLs are created and revoked explicitly', async () => {
  const created: string[] = []
  const revoked: string[] = []
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = ((blob: Blob) => {
    const url = originalCreate(blob)
    created.push(url)
    return url
  }) as typeof URL.createObjectURL
  URL.revokeObjectURL = ((url: string) => {
    revoked.push(url)
    originalRevoke(url)
  }) as typeof URL.revokeObjectURL

  try {
    const url = createAvatarObjectUrl(png1, 'image/png')
    assert.ok(url.startsWith('blob:'))
    assert.strictEqual(created.length, 1)
    revokeAvatarObjectUrl(url)
    assert.deepStrictEqual(revoked, [url])
    revokeAvatarObjectUrl(null)
    assert.strictEqual(revoked.length, 1)
  } finally {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
  }
})

test('avatar storage never writes plaintext to localStorage or sessionStorage', async () => {
  const { key } = await setupVault()
  const storageKeys: string[] = []
  const originalStorage = {
    setItem: Storage.prototype.setItem,
    getItem: Storage.prototype.getItem,
    removeItem: Storage.prototype.removeItem,
  }
  Storage.prototype.setItem = function setItem(this: Storage, key: string) {
    storageKeys.push(key)
    originalStorage.setItem.call(this, key)
  }
  Storage.prototype.getItem = function getItem(this: Storage, key: string) {
    storageKeys.push(key)
    return originalStorage.getItem.call(this, key)
  }
  Storage.prototype.removeItem = function removeItem(this: Storage, key: string) {
    storageKeys.push(key)
    originalStorage.removeItem.call(this, key)
  }

  try {
    await saveLocalAvatar(key, png1, 'image/png')
    await loadLocalAvatar(key)
    await saveLocalAvatar(key, png2, 'image/png')
    await removeLocalAvatar()
  } finally {
    Storage.prototype.setItem = originalStorage.setItem
    Storage.prototype.getItem = originalStorage.getItem
    Storage.prototype.removeItem = originalStorage.removeItem
  }

  assert.deepStrictEqual(storageKeys, [])
  assert.ok(!(await loadLocalAvatar(key)))
})