import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { PREVIEW_LIMITS } from '../src/lib/filePreview.ts'
import { PreviewSessionHandle, startPreviewRun } from '../src/lib/previewFlow.ts'
import type { PreviewReader } from '../src/lib/previewReader.ts'
import type { PreviewRequest } from '../src/lib/previewRequest.ts'
import { createPreviewSession, type ObjectUrlApi } from '../src/lib/previewSession.ts'

const encoder = new TextEncoder()

function urlRecorder(): {
  api: ObjectUrlApi
  created: Blob[]
  revoked: string[]
} {
  const created: Blob[] = []
  const revoked: string[] = []
  let sequence = 0
  return {
    api: {
      createObjectURL(blob: Blob) {
        created.push(blob)
        sequence += 1
        return `blob:test-${sequence}`
      },
      revokeObjectURL(url: string) {
        revoked.push(url)
      },
    },
    created,
    revoked,
  }
}

function textRequest(id: string, name: string, text: string, type = 'text/plain'): PreviewRequest {
  const bytes = encoder.encode(text)
  return {
    id,
    name,
    type,
    sizeBytes: bytes.byteLength,
    reader: {
      totalBytes: bytes.byteLength,
      async readPrefix(maxBytes) {
        const clipped = bytes.subarray(0, maxBytes)
        return { bytes: clipped.slice(), truncated: clipped.byteLength < bytes.byteLength }
      },
      async readAll(maxBytes) {
        if (bytes.byteLength > maxBytes) throw new Error('limit')
        return bytes.slice()
      },
      async readBlob(maxBytes, mime) {
        if (bytes.byteLength > maxBytes) throw new Error('limit')
        return new Blob([bytes.slice() as BlobPart], { type: mime })
      },
    },
  }
}

function mediaRequest(
  id: string,
  name: string,
  sizeBytes: number,
  readBlob: PreviewReader['readBlob'],
): PreviewRequest {
  const fail = async (): Promise<never> => {
    throw new Error('unexpected read method for media preview')
  }
  return {
    id,
    name,
    type: 'image/png',
    sizeBytes,
    reader: {
      totalBytes: sizeBytes,
      readPrefix: fail,
      readAll: fail,
      readBlob,
    },
  }
}

test('preview run reports progress, resolves content, and revokes every object URL on close', async () => {
  const { api, created, revoked } = urlRecorder()
  const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
  const progress: Array<[number, number]> = []
  const ready: string[] = []
  const errors: string[] = []
  const request = mediaRequest('image-1', 'photo.png', payload.byteLength, async (_max, mime, onProgress) => {
    onProgress?.(0, payload.byteLength)
    onProgress?.(payload.byteLength, payload.byteLength)
    return new Blob([payload as BlobPart], { type: mime })
  })

  const run = startPreviewRun(request, {
    urlApi: api,
    onProgress: (completed, total) => progress.push([completed, total]),
    onReady: (loaded) => {
      assert.equal(loaded.content.kind, 'image')
      if (loaded.content.kind === 'image') ready.push(loaded.content.url)
    },
    onError: (message) => errors.push(message),
  })

  await run.done
  assert.equal(run.closed, false)
  assert.deepEqual(errors, [])
  assert.equal(ready.length, 1)
  assert.equal(ready[0], 'blob:test-1')
  assert.equal(created.length, 1)
  assert.equal(created[0].type, 'image/png')
  assert.deepEqual(progress, [[0, payload.byteLength], [payload.byteLength, payload.byteLength]])

  run.close()
  assert.equal(run.closed, true)
  assert.equal(run.session.signal.aborted, true)
  assert.deepEqual(revoked, ['blob:test-1'])
  assert.equal(run.session.objectUrls.size, 0)

  // Repeated cleanup (StrictMode unmount + explicit close) must be idempotent.
  run.close()
  run.session.close()
  assert.deepEqual(revoked, ['blob:test-1'])
})

test('closing a preview run cancels in-flight work and suppresses late results', async () => {
  const { api, created, revoked } = urlRecorder()
  let release!: (value: ArrayBuffer) => void
  const pending = new Promise<ArrayBuffer>((resolve) => { release = resolve })
  let observedSignal: AbortSignal | undefined
  const ready: string[] = []
  const errors: string[] = []

  const request = mediaRequest('image-late', 'slow.png', 4, async (_max, _mime, _onProgress, signal) => {
    observedSignal = signal
    const buffer = await pending
    return new Blob([new Uint8Array(buffer) as BlobPart], { type: 'image/png' })
  })

  const run = startPreviewRun(request, {
    urlApi: api,
    onReady: () => ready.push('ready'),
    onError: (message) => errors.push(message),
  })
  run.close()
  assert.equal(observedSignal?.aborted, true)

  release(new Uint8Array([9, 8, 7, 6]).buffer)
  await run.done
  assert.deepEqual(ready, [])
  assert.deepEqual(errors, [])
  assert.equal(created.length, 0)
  assert.deepEqual(revoked, [])
  assert.equal(run.session.closed, true)
})

test('preview errors surface one fallback message, close the session, and leave no URLs behind', async () => {
  const { api, created, revoked } = urlRecorder()
  const errors: string[] = []
  const request = mediaRequest('image-auth', 'private.png', 16, async () => {
    throw new Error('Cloud request failed (401)')
  })

  const run = startPreviewRun(request, {
    urlApi: api,
    onReady: () => assert.fail('failed previews must not report ready'),
    onError: (message) => errors.push(message),
  })

  await run.done
  assert.deepEqual(errors, ['Cloud request failed (401)'])
  assert.equal(run.closed, true)
  assert.equal(run.session.closed, true)
  assert.equal(created.length, 0)
  assert.deepEqual(revoked, [])
})

test('unsupported and oversized files return an explicit fallback without reading or creating URLs', async () => {
  for (const scenario of [
    { name: 'bundle.zip', type: 'application/zip', sizeBytes: 1024, pattern: /Archive files are not expanded/ },
    {
      name: 'huge.png',
      type: 'image/png',
      sizeBytes: PREVIEW_LIMITS.imageBytes + 1,
      pattern: /limited to 64 MB/,
    },
  ]) {
    const { api, created } = urlRecorder()
    let reads = 0
    const fail = async (): Promise<never> => {
      reads += 1
      throw new Error('unsupported or oversized files must not decrypt')
    }
    const request: PreviewRequest = {
      id: `id-${scenario.name}`,
      name: scenario.name,
      type: scenario.type,
      sizeBytes: scenario.sizeBytes,
      reader: {
        totalBytes: scenario.sizeBytes,
        readPrefix: fail,
        readAll: fail,
        readBlob: fail,
      },
    }
    let reason = ''
    const run = startPreviewRun(request, {
      urlApi: api,
      onReady: (loaded) => {
        assert.equal(loaded.content.kind, 'unsupported')
        if (loaded.content.kind === 'unsupported') reason = loaded.content.reason
      },
      onError: () => assert.fail('fallbacks are content, not errors'),
    })
    await run.done
    assert.match(reason, scenario.pattern)
    assert.equal(reads, 0)
    assert.equal(created.length, 0)
    run.close()
  }
})

test('switching previews revokes the old session and isolates late async results', async () => {
  const { api, created, revoked } = urlRecorder()
  let releaseFirst!: (value: ArrayBuffer) => void
  const firstPending = new Promise<ArrayBuffer>((resolve) => { releaseFirst = resolve })
  const marker = encoder.encode('<html>marker</html>')
  const handle = new PreviewSessionHandle()
  const readyIds: string[] = []
  const errors: string[] = []

  const firstRequest = mediaRequest('file-a', 'first.png', 4, async () => {
    const buffer = await firstPending
    return new Blob([new Uint8Array(buffer) as BlobPart], { type: 'image/png' })
  })
  const firstRun = startPreviewRun(firstRequest, {
    urlApi: api,
    onReady: () => readyIds.push('file-a'),
    onError: (message) => errors.push(`a:${message}`),
  })
  handle.attach(firstRun.session)
  assert.equal(handle.active, firstRun.session)

  const secondRun = startPreviewRun(textRequest('file-b', 'second.txt', 'second preview'), {
    urlApi: api,
    onProgress: () => {},
    onReady: () => readyIds.push('file-b'),
    onError: (message) => errors.push(`b:${message}`),
  })
  handle.attach(secondRun.session)

  // Opening the next file closed the previous session synchronously.
  assert.equal(firstRun.closed, true)
  assert.equal(firstRun.session.signal.aborted, true)
  assert.equal(handle.active, secondRun.session)

  releaseFirst(marker.buffer)
  await Promise.all([firstRun.done, secondRun.done])
  assert.deepEqual(errors, [])
  assert.deepEqual(readyIds, ['file-b'])
  // The cancelled media preview never created an object URL.
  assert.equal(created.length, 0)

  const detachStale = handle.active
  handle.detach(firstRun.session) // Stale cleanup must not clear the active session.
  assert.equal(handle.active, detachStale)

  handle.close() // Lock / sign-out path.
  assert.equal(handle.active, null)
  assert.equal(secondRun.session.closed, true)
  handle.close()
  assert.deepEqual(revoked, [])
})

test('session handle revokes media URLs on lock or sign-out and supports a clean re-open', async () => {
  const { api, revoked } = urlRecorder()
  const handle = new PreviewSessionHandle()
  const ready: string[] = []
  const request = mediaRequest('image-lock', 'locked.png', 3, async (_max, mime) => (
    new Blob([new Uint8Array([1, 2, 3]) as BlobPart], { type: mime })
  ))
  const run = startPreviewRun(request, {
    urlApi: api,
    onReady: (loaded) => {
      if (loaded.content.kind === 'image') ready.push(loaded.content.url)
    },
  })
  handle.attach(run.session)

  // StrictMode can attach, detach, and re-attach the same session while loading.
  handle.detach(run.session)
  assert.equal(handle.active, null)
  await run.done
  handle.attach(run.session)
  assert.deepEqual(ready, ['blob:test-1'])

  handle.close()
  handle.close()
  assert.deepEqual(revoked, ['blob:test-1'])
  assert.equal(run.closed, true)

  // "Sign out" then sign back in: a fresh session works and is tracked independently.
  const next = createPreviewSession({ urlApi: api })
  handle.attach(next)
  assert.equal(handle.active, next)
  handle.close()
  assert.equal(next.closed, true)
  assert.equal(handle.active, null)
})

test('text previews request a bounded prefix and mark larger files as truncated', async () => {
  const { api, revoked } = urlRecorder()
  let requestedPrefix = 0
  const big = 'a'.repeat(PREVIEW_LIMITS.textBytes + 512)
  const bytes = encoder.encode(big)
  let text = ''
  let truncated = false
  const request: PreviewRequest = {
    id: 'big-text',
    name: 'notes.txt',
    type: 'text/plain',
    sizeBytes: bytes.byteLength,
    reader: {
      totalBytes: bytes.byteLength,
      async readPrefix(maxBytes) {
        requestedPrefix = maxBytes
        return { bytes: bytes.subarray(0, maxBytes).slice(), truncated: bytes.byteLength > maxBytes }
      },
      readAll: async () => { throw new Error('not used') },
      readBlob: async () => { throw new Error('not used') },
    },
  }
  const run = startPreviewRun(request, {
    urlApi: api,
    onReady: (loaded) => {
      assert.equal(loaded.content.kind, 'text')
      if (loaded.content.kind === 'text') {
        text = loaded.content.text
        truncated = loaded.content.truncated
      }
    },
  })
  await run.done
  assert.equal(requestedPrefix, PREVIEW_LIMITS.textBytes)
  assert.equal(text.length, PREVIEW_LIMITS.textBytes)
  assert.equal(truncated, true)
  run.close()
  assert.deepEqual(revoked, [])
})
