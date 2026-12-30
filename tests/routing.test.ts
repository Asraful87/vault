import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanUrlFor, isAdminRoute, isGuestRoute, setVaultHoldsAdmin, vaultHoldsAdmin } from '../src/lib/routing.ts'
import { alreadyImported } from '../src/lib/guestImport.ts'

function loc(pathname: string, hash = '') {
  return { pathname, hash, search: '', href: '' }
}

function url(href: string) {
  return cleanUrlFor(new URL(href))
}

test('isGuestRoute matches /guest and /send', () => {
  assert.equal(isGuestRoute(loc('/guest')), true)
  assert.equal(isGuestRoute(loc('/send')), true)
})

test('isGuestRoute matches trailing slashes', () => {
  assert.equal(isGuestRoute(loc('/guest/')), true)
  assert.equal(isGuestRoute(loc('/send/')), true)
})

test('isGuestRoute matches hash route', () => {
  assert.equal(isGuestRoute(loc('/', '#guest')), true)
})

test('isGuestRoute false for other paths', () => {
  assert.equal(isGuestRoute(loc('/')), false)
  assert.equal(isGuestRoute(loc('/admin')), false)
  assert.equal(isGuestRoute(loc('/admin/')), false)
})

test('isAdminRoute matches /admin', () => {
  assert.equal(isAdminRoute(loc('/admin')), true)
  assert.equal(isAdminRoute(loc('/admin/')), true)
})

test('isAdminRoute matches hash route', () => {
  assert.equal(isAdminRoute(loc('/', '#admin')), true)
})

test('isAdminRoute false for guest routes', () => {
  assert.equal(isAdminRoute(loc('/guest')), false)
  assert.equal(isAdminRoute(loc('/send')), false)
})

test('legacy and leftover hashes become clean paths', () => {
  assert.equal(url('https://x.test/#admin'), '/admin')
  assert.equal(url('https://x.test/#guest'), '/guest')
  assert.equal(url('https://x.test/#'), '/')
  assert.equal(url('https://x.test/#access_token=a&type=recovery'), null)
  assert.equal(url('https://x.test/admin'), null)
})

test('only a completed upload counts as already imported', () => {
  const entry = (status: string) => [{ record: { status }, metadata: { migrationSourceId: 'guest:1' } }]
  assert.equal(alreadyImported(entry('complete'), 'guest:1'), true)
  assert.equal(alreadyImported(entry('uploading'), 'guest:1'), false)
})

test('the unlocked-vault hold is off until a vault sets it', () => {
  assert.equal(vaultHoldsAdmin(), false)
  setVaultHoldsAdmin(true)
  assert.equal(vaultHoldsAdmin(), true)
  setVaultHoldsAdmin(false)
})
