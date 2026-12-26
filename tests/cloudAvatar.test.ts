import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  loadCloudAvatar,
  removeCloudAvatar,
  replaceCloudAvatar,
  type CloudAvatarStore,
} from '../src/lib/cloudAvatar.ts'

function createMockStore() {
  const avatars = new Map<string, { bytes: Uint8Array; mimeType: string }>()
  let pointerId: string | null = null
  let pointerActiveId: string | null = null
  let pointerExists = false
  const operations: string[] = []

  const store: CloudAvatarStore = {
    createId: () => `avatar-${Math.random().toString(36).slice(2)}`,
    async refresh() {
      operations.push('refresh')
    },
    async uploadAvatar(bytes, mimeType, id) {
      operations.push(`upload:${id}`)
      avatars.set(id, { bytes, mimeType })
    },
    async readAvatar(id) {
      operations.push(`read:${id}`)
      const entry = avatars.get(id)
      if (!entry) throw new Error('not found')
      return { bytes: entry.bytes, mimeType: entry.mimeType }
    },
    async readPointerId() {
      return pointerExists ? pointerActiveId : null
    },
    async ensurePointer() {
      if (pointerExists) return
      pointerId = `pointer-${Math.random().toString(36).slice(2)}`
      pointerExists = true
      operations.push(`ensure-pointer:${pointerId}`)
    },
    async writePointerId(id) {
      operations.push(`write-pointer:${id}`)
      pointerActiveId = id
    },
    async deletePointer() {
      operations.push('delete-pointer')
      pointerExists = false
      pointerActiveId = null
    },
    async listAvatarIds() {
      return [...avatars.keys()]
    },
    async deleteItem(id) {
      operations.push(`delete:${id}`)
      avatars.delete(id)
    },
  }

  return { store, operations, avatars, getPointerId: () => pointerId, getPointerActive: () => pointerActiveId }
}

const png = new Uint8Array([1, 2, 3, 4])
const png2 = new Uint8Array([5, 6, 7, 8])

test('loadCloudAvatar returns null when no avatar is configured', async () => {
  const { store } = createMockStore()
  assert.strictEqual(await loadCloudAvatar(store), null)
})

test('replaceCloudAvatar uploads, verifies, switches pointer, then deletes the old avatar', async () => {
  const { store, operations } = createMockStore()
  await store.uploadAvatar(png, 'image/png', 'old-id')
  await store.ensurePointer()
  await store.writePointerId('old-id')

  const result = await replaceCloudAvatar(store, png2, 'image/webp')
  assert.deepStrictEqual(result.bytes, png2)
  assert.strictEqual(result.mimeType, 'image/webp')
  assert.ok(result.id !== 'old-id')

  const loaded = await loadCloudAvatar(store)
  assert.ok(loaded)
  assert.deepStrictEqual(loaded!.bytes, png2)
  assert.strictEqual(loaded!.mimeType, 'image/webp')

  const uploadIndex = operations.findIndex((entry) => entry.startsWith('upload:') && entry !== 'upload:old-id')
  const readIndex = operations.findIndex((entry) => entry.startsWith('read:') && !entry.includes('old-id'))
  const writeIndex = operations.findIndex((entry) => entry.startsWith('write-pointer:avatar-'))
  const deleteIndex = operations.findIndex((entry) => entry.startsWith('delete:'))
  assert.ok(uploadIndex >= 0)
  assert.ok(readIndex >= 0)
  assert.ok(writeIndex >= 0)
  assert.ok(deleteIndex >= 0)
  assert.ok(readIndex < writeIndex, 'new avatar must be verified before switching the pointer')
  assert.ok(writeIndex < deleteIndex, 'old avatar must be deleted only after the pointer switches')
  assert.ok(!operations.includes('delete:old-id') || deleteIndex > writeIndex)
})

test('replaceCloudAvatar cleans up the new record when verification fails', async () => {
  const { store } = createMockStore()
  const failingStore: CloudAvatarStore = {
    ...store,
    async readAvatar() {
      throw new Error('verification failed')
    },
  }
  await assert.rejects(replaceCloudAvatar(failingStore, png2, 'image/webp'))
  const loaded = await loadCloudAvatar(store)
  assert.strictEqual(loaded, null)
})

test('replaceCloudAvatar keeps the previous avatar when the upload fails', async () => {
  const { store } = createMockStore()
  await store.uploadAvatar(png, 'image/png', 'old-id')
  await store.ensurePointer()
  await store.writePointerId('old-id')

  const failingStore: CloudAvatarStore = {
    ...store,
    async uploadAvatar() {
      throw new Error('upload failed')
    },
  }
  await assert.rejects(replaceCloudAvatar(failingStore, png2, 'image/webp'))
  const loaded = await loadCloudAvatar(store)
  assert.ok(loaded)
  assert.deepStrictEqual(loaded!.bytes, png)
})

test('removeCloudAvatar unlinks the pointer and deletes all avatar records', async () => {
  const { store } = createMockStore()
  await store.uploadAvatar(png, 'image/png', 'old-id')
  await store.ensurePointer()
  await store.writePointerId('old-id')

  await removeCloudAvatar(store)
  assert.strictEqual(await loadCloudAvatar(store), null)
  assert.deepStrictEqual(await store.listAvatarIds(), [])
})

test('removeCloudAvatar leaves the old avatar intact when the pointer cannot be removed', async () => {
  const { store } = createMockStore()
  await store.uploadAvatar(png, 'image/png', 'old-id')
  await store.ensurePointer()
  await store.writePointerId('old-id')

  const failingStore: CloudAvatarStore = {
    ...store,
    async deletePointer() {
      throw new Error('pointer delete failed')
    },
  }
  await assert.rejects(removeCloudAvatar(failingStore))
  const loaded = await loadCloudAvatar(store)
  assert.ok(loaded)
  assert.deepStrictEqual(loaded!.bytes, png)
})