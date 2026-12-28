import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { onRequest } from '../functions/api/cloud/[[path]].ts'
import {
  encryptCloudBackupManifest,
  readCloudBackupManifest,
} from '../src/lib/cloudBackup.ts'
import {
  bytesToArrayBuffer,
  createCloudKey,
  decryptCloudMetadata,
  decodeRecoveryCredential,
  encodeBase64,
  encryptCloudMetadata,
  recoverCloudKey,
  recoverVmkFromBackup,
  rewrapCloudKey,
  wrapCloudVmkForBackup,
  type CloudMetadata,
} from '../src/lib/cloudCrypto.ts'
import { randomBytes } from '../src/lib/crypto.ts'

const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const otherId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const itemId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const folderId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const childFolderId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const nestedFolderId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const childFileId = '99999999-9999-4999-8999-999999999999'

test('cloud key password change and recovery preserve encrypted metadata', async () => {
  const created = await createCloudKey('Correct horse battery staple 73!', ownerId)
  const metadata: CloudMetadata = {
    kind: 'folder',
    name: 'Private folder',
    modified: '2026-12-21T00:00:00.000Z',
  }
  const encrypted = await encryptCloudMetadata(created.key, ownerId, itemId, metadata)

  assert.deepEqual(
    await decryptCloudMetadata(created.key, ownerId, itemId, 'folder', encrypted.encrypted_metadata, encrypted.metadata_iv),
    metadata,
  )
  await assert.rejects(() => decryptCloudMetadata(
    created.key,
    otherId,
    itemId,
    'folder',
    encrypted.encrypted_metadata,
    encrypted.metadata_iv,
  ))

  const changed = await rewrapCloudKey('Correct horse battery staple 73!', 'Another strong password 84!', ownerId, created.config)
  await assert.rejects(() => rewrapCloudKey('wrong old password', 'unused password 85!', ownerId, created.config))
  assert.deepEqual(
    await decryptCloudMetadata(changed.key, ownerId, itemId, 'folder', encrypted.encrypted_metadata, encrypted.metadata_iv),
    metadata,
  )
  const recovered = await recoverCloudKey(created.recoveryCode, 'Reset account password 96!', ownerId, created.config)
  assert.deepEqual(
    await decryptCloudMetadata(recovered.key, ownerId, itemId, 'folder', encrypted.encrypted_metadata, encrypted.metadata_iv),
    metadata,
  )
  await assert.rejects(() => recoverCloudKey('invalid', 'new password 97!', ownerId, created.config))
  await assert.rejects(
    () => recoverCloudKey('20261228-091638-ABCD-EFGH', 'new password 97!', ownerId, created.config),
    /date\/time stamp/i,
  )
})

test('recovery credential parser accepts padded and URL-safe keys but rejects timestamps', () => {
  const credential = encodeBase64(randomBytes(32))
  const bytes = decodeRecoveryCredential(credential)
  assert.equal(bytes.byteLength, 32)
  const urlSafe = credential.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  assert.deepEqual(decodeRecoveryCredential(urlSafe), bytes)
  assert.throws(() => decodeRecoveryCredential('20261228-091638-ABCD-EFGH'), /date\/time stamp/i)
  assert.throws(() => decodeRecoveryCredential('not-a-key'), /Recovery credential is invalid/i)
})

test('encrypted cloud backup manifest recovers the VMK only with its separate credential', async () => {
  const created = await createCloudKey('Cloud account password 73!', ownerId)
  const backupBytes = randomBytes(32)
  const backupCode = encodeBase64(backupBytes)
  const backupKey = await crypto.subtle.importKey('raw', bytesToArrayBuffer(backupBytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  const vmkWrapper = await wrapCloudVmkForBackup('Cloud account password 73!', ownerId, created.config, backupKey)
  const { header, ciphertext } = await encryptCloudBackupManifest({
    format: 1,
    ownerId,
    items: [],
    chunks: {},
    wrappedVmk: vmkWrapper.wrappedVmk,
    vmkIv: vmkWrapper.iv,
  }, backupKey, ownerId)
  const backupFile = new File([header, ciphertext], 'vault.avcloud')
  const parsed = await readCloudBackupManifest(backupFile, backupCode, ownerId)
  await assert.rejects(
    () => readCloudBackupManifest(backupFile, '20261228-091638-ABCD-EFGH', ownerId),
    /date\/time stamp/i,
  )
  const vmk = await recoverVmkFromBackup(parsed.backupKey, ownerId, parsed.manifest.wrappedVmk, parsed.manifest.vmkIv)
  const restored = await crypto.subtle.importKey('raw', bytesToArrayBuffer(vmk), { name: 'AES-GCM' }, false, ['decrypt'])
  const metadata: CloudMetadata = { kind: 'folder', name: 'Recovered', modified: '2026-12-21T00:00:00.000Z' }
  const encrypted = await encryptCloudMetadata(created.key, ownerId, itemId, metadata)
  assert.deepEqual(
    await decryptCloudMetadata(restored, ownerId, itemId, 'folder', encrypted.encrypted_metadata, encrypted.metadata_iv),
    metadata,
  )
  await assert.rejects(() => readCloudBackupManifest(backupFile, encodeBase64(randomBytes(32)), ownerId))
  backupBytes.fill(0)
  vmk.fill(0)
})

interface DatabaseRow extends Record<string, unknown> {}

function createWorkerHarness(missingSelectColumns: string[] = []) {
  const tables = new Map<string, DatabaseRow[]>([
    ['cloud_vault_items', []],
    ['cloud_vault_chunks', []],
    ['cloud_vault_config', []],
    ['cloud_vault_favorites', []],
  ])
  const objects = new Map<string, ArrayBuffer>()
  const requests: string[] = []
  let authenticatedUserId = ownerId
  let databaseRequests = 0
  let authRequests = 0
  let failNextItemDelete = false
  const originalFetch = globalThis.fetch

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.pathname.endsWith('/auth/v1/user')) {
      authRequests += 1
      return Response.json({ id: authenticatedUserId })
    }
    databaseRequests += 1
    const table = url.pathname.split('/rest/v1/')[1]
    const rows = tables.get(table)
    if (!rows) return new Response('missing table', { status: 404 })
    const method = init?.method ?? 'GET'
    requests.push(`${method} ${url.pathname}${url.search}`)
    const select = url.searchParams.get('select')
    const missing = missingSelectColumns.find((column) => select?.split(',').includes(column))
    if (method === 'GET' && missing) {
      return Response.json({
        code: '42703',
        message: `column ${missing} does not exist`,
        details: null,
        hint: null,
      }, { status: 400 })
    }
    const matches = (row: DatabaseRow) => Array.from(url.searchParams.entries()).every(([key, value]) => {
      if (key === 'select' || key === 'order') return true
      if (value.startsWith('in.(') && value.endsWith(')')) {
        const ids = value.slice(4, -1).split(',').map((part) => part.includes('.eq.') ? part.slice(part.indexOf('.eq.') + 4) : part.replace(/^eq\./, ''))
        return ids.includes(String(row[key]))
      }
      if (value.startsWith('eq.')) return String(row[key]) === value.slice(3)
      if (value === 'is.null') return row[key] === null || row[key] === undefined
      return true
    })
    const project = (row: DatabaseRow) => {
      if (!select) return row
      return Object.fromEntries(select.split(',').map((column) => [column, row[column] ?? null]))
    }
    if (method === 'GET') return Response.json(rows.filter(matches).map(project))
    if (method === 'POST') {
      const body = JSON.parse(String(init?.body)) as DatabaseRow
      if (table === 'cloud_vault_items' && rows.some((row) => row.id === body.id)
        || table === 'cloud_vault_chunks' && rows.some((row) => row.item_id === body.item_id && row.chunk_index === body.chunk_index)
        || table === 'cloud_vault_config' && rows.some((row) => row.owner_id === body.owner_id)) {
        return new Response('duplicate', { status: 409 })
      }
      rows.push(body)
      return new Response(null, { status: 201 })
    }
    if (method === 'PATCH') {
      const changed = rows.filter(matches)
      const body = JSON.parse(String(init?.body)) as DatabaseRow
      for (const row of changed) Object.assign(row, body)
      return init?.headers && new Headers(init.headers).get('Prefer') === 'return=representation'
        ? Response.json(changed)
        : new Response(null, { status: 200 })
    }
    if (method === 'DELETE') {
      const removed = rows.filter(matches)
      if (table === 'cloud_vault_items' && failNextItemDelete) {
        failNextItemDelete = false
        return Response.json({ error: 'simulated database failure' }, { status: 500 })
      }
      if (table === 'cloud_vault_items' && removed.some((row) => row.item_kind === 'folder'
        && (rows.some((child) => child.owner_id === row.owner_id && child.parent_id === row.id)
          || rows.some((unindexed) => unindexed.owner_id === row.owner_id && unindexed.parent_indexed !== true)))) {
        return Response.json({ error: 'folder is not empty or parent index is incomplete' }, { status: 403 })
      }
      tables.set(table, rows.filter((row) => !matches(row)))
      if (table === 'cloud_vault_items') {
        const ids = new Set(removed.map((row) => row.id))
        tables.set('cloud_vault_chunks', (tables.get('cloud_vault_chunks') ?? []).filter((row) => !ids.has(row.item_id)))
      }
      if (init?.headers && new Headers(init.headers).get('Prefer') === 'return=representation') {
        return Response.json(removed)
      }
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 405 })
  }) as typeof fetch

  const env = {
    VAULT_BUCKET: {
      async put(key: string, value: ArrayBuffer) { objects.set(key, value.slice(0)) },
      async get(key: string) {
        const value = objects.get(key)
        return value ? { body: new Response(value).body } : null
      },
      async delete(keys: string | string[]) {
        for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key)
      },
    },
    SUPABASE_URL: 'https://vault-test.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
    VAULT_OWNER_ID: ownerId,
  }

  return {
    env,
    tables,
    objects,
    requests,
    setUser(id: string) { authenticatedUserId = id },
    failNextItemDelete() { failNextItemDelete = true },
    get databaseRequests() { return databaseRequests },
    get authRequests() { return authRequests },
    async request(
      path: string,
      method = 'GET',
      body?: BodyInit,
      contentType?: string,
      expectedSupabaseUrl: string | null = env.SUPABASE_URL,
    ) {
      const headers = new Headers({ Authorization: 'Bearer test-access-token' })
      headers.set('CF-Connecting-IP', '192.0.2.77')
      if (expectedSupabaseUrl) headers.set('X-Vault-Supabase-URL', expectedSupabaseUrl)
      if (contentType) headers.set('Content-Type', contentType)
      return onRequest({
        request: new Request(`https://vault.test/api/cloud${path}`, { method, headers, body }),
        env,
      })
    },
    restoreFetch() { globalThis.fetch = originalFetch },
  }
}

test('cloud Worker rejects requests when the runtime Supabase project differs from the frontend build', async () => {
  const harness = createWorkerHarness()
  try {
    const response = await harness.request('/items', 'GET', undefined, undefined, 'https://production.supabase.co')
    assert.equal(response.status, 503)
    assert.equal(harness.authRequests, 0)
    assert.equal(harness.databaseRequests, 0)

    const missingProject = await harness.request('/items', 'GET', undefined, undefined, null)
    assert.equal(missingProject.status, 503)
    assert.equal(harness.authRequests, 0)
    assert.equal(harness.databaseRequests, 0)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker stores only encrypted chunks, rejects conflicts, and serves the same ciphertext back', async () => {
  const harness = createWorkerHarness()
  try {
    const metadata = btoa('ciphertext metadata')
    const metadataIv = btoa(String.fromCharCode(...new Uint8Array(12)))
    const started = await harness.request('/uploads', 'POST', JSON.stringify({
      id: itemId,
      item_kind: 'file',
      parent_id: null,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
      chunk_count: 1,
      chunk_size: 4 * 1024 * 1024,
      data_length: 3,
    }), 'application/json')
    assert.equal(started.status, 201)
    const encryptedChunk = Uint8Array.from({ length: 19 }, (_, index) => index + 1)
    const chunkUpload = await harness.request(`/uploads/${itemId}/chunks/0`, 'PUT', encryptedChunk)
    assert.equal(chunkUpload.status, 201)
    const completed = await harness.request(`/uploads/${itemId}/complete`, 'POST', '{}', 'application/json')
    assert.equal(completed.status, 204)

    const list = await harness.request('/items')
    assert.equal(list.status, 200)
    const records = await list.json() as Array<{ id: string; encrypted_metadata: string }>
    assert.equal(records.length, 1)
    assert.equal(records[0].id, itemId)
    assert.equal(records[0].encrypted_metadata, metadata)
    assert.equal(JSON.stringify(records).includes('Private file name'), false)

    const download = await harness.request(`/items/${itemId}/chunks/0`)
    assert.equal(download.status, 200)
    assert.deepEqual(new Uint8Array(await download.arrayBuffer()), encryptedChunk)

    const conflict = await harness.request('/uploads', 'POST', JSON.stringify({
      id: itemId,
      item_kind: 'file',
      parent_id: null,
      encrypted_metadata: btoa('different metadata'),
      metadata_iv: metadataIv,
      chunk_count: 1,
      chunk_size: 4 * 1024 * 1024,
      data_length: 3,
    }), 'application/json')
    assert.equal(conflict.status, 409)

    const deleted = await harness.request(`/items/${itemId}`, 'DELETE')
    assert.equal(deleted.status, 204)
    assert.equal(harness.objects.size, 0)
    assert.equal(harness.tables.get('cloud_vault_items')?.length, 0)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker creates nested folders, validates parent relationships, and ignores client-supplied owner IDs', async () => {
  const harness = createWorkerHarness()
  try {
    const metadata = btoa('encrypted folder metadata')
    const metadataIv = btoa(String.fromCharCode(...new Uint8Array(12)))
    const invalidFolderId = '12121212-1212-4121-8121-121212121212'
    const missingFolderId = '34343434-3434-4434-8434-343434343434'
    for (const [id, parentId, bodyOwner] of [
      [folderId, null, otherId],
      [childFolderId, folderId, undefined],
      [nestedFolderId, childFolderId, undefined],
    ] as const) {
      const created = await harness.request('/items', 'POST', JSON.stringify({
        id,
        item_kind: 'folder',
        parent_id: parentId,
        owner_id: bodyOwner,
        encrypted_metadata: metadata,
        metadata_iv: metadataIv,
      }), 'application/json')
      assert.equal(created.status, 201)
    }
    assert.deepEqual(
      (harness.tables.get('cloud_vault_items') ?? []).map((row) => [row.id, row.parent_id, row.owner_id]),
      [
        [folderId, null, ownerId],
        [childFolderId, folderId, ownerId],
        [nestedFolderId, childFolderId, ownerId],
      ],
    )

    const selfParent = await harness.request('/items', 'POST', JSON.stringify({
      id: invalidFolderId,
      item_kind: 'folder',
      parent_id: invalidFolderId,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')
    assert.equal(selfParent.status, 400)

    const missingParent = await harness.request('/items', 'POST', JSON.stringify({
      id: invalidFolderId,
      item_kind: 'folder',
      parent_id: missingFolderId,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')
    assert.equal(missingParent.status, 404)

    const upload = await harness.request('/uploads', 'POST', JSON.stringify({
      id: childFileId,
      item_kind: 'file',
      parent_id: nestedFolderId,
      chunk_count: 1,
      chunk_size: 4 * 1024 * 1024,
      data_length: 1,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')
    assert.equal(upload.status, 201)
    assert.equal((await harness.request(`/uploads/${childFileId}/chunks/0`, 'PUT', new Uint8Array(17))).status, 201)
    assert.equal((await harness.request(`/uploads/${childFileId}/complete`, 'POST', '{}', 'application/json')).status, 204)

    const fileAsParent = await harness.request('/items', 'POST', JSON.stringify({
      id: invalidFolderId,
      item_kind: 'folder',
      parent_id: childFileId,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')
    assert.equal(fileAsParent.status, 409)

    const indexedReparent = await harness.request(`/items/${childFolderId}/parent`, 'PATCH', JSON.stringify({
      parent_id: nestedFolderId,
    }), 'application/json')
    assert.equal(indexedReparent.status, 409)

    const databaseRequestsBefore = harness.databaseRequests
    harness.setUser(otherId)
    assert.equal((await harness.request('/items')).status, 403)
    assert.equal((await harness.request(`/items/${folderId}`, 'DELETE')).status, 403)
    assert.equal(harness.databaseRequests, databaseRequestsBefore)

    harness.setUser(ownerId)
    const list = await harness.request('/items')
    assert.equal(list.status, 200)
    assert.equal(harness.tables.get('cloud_vault_items')?.length, 4)
    assert.equal((harness.tables.get('cloud_vault_items') ?? []).every((row) => row.owner_id === ownerId), true)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker refuses direct deletion of folders with nested folders or files', async () => {
  const harness = createWorkerHarness()
  try {
    const metadata = btoa('encrypted folder metadata')
    const metadataIv = btoa(String.fromCharCode(...new Uint8Array(12)))
    for (const [id, parentId] of [[folderId, null], [childFolderId, folderId], [nestedFolderId, childFolderId]] as const) {
      const created = await harness.request('/items', 'POST', JSON.stringify({
        id,
        item_kind: 'folder',
        parent_id: parentId,
        encrypted_metadata: metadata,
        metadata_iv: metadataIv,
      }), 'application/json')
      assert.equal(created.status, 201)
    }
    const upload = await harness.request('/uploads', 'POST', JSON.stringify({
      id: childFileId,
      item_kind: 'file',
      parent_id: nestedFolderId,
      chunk_count: 1,
      chunk_size: 4 * 1024 * 1024,
      data_length: 1,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')
    assert.equal(upload.status, 201)
    assert.equal((await harness.request(`/uploads/${childFileId}/chunks/0`, 'PUT', new Uint8Array(17))).status, 201)
    assert.equal((await harness.request(`/uploads/${childFileId}/complete`, 'POST', '{}', 'application/json')).status, 204)

    assert.equal((await harness.request(`/items/${folderId}`, 'DELETE')).status, 409)
    assert.equal((await harness.request(`/items/${childFolderId}`, 'DELETE')).status, 409)
    assert.equal(harness.objects.size, 1)

    assert.equal((await harness.request(`/items/${childFileId}`, 'DELETE')).status, 204)
    assert.equal((await harness.request(`/items/${nestedFolderId}`, 'DELETE')).status, 204)
    assert.equal((await harness.request(`/items/${childFolderId}`, 'DELETE')).status, 204)
    assert.equal((await harness.request(`/items/${folderId}`, 'DELETE')).status, 204)
    assert.equal(harness.tables.get('cloud_vault_items')?.length, 0)
    assert.equal(harness.objects.size, 0)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker backfills legacy parent indexes and blocks deletion while any item is unindexed', async () => {
  const harness = createWorkerHarness()
  try {
    const metadata = btoa('encrypted folder metadata')
    const metadataIv = btoa(String.fromCharCode(...new Uint8Array(12)))
    assert.equal((await harness.request('/items', 'POST', JSON.stringify({
      id: folderId,
      item_kind: 'folder',
      parent_id: null,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')).status, 201)

    harness.tables.get('cloud_vault_items')?.push({
      id: childFolderId,
      owner_id: ownerId,
      item_kind: 'folder',
      parent_id: null,
      parent_indexed: false,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
      status: 'complete',
      chunk_count: 0,
      chunk_size: 0,
      data_length: 0,
    })
    const unindexed = await harness.request('/items/unindexed')
    assert.equal(unindexed.status, 200)
    assert.deepEqual((await unindexed.json() as Array<{ id: string }>).map((item) => item.id), [childFolderId])
    assert.equal((await harness.request(`/items/${folderId}`, 'DELETE')).status, 409)
    assert.equal((await harness.request(`/items/${childFolderId}/parent`, 'PATCH', JSON.stringify({
      parent_id: folderId,
    }), 'application/json')).status, 204)
    assert.deepEqual(await (await harness.request('/items/unindexed')).json(), [])
    assert.equal((await harness.request(`/items/${folderId}`, 'DELETE')).status, 409)
    assert.equal((await harness.request(`/items/${childFolderId}`, 'DELETE')).status, 204)
    assert.equal((await harness.request(`/items/${folderId}`, 'DELETE')).status, 204)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker keeps failed file deletions retryable after R2 objects were removed', async () => {
  const harness = createWorkerHarness()
  try {
    const metadata = btoa('encrypted file metadata')
    const metadataIv = btoa(String.fromCharCode(...new Uint8Array(12)))
    assert.equal((await harness.request('/uploads', 'POST', JSON.stringify({
      id: itemId,
      item_kind: 'file',
      parent_id: null,
      chunk_count: 1,
      chunk_size: 4 * 1024 * 1024,
      data_length: 1,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')).status, 201)
    assert.equal((await harness.request(`/uploads/${itemId}/chunks/0`, 'PUT', new Uint8Array(17))).status, 201)
    assert.equal((await harness.request(`/uploads/${itemId}/complete`, 'POST', '{}', 'application/json')).status, 204)

    harness.failNextItemDelete()
    const failed = await harness.request(`/items/${itemId}`, 'DELETE')
    assert.equal(failed.status, 502)
    assert.equal(harness.objects.size, 0)
    assert.equal(harness.tables.get('cloud_vault_items')?.[0]?.status, 'deleting')
    assert.equal(harness.tables.get('cloud_vault_chunks')?.length, 1)

    const pending = await harness.request('/items')
    assert.equal((await pending.json() as Array<{ id: string; status: string }>)[0]?.status, 'deleting')
    assert.equal((await harness.request(`/items/${itemId}`, 'DELETE')).status, 204)
    assert.equal(harness.tables.get('cloud_vault_items')?.length, 0)
    assert.equal(harness.tables.get('cloud_vault_chunks')?.length, 0)
    assert.equal(harness.objects.size, 0)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker falls back to stable projections when optional item columns are missing', async () => {
  const harness = createWorkerHarness(['updated_at'])
  try {
    const metadata = btoa('encrypted folder metadata')
    const metadataIv = btoa(String.fromCharCode(...new Uint8Array(12)))
    assert.equal((await harness.request('/items', 'POST', JSON.stringify({
      id: folderId,
      item_kind: 'folder',
      parent_id: null,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')).status, 201)
    assert.equal((await harness.request('/uploads', 'POST', JSON.stringify({
      id: itemId,
      item_kind: 'file',
      parent_id: folderId,
      chunk_count: 1,
      chunk_size: 4 * 1024 * 1024,
      data_length: 1,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')).status, 201)
    assert.equal((await harness.request(`/uploads/${itemId}/chunks/0`, 'PUT', new Uint8Array(17))).status, 201)
    assert.equal((await harness.request(`/uploads/${itemId}/complete`, 'POST', '{}', 'application/json')).status, 204)

    const list = await harness.request('/items')
    assert.equal(list.status, 200)
    const records = await list.json() as Array<Record<string, unknown>>
    assert.deepEqual(records.map((record) => record.id).sort(), [itemId, folderId])
    assert.equal(records.some((record) => 'updated_at' in record), false)

    assert.deepEqual(await (await harness.request('/items/unindexed')).json(), [])

    assert.equal((await harness.request(`/items/${itemId}/favorite`, 'POST', '{}', 'application/json')).status, 201)
    const favorites = await harness.request('/items/favorites')
    assert.equal(favorites.status, 200)
    const favoriteRecords = await favorites.json() as Array<Record<string, unknown>>
    assert.deepEqual(favoriteRecords.map((record) => record.id), [itemId])
    assert.equal('updated_at' in (favoriteRecords[0] ?? {}), false)

    assert.equal((await harness.request(`/items/${itemId}/trash`, 'POST', '{}', 'application/json')).status, 204)
    const trash = await harness.request('/items/trash')
    assert.equal(trash.status, 200)
    const trashRecords = await trash.json() as Array<Record<string, unknown>>
    assert.deepEqual(trashRecords.map((record) => record.id), [itemId])
    assert.equal(trashRecords.some((record) => 'updated_at' in record), false)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker handles missing parent_indexed for unindexed queries and reports unresolved schema errors', async () => {
  const harness = createWorkerHarness(['parent_indexed', 'updated_at'])
  try {
    harness.tables.get('cloud_vault_items')?.push({
      id: folderId,
      owner_id: ownerId,
      item_kind: 'folder',
      parent_id: null,
      encrypted_metadata: 'metadata',
      metadata_iv: 'iv',
      status: 'complete',
      chunk_count: 0,
      chunk_size: 0,
      data_length: 0,
    })
    const unindexed = await harness.request('/items/unindexed')
    assert.equal(unindexed.status, 200)
    assert.deepEqual((await unindexed.json() as Array<{ id: string }>).map((item) => item.id), [folderId])

    const list = await harness.request('/items')
    assert.equal(list.status, 200)
    assert.deepEqual((await list.json() as Array<{ id: string }>).map((item) => item.id), [folderId])
  } finally {
    harness.restoreFetch()
  }

  const failing = createWorkerHarness(['encrypted_metadata'])
  try {
    const response = await failing.request('/items')
    assert.equal(response.status, 400)
    const body = await response.text()
    assert.match(body, /Cloud database operation failed \(400\)/)
    assert.match(body, /column encrypted_metadata does not exist/)
  } finally {
    failing.restoreFetch()
  }
})

test('cloud Worker falls back to core config columns when pending password-change columns are missing', async () => {
  const harness = createWorkerHarness(['pending_kdf_salt', 'pending_wrapped_vmk', 'pending_wrap_iv', 'pending_kdf_iterations'])
  try {
    harness.tables.get('cloud_vault_config')?.push({
      owner_id: ownerId,
      format_version: 1,
      kdf_salt: 'salt',
      wrapped_vmk: 'wrapped',
      wrap_iv: 'iv',
      kdf_iterations: 100000,
      recovery_wrapped_vmk: 'recovery',
      recovery_iv: 'recovery-iv',
    })
    const response = await harness.request('/config')
    assert.equal(response.status, 200)
    const config = await response.json() as Record<string, unknown>
    assert.equal(config.wrapped_vmk, 'wrapped')
    assert.equal(config.pending_wrapped_vmk, undefined)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker favorites and bulk operations send plain UUIDs in in. filters', async () => {
  const harness = createWorkerHarness()
  try {
    const metadata = btoa('encrypted metadata')
    const metadataIv = btoa(String.fromCharCode(...new Uint8Array(12)))
    assert.equal((await harness.request('/uploads', 'POST', JSON.stringify({
      id: itemId,
      item_kind: 'file',
      parent_id: null,
      chunk_count: 1,
      chunk_size: 4 * 1024 * 1024,
      data_length: 1,
      encrypted_metadata: metadata,
      metadata_iv: metadataIv,
    }), 'application/json')).status, 201)
    assert.equal((await harness.request(`/uploads/${itemId}/chunks/0`, 'PUT', new Uint8Array(17))).status, 201)
    assert.equal((await harness.request(`/uploads/${itemId}/complete`, 'POST', '{}', 'application/json')).status, 204)
    assert.equal((await harness.request(`/items/${itemId}/favorite`, 'POST', '{}', 'application/json')).status, 201)

    const favorites = await harness.request('/items/favorites')
    assert.equal(favorites.status, 200)
    assert.deepEqual((await favorites.json() as Array<{ id: string }>).map((item) => item.id), [itemId])

    const favoritesQuery = harness.requests.find((request) =>
      request.startsWith('GET ') && request.includes('/rest/v1/cloud_vault_items?') && request.includes('id=in.'))
    assert.ok(favoritesQuery)
    assert.match(favoritesQuery, new RegExp(`id=in\\.\\(${itemId}\\)`))
    assert.doesNotMatch(favoritesQuery, /id\.eq\./)

    assert.equal((await harness.request(`/items/${itemId}/trash`, 'POST', '{}', 'application/json')).status, 204)

    const trashPatch = harness.requests.find((request) =>
      request.startsWith('PATCH ') && request.includes('/rest/v1/cloud_vault_items?') && request.includes('id=in.'))
    assert.ok(trashPatch)
    assert.match(trashPatch, new RegExp(`id=in\\.\\(${itemId}\\)`))
    assert.doesNotMatch(trashPatch, /id\.eq\./)

    const favoriteDelete = harness.requests.find((request) =>
      request.startsWith('DELETE ') && request.includes('/rest/v1/cloud_vault_favorites?') && request.includes('item_id=in.'))
    assert.ok(favoriteDelete)
    assert.match(favoriteDelete, new RegExp(`item_id=in\\.\\(${itemId}\\)`))
    assert.doesNotMatch(favoriteDelete, /id\.eq\./)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker rejects unauthenticated, non-owner, and rate-limited requests before storage access', async () => {
  const harness = createWorkerHarness()
  try {
    const unauthenticated = await onRequest({
      request: new Request('https://vault.test/api/cloud/items'),
      env: harness.env,
    })
    assert.equal(unauthenticated.status, 401)

    harness.setUser(otherId)
    const nonOwner = await harness.request('/items')
    assert.equal(nonOwner.status, 403)
    assert.equal(harness.databaseRequests, 0)

    harness.setUser(ownerId)
    let lastStatus = 0
    for (let index = 0; index < 1201; index += 1) {
      const request = new Request('https://vault.test/api/cloud/items', {
        headers: { 'CF-Connecting-IP': '203.0.113.8' },
      })
      lastStatus = (await onRequest({ request, env: harness.env })).status
    }
    assert.equal(lastStatus, 429)
    assert.equal(harness.databaseRequests, 0)
    assert.equal(harness.objects.size, 0)
  } finally {
    harness.restoreFetch()
  }
})

test('cloud Worker fails closed when the environment has no R2 binding', async () => {
  const harness = createWorkerHarness()
  try {
    const response = await onRequest({
      request: new Request('https://vault.test/api/cloud/items', {
        headers: { Authorization: 'Bearer test-access-token' },
      }),
      env: { ...harness.env, VAULT_BUCKET: undefined },
    })
    assert.equal(response.status, 503)
    assert.equal(harness.databaseRequests, 0)
    assert.equal(harness.objects.size, 0)
  } finally {
    harness.restoreFetch()
  }
})
