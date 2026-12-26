import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { sha256 } from '../src/lib/crypto.ts'
import { bytesToArrayBuffer } from '../src/lib/cloudCrypto.ts'
import {
  computeFingerprint,
  computeFileFingerprint,
  computeFolderFingerprint,
  computePointerFingerprint,
  contentDigestFromDigests,
  digestChunks,
  deterministicUuid,
  legacyMigrationId,
  mapLocalMetadata,
} from '../src/lib/transferMetadata.ts'
import type { EncryptedRecord } from '../src/lib/localVault.ts'
import type { TransferNode } from '../src/lib/transferTypes.ts'

const OWNER = 'owner-123'

function record(overrides: Partial<EncryptedRecord> & { id: string; kind: 'file' | 'folder' }): EncryptedRecord {
  return {
    iv: new Uint8Array(12),
    ciphertext: new ArrayBuffer(0),
    metadataIv: new Uint8Array(12),
    encryptedMetadata: new ArrayBuffer(0),
    ...overrides,
  }
}

function node(overrides: Partial<TransferNode> & { id: string; kind: 'file' | 'folder' }): TransferNode {
  return {
    name: 'name.txt',
    parentId: null,
    bytes: 0,
    type: 'application/octet-stream',
    modified: '2026-01-01T00:00:00.000Z',
    keywords: [],
    starred: false,
    trashed: false,
    avatarRole: null,
    activeId: null,
    chunked: true,
    chunkCount: 1,
    chunkSize: 4 * 1024 * 1024,
    dataLength: 0,
    ...overrides,
  }
}

test('deterministic UUIDs are stable, account-scoped and v4-formatted', async () => {
  const first = await deterministicUuid(OWNER, 'file', 'local-1')
  const second = await deterministicUuid(OWNER, 'file', 'local-1')
  assert.equal(first, second)
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.notEqual(first, await deterministicUuid('owner-456', 'file', 'local-1'))
  assert.notEqual(first, await deterministicUuid(OWNER, 'folder', 'local-1'))
  assert.notEqual(first, await deterministicUuid(OWNER, 'file', 'local-2'))
  assert.notEqual(first, await legacyMigrationId(OWNER, 'file', 'local-1'))
})

test('legacy migration IDs remain stable for older backup imports', async () => {
  assert.equal(
    await legacyMigrationId(OWNER, 'folder', 'local-folder'),
    await legacyMigrationId(OWNER, 'folder', 'local-folder'),
  )
  assert.notEqual(
    await legacyMigrationId(OWNER, 'folder', 'local-folder'),
    await legacyMigrationId(OWNER, 'file', 'local-folder'),
  )
})

test('maps file metadata, keywords, timestamps, parents and chunk descriptors', async () => {
  const mapped = await mapLocalMetadata(
    record({
      id: 'local-file',
      kind: 'file',
      dataFormat: 'chunked-v1',
      chunkCount: 3,
      chunkSize: 1024,
      dataLength: 2500,
    }),
    {
      name: ' report.pdf ',
      type: 'application/pdf',
      bytes: 2500,
      modified: '2025-12-01T10:00:00.000Z',
      parentId: 'local-folder',
      keywords: [' alpha ', 'beta', 'alpha'],
      starred: true,
      trashed: false,
    },
  )
  assert.equal(mapped.id, 'local-file')
  assert.equal(mapped.name, 'report.pdf')
  assert.equal(mapped.type, 'application/pdf')
  assert.equal(mapped.bytes, 2500)
  assert.equal(mapped.modified, '2025-12-01T10:00:00.000Z')
  assert.equal(mapped.parentId, 'local-folder')
  assert.deepEqual(mapped.keywords, ['alpha', 'beta'])
  assert.equal(mapped.starred, true)
  assert.equal(mapped.trashed, false)
  assert.equal(mapped.avatarRole, null)
  assert.equal(mapped.chunked, true)
  assert.equal(mapped.chunkCount, 3)
  assert.equal(mapped.chunkSize, 1024)
  assert.equal(mapped.dataLength, 2500)
})

test('maps folder metadata and legacy folderId', async () => {
  const mapped = await mapLocalMetadata(
    record({ id: 'local-folder', kind: 'folder' }),
    { name: 'Archive', folderId: 'root', keywords: ['x'], starred: false, trashed: false },
  )
  assert.equal(mapped.kind, 'folder')
  assert.equal(mapped.bytes, 0)
  assert.equal(mapped.type, '')
  assert.equal(mapped.parentId, 'root')
  assert.deepEqual(mapped.keywords, ['x'])
  assert.equal(mapped.chunked, false)
  assert.equal(mapped.chunkCount, 0)
})

test('maps avatars and avatar pointers without exposing them as ordinary names', async () => {
  const avatar = await mapLocalMetadata(
    record({ id: 'avatar-1', kind: 'file', dataFormat: 'chunked-v1', chunkCount: 1, dataLength: 10 }),
    { name: 'whatever.png', type: 'image/png', bytes: 10, kind: 'avatar' },
  )
  assert.equal(avatar.avatarRole, 'avatar')
  assert.equal(avatar.name, 'avatar.webp')
  assert.equal(avatar.type, 'image/png')

  const pointer = await mapLocalMetadata(
    record({ id: 'avatar-pointer', kind: 'file', dataFormat: 'chunked-v1', chunkCount: 1, dataLength: 2 }),
    {
      name: 'pointer.json',
      type: 'application/json',
      bytes: 0,
      kind: 'avatar-pointer',
      activeId: 'avatar-1',
    },
  )
  assert.equal(pointer.avatarRole, 'avatar-pointer')
  assert.equal(pointer.name, 'avatar-pointer.json')
  assert.equal(pointer.type, 'application/json')
  assert.equal(pointer.bytes, 0)
  assert.equal(pointer.activeId, 'avatar-1')
  assert.equal(pointer.chunked, true)
})

test('treats a non-chunked avatar pointer as metadata-only and transferable', async () => {
  const pointer = await mapLocalMetadata(
    record({ id: 'avatar-pointer', kind: 'file' }),
    { name: 'pointer.json', type: 'application/json', bytes: 0, kind: 'avatar-pointer', activeId: 'avatar-1' },
  )
  assert.equal(pointer.chunked, true)
  assert.equal(pointer.bytes, 0)
})

test('excludes trashed state and defaults missing values safely', async () => {
  const mapped = await mapLocalMetadata(
    record({ id: 'local-file', kind: 'file' }),
    { name: 'x.bin', bytes: 5, modified: 1730000000000, trashed: true, keywords: 'not-an-array' },
  )
  assert.equal(mapped.trashed, true)
  assert.equal(mapped.modified, new Date(1730000000000).toISOString())
  assert.deepEqual(mapped.keywords, [])
  assert.equal(mapped.type, 'application/octet-stream')
})

test('file fingerprints include content, names, parents and account', async () => {
  const source = node({ id: 'f1', name: 'a.txt', parentId: 'folder-1', bytes: 4 })
  const other = node({ id: 'f2', name: 'a.txt', parentId: 'folder-1', bytes: 4 })
  const fp1 = await computeFileFingerprint(OWNER, source, 'digest-a')
  assert.equal(fp1, await computeFileFingerprint(OWNER, source, 'digest-a'))
  assert.notEqual(fp1, await computeFileFingerprint(OWNER, source, 'digest-b'))
  assert.notEqual(fp1, await computeFileFingerprint(OWNER, other, 'digest-a'))
  assert.notEqual(fp1, await computeFileFingerprint('owner-2', source, 'digest-a'))
})

test('folder fingerprints include structure and account but not content', async () => {
  const folder = node({ id: 'd1', kind: 'folder', name: 'Docs', parentId: null })
  assert.equal(await computeFolderFingerprint(OWNER, folder), await computeFolderFingerprint(OWNER, folder))
  assert.notEqual(
    await computeFolderFingerprint(OWNER, folder),
    await computeFolderFingerprint(OWNER, node({ ...folder, name: 'Docs2' })),
  )
  assert.notEqual(
    await computeFolderFingerprint(OWNER, folder),
    await computeFolderFingerprint(OWNER, node({ ...folder, parentId: 'other' })),
  )
})

test('pointer fingerprints use the Cloud avatar ID, not the Local ID', async () => {
  const pointer = node({ id: 'avatar-pointer', kind: 'file', avatarRole: 'avatar-pointer', activeId: 'avatar-1' })
  const expected = await computePointerFingerprint(
    OWNER,
    pointer,
    await deterministicUuid(OWNER, 'file', 'avatar-1'),
  )
  assert.equal(await computeFingerprint(OWNER, pointer, null), expected)
  assert.notEqual(
    expected,
    await computePointerFingerprint(OWNER, pointer, await deterministicUuid(OWNER, 'file', 'avatar-2')),
  )
})

test('computeFingerprint rejects pointers without an active avatar and files without digests', async () => {
  await assert.rejects(computeFingerprint(OWNER, node({ id: 'p', avatarRole: 'avatar-pointer', activeId: null }), null))
  await assert.rejects(computeFingerprint(OWNER, node({ id: 'f' }), null))
})

test('streaming chunk digests match the combined digest and handle empty streams', async () => {
  const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5]), new Uint8Array(0)]
  const result = await digestChunks(chunks)
  const individual: string[] = []
  let total = 0
  for (const chunk of chunks) {
    individual.push(await sha256(bytesToArrayBuffer(chunk)))
    total += chunk.byteLength
  }
  assert.equal(result.totalBytes, total)
  assert.deepEqual(result.chunkDigests, individual)
  assert.equal(result.digest, await contentDigestFromDigests(total, individual))

  const empty = await digestChunks([])
  assert.equal(empty.totalBytes, 0)
  assert.deepEqual(empty.chunkDigests, [])
  assert.equal(empty.digest, await contentDigestFromDigests(0, []))
  assert.ok(empty.digest.length === 64)
})

test('metadata helpers expose avatar roles consistently', async () => {
  const { isAvatarFileMetadata, isAvatarPointerMetadata } = await import('../src/lib/transferMetadata.ts')
  assert.equal(isAvatarFileMetadata({ avatarRole: 'avatar' } as never), true)
  assert.equal(isAvatarPointerMetadata({ avatarRole: 'avatar-pointer' } as never), true)
  assert.equal(isAvatarFileMetadata({ avatarRole: 'avatar-pointer' } as never), false)
  assert.equal(isAvatarPointerMetadata({ avatarRole: null } as never), false)
})