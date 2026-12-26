import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  MemoryZipSink,
  describeFolderZipOutcome,
  folderZipProgressPercent,
  initialFolderZipProgress,
  planFolderArchive,
  sanitizeZipSegment,
  writeFolderZip,
  zipFileNameForFolder,
  type FolderArchiveItem,
  type FolderZipProgress,
} from '../src/lib/folderArchive.ts'
import { openZip } from '../src/lib/zip.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let offset = 0; offset <= haystack.byteLength - needle.byteLength; offset += 1) {
    for (let index = 0; index < needle.byteLength; index += 1) {
      if (haystack[offset + index] !== needle[index]) continue outer
    }
    return true
  }
  return false
}

function centralNames(archive: Uint8Array): string[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  let eocd = -1
  for (let offset = archive.byteLength - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset
      break
    }
  }
  assert.ok(eocd >= 0, 'archive must contain an EOCD record')
  const total = view.getUint16(eocd + 10, true)
  const size = view.getUint32(eocd + 12, true)
  let cursor = view.getUint32(eocd + 16, true)
  assert.ok(cursor + size <= archive.byteLength)
  const names: string[] = []
  for (let index = 0; index < total; index += 1) {
    assert.equal(view.getUint32(cursor, true), 0x02014b50)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    names.push(decoder.decode(archive.subarray(cursor + 46, cursor + 46 + nameLength)))
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return names
}

test('folder planner preserves nested hierarchy, empty folders, and Unicode names while excluding trash', () => {
  const items: FolderArchiveItem[] = [
    { id: 'root', kind: 'folder', name: 'নথিপত্র', modified: '2026-12-01T00:00:00.000Z' },
    { id: 'empty', kind: 'folder', name: 'Empty folder', parentId: 'root' },
    { id: 'sub', kind: 'folder', name: 'কাগজপত্র', parentId: 'root' },
    { id: 'nested', kind: 'folder', name: 'Nested', parentId: 'sub' },
    { id: 'file-a', kind: 'file', name: 'a.txt', parentId: 'root', size: 1 },
    { id: 'file-b', kind: 'file', name: 'জন্ম নিবন্ধন.txt', parentId: 'sub', size: 12 },
    { id: 'file-c', kind: 'file', name: 'deep.bin', parentId: 'nested', size: 2048 },
    { id: 'trash-file', kind: 'file', name: 'deleted.txt', parentId: 'root', trashed: true },
    { id: 'trash-folder', kind: 'folder', name: 'Deleted folder', parentId: 'root', trashed: true },
    { id: 'trash-child', kind: 'file', name: 'hidden.txt', parentId: 'trash-folder' },
    { id: 'pending', kind: 'file', name: 'pending.txt', parentId: 'root', unavailable: 'Deletion pending' },
    { id: 'detached', kind: 'file', name: 'detached.txt', size: 1 },
    { id: 'outside-trash', kind: 'file', name: 'outside.txt', trashed: true },
  ]
  const plan = planFolderArchive(items, 'root')
  assert.equal(plan.rootName, 'নথিপত্র')
  assert.equal(plan.fileCount, 3)
  assert.equal(plan.folderCount, 4)
  assert.equal(plan.totalBytes, 2061)
  assert.equal(plan.excludedTrashed, 2)
  assert.deepEqual(plan.skipped, [
    { itemId: 'pending', name: 'pending.txt', reason: 'Deletion pending' },
  ])
  assert.deepEqual(plan.entries.map((entry) => `${entry.kind}:${entry.path}`), [
    'folder:নথিপত্র',
    'folder:নথিপত্র/Empty folder',
    'folder:নথিপত্র/কাগজপত্র',
    'folder:নথিপত্র/কাগজপত্র/Nested',
    'file:নথিপত্র/কাগজপত্র/Nested/deep.bin',
    'file:নথিপত্র/কাগজপত্র/জন্ম নিবন্ধন.txt',
    'file:নথিপত্র/a.txt',
  ])
  assert.equal(plan.entries.some((entry) => entry.path.includes('deleted')), false)
  assert.equal(plan.entries.some((entry) => entry.path.includes('detached')), false)

  assert.throws(() => planFolderArchive(items, 'missing'), /no longer available/)
  assert.throws(() => planFolderArchive(items, 'trash-folder'), /no longer available/)
  assert.throws(() => planFolderArchive(items, 'file-a'), /no longer available/)
  assert.equal(sanitizeZipSegment('../evil', 'File'), '.._evil')
  assert.equal(sanitizeZipSegment('a\\b/c', 'File'), 'a_b_c')
  assert.equal(sanitizeZipSegment('..', 'Folder'), 'Folder')
  assert.equal(sanitizeZipSegment('  ', 'File'), 'File')
})

test('folder ZIP coordinator streams nested files, progress, and handles partial failures without corrupt entries', async () => {
  const data = new Map<string, Uint8Array>([
    ['a', bytes('alpha')],
    ['b', bytes('জন্ম সনদ')],
    ['big', concatBytes([bytes('first-chunk-'), bytes('second-chunk-'), bytes('third-chunk')])],
    ['zero', new Uint8Array(0)],
    ['good-2', bytes('still here')],
  ])
  const items: FolderArchiveItem[] = [
    { id: 'root', kind: 'folder', name: 'Documents' },
    { id: 'empty', kind: 'folder', name: 'Empty', parentId: 'root' },
    { id: 'sub', kind: 'folder', name: 'কাগজপত্র', parentId: 'root' },
    { id: 'nested', kind: 'folder', name: 'Nested', parentId: 'sub' },
    { id: 'a', kind: 'file', name: 'a.txt', parentId: 'root', size: data.get('a')!.byteLength },
    { id: 'b', kind: 'file', name: 'জন্ম নিবন্ধন.txt', parentId: 'sub', size: data.get('b')!.byteLength },
    { id: 'big', kind: 'file', name: 'big.bin', parentId: 'nested', size: data.get('big')!.byteLength },
    { id: 'zero', kind: 'file', name: 'empty.txt', parentId: 'root', size: 0 },
    { id: 'corrupt', kind: 'file', name: 'corrupt.bin', parentId: 'root', size: 100 },
    { id: 'good-2', kind: 'file', name: 'good-2.txt', parentId: 'root', size: data.get('good-2')!.byteLength },
    { id: 'pending', kind: 'file', name: 'pending.txt', parentId: 'root', unavailable: 'Deletion pending' },
    { id: 'trash', kind: 'file', name: 'trash.txt', parentId: 'root', trashed: true },
  ]
  const progress: FolderZipProgress[] = []
  const sink = new MemoryZipSink()
  const result = await writeFolderZip({
    items,
    rootId: 'root',
    sink,
    now: () => new Date('2026-12-26T12:00:00Z'),
    onProgress: (value) => progress.push(value),
    openFile: async (entry) => {
      if (entry.itemId === 'corrupt') {
        return (async function* () {
          yield bytes('PARTIAL-CORRUPT-DATA')
          throw new Error('authenticated chunk failed')
        })()
      }
      const value = data.get(entry.itemId)
      if (!value) throw new Error('encrypted record is missing')
      return (async function* () {
        for (let offset = 0; offset < value.byteLength; offset += 8) {
          yield value.subarray(offset, Math.min(offset + 8, value.byteLength))
        }
      })()
    },
  })

  assert.equal(result.finalized, true)
  assert.equal(result.foldersWritten, 4)
  assert.equal(result.filesWritten, 5)
  assert.equal(result.filesTotal, 6)
  assert.equal(result.fileBytesWritten, 5 + data.get('b')!.byteLength + data.get('big')!.byteLength + data.get('good-2')!.byteLength)
  assert.equal(result.archiveBytes, sink.size)
  assert.deepEqual(result.failed, [{
    itemId: 'corrupt',
    path: 'Documents/corrupt.bin',
    reason: 'authenticated chunk failed',
  }])
  assert.deepEqual(result.skipped, [{
    itemId: 'pending',
    name: 'pending.txt',
    reason: 'Deletion pending',
  }])
  assert.equal(result.excludedTrashed, 1)
  assert.ok(progress.length > 0)
  const last = progress[progress.length - 1]
  assert.equal(last.filesDone, 6)
  assert.equal(last.filesTotal, 6)
  assert.equal(last.bytesDone, result.fileBytesWritten)
  assert.equal(last.bytesTotal, result.bytesTotal)

  const archiveBytes = sink.toUint8Array()
  assert.equal(contains(archiveBytes, bytes('PARTIAL-CORRUPT-DATA')), false)
  const names = centralNames(archiveBytes)
  assert.ok(names.includes('Documents/'))
  assert.ok(names.includes('Documents/Empty/'))
  assert.ok(names.includes('Documents/কাগজপত্র/'))
  assert.ok(names.includes('Documents/কাগজপত্র/Nested/'))
  assert.equal(names.some((name) => name.includes('corrupt')), false)
  assert.equal(names.some((name) => name.includes('pending')), false)
  assert.equal(names.some((name) => name.includes('trash')), false)

  const archive = await openZip(archiveBytes)
  assert.deepEqual([...archive.names].sort(), [
    'Documents/a.txt',
    'Documents/empty.txt',
    'Documents/good-2.txt',
    'Documents/কাগজপত্র/Nested/big.bin',
    'Documents/কাগজপত্র/জন্ম নিবন্ধন.txt',
  ].sort())
  assert.equal(await archive.readText('Documents/a.txt'), 'alpha')
  assert.equal(await archive.readText('Documents/কাগজপত্র/জন্ম নিবন্ধন.txt'), 'জন্ম সনদ')
  assert.deepEqual(await archive.read('Documents/কাগজপত্র/Nested/big.bin'), data.get('big'))
  assert.equal(await archive.readText('Documents/good-2.txt'), 'still here')
  assert.equal((await archive.read('Documents/empty.txt')).byteLength, 0)
})

test('folder ZIP coordinator can discard an archive when every file fails or rollback is unsupported', async () => {
  const items: FolderArchiveItem[] = [
    { id: 'root', kind: 'folder', name: 'Root' },
    { id: 'one', kind: 'file', name: 'one.bin', parentId: 'root', size: 10 },
    { id: 'two', kind: 'file', name: 'two.bin', parentId: 'root', size: 10 },
  ]
  const sink = new MemoryZipSink()
  const result = await writeFolderZip({
    items,
    rootId: 'root',
    sink,
    shouldFinalize: (summary) => summary.failed.length === 0 || summary.filesWritten > 0,
    openFile: () => (async function* () {
      yield bytes('short')
      throw new Error('missing encrypted chunk')
    })(),
  })
  assert.equal(result.finalized, false)
  assert.equal(result.filesWritten, 0)
  assert.equal(result.failed.length, 2)
  const raw = sink.toUint8Array()
  assert.equal(contains(raw, bytes('PK\x05\x06')), false)

  const noTruncate: { write(chunk: Uint8Array): Promise<void> } = {
    async write() {},
  }
  await assert.rejects(
    () => writeFolderZip({
      items: items.slice(0, 2),
      rootId: 'root',
      sink: noTruncate,
      openFile: () => (async function* () {
        yield bytes('partial')
        throw new Error('corrupt source')
      })(),
    }),
    /Could not discard the failed ZIP entry/,
  )
})

test('folder ZIP coordinator stops on cancellation and does not touch later files', async () => {
  const items: FolderArchiveItem[] = [
    { id: 'root', kind: 'folder', name: 'Root' },
    { id: 'one', kind: 'file', name: 'one.txt', parentId: 'root', size: 100 },
    { id: 'two', kind: 'file', name: 'two.txt', parentId: 'root', size: 100 },
  ]
  const sink = new MemoryZipSink()
  const controller = new AbortController()
  let opened = 0
  await assert.rejects(
    () => writeFolderZip({
      items,
      rootId: 'root',
      sink,
      signal: controller.signal,
      openFile: (entry) => {
        opened += 1
        if (entry.itemId === 'two') return [bytes('SHOULD-NOT-BE-WRITTEN')]
        return (async function* () {
          yield bytes('FIRST-CHUNK')
          controller.abort()
          yield bytes('SECOND-CHUNK')
        })()
      },
    }),
    (cause: unknown) => cause instanceof Error && cause.name === 'AbortError',
  )
  assert.equal(opened, 1)
  const raw = sink.toUint8Array()
  assert.equal(contains(raw, bytes('FIRST-CHUNK')), true)
  assert.equal(contains(raw, bytes('SECOND-CHUNK')), false)
  assert.equal(contains(raw, bytes('SHOULD-NOT-BE-WRITTEN')), false)
})

test('folder planner skips unavailable folders with their descendants and sanitizes unsafe paths', () => {
  const items: FolderArchiveItem[] = [
    { id: 'root', kind: 'folder', name: '..' },
    { id: 'pending', kind: 'folder', name: 'Pending', parentId: 'root', unavailable: 'Deletion pending' },
    { id: 'hidden', kind: 'file', name: 'hidden.txt', parentId: 'pending', size: 10 },
    { id: 'escape', kind: 'file', name: '../evil\\name.txt', parentId: 'root', size: 4 },
    { id: 'control', kind: 'file', name: 'bad\u0000\u001f\u007fname.txt', parentId: 'root', size: 2 },
  ]
  const plan = planFolderArchive(items, 'root')
  assert.equal(plan.rootName, 'Folder')
  assert.deepEqual(plan.entries.map((entry) => entry.path), [
    'Folder',
    'Folder/.._evil_name.txt',
    'Folder/badname.txt',
  ])
  assert.deepEqual(plan.skipped, [
    { itemId: 'pending', name: 'Pending', reason: 'Deletion pending' },
  ])
  assert.equal(plan.excludedTrashed, 0)
  assert.equal(zipFileNameForFolder('Documents'), 'Documents.zip')
  assert.equal(zipFileNameForFolder('Saved.ZIP'), 'Saved.ZIP')
  assert.equal(zipFileNameForFolder('..'), 'Folder.zip')

  const initial = initialFolderZipProgress(plan)
  assert.equal(initial.folderName, 'Folder')
  assert.equal(initial.filesTotal, 2)
  assert.equal(initial.bytesTotal, 6)
  assert.equal(initial.currentPath, 'Folder')
  assert.equal(folderZipProgressPercent(initial), 0)
  assert.equal(folderZipProgressPercent({ ...initial, bytesDone: 3 }), 50)
  assert.equal(folderZipProgressPercent({ ...initial, bytesDone: 6 }), 100)
  assert.equal(folderZipProgressPercent({ ...initial, bytesTotal: 0, filesDone: 1, filesTotal: 2 }), 50)
  assert.equal(folderZipProgressPercent({ ...initial, filesTotal: 0, bytesTotal: 0 }), 0)

  const failed = describeFolderZipOutcome({
    folderName: 'Folder',
    foldersTotal: 1,
    filesTotal: 2,
    bytesTotal: 6,
    foldersWritten: 1,
    filesWritten: 1,
    fileBytesWritten: 2,
    archiveBytes: 300,
    finalized: true,
    failed: [{ itemId: 'a', path: 'Folder/a.txt', reason: 'corrupt' }],
    skipped: [{ itemId: 'b', name: 'b.txt', reason: 'Deletion pending' }],
    excludedTrashed: 2,
  })
  assert.equal(failed.partial, true)
  assert.match(failed.message, /Downloaded 1 of 2 files from "Folder" as ZIP/)
  assert.match(failed.message, /1 failed: Folder\/a\.txt \(corrupt\)/)
  assert.match(failed.message, /1 skipped: b\.txt \(Deletion pending\)/)
  assert.match(failed.message, /2 trashed items excluded/)

  const complete = describeFolderZipOutcome({
    folderName: 'Folder',
    foldersTotal: 1,
    filesTotal: 2,
    bytesTotal: 6,
    foldersWritten: 1,
    filesWritten: 2,
    fileBytesWritten: 6,
    archiveBytes: 400,
    finalized: true,
    failed: [],
    skipped: [],
    excludedTrashed: 0,
  })
  assert.equal(complete.partial, false)
  assert.equal(complete.message, 'Downloaded 2 of 2 files from "Folder" as ZIP.')

  const discarded = describeFolderZipOutcome({
    folderName: 'Folder',
    foldersTotal: 1,
    filesTotal: 1,
    bytesTotal: 5,
    foldersWritten: 1,
    filesWritten: 0,
    fileBytesWritten: 0,
    archiveBytes: 120,
    finalized: false,
    failed: [{ itemId: 'x', path: 'Folder/x.bin', reason: 'missing chunk' }],
    skipped: [],
    excludedTrashed: 0,
  })
  assert.equal(discarded.partial, true)
  assert.match(discarded.message, /No files from "Folder" could be downloaded, so the ZIP was not saved/)
})
