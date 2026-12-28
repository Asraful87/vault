import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { buildDuplicateGroups } from '../src/lib/duplicateScan.ts'

const entry = (id: string, name: string, bytes: number, fingerprint: string | null, status = 'complete') => ({
  id,
  name,
  bytes,
  fingerprint,
  status,
})

test('duplicate groups include deletion-pending files', () => {
  const groups = buildDuplicateGroups([
    entry('1', 'certificate.pdf', 100, 'hash-a'),
    entry('2', 'certificate-copy.pdf', 100, 'hash-a', 'deleting'),
    entry('3', 'certificate-2.pdf', 100, 'hash-a', 'deleting'),
  ])

  assert.equal(groups.exact.length, 1)
  assert.equal(groups.exact[0].length, 3)
  assert.equal(groups.possible.length, 0)
})

test('duplicate scan groups missing fingerprints by name and size as possible', () => {
  const groups = buildDuplicateGroups([
    entry('1', 'certificate.pdf', 100, null),
    entry('2', 'certificate.pdf', 100, null, 'deleting'),
    entry('3', 'certificate.pdf', 100, null, 'deleting'),
  ])

  assert.equal(groups.exact.length, 0)
  assert.equal(groups.possible.length, 1)
  assert.equal(groups.possible[0].length, 3)
})

test('mixed hashes and missing fingerprints group same name and size as possible', () => {
  const groups = buildDuplicateGroups([
    entry('1', 'certificate.pdf', 100, 'hash-a'),
    entry('2', 'certificate.pdf', 100, null, 'deleting'),
    entry('3', 'certificate.pdf', 100, null, 'deleting'),
  ])

  assert.equal(groups.exact.length, 0)
  assert.equal(groups.possible.length, 1)
  assert.equal(groups.possible[0].length, 3)
})

test('missing fingerprints with different sizes are not grouped', () => {
  const groups = buildDuplicateGroups([
    entry('1', 'certificate.pdf', 100, null),
    entry('2', 'certificate-copy.pdf', 101, null, 'deleting'),
    entry('3', 'certificate-2.pdf', 102, null, 'deleting'),
  ])

  assert.equal(groups.exact.length, 0)
  assert.equal(groups.possible.length, 0)
})

test('duplicate scan ignores trashed and uploading files', () => {
  const groups = buildDuplicateGroups([
    entry('1', 'certificate.pdf', 100, 'hash-a'),
    entry('2', 'certificate-copy.pdf', 100, 'hash-a', 'trashed'),
    entry('3', 'certificate-2.pdf', 100, 'hash-a', 'uploading'),
  ])

  assert.equal(groups.exact.length, 0)
  assert.equal(groups.possible.length, 0)
})