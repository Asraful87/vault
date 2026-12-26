import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  summarize,
  recentFiles,
  favorites,
  categorize,
  quickAccessFolders,
  importantDocuments,
  isEmptyDashboard,
  categoryOf,
  formatBytes,
  type DashboardItem,
} from '../src/lib/dashboard.ts'

function item(overrides: Partial<DashboardItem> & { id: string; kind: 'file' | 'folder' }): DashboardItem {
  return {
    name: overrides.id,
    modified: '2026-01-01T00:00:00.000Z',
    parentId: null,
    ...overrides,
  }
}

test('summarize counts files, folders, and storage', () => {
  const items = [
    item({ id: 'f1', kind: 'file', bytes: 100 }),
    item({ id: 'f2', kind: 'file', bytes: 200, trashed: true }),
    item({ id: 'd1', kind: 'folder' }),
  ]
  const summary = summarize(items)
  assert.equal(summary.totalFiles, 1)
  assert.equal(summary.totalFolders, 1)
  assert.equal(summary.storageUsed, 100)
})

test('recentFiles sorts by modified desc and excludes trashed', () => {
  const items = [
    item({ id: 'a', kind: 'file', modified: '2026-01-01T00:00:00.000Z' }),
    item({ id: 'b', kind: 'file', modified: '2026-02-01T00:00:00.000Z' }),
    item({ id: 'c', kind: 'file', modified: '2026-03-01T00:00:00.000Z', trashed: true }),
  ]
  const recent = recentFiles(items, 2)
  assert.deepEqual(recent.map((entry) => entry.id), ['b', 'a'])
})

test('favorites returns starred non-trashed items', () => {
  const items = [
    item({ id: 'a', kind: 'file', starred: true }),
    item({ id: 'b', kind: 'file', starred: true, trashed: true }),
    item({ id: 'c', kind: 'file', starred: false }),
  ]
  const result = favorites(items)
  assert.deepEqual(result.map((entry) => entry.id), ['a'])
})

test('categoryOf groups by mime type and extension', () => {
  assert.equal(categoryOf(item({ id: 'p', kind: 'file', name: 'x.pdf', type: 'application/pdf' })), 'PDF')
  assert.equal(categoryOf(item({ id: 'i', kind: 'file', name: 'x.png', type: 'image/png' })), 'Images')
  assert.equal(categoryOf(item({ id: 'v', kind: 'file', name: 'x.mp4', type: 'video/mp4' })), 'Videos')
  assert.equal(categoryOf(item({ id: 'a', kind: 'file', name: 'x.mp3', type: 'audio/mpeg' })), 'Audio')
  assert.equal(categoryOf(item({ id: 'd', kind: 'file', name: 'x.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })), 'Documents')
  assert.equal(categoryOf(item({ id: 'z', kind: 'file', name: 'x.zip', type: 'application/zip' })), 'Archives')
  assert.equal(categoryOf(item({ id: 'o', kind: 'file', name: 'x.bin', type: 'application/octet-stream' })), 'Other')
})

test('categorize returns only non-empty groups in stable order', () => {
  const items = [
    item({ id: 'p', kind: 'file', name: 'x.pdf', type: 'application/pdf', bytes: 10 }),
    item({ id: 'i', kind: 'file', name: 'x.png', type: 'image/png', bytes: 20 }),
  ]
  const groups = categorize(items).filter((group) => group.count > 0)
  assert.deepEqual(groups.map((group) => group.category), ['PDF', 'Images'])
  assert.equal(groups[0]!.bytes, 10)
})

test('quickAccessFolders returns top-level folders sorted by modified', () => {
  const items = [
    item({ id: 'a', kind: 'folder', parentId: null, modified: '2026-01-01T00:00:00.000Z' }),
    item({ id: 'b', kind: 'folder', parentId: 'a', modified: '2026-02-01T00:00:00.000Z' }),
    item({ id: 'c', kind: 'folder', parentId: null, modified: '2026-03-01T00:00:00.000Z' }),
  ]
  const result = quickAccessFolders(items)
  assert.deepEqual(result.map((entry) => entry.id), ['c', 'a'])
})

test('importantDocuments returns starred files', () => {
  const items = [
    item({ id: 'a', kind: 'file', starred: true }),
    item({ id: 'b', kind: 'file', starred: false }),
  ]
  assert.deepEqual(importantDocuments(items).map((entry) => entry.id), ['a'])
})

test('isEmptyDashboard detects empty vaults', () => {
  assert.equal(isEmptyDashboard([]), true)
  assert.equal(isEmptyDashboard([item({ id: 'a', kind: 'file', trashed: true })]), true)
  assert.equal(isEmptyDashboard([item({ id: 'a', kind: 'file' })]), false)
})

test('formatBytes formats sizes', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1024), '1.0 KiB')
  assert.equal(formatBytes(1048576), '1.0 MiB')
})