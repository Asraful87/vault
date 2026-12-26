/**
 * Mocked authentication boundary tests. These inject a fake Supabase auth
 * client and never contact a live Supabase project or worker.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Session } from '@supabase/supabase-js'
import {
  requestOwnerPasswordReset,
  reduceAuthEvent,
  signInWithOwner,
  type CloudAuthClient,
} from '../src/lib/cloudAuth.ts'

const INVALID_CREDENTIALS = 'Incorrect password or unable to sign in.'
const OWNER_EMAIL = 'owner@example.com'

function createMockClient(options: {
  signInError?: string
  resetError?: string
  throwOnSignIn?: boolean
  throwOnReset?: boolean
} = {}) {
  const calls: Array<{ method: string; email?: string; password?: string; redirectTo?: string }> = []
  const client: CloudAuthClient = {
    async signInWithPassword(credentials) {
      calls.push({ method: 'signIn', email: credentials.email, password: credentials.password })
      if (options.throwOnSignIn) throw new Error('network unavailable')
      if (options.signInError) return { data: { session: null, user: null }, error: { message: options.signInError } }
      const session = { access_token: 'access-token', user: { id: 'owner-uuid' } } as unknown as Session
      return { data: { session, user: null }, error: null }
    },
    async resetPasswordForEmail(email, requestOptions) {
      calls.push({ method: 'reset', email, redirectTo: requestOptions.redirectTo })
      if (options.throwOnReset) throw new Error('network unavailable')
      if (options.resetError) return { data: {}, error: { message: options.resetError } }
      return { data: {}, error: null }
    },
  }
  return { client, calls }
}

const fakeSession = { access_token: 'access-token', user: { id: 'owner-uuid' } } as Session

test('signInWithOwner fails closed without calling Supabase when the owner email is missing', async () => {
  const { client, calls } = createMockClient()
  const result = await signInWithOwner(client, null, 'correct horse')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /not configured with the owner account identity/)
  assert.strictEqual(calls.length, 0)
})

test('signInWithOwner fails closed for a malformed owner email without calling Supabase', async () => {
  const { client, calls } = createMockClient()
  const result = await signInWithOwner(client, 'not-an-email', 'correct horse')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /not configured with the owner account identity/)
  assert.strictEqual(calls.length, 0)
})

test('signInWithOwner rejects an empty password before calling Supabase', async () => {
  const { client, calls } = createMockClient()
  const result = await signInWithOwner(client, OWNER_EMAIL, '')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.strictEqual(result.error, 'Enter your password.')
  assert.strictEqual(calls.length, 0)
})

test('signInWithOwner signs in with the resolved owner email and never persists the password', async () => {
  const { client, calls } = createMockClient()
  const result = await signInWithOwner(client, `  ${OWNER_EMAIL}  `, 'correct horse battery staple')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.strictEqual(result.session.access_token, 'access-token')
  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0]?.email, OWNER_EMAIL)
  assert.strictEqual(calls[0]?.password, 'correct horse battery staple')
  assert.deepEqual(Object.keys(result).sort(), ['ok', 'session'])
  assert.ok(!JSON.stringify(result).includes('correct horse battery staple'))
})

test('signInWithOwner rejects incorrect credentials with a generic error without echoing secrets', async () => {
  const { client, calls } = createMockClient({ signInError: 'Invalid login credentials' })
  const result = await signInWithOwner(client, OWNER_EMAIL, 'wrong password')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.strictEqual(result.error, INVALID_CREDENTIALS)
  assert.ok(!result.error.includes('wrong password'))
  assert.ok(!result.error.includes(OWNER_EMAIL))
  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0]?.password, 'wrong password')
})

test('signInWithOwner treats a thrown auth failure as a generic sign-in error', async () => {
  const { client } = createMockClient({ throwOnSignIn: true })
  const result = await signInWithOwner(client, OWNER_EMAIL, 'whatever')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.strictEqual(result.error, INVALID_CREDENTIALS)
})

test('requestOwnerPasswordReset fails closed without calling Supabase when the owner email is missing', async () => {
  const { client, calls } = createMockClient()
  const result = await requestOwnerPasswordReset(client, null, 'https://example.test')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /not configured with the owner account identity/)
  assert.strictEqual(calls.length, 0)
})

test('requestOwnerPasswordReset requests a reset for the resolved owner email', async () => {
  const { client, calls } = createMockClient()
  const result = await requestOwnerPasswordReset(client, OWNER_EMAIL, 'https://example.test')
  assert.equal(result.ok, true)
  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0]?.method, 'reset')
  assert.strictEqual(calls[0]?.email, OWNER_EMAIL)
  assert.strictEqual(calls[0]?.redirectTo, 'https://example.test')
})

test('requestOwnerPasswordReset reports a generic error on Supabase or network failure', async () => {
  const failing = createMockClient({ resetError: 'email already exists' })
  const result = await requestOwnerPasswordReset(failing.client, OWNER_EMAIL, 'https://example.test')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.strictEqual(result.error, 'Could not request a password reset. Try again later.')
  assert.ok(!result.error.includes('email already exists'))

  const throwing = createMockClient({ throwOnReset: true })
  const thrown = await requestOwnerPasswordReset(throwing.client, OWNER_EMAIL, 'https://example.test')
  assert.equal(thrown.ok, false)
  if (thrown.ok) return
  assert.strictEqual(thrown.error, 'Could not request a password reset. Try again later.')
})

test('reduceAuthEvent clears state on sign-out and missing sessions', () => {
  const current = { session: fakeSession, passwordResetSession: true }
  assert.deepEqual(reduceAuthEvent('SIGNED_OUT', fakeSession, current), { session: null, passwordResetSession: false })
  assert.deepEqual(reduceAuthEvent('SIGNED_IN', null, current), { session: null, passwordResetSession: false })
})

test('reduceAuthEvent enters password-reset mode and preserves the flag on other session events', () => {
  const current = { session: fakeSession, passwordResetSession: false }
  assert.deepEqual(reduceAuthEvent('PASSWORD_RECOVERY', fakeSession, current), { session: fakeSession, passwordResetSession: true })
  assert.deepEqual(reduceAuthEvent('TOKEN_REFRESHED', fakeSession, current), current)
  assert.deepEqual(reduceAuthEvent('SIGNED_IN', fakeSession, current), current)
})

test('source checks: Cloud Vault has no email input and no rendered owner email', () => {
  const source = readFileSync(new URL('../src/components/CloudVault.tsx', import.meta.url), 'utf8')
  assert.ok(!source.includes('type="email"'))
  assert.ok(!source.includes('id="cloud-email"'))
  assert.ok(!source.includes('session.user.email'))
  assert.ok(!source.includes('email: session.user.email'))
  assert.ok(source.includes('signInWithOwner'))
  assert.ok(source.includes('requestOwnerPasswordReset'))
  assert.ok(source.includes("setPassword('')"))
  assert.ok(source.includes('setShowPassword(false)'))
})

test('source checks: the auth boundary performs no browser storage writes', () => {
  const source = readFileSync(new URL('../src/lib/cloudAuth.ts', import.meta.url), 'utf8')
  for (const forbidden of ['localStorage', 'sessionStorage', 'indexedDB', 'document.cookie']) {
    assert.ok(!source.includes(forbidden), `${forbidden} must not be used`)
  }
  const ownerSource = readFileSync(new URL('../src/lib/ownerIdentity.ts', import.meta.url), 'utf8')
  assert.ok(ownerSource.includes('VITE_OWNER_EMAIL'))
})