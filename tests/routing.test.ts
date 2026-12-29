import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAdminRoute, isGuestRoute } from '../src/lib/routing.ts'

function loc(pathname: string, hash = '') {
  return { pathname, hash }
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
