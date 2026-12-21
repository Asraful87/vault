import { decryptAesGcm, encryptAesGcm, randomBytes } from './crypto.ts'
import {
  decryptRecordData,
  decryptRecordMetadata,
  type EncryptedRecord,
} from './localVault.ts'

const magic = new TextEncoder().encode('ASHVLT01')
const manifestAad = new TextEncoder().encode('ashraful-vault-backup:v1')
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export interface RestoredBackupEntry {
  id: string
  kind: EncryptedRecord['kind']
  data: ArrayBuffer
  metadata: Record<string, unknown>
}

interface BackupManifestRecord {
  id: string
  kind: EncryptedRecord['kind']
  dataIv: string
  dataLength: number
  metadataIv: string
  encryptedMetadata: string
}

interface BackupManifest {
  format: 'ashraful-vault-backup'
  version: 1
  createdAt: string
  records: BackupManifestRecord[]
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('Backup contains invalid encoded data')
  }
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function recoveryCode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function parseRecoveryCode(code: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new Error('Recovery key must be 43 characters')
  const normalized = code.replace(/-/g, '+').replace(/_/g, '/') + '='
  const bytes = base64ToBytes(normalized)
  if (bytes.length !== 32) throw new Error('Recovery key is invalid')
  return bytes
}

async function importRecoveryKey(bytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

function uniqueIv(used: Set<string>): Uint8Array {
  for (;;) {
    const iv = randomBytes(12)
    const id = bytesToBase64(iv)
    if (!used.has(id)) {
      used.add(id)
      return iv
    }
  }
}

function aad(id: string, kind: string, part: 'data' | 'metadata'): Uint8Array {
  return encoder.encode(`backup:v1:${id}:${kind}:${part}`)
}

export async function createEncryptedBackup(
  vaultKey: CryptoKey,
  records: EncryptedRecord[],
): Promise<{ blob: Blob; recoveryKey: string }> {
  const recoveryBytes = randomBytes(32)
  const key = await importRecoveryKey(recoveryBytes)
  const usedIvs = new Set<string>()
  const entries: BackupManifestRecord[] = []
  const dataParts: ArrayBuffer[] = []

  for (const record of records) {
    const [data, metadata] = await Promise.all([
      decryptRecordData(vaultKey, record),
      decryptRecordMetadata<Record<string, unknown>>(vaultKey, record),
    ])
    const metadataBytes = encoder.encode(JSON.stringify(metadata)).buffer
    const [encryptedData, encryptedMetadata] = await Promise.all([
      encryptAesGcm(data, key, uniqueIv(usedIvs), aad(record.id, record.kind, 'data')),
      encryptAesGcm(metadataBytes, key, uniqueIv(usedIvs), aad(record.id, record.kind, 'metadata')),
    ])

    entries.push({
      id: record.id,
      kind: record.kind,
      dataIv: bytesToBase64(encryptedData.iv),
      dataLength: encryptedData.ciphertext.byteLength,
      metadataIv: bytesToBase64(encryptedMetadata.iv),
      encryptedMetadata: bytesToBase64(new Uint8Array(encryptedMetadata.ciphertext)),
    })
    dataParts.push(encryptedData.ciphertext)
  }

  const manifest: BackupManifest = {
    format: 'ashraful-vault-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    records: entries,
  }
  const manifestIv = uniqueIv(usedIvs)
  const encryptedManifest = await encryptAesGcm(
    encoder.encode(JSON.stringify(manifest)).buffer,
    key,
    manifestIv,
    manifestAad,
  )

  if (encryptedManifest.ciphertext.byteLength > 0xffffffff) {
    throw new Error('Backup manifest is too large')
  }
  const prefix = new Uint8Array(magic.length + 4 + manifestIv.length)
  prefix.set(magic, 0)
  new DataView(prefix.buffer).setUint32(magic.length, encryptedManifest.ciphertext.byteLength, false)
  prefix.set(manifestIv, magic.length + 4)

  return {
    blob: new Blob([prefix, encryptedManifest.ciphertext, ...dataParts], {
      type: 'application/vnd.ashraful-vault.backup',
    }),
    recoveryKey: recoveryCode(recoveryBytes),
  }
}

export async function readEncryptedBackup(
  backup: ArrayBuffer,
  recoveryCodeInput: string,
): Promise<RestoredBackupEntry[]> {
  const bytes = new Uint8Array(backup)
  const prefixLength = magic.length + 4 + 12
  if (bytes.length < prefixLength + 16) throw new Error('Backup file is truncated')
  if (!magic.every((byte, index) => bytes[index] === byte)) throw new Error('Unsupported backup format')

  const manifestLength = new DataView(backup).getUint32(magic.length, false)
  const manifestStart = prefixLength
  const manifestEnd = manifestStart + manifestLength
  if (manifestLength < 16 || manifestEnd > bytes.length) throw new Error('Backup manifest is invalid')

  const recoveryBytes = parseRecoveryCode(recoveryCodeInput)
  const key = await importRecoveryKey(recoveryBytes)
  const manifestIv = bytes.slice(magic.length + 4, prefixLength)
  let manifest: BackupManifest
  try {
    const decrypted = await decryptAesGcm(
      backup.slice(manifestStart, manifestEnd),
      key,
      manifestIv,
      manifestAad,
    )
    manifest = JSON.parse(decoder.decode(decrypted)) as BackupManifest
  } catch {
    throw new Error('Backup authentication failed; check the recovery key or file integrity')
  }

  if (
    manifest.format !== 'ashraful-vault-backup'
    || manifest.version !== 1
    || !Array.isArray(manifest.records)
    || manifest.records.length > 100_000
  ) {
    throw new Error('Backup manifest has an unsupported structure')
  }

  const seenIvs = new Set([bytesToBase64(manifestIv)])
  const seenIds = new Set<string>()
  let dataOffset = manifestEnd
  const restored: RestoredBackupEntry[] = []

  for (const entry of manifest.records) {
    if (
      typeof entry.id !== 'string'
      || entry.id.length < 1
      || entry.id.length > 128
      || seenIds.has(entry.id)
      || (entry.kind !== 'file' && entry.kind !== 'folder')
      || !Number.isSafeInteger(entry.dataLength)
      || entry.dataLength < 16
      || dataOffset + entry.dataLength > bytes.length
    ) {
      throw new Error('Backup record is malformed')
    }
    seenIds.add(entry.id)
    const dataIv = base64ToBytes(entry.dataIv)
    const metadataIv = base64ToBytes(entry.metadataIv)
    const metadataCiphertext = base64ToBytes(entry.encryptedMetadata)
    const metadataBuffer = new Uint8Array(metadataCiphertext.byteLength)
    metadataBuffer.set(metadataCiphertext)
    if (dataIv.length !== 12 || metadataIv.length !== 12 || metadataCiphertext.length < 16) {
      throw new Error('Backup record encryption data is malformed')
    }
    for (const iv of [dataIv, metadataIv]) {
      const encoded = bytesToBase64(iv)
      if (seenIvs.has(encoded)) throw new Error('Backup contains a repeated AES-GCM IV')
      seenIvs.add(encoded)
    }

    let data: ArrayBuffer
    let metadata: Record<string, unknown>
    try {
      ;[data, metadata] = await Promise.all([
        decryptAesGcm(backup.slice(dataOffset, dataOffset + entry.dataLength), key, dataIv, aad(entry.id, entry.kind, 'data')),
        decryptAesGcm(metadataBuffer.buffer, key, metadataIv, aad(entry.id, entry.kind, 'metadata'))
          .then((plaintext) => JSON.parse(decoder.decode(plaintext)) as Record<string, unknown>),
      ])
    } catch {
      throw new Error('Backup record authentication failed')
    }

    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || typeof metadata.name !== 'string') {
      throw new Error('Backup contains invalid item metadata')
    }
    restored.push({ id: entry.id, kind: entry.kind, data, metadata })
    dataOffset += entry.dataLength
  }

  if (dataOffset !== bytes.length) throw new Error('Backup has unexpected or missing data')
  validateFolderRelationships(restored)
  return restored
}

function validateFolderRelationships(entries: RestoredBackupEntry[]): void {
  const kinds = new Map(entries.map((entry) => [entry.id, entry.kind]))
  const parentById = new Map<string, string>()
  for (const entry of entries) {
    const parentId = entry.metadata.parentId ?? entry.metadata.folderId
    if (parentId === undefined || parentId === null) continue
    if (typeof parentId !== 'string' || kinds.get(parentId) !== 'folder' || parentId === entry.id) {
      throw new Error('Backup contains an invalid folder relationship')
    }
    parentById.set(entry.id, parentId)
  }
  for (const id of parentById.keys()) {
    const visited = new Set<string>([id])
    let parent = parentById.get(id)
    while (parent) {
      if (visited.has(parent)) throw new Error('Backup contains a folder cycle')
      visited.add(parent)
      parent = parentById.get(parent)
    }
  }
}
