import { decryptAesGcm, deriveAesKey, encryptAesGcm, KDF_ITERATIONS, randomBytes } from './crypto.ts'
import {
  decryptFileChunk,
  encryptFileChunk,
  encryptedChunkId,
  trackUniqueChunkIv,
  validateChunkDescriptor,
  type EncryptedFileChunk,
} from './chunkCrypto.ts'

const databaseName = 'ashraful-vault-local'
const configId = 'vault-config'
const checkText = new TextEncoder().encode('ashraful-vault-key-check')
export const encryptedFileChunkSize = 4 * 1024 * 1024

interface VaultConfig {
  id: string
  version?: number
  kdf?: 'PBKDF2-SHA-256'
  iterations?: number
  salt: Uint8Array
  checkIv: Uint8Array
  checkCiphertext: ArrayBuffer
  settings?: VaultSecuritySettings
  revision?: number
  savedSearchesIv?: Uint8Array
  savedSearchesCiphertext?: ArrayBuffer
  reminderStateIv?: Uint8Array
  reminderStateCiphertext?: ArrayBuffer
}

export interface VaultSecuritySettings {
  inactivityMinutes: 1 | 5 | 10 | 15 | 30
  lockWhenHidden: boolean
}

export const defaultVaultSecuritySettings: VaultSecuritySettings = {
  inactivityMinutes: 5,
  lockWhenHidden: false,
}

function validateVaultSecuritySettings(value: unknown): VaultSecuritySettings {
  if (!value || typeof value !== 'object') {
    throw new Error('Vault security settings are malformed')
  }
  const candidate = value as Record<string, unknown>
  const inactivityMinutes = ([1, 5, 10, 15, 30] as const).find(
    (minutes) => minutes === candidate.inactivityMinutes,
  )
  if (!inactivityMinutes || typeof candidate.lockWhenHidden !== 'boolean') {
    throw new Error('Vault security settings are malformed')
  }
  return {
    inactivityMinutes,
    lockWhenHidden: candidate.lockWhenHidden,
  }
}

export interface EncryptedRecord {
  id: string
  kind: 'file' | 'folder'
  iv: Uint8Array
  ciphertext: ArrayBuffer
  metadataIv: Uint8Array
  encryptedMetadata: ArrayBuffer
  dataCryptoVersion?: number
  metadataCryptoVersion?: number
  dataFormat?: 'chunked-v1'
  chunkCount?: number
  dataLength?: number
  chunkSize?: number
}

export interface PlainVaultRecord {
  id: string
  kind: EncryptedRecord['kind']
  data: ArrayBuffer
  metadata: Record<string, unknown>
}

export interface EncryptedVaultSnapshot {
  fingerprint: string
  revision: number
  settings: VaultSecuritySettings
  records: EncryptedRecord[]
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 3)
    request.onupgradeneeded = () => {
      const database = request.result
      const tx = request.transaction
      if (!database.objectStoreNames.contains('config')) {
        database.createObjectStore('config', { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains('records')) {
        database.createObjectStore('records', { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains('chunks')) {
        const chunks = database.createObjectStore('chunks', { keyPath: 'id' })
        chunks.createIndex('fileId', 'fileId', { unique: false })
      }
      if (!database.objectStoreNames.contains('ivs')) {
        const ivs = database.createObjectStore('ivs', { keyPath: 'id' })
        if (tx && database.objectStoreNames.contains('records')) {
          const cursor = tx.objectStore('records').openCursor()
          cursor.onsuccess = () => {
            const item = cursor.result
            if (!item) return
            const record = item.value as EncryptedRecord
            ivs.put({ id: nonceId(record.iv) })
            ivs.put({ id: nonceId(record.metadataIv) })
            item.continue()
          }
          const configRequest = tx.objectStore('config').get(configId)
          configRequest.onsuccess = () => {
            const config = configRequest.result as VaultConfig | undefined
            if (config) ivs.put({ id: nonceId(config.checkIv) })
          }
        }
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Unable to open local vault storage'))
    request.onblocked = () => reject(new Error('Close other Ashraful Vault tabs to update local storage'))
  })
}

async function getEncryptedChunk(fileId: string, index: number): Promise<EncryptedFileChunk | undefined> {
  const database = await openDatabase()
  return new Promise<EncryptedFileChunk | undefined>((resolve, reject) => {
    const tx = database.transaction('chunks', 'readonly')
    const request = tx.objectStore('chunks').get(encryptedChunkId(fileId, index))
    request.onsuccess = () => resolve(request.result as EncryptedFileChunk | undefined)
    request.onerror = () => reject(request.error ?? new Error('Could not read encrypted file chunk'))
    tx.onerror = () => reject(tx.error ?? new Error('Could not read encrypted file chunk'))
    tx.oncomplete = () => database.close()
    tx.onabort = () => {
      database.close()
      reject(tx.error ?? new Error('Could not read encrypted file chunk'))
    }
  })
}

function nonceId(iv: Uint8Array): string {
  return Array.from(iv, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function uniqueIv(used: Set<string>): Uint8Array {
  for (;;) {
    const iv = randomBytes(12)
    const id = nonceId(iv)
    if (!used.has(id)) {
      used.add(id)
      return iv
    }
  }
}

async function transaction<T>(
  storeName: 'config' | 'records',
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, mode)
    const request = operation(tx.objectStore(storeName))
    let result: T
    request.onsuccess = () => { result = request.result }
    request.onerror = () => reject(request.error ?? new Error('Local vault storage operation failed'))
    tx.oncomplete = () => {
      database.close()
      resolve(result)
    }
    tx.onerror = () => {
      database.close()
      reject(tx.error ?? new Error('Local vault storage transaction failed'))
    }
    tx.onabort = () => {
      database.close()
      reject(tx.error ?? new Error('Local vault storage transaction was aborted'))
    }
  })
}

async function reserveIv(attempt = 0): Promise<Uint8Array> {
  if (attempt >= 8) throw new Error('Could not generate a unique encryption IV')
  const database = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = database.transaction('ivs', 'readwrite')
    const iv = randomBytes(12)
    const request = tx.objectStore('ivs').add({ id: nonceId(iv) })
    let duplicate = false
    request.onerror = (event) => {
      if (request.error?.name === 'ConstraintError') {
        duplicate = true
        event.preventDefault()
        event.stopPropagation()
      }
    }
    tx.oncomplete = () => {
      database.close()
      if (duplicate) {
        reserveIv(attempt + 1).then(resolve, reject)
      } else {
        resolve(iv)
      }
    }
    tx.onerror = () => {
      database.close()
      reject(tx.error ?? new Error('Could not reserve an encryption IV'))
    }
    tx.onabort = () => {
      database.close()
      reject(tx.error ?? new Error('Could not reserve an encryption IV'))
    }
  })
}

export async function getVaultConfig(): Promise<VaultConfig | undefined> {
  return transaction('config', 'readonly', (store) => store.get(configId))
}

export async function getVaultFingerprint(): Promise<string> {
  const config = await getVaultConfig()
  if (!config) throw new Error('No local vault has been set up')
  return nonceId(config.salt)
}

export async function getEncryptedVaultSnapshot(): Promise<EncryptedVaultSnapshot> {
  const database = await openDatabase()
  return new Promise<EncryptedVaultSnapshot>((resolve, reject) => {
    const tx = database.transaction(['config', 'records'], 'readonly')
    const configRequest = tx.objectStore('config').get(configId)
    const recordsRequest = tx.objectStore('records').getAll()
    let config: VaultConfig | undefined
    let records: EncryptedRecord[] = []
    configRequest.onsuccess = () => { config = configRequest.result as VaultConfig | undefined }
    recordsRequest.onsuccess = () => { records = recordsRequest.result as EncryptedRecord[] }
    configRequest.onerror = () => reject(configRequest.error ?? new Error('Could not read vault config'))
    recordsRequest.onerror = () => reject(recordsRequest.error ?? new Error('Could not read vault records'))
    tx.oncomplete = () => {
      database.close()
      if (!config) {
        reject(new Error('No local vault has been set up'))
        return
      }
      resolve({
        fingerprint: nonceId(config.salt),
        revision: config.revision ?? 0,
        settings: config.settings
          ? validateVaultSecuritySettings(config.settings)
          : defaultVaultSecuritySettings,
        records,
      })
    }
    tx.onerror = () => {
      database.close()
      reject(tx.error ?? new Error('Could not read encrypted vault snapshot'))
    }
    tx.onabort = () => {
      database.close()
      reject(tx.error ?? new Error('Could not read encrypted vault snapshot'))
    }
  })
}

export async function getVaultSecuritySettings(): Promise<VaultSecuritySettings> {
  const config = await getVaultConfig()
  return config?.settings
    ? validateVaultSecuritySettings(config.settings)
    : defaultVaultSecuritySettings
}

export async function saveVaultSecuritySettings(settings: VaultSecuritySettings): Promise<void> {
  const validatedSettings = validateVaultSecuritySettings(settings)
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction('config', 'readwrite')
    const store = tx.objectStore('config')
    const request = store.get(configId)
    request.onsuccess = () => {
      const config = request.result as VaultConfig | undefined
      if (!config) {
        tx.abort()
        return
      }
      store.put({
        ...config,
        settings: validatedSettings,
        revision: (config.revision ?? 0) + 1,
      })
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not save vault security settings'))
    tx.onabort = () => reject(tx.error ?? new Error('Could not save vault security settings'))
  }).finally(() => database.close())
}

export interface SavedSearchFilter {
  query?: string
  tags?: string[]
  pinned?: boolean | null
  starred?: boolean | null
  category?: string | null
  minSize?: number | null
  maxSize?: number | null
  modifiedAfter?: string | null
}

export interface SavedSearch {
  id: string
  name: string
  query: string
  filters: SavedSearchFilter
  sort: string
  createdAt: string
  updatedAt: string
}

const SAVED_SEARCHES_AAD = new TextEncoder().encode('config:saved-searches:v2')

function serializeSavedSearches(searches: SavedSearch[]): ArrayBuffer {
  return new TextEncoder().encode(JSON.stringify(searches)).buffer
}

async function encryptSavedSearchesPayload(
  key: CryptoKey,
  searches: SavedSearch[],
): Promise<{ iv: Uint8Array; ciphertext: ArrayBuffer }> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const { ciphertext } = await encryptAesGcm(
    serializeSavedSearches(searches),
    key,
    iv,
    SAVED_SEARCHES_AAD,
  )
  return { iv, ciphertext }
}

async function decryptSavedSearchesPayload(
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: ArrayBuffer,
): Promise<SavedSearch[]> {
  const plaintext = await decryptAesGcm(ciphertext, key, iv, SAVED_SEARCHES_AAD)
  const json = new TextDecoder().decode(plaintext)
  const parsed = JSON.parse(json)
  if (!Array.isArray(parsed)) throw new Error('Saved searches payload is malformed')
  return parsed as SavedSearch[]
}

export async function getLocalSavedSearches(key: CryptoKey): Promise<SavedSearch[]> {
  const config = await getVaultConfig()
  if (!config) throw new Error('No local vault has been set up')
  if (!config.savedSearchesIv || !config.savedSearchesCiphertext) return []
  try {
    return await decryptSavedSearchesPayload(key, config.savedSearchesIv, config.savedSearchesCiphertext)
  } catch {
    // Malformed or undecryptable payload: fail safely with an empty set.
    return []
  }
}

export async function saveLocalSavedSearches(key: CryptoKey, searches: SavedSearch[]): Promise<void> {
  const config = await getVaultConfig()
  if (!config) throw new Error('No local vault has been set up')
  const { iv, ciphertext } = await encryptSavedSearchesPayload(key, searches)
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction('config', 'readwrite')
    const store = tx.objectStore('config')
    const request = store.get(configId)
    request.onsuccess = () => {
      const current = request.result as VaultConfig | undefined
      if (!current) {
        tx.abort()
        return
      }
      store.put({
        ...current,
        savedSearchesIv: iv,
        savedSearchesCiphertext: ciphertext,
        revision: (current.revision ?? 0) + 1,
      })
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not save saved searches'))
    tx.onabort = () => reject(tx.error ?? new Error('Could not save saved searches'))
  }).finally(() => database.close())
}

export function makeSavedSearchId(): string {
  return crypto.randomUUID()
}

export function nowISO(): string {
  return new Date().toISOString()
}

export function emptySavedSearch(name: string): SavedSearch {
  return {
    id: makeSavedSearchId(),
    name,
    query: '',
    filters: {},
    sort: 'modified',
    createdAt: nowISO(),
    updatedAt: nowISO(),
  }
}

export async function initializeLocalVault(password: string): Promise<CryptoKey> {
  if (await getVaultConfig()) throw new Error('Vault has already been initialized in this browser')
  const salt = randomBytes(16)
  const key = await deriveAesKey(password, salt)
  const checkIv = await reserveIv()
  const check = await encryptAesGcm(checkText.buffer, key, checkIv, new TextEncoder().encode('config:check:v2'))
  const config: VaultConfig = {
    id: configId,
    version: 2,
    kdf: 'PBKDF2-SHA-256',
    iterations: KDF_ITERATIONS,
    salt,
    checkIv: check.iv,
    checkCiphertext: check.ciphertext,
    settings: defaultVaultSecuritySettings,
    revision: 0,
  }
  await transaction('config', 'readwrite', (store) => store.add(config))
  return key
}

export async function replaceLocalVault(
  password: string,
  plainRecords: PlainVaultRecord[],
  options: {
    expectedFingerprint?: string
    expectedRevision?: number
    settings?: VaultSecuritySettings
  } = {},
): Promise<CryptoKey> {
  const settings = validateVaultSecuritySettings(options.settings ?? defaultVaultSecuritySettings)
  const salt = randomBytes(16)
  const key = await deriveAesKey(password, salt)
  const used = new Set<string>()
  const checkIv = uniqueIv(used)
  const check = await encryptAesGcm(
    checkText.buffer,
    key,
    checkIv,
    new TextEncoder().encode('config:check:v2'),
  )
  const config: VaultConfig = {
    id: configId,
    version: 2,
    kdf: 'PBKDF2-SHA-256',
    iterations: KDF_ITERATIONS,
    salt,
    checkIv,
    checkCiphertext: check.ciphertext,
    settings,
    revision: 0,
  }
  const encryptedRecords: EncryptedRecord[] = []
  const encryptedChunks: EncryptedFileChunk[] = []
  for (const record of plainRecords) {
    const metadataIv = uniqueIv(used)
    const metadata = await encryptAesGcm(
      new TextEncoder().encode(JSON.stringify(record.metadata)).buffer,
      key,
      metadataIv,
      new TextEncoder().encode(`record:${record.id}:${record.kind}:metadata:v2`),
    )
    if (record.kind === 'file') {
      const byteLength = record.data.byteLength
      const chunkCount = Math.max(1, Math.ceil(byteLength / encryptedFileChunkSize))
      let firstIv: Uint8Array | undefined
      for (let index = 0; index < chunkCount; index += 1) {
        const start = index * encryptedFileChunkSize
        const plaintext = record.data.slice(start, Math.min(start + encryptedFileChunkSize, byteLength))
        const iv = uniqueIv(used)
        const encrypted = await encryptFileChunk(
          key,
          record.id,
          index,
          chunkCount,
          byteLength,
          encryptedFileChunkSize,
          plaintext,
          iv,
        )
        encryptedChunks.push(encrypted)
        if (!firstIv) firstIv = encrypted.iv
      }
      if (!firstIv) throw new Error('Vault replacement produced no file chunks')
      encryptedRecords.push({
        id: record.id,
        kind: record.kind,
        iv: firstIv,
        ciphertext: new ArrayBuffer(0),
        metadataIv: metadata.iv,
        encryptedMetadata: metadata.ciphertext,
        dataCryptoVersion: 3,
        metadataCryptoVersion: 2,
        dataFormat: 'chunked-v1',
        chunkCount,
        dataLength: byteLength,
        chunkSize: encryptedFileChunkSize,
      })
    } else {
      const dataIv = uniqueIv(used)
      const data = await encryptAesGcm(
        record.data,
        key,
        dataIv,
        new TextEncoder().encode(`record:${record.id}:${record.kind}:data:v2`),
      )
      encryptedRecords.push({
        id: record.id,
        kind: record.kind,
        iv: data.iv,
        ciphertext: data.ciphertext,
        metadataIv: metadata.iv,
        encryptedMetadata: metadata.ciphertext,
        dataCryptoVersion: 2,
        metadataCryptoVersion: 2,
      })
    }
  }
  await replaceDatabase(
    config,
    encryptedRecords,
    encryptedChunks,
    used,
    options.expectedFingerprint,
    options.expectedRevision,
  )
  return key
}

async function replaceDatabase(
  config: VaultConfig,
  records: EncryptedRecord[],
  chunks: EncryptedFileChunk[],
  usedIvs: Set<string>,
  expectedFingerprint?: string,
  expectedRevision?: number,
): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(['config', 'records', 'ivs', 'chunks'], 'readwrite')
    const configStore = tx.objectStore('config')
    const recordStore = tx.objectStore('records')
    const ivStore = tx.objectStore('ivs')
    const chunkStore = tx.objectStore('chunks')
    let staleVault = false
    const currentRequest = configStore.get(configId)
    currentRequest.onsuccess = () => {
      const current = currentRequest.result as VaultConfig | undefined
      if (expectedFingerprint && (!current || nonceId(current.salt) !== expectedFingerprint)) {
        staleVault = true
        tx.abort()
        return
      }
      if (expectedRevision !== undefined && (current?.revision ?? 0) !== expectedRevision) {
        staleVault = true
        tx.abort()
        return
      }
      configStore.clear()
      recordStore.clear()
      ivStore.clear()
      chunkStore.clear()
      configStore.put(config)
      for (const record of records) recordStore.put(record)
      for (const chunk of chunks) chunkStore.put(chunk)
      for (const id of usedIvs) ivStore.put({ id })
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Vault restore transaction failed'))
    tx.onabort = () => reject(new Error(staleVault
      ? 'Vault changed in another tab. Unlock again before changing its password.'
      : tx.error?.message ?? 'Vault restore transaction was aborted'))
  }).finally(() => database.close())
}

async function writeRecordForVault(
  expectedFingerprint: string,
  write: (store: IDBObjectStore, abort: (conflict?: boolean) => void) => void,
): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(['config', 'records'], 'readwrite')
    const configStore = tx.objectStore('config')
    const currentRequest = configStore.get(configId)
    let staleVault = false
    let conflictingRecord = false
    let writeError: unknown
    const abort = (conflict = false) => {
      conflictingRecord = conflict
      tx.abort()
    }
    currentRequest.onsuccess = () => {
      const current = currentRequest.result as VaultConfig | undefined
      if (!current || nonceId(current.salt) !== expectedFingerprint) {
        staleVault = true
        tx.abort()
        return
      }
      configStore.put({ ...current, revision: (current.revision ?? 0) + 1 })
      try {
        write(tx.objectStore('records'), abort)
      } catch (cause) {
        writeError = cause
        tx.abort()
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(writeError ?? tx.error ?? new Error('Vault update failed'))
    tx.onabort = () => reject(writeError ?? new Error(staleVault
      ? 'Vault changed in another tab. Lock and unlock again.'
      : conflictingRecord
        ? 'This record changed in another tab. Refresh the vault before retrying.'
        : tx.error?.message ?? 'Vault update was aborted'))
  }).finally(() => database.close())
}

async function writeChunkForVault(
  expectedFingerprint: string,
  chunk: EncryptedFileChunk,
): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(['config', 'chunks'], 'readwrite')
    const configRequest = tx.objectStore('config').get(configId)
    let staleVault = false
    configRequest.onsuccess = () => {
      const current = configRequest.result as VaultConfig | undefined
      if (!current || nonceId(current.salt) !== expectedFingerprint) {
        staleVault = true
        tx.abort()
        return
      }
      tx.objectStore('chunks').add(chunk)
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not store encrypted file chunk'))
    tx.onabort = () => reject(new Error(staleVault
      ? 'Vault changed in another tab. Lock and unlock again.'
      : tx.error?.message ?? 'Could not store encrypted file chunk'))
  }).finally(() => database.close())
}

async function removeIncompleteChunks(ids: string[], expectedFingerprint: string): Promise<void> {
  if (ids.length === 0) return
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(['config', 'chunks'], 'readwrite')
    const configRequest = tx.objectStore('config').get(configId)
    configRequest.onsuccess = () => {
      const current = configRequest.result as VaultConfig | undefined
      if (!current || nonceId(current.salt) !== expectedFingerprint) return
      const store = tx.objectStore('chunks')
      for (const id of ids) store.delete(id)
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not clean up incomplete encrypted upload'))
    tx.onabort = () => reject(tx.error ?? new Error('Could not clean up incomplete encrypted upload'))
  }).finally(() => database.close())
}

async function countEncryptedChunks(fileId: string): Promise<number> {
  const database = await openDatabase()
  return new Promise<number>((resolve, reject) => {
    const tx = database.transaction('chunks', 'readonly')
    const request = tx.objectStore('chunks').index('fileId').count(IDBKeyRange.only(fileId))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not read encrypted file chunks'))
    tx.onerror = () => reject(tx.error ?? new Error('Could not read encrypted file chunks'))
    tx.oncomplete = () => database.close()
    tx.onabort = () => {
      database.close()
      reject(tx.error ?? new Error('Could not read encrypted file chunks'))
    }
  })
}

export async function unlockLocalVault(password: string): Promise<CryptoKey> {
  const config = await getVaultConfig()
  if (!config) throw new Error('No local vault has been set up')
  if (config.kdf && config.kdf !== 'PBKDF2-SHA-256') throw new Error('Unsupported vault key derivation format')
  const key = await deriveAesKey(password, config.salt, config.iterations ?? KDF_ITERATIONS)
  let check: ArrayBuffer
  try {
    check = await decryptAesGcm(
      config.checkCiphertext,
      key,
      config.checkIv,
      config.version === 2 ? new TextEncoder().encode('config:check:v2') : undefined,
    )
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'OperationError') {
      throw new Error('Incorrect master password')
    }
    throw cause
  }
  const valid = new Uint8Array(check).every((byte, index) => byte === checkText[index])
  if (!valid || check.byteLength !== checkText.byteLength) {
    throw new Error('Incorrect master password')
  }
  return key
}

export async function saveEncryptedRecord(
  key: CryptoKey,
  id: string,
  kind: EncryptedRecord['kind'],
  data: ArrayBuffer,
  metadata: unknown,
  expectedFingerprint: string,
): Promise<void> {
  const [dataIv, metadataIv] = await Promise.all([reserveIv(), reserveIv()])
  const metadataBytes = new TextEncoder().encode(JSON.stringify(metadata))
  const [encryptedData, encryptedMetadata] = await Promise.all([
    encryptAesGcm(data, key, dataIv, new TextEncoder().encode(`record:${id}:${kind}:data:v2`)),
    encryptAesGcm(metadataBytes.buffer, key, metadataIv, new TextEncoder().encode(`record:${id}:${kind}:metadata:v2`)),
  ])
  const record: EncryptedRecord = {
    id,
    kind,
    iv: encryptedData.iv,
    ciphertext: encryptedData.ciphertext,
    metadataIv: encryptedMetadata.iv,
    encryptedMetadata: encryptedMetadata.ciphertext,
    dataCryptoVersion: 2,
    metadataCryptoVersion: 2,
  }
  await writeRecordForVault(expectedFingerprint, (store) => store.add(record))
}

export async function saveEncryptedFile(
  key: CryptoKey,
  id: string,
  file: Blob,
  metadata: unknown,
  expectedFingerprint: string,
  onProgress?: (completedBytes: number, totalBytes: number) => void,
): Promise<void> {
  const chunkCount = Math.max(1, Math.ceil(file.size / encryptedFileChunkSize))
  let firstIv: Uint8Array | undefined
  let completedBytes = 0
  const writtenChunkIds: string[] = []

  try {
    for (let index = 0; index < chunkCount; index += 1) {
      const start = index * encryptedFileChunkSize
      const end = Math.min(start + encryptedFileChunkSize, file.size)
      const plaintext = await file.slice(start, end).arrayBuffer()
      const iv = await reserveIv()
      const encrypted = await encryptFileChunk(
        key,
        id,
        index,
        chunkCount,
        file.size,
        encryptedFileChunkSize,
        plaintext,
        iv,
      )
      await writeChunkForVault(expectedFingerprint, encrypted)
      writtenChunkIds.push(encrypted.id)
      if (!firstIv) firstIv = encrypted.iv
      completedBytes += plaintext.byteLength
      onProgress?.(completedBytes, file.size)
    }

    if (!firstIv) throw new Error('Encrypted upload produced no chunks')
    const metadataIv = await reserveIv()
    const encryptedMetadata = await encryptAesGcm(
      new TextEncoder().encode(JSON.stringify(metadata)).buffer,
      key,
      metadataIv,
      new TextEncoder().encode(`record:${id}:file:metadata:v2`),
    )
    const record: EncryptedRecord = {
      id,
      kind: 'file',
      iv: firstIv,
      ciphertext: new ArrayBuffer(0),
      metadataIv: encryptedMetadata.iv,
      encryptedMetadata: encryptedMetadata.ciphertext,
      dataCryptoVersion: 3,
      metadataCryptoVersion: 2,
      dataFormat: 'chunked-v1',
      chunkCount,
      dataLength: file.size,
      chunkSize: encryptedFileChunkSize,
    }
    await writeRecordForVault(expectedFingerprint, (store) => store.add(record))
  } catch (cause) {
    try {
      await removeIncompleteChunks(writtenChunkIds, expectedFingerprint)
    } catch (cleanupError) {
      throw new AggregateError(
        [cause, cleanupError],
        'Encrypted upload failed and incomplete chunks could not be removed',
      )
    }
    throw cause
  }
}

export async function listEncryptedRecords(): Promise<EncryptedRecord[]> {
  return transaction('records', 'readonly', (store) => store.getAll())
}

export async function decryptRecordMetadata<T>(
  key: CryptoKey,
  record: EncryptedRecord,
): Promise<T> {
  const plaintext = await decryptAesGcm(
    record.encryptedMetadata,
    key,
    record.metadataIv,
    record.metadataCryptoVersion === 2
      ? new TextEncoder().encode(`record:${record.id}:${record.kind}:metadata:v2`)
      : undefined,
  )
  return JSON.parse(new TextDecoder().decode(plaintext)) as T
}

export async function decryptRecordData(key: CryptoKey, record: EncryptedRecord): Promise<ArrayBuffer> {
  if (record.dataFormat === 'chunked-v1') {
    const parts: ArrayBuffer[] = []
    let totalLength = 0
    for await (const part of decryptRecordChunks(key, record)) {
      parts.push(part)
      totalLength += part.byteLength
    }
    const plaintext = new Uint8Array(totalLength)
    let offset = 0
    for (const part of parts) {
      plaintext.set(new Uint8Array(part), offset)
      offset += part.byteLength
    }
    return plaintext.buffer
  }
  return decryptAesGcm(
    record.ciphertext,
    key,
    record.iv,
    record.dataCryptoVersion === 2
      ? new TextEncoder().encode(`record:${record.id}:${record.kind}:data:v2`)
      : undefined,
  )
}

export async function* decryptRecordChunks(
  key: CryptoKey,
  record: EncryptedRecord,
): AsyncGenerator<ArrayBuffer> {
  if (record.dataFormat !== 'chunked-v1') {
    yield await decryptAesGcm(
      record.ciphertext,
      key,
      record.iv,
      record.dataCryptoVersion === 2
        ? new TextEncoder().encode(`record:${record.id}:${record.kind}:data:v2`)
        : undefined,
    )
    return
  }

  const { chunkCount, chunkSize, dataLength } = record
  if (
    !Number.isSafeInteger(chunkCount) || !chunkCount || chunkCount < 1 ||
    !Number.isSafeInteger(chunkSize) || !chunkSize || chunkSize < 1 ||
    !Number.isSafeInteger(dataLength) || dataLength === undefined || dataLength < 0
  ) {
    throw new Error('Encrypted file has invalid chunk metadata')
  }
  const expectedCount = Math.max(1, Math.ceil(dataLength / chunkSize))
  if (chunkCount !== expectedCount) throw new Error('Encrypted file has an invalid chunk count')

  const actualCount = await countEncryptedChunks(record.id)
  if (actualCount !== chunkCount) throw new Error('Encrypted file is missing or has duplicate chunks')
  const seenIvs = new Set<string>()
  for (let index = 0; index < chunkCount; index += 1) {
    const chunk = await getEncryptedChunk(record.id, index)
    if (!chunk) throw new Error('Encrypted file is missing or has duplicate chunks')
    validateChunkDescriptor(chunk, record.id, index, chunkCount, dataLength, chunkSize)
    trackUniqueChunkIv(chunk.iv, seenIvs)
    const plaintext = await decryptFileChunk(
      key,
      chunk,
      chunkCount,
      dataLength,
      chunkSize,
    )
    yield plaintext
  }
}

export async function deleteEncryptedRecord(id: string, expectedFingerprint: string): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(['config', 'records', 'chunks'], 'readwrite')
    const configStore = tx.objectStore('config')
    const configRequest = configStore.get(configId)
    const recordStore = tx.objectStore('records')
    const chunkStore = tx.objectStore('chunks')
    let staleVault = false
    configRequest.onsuccess = () => {
      const current = configRequest.result as VaultConfig | undefined
      if (!current || nonceId(current.salt) !== expectedFingerprint) {
        staleVault = true
        tx.abort()
        return
      }
      configStore.put({ ...current, revision: (current.revision ?? 0) + 1 })
      recordStore.delete(id)
      const chunkRequest = chunkStore.index('fileId').openCursor(IDBKeyRange.only(id))
      chunkRequest.onsuccess = () => {
        const cursor = chunkRequest.result
        if (!cursor) return
        cursor.delete()
        cursor.continue()
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not delete encrypted record'))
    tx.onabort = () => reject(new Error(staleVault
      ? 'Vault changed in another tab. Lock and unlock again.'
      : tx.error?.message ?? 'Could not delete encrypted record'))
  }).finally(() => database.close())
}

export async function updateEncryptedRecordMetadata(
  key: CryptoKey,
  record: EncryptedRecord,
  metadata: unknown,
  expectedFingerprint: string,
): Promise<void> {
  const metadataIv = await reserveIv()
  const encryptedMetadata = await encryptAesGcm(
    new TextEncoder().encode(JSON.stringify(metadata)).buffer,
    key,
    metadataIv,
    new TextEncoder().encode(`record:${record.id}:${record.kind}:metadata:v2`),
  )
  const expectedMetadataIv = nonceId(record.metadataIv)
  await writeRecordForVault(expectedFingerprint, (store, abort) => {
    const request = store.get(record.id)
    request.onsuccess = () => {
      const current = request.result as EncryptedRecord | undefined
      if (!current || nonceId(current.metadataIv) !== expectedMetadataIv) {
        abort(true)
        return
      }
      store.put({
        ...current,
        metadataIv: encryptedMetadata.iv,
        encryptedMetadata: encryptedMetadata.ciphertext,
        metadataCryptoVersion: 2,
      })
    }
  })
}

export interface ReminderStateEntry {
  lastNotifiedDay: number
  notifiedAt: string
}

export type ReminderState = Record<string, ReminderStateEntry>

const REMINDER_STATE_AAD = new TextEncoder().encode('config:reminder-state:v2')

async function encryptReminderStatePayload(
  key: CryptoKey,
  state: ReminderState,
): Promise<{ iv: Uint8Array; ciphertext: ArrayBuffer }> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(JSON.stringify(state)).buffer
  const { ciphertext } = await encryptAesGcm(plaintext, key, iv, REMINDER_STATE_AAD)
  return { iv, ciphertext }
}

async function decryptReminderStatePayload(
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: ArrayBuffer,
): Promise<ReminderState> {
  const plaintext = await decryptAesGcm(ciphertext, key, iv, REMINDER_STATE_AAD)
  const parsed = JSON.parse(new TextDecoder().decode(plaintext))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Reminder state payload is malformed')
  }
  return parsed as ReminderState
}

export async function getLocalReminderState(key: CryptoKey): Promise<ReminderState> {
  const config = await getVaultConfig()
  if (!config) throw new Error('No local vault has been set up')
  if (!config.reminderStateIv || !config.reminderStateCiphertext) return {}
  try {
    return await decryptReminderStatePayload(key, config.reminderStateIv, config.reminderStateCiphertext)
  } catch {
    return {}
  }
}

export async function saveLocalReminderState(key: CryptoKey, state: ReminderState): Promise<void> {
  const config = await getVaultConfig()
  if (!config) throw new Error('No local vault has been set up')
  const { iv, ciphertext } = await encryptReminderStatePayload(key, state)
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction('config', 'readwrite')
    const store = tx.objectStore('config')
    const request = store.get(configId)
    request.onsuccess = () => {
      const current = request.result as VaultConfig | undefined
      if (!current) {
        tx.abort()
        return
      }
      store.put({
        ...current,
        reminderStateIv: iv,
        reminderStateCiphertext: ciphertext,
        revision: (current.revision ?? 0) + 1,
      })
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not save reminder state'))
    tx.onabort = () => reject(tx.error ?? new Error('Could not save reminder state'))
  }).finally(() => database.close())
}
