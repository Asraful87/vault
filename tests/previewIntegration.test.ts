import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { PREVIEW_LIMITS } from '../src/lib/filePreview.ts'
import { createLocalPreviewRequest } from '../src/lib/localPreview.ts'
import { createCloudPreviewRequest } from '../src/lib/cloudPreview.ts'
import { PreviewSessionHandle, startPreviewRun, type PreviewRun } from '../src/lib/previewFlow.ts'
import type { PreviewRequest } from '../src/lib/previewRequest.ts'
import type { ObjectUrlApi } from '../src/lib/previewSession.ts'
import { encryptedChunkId, encryptFileChunk } from '../src/lib/chunkCrypto.ts'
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

function urlRecorder(): { api: ObjectUrlApi; created: Blob[]; revoked: string[] } {
  const created: Blob[] = []
  const revoked: string[] = []
  let sequence = 0
  return {
    api: {
      createObjectURL(blob: Blob) {
        created.push(blob)
        sequence += 1
        return `blob:test-${sequence}`
      },
      revokeObjectURL(url: string) {
        revoked.push(url)
      },
    },
    created,
    revoked,
  }
}

async function runToSettlement(request: PreviewRequest, api: ObjectUrlApi) {
  const ready: Array<Awaited<ReturnType<typeof captureLoaded>>> = []
  const errors: string[] = []
  const progress: Array<[number, number]> = []
  const run = startPreviewRun(request, {
    urlApi: api,
    onProgress: (completed, total) => progress.push([completed, total]),
    onReady: (loaded) => ready.push(loaded),
    onError: (message) => errors.push(message),
  })
  await run.done
  return { run, ready, errors, progress }
}

async function captureLoaded(loaded: Parameters<NonNullable<Parameters<typeof startPreviewRun>[1]['onReady']>>[0]) {
  return loaded
}

async function createCloudFixture(plaintext: Uint8Array, options: { name?: string; type?: string } = {}) {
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
    name: options.name ?? 'note.txt',
    type: options.type ?? 'text/plain',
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

test('local vault preview request decrypts through the vault decryptor and preserves existing operations', async () => {
  await clearDatabase()
  try {
    const key = await vault.initializeLocalVault('integration local preview password')
    const plaintext = 'Local note previewed through the vault decryptor'
    const bytes = encoder.encode(plaintext)
    await vault.saveEncryptedFile(
      key,
      'local-note',
      new Blob([bytes as BlobPart], { type: 'text/plain' }),
      { name: 'note.txt', type: 'text/plain', bytes: bytes.byteLength, modified: '2026-12-22T10:00:00.000Z', starred: false, trashed: false },
      await vault.getVaultFingerprint(),
    )
    const snapshot = await vault.getEncryptedVaultSnapshot()
    const record = snapshot.records.find((entry) => entry.id === 'local-note')
    assert.ok(record)
    const recordCiphertextBefore = new Uint8Array(record.ciphertext).slice()

    const metadata = await vault.decryptRecordMetadata<{
      name: string
      type?: string
      bytes?: number
      modified?: string
    }>(key, record)
    const request = createLocalPreviewRequest(key, record, metadata)
    assert.equal(request.id, 'local-note')
    assert.equal(request.name, 'note.txt')
    assert.equal(request.type, 'text/plain')
    assert.equal(request.sizeBytes, bytes.byteLength)
    assert.equal(request.modified, '2026-12-22T10:00:00.000Z')

    const { api, created, revoked } = urlRecorder()
    const { run, ready, errors } = await runToSettlement(request, api)
    assert.deepEqual(errors, [])
    assert.equal(ready.length, 1)
    const loaded = ready[0]
    assert.equal(loaded.content.kind, 'text')
    if (loaded.content.kind === 'text') assert.equal(loaded.content.text, plaintext)
    assert.equal(created.length, 0)
    run.close()
    assert.deepEqual(revoked, [])

    // Previewing must not mutate encrypted records or break existing vault operations.
    const afterPreview = await vault.getEncryptedVaultSnapshot()
    const unchanged = afterPreview.records.find((entry) => entry.id === 'local-note')
    assert.ok(unchanged)
    assert.deepEqual(new Uint8Array(unchanged.ciphertext), recordCiphertextBefore)

    const fingerprint = await vault.getVaultFingerprint()
    await vault.updateEncryptedRecordMetadata(
      key,
      unchanged,
      { ...metadata, starred: true },
      fingerprint,
    )
    const starredSnapshot = await vault.getEncryptedVaultSnapshot()
    const starred = starredSnapshot.records.find((entry) => entry.id === 'local-note')
    assert.ok(starred)
    const starredMetadata = await vault.decryptRecordMetadata<{ starred?: boolean }>(key, starred)
    assert.equal(starredMetadata.starred, true)

    await vault.deleteEncryptedRecord('local-note', await vault.getVaultFingerprint())
    const finalSnapshot = await vault.getEncryptedVaultSnapshot()
    assert.equal(finalSnapshot.records.some((entry) => entry.id === 'local-note'), false)
  } finally {
    await clearDatabase()
  }
})

test('local preview requests always exist and fall back for unsupported, oversized, and damaged records', async () => {
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  ) as CryptoKey
  // A deliberately undecryptable record proves these fallbacks never touch chunks.
  const brokenRecord: vault.EncryptedRecord = {
    id: 'broken-record',
    kind: 'file',
    iv: new Uint8Array(12),
    ciphertext: new ArrayBuffer(4),
    metadataIv: new Uint8Array(12),
    encryptedMetadata: new ArrayBuffer(4),
    dataCryptoVersion: 2,
    metadataCryptoVersion: 2,
    dataFormat: 'chunked-v1',
    chunkCount: 1,
    dataLength: 4,
    chunkSize: 4 * 1024 * 1024,
  }
  const { api } = urlRecorder()

  const unsupported = createLocalPreviewRequest(key, brokenRecord, {
    name: 'bundle.zip',
    type: 'application/zip',
    bytes: 2048,
    modified: '2026-12-22T10:00:00.000Z',
  })
  const unsupportedRun = await runToSettlement(unsupported, api)
  assert.deepEqual(unsupportedRun.errors, [])
  assert.equal(unsupportedRun.ready[0].content.kind, 'unsupported')
  if (unsupportedRun.ready[0].content.kind === 'unsupported') {
    assert.match(unsupportedRun.ready[0].content.reason, /Archive files are not expanded/)
  }
  unsupportedRun.run.close()

  const oversizedBytes = PREVIEW_LIMITS.imageBytes + 1
  const oversized = createLocalPreviewRequest(key, brokenRecord, {
    name: 'huge.png',
    type: 'image/png',
    bytes: oversizedBytes,
  })
  const oversizedRun = await runToSettlement(oversized, api)
  assert.deepEqual(oversizedRun.errors, [])
  assert.equal(oversizedRun.ready[0].content.kind, 'unsupported')
  if (oversizedRun.ready[0].content.kind === 'unsupported') {
    assert.match(oversizedRun.ready[0].content.reason, /limited to 64 MB/)
  }
  assert.equal(oversizedRun.ready.length, 1)
  oversizedRun.run.close()

  // Fallback metadata keeps a usable request so the dialog can still show Download.
  const fallbackRequest = createLocalPreviewRequest(key, { ...brokenRecord, dataLength: 4 }, { name: '  ' })
  assert.equal(fallbackRequest.name, 'Untitled file')
  assert.equal(fallbackRequest.sizeBytes, 4)

  // A damaged encrypted record reaches the dialog error card rather than crashing the shell.
  const damaged = createLocalPreviewRequest(key, { ...brokenRecord, dataLength: 0 }, {
    name: 'damaged.txt',
    bytes: 0,
  })
  const damagedRun = await runToSettlement(damaged, api)
  assert.equal(damagedRun.ready.length, 0)
  assert.equal(damagedRun.errors.length, 1)

  assert.throws(
    () => createLocalPreviewRequest(key, { ...brokenRecord, kind: 'folder' }, { name: 'Folder' }),
    /Only files can be opened in the preview dialog/,
  )
})

test('cloud preview request streams chunks with token, path, signal, and progress, then revokes its media URL', async () => {
  const plaintext = 'Cloud note decrypted one authenticated chunk at a time'
  const textFixture = await createCloudFixture(encoder.encode(plaintext))
  const calls: Array<{ path: string; token: string; signal?: AbortSignal }> = []
  const textRequest = createCloudPreviewRequest({
    token: 'text-token',
    ownerId,
    key: textFixture.cloudKey,
    record: textFixture.record,
    metadata: textFixture.metadata,
    fetchChunk: async (path, token, signal) => {
      calls.push({ path, token, signal })
      return textFixture.ciphertext.slice(0)
    },
  })
  assert.equal(textRequest.id, itemId)
  assert.equal(textRequest.name, 'note.txt')
  assert.equal(textRequest.sizeBytes, textFixture.metadata.bytes)

  const { api, created, revoked } = urlRecorder()
  const textRun = await runToSettlement(textRequest, api)
  assert.deepEqual(textRun.errors, [])
  assert.equal(textRun.ready.length, 1)
  assert.equal(textRun.ready[0].content.kind, 'text')
  if (textRun.ready[0].content.kind === 'text') assert.equal(textRun.ready[0].content.text, plaintext)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, `items/${itemId}/chunks/0`)
  assert.equal(calls[0].token, 'text-token')
  assert.ok(calls[0].signal instanceof AbortSignal)
  assert.equal(calls[0].signal?.aborted, false)
  assert.equal(created.length, 0)

  // Closing the preview aborts the signal handed to chunk requests.
  textRun.run.close()
  assert.equal(calls[0].signal?.aborted, true)

  // Image previews decrypt into a Blob URL that the session handle revokes on lock/sign-out.
  const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const imageFixture = await createCloudFixture(imageBytes, { name: 'diagram.png', type: 'image/png' })
  const imageRequest = createCloudPreviewRequest({
    token: 'media-token',
    ownerId,
    key: imageFixture.cloudKey,
    record: imageFixture.record,
    metadata: imageFixture.metadata,
    fetchChunk: async () => imageFixture.ciphertext.slice(0),
  })
  const imageRun = await runToSettlement(imageRequest, api)
  assert.deepEqual(imageRun.errors, [])
  assert.equal(imageRun.ready.length, 1)
  assert.equal(imageRun.ready[0].content.kind, 'image')
  let imageUrl = ''
  if (imageRun.ready[0].content.kind === 'image') imageUrl = imageRun.ready[0].content.url
  assert.equal(imageUrl, 'blob:test-1')
  assert.equal(created.length, 1)
  assert.equal(created[0].type, 'image/png')
  assert.deepEqual(imageRun.progress, [[0, imageBytes.byteLength], [imageBytes.byteLength, imageBytes.byteLength]])

  const handle = new PreviewSessionHandle()
  handle.attach(imageRun.run.session)
  handle.close() // Equivalent to locking the vault or signing out.
  assert.equal(handle.active, null)
  assert.deepEqual(revoked, ['blob:test-1'])
  assert.equal(imageRun.run.closed, true)
  assert.equal(imageFixture.metadata.name, 'diagram.png')
})

test('cloud preview falls back for unsupported, oversized, and invalid-metadata files before fetching chunks', async () => {
  const fixture = await createCloudFixture(encoder.encode('x'))
  const { api, created } = urlRecorder()
  let fetches = 0
  const fetchChunk = async (): Promise<ArrayBuffer> => {
    fetches += 1
    throw new Error('No chunk should be fetched for fallbacks')
  }

  const unsupported = createCloudPreviewRequest({
    token: 'token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: { ...fixture.metadata, name: 'bundle.zip', type: 'application/zip' },
    fetchChunk,
  })
  const unsupportedRun = await runToSettlement(unsupported, api)
  assert.deepEqual(unsupportedRun.errors, [])
  assert.equal(unsupportedRun.ready[0].content.kind, 'unsupported')
  if (unsupportedRun.ready[0].content.kind === 'unsupported') {
    assert.match(unsupportedRun.ready[0].content.reason, /Archive files are not expanded/)
  }
  unsupportedRun.run.close()

  const oversizedBytes = PREVIEW_LIMITS.imageBytes + 1
  const oversizedChunks = Math.ceil(oversizedBytes / CLOUD_CHUNK_SIZE)
  const oversized = createCloudPreviewRequest({
    token: 'token',
    ownerId,
    key: fixture.cloudKey,
    record: { id: itemId, chunk_count: oversizedChunks, data_length: oversizedBytes },
    metadata: {
      ...fixture.metadata,
      name: 'huge.png',
      type: 'image/png',
      bytes: oversizedBytes,
      chunkIvs: Array.from({ length: oversizedChunks }, () => fixture.metadata.chunkIvs[0]),
    },
    fetchChunk,
  })
  const oversizedRun = await runToSettlement(oversized, api)
  assert.deepEqual(oversizedRun.errors, [])
  assert.equal(oversizedRun.ready[0].content.kind, 'unsupported')
  if (oversizedRun.ready[0].content.kind === 'unsupported') {
    assert.match(oversizedRun.ready[0].content.reason, /limited to 64 MB/)
  }
  oversizedRun.run.close()

  // Invalid encrypted metadata produces a request whose dialog shows the fallback card (with Download).
  for (const [overrides, pattern] of [
    [{ metadata: { ...fixture.metadata, chunkSize: CLOUD_CHUNK_SIZE / 2 } }, /chunk size is not supported/],
    [{ record: { ...fixture.record, chunk_count: fixture.record.chunk_count + 1 } }, /invalid chunk count/],
    [{ metadata: { ...fixture.metadata, chunkIvs: [] } }, /missing chunk IVs/],
    [{ record: { ...fixture.record, data_length: fixture.record.data_length + 1 } }, /length does not match/],
  ] as const) {
    const invalid = createCloudPreviewRequest({
      token: 'token',
      ownerId,
      key: fixture.cloudKey,
      record: 'record' in overrides ? overrides.record : fixture.record,
      metadata: 'metadata' in overrides ? overrides.metadata : fixture.metadata,
      fetchChunk,
    })
    assert.equal(invalid.id, itemId)
    const invalidRun = await runToSettlement(invalid, api)
    assert.equal(invalidRun.ready.length, 0)
    assert.equal(invalidRun.errors.length, 1)
    assert.match(invalidRun.errors[0], pattern)
    invalidRun.run.close()
  }
  assert.equal(fetches, 0)
  assert.equal(created.length, 0)
})

test('cloud preview reports missing chunks, corrupted chunks, and auth failures without URLs or stale updates', async () => {
  const imageBytes = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70])
  const fixture = await createCloudFixture(imageBytes, { name: 'photo.jpg', type: 'image/jpeg' })
  const { api, created } = urlRecorder()

  const missing = createCloudPreviewRequest({
    token: 'token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async () => { throw new Error('Chunk not found') },
  })
  const missingRun = await runToSettlement(missing, api)
  assert.deepEqual(missingRun.errors, ['Chunk not found'])
  assert.equal(missingRun.ready.length, 0)
  assert.equal(missingRun.run.closed, true)

  const corrupted = fixture.ciphertext.slice(0)
  new Uint8Array(corrupted)[0] ^= 0xff
  const tampered = createCloudPreviewRequest({
    token: 'token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async () => corrupted,
  })
  const tamperedRun = await runToSettlement(tampered, api)
  assert.equal(tamperedRun.ready.length, 0)
  assert.equal(tamperedRun.errors.length, 1)
  assert.ok(tamperedRun.errors[0].length > 0)
  assert.equal(tamperedRun.run.closed, true)

  const authFailure = createCloudPreviewRequest({
    token: 'expired-token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async () => { throw new Error('Cloud request failed (401)') },
  })
  const authRun = await runToSettlement(authFailure, api)
  assert.deepEqual(authRun.errors, ['Cloud request failed (401)'])
  assert.equal(authRun.ready.length, 0)
  assert.equal(authRun.run.closed, true)
  assert.equal(created.length, 0)
})

test('switching cloud previews aborts the old request, drops late results, and reopens cleanly after lock', async () => {
  const { api, created, revoked } = urlRecorder()
  let releaseFirst!: (value: ArrayBuffer) => void
  const firstPending = new Promise<ArrayBuffer>((resolve) => { releaseFirst = resolve })
  let firstSignal: AbortSignal | undefined
  let markFetchStarted!: () => void
  const fetchStarted = new Promise<void>((resolve) => { markFetchStarted = resolve })
  const firstFixture = await createCloudFixture(new Uint8Array([1, 2, 3, 4]), { name: 'first.png', type: 'image/png' })
  const secondFixture = await createCloudFixture(new Uint8Array([5, 6, 7, 8]), { name: 'second.png', type: 'image/png' })

  const firstRequest = createCloudPreviewRequest({
    token: 'token',
    ownerId,
    key: firstFixture.cloudKey,
    record: firstFixture.record,
    metadata: firstFixture.metadata,
    fetchChunk: async (_path, _token, signal) => {
      firstSignal = signal
      markFetchStarted()
      return firstPending
    },
  })
  const firstReady: string[] = []
  const firstErrors: string[] = []
  const runFirst = startPreviewRun(firstRequest, {
    urlApi: api,
    onReady: () => firstReady.push('first'),
    onError: (message) => firstErrors.push(message),
  })
  const handle = new PreviewSessionHandle()
  handle.attach(runFirst.session)
  await fetchStarted
  assert.equal(firstSignal?.aborted, false)

  let releaseSecond!: (value: ArrayBuffer) => void
  const secondPending = new Promise<ArrayBuffer>((resolve) => { releaseSecond = resolve })
  const secondRequest = createCloudPreviewRequest({
    token: 'token',
    ownerId,
    key: secondFixture.cloudKey,
    record: secondFixture.record,
    metadata: secondFixture.metadata,
    fetchChunk: async () => secondPending,
  })
  const secondReady: string[] = []
  const secondErrors: string[] = []
  const runSecond = startPreviewRun(secondRequest, {
    urlApi: api,
    onReady: (loaded) => {
      if (loaded.content.kind === 'image') secondReady.push(loaded.content.url)
    },
    onError: (message) => secondErrors.push(message),
  })
  handle.attach(runSecond.session) // Switching previews closes the previous session synchronously.
  assert.equal(runFirst.session.signal.aborted, true)
  assert.equal(firstSignal?.aborted, true)
  assert.equal(handle.active, runSecond.session)

  // The old file's chunk resolves late: it must not create a URL or emit callbacks.
  releaseFirst(firstFixture.ciphertext.slice(0))
  await runFirst.done
  assert.deepEqual(firstReady, [])
  assert.deepEqual(firstErrors, [])
  assert.equal(created.length, 0)

  // The new preview completes and owns the only Blob URL.
  releaseSecond(secondFixture.ciphertext.slice(0))
  await runSecond.done
  assert.deepEqual(secondErrors, [])
  assert.deepEqual(secondReady, ['blob:test-1'])
  assert.equal(created.length, 1)

  // Lock/sign-out cleanup revokes the URL and clears the handle.
  handle.close()
  assert.equal(handle.active, null)
  assert.deepEqual(revoked, ['blob:test-1'])
  assert.equal(runSecond.closed, true)

  // After "unlocking", a fresh preview works with a new session handle.
  const reopenedHandle = new PreviewSessionHandle()
  const thirdFixture = await createCloudFixture(encoder.encode('after unlock'), { name: 'after.txt' })
  const thirdRequest = createCloudPreviewRequest({
    token: 'fresh-token',
    ownerId,
    key: thirdFixture.cloudKey,
    record: thirdFixture.record,
    metadata: thirdFixture.metadata,
    fetchChunk: async () => thirdFixture.ciphertext.slice(0),
  })
  const thirdReady: string[] = []
  const thirdRun: PreviewRun = startPreviewRun(thirdRequest, {
    urlApi: api,
    onReady: (loaded) => {
      if (loaded.content.kind === 'text') thirdReady.push(loaded.content.text)
    },
  })
  reopenedHandle.attach(thirdRun.session)
  await thirdRun.done
  assert.deepEqual(thirdReady, ['after unlock'])
  reopenedHandle.close()
  assert.equal(thirdRun.session.closed, true)
  assert.equal(reopenedHandle.active, null)
})

test('cloud preview request leaves the API record and metadata objects untouched', async () => {
  const fixture = await createCloudFixture(encoder.encode('immutable inputs'))
  const recordSnapshot = structuredClone(fixture.record)
  const metadataSnapshot = structuredClone(fixture.metadata)
  const request = createCloudPreviewRequest({
    token: 'token',
    ownerId,
    key: fixture.cloudKey,
    record: fixture.record,
    metadata: fixture.metadata,
    fetchChunk: async () => fixture.ciphertext.slice(0),
  })
  const { api } = urlRecorder()
  const { run, ready, errors } = await runToSettlement(request, api)
  assert.deepEqual(errors, [])
  assert.equal(ready[0].content.kind, 'text')
  run.close()
  assert.deepEqual(fixture.record, recordSnapshot)
  assert.deepEqual(fixture.metadata, metadataSnapshot)
  // Encrypted chunk helper still addresses the same chunk id used by the reader.
  assert.equal(encryptedChunkId(itemId, 0), `${itemId}:0000000000`)
})
