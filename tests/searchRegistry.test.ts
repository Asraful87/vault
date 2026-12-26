import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { matchSemanticCategories, resolveSemanticCategories, SEARCH_CATEGORIES } from '../src/lib/search/registry.ts'
import { tokenizeNormalized } from '../src/lib/search/normalize.ts'

test('registry exports 13 bilingual categories with labels', () => {
  const ids = SEARCH_CATEGORIES.map((category) => category.id)
  assert.deepStrictEqual(ids, [
    'birth-certificate',
    'nid',
    'passport',
    'cv',
    'academic-documents',
    'driving-license',
    'bank-statement',
    'tax',
    'utility-bills',
    'medical-reports',
    'contracts',
    'photos',
    'general-pdf',
  ])
  for (const category of SEARCH_CATEGORIES) {
    assert.ok(category.label && category.label.length > 0)
    assert.ok(category.labelBn && category.labelBn.length > 0)
    assert.ok(category.aliases.length > 0)
  }
})

test('resolveSemanticCategories matches English aliases', () => {
  assert.deepStrictEqual(
    resolveSemanticCategories(['birth', 'certificate']).map((entry) => entry.category.definition.id),
    ['birth-certificate'],
  )
  assert.deepStrictEqual(
    resolveSemanticCategories(['resume']).map((entry) => entry.category.definition.id),
    ['cv'],
  )
  assert.deepStrictEqual(
    resolveSemanticCategories(['national', 'identity', 'card']).map((entry) => entry.category.definition.id),
    ['nid'],
  )
  assert.deepStrictEqual(resolveSemanticCategories(['xyz', 'unknown']), [])
})

test('resolveSemanticCategories matches Bengali aliases', () => {
  assert.deepStrictEqual(
    resolveSemanticCategories(tokenizeNormalized('জন্ম সনদ')).map((entry) => entry.category.definition.id),
    ['birth-certificate'],
  )
  assert.deepStrictEqual(
    resolveSemanticCategories(tokenizeNormalized('পাসপোর্ট')).map((entry) => entry.category.definition.id),
    ['passport'],
  )
})

test('resolveSemanticCategories prefers longer alias and is deterministic', () => {
  const activated = resolveSemanticCategories(['national', 'identity', 'card'])
  const nid = activated.find((entry) => entry.category.definition.id === 'nid')
  assert.ok(nid)
  assert.strictEqual(nid.alias, 'national identity card')
  assert.deepStrictEqual(resolveSemanticCategories(['national', 'identity', 'card']), activated)
})

test('matchSemanticCategories labels category matches as semantic', () => {
  const tokens = ['resume']
  const active = resolveSemanticCategories(tokens)
  const candidate = {
    nameTokens: tokenizeNormalized('resume'),
    aliasTokenGroups: [],
    extension: 'pdf',
  }
  const matches = matchSemanticCategories(active, candidate)
  assert.ok(matches.length > 0)
  assert.ok(matches.every((match) => match.queryAlias.startsWith('resume')))
  assert.ok(matches.every((match) => Array.isArray(match.queryTokenIndexes)))
})

test('matchSemanticCategories matches via extension for photos and pdf', () => {
  const photoActive = resolveSemanticCategories(['photo'])
  const photoCandidate = {
    nameTokens: tokenizeNormalized('vacation'),
    aliasTokenGroups: [],
    extension: 'jpg',
  }
  assert.ok(matchSemanticCategories(photoActive, photoCandidate).length > 0)

  const pdfActive = resolveSemanticCategories(['pdf'])
  const pdfCandidate = {
    nameTokens: tokenizeNormalized('report'),
    aliasTokenGroups: [],
    extension: 'pdf',
  }
  assert.ok(matchSemanticCategories(pdfActive, pdfCandidate).length > 0)
})

test('custom aliases are matched via alias or extension, not exact filename', () => {
  const tokens = ['national', 'id']
  const active = resolveSemanticCategories(tokens)
  const candidate = {
    nameTokens: tokenizeNormalized('receipt'),
    aliasTokenGroups: [tokenizeNormalized('national id')],
    extension: 'pdf',
  }
  const matches = matchSemanticCategories(active, candidate)
  assert.ok(matches.length > 0)
  assert.ok(matches.every((match) => match.alias !== null || match.extension !== null))
})
