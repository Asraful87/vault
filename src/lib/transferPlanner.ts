import { computeFingerprint, deterministicUuid, legacyMigrationId } from './transferMetadata.ts'
import {
  TRANSFER_MAX_BYTES,
  type DecryptedCloudItem,
  type TransferNode,
  type TransferNodeSource,
  type TransferOperation,
  type TransferPlan,
} from './transferTypes.ts'

export interface BuildTransferPlanOptions {
  selectedIds: string[]
  ownerId: string
  duplicatePolicy?: 'skip' | 'fail'
}

function parentKey(parentId: string | null, kind: TransferNode['kind'], name: string): string {
  return `${parentId ?? ''}\u0000${kind}\u0000${name}`
}

function folderDepth(nodesById: Map<string, TransferNode>, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0
  seen.add(id)
  const node = nodesById.get(id)
  if (!node?.parentId) return 0
  return 1 + folderDepth(nodesById, node.parentId, seen)
}

async function matchesExisting(
  existing: DecryptedCloudItem,
  node: TransferNode,
  fingerprint: string,
  ownerId: string,
  allowLegacyId: boolean,
): Promise<boolean> {
  const metadata = existing.metadata
  if (metadata.migrationSourceId !== node.id) return false
  if (metadata.migrationFingerprint) {
    if (metadata.migrationFingerprint === fingerprint) return true
    if (!allowLegacyId) return false
  }

  // Compatibility with items created by the older backup importer, whose
  // fingerprint scheme did not include the source ID. Do not overwrite anything.
  if (metadata.kind === 'folder') {
    if (metadata.migrationFingerprint) {
      if (metadata.migrationFingerprint === fingerprint) return true
      if (!allowLegacyId) return false
    }
    return metadata.name === node.name && (metadata.parentId ?? null) === node.parentId
  }
  if (metadata.kind !== 'file') return false
  const file = metadata
  if (file.migrationFingerprint) {
    if (file.migrationFingerprint === fingerprint) return true
    if (!allowLegacyId) return false
  }
  if (node.avatarRole === 'avatar-pointer') {
    return file.avatarRole === 'avatar-pointer'
      && file.activeId === await deterministicUuid(ownerId, 'file', node.activeId ?? '')
      && file.bytes === 0
  }
  return file.name === node.name
    && file.type === node.type
    && file.bytes === node.bytes
    && (file.parentId ?? null) === node.parentId
}

export async function buildTransferPlan(
  source: TransferNodeSource,
  existingItems: readonly DecryptedCloudItem[],
  options: BuildTransferPlanOptions,
): Promise<TransferPlan> {
  const { selectedIds, ownerId, duplicatePolicy = 'skip' } = options
  const allNodes = source.listNodes()
  const nodesById = new Map(allNodes.map((node) => [node.id, node]))
  const children = new Map<string, TransferNode[]>()
  for (const node of allNodes) {
    if (node.parentId) {
      const siblings = children.get(node.parentId) ?? []
      siblings.push(node)
      children.set(node.parentId, siblings)
    }
  }

  const included = new Map<string, TransferNode>()
  const excludedTrashed = new Set<string>()
  const unsupported = new Set<string>()
  const blocked = new Set<string>()
  const warnings: string[] = []

  const visit = (node: TransferNode): void => {
    if (node.trashed) {
      excludedTrashed.add(node.id)
      return
    }
    if (included.has(node.id)) return
    included.set(node.id, node)
    if (node.kind === 'folder') {
      for (const child of children.get(node.id) ?? []) visit(child)
      return
    }
    if (!node.chunked || node.bytes > TRANSFER_MAX_BYTES) unsupported.add(node.id)
  }

  const selected = selectedIds
    .map((id) => nodesById.get(id))
    .filter((node): node is TransferNode => node !== undefined)
  if (selected.length !== selectedIds.length) {
    warnings.push('Some selected Local items are no longer available and were ignored.')
  }
  for (const node of selected) visit(node)

  // Avatar records and their pointer are an atomic pair. Expose neither as an
  // ordinary file: selecting either one brings the other along implicitly.
  for (const node of [...included.values()]) {
    if (node.avatarRole === 'avatar-pointer') {
      const avatar = node.activeId ? nodesById.get(node.activeId) : undefined
      if (!avatar || avatar.trashed) {
        blocked.add(node.id)
        warnings.push('An avatar pointer has no matching active avatar and was not transferred.')
      } else if (!included.has(avatar.id)) {
        visit(avatar)
      }
    } else if (node.avatarRole === 'avatar') {
      const pointer = allNodes.find(
        (candidate) => candidate.avatarRole === 'avatar-pointer' && candidate.activeId === node.id,
      )
      if (pointer && !pointer.trashed && !included.has(pointer.id)) visit(pointer)
    }
  }

  const orderedFolderIds = [...included.keys()]
    .filter((id) => nodesById.get(id)?.kind === 'folder')
    .sort((a, b) => folderDepth(nodesById, a) - folderDepth(nodesById, b) || a.localeCompare(b))
  const orderedFileIds = [...included.keys()]
    .filter((id) => nodesById.get(id)?.kind === 'file')
    .sort((a, b) => {
      const left = nodesById.get(a)!
      const right = nodesById.get(b)!
      if (left.avatarRole === 'avatar' && right.avatarRole !== 'avatar') return -1
      if (right.avatarRole === 'avatar' && left.avatarRole !== 'avatar') return 1
      if (left.avatarRole === 'avatar-pointer' && right.avatarRole !== 'avatar-pointer') return 1
      if (right.avatarRole === 'avatar-pointer' && left.avatarRole !== 'avatar-pointer') return -1
      return left.id.localeCompare(right.id)
    })

  const existingById = new Map(existingItems.map((item) => [item.id, item]))
  const existingBySource = new Map<string, DecryptedCloudItem>()
  for (const item of existingItems) {
    const sourceId = item.metadata.migrationSourceId
    if (sourceId && !existingBySource.has(sourceId)) existingBySource.set(sourceId, item)
  }
  const existingByParentName = new Map<string, DecryptedCloudItem>()
  for (const item of existingItems) {
    const key = parentKey(
      item.metadata.parentId ?? null,
      item.metadata.kind,
      item.metadata.name,
    )
    if (!existingByParentName.has(key)) existingByParentName.set(key, item)
  }
  const plannedKeys = new Set<string>()

  const operations: TransferOperation[] = []
  const skippedIds: string[] = []
  const duplicateIds: string[] = []
  const alreadyTransferredIds: string[] = []
  const conflictIds: string[] = []
  const unsupportedIds: string[] = []
  const blockedIds: string[] = []

  for (const id of [...orderedFolderIds, ...orderedFileIds]) {
    const node = nodesById.get(id)!
    const destinationId = await deterministicUuid(ownerId, node.kind, node.id)
    const legacyId = await legacyMigrationId(ownerId, node.kind, node.id)

    let parentId: string | null = null
    if (node.parentId) {
      if (included.has(node.parentId)) {
        parentId = await deterministicUuid(ownerId, 'folder', node.parentId)
      } else if (existingById.has(node.parentId)) {
        parentId = node.parentId
      } else {
        blocked.add(id)
        blockedIds.push(id)
        operations.push({
          type: 'blocked',
          node,
          destinationId,
          parentId: null,
          fingerprint: '',
          contentDigest: null,
          implicit: false,
          reason: 'A required parent folder is not available in Local or Cloud.',
        })
        continue
      }
    }

    let fingerprint = ''
    let contentDigest: string | null = null
    if (blocked.has(id)) {
      // Already recorded above.
    } else if (unsupported.has(id)) {
      fingerprint = ''
    } else {
      try {
        contentDigest = node.kind === 'file' && node.avatarRole !== 'avatar-pointer'
          ? await source.contentDigest(node)
          : null
        fingerprint = await computeFingerprint(ownerId, node, contentDigest)
      } catch (error) {
        blocked.add(id)
        blockedIds.push(id)
        warnings.push(`${node.name}: ${error instanceof Error ? error.message : 'could not be read'}`)
        operations.push({
          type: 'blocked',
          node,
          destinationId,
          parentId,
          fingerprint: '',
          contentDigest: null,
          implicit: false,
          reason: 'The Local item could not be read.',
        })
        continue
      }
    }

    const existing = existingById.get(destinationId)
      ?? existingById.get(legacyId)
      ?? existingBySource.get(node.id)
    const allowLegacyId = existing?.id === legacyId && existing.id !== destinationId
    const key = parentKey(parentId, node.kind, node.name)
    if (existing && await matchesExisting(existing, node, fingerprint, ownerId, allowLegacyId)) {
      skippedIds.push(id)
      alreadyTransferredIds.push(id)
      operations.push({
        type: 'skip',
        node,
        destinationId,
        parentId,
        fingerprint,
        contentDigest,
        implicit: false,
        reason: 'Already transferred with identical content.',
      })
      continue
    }

    if (existing) {
      conflictIds.push(id)
      operations.push({
        type: 'conflict',
        node,
        destinationId,
        parentId,
        fingerprint,
        contentDigest: null,
        implicit: false,
        reason: 'A Cloud item with this source ID exists with different content; it will not be overwritten.',
      })
      continue
    }

    if (existingByParentName.has(key) || plannedKeys.has(key)) {
      if (duplicatePolicy === 'fail') {
        conflictIds.push(id)
        operations.push({
          type: 'conflict',
          node,
          destinationId,
          parentId,
          fingerprint,
          contentDigest: null,
          implicit: false,
          reason: 'A sibling item with the same name already exists in Cloud.',
        })
      } else {
        skippedIds.push(id)
        duplicateIds.push(id)
        operations.push({
          type: 'skip',
          node,
          destinationId,
          parentId,
          fingerprint,
          contentDigest: null,
          implicit: false,
          reason: 'An item with the same name and parent already exists in Cloud.',
        })
      }
      continue
    }

    if (unsupported.has(id)) {
      unsupportedIds.push(id)
      operations.push({
        type: 'unsupported',
        node,
        destinationId,
        parentId,
        fingerprint,
        contentDigest: null,
        implicit: false,
        reason: 'The Local file is not chunked or is larger than the 4 GiB Cloud limit.',
      })
      continue
    }

    if (blocked.has(id)) {
      blockedIds.push(id)
      operations.push({
        type: 'blocked',
        node,
        destinationId,
        parentId,
        fingerprint,
        contentDigest: null,
        implicit: false,
        reason: 'The Local item could not be read.',
      })
      continue
    }

    plannedKeys.add(key)
    operations.push({
      type: node.kind === 'folder' ? 'create-folder' : 'create-file',
      node,
      destinationId,
      parentId,
      fingerprint,
      contentDigest,
      implicit: false,
    })
  }

  const createOperations = operations.filter(
    (operation): operation is TransferOperation & { type: 'create-file' | 'create-folder' } =>
      operation.type === 'create-file' || operation.type === 'create-folder',
  )
  const pendingBytes = createOperations
    .filter((operation) => operation.type === 'create-file')
    .reduce((total, operation) => total + operation.node.bytes, 0)
  const selectedBytes = [...included.values()]
    .filter((node) => node.kind === 'file')
    .reduce((total, node) => total + node.bytes, 0)

  if (excludedTrashed.size > 0) {
    warnings.push(`${excludedTrashed.size} trashed item(s) were excluded.`)
  }
  if (unsupported.size > 0) {
    warnings.push(`${unsupported.size} unsupported item(s) will not be transferred.`)
  }
  if (blocked.size > 0) {
    warnings.push(`${blocked.size} selected item(s) are blocked because a parent is unavailable.`)
  }

  return {
    operations,
    selectedIds,
    includedIds: [...included.keys()],
    createOperations,
    skippedIds,
    duplicateIds,
    alreadyTransferredIds,
    conflictIds,
    unsupportedIds,
    blockedIds,
    excludedTrashedCount: excludedTrashed.size,
    selectedBytes,
    pendingBytes,
    folderCount: [...included.values()].filter((node) => node.kind === 'folder').length,
    fileCount: [...included.values()].filter((node) => node.kind === 'file').length,
    warnings,
  }
}