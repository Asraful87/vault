import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { buildTransferTree, toggleNodeSelection, collectAncestorIds, buildAvatarPairs, summarizePlan, buildRetrySelection, partitionNodes, selectAllNodes } from '../src/lib/transferPanel.ts'
import { buildTransferPlan } from '../src/lib/transferPlanner.ts'

// Build a minimal TransferNode factory locally.
function node(overrides: { id: string; kind?: 'file' | 'folder'; name?: string; parentId?: string | null; bytes?: number; trashed?: boolean; avatarRole?: 'avatar' | 'avatar-pointer' | null; activeId?: string | null; chunked?: boolean }): any {
  const kind = overrides.kind ?? 'file'
  return {
    id: overrides.id,
    kind,
    name: overrides.name ?? (kind === 'folder' ? 'Folder' : 'file.bin'),
    parentId: overrides.parentId ?? null,
    bytes: overrides.bytes ?? (kind === 'folder' ? 0 : 10),
    type: kind === 'folder' ? '' : 'application/octet-stream',
    modified: '2026-01-01T00:00:00.000Z',
    keywords: [],
    starred: false,
    trashed: overrides.trashed ?? false,
    avatarRole: overrides.avatarRole ?? null,
    activeId: overrides.activeId ?? null,
    chunked: overrides.chunked ?? (kind === 'folder' ? false : true),
    chunkCount: 1,
    chunkSize: 4 * 1024 * 1024,
    dataLength: overrides.bytes ?? 0,
  }
}

const OWNER = 'owner-123'

test('buildTransferTree nests children by parentId', () => {
  const nodes = [node({ id: 'root', kind: 'folder', name: 'Root' }), node({ id: 'child', kind: 'folder', name: 'Child', parentId: 'root' }), node({ id: 'file', parentId: 'child', bytes: 5 })]
  const tree = buildTransferTree(nodes)
  assert.equal(tree.length, 1)
  assert.equal(tree[0]!.node.id, 'root')
  assert.equal(tree[0]!.children.length, 1)
  assert.equal(tree[0]!.children[0]!.node.id, 'child')
  assert.equal(tree[0]!.children[0]!.children[0]!.node.id, 'file')
})

test('toggleNodeSelection selects and clears folders with their descendants', () => {
  const nodes = [node({ id: 'root', kind: 'folder' }), node({ id: 'a', parentId: 'root' }), node({ id: 'b', parentId: 'root' })]
  const first = toggleNodeSelection(nodes, new Set(), 'root')
  assert.deepEqual([...first].sort(), ['a', 'b', 'root'])
  const second = toggleNodeSelection(nodes, first, 'root')
  assert.equal(second.size, 0)
})

test('collectAncestorIds includes parents of selected nodes', () => {
  const nodes = [node({ id: 'root', kind: 'folder' }), node({ id: 'child', kind: 'folder', parentId: 'root' }), node({ id: 'file', parentId: 'child' })]
  const result = collectAncestorIds(nodes, ['file'])
  assert.ok(result.includes('file'))
  assert.ok(result.includes('child'))
  assert.ok(result.includes('root'))
})

test('buildAvatarPairs pairs avatars with pointers and flags unpaired records', () => {
  const nodes = [
    node({ id: 'avatar-1', avatarRole: 'avatar' }),
    node({ id: 'pointer-1', avatarRole: 'avatar-pointer', activeId: 'avatar-1' }),
    node({ id: 'orphan-avatar', avatarRole: 'avatar' }),
    node({ id: 'orphan-pointer', avatarRole: 'avatar-pointer', activeId: 'missing' }),
  ]
  const pairs = buildAvatarPairs(nodes)
  const paired = pairs.find((pair) => pair.avatar.id === 'avatar-1')!
  assert.equal(paired.status, 'paired')
  assert.equal(paired.pointer?.id, 'pointer-1')
  const unpairedAvatar = pairs.find((pair) => pair.avatar.id === 'orphan-avatar')!
  assert.equal(unpairedAvatar.status, 'no-pointer')
  const unpairedPointer = pairs.find((pair) => pair.pointer?.id === 'orphan-pointer')!
  assert.equal(unpairedPointer.status, 'no-avatar')
})

test('partitionNodes separates avatars and pointers from ordinary items', () => {
  const nodes = [node({ id: 'a' }), node({ id: 'av', avatarRole: 'avatar' }), node({ id: 'ptr', avatarRole: 'avatar-pointer', activeId: 'av' })]
  const partitioned = partitionNodes(nodes)
  assert.equal(partitioned.ordinary.length, 1)
  assert.equal(partitioned.avatars.length, 1)
  assert.equal(partitioned.pointers.length, 1)
})

test('selectAllNodes selects every non-trashed node', () => {
  const nodes = [node({ id: 'a' }), node({ id: 'b', trashed: true }), node({ id: 'c' })]
  const selected = selectAllNodes(nodes)
  assert.equal(selected.has('a'), true)
  assert.equal(selected.has('b'), false)
  assert.equal(selected.has('c'), true)
})

test('summarizePlan reports counts from a plan', async () => {
  const source = {
    listNodes: () => [node({ id: 'd', kind: 'folder', name: 'Docs' }), node({ id: 'f', name: 'f.txt', parentId: 'd', bytes: 100 })],
    async fingerprint(target: any) { return 'fp-' + target.id },
    async contentDigest(target: any) { return 'digest-' + target.id },
  }
  const plan = await buildTransferPlan(source as any, [], { selectedIds: ['d', 'f'], ownerId: OWNER })
  const summary = summarizePlan(plan)
  assert.equal(summary.folderCount, 1)
  assert.equal(summary.fileCount, 1)
  assert.equal(summary.pendingBytes, 100)
  assert.equal(summary.createCount, 2)
})

test('buildRetrySelection maps failures back to local ids with ancestors', async () => {
  // Build a minimal fake result by running an engine transfer? Instead, construct via plan operations.
  const source = {
    listNodes: () => [node({ id: 'root', kind: 'folder', name: 'Root' }), node({ id: 'bad', name: 'bad.txt', parentId: 'root', bytes: 10 })],
    async fingerprint(target: any) { return 'fp-' + target.id },
    async contentDigest(target: any) { return 'digest-' + target.id },
  }
  const plan = await buildTransferPlan(source as any, [], { selectedIds: ['root', 'bad'], ownerId: OWNER })
  const result = {
    status: 'partial' as const,
    plan,
    completedIds: [],
    skippedIds: [],
    failures: [{ id: plan.operations.find((operation) => operation.node.id === 'bad')!.destinationId, name: 'bad.txt', kind: 'file' as const, error: 'boom', code: 'verification' as const }],
    blockedIds: [],
    conflictIds: [],
    unsupportedIds: [],
    duplicateIds: [],
    alreadyTransferredIds: [],
    excludedTrashedCount: 0,
    bytesTransferred: 0,
    warnings: [],
    startedAt: 0,
    completedAt: 0,
  }
  const retry = buildRetrySelection(result, source.listNodes())
  assert.ok(retry.includes('bad'))
  assert.ok(retry.includes('root'))
})