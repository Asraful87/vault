import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createCloudTransferGateway, type CloudTransport } from '../src/lib/cloudTransfer.ts'
import { randomBytes } from '../src/lib/crypto.ts'
import type { CloudApiItem } from '../src/lib/cloudApi.ts'

const OWNER = 'owner-123'

interface StoredItem {
  record: CloudApiItem
  chunks: ArrayBuffer[]
}

function createFakeCloud() {
  const items = new Map<string, StoredItem>()
  const favorites = new Set<string>()
  const manifests: Array<Record<string, unknown>> = []
  const calls: string[] = []
  let uploadCounter = 0

  const toRecord = (stored: StoredItem): CloudApiItem => stored.record

  const transport: CloudTransport = {
    json: async (path, token, init = {}) => {
      const method = init.method ?? 'GET'
      calls.push(`${method} ${path}`)
      if (path === 'items' && method === 'GET') {
        return [...items.values()].map(toRecord)
      }
      if (path === 'items' && method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        manifests.push(body)
        items.set(body.id as string, {
          record: {
            id: body.id as string,
            item_kind: body.item_kind as 'file' | 'folder',
            status: 'complete',
            parent_id: (body.parent_id as string | null) ?? null,
            parent_indexed: true,
            encrypted_metadata: body.encrypted_metadata as string,
            metadata_iv: body.metadata_iv as string,
            chunk_count: Number(body.chunk_count ?? 0),
            chunk_size: Number(body.chunk_size ?? 0),
            data_length: Number(body.data_length ?? 0),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          chunks: [],
        })
        return undefined
      }
      if (path === 'uploads' && method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        manifests.push(body)
        items.set(body.id as string, {
          record: {
            id: body.id as string,
            item_kind: 'file',
            status: 'uploading',
            parent_id: (body.parent_id as string | null) ?? null,
            parent_indexed: true,
            encrypted_metadata: body.encrypted_metadata as string,
            metadata_iv: body.metadata_iv as string,
            chunk_count: Number(body.chunk_count),
            chunk_size: Number(body.chunk_size),
            data_length: Number(body.data_length),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          chunks: [],
        })
        return undefined
      }
      if (path === 'items/favorites' && method === 'GET') {
        return [...favorites].map((id) => ({ id }) as CloudApiItem)
      }
      if (/\/favorite$/.test(path) && method === 'POST') {
        const id = path.split('/')[1]!
        if (favorites.has(id)) favorites.delete(id)
        else favorites.add(id)
        return undefined
      }
      const uploadMatch = path.match(/^uploads\/([0-9a-f-]+)$/)
      if (uploadMatch && method === 'DELETE') {
        const id = uploadMatch[1]!
        items.delete(id)
        return undefined
      }
      const chunkMatch = path.match(/^uploads\/([0-9a-f-]+)\/chunks\/(\d+)$/)
      if (chunkMatch && method === 'PUT') {
        const id = chunkMatch[1]!
        const stored = items.get(id)
        if (!stored) throw new Error('Upload manifest is missing')
        stored.chunks.push(init.body as ArrayBuffer)
        if (stored.chunks.length > stored.record.chunk_count) {
          throw new Error('Fake cloud received more chunks than the manifest')
        }
        return undefined
      }
      const completeMatch = path.match(/^uploads\/([0-9a-f-]+)\/complete$/)
      if (completeMatch && method === 'POST') {
        const id = completeMatch[1]!
        const stored = items.get(id)
        if (!stored) throw new Error('Upload manifest is missing')
        if (stored.chunks.length !== stored.record.chunk_count) {
          throw new Error('Upload is incomplete')
        }
        stored.record.status = 'complete'
        uploadCounter += 1
        return undefined
      }
      const itemMatch = path.match(/^items\/([0-9a-f-]+)$/)
      if (itemMatch && method === 'DELETE') {
        items.delete(itemMatch[1]!)
        return undefined
      }
      throw new Error(`Unexpected fake cloud request: ${method} ${path}`)
    },
    binary: async (path) => {
      const match = path.match(/^items\/([0-9a-f-]+)\/chunks\/(\d+)$/)
      if (!match) throw new Error(`Unexpected fake binary request: ${path}`)
      const stored = items.get(match[1]!)
      if (!stored) throw new Error('Cloud item not found')
      return stored.chunks[Number(match[2])]!
    },
  }

  return { transport, items, manifests, calls, favorites, get uploadCount() { return uploadCounter } }
}

async function createGateway(fake: ReturnType<typeof createFakeCloud>, token: string | (() => string | null) = () => 'token') {
  return createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: await crypto.subtle.importKey('raw', randomBytes(32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']),
    getAccessToken: typeof token === 'function' ? token : () => token,
    transport: fake.transport,
  })
}

function bytes(value: number, seed = 1): Uint8Array {
  const result = new Uint8Array(value)
  for (let index = 0; index < value; index += 1) result[index] = (index * seed + seed) % 256
  return result
}

test('creates folders and files with Cloud-compatible manifests and verifies content', async () => {
  const fake = createFakeCloud()
  const gateway = await createGateway(fake)

  const folderId = '11111111-1111-4111-8111-111111111111'
  await gateway.createFolder({
    id: folderId,
    name: 'Docs',
    parentId: null,
    keywords: ['alpha', 'beta'],
    modified: '2026-01-02T03:04:05.000Z',
    migrationSourceId: 'local-folder',
    migrationFingerprint: 'folder-fp',
  })

  const fileId = '22222222-2222-4222-8222-222222222222'
  const content = bytes(5 * 1024 * 1024 + 123, 7)
  const handle = await gateway.createFile({
    id: fileId,
    name: 'big.bin',
    type: 'application/octet-stream',
    bytes: content.byteLength,
    modified: '2026-01-03T00:00:00.000Z',
    parentId: folderId,
    keywords: ['file'],
    avatarRole: undefined,
    migrationSourceId: 'local-file',
    migrationFingerprint: 'file-fp',
  })

  assert.equal(handle.chunkCount, 2)
  assert.equal(handle.bytes, content.byteLength)
  assert.equal(handle.metadata.chunkSize, 4 * 1024 * 1024)
  assert.equal(handle.metadata.chunkIvs.length, 2)
  assert.equal(handle.metadata.migrationSourceId, 'local-file')

  const manifest = fake.manifests.find((entry) => entry.id === fileId)!
  assert.equal(manifest.item_kind, 'file')
  assert.equal(manifest.parent_id, folderId)
  assert.equal(manifest.chunk_count, 2)
  assert.equal(manifest.chunk_size, 4 * 1024 * 1024)
  assert.equal(manifest.data_length, content.byteLength)

  for (let index = 0; index < handle.chunkCount; index += 1) {
    const start = index * 4 * 1024 * 1024
    const plaintext = content.slice(start, start + 4 * 1024 * 1024)
    await handle.uploadChunk(index, plaintext)
    assert.equal(fake.items.get(fileId)!.chunks[index]!.byteLength, plaintext.byteLength + 16)
  }

  await assert.rejects(handle.readCipherChunk(0))
  await handle.complete()

  const actual = await gateway.getItemMetadata(fileId)
  assert.equal(actual.id, fileId)
  assert.equal(actual.itemKind, 'file')
  assert.equal(actual.metadata.kind, 'file')
  assert.equal(actual.metadata.name, 'big.bin')
  assert.equal(actual.metadata.bytes, content.byteLength)
  assert.equal(actual.metadata.parentId, folderId)
  assert.deepEqual(actual.metadata.keywords, ['file'])
  assert.equal(actual.metadata.migrationSourceId, 'local-file')
  assert.equal(actual.metadata.migrationFingerprint, 'file-fp')

  for (let index = 0; index < handle.chunkCount; index += 1) {
    const start = index * 4 * 1024 * 1024
    const expected = content.slice(start, start + 4 * 1024 * 1024)
    const plaintext = await handle.decryptChunk(index, await handle.readCipherChunk(index))
    assert.deepEqual(new Uint8Array(plaintext), expected)
  }

  const folder = await gateway.getItemMetadata(folderId)
  assert.equal(folder.metadata.kind, 'folder')
  assert.equal(folder.metadata.name, 'Docs')
  assert.deepEqual(folder.metadata.keywords, ['alpha', 'beta'])
  assert.equal(folder.metadata.migrationSourceId, 'local-folder')
})

test('supports zero-byte files with one empty chunk', async () => {
  const fake = createFakeCloud()
  const gateway = await createGateway(fake)
  const fileId = '33333333-3333-4333-8333-333333333333'
  const handle = await gateway.createFile({
    id: fileId,
    name: 'empty.txt',
    type: 'text/plain',
    bytes: 0,
    modified: '2026-01-01T00:00:00.000Z',
    parentId: null,
    keywords: [],
    migrationSourceId: 'local-empty',
    migrationFingerprint: 'empty-fp',
  })
  assert.equal(handle.chunkCount, 1)
  await handle.uploadChunk(0, new Uint8Array(0))
  await handle.complete()
  const plaintext = new Uint8Array(await handle.decryptChunk(0, await handle.readCipherChunk(0)))
  assert.equal(plaintext.byteLength, 0)
  const actual = await gateway.getItemMetadata(fileId)
  assert.equal(actual.metadata.bytes, 0)
  assert.equal(actual.metadata.chunkIvs.length, 1)
})

test('cancels an incomplete upload and blocks completion after cancellation', async () => {
  const fake = createFakeCloud()
  const gateway = await createGateway(fake)
  const handle = await gateway.createFile({
    id: '44444444-4444-4444-8444-444444444444',
    name: 'partial.bin',
    type: 'application/octet-stream',
    bytes: 10 * 1024 * 1024,
    modified: '2026-01-01T00:00:00.000Z',
    parentId: null,
    keywords: [],
    migrationSourceId: 'local-partial',
    migrationFingerprint: 'partial-fp',
  })
  await handle.uploadChunk(0, new Uint8Array(4 * 1024 * 1024))
  await handle.cancel()
  assert.ok(!fake.items.has('44444444-4444-4444-8444-444444444444'))
  await assert.rejects(handle.complete())
  await assert.rejects(handle.uploadChunk(1, new Uint8Array(4 * 1024 * 1024)))
})

test('sets favorites without toggling already-favorited items', async () => {
  const fake = createFakeCloud()
  const gateway = await createGateway(fake)
  const id = '55555555-5555-4555-8555-555555555555'
  await gateway.createFile({
    id,
    name: 'star.txt',
    type: 'text/plain',
    bytes: 3,
    modified: '2026-01-01T00:00:00.000Z',
    parentId: null,
    keywords: [],
    migrationSourceId: 'local-star',
    migrationFingerprint: 'star-fp',
  })
  const before = fake.calls.filter((call) => call.startsWith('POST') && call.includes('/favorite')).length
  await gateway.setFavorite(id, true)
  assert.equal(fake.favorites.has(id), true)
  await gateway.setFavorite(id, true)
  assert.equal(fake.calls.filter((call) => call.startsWith('POST') && call.includes('/favorite')).length, before + 1)
  await gateway.setFavorite(id, false)
  assert.equal(fake.favorites.has(id), false)
  await gateway.setFavorite(id, false)
  assert.equal(fake.calls.filter((call) => call.startsWith('POST') && call.includes('/favorite')).length, before + 2)
})

test('stops immediately when the cloud session is missing', async () => {
  const fake = createFakeCloud()
  const gateway = await createGateway(fake, () => null)
  await assert.rejects(gateway.createFolder({
    id: '66666666-6666-4666-8666-666666666666',
    name: 'No session',
    parentId: null,
    keywords: [],
    modified: '2026-01-01T00:00:00.000Z',
    migrationSourceId: 'local',
    migrationFingerprint: 'fp',
  }), /session has expired/)
  assert.equal(fake.calls.length, 0)
})

test('listItems decrypts and returns parent metadata for complete items', async () => {
  const fake = createFakeCloud()
  const gateway = await createGateway(fake)
  const folderId = '77777777-7777-4777-8777-777777777777'
  await gateway.createFolder({
    id: folderId,
    name: 'Root',
    parentId: null,
    keywords: [],
    modified: '2026-01-01T00:00:00.000Z',
    migrationSourceId: 'local-root',
    migrationFingerprint: 'root-fp',
  })
  const fileId = '88888888-8888-4888-8888-888888888888'
  const handle = await gateway.createFile({
    id: fileId,
    name: 'child.txt',
    type: 'text/plain',
    bytes: 5,
    modified: '2026-01-02T00:00:00.000Z',
    parentId: folderId,
    keywords: [],
    migrationSourceId: 'local-child',
    migrationFingerprint: 'child-fp',
  })
  await handle.uploadChunk(0, new TextEncoder().encode('hello'))
  await handle.complete()

  const items = await gateway.listItems()
  assert.equal(items.length, 2)
  const file = items.find((item) => item.id === fileId)!
  assert.equal(file.metadata.name, 'child.txt')
  assert.equal(file.metadata.parentId, folderId)
  const folder = items.find((item) => item.id === folderId)!
  assert.equal(folder.metadata.kind, 'folder')
  assert.equal(folder.metadata.name, 'Root')
})