import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  computeFingerprint,
  deterministicUuid,
} from '../src/lib/transferMetadata.ts'
import { buildTransferPlan } from '../src/lib/transferPlanner.ts'
import {
  TRANSFER_MAX_BYTES,
  type DecryptedCloudItem,
  type DecryptedCloudFileMetadata,
  type TransferNode,
  type TransferNodeSource,
} from '../src/lib/transferTypes.ts'

const OWNER = 'owner-123'

interface NodeOptions {
  id: string
  kind?: 'file' | 'folder'
  name?: string
  parentId?: string | null
  bytes?: number
  chunked?: boolean
  avatarRole?: TransferNode['avatarRole']
  activeId?: string | null
  trashed?: boolean
  starred?: boolean
  keywords?: string[]
  type?: string
}

function node(options: NodeOptions): TransferNode {
  const kind = options.kind ?? 'file'
  return {
    id: options.id,
    kind,
    name: options.name ?? (kind === 'folder' ? 'Folder' : 'file.bin'),
    parentId: options.parentId ?? null,
    bytes: options.bytes ?? (kind === 'folder' ? 0 : 10),
    type: options.type ?? (kind === 'folder' ? '' : 'application/octet-stream'),
    modified: '2026-01-01T00:00:00.000Z',
    keywords: options.keywords ?? [],
    starred: options.starred ?? false,
    trashed: options.trashed ?? false,
    avatarRole: options.avatarRole ?? null,
    activeId: options.activeId ?? null,
    chunked: options.chunked ?? (kind === 'folder' ? false : true),
    chunkCount: 1,
    chunkSize: 4 * 1024 * 1024,
    dataLength: options.bytes ?? 0,
  }
}

function fakeSource(nodes: TransferNode[], digests: Map<string, string>): TransferNodeSource & {
  calls: string[]
} {
  const calls: string[] = []
  return {
    calls,
    listNodes() {
      return nodes
    },
    async contentDigest(target: TransferNode) {
      calls.push(`digest:${target.id}`)
      const value = digests.get(target.id)
      if (!value) throw new Error(`No test digest for ${target.id}`)
      return value
    },
    async fingerprint(target: TransferNode) {
      const digest = target.kind === 'file' && target.avatarRole !== 'avatar-pointer'
        ? await this.contentDigest(target)
        : null
      return computeFingerprint(OWNER, target, digest)
    },
  }
}

function fileMetadata(
  overrides: Partial<DecryptedCloudFileMetadata> & { migrationSourceId: string; migrationFingerprint: string },
): DecryptedCloudFileMetadata {
  return {
    kind: 'file',
    name: 'file.bin',
    type: 'application/octet-stream',
    bytes: 10,
    modified: '2026-01-01T00:00:00.000Z',
    chunkSize: 4 * 1024 * 1024,
    chunkIvs: [],
    wrappedDek: 'AA==',
    dekIv: 'AA==',
    ...overrides,
  }
}

function cloudFile(
  id: string,
  metadata: DecryptedCloudFileMetadata,
  parentId: string | null = null,
): DecryptedCloudItem {
  return {
    id,
    itemKind: 'file',
    parentId,
    metadata: {
      ...metadata,
      parentId: parentId ?? undefined,
    },
  }
}

function cloudFolder(
  id: string,
  metadata: { name: string; parentId?: string; migrationSourceId?: string; migrationFingerprint?: string; keywords?: string[] },
  parentId: string | null = null,
): DecryptedCloudItem {
  return {
    id,
    itemKind: 'folder',
    parentId,
    metadata: {
      kind: 'folder',
      name: metadata.name,
      parentId: metadata.parentId ?? parentId ?? undefined,
      keywords: metadata.keywords,
      modified: '2026-01-01T00:00:00.000Z',
      migrationSourceId: metadata.migrationSourceId,
      migrationFingerprint: metadata.migrationFingerprint,
    },
  }
}

test('plans folders before files and uses deterministic parent IDs', async () => {
  const docs = node({ id: 'docs', kind: 'folder', name: 'Docs' })
  const a = node({ id: 'a', name: 'a.txt', parentId: 'docs', bytes: 100 })
  const b = node({ id: 'b', name: 'b.txt', parentId: 'docs', bytes: 200 })
  const source = fakeSource([docs, a, b], new Map([['a', 'digest-a'], ['b', 'digest-b']]))

  const plan = await buildTransferPlan(source, [], { selectedIds: ['docs', 'a', 'b'], ownerId: OWNER })

  assert.equal(plan.operations[0].type, 'create-folder')
  assert.equal(plan.operations[0].node.id, 'docs')
  assert.equal(plan.createOperations.length, 3)
  assert.equal(plan.folderCount, 1)
  assert.equal(plan.fileCount, 2)
  assert.equal(plan.pendingBytes, 300)
  assert.equal(plan.selectedBytes, 300)
  assert.equal(plan.excludedTrashedCount, 0)

  const folderId = await deterministicUuid(OWNER, 'folder', 'docs')
  const aOp = plan.operations.find((operation) => operation.node.id === 'a')!
  assert.equal(aOp.destinationId, await deterministicUuid(OWNER, 'file', 'a'))
  assert.equal(aOp.parentId, folderId)
  assert.equal(aOp.contentDigest, 'digest-a')
  const bOperation = plan.operations.find((operation) => operation.node.id === 'b')!
  assert.equal(bOperation.parentId, folderId)
  assert.ok(plan.operations.some((operation) => operation.type === 'create-file' && operation.node.id === 'b'))
})

test('expands folder selection and excludes trashed descendants', async () => {
  const root = node({ id: 'root', kind: 'folder', name: 'Root' })
  const child = node({ id: 'child', kind: 'folder', name: 'Child', parentId: 'root' })
  const keep = node({ id: 'keep', name: 'keep.txt', parentId: 'child', bytes: 50 })
  const gone = node({ id: 'gone', name: 'gone.txt', parentId: 'child', bytes: 999, trashed: true })
  const source = fakeSource([root, child, keep, gone], new Map([['keep', 'digest-keep']]))

  const plan = await buildTransferPlan(source, [], { selectedIds: ['root'], ownerId: OWNER })

  assert.equal(plan.excludedTrashedCount, 1)
  assert.ok(!plan.operations.some((operation) => operation.node.id === 'gone'))
  assert.equal(plan.createOperations.length, 3)
  assert.equal(plan.pendingBytes, 50)
  assert.ok(plan.warnings.some((warning) => warning.includes('1 trashed')))
  assert.ok(plan.includedIds.includes('child'))
  assert.ok(plan.includedIds.includes('keep'))
})

test('skips identical prior migrations and duplicate names by default', async () => {
  const docs = node({ id: 'docs', kind: 'folder', name: 'Docs' })
  const a = node({ id: 'a', name: 'same.txt', parentId: 'docs', bytes: 10 })
  const c = node({ id: 'c', name: 'other.txt', parentId: 'docs', bytes: 20 })
  const source = fakeSource([docs, a, c], new Map([['a', 'digest-a'], ['c', 'digest-c']]))

  const aFingerprint = await computeFingerprint(OWNER, a, 'digest-a')
  const existing = [
    cloudFile(
      await deterministicUuid(OWNER, 'file', 'a'),
      fileMetadata({
        name: 'same.txt',
        bytes: 10,
        migrationSourceId: 'a',
        migrationFingerprint: aFingerprint,
      }),
      await deterministicUuid(OWNER, 'folder', 'docs'),
    ),
    // Same destination folder/name as c, but a different source item.
    cloudFile(
      'existing-other',
      fileMetadata({
        name: 'other.txt',
        bytes: 20,
        migrationSourceId: 'someone-else',
        migrationFingerprint: 'other-fingerprint',
      }),
      await deterministicUuid(OWNER, 'folder', 'docs'),
    ),
  ]

  const plan = await buildTransferPlan(source, existing, {
    selectedIds: ['docs', 'a', 'c'],
    ownerId: OWNER,
  })

  assert.ok(plan.alreadyTransferredIds.includes('a'))
  assert.ok(plan.duplicateIds.includes('c'))
  assert.equal(plan.createOperations.length, 1) // only the folder; c is a duplicate
})

test('duplicate policy fail reports conflicts instead of skipping', async () => {
  const docs = node({ id: 'docs', kind: 'folder', name: 'Docs' })
  const c = node({ id: 'c', name: 'other.txt', parentId: 'docs', bytes: 20 })
  const source = fakeSource([docs, c], new Map([['c', 'digest-c']]))
  const existing = [
    cloudFile(
      'existing-other',
      fileMetadata({
        name: 'other.txt',
        bytes: 20,
        migrationSourceId: 'someone-else',
        migrationFingerprint: 'other-fingerprint',
      }),
      await deterministicUuid(OWNER, 'folder', 'docs'),
    ),
  ]

  const plan = await buildTransferPlan(source, existing, {
    selectedIds: ['docs', 'c'],
    ownerId: OWNER,
    duplicatePolicy: 'fail',
  })

  assert.ok(plan.conflictIds.includes('c'))
  assert.equal(plan.createOperations.length, 1)
  assert.ok(plan.operations.some((operation) =>
    operation.node.id === 'c' && operation.type === 'conflict'))
})

test('conflicts when the same source exists with different content and never overwrites', async () => {
  const docs = node({ id: 'docs', kind: 'folder', name: 'Docs' })
  const a = node({ id: 'a', name: 'same.txt', parentId: 'docs', bytes: 10 })
  const source = fakeSource([docs, a], new Map([['a', 'digest-new']]))
  const existing = [
    cloudFolder(await deterministicUuid(OWNER, 'folder', 'docs'), {
      name: 'Docs',
      migrationSourceId: 'docs',
      migrationFingerprint: await computeFingerprint(OWNER, docs, null),
    }),
    cloudFile(
      await deterministicUuid(OWNER, 'file', 'a'),
      fileMetadata({
        name: 'same.txt',
        bytes: 10,
        migrationSourceId: 'a',
        migrationFingerprint: 'old-fingerprint',
      }),
      await deterministicUuid(OWNER, 'folder', 'docs'),
    ),
  ]

  const plan = await buildTransferPlan(source, existing, { selectedIds: ['docs', 'a'], ownerId: OWNER })

  assert.ok(plan.conflictIds.includes('a'))
  assert.ok(!plan.createOperations.some((operation) => operation.node.id === 'a'))
  assert.ok(plan.operations.some((operation) =>
    operation.node.id === 'a' && operation.type === 'conflict' && /different content/i.test(operation.reason ?? '')))
})

test('marks non-chunked and oversized files unsupported without creating them', async () => {
  const docs = node({ id: 'docs', kind: 'folder', name: 'Docs' })
  const plain = node({ id: 'plain', name: 'plain.bin', parentId: 'docs', bytes: 100, chunked: false })
  const huge = node({
    id: 'huge',
    name: 'huge.bin',
    parentId: 'docs',
    bytes: TRANSFER_MAX_BYTES + 1,
  })
  const source = fakeSource([docs, plain, huge], new Map())

  const plan = await buildTransferPlan(source, [], { selectedIds: ['docs', 'plain', 'huge'], ownerId: OWNER })

  assert.equal(plan.unsupportedIds.length, 2)
  assert.ok(!plan.createOperations.some((operation) =>
    ['plain', 'huge'].includes(operation.node.id)))
  assert.ok(plan.operations.some((operation) =>
    operation.node.id === 'plain' && operation.type === 'unsupported'))
  assert.ok(plan.operations.some((operation) =>
    operation.node.id === 'huge' && operation.type === 'unsupported'))
  assert.ok(plan.warnings.some((warning) => warning.includes('2 unsupported')))
})

test('blocks an item whose parent is missing from the Local vault', async () => {
  const orphan = node({ id: 'orphan', name: 'orphan.txt', parentId: 'ghost', bytes: 5 })
  const source = fakeSource([orphan], new Map([['orphan', 'digest-orphan']]))

  const plan = await buildTransferPlan(source, [], { selectedIds: ['orphan'], ownerId: OWNER })

  assert.ok(plan.blockedIds.includes('orphan'))
  assert.equal(plan.createOperations.length, 0)
  assert.ok(plan.operations.some((operation) =>
    operation.node.id === 'orphan' && operation.type === 'blocked'))
})

test('avatar pairs travel atomically with the avatar before the pointer', async () => {
  const avatar = node({
    id: 'avatar-1',
    name: 'avatar.webp',
    bytes: 1234,
    type: 'image/png',
    avatarRole: 'avatar',
  })
  const pointer = node({
    id: 'avatar-pointer',
    name: 'avatar-pointer.json',
    bytes: 0,
    type: 'application/json',
    avatarRole: 'avatar-pointer',
    activeId: 'avatar-1',
  })
  const source = fakeSource([avatar, pointer], new Map([['avatar-1', 'digest-avatar']]))

  const plan = await buildTransferPlan(source, [], {
    selectedIds: ['avatar-pointer'],
    ownerId: OWNER,
  })

  assert.ok(plan.includedIds.includes('avatar-1'))
  const avatarOp = plan.createOperations.find((operation) => operation.node.id === 'avatar-1')!
  const pointerOp = plan.createOperations.find((operation) => operation.node.id === 'avatar-pointer')!
  const avatarIndex = plan.createOperations.indexOf(avatarOp)
  const pointerIndex = plan.createOperations.indexOf(pointerOp)
  assert.ok(avatarIndex < pointerIndex)
  assert.equal(avatarOp.contentDigest, 'digest-avatar')
  assert.ok(pointerOp.contentDigest === null)
  assert.equal(pointerOp.fingerprint, await computeFingerprint(OWNER, pointer, null))
})

test('selecting only an avatar also includes its pointer', async () => {
  const avatar = node({
    id: 'avatar-1',
    name: 'avatar.webp',
    bytes: 10,
    avatarRole: 'avatar',
  })
  const pointer = node({
    id: 'avatar-pointer',
    name: 'avatar-pointer.json',
    bytes: 0,
    avatarRole: 'avatar-pointer',
    activeId: 'avatar-1',
  })
  const source = fakeSource([avatar, pointer], new Map([['avatar-1', 'digest-avatar']]))

  const plan = await buildTransferPlan(source, [], { selectedIds: ['avatar-1'], ownerId: OWNER })

  assert.ok(plan.includedIds.includes('avatar-pointer'))
  assert.equal(plan.createOperations.length, 2)
})

test('a pointer without an avatar is blocked and never transferred', async () => {
  const pointer = node({
    id: 'avatar-pointer',
    name: 'avatar-pointer.json',
    bytes: 0,
    avatarRole: 'avatar-pointer',
    activeId: 'missing-avatar',
  })
  const source = fakeSource([pointer], new Map())

  const plan = await buildTransferPlan(source, [], { selectedIds: ['avatar-pointer'], ownerId: OWNER })

  assert.ok(plan.blockedIds.includes('avatar-pointer'))
  assert.equal(plan.createOperations.length, 0)
  assert.ok(plan.warnings.some((warning) => warning.includes('avatar pointer')))
})

test('reports selection totals while pending bytes exclude skips and duplicates', async () => {
  const docs = node({ id: 'docs', kind: 'folder', name: 'Docs' })
  const a = node({ id: 'a', name: 'a.txt', parentId: 'docs', bytes: 100 })
  const b = node({ id: 'b', name: 'b.txt', parentId: 'docs', bytes: 200 })
  const source = fakeSource([docs, a, b], new Map([['a', 'digest-a'], ['b', 'digest-b']]))
  const existing = [
    cloudFolder(await deterministicUuid(OWNER, 'folder', 'docs'), {
      name: 'Docs',
      migrationSourceId: 'docs',
      migrationFingerprint: await computeFingerprint(OWNER, docs, null),
    }),
    cloudFile(
      await deterministicUuid(OWNER, 'file', 'a'),
      fileMetadata({
        name: 'a.txt',
        bytes: 100,
        migrationSourceId: 'a',
        migrationFingerprint: await computeFingerprint(OWNER, a, 'digest-a'),
      }),
      await deterministicUuid(OWNER, 'folder', 'docs'),
    ),
  ]

  const plan = await buildTransferPlan(source, existing, {
    selectedIds: ['docs', 'a', 'b'],
    ownerId: OWNER,
  })

  assert.equal(plan.selectedBytes, 300)
  assert.equal(plan.pendingBytes, 200)
  assert.equal(plan.fileCount, 2)
  assert.equal(plan.folderCount, 1)
})