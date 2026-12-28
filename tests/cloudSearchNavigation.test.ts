import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { shouldNavigateToFilesForSearch } from '../src/lib/cloudSearchNavigation.ts'

describe('shouldNavigateToFilesForSearch', () => {
  it('jumps to files for a non-empty search outside search scopes', () => {
    assert.equal(shouldNavigateToFilesForSearch('passport', 'dashboard'), true)
    assert.equal(shouldNavigateToFilesForSearch('passport', 'expiry'), true)
    assert.equal(shouldNavigateToFilesForSearch('passport', 'security'), true)
  })

  it('keeps favorites and trash scoped', () => {
    assert.equal(shouldNavigateToFilesForSearch('passport', 'favorites'), false)
    assert.equal(shouldNavigateToFilesForSearch('passport', 'trash'), false)
  })

  it('does not jump for blank or whitespace-only input', () => {
    assert.equal(shouldNavigateToFilesForSearch('', 'dashboard'), false)
    assert.equal(shouldNavigateToFilesForSearch('   ', 'expiry'), false)
  })
})