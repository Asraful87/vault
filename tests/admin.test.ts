import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clientSummary, expiryAlerts, newPin, timeline, type Upload } from '../src/lib/admin.ts'

const upload = (id: string, status: Upload['status'], at: string): Upload => ({ id, guest_name: 'Sam', file_name: 'a.pdf', bytes: 10, created_at: at, status })
const file = (id: string, expiry: string | null) => ({ id, name: id, bytes: 1, folder: false, status: 'complete', created: '2026-01-01', updated: '2026-01-01', expiry })

test('PINs are four digits', () => assert.match(newPin(), /^\d{4}$/))
test('client summary counts all and waiting uploads', () => {
  assert.deepEqual(clientSummary([upload('1', 'ready', '2026-01-02'), upload('2', 'removed', '2026-01-03')]), [{ name: 'Sam', files: 2, waiting: 1, bytes: 20, last: '2026-01-03' }])
})
test('timeline is newest first', () => assert.equal(timeline([file('x', null)], [upload('1', 'ready', '2026-02-01')])[0].key, 'u-1'))
test('expiry alerts include expired and near dates only', () => {
  assert.deepEqual(expiryAlerts([file('soon', '2026-01-20'), file('old', '2025-12-31'), file('far', '2027-01-01'), file('none', null)], '2026-01-01').map((f) => f.id), ['old', 'soon'])
})

const source = (name: string) => readFileSync(new URL(`../src/components/${name}`, import.meta.url), 'utf8')
test('vault Admin section is the import-only guest inbox', () => {
  const vault = source('CloudVault.tsx')
  assert.match(vault, /cloudSection === 'admin' && <GuestOwnerPanel view="inbox" importOnly/)
  assert.equal(vault.match(/<AdminPage/g)?.length, 1)
  assert.match(vault, /if \(adminOpen\) \{/)
})
test('guest PINs are masked', () => assert.doesNotMatch(source('GuestOwnerPanel.tsx'), /id=\{`guest-pin-\$\{index\}`\}[^>]*type="text"/))
