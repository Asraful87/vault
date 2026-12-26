import {
  TRANSFER_MAX_BYTES,
  type TransferNode,
  type TransferPlan,
  type TransferRunResult,
} from './transferTypes.ts'

export interface TransferTreeNode {
  node: TransferNode
  depth: number
  children: TransferTreeNode[]
}

export interface TransferSummary {
  selectedCount: number
  includedCount: number
  folderCount: number
  fileCount: number
  totalBytes: number
  pendingBytes: number
  createCount: number
  skipCount: number
  duplicateCount: number
  alreadyTransferredCount: number
  conflictCount: number
  unsupportedCount: number
  blockedCount: number
  excludedTrashedCount: number
  warnings: string[]
  unsupportedItems: Array<{ id: string; name: string; reason: string }>
  blockedItems: Array<{ id: string; name: string; reason: string }>
  conflictItems: Array<{ id: string; name: string; reason: string }>
  duplicateItems: Array<{ id: string; name: string; reason: string }>
}

export interface AvatarPair {
  avatar: TransferNode
  pointer: TransferNode | null
  status: 'paired' | 'no-pointer' | 'no-avatar'
}

export function buildTransferTree(
  nodes: readonly TransferNode[],
  parentId: string | null = null,
  depth = 0,
): TransferTreeNode[] {
  const children = nodes.filter((node) => node.parentId === parentId)
  return children.map((node) => ({
    node,
    depth,
    children: buildTransferTree(nodes, node.id, depth + 1),
  }))
}

export function collectDescendantIds(
  nodes: readonly TransferNode[],
  id: string,
  result: Set<string> = new Set<string>(),
): Set<string> {
  result.add(id)
  for (const node of nodes) {
    if (node.parentId === id) collectDescendantIds(nodes, node.id, result)
  }
  return result
}

export function collectAncestorIds(
  nodes: readonly TransferNode[],
  ids: readonly string[],
): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const result = new Set<string>(ids)
  for (const id of ids) {
    let cursor = byId.get(id)?.parentId
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      if (byId.has(cursor)) result.add(cursor)
      cursor = byId.get(cursor)?.parentId
    }
  }
  return [...result]
}

export function toggleNodeSelection(
  nodes: readonly TransferNode[],
  selection: ReadonlySet<string>,
  id: string,
): Set<string> {
  const next = new Set(selection)
  const node = nodes.find((entry) => entry.id === id)
  if (!node) return next
  const descendants = collectDescendantIds(nodes, id)
  const selectable = [...descendants].filter((entryId) => {
    const candidate = nodes.find((node) => node.id === entryId)
    return candidate !== undefined && !candidate.trashed
  })
  const allSelected = selectable.length > 0 && selectable.every((entryId) => next.has(entryId))
  if (allSelected) {
    for (const entryId of selectable) next.delete(entryId)
    next.delete(id)
  } else {
    for (const entryId of selectable) next.add(entryId)
    next.add(id)
  }
  return next
}

export function selectAllNodes(
  nodes: readonly TransferNode[],
  options: { includeAvatars?: boolean } = {},
): Set<string> {
  const result = new Set<string>()
  for (const node of nodes) {
    if (node.trashed) continue
    if (node.avatarRole && !options.includeAvatars) continue
    result.add(node.id)
  }
  return result
}

export function buildAvatarPairs(nodes: readonly TransferNode[]): AvatarPair[] {
  const avatars = nodes.filter((node) => node.avatarRole === 'avatar' && !node.trashed)
  const pointers = nodes.filter((node) => node.avatarRole === 'avatar-pointer' && !node.trashed)
  const pairs: AvatarPair[] = []
  const usedPointers = new Set<string>()
  for (const avatar of avatars) {
    const pointer = pointers.find((entry) => entry.activeId === avatar.id && !usedPointers.has(entry.id))
    if (pointer) usedPointers.add(pointer.id)
    pairs.push({
      avatar,
      pointer: pointer ?? null,
      status: pointer ? 'paired' : 'no-pointer',
    })
  }
  for (const pointer of pointers) {
    if (usedPointers.has(pointer.id)) continue
    const avatar = avatars.find((entry) => entry.id === pointer.activeId)
    pairs.push({
      avatar: avatar ?? pointers[0]!,
      pointer,
      status: avatar ? 'paired' : 'no-avatar',
    })
  }
  return pairs
}

export function isTransferableFile(node: TransferNode): boolean {
  return node.kind === 'file' && node.chunked && node.bytes <= TRANSFER_MAX_BYTES
}

export function partitionNodes(
  nodes: readonly TransferNode[],
): { ordinary: TransferNode[]; avatars: TransferNode[]; pointers: TransferNode[] } {
  const ordinary: TransferNode[] = []
  const avatars: TransferNode[] = []
  const pointers: TransferNode[] = []
  for (const node of nodes) {
    if (node.avatarRole === 'avatar') avatars.push(node)
    else if (node.avatarRole === 'avatar-pointer') pointers.push(node)
    else ordinary.push(node)
  }
  return { ordinary, avatars, pointers }
}

export function summarizePlan(plan: TransferPlan): TransferSummary {
  const unsupportedItems = plan.operations
    .filter((operation) => operation.type === 'unsupported')
    .map((operation) => ({ id: operation.node.id, name: operation.node.name, reason: operation.reason ?? 'Unsupported' }))
  const blockedItems = plan.operations
    .filter((operation) => operation.type === 'blocked')
    .map((operation) => ({ id: operation.node.id, name: operation.node.name, reason: operation.reason ?? 'Blocked' }))
  const conflictItems = plan.operations
    .filter((operation) => operation.type === 'conflict')
    .map((operation) => ({ id: operation.node.id, name: operation.node.name, reason: operation.reason ?? 'Conflict' }))
  const duplicateItems = plan.operations
    .filter((operation) => operation.type === 'skip' && operation.reason?.includes('same name'))
    .map((operation) => ({ id: operation.node.id, name: operation.node.name, reason: operation.reason ?? 'Duplicate' }))
  return {
    selectedCount: plan.includedIds.length,
    includedCount: plan.includedIds.length,
    folderCount: plan.folderCount,
    fileCount: plan.fileCount,
    totalBytes: plan.selectedBytes,
    pendingBytes: plan.pendingBytes,
    createCount: plan.createOperations.length,
    skipCount: plan.skippedIds.length,
    duplicateCount: plan.duplicateIds.length,
    alreadyTransferredCount: plan.alreadyTransferredIds.length,
    conflictCount: plan.conflictIds.length,
    unsupportedCount: plan.unsupportedIds.length,
    blockedCount: plan.blockedIds.length,
    excludedTrashedCount: plan.excludedTrashedCount,
    warnings: plan.warnings,
    unsupportedItems,
    blockedItems,
    conflictItems,
    duplicateItems,
  }
}

export function buildRetrySelection(result: TransferRunResult, nodes: readonly TransferNode[]): string[] {
  const byDestination = new Map(result.plan.operations.map((operation) => [operation.destinationId, operation]))
  const failedNodeIds = new Set<string>()
  for (const failure of result.failures) {
    const operation = byDestination.get(failure.id)
    if (operation) failedNodeIds.add(operation.node.id)
  }
  for (const id of result.blockedIds) {
    const operation = result.plan.operations.find((entry) => entry.destinationId === id)
    if (operation) failedNodeIds.add(operation.node.id)
  }
  const selected = [...failedNodeIds]
  return collectAncestorIds(nodes, selected)
}
