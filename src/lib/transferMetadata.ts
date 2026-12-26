import { sha256 } from './crypto.ts'
import { bytesToArrayBuffer } from './cloudCrypto.ts'
import { normalizeCustomKeywords } from './search/keywords.ts'
import type { EncryptedRecord } from './localVault.ts'
import type {
  AvatarRole,
  DecryptedCloudFileMetadata,
  TransferKind,
  TransferNode,
} from './transferTypes.ts'

async function digestHex(value: Uint8Array): Promise<string> {
  return sha256(bytesToArrayBuffer(value))
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex
  const bytes = new Uint8Array(clean.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

/** Deterministic, account-scoped UUID for a Local record. */
export async function deterministicUuid(
  ownerId: string,
  kind: TransferKind,
  sourceId: string,
): Promise<string> {
  const seed = new TextEncoder().encode(`ashraful-transfer-id:v1:${ownerId}:${kind}:${sourceId}`)
  const bytes = hexToBytes(await digestHex(seed)).slice(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50 // UUID v4
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122 variant
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** ID scheme used by the older backup importer, kept for idempotent re-imports. */
export async function legacyMigrationId(
  ownerId: string,
  kind: TransferKind,
  sourceId: string,
): Promise<string> {
  const seed = new TextEncoder().encode(`ashraful-cloud-migration:v1:${ownerId}:${kind}:${sourceId}`)
  const bytes = hexToBytes(await digestHex(seed)).slice(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function normalizeModified(value: unknown, fallback = new Date().toISOString()): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  return fallback
}

/**
 * Maps one decrypted Local record metadata object to a transfer node. Local
 * metadata is never modified; this returns a new plain object.
 */
export async function mapLocalMetadata(
  record: EncryptedRecord,
  metadata: Record<string, unknown>,
): Promise<TransferNode> {
  const rawAvatarKind = metadata.kind
  const avatarRole: AvatarRole | null =
    rawAvatarKind === 'avatar' ? 'avatar' : rawAvatarKind === 'avatar-pointer' ? 'avatar-pointer' : null
  const isFolder = record.kind === 'folder'
  const isPointer = avatarRole === 'avatar-pointer'
  const rawName = (optionalString(metadata.name) ?? (isFolder ? 'Folder' : record.id)).trim() || (isFolder ? 'Folder' : record.id)
  const name = avatarRole === 'avatar'
    ? 'avatar.webp'
    : avatarRole === 'avatar-pointer'
      ? 'avatar-pointer.json'
      : rawName
  const type = avatarRole === 'avatar'
    ? (optionalString(metadata.type) ?? 'image/webp')
    : avatarRole === 'avatar-pointer'
      ? 'application/json'
      : isFolder
        ? ''
        : (optionalString(metadata.type) ?? 'application/octet-stream')
  const bytes = isFolder ? 0 : optionalNumber(metadata.bytes) ?? 0
  const parentId = optionalString(metadata.parentId) ?? optionalString(metadata.folderId)
  const chunked = isFolder
    ? false
    : isPointer
      ? true // Pointer content is not transferred; the Cloud metadata carries activeId.
      : record.dataFormat === 'chunked-v1'
  const chunkCount = chunked ? Math.max(1, record.chunkCount ?? 1) : 0
  const chunkSize = chunked ? record.chunkSize ?? 4 * 1024 * 1024 : 0
  const dataLength = chunked ? record.dataLength ?? bytes : null

  return {
    id: record.id,
    kind: record.kind,
    name,
    parentId,
    bytes,
    type,
    modified: normalizeModified(metadata.modified),
    keywords: normalizeCustomKeywords(metadata.keywords),
    starred: metadata.starred === true,
    trashed: metadata.trashed === true,
    avatarRole,
    activeId: isPointer ? (optionalString(metadata.activeId) ?? null) : null,
    chunked,
    chunkCount,
    chunkSize,
    dataLength,
  }
}

async function fingerprintPayload(value: unknown): Promise<string> {
  return sha256(bytesToArrayBuffer(new TextEncoder().encode(JSON.stringify(value))))
}

export async function computeFileFingerprint(
  ownerId: string,
  node: TransferNode,
  contentDigest: string,
): Promise<string> {
  return fingerprintPayload({
    scope: 'transfer-file',
    version: 1,
    ownerId,
    sourceId: node.id,
    name: node.name,
    type: node.type,
    parentId: node.parentId,
    contentDigest,
  })
}

export async function computeFolderFingerprint(ownerId: string, node: TransferNode): Promise<string> {
  return fingerprintPayload({
    scope: 'transfer-folder',
    version: 1,
    ownerId,
    sourceId: node.id,
    name: node.name,
    parentId: node.parentId,
  })
}

export async function computePointerFingerprint(
  ownerId: string,
  node: TransferNode,
  activeDestinationId: string,
): Promise<string> {
  return fingerprintPayload({
    scope: 'transfer-avatar-pointer',
    version: 1,
    ownerId,
    sourceId: node.id,
    activeDestinationId,
  })
}

export async function computeFingerprint(
  ownerId: string,
  node: TransferNode,
  contentDigest: string | null,
): Promise<string> {
  if (node.avatarRole === 'avatar-pointer') {
    if (!node.activeId) throw new Error('Avatar pointer has no active avatar')
    const activeDestinationId = await deterministicUuid(ownerId, 'file', node.activeId)
    return computePointerFingerprint(ownerId, node, activeDestinationId)
  }
  if (node.kind === 'folder') return computeFolderFingerprint(ownerId, node)
  if (!contentDigest) throw new Error('A file fingerprint requires a content digest')
  return computeFileFingerprint(ownerId, node, contentDigest)
}

export async function contentDigestFromDigests(
  totalBytes: number,
  chunkDigests: readonly string[],
): Promise<string> {
  const payload = new TextEncoder().encode(
    `${totalBytes}:${chunkDigests.length}:${chunkDigests.join('')}`,
  )
  return sha256(bytesToArrayBuffer(payload))
}

export interface ContentDigest {
  digest: string
  totalBytes: number
  chunkDigests: string[]
}

/** Hashes a stream of Cloud-sized chunks without buffering the whole file. */
export async function digestChunks(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): Promise<ContentDigest> {
  const chunkDigests: string[] = []
  let totalBytes = 0
  for await (const chunk of chunks as AsyncIterable<Uint8Array>) {
    const digest = await sha256(bytesToArrayBuffer(chunk))
    chunkDigests.push(digest)
    totalBytes += chunk.byteLength
  }
  return {
    digest: await contentDigestFromDigests(totalBytes, chunkDigests),
    totalBytes,
    chunkDigests,
  }
}

export function isAvatarMetadata(metadata: DecryptedCloudFileMetadata): boolean {
  return metadata.avatarRole === 'avatar' || metadata.avatarRole === 'avatar-pointer'
}

export function isAvatarPointerMetadata(metadata: DecryptedCloudFileMetadata): boolean {
  return metadata.avatarRole === 'avatar-pointer'
}

export function isAvatarFileMetadata(metadata: DecryptedCloudFileMetadata): boolean {
  return metadata.avatarRole === 'avatar'
}

export function avatarRoleFor(metadata: { avatarRole?: AvatarRole }): AvatarRole | null {
  return metadata.avatarRole ?? null
}