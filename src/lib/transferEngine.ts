import { bytesToArrayBuffer } from './cloudCrypto.ts'
import { sha256 } from './crypto.ts'
import { deterministicUuid } from './transferMetadata.ts'
import { contentDigestFromDigests } from './transferMetadata.ts'
import { buildTransferPlan } from './transferPlanner.ts'
import {
  TRANSFER_FULL_VERIFY_LIMIT,
  type DecryptedCloudItem,
  type RunTransferOptions,
  type TransferEvent,
  type TransferFailure,
  type TransferOperation,
  type TransferProgressSnapshot,
  type TransferRunResult,
} from './transferTypes.ts'
import type { FileUploadHandle } from './cloudTransfer.ts'

class TransferCancelled extends Error {}
class TransferSessionExpired extends Error {}
class TransferSourceChanged extends Error {}
class TransferVerificationFailed extends Error {}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message : String(error)
}

function isSessionExpired(error: unknown): boolean {
  const message = errorMessage(error)
  return /session has expired|401|unauthorized|not signed in/i.test(message)
}

function sameKeywords(left: string[] | undefined, right: string[]): boolean {
  const a = [...(left ?? [])].sort()
  const b = [...right].sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
}

async function sameMetadata(
  actual: DecryptedCloudItem,
  operation: TransferOperation,
  ownerId: string,
): Promise<boolean> {
  const node = operation.node
  if (actual.itemKind !== node.kind) return false
  if (actual.metadata.kind !== node.kind) return false
  if (actual.metadata.name !== node.name) return false
  if ((actual.metadata.parentId ?? null) !== operation.parentId) return false
  if (!sameKeywords(actual.metadata.keywords, node.keywords)) return false
  if (actual.metadata.migrationSourceId !== node.id) return false
  if (actual.metadata.migrationFingerprint !== operation.fingerprint) return false
  if (node.kind === 'folder') {
    return actual.metadata.modified === node.modified
  }
  const file = actual.metadata as import('./transferTypes.ts').DecryptedCloudFileMetadata
  if (file.bytes !== node.bytes || file.type !== node.type) return false
  if ((file.avatarRole ?? null) !== (node.avatarRole ?? null)) return false
  if (node.avatarRole === 'avatar-pointer') {
    const expectedActive = node.activeId ? await deterministicUuid(ownerId, 'file', node.activeId) : null
    return file.activeId === expectedActive && file.bytes === 0
  }
  return file.activeId === undefined
}

async function verifyUploadedContent(
  handle: FileUploadHandle,
  operation: TransferOperation,
  uploadDigests: readonly string[],
  policy: 'full' | 'sampled',
  signal: AbortSignal | undefined,
): Promise<void> {
  const indices = policy === 'full'
    ? handle.chunkCount === 0 ? [] : Array.from({ length: handle.chunkCount }, (_, index) => index)
    : sampleIndices(handle.chunkCount, 6)
  const verifiedDigests: string[] = []
  let totalBytes = 0
  for (const index of indices) {
    if (signal?.aborted) throw new TransferCancelled()
    const ciphertext = await handle.readCipherChunk(index)
    const plaintext = await handle.decryptChunk(index, ciphertext)
    const digest = await sha256(plaintext)
    if (digest !== uploadDigests[index]) {
      throw new TransferVerificationFailed(`Cloud content verification failed for ${operation.node.name}.`)
    }
    verifiedDigests.push(digest)
    totalBytes += plaintext.byteLength
  }
  if (policy === 'full' && operation.contentDigest) {
    const digest = await contentDigestFromDigests(totalBytes, verifiedDigests)
    if (digest !== operation.contentDigest) {
      throw new TransferVerificationFailed(`Cloud content verification failed for ${operation.node.name}.`)
    }
  }
}

function sampleIndices(count: number, limit: number): number[] {
  if (count <= limit) return Array.from({ length: count }, (_, index) => index)
  const picked = new Set<number>([0, count - 1])
  while (picked.size < Math.min(limit, count)) {
    picked.add(Math.floor(Math.random() * count))
  }
  if (count > 2) picked.add(Math.floor(count / 2))
  return [...picked].sort((a, b) => a - b)
}

function failureFor(
  error: unknown,
  operation: TransferOperation,
  cancelled: boolean,
  sessionExpired: boolean,
): TransferFailure {
  const message = errorMessage(error)
  let code: TransferFailure['code'] = 'unknown'
  if (sessionExpired || isSessionExpired(error)) code = 'session-expired'
  else if (cancelled || error instanceof TransferCancelled) code = 'cancelled'
  else if (error instanceof TransferSourceChanged) code = 'source-changed'
  else if (error instanceof TransferVerificationFailed) code = 'verification'
  else if (/conflict|already exists|not overwritten/i.test(message)) code = 'conflict'
  else if (/changed|modified while|stale/i.test(message)) code = 'source-changed'
  else if (/upload|chunk|complete|network|failed/i.test(message)) code = 'upload'
  return {
    id: operation.destinationId,
    name: operation.node.name,
    kind: operation.node.kind,
    error: message,
    code,
  }
}

export async function runTransfer(options: RunTransferOptions): Promise<TransferRunResult> {
  const {
    source,
    cloud,
    selectedIds,
    existingItems,
    ownerId,
    duplicatePolicy = 'skip',
    verifyContent,
    signal,
    onEvent,
    onSessionLost,
  } = options

  const startedAt = Date.now()
  const plan = await buildTransferPlan(source, existingItems, { selectedIds, ownerId, duplicatePolicy })
  const completedIds: string[] = []
  const skippedIds: string[] = []
  const failures: TransferFailure[] = []
  const blockedIds: string[] = []
  const conflictIds: string[] = []
  const unsupportedIds: string[] = []
  const duplicateIds: string[] = []
  const alreadyTransferredIds: string[] = []
  const warnings = new Set<string>(plan.warnings)
  let completedBytes = 0
  let succeeded = 0
  let skipped = 0
  let failed = 0
  let blocked = 0
  let cancelled = false
  let sessionExpired = false
  let fatal = false
  let sessionLostMessage = ''
  let current: { operation: TransferOperation; handle?: FileUploadHandle; uploadCompleted: boolean } | null = null

  const progress = (
    phase: TransferProgressSnapshot['phase'],
    operation: TransferOperation | null,
    uploaded = 0,
  ): TransferProgressSnapshot => ({
    phase,
    currentName: operation?.node.name ?? '',
    currentKind: operation?.node.kind ?? 'file',
    bytesUploaded: completedBytes + uploaded,
    bytesTotal: plan.pendingBytes,
    itemsDone: succeeded + skipped + failed + blocked,
    itemsTotal: plan.operations.length,
    succeeded,
    skipped,
    failed,
    blocked,
  })

  const emit = (event: TransferEvent): void => {
    onEvent?.(event)
  }

  const cancelHandle = async (handle: FileUploadHandle | undefined): Promise<string | null> => {
    if (!handle) return null
    try {
      await cloud.cancelUpload(handle)
      return null
    } catch (error) {
      return errorMessage(error)
    }
  }

  const emitProgress = (phase: TransferProgressSnapshot['phase'], operation: TransferOperation | null, uploaded = 0): void => {
    emit({ type: 'progress', progress: progress(phase, operation, uploaded) })
  }

  emit({ type: 'plan', plan })
  emitProgress('finalizing', null, 0)

  try {
    for (const operation of plan.operations) {
      if (fatal) break
      if (signal?.aborted) {
        cancelled = true
        break
      }

      if (operation.type === 'skip') {
        skipped += 1
        skippedIds.push(operation.destinationId)
        if (operation.reason?.includes('same name')) duplicateIds.push(operation.destinationId)
        else alreadyTransferredIds.push(operation.destinationId)
        emit({ type: 'item-skipped', operation, reason: operation.reason ?? 'Skipped', progress: progress('finalizing', operation, 0) })
        continue
      }

      if (operation.type === 'conflict') {
        conflictIds.push(operation.destinationId)
        blocked += 1
        emit({
          type: 'item-blocked',
          operation,
          reason: operation.reason ?? 'Conflict',
          progress: progress('finalizing', operation, 0),
        })
        continue
      }

      if (operation.type === 'unsupported') {
        unsupportedIds.push(operation.destinationId)
        blocked += 1
        emit({
          type: 'item-blocked',
          operation,
          reason: operation.reason ?? 'Unsupported',
          progress: progress('finalizing', operation, 0),
        })
        continue
      }

      if (operation.type === 'blocked') {
        blockedIds.push(operation.destinationId)
        blocked += 1
        emit({
          type: 'item-blocked',
          operation,
          reason: operation.reason ?? 'Blocked',
          progress: progress('finalizing', operation, 0),
        })
        continue
      }

      current = { operation, uploadCompleted: false }
      emit({ type: 'item-start', operation, progress: progress('uploading', operation, 0) })

      try {
        if (operation.type === 'create-folder') {
          await cloud.createFolder({
            id: operation.destinationId,
            name: operation.node.name,
            parentId: operation.parentId,
            keywords: operation.node.keywords,
            modified: operation.node.modified,
            migrationSourceId: operation.node.id,
            migrationFingerprint: operation.fingerprint,
          })
          completedIds.push(operation.destinationId)
          succeeded += 1
          completedBytes += 0
          emit({
            type: 'item-done',
            operation,
            progress: progress('finalizing', operation, 0),
          })
          continue
        }

        const handle = await cloud.createFile({
          id: operation.destinationId,
          name: operation.node.name,
          type: operation.node.type,
          bytes: operation.node.bytes,
          modified: operation.node.modified,
          parentId: operation.parentId,
          keywords: operation.node.keywords,
          avatarRole: operation.node.avatarRole ?? undefined,
          activeId: operation.node.avatarRole === 'avatar-pointer' && operation.node.activeId
            ? await deterministicUuid(ownerId, 'file', operation.node.activeId)
            : undefined,
          migrationSourceId: operation.node.id,
          migrationFingerprint: operation.fingerprint,
        })
        current.handle = handle

        const uploadDigests: string[] = []
        let uploaded = 0
        for await (const chunk of source.readChunks(operation.node, (done) => {
          emitProgress('uploading', operation, done)
        })) {
          if (signal?.aborted) throw new TransferCancelled()
          const index = uploadDigests.length
          uploadDigests.push(await sha256(bytesToArrayBuffer(chunk)))
          uploaded += chunk.byteLength
          await handle.uploadChunk(index, chunk)
          emitProgress('uploading', operation, uploaded)
        }

        if (operation.contentDigest) {
          const digest = await contentDigestFromDigests(uploaded, uploadDigests)
          if (digest !== operation.contentDigest) {
            throw new TransferSourceChanged('Local content changed while this item was being transferred.')
          }
        }

        await handle.complete()
        current.uploadCompleted = true

        const actual = await cloud.getItemMetadata(operation.destinationId)
        if (!await sameMetadata(actual, operation, ownerId)) {
          throw new TransferVerificationFailed(`Cloud metadata read-back did not match ${operation.node.name}.`)
        }

        const policy = verifyContent
          ?? (operation.node.bytes <= TRANSFER_FULL_VERIFY_LIMIT ? 'full' : 'sampled')
        if (policy !== 'metadata-only' && operation.contentDigest) {
          emitProgress('verifying', operation, uploaded)
          await verifyUploadedContent(handle, operation, uploadDigests, policy, signal)
        }

        if (operation.node.starred) {
          try {
            await cloud.setFavorite(operation.destinationId, true)
          } catch (error) {
            if (isSessionExpired(error)) throw new TransferSessionExpired(errorMessage(error))
            warnings.add(`${operation.node.name} was transferred but could not be starred: ${errorMessage(error)}`)
          }
        }

        completedIds.push(operation.destinationId)
        completedBytes += operation.node.bytes
        succeeded += 1
        emit({
          type: 'item-done',
          operation,
          progress: progress('finalizing', operation, 0),
        })
      } catch (error) {
        if (error instanceof TransferSessionExpired) throw error
        if (error instanceof TransferCancelled) {
          const cleanup = await cancelHandle(current.handle)
          if (cleanup) warnings.add(`Could not cancel the in-progress upload: ${cleanup}`)
          failures.push({
            id: operation.destinationId,
            name: operation.node.name,
            kind: operation.node.kind,
            error: 'Transfer cancelled by the user.',
            code: 'cancelled',
          })
          failed += 1
          throw error
        }
        const wasCompleted = current.uploadCompleted
        if (wasCompleted) {
          try {
            await cloud.deleteItem(operation.destinationId)
          } catch (cleanupError) {
            warnings.add(`Could not remove unverified Cloud item ${operation.node.name}: ${errorMessage(cleanupError)}`)
          }
        } else {
          const cleanup = await cancelHandle(current.handle)
          if (cleanup) warnings.add(`Could not cancel incomplete upload for ${operation.node.name}: ${cleanup}`)
        }
        const failure = wasCompleted
            && !isSessionExpired(error)
            && !(error instanceof TransferVerificationFailed)
            && !(error instanceof TransferSourceChanged)
            && !(error instanceof TransferSessionExpired)
            && !(error instanceof TransferCancelled)
          ? {
            id: operation.destinationId,
            name: operation.node.name,
            kind: operation.node.kind,
            error: errorMessage(error),
            code: 'verification' as const,
          }
          : failureFor(error, operation, false, false)
        failures.push(failure)
        failed += 1
        if (failure.code === 'session-expired') {
          sessionExpired = true
          sessionLostMessage = failure.error
          throw new TransferSessionExpired(failure.error)
        }
        emit({
          type: 'item-failed',
          operation,
          error: failure.error,
          progress: progress('finalizing', operation, 0),
        })
      } finally {
        if (current?.operation === operation) current = null
      }
    }
  } catch (error) {
    if (error instanceof TransferCancelled) {
      cancelled = true
      if (current) {
        const cleanup = await cancelHandle(current.handle)
        if (cleanup) warnings.add(`Could not cancel the in-progress upload: ${cleanup}`)
        failures.push({
          id: current.operation.destinationId,
          name: current.operation.node.name,
          kind: current.operation.node.kind,
          error: 'Transfer cancelled by the user.',
          code: 'cancelled',
        })
        failed += 1
      }
    } else if (error instanceof TransferSessionExpired) {
      sessionExpired = true
      sessionLostMessage = errorMessage(error)
      if (current) {
        failures.push({
          id: current.operation.destinationId,
          name: current.operation.node.name,
          kind: current.operation.node.kind,
          error: sessionLostMessage,
          code: 'session-expired',
        })
        failed += 1
      }
    } else {
      // Unexpected fatal error: stop and report the current item.
      fatal = true
      if (current) {
        const cleanup = current.uploadCompleted ? null : await cancelHandle(current.handle)
        if (cleanup) warnings.add(`Could not cancel the in-progress upload: ${cleanup}`)
        failures.push(failureFor(error, current.operation, false, false))
        failed += 1
      }
    }
  }

  if (sessionExpired) {
    onSessionLost?.(sessionLostMessage || 'Your cloud session has expired.')
  }

  const status: TransferRunResult['status'] = sessionExpired
    ? 'session-expired'
    : fatal
      ? 'failed'
      : cancelled
      ? 'cancelled'
      : failures.length > 0
        ? completedIds.length > 0 ? 'partial' : 'failed'
        : conflictIds.length > 0 || blockedIds.length > 0 || unsupportedIds.length > 0
          ? 'partial'
          : 'completed'

  return {
    status,
    plan,
    completedIds,
    skippedIds,
    failures,
    blockedIds,
    conflictIds,
    unsupportedIds,
    duplicateIds,
    alreadyTransferredIds,
    excludedTrashedCount: plan.excludedTrashedCount,
    bytesTransferred: completedBytes,
    warnings: [...warnings],
    startedAt,
    completedAt: Date.now(),
  }
}

export {
  TransferCancelled,
  TransferSessionExpired,
  TransferSourceChanged,
  TransferVerificationFailed,
}