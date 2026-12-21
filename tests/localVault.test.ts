import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'

const vault = await import('../src/lib/localVault.ts')
const backup = await import('../src/lib/backup.ts')

const databaseName = 'ashraful-vault-local'
const oldPassword = 'integration old master password'
const newPassword = 'integration new master password'

async function clearTestDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('Could not clear test vault'))
    request.onblocked = () => reject(new Error('Test vault database deletion was blocked'))
  })
}

async function decryptEntries(
  key: CryptoKey,
  records: vault.EncryptedRecord[],
): Promise<vault.PlainVaultRecord[]> {
  const entries: vault.PlainVaultRecord[] = []
  for (const record of records) {
    const [data, metadata] = await Promise.all([
      vault.decryptRecordData(key, record),
      vault.decryptRecordMetadata<Record<string, unknown>>(key, record),
    ])
    entries.push({ id: record.id, kind: record.kind, data, metadata })
  }
  return entries
}

async function readFileBytes(key: CryptoKey, record: vault.EncryptedRecord): Promise<Uint8Array> {
  const chunks: ArrayBuffer[] = []
  let length = 0
  for await (const chunk of vault.decryptRecordChunks(key, record)) {
    chunks.push(chunk)
    length += chunk.byteLength
  }
  const result = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    result.set(new Uint8Array(chunk), offset)
    offset += chunk.byteLength
  }
  return result
}

async function deleteStoredChunk(fileId: string, index: number): Promise<void> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open test vault'))
  })
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction('chunks', 'readwrite')
    tx.objectStore('chunks').delete(`${fileId}:${index.toString().padStart(10, '0')}`)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not modify test chunks'))
    tx.onabort = () => reject(tx.error ?? new Error('Could not modify test chunks'))
  }).finally(() => database.close())
}

test('IndexedDB lock settings, chunked files, concurrency checks, and password rotation', async () => {
  await clearTestDatabase()
  try {
    const key = await vault.initializeLocalVault(oldPassword)
    const fingerprint = await vault.getVaultFingerprint()
    assert.deepEqual(await vault.getVaultSecuritySettings(), vault.defaultVaultSecuritySettings)

    const settings = { inactivityMinutes: 1 as const, lockWhenHidden: true }
    await vault.saveVaultSecuritySettings(settings)
    const folderId = 'integration-folder'
    await vault.saveEncryptedRecord(
      key,
      folderId,
      'folder',
      new ArrayBuffer(0),
      { name: 'Research' },
      fingerprint,
    )

    const bytes = new Uint8Array(5 * 1024 * 1024)
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 251
    const fileId = 'integration-file'
    const metadata = {
      name: 'large.bin',
      bytes: bytes.byteLength,
      starred: false,
      trashed: false,
      parentId: folderId,
    }
    const progress: number[] = []
    await vault.saveEncryptedFile(
      key,
      fileId,
      new Blob([bytes]),
      metadata,
      fingerprint,
      (completed) => progress.push(completed),
    )

    const originalSnapshot = await vault.getEncryptedVaultSnapshot()
    assert.equal(originalSnapshot.records.length, 2)
    const originalFile = originalSnapshot.records.find((record) => record.id === fileId)
    assert.ok(originalFile)
    assert.equal(originalFile.dataFormat, 'chunked-v1')
    assert.deepEqual(progress, [4 * 1024 * 1024, bytes.byteLength])
    assert.deepEqual(await readFileBytes(key, originalFile), bytes)
    await assert.rejects(
      () => vault.saveEncryptedFile(key, fileId, new Blob([bytes]), metadata, fingerprint),
    )
    assert.deepEqual(await readFileBytes(key, originalFile), bytes)

    const recoveryBackup = await backup.createEncryptedBackup(key, originalSnapshot.records)
    const originalEntries = await decryptEntries(key, originalSnapshot.records)
    const fileRecord = originalSnapshot.records.find((record) => record.id === fileId)
    assert.ok(fileRecord)
    await vault.updateEncryptedRecordMetadata(
      key,
      fileRecord,
      { ...metadata, starred: true },
      fingerprint,
    )

    await assert.rejects(
      () => vault.replaceLocalVault(newPassword, originalEntries, {
        expectedFingerprint: fingerprint,
        expectedRevision: originalSnapshot.revision,
        settings,
      }),
      /Vault changed in another tab/,
    )
    assert.ok(await vault.unlockLocalVault(oldPassword))

    const changedSnapshot = await vault.getEncryptedVaultSnapshot()
    const changedRecords = await decryptEntries(key, changedSnapshot.records)
    const newKey = await vault.replaceLocalVault(newPassword, changedRecords, {
      expectedFingerprint: changedSnapshot.fingerprint,
      expectedRevision: changedSnapshot.revision,
      settings: changedSnapshot.settings,
    })
    assert.notEqual(await vault.getVaultFingerprint(), fingerprint)
    await assert.rejects(() => vault.unlockLocalVault(oldPassword), /Incorrect master password/)
    const unlockedKey = await vault.unlockLocalVault(newPassword)
    const rotatedRecords = await vault.listEncryptedRecords()
    const rotatedFile = rotatedRecords.find((record) => record.id === fileId)
    assert.ok(rotatedFile)
    assert.equal(rotatedFile.dataFormat, 'chunked-v1')
    assert.deepEqual(await readFileBytes(newKey, rotatedFile), bytes)
    assert.deepEqual(
      await vault.decryptRecordMetadata(unlockedKey, rotatedFile),
      { ...metadata, starred: true },
    )
    assert.deepEqual(await vault.getVaultSecuritySettings(), settings)

    const recovered = await backup.readEncryptedBackup(
      await recoveryBackup.blob.arrayBuffer(),
      recoveryBackup.recoveryKey,
    )
    assert.equal(recovered.find((entry) => entry.id === fileId)?.data.byteLength, bytes.byteLength)
    assert.equal(recovered.find((entry) => entry.id === fileId)?.metadata.starred, false)

    await deleteStoredChunk(fileId, 1)
    await assert.rejects(() => vault.decryptRecordData(unlockedKey, rotatedFile), /missing or has duplicate chunks/)
  } finally {
    await clearTestDatabase()
  }
})
