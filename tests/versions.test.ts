import test from 'node:test'
import assert from 'node:assert/strict'
import { outsideRetention, splitVersions, seriesOf } from '../src/lib/versions.ts'
import { parseDates } from '../src/lib/expiryDates.ts'
import type { CloudMetadata } from '../src/lib/cloudCrypto.ts'

const meta = (over: Partial<CloudMetadata> = {}): CloudMetadata => ({ kind: 'file', name: 'a.txt', modified: '2024-01-01T00:00:00.000Z', ...over })
const item = (id: string, series?: string, archivedAt?: string | null) => ({ record: { id }, metadata: meta({ versionSeries: series, versionArchivedAt: archivedAt } as never) })

test('splitVersions keeps a current file and groups archived versions by series', () => {
  const current = item('c1', 's1')
  const old1 = item('v1', 's1', '2024-01-01T00:00:00.000Z')
  const old2 = item('v2', 's1', '2024-02-01T00:00:00.000Z')
  const otherCurrent = item('c2', 's2')
  const split = splitVersions([current, old1, old2, otherCurrent])
  assert.equal(split.current.length, 2)
  assert.equal(split.previous.length, 2)
  assert.deepEqual(split.current.map((i) => i.record.id).sort(), ['c1', 'c2'])
  assert.deepEqual(split.previous.map((i) => i.record.id).sort(), ['v1', 'v2'])
})

test('splitVersions promotes the newest archived file when a series has no current file', () => {
  const newest = item('v2', 's1', '2024-02-01T00:00:00.000Z')
  const oldest = item('v1', 's1', '2024-01-01T00:00:00.000Z')
  const split = splitVersions([oldest, newest])
  assert.deepEqual(split.current.map((i) => i.record.id), ['v2'])
  assert.deepEqual(split.previous.map((i) => i.record.id), ['v1'])
  assert.equal(seriesOf(newest), 's1')
})

test('outsideRetention respects keepLast and maxDays', () => {
  const old = item('v1', 's1', '2020-01-01T00:00:00.000Z')
  const recent = item('v2', 's1', '2024-06-01T00:00:00.000Z')
  const newest = item('v3', 's1', '2025-01-01T00:00:00.000Z')
  const previous = [old, recent, newest]
  assert.deepEqual(outsideRetention(previous, 2, 0, Date.parse('2025-06-01T00:00:00.000Z')).map((i) => i.record.id), ['v1'])
  assert.deepEqual(outsideRetention(previous, 0, 365 * 3, Date.parse('2025-06-01T00:00:00.000Z')).map((i) => i.record.id), ['v1'])
  assert.deepEqual(outsideRetention(previous, 0, 365 * 6, Date.parse('2025-06-01T00:00:00.000Z')), [])
})

test('parseDates recognises month-name dates in both orders', () => {
  const dayFirst = parseDates('Expiry date: 20 Jan 2030')
  assert.equal(dayFirst.length, 1)
  assert.equal(dayFirst[0].iso, '2030-01-20')
  assert.equal(dayFirst[0].kind, 'expiry')
  const monthFirst = parseDates('Expires Jan 20 2030')
  assert.equal(monthFirst.length, 1)
  assert.equal(monthFirst[0].iso, '2030-01-20')
  assert.equal(monthFirst[0].kind, 'expiry')
  assert.equal(parseDates('2030-01-20 and Jan 20 2030').length, 2)
})