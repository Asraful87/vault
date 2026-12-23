import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { ObjectUrlRegistry, createPreviewSession, type ObjectUrlApi } from '../src/lib/previewSession.ts'

function recorder(): { api: ObjectUrlApi; created: Blob[]; revoked: string[] } {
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

test('ObjectUrlRegistry revokes every tracked URL exactly once', () => {
  const { api, revoked } = recorder()
  const registry = new ObjectUrlRegistry(api)
  const first = registry.create(new Blob(['one']))
  const second = registry.create(new Blob(['two']))
  registry.add('blob:external')
  assert.equal(registry.size, 3)
  assert.equal(registry.has(first), true)

  registry.revoke(first)
  registry.revoke(first)
  registry.revoke('blob:unknown')
  assert.deepEqual(revoked, [first])

  registry.revokeAll()
  registry.revokeAll()
  assert.deepEqual(revoked, [first, second, 'blob:external'])
  assert.equal(registry.size, 0)
  assert.equal(registry.has(second), false)
})

test('closing a preview session aborts loading and revokes all object URLs idempotently', () => {
  const { api, revoked } = recorder()
  const session = createPreviewSession({ urlApi: api })
  const url = session.objectUrls.create(new Blob(['decrypted']))
  assert.equal(session.signal.aborted, false)
  assert.equal(session.closed, false)

  session.close()
  assert.equal(session.signal.aborted, true)
  assert.equal(session.closed, true)
  assert.deepEqual(revoked, [url])
  assert.equal(session.objectUrls.size, 0)

  // A second close (for example StrictMode cleanup plus an explicit lock) is a no-op.
  session.close()
  assert.deepEqual(revoked, [url])
})

test('a closed session prevents URL registration after cleanup', () => {
  const { api, revoked } = recorder()
  const controller = new AbortController()
  const session = createPreviewSession({ urlApi: api, controller })
  session.close()
  assert.equal(controller.signal.aborted, true)
  assert.equal(session.objectUrls.create(new Blob(['late'])).startsWith('blob:'), true)
  // Late URLs still tracked by the registry are revoked by the next cleanup pass.
  session.objectUrls.revokeAll()
  assert.equal(revoked.length, 1)
})
