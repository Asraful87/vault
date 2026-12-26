/**
 * Shared types for Local-to-Cloud transfers (Phase 3.5A/3.5B).
 *
 * The transfer core is framework-agnostic and never imports React or the
 * application shell. Local records are treated as read-only inputs; every byte
 * is decrypted locally and re-encrypted with the existing Cloud pipeline.
 */

export type TransferKind = 'file' | 'folder'
export type AvatarRole = 'avatar' | 'avatar-pointer'

/** A decrypted Local Vault record, normalised for transfer planning. */
export interface TransferNode {
  /** Local record ID. Also the source key used for deterministic Cloud IDs. */
  id: string
  kind: TransferKind
  name: string
  parentId: string | null
  bytes: number
  type: string
  /** Original modified timestamp (ISO string when available). */
  modified: string
  keywords: string[]
  starred: boolean
  trashed: boolean
  /** Normalised Cloud avatar role. Null for ordinary files/folders. */
  avatarRole: AvatarRole | null
  /** Local avatar record ID referenced by a pointer, or null. */
  activeId: string | null
  /** False for non-chunked Local files, which the streaming MVP cannot read. */
  chunked: boolean
  chunkCount: number
  chunkSize: number
  dataLength: number | null
}

/** Decrypted Cloud metadata, including migration bookkeeping. */
export interface DecryptedCloudFileMetadata {
  kind: 'file'
  name: string
  type: string
  bytes: number
  modified: string
  parentId?: string
  keywords?: string[]
  avatarRole?: AvatarRole
  activeId?: string
  chunkSize: number
  chunkIvs: string[]
  wrappedDek: string
  dekIv: string
  migrationSourceId?: string
  migrationFingerprint?: string
}

export interface DecryptedCloudFolderMetadata {
  kind: 'folder'
  name: string
  parentId?: string
  keywords?: string[]
  modified: string
  migrationSourceId?: string
  migrationFingerprint?: string
}

export type DecryptedCloudMetadata = DecryptedCloudFileMetadata | DecryptedCloudFolderMetadata

export interface DecryptedCloudItem {
  id: string
  itemKind: TransferKind
  parentId: string | null
  metadata: DecryptedCloudMetadata
}

export type TransferOperationType =
  | 'create-folder'
  | 'create-file'
  | 'skip'
  | 'conflict'
  | 'unsupported'
  | 'blocked'

export interface TransferOperation {
  type: TransferOperationType
  /** Local source node (ID is the Local record ID, not the Cloud ID). */
  node: TransferNode
  /** Deterministic Cloud item ID for this source record. */
  destinationId: string
  /** Deterministic Cloud parent folder ID, or null for the vault root. */
  parentId: string | null
  /** Stable source fingerprint stored in Cloud metadata. */
  fingerprint: string
  /** Content digest for files; null for folders and avatar pointers. */
  contentDigest: string | null
  implicit: boolean
  reason?: string
}

export interface TransferPlan {
  operations: TransferOperation[]
  selectedIds: string[]
  includedIds: string[]
  /** Creates still required, in execution order. */
  createOperations: TransferOperation[]
  skippedIds: string[]
  duplicateIds: string[]
  alreadyTransferredIds: string[]
  conflictIds: string[]
  unsupportedIds: string[]
  blockedIds: string[]
  excludedTrashedCount: number
  selectedBytes: number
  pendingBytes: number
  folderCount: number
  fileCount: number
  warnings: string[]
}

export interface LocalTransferSource {
  /** All decrypted Local records, including avatars and trashed items. */
  listNodes(): TransferNode[]
  getNode(id: string): TransferNode | undefined
  /** Cached content digest for a file (streaming; no whole-file buffering). */
  contentDigest(node: TransferNode): Promise<string>
  /** Full migration fingerprint, including content for files. */
  fingerprint(node: TransferNode): Promise<string>
  /** Plaintext chunks re-chunked to the existing 4 MiB Cloud boundary. */
  readChunks(node: TransferNode, onProgress?: (completed: number, total: number) => void): AsyncGenerator<Uint8Array>
  /** Reads a small file into memory (used only for the avatar preview). */
  readFileBytes(node: TransferNode, maxBytes?: number): Promise<Uint8Array>
  /** Drops the Local key reference and cached plaintext-derived state. */
  close(): void
}

export interface TransferNodeSource {
  listNodes(): TransferNode[]
  fingerprint(node: TransferNode): Promise<string>
  contentDigest(node: TransferNode): Promise<string>
}

export interface TransferProgressSnapshot {
  phase: 'uploading' | 'verifying' | 'finalizing'
  currentName: string
  currentKind: TransferKind
  bytesUploaded: number
  bytesTotal: number
  itemsDone: number
  itemsTotal: number
  succeeded: number
  skipped: number
  failed: number
  blocked: number
}

export type TransferEvent =
  | { type: 'plan'; plan: TransferPlan }
  | { type: 'progress'; progress: TransferProgressSnapshot }
  | { type: 'item-start'; operation: TransferOperation; progress: TransferProgressSnapshot }
  | { type: 'item-done'; operation: TransferOperation; progress: TransferProgressSnapshot }
  | { type: 'item-skipped'; operation: TransferOperation; reason: string; progress: TransferProgressSnapshot }
  | { type: 'item-failed'; operation: TransferOperation; error: string; progress: TransferProgressSnapshot }
  | { type: 'item-blocked'; operation: TransferOperation; reason: string; progress: TransferProgressSnapshot }

export interface TransferFailure {
  id: string
  name: string
  kind: TransferKind
  error: string
  code: 'upload' | 'verification' | 'conflict' | 'source-changed' | 'cancelled' | 'session-expired' | 'unknown'
}

export interface TransferRunResult {
  status: 'completed' | 'partial' | 'cancelled' | 'session-expired' | 'failed'
  plan: TransferPlan
  completedIds: string[]
  skippedIds: string[]
  failures: TransferFailure[]
  blockedIds: string[]
  conflictIds: string[]
  unsupportedIds: string[]
  duplicateIds: string[]
  alreadyTransferredIds: string[]
  excludedTrashedCount: number
  bytesTransferred: number
  warnings: string[]
  startedAt: number
  completedAt: number
}

export interface RunTransferOptions {
  source: LocalTransferSource
  cloud: import('./cloudTransfer.ts').CloudTransferGateway
  selectedIds: string[]
  existingItems: DecryptedCloudItem[]
  ownerId: string
  duplicatePolicy?: 'skip' | 'fail'
  /** Defaults to full verification for files up to 16 MiB and sampled for larger files. */
  verifyContent?: 'full' | 'sampled' | 'metadata-only'
  signal?: AbortSignal
  onEvent?: (event: TransferEvent) => void
  onSessionLost?: (message: string) => void
}

export const TRANSFER_CHUNK_SIZE = 4 * 1024 * 1024
export const TRANSFER_MAX_CHUNKS = 1024
export const TRANSFER_MAX_BYTES = TRANSFER_CHUNK_SIZE * TRANSFER_MAX_CHUNKS
export const TRANSFER_FULL_VERIFY_LIMIT = 16 * 1024 * 1024