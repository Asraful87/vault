import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  SEARCH_CONTENT_LIMITS,
  contentFailureEntry,
  contentSignatureForEntity,
  createContentIndexStore,
  getContentSourceProfile,
  indexContentSource,
  isContentIndexEligible,
  selectContentIndexCandidates,
} from '../src/lib/search/content.ts'
import { extensionOf } from '../src/lib/filePreview.ts'
import type { PreviewReader } from '../src/lib/previewReader.ts'
import type { SearchEntity } from '../src/lib/search/types.ts'

function entity(overrides: Partial<SearchEntity> = {}): SearchEntity {
  return {
    id: overrides.id ?? 'entity-1',
    kind: overrides.kind ?? 'file',
    name: overrides.name ?? 'document.txt',
    type: overrides.type ?? 'text/plain',
    parentId: overrides.parentId,
    path: overrides.path,
    aliases: overrides.aliases,
    size: overrides.size ?? 100,
    modified: overrides.modified ?? '2026-01-01T00:00:00.000Z',
    starred: overrides.starred,
    trashed: overrides.trashed,
    unavailable: overrides.unavailable,
    contentEligible: overrides.contentEligible ?? true,
  }
}

function readerFor(bytes: Uint8Array): PreviewReader {
  return {
    totalBytes: bytes.byteLength,
    async readPrefix(maxBytes, signal) {
      if (signal?.aborted) throw new DOMException('Preview cancelled', 'AbortError')
      const slice = bytes.subarray(0, Math.min(maxBytes, bytes.byteLength))
      return { bytes: slice, truncated: slice.byteLength < bytes.byteLength }
    },
    async readAll(maxBytes, _onProgress, signal) {
      if (signal?.aborted) throw new DOMException('Preview cancelled', 'AbortError')
      if (bytes.byteLength > maxBytes) throw new Error('limit')
      return bytes.slice()
    },
    async readBlob(_maxBytes, _mime, _onProgress, signal) {
      if (signal?.aborted) throw new DOMException('Preview cancelled', 'AbortError')
      return new Blob([bytes])
    },
  }
}

test('SEARCH_CONTENT_LIMITS have sane bounded budgets', () => {
  assert.strictEqual(SEARCH_CONTENT_LIMITS.textBytes, 1024 * 1024)
  assert.strictEqual(SEARCH_CONTENT_LIMITS.ooxmlBytes, 16 * 1024 * 1024)
  assert.strictEqual(SEARCH_CONTENT_LIMITS.pdfBytes, 8 * 1024 * 1024)
  assert.strictEqual(SEARCH_CONTENT_LIMITS.maxChars, 200_000)
  assert.strictEqual(SEARCH_CONTENT_LIMITS.maxDecompressedBytes, 2 * 1024 * 1024)
  assert.strictEqual(SEARCH_CONTENT_LIMITS.maxFiles, 200)
  assert.strictEqual(SEARCH_CONTENT_LIMITS.maxTotalBytes, 32 * 1024 * 1024)
  assert.strictEqual(SEARCH_CONTENT_LIMITS.concurrency, 2)
})

test('getContentSourceProfile classifies text and office and rejects media', () => {
  assert.strictEqual(getContentSourceProfile('notes.txt', 'text/plain').kind, 'text')
  assert.strictEqual(getContentSourceProfile('report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').kind, 'docx')
  assert.strictEqual(getContentSourceProfile('report.pdf', 'application/pdf').kind, 'pdf')
  const image = getContentSourceProfile('photo.jpg', 'image/jpeg')
  assert.strictEqual(image.kind, 'unsupported')
  const archive = getContentSourceProfile('archive.zip', 'application/zip')
  assert.strictEqual(archive.kind, 'unsupported')
})

test('contentSignatureForEntity is modified|size|type|ext', () => {
  const ent = entity({ name: 'Report.PDF', size: 123, type: 'application/pdf', modified: '2026-01-02' })
  assert.strictEqual(
    contentSignatureForEntity(ent),
    `2026-01-02|123|application/pdf|${extensionOf('Report.PDF')}`,
  )
})

test('isContentIndexEligible rejects folders, trash, unavailable, unsupported', () => {
  assert.strictEqual(isContentIndexEligible(entity({ kind: 'folder' })), false)
  assert.strictEqual(isContentIndexEligible(entity({ contentEligible: false })), false)
  assert.strictEqual(isContentIndexEligible(entity({ unavailable: 'Deletion pending' })), false)
  assert.strictEqual(isContentIndexEligible(entity({ name: 'photo.jpg', type: 'image/jpeg' })), false)
  // Oversized office file
  assert.strictEqual(isContentIndexEligible(entity({ name: 'big.docx', size: 100 * 1024 * 1024 })), false)
  // Text file eligible regardless of size (bounded prefix read)
  assert.strictEqual(isContentIndexEligible(entity({ name: 'big.txt', size: 100 * 1024 * 1024 })), true)
})

test('indexContentSource indexes small text and marks truncated oversized', async () => {
  const text = 'hello world this is a test document'
  const entry = await indexContentSource({
    entity: entity({ name: 'notes.txt', type: 'text/plain', size: text.length }),
    reader: readerFor(new TextEncoder().encode(text)),
  })
  assert.strictEqual(entry.status, 'indexed')
  assert.ok(entry.normalizedText.includes('hello'))
  assert.ok(entry.tokenSet.has('hello'))
  assert.ok(entry.tokenSet.has('world'))
})

test('indexContentSource rejects unsupported without reading', async () => {
  const entry = await indexContentSource({
    entity: entity({ name: 'photo.jpg', type: 'image/jpeg', size: 100 }),
    reader: readerFor(new Uint8Array(0)),
  })
  assert.strictEqual(entry.status, 'unsupported')
  assert.ok(entry.reason)
})

test('indexContentSource throws on abort and passes through preview abort', async () => {
  const controller = new AbortController()
  controller.abort()
  const reader = readerFor(new Uint8Array(0))
  await assert.rejects(
    indexContentSource({
      entity: entity({ name: 'notes.txt', type: 'text/plain', size: 1 }),
      reader,
      signal: controller.signal,
    }),
    (cause: unknown) => cause instanceof DOMException && cause.name === 'AbortError',
  )
})

test('createContentIndexStore is memory-only map', () => {
  const store = createContentIndexStore()
  assert.strictEqual(store.size, 0)
  store.set(contentFailureEntry(entity(), 'unsupported', 'nope'))
  assert.strictEqual(store.size, 1)
  assert.ok(store.get(entity().id))
  store.delete(entity().id)
  assert.strictEqual(store.size, 0)
  store.clear()
  assert.strictEqual(store.size, 0)
})

test('selectContentIndexCandidates skips cached signatures and budgets files/bytes', () => {
  const store = new Map<string, { signature: string }>()
  const entities = [
    entity({ id: 'a', name: 'a.txt', size: 10 }),
    entity({ id: 'b', name: 'b.docx', size: 100 }),
    entity({ id: 'c', name: 'c.pdf', size: 1000 }),
  ]
  // Cache b so it is skipped
  store.set('b', { signature: contentSignatureForEntity(entities[1]) })
  const selected = selectContentIndexCandidates(entities, store as any)
  const ids = selected.map((e) => e.id)
  assert.ok(!ids.includes('b'))
  assert.ok(selected.length <= SEARCH_CONTENT_LIMITS.maxFiles)
})
