import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  createCloudTransferGateway,
  type CloudTransport,
} from '../src/lib/cloudTransfer.ts'
import { decryptCloudMetadata, unwrapCloudDek, decodeBase64 } from '../src/lib/cloudCrypto.ts'
import { decryptFileChunk, encryptedChunkId } from '../src/lib/chunkCrypto.ts'
import { deterministicUuid, computeFingerprint, digestChunks } from '../src/lib/transferMetadata.ts'
import { runTransfer } from '../src/lib/transferEngine.ts'
import {
  TRANSFER_CHUNK_SIZE,
  type LocalTransferSource,
  type TransferNode,
} from '../src/lib/transferTypes.ts'
import type { CloudApiItem } from '../src/lib/cloudApi.ts'

const OWNER = 'owner-123'
const CHUNK = TRANSFER_CHUNK_SIZE

function node(options: {
  id: string
  kind?: 'file' | 'folder'
  name?: string
  parentId?: string | null
  bytes?: number
  starred?: boolean
  trashed?: boolean
  chunked?: boolean
  avatarRole?: TransferNode['avatarRole']
  activeId?: string | null
  keywords?: string[]
}): TransferNode {
  const kind = options.kind ?? 'file'
  return {
    id: options.id,
    kind,
    name: options.name ?? (kind === 'folder' ? 'Folder' : 'file.bin'),
    parentId: options.parentId ?? null,
    bytes: options.bytes ?? (kind === 'folder' ? 0 : 10),
    type: kind === 'folder' ? '' : 'application/octet-stream',
    modified: '2026-01-01T00:00:00.000Z',
    keywords: options.keywords ?? [],
    starred: options.starred ?? false,
    trashed: options.trashed ?? false,
    avatarRole: options.avatarRole ?? null,
    activeId: options.activeId ?? null,
    chunked: options.chunked ?? (kind === 'folder' ? false : true),
    chunkCount: 1,
    chunkSize: CHUNK,
    dataLength: options.bytes ?? 0,
  }
}

function pattern(size: number, seed = 1): Uint8Array {
  const result = new Uint8Array(size)
  for (let index = 0; index < size; index += 1) result[index] = (index * seed + seed) % 256
  return result
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

function createFakeSource(options: {
  nodes: TransferNode[]
  contents: Map<string, Uint8Array>
  digestOverrides?: Map<string, string>
  readOverrides?: Map<string, Uint8Array>
  abortAfter?: (node: TransferNode, chunks: number, abort: () => void) => void
}) {
  const controller = new AbortController()
  let closed = false
  const reads: string[] = []

  const source: LocalTransferSource = {
    listNodes() {
      if (closed) throw new Error('closed')
      return options.nodes
    },
    getNode(id) {
      return options.nodes.find((entry) => entry.id === id)
    },
    async contentDigest(target: TransferNode) {
      const override = options.digestOverrides?.get(target.id)
      if (override) return override
      const chunks: Uint8Array[] = []
      for await (const chunk of source.readContent(target)) chunks.push(chunk)
      return (await digestChunks(chunks)).digest
    },
    async fingerprint(target: TransferNode) {
      const digest = target.kind === 'file' && target.avatarRole !== 'avatar-pointer'
        ? await source.contentDigest(target)
        : null
      return computeFingerprint(OWNER, target, digest)
    },
    async *readContent(target: TransferNode) {
      if (closed) throw new Error('Local vault was closed')
      reads.push(target.id)
      if (target.avatarRole === 'avatar-pointer') {
        yield new Uint8Array(0)
        return
      }
      const content = options.readOverrides?.get(target.id) ?? options.contents.get(target.id)
      if (!content) throw new Error(`Missing test content for ${target.id}`)
      if (content.byteLength === 0) {
        yield new Uint8Array(0)
        return
      }
      let offset = 0
      while (offset < content.byteLength) {
        const slice = content.slice(offset, Math.min(offset + CHUNK, content.byteLength))
        offset += slice.byteLength
        yield slice
      }
    },
    async *readChunks(target: TransferNode, onProgress?) {
      let chunks = 0
      let uploaded = 0
      for await (const slice of source.readContent(target)) {
        chunks += 1
        uploaded += slice.byteLength
        onProgress?.(uploaded, target.bytes)
        options.abortAfter?.(target, chunks, () => controller.abort())
        yield slice
      }
    },
    async readFileBytes(target: TransferNode, maxBytes = 8 * 1024 * 1024) {
      if (target.bytes > maxBytes) throw new Error('too large')
      const chunks: Uint8Array[] = []
      for await (const chunk of source.readChunks(target)) chunks.push(chunk)
      return concat(chunks)
    },
    close() {
      closed = true
    },
  }

  return { source, controller, reads }
}

interface FakeCloud {
  transport: CloudTransport
  items: Map<string, { record: CloudApiItem; chunks: ArrayBuffer[] }>
  manifests: Array<Record<string, unknown>>
  calls: string[]
  favorites: Set<string>
  corrupt: Set<string>
  binary(path: string): Promise<ArrayBuffer>
}

function createFakeCloud() {
  const items = new Map<string, { record: CloudApiItem; chunks: ArrayBuffer[] }>()
  const manifests: Array<Record<string, unknown>> = []
  const calls: string[] = []
  const favorites = new Set<string>()
  const corrupt = new Set<string>()

  const transport: CloudTransport = {
    json: async (path, _token, init = {}) => {
      const method = init.method ?? 'GET'
      calls.push(`${method} ${path}`)
      if (path === 'items' && method === 'GET') return [...items.values()].map((entry) => entry.record)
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
      const uploadDelete = path.match(/^uploads\/([0-9a-f-]+)$/)
      if (uploadDelete && method === 'DELETE') {
        items.delete(uploadDelete[1]!)
        return undefined
      }
      const chunkPut = path.match(/^uploads\/([0-9a-f-]+)\/chunks\/(\d+)$/)
      if (chunkPut && method === 'PUT') {
        const id = chunkPut[1]!
        const stored = items.get(id)
        if (!stored) throw new Error('Missing manifest')
        stored.chunks.push(init.body as ArrayBuffer)
        if (stored.chunks.length > stored.record.chunk_count) throw new Error('Too many chunks')
        return undefined
      }
      const complete = path.match(/^uploads\/([0-9a-f-]+)\/complete$/)
      if (complete && method === 'POST') {
        const stored = items.get(complete[1]!)
        if (!stored || stored.chunks.length !== stored.record.chunk_count) {
          throw new Error('Incomplete upload')
        }
        stored.record.status = 'complete'
        return undefined
      }
      const itemDelete = path.match(/^items\/([0-9a-f-]+)$/)
      if (itemDelete && method === 'DELETE') {
        items.delete(itemDelete[1]!)
        return undefined
      }
      throw new Error(`Unexpected fake cloud request: ${method} ${path}`)
    },
    binary: async (path) => {
      const match = path.match(/^items\/([0-9a-f-]+)\/chunks\/(\d+)$/)
      if (!match) throw new Error(`Unexpected binary request ${path}`)
      const stored = items.get(match[1]!)
      if (!stored) throw new Error('Cloud item not found')
      const ciphertext = stored.chunks[Number(match[2])]!
      if (corrupt.has(match[1]!)) {
        const index = Number(match[2])
        const swapped = stored.chunks[index === 0 ? 1 : 0]
        if (swapped) return swapped.buffer
      }
      return ciphertext
    },
  }

  return { transport, items, manifests, calls, favorites, corrupt, binary: transport.binary }
}

async function createKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(32)), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

async function readCloudFile(
  fake: FakeCloud,
  key: CryptoKey,
  itemId: string,
): Promise<Uint8Array> {
  const items = await Promise.all([...fake.items.values()].map(async (entry) => ({
    record: entry.record,
    metadata: await decryptCloudMetadata(
      key,
      OWNER,
      entry.record.id,
      entry.record.item_kind,
      entry.record.encrypted_metadata,
      entry.record.metadata_iv,
    ),
  })))
  const item = items.find((entry) => entry.record.id === itemId)
  if (!item || item.metadata.kind !== 'file') throw new Error('Cloud file not found')
  const dek = await unwrapCloudDek(key, OWNER, itemId, item.metadata.wrappedDek, item.metadata.dekIv)
  const chunks: Uint8Array[] = []
  for (let index = 0; index < item.metadata.chunkIvs.length; index += 1) {
    const ciphertext = await fake.binary(`items/${itemId}/chunks/${index}`)
    const plaintext = await decryptFileChunk(
      dek,
      {
        id: encryptedChunkId(itemId, index),
        fileId: itemId,
        index,
        iv: decodeBase64(item.metadata.chunkIvs[index]),
        ciphertext,
      },
      item.record.chunk_count,
      item.metadata.bytes,
      item.metadata.chunkSize,
    )
    chunks.push(new Uint8Array(plaintext))
  }
  return concat(chunks)
}

function withOneFailure(
  gateway: ReturnType<typeof createCloudTransferGateway>,
  predicate: (itemId: string) => boolean,
  message: string,
) {
  let failed = false
  return {
    ...gateway,
    async getItemMetadata(itemId: string) {
      if (!failed && predicate(itemId)) {
        failed = true
        throw new Error(message)
      }
      return gateway.getItemMetadata(itemId)
    },
  }
}

test('transfers nested folders, files, stars and verifies Cloud content', async () => {
  const key = await createKey()
  const fake = createFakeCloud()
  const gateway = createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: key,
    getAccessToken: () => 'token',
    transport: fake.transport,
  })

  const docs = node({ id: 'l-docs', kind: 'folder', name: 'Docs' })
  const sub = node({ id: 'l-sub', kind: 'folder', name: 'Sub', parentId: 'l-docs' })
  const big = node({
    id: 'l-big',
    name: 'big.bin',
    parentId: 'l-sub',
    bytes: 5 * 1024 * 1024 + 77,
    starred: true,
    keywords: ['important'],
  })
  const small = node({ id: 'l-small', name: 'small.txt', parentId: 'l-docs', bytes: 100 })
  const bigContent = pattern(big.bytes, 3)
  const smallContent = pattern(small.bytes, 5)
  const fakeSource = createFakeSource({
    nodes: [docs, sub, big, small],
    contents: new Map([['l-big', bigContent], ['l-small', smallContent]]),
  })

  const result = await runTransfer({
    source: fakeSource.source,
    cloud: gateway,
    selectedIds: ['l-docs', 'l-big', 'l-small'],
    existingItems: [],
    ownerId: OWNER,
  })

  assert.equal(result.status, 'completed')
  assert.equal(result.failures.length, 0)
  assert.equal(result.bytesTransferred, big.bytes + small.bytes)
  assert.equal(result.plan.createOperations.length, 4)

  const folderId = await deterministicUuid(OWNER, 'folder', 'l-docs')
  const subId = await deterministicUuid(OWNER, 'folder', 'l-sub')
  const bigId = await deterministicUuid(OWNER, 'file', 'l-big')
  const smallId = await deterministicUuid(OWNER, 'file', 'l-small')
  assert.ok(result.completedIds.includes(folderId))
  assert.ok(result.completedIds.includes(subId))
  assert.ok(result.completedIds.includes(bigId))
  assert.ok(result.completedIds.includes(smallId))

  assert.equal(fake.favorites.has(bigId), true)
  assert.equal(fake.favorites.has(smallId), false)

  const bigCloud = await readCloudFile(fake, key, bigId)
  assert.deepEqual(bigCloud, bigContent)
  const smallCloud = await readCloudFile(fake, key, smallId)
  assert.deepEqual(smallCloud, smallContent)

  const bigMetadata = await gateway.getItemMetadata(bigId)
  assert.equal(bigMetadata.metadata.name, 'big.bin')
  assert.equal(bigMetadata.metadata.parentId, subId)
  assert.deepEqual(bigMetadata.metadata.keywords, ['important'])
  assert.equal(bigMetadata.metadata.migrationSourceId, 'l-big')
  assert.equal(bigMetadata.metadata.migrationFingerprint, result.plan.operations.find((op) => op.node.id === 'l-big')!.fingerprint)

  const folderMetadata = await gateway.getItemMetadata(folderId)
  assert.equal(folderMetadata.metadata.kind, 'folder')
  assert.equal(folderMetadata.metadata.name, 'Docs')
  assert.equal(folderMetadata.metadata.migrationSourceId, 'l-docs')

  fakeSource.source.close()
})

test('a second run skips everything and does not re-upload', async () => {
  const key = await createKey()
  const fake = createFakeCloud()
  const gateway = createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: key,
    getAccessToken: () => 'token',
    transport: fake.transport,
  })
  const docs = node({ id: 'l-docs', kind: 'folder', name: 'Docs' })
  const file = node({ id: 'l-file', name: 'a.txt', parentId: 'l-docs', bytes: 3000 })
  const content = pattern(file.bytes, 9)
  const fakeSource = createFakeSource({
    nodes: [docs, file],
    contents: new Map([['l-file', content]]),
  })
  const selection = ['l-docs', 'l-file']

  const first = await runTransfer({
    source: fakeSource.source,
    cloud: gateway,
    selectedIds: selection,
    existingItems: [],
    ownerId: OWNER,
  })
  assert.equal(first.status, 'completed')
  const manifestsAfterFirst = fake.manifests.length
  const chunksAfterFirst = fake.items.get(await deterministicUuid(OWNER, 'file', 'l-file'))!.chunks.length

  const second = await runTransfer({
    source: fakeSource.source,
    cloud: gateway,
    selectedIds: selection,
    existingItems: await gateway.listItems(),
    ownerId: OWNER,
  })

  assert.equal(second.status, 'completed')
  assert.equal(second.completedIds.length, 0)
  assert.equal(second.failures.length, 0)
  assert.ok(second.skippedIds.length >= 2)
  assert.equal(fake.manifests.length, manifestsAfterFirst)
  assert.equal(fake.items.get(await deterministicUuid(OWNER, 'file', 'l-file'))!.chunks.length, chunksAfterFirst)
  fakeSource.source.close()
})

test('retry after a verification failure reuses completed items and completes the failed one', async () => {
  const key = await createKey()
  const fake = createFakeCloud()
  const gateway = createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: key,
    getAccessToken: () => 'token',
    transport: fake.transport,
  })
  const docs = node({ id: 'l-docs', kind: 'folder', name: 'Docs' })
  const good = node({ id: 'l-good', name: 'good.txt', parentId: 'l-docs', bytes: 500 })
  const bad = node({ id: 'l-bad', name: 'bad.txt', parentId: 'l-docs', bytes: 700 })
  const goodContent = pattern(good.bytes, 2)
  const badContent = pattern(bad.bytes, 4)
  const fakeSource = createFakeSource({
    nodes: [docs, good, bad],
    contents: new Map([['l-good', goodContent], ['l-bad', badContent]]),
  })

  const badId = await deterministicUuid(OWNER, 'file', 'l-bad')
  const failing = withOneFailure(
    gateway,
    (id) => id === badId,
    'Simulated metadata read-back failure',
  )

  const first = await runTransfer({
    source: fakeSource.source,
    cloud: failing,
    selectedIds: ['l-docs', 'l-good', 'l-bad'],
    existingItems: [],
    ownerId: OWNER,
  })
  assert.equal(first.status, 'partial')
  assert.equal(first.failures.length, 1)
  assert.equal(first.failures[0]!.code, 'verification')
  assert.ok(!fake.items.has(badId))

  const goodId = await deterministicUuid(OWNER, 'file', 'l-good')
  const folderId = await deterministicUuid(OWNER, 'folder', 'l-docs')
  const goodManifestsBefore = fake.manifests.filter((manifest) => manifest.id === goodId).length
  const folderManifestsBefore = fake.manifests.filter((manifest) => manifest.id === folderId).length
  const second = await runTransfer({
    source: fakeSource.source,
    cloud: gateway,
    selectedIds: ['l-docs', 'l-bad'],
    existingItems: await gateway.listItems(),
    ownerId: OWNER,
  })
  assert.equal(second.status, 'completed')
  assert.equal(second.failures.length, 0)
  assert.ok(second.completedIds.includes(badId))
  assert.ok(second.skippedIds.length >= 1)
  const goodManifestsAfter = fake.manifests.filter((manifest) => manifest.id === goodId).length
  const folderManifestsAfter = fake.manifests.filter((manifest) => manifest.id === folderId).length
  assert.equal(goodManifestsAfter, goodManifestsBefore, 'completed item was retransferred')
  assert.equal(folderManifestsAfter, folderManifestsBefore, 'completed folder was retransferred')
  assert.deepEqual(await readCloudFile(fake, key, badId), badContent)
  fakeSource.source.close()
})

test('cancellation cancels the in-flight upload and stops the run', async () => {
  const key = await createKey()
  const fake = createFakeCloud()
  const gateway = createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: key,
    getAccessToken: () => 'token',
    transport: fake.transport,
  })
  const big = node({ id: 'l-big', name: 'big.bin', bytes: 20 * 1024 * 1024 })
  const content = pattern(big.bytes, 11)
  const fakeSource = createFakeSource({
    nodes: [big],
    contents: new Map([['l-big', content]]),
    abortAfter: (target, chunks, abort) => {
      if (target.id === 'l-big' && chunks === 2) abort()
    },
  })

  const result = await runTransfer({
    source: fakeSource.source,
    cloud: gateway,
    selectedIds: ['l-big'],
    existingItems: [],
    ownerId: OWNER,
    signal: fakeSource.controller.signal,
  })

  assert.equal(result.status, 'cancelled')
  assert.ok(result.failures.some((failure) => failure.code === 'cancelled'))
  const bigId = await deterministicUuid(OWNER, 'file', 'l-big')
  assert.ok(!fake.items.has(bigId), 'cancelled upload was not removed')
  assert.ok(fake.calls.some((call) => call.startsWith('DELETE uploads/')))
  fakeSource.source.close()
})

test('a source change mid-upload aborts that item and cancels its upload', async () => {
  const key = await createKey()
  const fake = createFakeCloud()
  const gateway = createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: key,
    getAccessToken: () => 'token',
    transport: fake.transport,
  })
  const local = node({ id: 'l-file', name: 'file.txt', bytes: 3000 })
  const original = pattern(local.bytes, 1)
  const changed = pattern(local.bytes, 2)
  const fakeSource = createFakeSource({
    nodes: [local],
    contents: new Map([['l-file', original]]),
    digestOverrides: new Map([['l-file', 'planned-digest']]),
    readOverrides: new Map([['l-file', changed]]),
  })

  const result = await runTransfer({
    source: fakeSource.source,
    cloud: gateway,
    selectedIds: ['l-file'],
    existingItems: [],
    ownerId: OWNER,
  })

  assert.equal(result.status, 'failed')
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0]!.code, 'source-changed')
  const fileId = await deterministicUuid(OWNER, 'file', 'l-file')
  assert.ok(!fake.items.has(fileId), 'source-changed upload was not cleaned up')
  fakeSource.source.close()
})

test('verification failure deletes the complete Cloud item', async () => {
  const key = await createKey()
  const fake = createFakeCloud()
  const gateway = createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: key,
    getAccessToken: () => 'token',
    transport: fake.transport,
  })
  const local = node({ id: 'l-file', name: 'file.txt', bytes: 5 * 1024 * 1024 })
  const content = pattern(local.bytes, 1)
  const fakeSource = createFakeSource({
    nodes: [local],
    contents: new Map([['l-file', content]]),
  })
  const fileId = await deterministicUuid(OWNER, 'file', 'l-file')
  fake.corrupt.add(fileId)

  const result = await runTransfer({
    source: fakeSource.source,
    cloud: gateway,
    selectedIds: ['l-file'],
    existingItems: [],
    ownerId: OWNER,
  })

  assert.equal(result.status, 'failed')
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0]!.code, 'verification')
  assert.ok(!fake.items.has(fileId), 'unverified Cloud item was not deleted')
  fakeSource.source.close()
})

test('session expiry stops the run and reports it to the caller', async () => {
  const key = await createKey()
  const fake = createFakeCloud()
  const gateway = createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: key,
    getAccessToken: () => 'token',
    transport: fake.transport,
  })
  const docs = node({ id: 'l-docs', kind: 'folder', name: 'Docs' })
  const first = node({ id: 'l-first', name: 'first.txt', parentId: 'l-docs', bytes: 100 })
  const second = node({ id: 'l-second', name: 'second.txt', parentId: 'l-docs', bytes: 200 })
  const third = node({ id: 'l-third', name: 'third.txt', parentId: 'l-docs', bytes: 300 })
  const fakeSource = createFakeSource({
    nodes: [docs, first, second, third],
    contents: new Map([
      ['l-first', pattern(first.bytes, 1)],
      ['l-second', pattern(second.bytes, 2)],
      ['l-third', pattern(third.bytes, 3)],
    ]),
  })
  const secondId = await deterministicUuid(OWNER, 'file', 'l-second')
  const expiring = withOneFailure(
    gateway,
    (id) => id === secondId,
    'Your cloud session has expired. Please sign in again.',
  )
  const lost: string[] = []

  const result = await runTransfer({
    source: fakeSource.source,
    cloud: expiring,
    selectedIds: ['l-docs', 'l-first', 'l-second', 'l-third'],
    existingItems: [],
    ownerId: OWNER,
    onSessionLost: (message) => lost.push(message),
  })

  assert.equal(result.status, 'session-expired')
  assert.equal(lost.length, 1)
  assert.ok(lost[0]!.includes('session has expired'))
  assert.ok(!fake.items.has(secondId))
  assert.ok(!fake.items.has(await deterministicUuid(OWNER, 'file', 'l-third')))
  assert.ok(result.failures.some((failure) => failure.code === 'session-expired'))
  fakeSource.source.close()
})

test('transfers avatar and pointer together with a rewritten Cloud active ID', async () => {
  const key = await createKey()
  const fake = createFakeCloud()
  const gateway = createCloudTransferGateway({
    ownerId: OWNER,
    cloudKey: key,
    getAccessToken: () => 'token',
    transport: fake.transport,
  })
  const avatar = node({
    id: 'avatar-1',
    name: 'avatar.webp',
    bytes: 4096,
    type: 'image/png',
    avatarRole: 'avatar',
  })
  const pointer = node({
    id: 'avatar-pointer',
    name: 'avatar-pointer.json',
    bytes: 0,
    type: 'application/json',
    avatarRole: 'avatar-pointer',
    activeId: 'avatar-1',
  })
  const avatarContent = pattern(avatar.bytes, 8)
  const fakeSource = createFakeSource({
    nodes: [avatar, pointer],
    contents: new Map([['avatar-1', avatarContent]]),
  })

  const result = await runTransfer({
    source: fakeSource.source,
    cloud: gateway,
    selectedIds: ['avatar-pointer'],
    existingItems: [],
    ownerId: OWNER,
  })

  assert.equal(result.status, 'completed')
  assert.equal(result.failures.length, 0)
  const avatarId = await deterministicUuid(OWNER, 'file', 'avatar-1')
  const pointerId = await deterministicUuid(OWNER, 'file', 'avatar-pointer')
  assert.ok(result.completedIds.includes(avatarId))
  assert.ok(result.completedIds.includes(pointerId))

  const avatarMetadata = await gateway.getItemMetadata(avatarId)
  assert.equal(avatarMetadata.metadata.avatarRole, 'avatar')
  assert.deepEqual(new Uint8Array(await readCloudFile(fake, key, avatarId)), avatarContent)

  const pointerMetadata = await gateway.getItemMetadata(pointerId)
  assert.equal(pointerMetadata.metadata.avatarRole, 'avatar-pointer')
  assert.equal(pointerMetadata.metadata.activeId, avatarId)
  assert.equal(pointerMetadata.metadata.bytes, 0)
  assert.equal(pointerMetadata.metadata.chunkIvs.length, 1)
  fakeSource.source.close()
})