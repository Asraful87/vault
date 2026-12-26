import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createSearchIndex, type SearchEntity } from '../src/lib/search/engine.ts'
import { normalizeCustomKeywords } from '../src/lib/search/keywords.ts'
import { contentSignatureForEntity } from '../src/lib/search/content.ts'

function entity(overrides: Partial<SearchEntity> = {}): SearchEntity {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    kind: 'file',
    name: overrides.name ?? 'document',
    type: overrides.type,
    parentId: overrides.parentId,
    path: overrides.path,
    aliases: overrides.aliases,
    size: overrides.size,
    modified: overrides.modified,
    starred: overrides.starred,
    trashed: overrides.trashed,
    contentEligible: overrides.contentEligible,
    unavailable: overrides.unavailable,
  }
}

test('exact filename beats prefix matches deterministically', () => {
  const index = createSearchIndex([
    entity({ id: 'a', name: 'annual report.pdf' }),
    entity({ id: 'b', name: 'annex.pdf' }),
    entity({ id: 'c', name: 'report 2023.docx' }),
  ])
  const exact = index.search('annex')
  assert.strictEqual(exact.results.length, 1)
  assert.strictEqual(exact.results[0].entity.name, 'annex.pdf')
  // 'ann' is a prefix of both annual and annex
  const both = index.search('ann')
  assert.strictEqual(both.results.length, 2)
  assert.strictEqual(both.results[0].entity.name, 'annex.pdf')
  assert.strictEqual(both.results[1].entity.name, 'annual report.pdf')
  // Deterministic across repeated calls
  assert.deepStrictEqual(index.search('ann'), index.search('ann'))
})

test('custom aliases match but are labeled as alias not exact filename', () => {
  const index = createSearchIndex([
    entity({ id: 'a', name: 'scan.pdf', aliases: normalizeCustomKeywords(['ন identification']) }),
    entity({ id: 'b', name: 'identification card.pdf' }),
  ])
  const response = index.search('identification')
  const exactName = response.results.find((result) => result.entity.name === 'identification card.pdf')
  const aliasMatch = response.results.find((result) => result.entity.name === 'scan.pdf')
  assert.ok(exactName)
  assert.ok(aliasMatch)
  // Alias match is still semantic/custom, name remains top-scored
  assert.ok(exactName.score >= aliasMatch.score)
  assert.ok(aliasMatch.reasons.some((reason) => reason.field === 'alias'))
})

test('folder path match works across vault scope', () => {
  const index = createSearchIndex([
    entity({ id: 'a', name: 'receipt.pdf', parentId: 'folder-1', path: ['Tax', '2023'] }),
    entity({ id: 'b', name: 'receipt.pdf', parentId: 'folder-2', path: ['Utility', '2023'] }),
  ])
  const response = index.search('tax')
  const taxFolder = response.results.find((result) => result.entity.name === 'receipt.pdf' && result.entity.path?.[0] === 'Tax')
  assert.ok(taxFolder)
  assert.ok(taxFolder.reasons.some((reason) => reason.field === 'folder'))
})

test('semantic category match is not an exact filename match', () => {
  const index = createSearchIndex([
    entity({ id: 'a', name: 'vacation.jpg' }),
    entity({ id: 'b', name: 'invoice.pdf' }),
  ])
  const response = index.search('photo')
  const photo = response.results.find((result) => result.entity.name === 'vacation.jpg')
  assert.ok(photo)
  assert.ok(photo.reasons.some((reason) => reason.field === 'category'))
  // Reason explicitly labels semantic
  const categoryReason = photo.reasons.find((reason) => reason.field === 'category')
  assert.ok(categoryReason)
  assert.ok(categoryReason.detail || categoryReason.categoryId)
})

test('content match finds text inside eligible files', () => {
  const modified = '2026-01-01T00:00:00.000Z'
  const index = createSearchIndex([
    entity({ id: 'a', name: 'notes.txt', type: 'text/plain', size: 10, modified, contentEligible: true }),
    entity({ id: 'b', name: 'image.png', type: 'image/png', size: 10, modified, contentEligible: false }),
  ])
  const store = new Map<string, { status: string; tokenSet: Set<string>; signature: string }>()
  store.set('a', {
    status: 'indexed',
    tokenSet: new Set(['meeting', 'notes']),
    signature: contentSignatureForEntity({ id: 'a', name: 'notes.txt', type: 'text/plain', size: 10, modified }),
  })
  const response = index.search('meeting', { content: store as any, includeContent: true })
  const hit = response.results.find((result) => result.entity.id === 'a')
  assert.ok(hit)
  assert.ok(hit.reasons.some((reason) => reason.field === 'content'))
  const imageHit = response.results.find((result) => result.entity.id === 'b')
  assert.strictEqual(imageHit, undefined)
})

test('results are deterministically sorted by score then name then id', () => {
  const index = createSearchIndex([
    entity({ id: 'z', name: 'alpha report.pdf' }),
    entity({ id: 'a', name: 'alpha report.pdf' }),
  ])
  const response = index.search('alpha')
  assert.strictEqual(response.results[0].entity.id, 'a')
  assert.strictEqual(response.results[1].entity.id, 'z')
})

test('empty query returns empty response with totalResults zero', () => {
  const index = createSearchIndex([entity({ id: 'a', name: 'a.txt' })])
  const response = index.search('   ')
  assert.deepStrictEqual(response.results, [])
  assert.strictEqual(response.totalResults, 0)
})
