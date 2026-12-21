import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createEncryptedBackup, readEncryptedBackup } from '../src/lib/backup.ts'
import {
  decryptAesGcm,
  deriveAesKey,
  encryptAesGcm,
  randomBytes,
} from '../src/lib/crypto.ts'
import type { EncryptedRecord } from '../src/lib/localVault.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

async function createRecord(
  key: CryptoKey,
  data: ArrayBuffer,
  metadata: Record<string, unknown>,
): Promise<EncryptedRecord> {
  const id = crypto.randomUUID()
  const kind = 'file'
  const dataIv = randomBytes(12)
  const metadataIv = randomBytes(12)
  const [encryptedData, encryptedMetadata] = await Promise.all([
    encryptAesGcm(data, key, dataIv, encoder.encode(`record:${id}:${kind}:data:v2`)),
    encryptAesGcm(
      encoder.encode(JSON.stringify(metadata)).buffer as ArrayBuffer,
      key,
      metadataIv,
      encoder.encode(`record:${id}:${kind}:metadata:v2`),
    ),
  ])
  return {
    id,
    kind,
    iv: encryptedData.iv,
    ciphertext: encryptedData.ciphertext,
    metadataIv: encryptedMetadata.iv,
    encryptedMetadata: encryptedMetadata.ciphertext,
    dataCryptoVersion: 2,
    metadataCryptoVersion: 2,
  }
}

async function sampleKey(): Promise<CryptoKey> {
  return deriveAesKey('test-only master password', randomBytes(16), 100_000)
}

test('encrypt/decrypt round trip and wrong key rejection', async () => {
  const key = await sampleKey()
  const iv = randomBytes(12)
  const plaintext = encoder.encode('sensitive document bytes').buffer as ArrayBuffer
  const envelope = await encryptAesGcm(plaintext, key, iv)
  assert.equal(decoder.decode(await decryptAesGcm(envelope.ciphertext, key, iv)), 'sensitive document bytes')
  const wrongKey = await sampleKey()
  await assert.rejects(() => decryptAesGcm(envelope.ciphertext, wrongKey, iv))
})

test('a different password-derived key cannot unlock authenticated data', async () => {
  const salt = randomBytes(16)
  const correctKey = await deriveAesKey('test-only master password', salt)
  const wrongKey = await deriveAesKey('another test password', salt)
  const check = await encryptAesGcm(
    encoder.encode('vault-key-check').buffer as ArrayBuffer,
    correctKey,
    randomBytes(12),
  )
  await assert.rejects(() => decryptAesGcm(check.ciphertext, wrongKey, check.iv))
})

test('encrypted backup restores files and metadata with a recovery key', async () => {
  const key = await sampleKey()
  const folder = await createRecord(key, new ArrayBuffer(0), { name: 'Identity' })
  folder.kind = 'folder'
  const folderDataIv = randomBytes(12)
  const folderMetadataIv = randomBytes(12)
  const folderData = await encryptAesGcm(new ArrayBuffer(0), key, folderDataIv, encoder.encode(`record:${folder.id}:folder:data:v2`))
  const folderMetadata = await encryptAesGcm(
    encoder.encode(JSON.stringify({ name: 'Identity' })).buffer as ArrayBuffer,
    key,
    folderMetadataIv,
    encoder.encode(`record:${folder.id}:folder:metadata:v2`),
  )
  folder.iv = folderData.iv
  folder.ciphertext = folderData.ciphertext
  folder.metadataIv = folderMetadata.iv
  folder.encryptedMetadata = folderMetadata.ciphertext
  const data = encoder.encode('encrypted backup file').buffer as ArrayBuffer
  const record = await createRecord(key, data, {
    name: 'identity.pdf',
    bytes: data.byteLength,
    starred: true,
    parentId: folder.id,
  })

  const exported = await createEncryptedBackup(key, [record, folder])
  const restored = await readEncryptedBackup(await exported.blob.arrayBuffer(), exported.recoveryKey)
  assert.equal(restored.length, 2)
  const restoredFile = restored.find((entry) => entry.kind === 'file')
  const restoredFolder = restored.find((entry) => entry.kind === 'folder')
  assert.ok(restoredFile)
  assert.ok(restoredFolder)
  assert.equal(decoder.decode(restoredFile.data), 'encrypted backup file')
  assert.equal(restoredFile.metadata.name, 'identity.pdf')
  assert.equal(restoredFile.metadata.starred, true)
  assert.equal(restoredFile.metadata.parentId, folder.id)
  assert.equal(restoredFolder.metadata.name, 'Identity')

  const newVaultKey = await sampleKey()
  const newIv = randomBytes(12)
  const newCiphertext = await encryptAesGcm(restoredFile.data, newVaultKey, newIv)
  assert.equal(
    decoder.decode(await decryptAesGcm(newCiphertext.ciphertext, newVaultKey, newIv)),
    'encrypted backup file',
  )
})

test('rejects empty vault backups only when corrupted; valid empty backups restore empty', async () => {
  const key = await sampleKey()
  const backup = await createEncryptedBackup(key, [])
  assert.deepEqual(await readEncryptedBackup(await backup.blob.arrayBuffer(), backup.recoveryKey), [])
  const corrupted = await backup.blob.arrayBuffer()
  new Uint8Array(corrupted)[20] ^= 0x80
  await assert.rejects(() => readEncryptedBackup(corrupted, backup.recoveryKey))
})

test('rejects wrong recovery keys and corrupted record ciphertext', async () => {
  const key = await sampleKey()
  const data = encoder.encode('integrity check').buffer as ArrayBuffer
  const record = await createRecord(key, data, { name: 'notes.txt' })
  const backup = await createEncryptedBackup(key, [record])
  const bytes = await backup.blob.arrayBuffer()

  await assert.rejects(() => readEncryptedBackup(bytes, 'A'.repeat(43)), /authentication failed/)

  const corrupted = new Uint8Array(bytes.slice(0))
  const manifestLength = new DataView(bytes).getUint32(8, false)
  corrupted[24 + manifestLength] ^= 0x01
  await assert.rejects(() => readEncryptedBackup(corrupted.buffer, backup.recoveryKey), /record authentication failed/)
})

test('rejects backups with broken folder relationships', async () => {
  const key = await sampleKey()
  const record = await createRecord(key, new ArrayBuffer(0), {
    name: 'orphan.pdf',
    parentId: 'missing-folder',
  })
  const backup = await createEncryptedBackup(key, [record])
  const buffer = await backup.blob.arrayBuffer()
  await assert.rejects(
    () => readEncryptedBackup(buffer, backup.recoveryKey),
    /invalid folder relationship/,
  )
})

test('round-trips a large file payload', async () => {
  const key = await sampleKey()
  const source = new Uint8Array(16 * 1024 * 1024)
  for (let index = 0; index < source.length; index += 1) source[index] = index % 251
  const record = await createRecord(key, source.buffer, { name: 'large.bin', bytes: source.byteLength })
  const backup = await createEncryptedBackup(key, [record])
  const [restored] = await readEncryptedBackup(await backup.blob.arrayBuffer(), backup.recoveryKey)
  assert.equal(restored.data.byteLength, source.byteLength)
  assert.deepEqual(new Uint8Array(restored.data), source)
})
