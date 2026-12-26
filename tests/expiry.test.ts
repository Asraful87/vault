import { strict as assert } from 'node:assert'
import { test } from 'node:test'

import {
  parseISODate,
  formatISODate,
  daysBetween,
  daysUntilExpiry,
  getExpiryStatus,
  isExpiringWithin,
  isExpired,
  reminderDue,
  getExpiryLabel,
  normalizeReminderDays,
  DEFAULT_REMINDER_DAYS,
  todayISO,
} from '../src/lib/expiry.ts'

test('parses valid ISO dates', () => {
  const d = parseISODate('2024-02-29')
  assert.ok(d)
  assert.equal(d?.getUTCFullYear(), 2024)
  assert.equal(d?.getUTCMonth(), 1)
  assert.equal(d?.getUTCDate(), 29)
})

test('rejects invalid dates', () => {
  assert.equal(parseISODate('2023-02-29'), null)
  assert.equal(parseISODate('2024-13-01'), null)
  assert.equal(parseISODate('2024-01-32'), null)
  assert.equal(parseISODate(''), null)
  assert.equal(parseISODate('not-a-date'), null)
})

test('formatISODate round-trips', () => {
  const d = new Date(Date.UTC(2024, 0, 5))
  assert.equal(formatISODate(d), '2024-01-05')
})

test('handles leap years', () => {
  assert.ok(parseISODate('2024-02-29'))
  assert.ok(parseISODate('2020-02-29'))
  assert.equal(parseISODate('1900-02-29'), null)
  assert.ok(parseISODate('2000-02-29'))
})

test('daysBetween computes whole-day difference', () => {
  assert.equal(daysBetween('2024-01-01', '2024-01-02'), 1)
  assert.equal(daysBetween('2024-01-02', '2024-01-01'), -1)
  assert.equal(daysBetween('2024-01-01', '2024-01-01'), 0)
})

test('daysBetween returns null for invalid', () => {
  assert.equal(daysBetween('bad', '2024-01-01'), null)
})

test('getExpiryStatus none for missing/invalid', () => {
  assert.equal(getExpiryStatus(null), 'none')
  assert.equal(getExpiryStatus(undefined), 'none')
  assert.equal(getExpiryStatus('bad'), 'none')
})

test('getExpiryStatus expired', () => {
  assert.equal(getExpiryStatus('2020-01-01', '2024-01-01'), 'expired')
})

test('getExpiryStatus today', () => {
  assert.equal(getExpiryStatus('2024-01-01', '2024-01-01'), 'today')
})

test('getExpiryStatus soon', () => {
  assert.equal(getExpiryStatus('2024-01-15', '2024-01-01'), 'soon')
  assert.equal(getExpiryStatus('2024-01-31', '2024-01-01'), 'soon')
})

test('getExpiryStatus valid', () => {
  assert.equal(getExpiryStatus('2024-03-01', '2024-01-01'), 'valid')
})

test('isExpiringWithin boundaries', () => {
  assert.equal(isExpiringWithin('2024-01-08', 7, '2024-01-01'), true)
  assert.equal(isExpiringWithin('2024-01-09', 7, '2024-01-01'), false)
  assert.equal(isExpiringWithin('2023-12-31', 7, '2024-01-01'), false)
})

test('isExpired', () => {
  assert.equal(isExpired('2023-12-31', '2024-01-01'), true)
  assert.equal(isExpired('2024-01-01', '2024-01-01'), false)
})

test('reminderDue fires on matching reminder day', () => {
  assert.equal(reminderDue('2024-01-08', [7, 1, 30, 15], null, '2024-01-01'), true)
})

test('reminderDue does not fire on non-matching day', () => {
  assert.equal(reminderDue('2024-01-09', [7, 1, 30, 15], null, '2024-01-01'), false)
})

test('reminderDue prevents duplicate for same day', () => {
  assert.equal(reminderDue('2024-01-08', [7, 1, 30, 15], 7, '2024-01-01'), false)
})

test('reminderDue does not fire when expired', () => {
  assert.equal(reminderDue('2023-12-31', [7, 1, 30, 15], null, '2024-01-01'), false)
})

test('reminderDue respects custom intervals', () => {
  assert.equal(reminderDue('2024-01-03', [2], null, '2024-01-01'), true)
  assert.equal(reminderDue('2024-01-03', [2], 2, '2024-01-01'), false)
})

test('normalizeReminderDays defaults', () => {
  assert.deepEqual(normalizeReminderDays(undefined), [30, 15, 7, 1])
  assert.deepEqual(normalizeReminderDays([]), [30, 15, 7, 1])
})

test('normalizeReminderDays filters invalid and dedupes', () => {
  assert.deepEqual(normalizeReminderDays([5, 5, 400, -1, '7']), [7, 5])
})

test('getExpiryLabel labels', () => {
  assert.equal(getExpiryLabel('expired', -3), 'Expired 3 days ago')
  assert.equal(getExpiryLabel('today', 0), 'Expires today')
  assert.equal(getExpiryLabel('soon', 5), 'Expires in 5 days')
  assert.equal(getExpiryLabel('none', null), 'No expiry set')
})

test('todayISO returns ISO date', () => {
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(todayISO()))
})
