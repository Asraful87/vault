import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  createLocalTransferSource,
  type LocalTransferSourceOptions,
} from '../src/lib/localTransferSource.ts'
import { computeFingerprint, digestChunks } from '../src/lib/transferMetadata.ts'
import type { EncryptedRecord } from '../src/lib/localVault.ts'

const OWNER = 'owner-123'
const CHUNK = 4 * 1024 * 1024

function record(
  id: string,
  kind: 'file' | 'folder',
  overrides: Partial<EncryptedRecord> = {},
): EncryptedRecord {
  return {
    id,
    kind,
    iv: new Uint8Array(12),
    ciphertext: new ArrayBuffer(0),
    metadataIv: new Uint8Array(12),
    encryptedMetadata: new ArrayBuffer(0),
    ...overrides,
  }
}

interface FakeVault {
  records: EncryptedRecord[]
  metadata: Map<string, Record<string, unknown>>
  contents: Map<string, Uint8Array>
  decryptCalls: string[]
  chunkSize: number
}

function fakeVault(options: {
  nodes: Array<{
    id: string
    kind: 'file' | 'folder'
    metadata: Record<string, unknown>
    content?: Uint8Array
    chunkSize?: number
  }>
  chunkSize?: number
}): FakeVault {
  const records: EncryptedRecord[] = []
  const metadata = new Map<string, Record<string, unknown>>()
  const contents = new Map<string, Uint8Array>()
  for (const entry of options.nodes) {
    const size = entry.content?.byteLength ?? 0
    const chunkSize = entry.chunkSize ?? options.chunkSize ?? 1024 * 1024
    const count = Math.max(1, Math.ceil(size / chunkSize))
    const encrypted = record(entry.id, entry.kind, {
      dataFormat: 'chunked-v1',
      chunkCount: count,
      chunkSize,
      dataLength: size,
    })
    records.push(encrypted)
    metadata.set(entry.id, entry.metadata)
    if (entry.content) contents.set(entry.id, entry.content)
  }
  return { records, metadata, contents, decryptCalls: [], chunkSize: options.chunkSize ?? 1024 * 1024 }
}

function sourceFor(vault: FakeVault, overrides: Partial<LocalTransferSourceOptions> = {}) {
  return createLocalTransferSource({
    key: {} as CryptoKey,
    records: vault.records,
    ownerId: OWNER,
    decryptMetadata: async (_key, record) => vault.metadata.get(record.id) ?? {},
    decryptChunks: async function* (_key, record) {
      vault.decryptCalls.push(record.id)
      const content = vault.contents.get(record.id)
      if (!content) {
        // Empty files and pointers still have a valid zero-length stream.
        if (record.dataLength === 0) {
          yield new Uint8Array(0)
          return
        }
        throw new Error(`No test content for ${record.id}`)
      }
      const size = vault.chunkSize
      for (let offset = 0; offset < content.byteLength; offset += size) {
        yield content.slice(offset, Math.min(offset + size, content.byteLength))
      }
      if (content.byteLength === 0) yield new Uint8Array(0)
    },
    ...overrides,
  })
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

test('maps all records, including trashed items and avatar pairs', async () => {
  const vault = fakeVault({
    nodes: [
      {
        id: 'folder-1',
        kind: 'folder',
        metadata: { name: 'Docs', parentId: null, keywords: ['x'], starred: false, trashed: false },
      },
      {
        id: 'file-1',
        kind: 'file',
        metadata: {
          name: 'notes.txt',
          type: 'text/plain',
          bytes: 11,
          parentId: 'folder-1',
          modified: '2026-02-01T00:00:00.000Z',
          keywords: ['a', 'b'],
          starred: true,
          trashed: false,
        },
        content: text('hello world'),
      },
      {
        id: 'trashed-1',
        kind: 'file',
        metadata: { name: 'old.txt', type: 'text/plain', bytes: 3, parentId: null, trashed: true },
        content: text('old'),
      },
      {
        id: 'avatar-1',
        kind: 'file',
        metadata: { name: 'x.png', type: 'image/png', bytes: 4, kind: 'avatar' },
        content: text('pngdata'),
      },
      {
        id: 'avatar-pointer',
        kind: 'file',
        metadata: {
          name: 'pointer.json',
          type: 'application/json',
          bytes: 0,
          kind: 'avatar-pointer',
          activeId: 'avatar-1',
        },
        content: text('{}'),
      },
    ],
    chunkSize: 4,
  })

  const source = await sourceFor(vault)
  const nodes = new Map(source.listNodes().map((entry) => [entry.id, entry]))

  assert.equal(nodes.size, 5)
  assert.equal(nodes.get('file-1')!.name, 'notes.txt')
  assert.equal(nodes.get('file-1')!.parentId, 'folder-1')
  assert.equal(nodes.get('file-1')!.starred, true)
  assert.equal(nodes.get('trashed-1')!.trashed, true)
  assert.equal(nodes.get('avatar-1')!.avatarRole, 'avatar')
  assert.equal(nodes.get('avatar-1')!.name, 'avatar.webp')
  assert.equal(nodes.get('avatar-pointer')!.avatarRole, 'avatar-pointer')
  assert.equal(nodes.get('avatar-pointer')!.activeId, 'avatar-1')
  assert.equal(nodes.get('avatar-pointer')!.bytes, 0)
  assert.equal(nodes.get('avatar-pointer')!.chunked, true)
  assert.equal(nodes.get('folder-1')!.chunked, false)

  const pointerChunks: Uint8Array[] = []
  for await (const chunk of source.readChunks(nodes.get('avatar-pointer')!)) pointerChunks.push(chunk)
  assert.equal(pointerChunks.length, 1)
  assert.equal(pointerChunks[0]!.byteLength, 0)
  assert.equal(vault.decryptCalls.includes('avatar-pointer'), false)

  source.close()
  assert.throws(() => source.listNodes())
  await assert.rejects(async () => {
    for await (const _ of source.readChunks(nodes.get('file-1')!)) void _
  })
})

test('re-chunks Local plaintext to the existing 4 MiB Cloud boundary', async () => {
  const total = 5 * 1024 * 1024
  const content = new Uint8Array(total)
  for (let index = 0; index < total; index += 1) content[index] = index % 251
  const vault = fakeVault({
    nodes: [{
      id: 'big',
      kind: 'file',
      metadata: { name: 'big.bin', type: 'application/octet-stream', bytes: total, parentId: null },
      content,
      chunkSize: 100 * 1024,
    }],
    chunkSize: 100 * 1024,
  })

  const source = await sourceFor(vault)
  const file = source.listNodes().find((entry) => entry.id === 'big')!
  assert.equal(file.bytes, total)
  assert.equal(file.chunkCount, 52)

  const chunks: Uint8Array[] = []
  const sizes: number[] = []
  for await (const chunk of source.readChunks(file)) {
    chunks.push(chunk)
    sizes.push(chunk.byteLength)
  }
  assert.deepEqual(sizes, [CHUNK, total - CHUNK])
  assert.equal(chunks.length, 2)
  const concatenated = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    concatenated.set(chunk, offset)
    offset += chunk.byteLength
  }
  assert.deepEqual(concatenated, content)

  const digest = await source.contentDigest(file)
  const expected = await digestChunks(chunks)
  assert.equal(digest, expected.digest)
  assert.equal(digest, await computeFingerprint(OWNER, file, digest))

  // Caching: a second digest does not re-read Local chunks.
  assert.equal(vault.decryptCalls.filter((id) => id === 'big').length, 1)
  assert.equal(await source.contentDigest(file), digest)
  source.close()
})

test('yields exactly one empty Cloud chunk for empty files', async () => {
  const vault = fakeVault({
    nodes: [{
      id: 'empty',
      kind: 'file',
      metadata: { name: 'empty.txt', type: 'text/plain', bytes: 0, parentId: null },
      content: new Uint8Array(0),
    }],
    chunkSize: 1024,
  })
  const source = await sourceFor(vault)
  const file = source.listNodes().find((entry) => entry.id === 'empty')!
  const chunks: Uint8Array[] = []
  for await (const chunk of source.readChunks(file)) chunks.push(chunk)
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0]!.byteLength, 0)
  assert.equal(await source.contentDigest(file), (await digestChunks([])).digest)
  source.close()
})

test('re-chunks a single Local chunk larger than 4 MiB', async () => {
  const total = 4 * 1024 * 1024 + 1234
  const content = new Uint8Array(total)
  for (let index = 0; index < total; index += 1) content[index] = (index * 7) % 256
  const vault = fakeVault({
    nodes: [{
      id: 'one',
      kind: 'file',
      metadata: { name: 'one.bin', type: 'application/octet-stream', bytes: total, parentId: null },
      content,
      chunkSize: total,
    }],
    chunkSize: total,
  })
  const source = await sourceFor(vault)
  const file = source.listNodes().find((entry) => entry.id === 'one')!
  const sizes: number[] = []
  let received = 0
  for await (const chunk of source.readChunks(file)) {
    sizes.push(chunk.byteLength)
    received += chunk.byteLength
  }
  assert.deepEqual(sizes, [CHUNK, total - CHUNK])
  assert.equal(received, total)
  source.close()
})

test('rejects non-chunked files and content length mismatches', async () => {
  const vault = fakeVault({
    nodes: [{
      id: 'plain',
      kind: 'file',
      metadata: { name: 'plain.txt', type: 'text/plain', bytes: 5, parentId: null },
      content: text('hello'),
    }],
    chunkSize: 1024,
  })
  // Remove the chunked marker to simulate an older non-chunked record.
  vault.records[0]!.dataFormat = undefined
  const source = await sourceFor(vault)
  const file = source.listNodes().find((entry) => entry.id === 'plain')!
  assert.equal(file.chunked, false)
  await assert.rejects(async () => {
    for await (const _ of source.readChunks(file)) void _
  })

  const mismatched = fakeVault({
    nodes: [{
      id: 'short',
      kind: 'file',
      metadata: { name: 'short.txt', type: 'text/plain', bytes: 100, parentId: null },
      content: text('only ten bytes'),
    }],
    chunkSize: 1024,
  })
  mismatched.records[0]!.dataLength = 1000
  const source2 = await sourceFor(mismatched)
  const file2 = source2.listNodes().find((entry) => entry.id === 'short')!
  await assert.rejects(async () => {
    for await (const _ of source2.readChunks(file2)) void _
  })
})

test('reads avatar bytes for previews and rejects other records or oversized avatars', async () => {
  const vault = fakeVault({
    nodes: [
      {
        id: 'avatar-1',
        kind: 'file',
        metadata: { name: 'a.png', type: 'image/png', bytes: 12, kind: 'avatar' },
        content: text('avatar-bytes'),
      },
      {
        id: 'file-1',
        kind: 'file',
        metadata: { name: 'file.txt', type: 'text/plain', bytes: 5, parentId: null },
        content: text('hello'),
      },
    ],
    chunkSize: 4,
  })
  const source = await sourceFor(vault)
  const avatar = source.listNodes().find((entry) => entry.id === 'avatar-1')!
  assert.deepEqual(new TextDecoder().decode(await source.readFileBytes(avatar)), 'avatar-bytes')
  await assert.rejects(source.readFileBytes(source.listNodes().find((entry) => entry.id === 'file-1')!))
  await assert.rejects(source.readFileBytes(avatar, 4))
  source.close()
})