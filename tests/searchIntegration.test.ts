import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createEncryptedBackup, readEncryptedBackup } from '../src/lib/backup.ts'
import * as vault from '../src/lib/localVault.ts'
import { normalizeCustomKeywords } from '../src/lib/search/keywords.ts'
import { contentSignatureForEntity, createContentIndexStore } from '../src/lib/search/content.ts'
import { createSearchIndex } from '../src/lib/search/engine.ts'
import type { SearchEntity } from '../src/lib/search/types.ts'

const databaseName = 'ashraful-vault-local'

async function clearTestDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('Could not clear test vault'))
    request.onblocked = () => reject(new Error('Test vault database deletion was blocked'))
  })
}

async function seedVaultWithKeywords(keywords: string[]) {
  await clearTestDatabase()
  const key = await vault.initializeLocalVault('search integration test password')
  const fingerprint = await vault.getVaultFingerprint()
  const metadata: Record<string, unknown> = {
    name: 'ন Id Card.pdf',
    bytes: 0,
    starred: false,
    trashed: false,
    keywords: normalizeCustomKeywords(keywords),
  }
  await vault.saveEncryptedRecord(key, 'kw-file', 'file', new ArrayBuffer(0), metadata, fingerprint)
  const records = await vault.listEncryptedRecords()
  const record = records.find((item) => item.id === 'kw-file')
  assert.ok(record, 'seed record should exist')
  return { key, record }
}

test('normalizeCustomKeywords dedupes Bengali and English and drops invalid entries', () => {
  const keywords = normalizeCustomKeywords([
    'ন identification',
    'ন identification',
    '   ',
    'cv',
    'CV',
    'অnything-with-punctuation!!!',
    'a'.repeat(70),
  ])
  assert.deepStrictEqual(keywords, ['ন identification', 'cv', 'অnything-with-punctuation!!!'])
})

test('keywords round-trip through encrypted local metadata', async () => {
  const { key } = await seedVaultWithKeywords(['ন identity', 'national id', 'ন identity'])
  const records = await vault.listEncryptedRecords()
  const saved = records.find((item) => item.id === 'kw-file')
  assert.ok(saved)
  const decrypted = await vault.decryptRecordMetadata<{ keywords?: string[]; name: string }>(key, saved)
  assert.deepStrictEqual(decrypted.keywords, ['ন identity', 'national id'])
  assert.strictEqual(decrypted.name, 'ন Id Card.pdf')
})

test('keywords survive update through encrypted metadata', async () => {
  const { key, record } = await seedVaultWithKeywords(['ন identity'])
  const fingerprint = await vault.getVaultFingerprint()
  await vault.updateEncryptedRecordMetadata(key, record, {
    name: 'ন Id Card.pdf',
    bytes: 0,
    starred: false,
    trashed: false,
    keywords: normalizeCustomKeywords(['national id', 'ন identity']),
  }, fingerprint)
  const records = await vault.listEncryptedRecords()
  const saved = records.find((item) => item.id === 'kw-file')
  assert.ok(saved)
  const decrypted = await vault.decryptRecordMetadata<{ keywords?: string[] }>(key, saved)
  assert.deepStrictEqual(decrypted.keywords, ['national id', 'ন identity'])
})

test('keywords survive encrypted backup and restore round-trip', async () => {
  const { key } = await seedVaultWithKeywords(['জন্ম সনদ', 'birth certificate'])
  const records = await vault.listEncryptedRecords()
  const backup = await createEncryptedBackup(key, records)
  const buffer = await backup.blob.arrayBuffer()
  assert.ok(buffer.byteLength > 0, 'backup blob should not be empty')
  const restored = await readEncryptedBackup(buffer, backup.recoveryKey)
  const entry = restored.find((item) => item.id === 'kw-file')
  assert.ok(entry)
  assert.deepStrictEqual(entry.metadata.keywords, ['জন্ম সনদ', 'birth certificate'])
})
test('createContentIndexStore is memory-only and clears on lock/logout', () => {
  const store = createContentIndexStore()
  assert.strictEqual(store.size, 0)
  store.set({
    id: 'a',
    signature: 'sig',
    status: 'indexed',
    text: 'hello',
    normalizedText: 'hello',
    tokenSet: new Set(['hello']),
  })
  assert.strictEqual(store.size, 1)
  assert.ok(store.get('a'))
  store.clear()
  assert.strictEqual(store.size, 0)
  assert.strictEqual(store.get('a'), undefined)
})

test('content signature changes when modified or size changes', () => {
  const a = { id: 'x', name: 'a.txt', type: 'text/plain', size: 10, modified: 't1' } as SearchEntity
  const b = { id: 'x', name: 'a.txt', type: 'text/plain', size: 10, modified: 't2' } as SearchEntity
  assert.notStrictEqual(contentSignatureForEntity(a), contentSignatureForEntity(b))
})

test('bengali and english filenames match across normalization', () => {
  const index = createSearchIndex([
    { id: 'a', kind: 'file', name: 'জন্ম সনদ.pdf', type: 'application/pdf', size: 10, modified: '2026-01-01' },
    { id: 'b', kind: 'file', name: 'birth certificate.pdf', type: 'application/pdf', size: 10, modified: '2026-01-01' },
  ])
  const bn = index.search('জন্ম সনদ')
  assert.ok(bn.results.some((result) => result.entity.name === 'জন্ম সনদ.pdf'))
  const en = index.search('birth certificate')
  assert.ok(en.results.some((result) => result.entity.name === 'birth certificate.pdf'))
  const cross = index.search('জন্ম')
  assert.ok(cross.results.every((result) => result.entity.name !== 'birth certificate.pdf'))
})
