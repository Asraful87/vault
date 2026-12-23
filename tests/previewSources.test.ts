import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { PREVIEW_LIMITS } from '../src/lib/filePreview.ts'
import { loadPreviewContent } from '../src/lib/previewLoader.ts'
import { isPreviewAbort } from '../src/lib/previewReader.ts'
import { createCloudPreviewReader, createLocalPreviewReader } from '../src/lib/previewSources.ts'
import { encryptedChunkId, encryptFileChunk, type EncryptedFileChunk } from '../src/lib/chunkCrypto.ts'
import {
  CLOUD_CHUNK_SIZE,
  bytesToArrayBuffer,
  encodeBase64,
  wrapCloudDek,
  type CloudFileMetadata,
} from '../src/lib/cloudCrypto.ts'
import { randomBytes } from '../src/lib/crypto.ts'
import * as vault from '../src/lib/localVault.ts'

const encoder = new TextEncoder()
const databaseName = 'ashraful-vault-local'
const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const itemId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

async function clearDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('Could not clear preview test database'))
    request.onblocked = () => reject(new Error('Preview test database deletion was blocked'))
  })
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open preview test database'))
  })
}

async function mutateChunk(
  fileId: string,
  index: number,
  action: 'delete' | 'corrupt',
): Promise<void> {
  const database = await openDatabase()
  const id = encryptedChunkId(fileId, index)
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction('chunks', 'readwrite')
    const store = tx.objectStore('chunks')
    if (action === 'delete') {
      store.delete(id)
    } else {
      const request = store.get(id)
      request.onsuccess = () => {
        const chunk = request.result as EncryptedFileChunk
        const ciphertext = new Uint8Array(chunk.ciphertext)
        ciphertext[0] ^= 0xff
        chunk.ciphertext = ciphertext.buffer
        store.put(chunk)
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not modify preview test chunk'))
    tx.onabort = () => reject(tx.error ?? new Error('Could not modify preview test chunk'))
  }).finally(() => database.close())
}

async function saveLocalFile(
  key: CryptoKey,
  id: string,
  name: string,
  bytes: Uint8Array,
): Promise<vault.EncryptedRecord> {
  const fingerprint = await vault.getVaultFingerprint()
  await vault.saveEncryptedFile(
    key,
    id,
    new Blob([bytes as BlobPart], { type: 'text/plain' }),
    { name, bytes: bytes.byteLength, starred: false, trashed: false },
    fingerprint,
  )
  const snapshot = await vault.getEncryptedVaultSnapshot()
  const record = snapshot.records.find((entry) => entry.id === id)
  assert.ok(record, `record ${id} should exist`)
  return record
}

test('local preview reader decrypts a chunked vault file and rejects corrupted or missing chunks', async () => {
  await clearDatabase()
  try {
    const key = await vault.initializeLocalVault('integration local preview password')
    const plaintext = encoder.encode('Hello local encrypted preview')
    const healthy = await saveLocalFile(key, 'preview-healthy', 'note.txt', plaintext)
    await saveLocalFile(key, 'preview-corrupt', 'corrupt.txt', encoder.encode('tamper target'))
    await saveLocalFile(key, 'preview-missing', 'missing.txt', encoder.encode('missing chunk'))

    const reader = createLocalPreviewReader(key, healthy)
    assert.equal(reader.totalBytes, plaintext.byteLength)
    const loaded = await loadPreviewContent(reader, {
      name: 'note.txt',
      type: 'text/plain',
      sizeBytes: plaintext.byteLength,
    })
    assert.equal(loaded.content.kind, 'text')
    if (loaded.content.kind === 'text') assert.equal(loaded.content.text, 'Hello local encrypted preview')

    await mutateChunk('preview-corrupt', 0, 'corrupt')
    const snapshot = await vault.getEncryptedVaultSnapshot()
    const corruptRecord = snapshot.records.find((record) => record.id === 'preview-corrupt')
    assert.ok(corruptRecord)
    const corruptReader = createLocalPreviewReader(key, corruptRecord)
    let urls = 0
    await assert.rejects(
      () => loadPreviewContent(corruptReader, {
        name: 'corrupt.txt',
        sizeBytes: corruptReader.totalBytes,
      }, { createObjectUrl: () => { urls += 1; return 'blob:never' } }),
      (error: unknown) => error instanceof Error && !isPreviewAbort(error),
    )
    assert.equal(urls, 0)

    await mutateChunk('preview-missing', 0, 'delete')
    const missingRecord = snapshot.records.find((record) => record.id === 'preview-missing')
    assert.ok(missingRecord)
    const missingReader = createLocalPreviewReader(key, missingRecord)
    await assert.rejects(
      () => loadPreviewContent(missingReader, { name: 'missing.txt', sizeBytes: missingReader.totalBytes }),
      /missing or has duplicate chunks/,
    )
  } finally {
    await clearDatabase()
  }
})

async function createCloudFixture(plaintext: Uint8Array) {
  const cloudKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  ) as CryptoKey
  const dekBytes = randomBytes(32)
  const wrapped = await wrapCloudDek(cloudKey, ownerId, itemId, dekBytes)
  const dek = await crypto.subtle.importKey(
    'raw',
    bytesToArrayBuffer(dekBytes),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  )
  dekBytes.fill(0)
  const iv = randomBytes(12)
  const chunkCount = Math.max(1, Math.ceil(plaintext.byteLength / CLOUD_CHUNK_SIZE))
  assert.equal(chunkCount, 1)
  const plaintextBuffer = plaintext.buffer.slice(
    plaintext.byteOffset,
    plaintext.byteOffset + plaintext.byteLength,
  ) as ArrayBuffer
  const chunk = await encryptFileChunk(
    dek,
    itemId,
    0,
    chunkCount,
    plaintext.byteLength,
    CLOUD_CHUNK_SIZE,
    plaintextBuffer,
    iv,
  )
  const metadata: CloudFileMetadata = {
    kind: 'file',
    name: 'note.txt',
    type: 'text/plain',
    bytes: plaintext.byteLength,
    modified: new Date().toISOString(),
    chunkSize: CLOUD_CHUNK_SIZE,
    chunkIvs: [encodeBase64(iv)],
    wrappedDek: wrapped.wrappedDek,
    dekIv: wrapped.dekIv,
  }
  return {
    cloudKey,
    metadata,
    record: { id: itemId, chunk_count: chunkCount, data_length: plaintext.byteLength },
    ciphertext: chunk.ciphertext,
  }
}

test('cloud preview reader validates metadata and decrypts chunks with the existing envelope and AAD', async () => {
  const plaintext = encoder.encode('Hello cloud encrypted preview')
  const fixture = await createCloudFixture(plaintext)
  const calls: Array<{ path: string; token: string }> = []
  const reader = createCloudPreviewReader({
    token: 'test-token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async (path, token) => {
      calls.push({ path, token })
      return fixture.ciphertext.slice(0)
    },
  })
  assert.equal(reader.totalBytes, plaintext.byteLength)
  const loaded = await loadPreviewContent(reader, {
    name: 'note.txt',
    type: 'text/plain',
    sizeBytes: plaintext.byteLength,
  })
  assert.equal(loaded.content.kind, 'text')
  if (loaded.content.kind === 'text') assert.equal(loaded.content.text, 'Hello cloud encrypted preview')
  assert.deepEqual(calls, [{ path: `items/${itemId}/chunks/0`, token: 'test-token' }])

  // Wrong owner AAD must fail metadata-independent DEK unwrapping, not reveal plaintext.
  const wrongOwner = createCloudPreviewReader({
    token: 'test-token',
    ownerId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async () => fixture.ciphertext.slice(0),
  })
  await assert.rejects(() => loadPreviewContent(wrongOwner, { name: 'note.txt', sizeBytes: plaintext.byteLength }))

  const invalidCases: Array<[Record<string, unknown>, RegExp]> = [
    [{ record: { ...fixture.record, chunk_count: 0 } }, /invalid chunk metadata/],
    [{ metadata: { ...fixture.metadata, bytes: -1 } }, /invalid plaintext length/],
    [{ metadata: { ...fixture.metadata, chunkSize: CLOUD_CHUNK_SIZE / 2 } }, /chunk size is not supported/],
    [{ record: { ...fixture.record, chunk_count: 2 } }, /invalid chunk count/],
    [{ metadata: { ...fixture.metadata, chunkIvs: [] } }, /missing chunk IVs/],
    [{ record: { ...fixture.record, data_length: plaintext.byteLength + 1 } }, /length does not match/],
  ]
  for (const [override, pattern] of invalidCases) {
    assert.throws(
      () => createCloudPreviewReader({
        token: 'test-token',
        ownerId,
        key: fixture.cloudKey,
        record: (override.record as typeof fixture.record) ?? fixture.record,
        metadata: (override.metadata as typeof fixture.metadata) ?? fixture.metadata,
      }),
      pattern,
    )
  }
})

test('cloud preview rejects corrupted chunks and supports cancellation before any fetch', async () => {
  const plaintext = encoder.encode('Authenticated payload')
  const fixture = await createCloudFixture(plaintext)
  const corrupted = new Uint8Array(fixture.ciphertext.slice(0))
  corrupted[0] ^= 0x01
  let urls = 0
  const corruptReader = createCloudPreviewReader({
    token: 'test-token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async () => corrupted.buffer,
  })
  await assert.rejects(
    () => loadPreviewContent(corruptReader, { name: 'note.txt', sizeBytes: plaintext.byteLength }, {
      createObjectUrl: () => { urls += 1; return 'blob:never' },
    }),
    (error: unknown) => error instanceof Error && !isPreviewAbort(error),
  )
  assert.equal(urls, 0)

  const controller = new AbortController()
  controller.abort()
  let fetched = 0
  const cancelledReader = createCloudPreviewReader({
    token: 'test-token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async () => { fetched += 1; return fixture.ciphertext.slice(0) },
  })
  await assert.rejects(
    () => loadPreviewContent(cancelledReader, { name: 'note.txt', sizeBytes: plaintext.byteLength }, {
      signal: controller.signal,
    }),
    (error: unknown) => isPreviewAbort(error),
  )
  assert.equal(fetched, 0)

  // Abort after fetching a chunk but before decrypting it also stops cleanly.
  const midController = new AbortController()
  const midReader = createCloudPreviewReader({
    token: 'test-token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async (_path, _token, signal) => {
      fetched += 1
      assert.equal(signal, midController.signal)
      midController.abort()
      return fixture.ciphertext.slice(0)
    },
  })
  await assert.rejects(
    () => midReader.readPrefix(64, midController.signal),
    (error: unknown) => isPreviewAbort(error),
  )
  assert.equal(fetched, 1)
})

test('oversized cloud media falls back before fetching or decrypting any chunk', async () => {
  const plaintext = encoder.encode('x')
  const fixture = await createCloudFixture(plaintext)
  const sizeBytes = PREVIEW_LIMITS.imageBytes + 1
  const chunkCount = Math.ceil(sizeBytes / CLOUD_CHUNK_SIZE)
  let fetched = 0
  const reader = createCloudPreviewReader({
    token: 'test-token',
    ownerId,
    key: fixture.cloudKey,
    record: { id: itemId, chunk_count: chunkCount, data_length: sizeBytes },
    metadata: {
      ...fixture.metadata,
      bytes: sizeBytes,
      chunkIvs: Array.from({ length: chunkCount }, () => fixture.metadata.chunkIvs[0]),
    },
    fetchChunk: async () => { fetched += 1; return new ArrayBuffer(0) },
  })
  assert.equal(reader.totalBytes, sizeBytes)
  const loaded = await loadPreviewContent(reader, {
    name: 'huge.png',
    type: 'image/png',
    sizeBytes,
  })
  assert.equal(loaded.content.kind, 'unsupported')
  if (loaded.content.kind === 'unsupported') assert.match(loaded.content.reason, /limited to 64 MB/)
  assert.equal(fetched, 0)
})
