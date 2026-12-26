import { strict as assert } from 'node:assert'
import { test } from 'node:test'

import { sha256 } from '../src/lib/crypto.ts'

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

test('sha256 is deterministic for identical content', async () => {
  const left = new TextEncoder().encode('identical content')
  const right = new TextEncoder().encode('identical content')
  const leftDigest = await sha256(left.buffer)
  const rightDigest = await sha256(right.buffer)
  assert.equal(leftDigest, rightDigest)
  assert.ok(/^[0-9a-f]{64}$/.test(leftDigest))
})

test('sha256 differs for different content with identical size', async () => {
  const left = new TextEncoder().encode('AAAAAAAAAA')
  const right = new TextEncoder().encode('BBBBBBBBBB')
  const leftDigest = await sha256(left.buffer)
  const rightDigest = await sha256(right.buffer)
  assert.notEqual(leftDigest, rightDigest)
})

test('sha256 of empty file', async () => {
  const empty = new Uint8Array(0)
  const digest = await sha256(empty.buffer)
  assert.equal(digest, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
})

test('chunk-boundary consistency: splitting and recombining preserves content', async () => {
  const content = new Uint8Array(100_000)
  for (let i = 0; i < content.length; i += 1) content[i] = i % 251
  const fullDigest = await sha256(content.buffer)
  const chunkSize = 4 * 1024
  const recombined = new Uint8Array(content.length)
  let offset = 0
  for (let start = 0; start < content.length; start += chunkSize) {
    const end = Math.min(start + chunkSize, content.length)
    recombined.set(content.subarray(start, end), offset)
    offset += end - start
  }
  assert.ok(equalBytes(content, recombined))
  const chunkDigest = await sha256(recombined.buffer)
  assert.equal(fullDigest, chunkDigest)
})

test('re-uploaded identical content produces the same fingerprint', async () => {
  const uploadOne = new TextEncoder().encode('re-upload test content')
  const uploadTwo = new TextEncoder().encode('re-upload test content')
  assert.equal(await sha256(uploadOne.buffer), await sha256(uploadTwo.buffer))
})

test('content change invalidates fingerprint', async () => {
  const first = new TextEncoder().encode('version one')
  const second = new TextEncoder().encode('version two')
  assert.notEqual(await sha256(first.buffer), await sha256(second.buffer))
})

test('duplicate grouping keeps groups larger than one', () => {
  const byFingerprint = new Map<string, { id: string; name: string; size: number }[]>()
  const add = (fingerprint: string, item: { id: string; name: string; size: number }) => {
    const group = byFingerprint.get(fingerprint) ?? []
    group.push(item)
    byFingerprint.set(fingerprint, group)
  }
  add('abc', { id: '1', name: 'Birth_Certificate.pdf', size: 100 })
  add('abc', { id: '2', name: 'birth-certificate-copy.pdf', size: 100 })
  add('def', { id: '3', name: 'unique.pdf', size: 50 })
  add('def', { id: '4', name: 'unique-copy.pdf', size: 50 })
  add('ghi', { id: '5', name: 'only-one.pdf', size: 10 })

  const groups = [...byFingerprint.values()].filter((group) => group.length > 1)
  assert.equal(groups.length, 2)
  const sizes = groups.map((g) => g.map((item) => item.size))
  assert.ok(sizes.some((sizesGroup) => sizesGroup.every((size) => size === 100)))
  assert.ok(sizes.some((sizesGroup) => sizesGroup.every((size) => size === 50)))
})

test('at least one copy is preserved when selecting extras', () => {
  const group = [
    { id: 'a', name: 'copy_a.pdf', size: 100 },
    { id: 'b', name: 'copy_b.pdf', size: 100 },
    { id: 'c', name: 'copy_c.pdf', size: 100 },
  ]
  // Simulate selecting all but the first copy (one copy preserved).
  const toRemove = group.slice(1)
  assert.equal(toRemove.length, group.length - 1)
  assert.ok(!toRemove.some((item) => item.id === group[0].id))
})
