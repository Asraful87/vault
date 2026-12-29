import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { onRequest } from '../functions/api/guest/[[path]].ts'
import { cleanName, fileProblem, looksExecutable, GUEST_MAX_BYTES } from '../src/lib/guestRules.ts'

const stored: string[] = []
const env = {
  SUPABASE_URL: 'https://db.test', SUPABASE_PUBLISHABLE_KEY: 'pub', SUPABASE_SERVICE_ROLE_KEY: 'svc', VAULT_OWNER_ID: 'owner',
  GUEST_BUCKET: { put: async (k: string) => { stored.push(k) }, get: async () => null, delete: async () => {} },
}
function mock(replies: Record<string, unknown>) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const hit = Object.entries(replies).find(([k]) => String(input).includes(k))
    return hit ? Response.json(hit[1]) : new Response('', { status: 401 })
  }) as typeof fetch
}
const call = (path: string, init?: RequestInit) => onRequest({ request: new Request(`https://x/api/guest/${path}`, init), env })
const token = { 'X-Guest-Token': 'a'.repeat(64) }

test('names cannot traverse and programs are blocked', () => {
  assert.equal(cleanName('../../etc/.passwd', 180), 'passwd')
  assert.equal(cleanName('বাংলা ফাইল.pdf', 180), 'বাংলা ফাইল.pdf'.normalize('NFC'))
  assert.ok(fileProblem('a.EXE', 1))
  assert.ok(fileProblem('a.pdf', GUEST_MAX_BYTES + 1))
  assert.equal(fileProblem('a.pdf', GUEST_MAX_BYTES), null)
  assert.ok(looksExecutable(new Uint8Array([0x4d, 0x5a, 0, 0])))
})

test('owner routes reject anonymous users, guests and other accounts', async () => {
  mock({ '/auth/v1/user': { id: 'intruder' } })
  for (const headers of [{}, token, { Authorization: 'Bearer x' }]) {
    for (const path of ['owner/inbox', 'owner/settings', 'owner/files/00000000-0000-0000-0000-000000000000']) {
      assert.equal((await call(path, { headers })).status, 403)
    }
  }
})

test('wrong password, lockout and expired session', async () => {
  for (const [result, status] of [['wrong', 401], ['locked', 429], ['disabled', 403]] as const) {
    mock({ 'rpc/guest_login': result })
    assert.equal((await call('login', { method: 'POST', body: '{"name":"Sam","password":"nope"}' })).status, status)
  }
  mock({ guest_sessions: [] })
  assert.equal((await call('uploads', { headers: token })).status, 401)
})

test('upload stores under a server id and refuses disguised programs', async () => {
  mock({ guest_sessions: [{ guest_name: 'Sam' }], 'rpc/guest_reserve': { status: 'ok', id: 'server-id' }, guest_uploads: [] })
  const send = (body: string) => call('uploads?name=../note.txt', { method: 'POST', headers: token, body })
  assert.equal((await send('MZ-program')).status, 400)
  assert.equal((await send('hello')).status, 201)
  assert.deepEqual(stored, ['server-id'])
})

test('migration locks guest objects away from browsers', () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261229000000_guest_dropbox.sql', import.meta.url), 'utf8')
  assert.match(sql, /enable row level security/)
  assert.match(sql, /from public, anon, authenticated/)
  assert.doesNotMatch(sql, /create policy|vault_items/)
})
