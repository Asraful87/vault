import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  PreviewLimitError,
  createChunkReader,
  isPreviewAbort,
  type PreviewChunk,
} from '../src/lib/previewReader.ts'

function bytesOf(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

function trackedChunks(chunks: PreviewChunk[], onYield?: (index: number) => void) {
  const state = { produced: 0, closed: false }
  async function* generate(): AsyncGenerator<PreviewChunk> {
    try {
      for (let index = 0; index < chunks.length; index += 1) {
        state.produced += 1
        onYield?.(index)
        yield chunks[index]
      }
    } finally {
      state.closed = true
    }
  }
  return { state, open: () => generate() }
}

test('readPrefix stops at the prefix bound and closes the chunk iterator early', async () => {
  const first = bytesOf('0123456789')
  const second = bytesOf('abcdefghij')
  const third = bytesOf('KLMNOPQRSTUV')
  const tracked = trackedChunks([first, second, third])
  const reader = createChunkReader(32, tracked.open)

  const prefix = await reader.readPrefix(15)
  assert.equal(new TextDecoder().decode(prefix.bytes), '0123456789abcde')
  assert.equal(prefix.truncated, true)
  assert.equal(tracked.state.produced, 2, 'must not decrypt chunks past the prefix')
  assert.equal(tracked.state.closed, true, 'iterator must be closed after early stop')

  const complete = await reader.readPrefix(64)
  assert.equal(new TextDecoder().decode(complete.bytes), '0123456789abcdefghijKLMNOPQRSTUV')
  assert.equal(complete.truncated, false)
})

test('readPrefix marks files as truncated when the plaintext exceeds the requested bound', async () => {
  const tracked = trackedChunks([bytesOf('short')])
  const reader = createChunkReader(10, tracked.open)
  const prefix = await reader.readPrefix(20)
  assert.equal(new TextDecoder().decode(prefix.bytes), 'short')
  assert.equal(prefix.truncated, true)

  const empty = createChunkReader(0, async function* () {})
  const zero = await empty.readPrefix(0)
  assert.equal(zero.bytes.byteLength, 0)
  assert.equal(zero.truncated, false)
})

test('readAll rejects oversized previews before and during chunk decryption', async () => {
  let opened = 0
  const known = createChunkReader(10, async function* () {
    opened += 1
    yield bytesOf('0123456789')
  })
  await assert.rejects(
    () => known.readAll(4),
    (error: unknown) => error instanceof PreviewLimitError && error.maxBytes === 4,
  )
  assert.equal(opened, 0, 'known oversized files must not decrypt any chunk')

  // A misreported plaintext length is still bounded during streaming.
  const tracked = trackedChunks([bytesOf('12345678'), bytesOf('90')])
  const underreported = createChunkReader(0, tracked.open)
  await assert.rejects(
    () => underreported.readAll(4),
    (error: unknown) => error instanceof PreviewLimitError && error.maxBytes === 4,
  )
  assert.equal(tracked.state.closed, true)
})

test('readAll reports progress and readBlob returns a typed Blob', async () => {
  const progress: Array<[number, number]> = []
  const tracked = trackedChunks([bytesOf('abc'), bytesOf('defg')])
  const reader = createChunkReader(7, tracked.open)
  const bytes = await reader.readAll(16, (completed, total) => progress.push([completed, total]))
  assert.equal(new TextDecoder().decode(bytes), 'abcdefg')
  assert.deepEqual(progress, [[0, 7], [3, 7], [7, 7]])

  const blob = await reader.readBlob(16, 'text/plain')
  assert.equal(blob.type, 'text/plain')
  assert.equal(await blob.text(), 'abcdefg')
})

test('readAll and readPrefix honour pre-aborted and mid-stream cancellation', async () => {
  const preAborted = new AbortController()
  preAborted.abort()
  let opened = 0
  const reader = createChunkReader(10, async function* () {
    opened += 1
    yield bytesOf('0123456789')
  })

  await assert.rejects(
    () => reader.readAll(20, undefined, preAborted.signal),
    (error: unknown) => isPreviewAbort(error),
  )
  await assert.rejects(
    () => reader.readPrefix(5, preAborted.signal),
    (error: unknown) => isPreviewAbort(error),
  )
  assert.equal(opened, 0, 'aborted previews must not open the decryption stream')

  const controller = new AbortController()
  const tracked = trackedChunks([bytesOf('abc'), bytesOf('def')])
  const streaming = createChunkReader(6, tracked.open)
  await assert.rejects(
    () => streaming.readAll(
      64,
      (completed) => { if (completed === 3) controller.abort() },
      controller.signal,
    ),
    (error: unknown) => isPreviewAbort(error),
  )
  assert.equal(tracked.state.produced, 1, 'cancellation must stop before the next chunk is decrypted')
  assert.equal(tracked.state.closed, true)

  const cancelledPrefix = new AbortController()
  cancelledPrefix.abort()
  const prefixTracked = trackedChunks([bytesOf('abc')])
  const prefixReader = createChunkReader(3, prefixTracked.open)
  await assert.rejects(
    () => prefixReader.readBlob(10, 'text/plain', undefined, cancelledPrefix.signal),
    (error: unknown) => isPreviewAbort(error),
  )
  assert.equal(prefixTracked.state.produced, 0)
})

test('chunk output copies are independent of generator scratch buffers', async () => {
  const scratch = bytesOf('mutate-me')
  const reader = createChunkReader(scratch.byteLength, async function* () {
    yield scratch
  })
  const bytes = await reader.readAll(64)
  scratch.fill(0)
  assert.equal(new TextDecoder().decode(bytes), 'mutate-me')
  assert.deepEqual(Array.from(concatBytes([bytes])).length, 9)
})
