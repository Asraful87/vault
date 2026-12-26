import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { MemoryZipSink } from '../src/lib/folderArchive.ts'
import { openZip } from '../src/lib/zip.ts'
import { ZipWriter, type ZipSink } from '../src/lib/zipWriter.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
}

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let offset = 0; offset <= haystack.byteLength - needle.byteLength; offset += 1) {
    for (let index = 0; index < needle.byteLength; index += 1) {
      if (haystack[offset + index] !== needle[index]) continue outer
    }
    return true
  }
  return false
}

function centralNames(archive: Uint8Array): string[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  let eocd = -1
  for (let offset = archive.byteLength - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset
      break
    }
  }
  assert.ok(eocd >= 0, 'archive must contain an EOCD record')
  const total = view.getUint16(eocd + 10, true)
  const size = view.getUint32(eocd + 12, true)
  let cursor = view.getUint32(eocd + 16, true)
  assert.ok(cursor + size <= archive.byteLength)
  const names: string[] = []
  for (let index = 0; index < total; index += 1) {
    assert.equal(view.getUint32(cursor, true), 0x02014b50)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    names.push(decoder.decode(archive.subarray(cursor + 46, cursor + 46 + nameLength)))
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return names
}

test('ZIP writer streams nested folders, UTF-8 names, and multi-chunk files into a valid archive', async () => {
  const sink = new MemoryZipSink()
  const writer = new ZipWriter(sink, { now: () => new Date('2026-12-26T12:00:00Z') })
  await writer.addDirectory('নথিপত্র')
  await writer.addDirectory('নথিপত্র/খালি ফোল্ডার/')
  await writer.addDirectory('নথিপত্র/English folder')
  await writer.addFile('নথিপত্র/hello.txt', [bytes('hello '), bytes('world')])
  await writer.addFile(
    'নথিপত্র/English folder/জন্ম নিবন্ধন.txt',
    [bytes('জন্ম '), bytes('সনদ')],
  )
  await writer.addFile('নথিপত্র/empty.txt', [])
  const largeParts = Array.from({ length: 5 }, (_, index) => bytes(`chunk-${index}-${'x'.repeat(2048)}`))
  const largeExpected = largeParts.map((part) => decoder.decode(part)).join('')
  const largeResult = await writer.addFile('নথিপত্র/large.txt', largeParts)
  assert.equal(largeResult.bytes, largeExpected.length)
  assert.equal(writer.bytesWritten, sink.size)

  const closed = await writer.close()
  assert.equal(closed.entryCount, 7)
  assert.equal(closed.bytesWritten, sink.size)
  await assert.rejects(() => writer.addDirectory('after-close'), /already closed/)

  const names = centralNames(sink.toUint8Array())
  assert.ok(names.includes('নথিপত্র/'))
  assert.ok(names.includes('নথিপত্র/খালি ফোল্ডার/'))
  assert.ok(names.includes('নথিপত্র/English folder/'))
  assert.ok(names.includes('নথিপত্র/empty.txt'))

  const archive = await openZip(sink.toUint8Array())
  assert.deepEqual([...archive.names].sort(), [
    'নথিপত্র/English folder/জন্ম নিবন্ধন.txt',
    'নথিপত্র/empty.txt',
    'নথিপত্র/hello.txt',
    'নথিপত্র/large.txt',
  ].sort())
  assert.equal(await archive.readText('নথিপত্র/hello.txt'), 'hello world')
  assert.equal(
    await archive.readText('নথিপত্র/English folder/জন্ম নিবন্ধন.txt'),
    'জন্ম সনদ',
  )
  assert.equal((await archive.read('নথিপত্র/empty.txt')).byteLength, 0)
  assert.equal(decoder.decode(await archive.read('নথিপত্র/large.txt')), largeExpected)
  assert.equal(decoder.decode(await archive.read('নথিপত্র/large.txt')).length, largeResult.bytes)
})

test('ZIP writer rejects unsafe paths and cannot add entries after close', async () => {
  const sink = new MemoryZipSink()
  const writer = new ZipWriter(sink)
  for (const invalid of ['', '../escape.txt', '/absolute.txt', 'folder\\file.txt', 'a//b.txt', 'trailing/', 'nul\0.txt']) {
    await assert.rejects(() => writer.addFile(invalid, [bytes('x')]), /ZIP entry name/)
  }
  for (const invalid of ['', '/absolute', 'a//b', '..', 'nul\0dir']) {
    await assert.rejects(() => writer.addDirectory(invalid), /ZIP entry name/)
  }
  await writer.addDirectory('safe')
  await writer.addFile('safe/ok.txt', [bytes('ok')])
  await writer.close()
  assert.equal(sink.size > 0, true)
})

test('ZIP writer rollback removes a partially streamed file and cancellation aborts cleanly', async () => {
  const sink = new MemoryZipSink()
  const writer = new ZipWriter(sink)
  await writer.addFile('root/good.txt', [bytes('good')])
  const checkpoint = writer.checkpoint()
  const failing = (async function* () {
    yield bytes('partial-data-that-must-vanish')
    throw new Error('authenticated decryption failed')
  })()
  await assert.rejects(() => writer.addFile('root/bad.txt', failing), /decryption failed/)
  assert.ok(writer.bytesWritten > checkpoint)
  assert.equal(contains(sink.toUint8Array(), bytes('partial-data-that-must-vanish')), true)
  await writer.rollback(checkpoint)
  assert.equal(writer.bytesWritten, checkpoint)
  assert.equal(contains(sink.toUint8Array(), bytes('partial-data-that-must-vanish')), false)
  await writer.addFile('root/after.txt', [bytes('after')])
  await writer.close()

  const archive = await openZip(sink.toUint8Array())
  assert.deepEqual([...archive.names].sort(), ['root/after.txt', 'root/good.txt'])
  assert.equal(await archive.readText('root/after.txt'), 'after')
  assert.equal(await archive.readText('root/good.txt'), 'good')

  const cancelSink = new MemoryZipSink()
  const controller = new AbortController()
  const cancelWriter = new ZipWriter(cancelSink, { signal: controller.signal })
  const cancelSource = (async function* () {
    yield bytes('first-chunk')
    controller.abort()
    yield bytes('second-chunk')
  })()
  await assert.rejects(
    () => cancelWriter.addFile('root/cancel.txt', cancelSource),
    (cause: unknown) => cause instanceof Error && cause.name === 'AbortError',
  )
  assert.equal(contains(cancelSink.toUint8Array(), bytes('first-chunk')), true)
  assert.equal(contains(cancelSink.toUint8Array(), bytes('second-chunk')), false)

  const preAbortedSink = new MemoryZipSink()
  const preAbortedWriter = new ZipWriter(preAbortedSink, { signal: controller.signal })
  await assert.rejects(
    () => preAbortedWriter.addFile('root/never.txt', [bytes('never')]),
    (cause: unknown) => cause instanceof Error && cause.name === 'AbortError',
  )
  assert.equal(preAbortedSink.size, 0)
})

test('ZIP writer rollback fails clearly when the sink has no truncate support', async () => {
  const chunks: Uint8Array[] = []
  const sink: ZipSink = {
    async write(chunk) {
      chunks.push(chunk.slice())
    },
  }
  const writer = new ZipWriter(sink)
  await writer.addFile('root/good.txt', [bytes('good')])
  const checkpoint = writer.checkpoint()
  await writer.addFile('root/temp.txt', [bytes('temp')])
  await assert.rejects(() => writer.rollback(checkpoint), /cannot discard/)
  assert.ok(chunks.length > 0)
})
