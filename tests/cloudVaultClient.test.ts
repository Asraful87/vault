import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { clearSelection, selectVisible, toggleSelection } from '../src/lib/cloudSelection.ts'
import {
  CLOUD_AUTO_LOCK_TIMEOUTS,
  cloudAutoLockDelayMs,
  defaultCloudAutoLockSettings,
  normalizeCloudAutoLockSettings,
} from '../src/lib/cloudAutoLock.ts'

test('toggleSelection adds an unselected id and removes a selected id', () => {
  const first = toggleSelection(new Set<string>(), 'a')
  assert.deepEqual([...first], ['a'])
  const second = toggleSelection(first, 'a')
  assert.deepEqual([...second], [])
  const third = toggleSelection(second, 'b')
  assert.deepEqual([...third], ['b'])
})

test('selectVisible unions the visible ids with the current selection', () => {
  const current = new Set(['a'])
  const next = selectVisible(current, ['b', 'c'])
  assert.deepEqual([...next].sort(), ['a', 'b', 'c'])
})

test('clearSelection returns an empty selection', () => {
  assert.equal(clearSelection().size, 0)
})

test('normalizeCloudAutoLockSettings accepts valid settings and rejects invalid ones', () => {
  assert.deepEqual(normalizeCloudAutoLockSettings({ inactivityMinutes: 10, lockWhenHidden: true }), {
    inactivityMinutes: 10,
    lockWhenHidden: true,
  })
  assert.equal(normalizeCloudAutoLockSettings({ inactivityMinutes: 3, lockWhenHidden: true }), null)
  assert.equal(normalizeCloudAutoLockSettings({ inactivityMinutes: 5 }), null)
  assert.equal(normalizeCloudAutoLockSettings(null), null)
  assert.equal(normalizeCloudAutoLockSettings('settings'), null)
})

test('cloudAutoLockDelayMs converts minutes to milliseconds', () => {
  assert.equal(cloudAutoLockDelayMs(5), 5 * 60 * 1000)
  assert.equal(cloudAutoLockDelayMs(30), 30 * 60 * 1000)
  assert.ok(CLOUD_AUTO_LOCK_TIMEOUTS.includes(5))
  assert.deepEqual(defaultCloudAutoLockSettings, { inactivityMinutes: 5, lockWhenHidden: false })
})
