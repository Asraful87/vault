import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { deriveAesKey, randomBytes } from '../src/lib/crypto.ts'
import {
  decryptFileChunk,
  encryptFileChunk,
  trackUniqueChunkIv,
  validateChunkDescriptor,
} from '../src/lib/chunkCrypto.ts'

const encoder = new TextEncoder()

test('chunked file encryption binds each unique IV to file identity and chunk order', async () => {
  const key = await deriveAesKey('chunk test password', randomBytes(16), 100_000)
  const source = [
    encoder.encode('0123456789').buffer as ArrayBuffer,
    encoder.encode('abcdefghij').buffer as ArrayBuffer,
    encoder.encode('XYZ').buffer as ArrayBuffer,
  ]
  const fileId = 'file-test'
  const byteLength = source.reduce((total, chunk) => total + chunk.byteLength, 0)
  const chunks = []
  let offset = 0

  for (const [index, plaintext] of source.entries()) {
    chunks.push(await encryptFileChunk(
      key,
      fileId,
      index,
      source.length,
      byteLength,
      10,
      plaintext,
      randomBytes(12),
    ))
    offset += plaintext.byteLength
  }

  assert.equal(offset, byteLength)
  assert.equal(new Set(chunks.map((chunk) => Array.from(chunk.iv).join(','))).size, chunks.length)
  const seenIvs = new Set<string>()
  for (const chunk of chunks) trackUniqueChunkIv(chunk.iv, seenIvs)
  assert.throws(() => trackUniqueChunkIv(chunks[0].iv, seenIvs), /duplicate chunk IV/)
  const plaintexts = await Promise.all(
    chunks.map((chunk) => decryptFileChunk(key, chunk, chunks.length, byteLength, 10)),
  )
  assert.deepEqual(
    plaintexts.map((part) => new TextDecoder().decode(part)).join(''),
    '0123456789abcdefghijXYZ',
  )

  assert.throws(
    () => validateChunkDescriptor(chunks[1], fileId, 0, chunks.length, byteLength, 10),
    /missing, reordered, or malformed/,
  )
  await assert.rejects(
    () => decryptFileChunk(key, { ...chunks[0], fileId: 'another-file', id: 'another-file:0000000000' }, chunks.length, byteLength, 10),
  )

  const damagedCiphertext = chunks[0].ciphertext.slice(0)
  new Uint8Array(damagedCiphertext)[0] ^= 0x01
  await assert.rejects(
    () => decryptFileChunk(key, { ...chunks[0], ciphertext: damagedCiphertext }, chunks.length, byteLength, 10),
  )
})

test('chunk validation rejects missing, reordered, and oversized chunk data', async () => {
  const key = await deriveAesKey('chunk test password', randomBytes(16), 100_000)
  const fileId = 'manifest-test'
  const plaintext = encoder.encode('data').buffer as ArrayBuffer
  const chunk = await encryptFileChunk(key, fileId, 0, 1, 4, 8, plaintext, randomBytes(12))

  assert.throws(
    () => validateChunkDescriptor(chunk, fileId, 1, 2, 12, 8),
    /missing, reordered, or malformed/,
  )
  assert.throws(
    () => validateChunkDescriptor({ ...chunk, ciphertext: new ArrayBuffer(99) }, fileId, 0, 1, 4, 8),
    /missing, reordered, or malformed/,
  )

  const emptyChunk = await encryptFileChunk(key, fileId, 0, 1, 0, 8, new ArrayBuffer(0), randomBytes(12))
  assert.equal((await decryptFileChunk(key, emptyChunk, 1, 0, 8)).byteLength, 0)
})
