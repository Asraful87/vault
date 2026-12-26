import { strict as assert } from 'node:assert'
import { test } from 'node:test'

import { findDueReminders, pruneReminderState, currentNotificationPermission } from '../src/lib/reminder.ts'
import type { ReminderState } from '../src/lib/localVault.ts'

test('findDueReminders fires on matching reminder day', () => {
  const items = [{ id: 'a', name: 'Doc A', expiryDate: '2024-01-08', reminderEnabled: true, reminderDays: [7, 1, 30, 15] }]
  const { due, nextState } = findDueReminders(items, {}, '2024-01-01')
  assert.equal(due.length, 1)
  assert.equal(due[0].daysRemaining, 7)
  assert.equal(nextState.a.lastNotifiedDay, 7)
})

test('findDueReminders dedups via state', () => {
  const items = [{ id: 'a', name: 'Doc A', expiryDate: '2024-01-08', reminderEnabled: true, reminderDays: [7, 1, 30, 15] }]
  const state: ReminderState = { a: { lastNotifiedDay: 7, notifiedAt: '2024-01-01' } }
  const { due } = findDueReminders(items, state, '2024-01-01')
  assert.equal(due.length, 0)
})

test('findDueReminders skips disabled reminders', () => {
  const items = [{ id: 'a', name: 'Doc A', expiryDate: '2024-01-08', reminderEnabled: false, reminderDays: [7] }]
  const { due } = findDueReminders(items, {}, '2024-01-01')
  assert.equal(due.length, 0)
})

test('findDueReminders skips expired items', () => {
  const items = [{ id: 'a', name: 'Doc A', expiryDate: '2023-12-31', reminderEnabled: true, reminderDays: [7, 1] }]
  const { due } = findDueReminders(items, {}, '2024-01-01')
  assert.equal(due.length, 0)
})

test('findDueReminders skips saved-search special items', () => {
  const items = [{ id: 's', name: 'Saved Search', expiryDate: '2024-01-08', reminderEnabled: true, reminderDays: [7], savedSearch: true }]
  const { due } = findDueReminders(items, {}, '2024-01-01')
  assert.equal(due.length, 0)
})

test('findDueReminders skips trashed items', () => {
  const items = [{ id: 't', name: 'Trashed', expiryDate: '2024-01-08', reminderEnabled: true, reminderDays: [7], trashed: true }]
  const { due } = findDueReminders(items, {}, '2024-01-01')
  assert.equal(due.length, 0)
})

test('findDueReminders respects custom intervals', () => {
  const items = [{ id: 'a', name: 'Doc A', expiryDate: '2024-01-03', reminderEnabled: true, reminderDays: [2] }]
  const { due } = findDueReminders(items, {}, '2024-01-01')
  assert.equal(due.length, 1)
  assert.equal(due[0].daysRemaining, 2)
})

test('findDueReminders multiple items', () => {
  const items = [
    { id: 'a', name: 'A', expiryDate: '2024-01-08', reminderEnabled: true, reminderDays: [7] },
    { id: 'b', name: 'B', expiryDate: '2024-01-02', reminderEnabled: true, reminderDays: [1] },
  ]
  const { due } = findDueReminders(items, {}, '2024-01-01')
  assert.equal(due.length, 2)
})

test('pruneReminderState removes deleted items', () => {
  const state: ReminderState = { a: { lastNotifiedDay: 7, notifiedAt: '2024-01-01' }, b: { lastNotifiedDay: 1, notifiedAt: '2024-01-01' } }
  const next = pruneReminderState(state, new Set(['a']))
  assert.ok(next.a)
  assert.equal(next.b, undefined)
})

test('currentNotificationPermission returns a value', () => {
  const value = currentNotificationPermission()
  assert.ok(typeof value === 'string')
})