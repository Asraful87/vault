import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  containsPhrase,
  matchToken,
  matchTokenInField,
  matchTokenInSet,
  normalizeSearchText,
  tokenizeSearchText,
  queryTokens,
} from '../src/lib/search/normalize.ts'

test('normalizeSearchText folds Bengali digits and Unicode NFC', () => {
  // Arabic-Indic digits -> ASCII
  assert.strictEqual(normalizeSearchText('٢٠٢٣'), '2023')
  // Bengali digits -> ASCII
  assert.strictEqual(normalizeSearchText('২০২৩'), '2023')
  // NFC normalization is applied internally; re-normalizing is idempotent.
  assert.strictEqual(normalizeSearchText('ক\u093e'), normalizeSearchText('ক\u093e'.normalize('NFC')))
  // Zero-width characters stripped (removed, not replaced with a space)
  assert.strictEqual(normalizeSearchText('a\u200bb'), 'ab')
  // Punctuation collapsed to spaces
  assert.strictEqual(normalizeSearchText('birth-certificate!'), 'birth certificate')
  // Case folded
  assert.strictEqual(normalizeSearchText('NID CARD'), 'nid card')
  // Empty stays empty
  assert.strictEqual(normalizeSearchText(''), '')
  assert.strictEqual(normalizeSearchText('   '), '')
})

test('tokenizeSearchText returns unique normalized tokens', () => {
  assert.deepStrictEqual(tokenizeSearchText('birth certificate'), ['birth', 'certificate'])
  assert.deepStrictEqual(tokenizeSearchText('  a   b  '), ['a', 'b'])
  assert.deepStrictEqual(tokenizeSearchText('জন্ম সনদ'), ['জন্ম', 'সনদ'])
  assert.deepStrictEqual(tokenizeSearchText('...'), [])
})

test('queryTokens deduplicates and orders', () => {
  assert.deepStrictEqual(queryTokens('birth birth certificate'), ['birth', 'certificate'])
})

test('matchToken exact/prefix/partial rules', () => {
  assert.strictEqual(matchToken('certificate', 'certificate'), 'exact')
  assert.strictEqual(matchToken('certificate', 'cert'), 'prefix')
  assert.strictEqual(matchToken('certificate', 'ificat'), 'partial')
  assert.strictEqual(matchToken('certificate', 'xyz'), null)
  // Short queries only match at the start
  assert.strictEqual(matchToken('certificate', 'at'), null)
})

test('matchTokenInField uses exact set fast path', () => {
  const tokens = ['birth', 'certificate']
  const set = new Set(tokens)
  assert.strictEqual(matchTokenInField(tokens, set, 'birth'), 'exact')
  assert.strictEqual(matchTokenInField(tokens, set, 'cert'), 'prefix')
  assert.strictEqual(matchTokenInField(tokens, set, 'ific'), 'partial')
  assert.strictEqual(matchTokenInField(tokens, set, 'xyz'), null)
})

test('matchTokenInSet scans without allocating', () => {
  const set = new Set(['birth', 'certificate'])
  assert.strictEqual(matchTokenInSet(set, 'birth'), 'exact')
  assert.strictEqual(matchTokenInSet(set, 'cert'), 'prefix')
  assert.strictEqual(matchTokenInSet(set, 'ificat'), 'partial')
  assert.strictEqual(matchTokenInSet(set, 'xyz'), null)
})

test('containsPhrase requires contiguous normalized phrase', () => {
  assert.strictEqual(containsPhrase('birth certificate here', 'birth certificate'), true)
  assert.strictEqual(containsPhrase('birth certificate here', 'certificate birth'), false)
  assert.strictEqual(containsPhrase('জন্ম সনদ here', 'জন্ম সনদ'), true)
  assert.strictEqual(containsPhrase('', 'birth'), false)
  assert.strictEqual(containsPhrase('birth certificate', ''), false)
})
