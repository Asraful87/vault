import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  MemoryZipSink,
  writeFolderZip,
  type FolderArchiveItem,
} from '../src/lib/folderArchive.ts'
import {
  openCloudZipFile,
  openLocalZipFile,
} from '../src/lib/folderSources.ts'
import {
  CLOUD_CHUNK_SIZE,
  bytesToArrayBuffer,
  createCloudKey,
  encodeBase64,
  wrapCloudDek,
  type CloudFileMetadata,
} from '../src/lib/cloudCrypto.ts'
import { encryptFileChunk, encryptedChunkId } from '../src/lib/chunkCrypto.ts'
import { randomBytes } from '../src/lib/crypto.ts'
import { openZip } from '../src/lib/zip.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const databaseName = 'ashraful-vault-local'

function pattern(length: number, seed: number): Uint8Array {
  const output = new Uint8Array(length)
  for (let index = 0; index < length; index += 1) {
    output[index] = (index * 31 + seed) % 251
  }
  return output
}

async function deleteChunk(fileId: string, index: number): Promise<void> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open test vault'))
  })
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction('chunks', 'readwrite')
    tx.objectStore('chunks').delete(encryptedChunkId(fileId, index))
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not modify test chunks'))
    tx.onabort = () => reject(tx.error ?? new Error('Could not modify test chunks'))
  }).finally(() => database.close())
}

test('Local Vault folder ZIP streams multi-chunk decrypted files and reports a missing chunk without corrupting the archive', async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('Could not clear test vault'))
    request.onblocked = () => reject(new Error('Test vault deletion was blocked'))
  })
  const vault = await import('../src/lib/localVault.ts')
  const key = await vault.initializeLocalVault('local folder zip test password')
  const fingerprint = await vault.getVaultFingerprint()
  const folderId = 'local-zip-folder'
  await vault.saveEncryptedRecord(
    key,
    folderId,
    'folder',
    new ArrayBuffer(0),
    { name: 'Local Folder' },
    fingerprint,
  )
  const goodId = 'local-zip-good'
  const goodBytes = pattern(4 * 1024 * 1024 + 12_345, 7)
  await vault.saveEncryptedFile(
    key,
    goodId,
    new Blob([goodBytes]),
    { name: 'বড়-good.bin', bytes: goodBytes.byteLength, parentId: folderId },
    fingerprint,
  )
  const brokenId = 'local-zip-broken'
  const brokenBytes = encoder.encode('broken local content')
  await vault.saveEncryptedFile(
    key,
    brokenId,
    new Blob([brokenBytes]),
    { name: 'broken.bin', bytes: brokenBytes.byteLength, parentId: folderId },
    fingerprint,
  )
  await deleteChunk(brokenId, 0)

  const records = await vault.listEncryptedRecords()
  const goodRecord = records.find((record) => record.id === goodId)
  const brokenRecord = records.find((record) => record.id === brokenId)
  assert.ok(goodRecord)
  assert.ok(brokenRecord)

  const items: FolderArchiveItem[] = [
    { id: folderId, kind: 'folder', name: 'Local Folder' },
    { id: goodId, kind: 'file', name: 'বড়-good.bin', parentId: folderId, size: goodBytes.byteLength },
    { id: brokenId, kind: 'file', name: 'broken.bin', parentId: folderId, size: brokenBytes.byteLength },
    { id: 'trashed-file', kind: 'file', name: 'trashed.txt', parentId: folderId, trashed: true },
  ]
  const sink = new MemoryZipSink()
  const result = await writeFolderZip({
    items,
    rootId: folderId,
    sink,
    shouldFinalize: (summary) => summary.failed.length === 0 || summary.filesWritten > 0,
    openFile: (entry) => {
      const record = records.find((candidate) => candidate.id === entry.itemId)
      if (!record) throw new Error('missing local encrypted record')
      return openLocalZipFile(key, record)
    },
  })

  assert.equal(result.finalized, true)
  assert.equal(result.filesWritten, 1)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].path, 'Local Folder/broken.bin')
  assert.match(result.failed[0].reason, /missing or has duplicate chunks/)
  assert.equal(result.excludedTrashed, 1)
  const archive = await openZip(sink.toUint8Array())
  assert.deepEqual(archive.names, ['Local Folder/বড়-good.bin'])
  assert.deepEqual(await archive.read('Local Folder/বড়-good.bin'), goodBytes)

  const cancelController = new AbortController()
  const cancelStream = openLocalZipFile(key, goodRecord, cancelController.signal)
  const firstChunk = await cancelStream.next()
  assert.equal(firstChunk.done, false)
  assert.deepEqual(firstChunk.value, goodBytes.subarray(0, 4 * 1024 * 1024))
  cancelController.abort()
  await assert.rejects(
    () => cancelStream.next(),
    (cause: unknown) => cause instanceof Error && cause.name === 'AbortError',
  )
})

test('Cloud Vault folder ZIP decrypts chunk-by-chunk, preserves metadata names, and rolls back tampered chunks', async () => {
  const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const fileId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const created = await createCloudKey('Cloud folder zip test password!', ownerId)
  const totalBytes = CLOUD_CHUNK_SIZE + 4096
  const plaintext = pattern(totalBytes, 11)
  const chunks: ArrayBuffer[] = [
    bytesToArrayBuffer(plaintext.subarray(0, CLOUD_CHUNK_SIZE)),
    bytesToArrayBuffer(plaintext.subarray(CLOUD_CHUNK_SIZE)),
  ]
  const dekBytes = randomBytes(32)
  const wrapped = await wrapCloudDek(created.key, ownerId, fileId, dekBytes)
  const dekKey = await crypto.subtle.importKey(
    'raw',
    bytesToArrayBuffer(dekBytes),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  )
  const encrypted = []
  for (let index = 0; index < chunks.length; index += 1) {
    encrypted.push(await encryptFileChunk(
      dekKey,
      fileId,
      index,
      chunks.length,
      totalBytes,
      CLOUD_CHUNK_SIZE,
      chunks[index],
      randomBytes(12),
    ))
  }
  const metadata: CloudFileMetadata = {
    kind: 'file',
    name: 'বড়-cloud.bin',
    type: 'application/octet-stream',
    bytes: totalBytes,
    modified: '2026-12-26T00:00:00.000Z',
    parentId: 'cloud-folder',
    chunkSize: CLOUD_CHUNK_SIZE,
    chunkIvs: encrypted.map((chunk) => encodeBase64(chunk.iv)),
    wrappedDek: wrapped.wrappedDek,
    dekIv: wrapped.dekIv,
  }
  const ciphertextByPath = new Map<string, ArrayBuffer>(
    encrypted.map((chunk, index) => [`items/${fileId}/chunks/${index}`, chunk.ciphertext]),
  )
  const calls: Array<{ path: string; token: string; signal?: AbortSignal | null }> = []
  const fetchChunk = async (path: string, token: string, init?: RequestInit): Promise<ArrayBuffer> => {
    calls.push({ path, token, signal: init?.signal })
    const value = ciphertextByPath.get(path)
    if (!value) throw new Error(`missing test chunk ${path}`)
    return value.slice(0)
  }
  const record = {
    id: fileId,
    item_kind: 'file' as const,
    status: 'complete' as const,
    chunk_count: encrypted.length,
  }
  const items: FolderArchiveItem[] = [
    { id: 'cloud-folder', kind: 'folder', name: 'Cloud Folder' },
    { id: fileId, kind: 'file', name: metadata.name, parentId: 'cloud-folder', size: totalBytes },
    { id: 'cloud-other', kind: 'file', name: 'other.txt', parentId: 'cloud-folder', size: 1 },
  ]
  const sink = new MemoryZipSink()
  const result = await writeFolderZip({
    items,
    rootId: 'cloud-folder',
    sink,
    shouldFinalize: (summary) => summary.failed.length === 0 || summary.filesWritten > 0,
    openFile: (entry) => {
      if (entry.itemId === 'cloud-other') {
        return (async function* () {
          yield encoder.encode('other')
        })()
      }
      return openCloudZipFile({
        key: created.key,
        ownerId,
        token: 'cloud-test-token',
        record,
        metadata,
        fetchChunk,
      })
    },
  })
  assert.equal(result.finalized, true)
  assert.equal(result.filesWritten, 2)
  assert.deepEqual(result.failed, [])
  assert.deepEqual(calls.map((call) => call.path), [
    `items/${fileId}/chunks/0`,
    `items/${fileId}/chunks/1`,
  ])
  assert.ok(calls.every((call) => call.token === 'cloud-test-token'))
  const archive = await openZip(sink.toUint8Array())
  assert.deepEqual([...archive.names].sort(), [
    'Cloud Folder/বড়-cloud.bin',
    'Cloud Folder/other.txt',
  ].sort())
  assert.deepEqual(await archive.read('Cloud Folder/বড়-cloud.bin'), plaintext)
  assert.equal(decoder.decode(await archive.read('Cloud Folder/other.txt')), 'other')

  const cancelController = new AbortController()
  const cancelCalls: string[] = []
  let cancelSignal: AbortSignal | null | undefined
  const cancelStream = openCloudZipFile({
    key: created.key,
    ownerId,
    token: 'cloud-test-token',
    record,
    metadata,
    signal: cancelController.signal,
    fetchChunk: async (path, token, init) => {
      assert.equal(token, 'cloud-test-token')
      cancelSignal = init?.signal
      cancelCalls.push(path)
      const value = ciphertextByPath.get(path)
      if (!value) throw new Error(`missing test chunk ${path}`)
      return value.slice(0)
    },
  })
  const firstCancelChunk = await cancelStream.next()
  assert.equal(firstCancelChunk.done, false)
  assert.deepEqual(firstCancelChunk.value, plaintext.subarray(0, CLOUD_CHUNK_SIZE))
  cancelController.abort()
  await assert.rejects(
    () => cancelStream.next(),
    (cause: unknown) => cause instanceof Error && cause.name === 'AbortError',
  )
  assert.equal(cancelCalls.length, 1)
  assert.equal(cancelSignal, cancelController.signal)

  const chunkOnePath = `items/${fileId}/chunks/1`
  const originalChunk = ciphertextByPath.get(chunkOnePath)!
  const tampered = originalChunk.slice(0)
  new Uint8Array(tampered)[0] ^= 0x01
  ciphertextByPath.set(chunkOnePath, tampered)
  const tamperedSink = new MemoryZipSink()
  const tamperedResult = await writeFolderZip({
    items: [{ id: 'cloud-folder', kind: 'folder', name: 'Cloud Folder' }, items[1]],
    rootId: 'cloud-folder',
    sink: tamperedSink,
    shouldFinalize: (summary) => summary.failed.length === 0 || summary.filesWritten > 0,
    openFile: () => openCloudZipFile({
      key: created.key,
      ownerId,
      token: 'cloud-test-token',
      record,
      metadata,
      fetchChunk,
    }),
  })
  assert.equal(tamperedResult.finalized, false)
  assert.equal(tamperedResult.filesWritten, 0)
  assert.equal(tamperedResult.failed.length, 1)
  assert.match(tamperedResult.failed[0].reason, /operation|decrypt|auth/i)
  ciphertextByPath.set(chunkOnePath, originalChunk)

  await assert.rejects(
    async () => {
      for await (const _chunk of openCloudZipFile({
        key: created.key,
        ownerId,
        token: 'cloud-test-token',
        record: { ...record, status: 'deleting' },
        metadata,
        fetchChunk,
      })) {
        // The generator must reject before yielding any bytes.
      }
    },
    /not complete/,
  )
})
