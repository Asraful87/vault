import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { isValidOwnerEmail, resolveOwnerEmail } from '../src/lib/ownerIdentity.ts'

test('resolveOwnerEmail accepts a valid email and trims surrounding whitespace', () => {
  assert.strictEqual(resolveOwnerEmail({ VITE_OWNER_EMAIL: ' owner@example.com ' }), 'owner@example.com')
  assert.strictEqual(resolveOwnerEmail({ VITE_OWNER_EMAIL: 'owner@example.com' }), 'owner@example.com')
})

test('resolveOwnerEmail returns null when the value is missing or blank', () => {
  assert.strictEqual(resolveOwnerEmail(undefined), null)
  assert.strictEqual(resolveOwnerEmail(null), null)
  assert.strictEqual(resolveOwnerEmail({}), null)
  assert.strictEqual(resolveOwnerEmail({ VITE_OWNER_EMAIL: '' }), null)
  assert.strictEqual(resolveOwnerEmail({ VITE_OWNER_EMAIL: '   ' }), null)
})

test('resolveOwnerEmail fails closed on malformed emails instead of returning them', () => {
  for (const value of [
    'not-an-email',
    'a@b',
    'a b@example.com',
    '@example.com',
    'a@',
    'a@b.',
    'a@@example.com',
  ]) {
    assert.strictEqual(resolveOwnerEmail({ VITE_OWNER_EMAIL: value }), null, value)
  }
})

test('isValidOwnerEmail accepts plausible addresses and rejects nullish or malformed values', () => {
  assert.equal(isValidOwnerEmail('owner@example.com'), true)
  assert.equal(isValidOwnerEmail('first.last+tag@sub.example.co'), true)
  assert.equal(isValidOwnerEmail(''), false)
  assert.equal(isValidOwnerEmail('   '), false)
  assert.equal(isValidOwnerEmail(null), false)
  assert.equal(isValidOwnerEmail(undefined), false)
  assert.equal(isValidOwnerEmail('plainaddress'), false)
  assert.equal(isValidOwnerEmail('a@b'), false)
})