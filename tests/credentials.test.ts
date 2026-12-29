import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changeCloudCredential, createLockout, passwordStrength, validateNewPassword, type CloudChangeDeps } from '../src/lib/credentials.ts'

function mock(over: Partial<CloudChangeDeps<string>> = {}) {
  const calls: string[] = []
  const deps: CloudChangeDeps<string> = {
    verify: async () => ({ ok: true, token: 't' }),
    rewrap: async () => 'wrapped',
    savePending: async () => { calls.push('pending') },
    clearPending: async () => { calls.push('clear') },
    updateAuthPassword: async () => ({ error: null }),
    finalize: async () => { calls.push('finalize') },
    signOutOthers: async () => { calls.push('others'); return { error: null } },
    ...over,
  }
  return { deps, calls }
}

test('success saves pending, finalizes, then signs out other sessions', async () => {
  const { deps, calls } = mock()
  assert.equal((await changeCloudCredential(deps)).ok, true)
  assert.deepEqual(calls, ['pending', 'finalize', 'others'])
})
test('wrong current password changes nothing', async () => {
  const { deps, calls } = mock({ verify: async () => ({ ok: false, error: 'no' }) })
  assert.deepEqual(await changeCloudCredential(deps), { ok: false, message: 'no', wrongCurrent: true })
  assert.deepEqual(calls, [])
})
test('rejected update clears the pending wrapper', async () => {
  const { deps, calls } = mock({ updateAuthPassword: async () => ({ error: { message: 'weak' } }) })
  assert.equal((await changeCloudCredential(deps)).ok, false)
  assert.deepEqual(calls, ['pending', 'clear'])
})
test('uncertain update keeps the pending wrapper', async () => {
  for (const updateAuthPassword of [async () => ({ error: { name: 'AuthRetryableFetchError', message: 'net' } }), async () => { throw new Error('net') }]) {
    const { deps, calls } = mock({ updateAuthPassword })
    assert.equal((await changeCloudCredential(deps)).ok, false)
    assert.deepEqual(calls, ['pending'])
  }
})
test('validation, strength and lockout', () => {
  assert.ok(validateNewPassword('', 'a'.repeat(12), 'a'.repeat(12)))
  assert.ok(validateNewPassword('old', 'short', 'short'))
  assert.ok(validateNewPassword('old', 'a'.repeat(12), 'b'.repeat(12)))
  assert.equal(validateNewPassword('old', 'a'.repeat(12), 'a'.repeat(12)), null)
  assert.equal(passwordStrength('Abcdefgh-1234567').score, 4)
  let now = 0
  const lock = createLockout(() => now)
  for (let i = 0; i < 5; i++) lock.fail()
  assert.equal(lock.remaining(), 30)
  now = 30_000
  lock.fail()
  assert.equal(lock.remaining(), 60)
  lock.reset()
  assert.equal(lock.remaining(), 0)
})
