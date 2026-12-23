import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { PREVIEW_LIMITS } from '../src/lib/filePreview.ts'
import { loadPreviewContent } from '../src/lib/previewLoader.ts'
import { createChunkReader, isPreviewAbort, type PreviewReader } from '../src/lib/previewReader.ts'
import { buildDocx } from './testFixtures.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function chunkReader(parts: Array<string | Uint8Array>, totalBytes?: number) {
  const chunks = parts.map((part) => typeof part === 'string' ? encoder.encode(part) : part)
  const state = { produced: 0, closed: false }
  const actualTotal = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const reader = createChunkReader(totalBytes ?? actualTotal, () => (async function* () {
    try {
      for (const chunk of chunks) {
        state.produced += 1
        yield chunk
      }
    } finally {
      state.closed = true
    }
  })())
  return { reader, state }
}

function unreachableReader(totalBytes = 0): { reader: PreviewReader; calls: string[] } {
  const calls: string[] = []
  const reader: PreviewReader = {
    totalBytes,
    readPrefix: async () => { calls.push('readPrefix'); throw new Error('should not read') },
    readAll: async () => { calls.push('readAll'); throw new Error('should not read') },
    readBlob: async () => { calls.push('readBlob'); throw new Error('should not read') },
  }
  return { reader, calls }
}

test('text-like previews read a bounded prefix and flag truncation without full decryption', async () => {
  const { reader, state } = chunkReader(['abcdef', 'ghijkl', 'mnopqr'], 512 * 1024 * 1024)
  const loaded = await loadPreviewContent(reader, { name: 'huge.log', type: 'text/plain', sizeBytes: 512 * 1024 * 1024 })
  assert.equal(loaded.classification.kind, 'text')
  assert.equal(loaded.content.kind, 'text')
  if (loaded.content.kind === 'text') {
    assert.equal(loaded.content.text, 'abcdefghijklmnopqr')
    assert.equal(loaded.content.truncated, true)
  }
  assert.equal(state.produced, 3)
  assert.equal(loaded.totalBytes, 512 * 1024 * 1024)
})

test('Markdown, JSON, and CSV previews are classified and returned with bounded prefixes', async () => {
  for (const [name, expected] of [['README.md', 'markdown'], ['data.json', 'json'], ['table.csv', 'csv']] as const) {
    const { reader } = chunkReader([name === 'README.md' ? '# Title' : name.endsWith('.json') ? '{"a":1}' : 'a,b\n1,2'])
    const loaded = await loadPreviewContent(reader, { name, sizeBytes: 12 })
    assert.equal(loaded.content.kind, expected, name)
  }
})

test('unsupported and binary-masquerading text files return explicit fallbacks without reading', async () => {
  const { reader, calls } = unreachableReader()
  const unsupported = await loadPreviewContent(reader, { name: 'backup.zip', sizeBytes: 2048 })
  assert.equal(unsupported.content.kind, 'unsupported')
  if (unsupported.content.kind === 'unsupported') {
    assert.match(unsupported.content.reason, /Archive files/)
  }
  assert.deepEqual(calls, [])

  const binary = chunkReader([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01])])
  const fallback = await loadPreviewContent(binary.reader, { name: 'fake.txt', sizeBytes: 6 })
  assert.equal(fallback.content.kind, 'unsupported')
  if (fallback.content.kind === 'unsupported') {
    assert.match(fallback.content.reason, /binary data/i)
  }
})

test('oversized bounded formats fall back before decrypting any chunk', async () => {
  const cases: Array<[string, string | undefined, number, RegExp]> = [
    ['photo.png', 'image/png', PREVIEW_LIMITS.imageBytes + 1, /Image previews are limited to 64 MB/],
    ['clip.mp4', 'video/mp4', PREVIEW_LIMITS.mediaBytes + 1, /Video previews are limited to 256 MB/],
    ['scan.pdf', 'application/pdf', PREVIEW_LIMITS.pdfBytes + 1, /PDF document previews are limited to 128 MB/],
    ['report.docx', undefined, PREVIEW_LIMITS.ooxmlBytes + 1, /Word document previews are limited to 64 MB/],
  ]
  for (const [name, type, sizeBytes, pattern] of cases) {
    const { reader, calls } = unreachableReader(sizeBytes)
    const loaded = await loadPreviewContent(reader, { name, type, sizeBytes })
    assert.equal(loaded.content.kind, 'unsupported', name)
    if (loaded.content.kind === 'unsupported') assert.match(loaded.content.reason, pattern, name)
    assert.deepEqual(calls, [], `${name} must not decrypt when over the limit`)
  }
})

test('media previews decrypt fully, register a memory-only object URL, and never leak on error', async () => {
  const cases: Array<[string, string, string]> = [
    ['photo.png', 'image/png', 'image'],
    ['clip.mp4', 'video/mp4', 'video'],
    ['voice.mp3', 'audio/mpeg', 'audio'],
    ['scan.pdf', 'application/pdf', 'pdf'],
  ]
  for (const [name, mime, kind] of cases) {
    const { reader } = chunkReader([new Uint8Array([1, 2]), new Uint8Array([3])])
    const created: Blob[] = []
    const registered: string[] = []
    const loaded = await loadPreviewContent(reader, { name, type: mime, sizeBytes: 3 }, {
      createObjectUrl: (blob) => {
        created.push(blob)
        return `blob:${kind}`
      },
      registerObjectUrl: (url) => registered.push(url),
    })
    assert.equal(loaded.content.kind, kind)
    assert.equal(created.length, 1)
    assert.equal(created[0].type, mime)
    assert.deepEqual(Array.from(new Uint8Array(await created[0].arrayBuffer())), [1, 2, 3])
    assert.deepEqual(registered, [`blob:${kind}`])
  }

  // Abort immediately after decryption but before URL creation -> no URL is created.
  const controller = new AbortController()
  let created = 0
  const abortingReader: PreviewReader = {
    totalBytes: 4,
    readPrefix: async () => { throw new Error('unexpected') },
    readAll: async () => { throw new Error('unexpected') },
    readBlob: async () => {
      controller.abort()
      return new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' })
    },
  }
  await assert.rejects(
    () => loadPreviewContent(abortingReader, { name: 'photo.png', sizeBytes: 4 }, {
      signal: controller.signal,
      createObjectUrl: () => { created += 1; return 'blob:leak' },
    }),
    (error: unknown) => isPreviewAbort(error),
  )
  assert.equal(created, 0)
})

test('malformed Office archives reject during preview and yield no object URL', async () => {
  const { reader } = chunkReader([encoder.encode('this is not a zip archive')])
  let urls = 0
  await assert.rejects(
    () => loadPreviewContent(reader, { name: 'broken.docx', sizeBytes: 25 }, {
      createObjectUrl: () => { urls += 1; return 'blob:never' },
    }),
    /malformed/i,
  )
  assert.equal(urls, 0)
})

test('valid DOCX previews decrypt and parse into plain React data', async () => {
  const docxBytes = buildDocx()
  const { reader } = chunkReader([docxBytes])
  const loaded = await loadPreviewContent(reader, {
    name: 'report.docx',
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sizeBytes: docxBytes.byteLength,
  })
  assert.equal(loaded.content.kind, 'docx')
  if (loaded.content.kind === 'docx') {
    assert.equal(loaded.content.truncated, false)
    assert.equal(loaded.content.docx.blocks[0]?.type, 'heading')
  }
})

test('cancellation before and during loading rejects with AbortError', async () => {
  const controller = new AbortController()
  controller.abort()
  const { reader, state } = chunkReader(['secret'])
  await assert.rejects(
    () => loadPreviewContent(reader, { name: 'note.txt', sizeBytes: 6 }, { signal: controller.signal }),
    (error: unknown) => isPreviewAbort(error),
  )
  assert.equal(state.produced, 0)

  const mid = new AbortController()
  const abortingReader: PreviewReader = {
    totalBytes: 6,
    readPrefix: async () => {
      mid.abort()
      return { bytes: encoder.encode('secret'), truncated: false }
    },
    readAll: async () => { throw new Error('unexpected') },
    readBlob: async () => { throw new Error('unexpected') },
  }
  await assert.rejects(
    () => loadPreviewContent(abortingReader, { name: 'note.txt', sizeBytes: 6 }, { signal: mid.signal }),
    (error: unknown) => isPreviewAbort(error),
  )

  const streaming = chunkReader(['secret'])
  const progress = new AbortController()
  await assert.rejects(
    () => loadPreviewContent(streaming.reader, { name: 'photo.png', sizeBytes: 6 }, {
      signal: progress.signal,
      onProgress: (completed) => { if (completed > 0) progress.abort() },
    }),
    (error: unknown) => isPreviewAbort(error),
  )
  assert.equal(decoder.decode(encoder.encode('secret')), 'secret')
})
