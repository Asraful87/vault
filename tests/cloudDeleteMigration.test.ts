import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const migration = readFileSync(
  new URL('../supabase/migrations/20261222000000_cloud_delete_safety.sql', import.meta.url),
  'utf8',
)

test('cloud deletion migration adds fail-closed parent indexing and folder-delete enforcement', () => {
  assert.match(migration, /add column parent_id uuid/i)
  assert.match(migration, /add column parent_indexed boolean not null default false/i)
  assert.match(migration, /an indexed vault parent reference is immutable/i)
  assert.match(migration, /vault folder relationships cannot contain cycles/i)
  assert.match(migration, /owner deletes vault items safely/i)
  assert.match(migration, /child\.parent_id = cloud_vault_items\.id/i)
  assert.match(migration, /not unindexed\.parent_indexed/i)
})
