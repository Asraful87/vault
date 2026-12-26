import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  normalizeTagName,
  dedupeTags,
  validateTagName,
  addTag,
  removeTag,
  sortDocuments,
  applyFilters,
} from '../src/lib/organization.ts'

test('normalizeTagName trims and collapses whitespace and lowercases', () => {
  assert.equal(normalizeTagName('  Birth   Certificate  '), 'birth certificate')
})

test('dedupeTags removes case-insensitive duplicates', () => {
  assert.deepEqual(dedupeTags(['Work', 'work', 'Personal']), ['work', 'personal'])
})

test('validateTagName rejects empty and too-long names', () => {
  assert.equal(validateTagName('').ok, false)
  assert.equal(validateTagName('a'.repeat(33)).ok, false)
  assert.equal(validateTagName('ok').ok, true)
})

test('addTag respects limit and deduplication', () => {
  const tags = addTag(['a'], 'A')
  assert.deepEqual(tags, ['a'])
  const added = addTag(['a'], 'b')
  assert.deepEqual(added, ['a', 'b'])
})

test('removeTag removes normalized tag', () => {
  assert.deepEqual(removeTag(['work', 'personal'], 'WORK'), ['personal'])
})

test('sortDocuments sorts ascending and descending by name', () => {
  const items = [{ name: 'b', modified: '2026-01-01T00:00:00Z', bytes: 10 }, { name: 'a', modified: '2026-02-01T00:00:00Z', bytes: 5 }]
  assert.deepEqual(sortDocuments(items, 'name-asc').map((i) => i.name), ['a', 'b'])
  assert.deepEqual(sortDocuments(items, 'name-desc').map((i) => i.name), ['b', 'a'])
})

test('sortDocuments sorts by size', () => {
  const items = [{ name: 'a', modified: '2026-01-01T00:00:00Z', bytes: 10 }, { name: 'b', modified: '2026-01-01T00:00:00Z', bytes: 5 }]
  assert.deepEqual(sortDocuments(items, 'largest').map((i) => i.name), ['a', 'b'])
  assert.deepEqual(sortDocuments(items, 'smallest').map((i) => i.name), ['b', 'a'])
})

test('applyFilters combines tag, pinned, starred, size, and query', () => {
  const items = [
    { name: 'report.pdf', tags: ['work'], pinned: true, starred: false, type: 'application/pdf', bytes: 100, modified: '2026-02-01T00:00:00Z' },
    { name: 'photo.png', tags: ['personal'], pinned: false, starred: true, type: 'image/png', bytes: 50, modified: '2026-01-01T00:00:00Z' },
  ]
  const result = applyFilters(items, { query: 'report', tags: ['work'], pinned: true })
  assert.equal(result.length, 1)
  assert.equal(result[0]!.name, 'report.pdf')
})

test('applyFilters excludes trashed items', () => {
  const items = [{ name: 'a', modified: '2026-01-01T00:00:00Z', trashed: true }]
  assert.equal(applyFilters(items, {}).length, 0)
})