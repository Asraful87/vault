interface R2ObjectBody {
  body: ReadableStream<Uint8Array> | null
}

interface R2Bucket {
  put(key: string, value: ArrayBuffer): Promise<unknown>
  get(key: string): Promise<R2ObjectBody | null>
  delete(keys: string | string[]): Promise<void>
}

interface CloudEnv {
  VAULT_BUCKET?: R2Bucket
  SUPABASE_URL: string
  SUPABASE_PUBLISHABLE_KEY: string
  VAULT_OWNER_ID: string
}

interface AuthenticatedUser {
  id: string
  accessToken: string
}

interface ChunkRow {
  object_key: string
  ciphertext_bytes: number
  ciphertext_sha256: string
  chunk_index: number
}

interface ItemRow {
  id: string
  item_kind: 'file' | 'folder'
  status: 'uploading' | 'complete' | 'deleting' | 'trashed'
  parent_id: string | null
  parent_indexed: boolean
  chunk_count: number
  chunk_size: number
  data_length: number | string
}

interface CloudListRow {
  id: string
  item_kind: 'file' | 'folder'
  status: 'uploading' | 'complete' | 'deleting' | 'trashed'
  parent_id: string | null
  parent_indexed?: boolean
  chunk_count: number
  chunk_size: number
  data_length: number | string
  encrypted_metadata: string
  metadata_iv: string
  created_at: string
  updated_at?: string
}

class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CHUNK_SIZE = 4 * 1024 * 1024
const MAX_METADATA_LENGTH = 512 * 1024
const MAX_CHUNKS = 1024
const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_REQUESTS = 1200
const RATE_LIMIT_MAX_KEYS = 4096
const rateLimitWindows = new Map<string, { count: number; resetAt: number }>()

function consumeRateLimit(key: string): boolean {
  const now = Date.now()
  const current = rateLimitWindows.get(key)
  if (current && current.resetAt > now) {
    if (current.count >= RATE_LIMIT_REQUESTS) return false
    current.count += 1
    return true
  }
  if (current) rateLimitWindows.delete(key)
  if (rateLimitWindows.size >= RATE_LIMIT_MAX_KEYS) {
    for (const [candidate, window] of rateLimitWindows) {
      if (window.resetAt <= now) rateLimitWindows.delete(candidate)
    }
    if (rateLimitWindows.size >= RATE_LIMIT_MAX_KEYS) return false
  }
  rateLimitWindows.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS })
  return true
}

function responseJson(value: unknown, status = 200): Response {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  })
}

function assertUuid(value: string | undefined): string {
  if (!value || !UUID_PATTERN.test(value)) throw new HttpError(400, 'Invalid item identifier')
  return value
}

function readParentId(body: Record<string, unknown>, itemId: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(body, 'parent_id')) {
    throw new HttpError(400, 'Encrypted parent reference is required')
  }
  if (body.parent_id === null) return null
  if (typeof body.parent_id !== 'string') throw new HttpError(400, 'Invalid parent identifier')
  const parentId = assertUuid(body.parent_id)
  if (parentId === itemId) throw new HttpError(400, 'An item cannot be its own parent')
  return parentId
}

async function assertParentFolder(
  env: CloudEnv,
  user: AuthenticatedUser,
  parentId: string | null,
): Promise<void> {
  if (!parentId) return
  const parent = await requireItem(env, user, parentId)
  if (parent.item_kind !== 'folder' || parent.status !== 'complete') {
    throw new HttpError(409, 'The parent folder is unavailable')
  }
}

function assertRuntimeSupabaseProject(request: Request, env: CloudEnv): void {
  const expectedSupabaseUrl = request.headers.get('X-Vault-Supabase-URL')
  if (!expectedSupabaseUrl || !env.SUPABASE_URL) {
    throw new HttpError(503, 'Cloud Supabase configuration does not match this application build')
  }
  try {
    const expectedUrl = new URL(expectedSupabaseUrl)
    const runtimeUrl = new URL(env.SUPABASE_URL)
    const isLocal = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    const validBaseUrl = (url: URL) => (url.protocol === 'https:' || (url.protocol === 'http:' && isLocal(url)))
      && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/'
    if (!validBaseUrl(expectedUrl) || !validBaseUrl(runtimeUrl)) {
      throw new Error('Invalid Supabase URL')
    }
    if (expectedUrl.origin !== runtimeUrl.origin) {
      throw new HttpError(503, 'Cloud Supabase configuration does not match this application build')
    }
  } catch (cause) {
    if (cause instanceof HttpError) throw cause
    throw new HttpError(503, 'Cloud Supabase configuration is invalid')
  }
}

function assertBase64(value: unknown, expectedBytes?: number): string {
  if (typeof value !== 'string' || value.length > MAX_METADATA_LENGTH) {
    throw new HttpError(400, 'Encrypted data is invalid')
  }
  let decoded: Uint8Array
  try {
    decoded = Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
  } catch {
    throw new HttpError(400, 'Encrypted data is invalid')
  }
  if (expectedBytes !== undefined && decoded.byteLength !== expectedBytes) {
    throw new HttpError(400, 'Encrypted data is invalid')
  }
  return value
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get('Content-Length') ?? 0)
  if (contentLength > MAX_METADATA_LENGTH) throw new HttpError(413, 'Request is too large')
  const text = await request.text()
  if (text.length > MAX_METADATA_LENGTH) throw new HttpError(413, 'Request is too large')
  try {
    const body: unknown = JSON.parse(text)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
    return body as Record<string, unknown>
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON')
  }
}

async function readLimitedBody(request: Request, maximumBytes: number): Promise<ArrayBuffer> {
  if (!request.body) return new ArrayBuffer(0)
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const result = await reader.read()
    if (result.done) break
    total += result.value.byteLength
    if (total > maximumBytes) {
      await reader.cancel()
      throw new HttpError(413, 'Encrypted chunk is too large')
    }
    parts.push(result.value)
  }
  const joined = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.byteLength
  }
  return joined.buffer
}

async function authenticate(request: Request, env: CloudEnv): Promise<AuthenticatedUser> {
  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) throw new HttpError(401, 'Sign in to use cloud storage')
  if (!env.VAULT_BUCKET || !env.VAULT_OWNER_ID || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new HttpError(503, 'Cloud storage is not configured')
  }
  assertRuntimeSupabaseProject(request, env)
  const accessToken = authorization.slice(7)
  const userResponse = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
    headers: {
      apikey: env.SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${accessToken}`,
    },
  })
  if (!userResponse.ok) throw new HttpError(401, 'Your cloud session is invalid or expired')
  const user: unknown = await userResponse.json()
  if (!user || typeof user !== 'object' || !('id' in user) || typeof user.id !== 'string') {
    throw new HttpError(401, 'Your cloud session is invalid or expired')
  }
  if (user.id !== env.VAULT_OWNER_ID) throw new HttpError(403, 'This account is not authorized for this private vault')
  return { id: user.id, accessToken }
}

function summarizeSupabaseError(body: string): string {
  let detail = body.trim()
  try {
    const parsed = JSON.parse(detail) as Record<string, unknown>
    const candidate = parsed.message ?? parsed.details ?? parsed.hint
    if (typeof candidate === 'string') detail = candidate
  } catch {
    // Supabase can return plain text; keep it as-is.
  }
  const compact = detail.replace(/\s+/g, ' ').trim()
  return compact.length > 400 ? `${compact.slice(0, 400)}…` : compact
}

async function supabase(
  env: CloudEnv,
  user: AuthenticatedUser,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  let response: Response | null = null
  let lastDetail = ''
  for (let attempt = 0; attempt < 3; attempt += 1) {
    response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: env.SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${user.accessToken}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    })
    if (response.ok) return response
    lastDetail = await response.text().catch(() => '')
    // Transient Supabase/edge failures should not fail the whole unlock on the first attempt.
    if (![502, 503, 504].includes(response.status) || attempt === 2) break
    await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
  }
  console.error('Supabase request failed', { path, status: response?.status, detail: lastDetail.slice(0, 500) })
  if (!response) throw new HttpError(502, 'Cloud database operation failed')
  if (response.status === 401) throw new HttpError(401, 'Your cloud session is invalid or expired')
  if (response.status === 409) throw new HttpError(409, 'Cloud item conflicts with an existing revision; no data was overwritten')
  if (response.status === 403) {
    const detail = summarizeSupabaseError(lastDetail)
    throw new HttpError(403, `Database authorization rejected this operation${detail ? `: ${detail}` : ''}`)
  }
  const status = response.status === 400 || response.status === 404 ? response.status : 502
  const detail = summarizeSupabaseError(lastDetail)
  throw new HttpError(status, `Cloud database operation failed (${status})${detail ? `: ${detail}` : ''}`)
}

async function selectRows<T>(
  env: CloudEnv,
  user: AuthenticatedUser,
  tableQuery: string,
): Promise<T[]> {
  return await (await supabase(env, user, tableQuery)).json() as T[]
}

async function selectListFallback<T>(
  env: CloudEnv,
  user: AuthenticatedUser,
  fullQuery: string,
  stableQuery: string,
): Promise<T[]> {
  try {
    return await selectRows<T>(env, user, fullQuery)
  } catch (cause) {
    if (!(cause instanceof HttpError) || (cause.status !== 400 && cause.status !== 404)) throw cause
    return await selectRows<T>(env, user, stableQuery)
  }
}

async function selectUnindexedWithFallback(env: CloudEnv, user: AuthenticatedUser): Promise<unknown[]> {
  const full = `cloud_vault_items?owner_id=eq.${user.id}&parent_indexed=eq.false&select=id,item_kind,status,parent_id,parent_indexed,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at,updated_at`
  const withoutUpdatedAt = `cloud_vault_items?owner_id=eq.${user.id}&parent_indexed=eq.false&select=id,item_kind,status,parent_id,parent_indexed,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at`
  const withoutParentIndex = `cloud_vault_items?owner_id=eq.${user.id}&select=id,item_kind,status,parent_id,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at`
  try {
    return await selectRows<unknown>(env, user, full)
  } catch (cause) {
    if (!(cause instanceof HttpError) || (cause.status !== 400 && cause.status !== 404)) throw cause
    try {
      return await selectRows<unknown>(env, user, withoutUpdatedAt)
    } catch (retryCause) {
      if (!(retryCause instanceof HttpError) || (retryCause.status !== 400 && retryCause.status !== 404)) throw retryCause
      return await selectRows<unknown>(env, user, withoutParentIndex)
    }
  }
}

async function requireItem(
  env: CloudEnv,
  user: AuthenticatedUser,
  itemId: string,
): Promise<ItemRow> {
  const rows = await selectRows<ItemRow>(
    env,
    user,
    `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&select=id,item_kind,status,parent_id,parent_indexed,chunk_count,chunk_size,data_length`,
  )
  if (!rows[0]) throw new HttpError(404, 'Cloud item not found')
  return rows[0]
}

async function listChunks(env: CloudEnv, user: AuthenticatedUser, itemId: string): Promise<ChunkRow[]> {
  return selectRows<ChunkRow>(
    env,
    user,
    `cloud_vault_chunks?item_id=eq.${itemId}&owner_id=eq.${user.id}&select=object_key,ciphertext_bytes,ciphertext_sha256,chunk_index&order=chunk_index.asc`,
  )
}

async function listOwnerItems(env: CloudEnv, user: AuthenticatedUser): Promise<ItemRow[]> {
  return selectRows<ItemRow>(
    env,
    user,
    `cloud_vault_items?owner_id=eq.${user.id}&select=id,item_kind,status,parent_id,parent_indexed,chunk_count,chunk_size,data_length`,
  )
}

function subtreeIds(items: ItemRow[], rootId: string): string[] {
  const result = new Set<string>([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const item of items) {
      if (result.has(item.id) || !item.parent_id || !result.has(item.parent_id)) continue
      result.add(item.id)
      changed = true
    }
  }
  return [...result]
}

async function assertMoveTargetValid(
  env: CloudEnv,
  user: AuthenticatedUser,
  itemId: string,
  parentId: string | null,
): Promise<void> {
  if (parentId === itemId) throw new HttpError(400, 'An item cannot be its own parent')
  if (!parentId) return
  const items = await listOwnerItems(env, user)
  const seen = new Set<string>()
  let cursor: string | null = parentId
  while (cursor && !seen.has(cursor)) {
    if (cursor === itemId) {
      throw new HttpError(409, 'An item cannot be moved into its own descendant')
    }
    seen.add(cursor)
    cursor = items.find((item) => item.id === cursor)?.parent_id ?? null
  }
}

async function deleteObjects(env: CloudEnv, keys: string[]): Promise<void> {
  const bucket = env.VAULT_BUCKET
  if (!bucket) throw new HttpError(503, 'Cloud storage is not configured')
  for (let offset = 0; offset < keys.length; offset += 1000) {
    try {
      await bucket.delete(keys.slice(offset, offset + 1000))
    } catch {
      throw new HttpError(502, 'Cloud object deletion is incomplete; retrying is safe')
    }
  }
}

async function removeTrashedItem(env: CloudEnv, user: AuthenticatedUser, item: ItemRow): Promise<void> {
  if (item.item_kind === 'folder') {
    const items = await listOwnerItems(env, user)
    const ids = subtreeIds(items, item.id)
    for (const id of ids) {
      const row = items.find((entry) => entry.id === id)
      if (!row) throw new HttpError(404, 'Cloud item not found')
      if (row.status !== 'trashed') throw new HttpError(409, 'Permanent delete is blocked while an item is not trashed')
    }
    for (const id of ids) {
      const row = items.find((entry) => entry.id === id)
      if (!row || row.item_kind !== 'file') continue
      const chunks = await listChunks(env, user, id)
      if (chunks.length) await deleteObjects(env, chunks.map((chunk) => chunk.object_key))
    }
    const inList = ids.map((id) => id).join(',')
    const deleted = await supabase(env, user, `cloud_vault_items?owner_id=eq.${user.id}&id=in.(${inList})`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    }).then((response) => response.json() as Promise<Array<{ id: string }>>)
    if (!deleted.length) {
      const remaining = await selectRows<{ id: string }>(
        env,
        user,
        `cloud_vault_items?owner_id=eq.${user.id}&id=in.(${inList})&select=id`,
      )
      if (remaining.length) throw new HttpError(502, 'Encrypted objects were removed but the database records remain; retry permanent deletion to finish')
    }
    return
  }
  if (item.status !== 'trashed') throw new HttpError(409, 'Only trashed items can be permanently deleted')
  const chunks = await listChunks(env, user, item.id)
  if (chunks.length) await deleteObjects(env, chunks.map((chunk) => chunk.object_key))
  const deleted = await supabase(env, user, `cloud_vault_items?id=eq.${item.id}&owner_id=eq.${user.id}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=representation' },
  }).then((response) => response.json() as Promise<Array<{ id: string }>>)
  if (!deleted.length) {
    const remaining = await selectRows<{ id: string }>(
      env,
      user,
      `cloud_vault_items?id=eq.${item.id}&owner_id=eq.${user.id}&select=id`,
    )
    if (remaining.length) throw new HttpError(502, 'Encrypted objects were removed but the database record remains; retry permanent deletion to finish')
  }
}

async function removeItem(env: CloudEnv, user: AuthenticatedUser, itemId: string): Promise<void> {
  let item: ItemRow
  try {
    item = await requireItem(env, user, itemId)
  } catch (cause) {
    if (cause instanceof HttpError && cause.status === 404) return
    throw cause
  }
  if (item.status === 'trashed') {
    await removeTrashedItem(env, user, item)
    return
  }
  if (item.item_kind === 'folder') {
    if (item.status !== 'complete') throw new HttpError(409, 'Folder is not ready to be deleted')
    if (!item.parent_indexed) {
      throw new HttpError(409, 'Folder deletion is blocked until encrypted parent links have been indexed')
    }
    const unindexed = await selectRows<{ id: string }>(
      env,
      user,
      `cloud_vault_items?owner_id=eq.${user.id}&parent_indexed=eq.false&select=id`,
    )
    if (unindexed.length) {
      throw new HttpError(409, 'Folder deletion is blocked until encrypted parent links have been indexed')
    }
    const children = await selectRows<{ id: string }>(
      env,
      user,
      `cloud_vault_items?owner_id=eq.${user.id}&parent_id=eq.${itemId}&select=id`,
    )
    if (children.length) throw new HttpError(409, 'Only empty folders can be deleted')
    const deleted = await supabase(env, user, `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    }).then((response) => response.json() as Promise<Array<{ id: string }>>)
    if (!deleted.length) {
      const current = await selectRows<{ id: string }>(
        env,
        user,
        `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&select=id`,
      )
      if (current.length) throw new HttpError(409, 'Folder is not empty or deletion is not permitted')
    }
    return
  }
  if (item.item_kind !== 'file') throw new HttpError(400, 'Only files and folders can be deleted from cloud storage')
  if (item.status === 'uploading') throw new HttpError(409, 'An unfinished upload must be cancelled instead')
  if (item.status === 'complete') {
    const marked = await supabase(env, user, `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&status=eq.complete`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'deleting', updated_at: new Date().toISOString() }),
    }).then((response) => response.json() as Promise<Array<{ id: string }>>)
    if (!marked.length) {
      const current = await requireItem(env, user, itemId)
      if (current.status !== 'deleting') throw new HttpError(409, 'File deletion could not be started; no objects were removed')
    }
  }
  const chunks = await listChunks(env, user, itemId)
  if (chunks.length) await deleteObjects(env, chunks.map((chunk) => chunk.object_key))
  const deleted = await supabase(env, user, `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=representation' },
  }).then((response) => response.json() as Promise<Array<{ id: string }>>)
  if (!deleted.length) {
    const remaining = await selectRows<{ id: string }>(
      env,
      user,
      `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&select=id`,
    )
    if (remaining.length) {
      throw new HttpError(502, 'Encrypted objects were removed but the database record remains; retry deletion to finish')
    }
  }
}

async function route(request: Request, env: CloudEnv, user: AuthenticatedUser): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname.replace(/^\/api\/cloud\/?/, '')
  const method = request.method.toUpperCase()

  if (path === 'config' && method === 'GET') {
    try {
      const rows = await selectRows<CloudKeyConfigRow>(
        env,
        user,
        `cloud_vault_config?owner_id=eq.${user.id}&select=format_version,kdf_salt,wrapped_vmk,wrap_iv,kdf_iterations,recovery_wrapped_vmk,recovery_iv,pending_kdf_salt,pending_wrapped_vmk,pending_wrap_iv,pending_kdf_iterations`,
      )
      return rows[0] ? responseJson(rows[0]) : responseJson({ exists: false })
    } catch (cause) {
      // Older schemas may predate the pending password-change columns. Unlock only
      // needs the core wrapper; password changes will then fail closed until migrated.
      if (!(cause instanceof HttpError) || (cause.status !== 400 && cause.status !== 404)) throw cause
      const rows = await selectRows<CloudKeyConfigRow>(
        env,
        user,
        `cloud_vault_config?owner_id=eq.${user.id}&select=format_version,kdf_salt,wrapped_vmk,wrap_iv,kdf_iterations,recovery_wrapped_vmk,recovery_iv`,
      )
      return rows[0] ? responseJson(rows[0]) : responseJson({ exists: false })
    }
  }
  if (path === 'config' && method === 'PUT') {
    const existing = await selectRows<{ owner_id: string }>(
      env,
      user,
      `cloud_vault_config?owner_id=eq.${user.id}&select=owner_id`,
    )
    if (existing.length) throw new HttpError(409, 'Cloud vault is already initialized')
    const body = await readJson(request)
    if (body.format_version !== 1 || !Number.isSafeInteger(body.kdf_iterations)
      || (body.kdf_iterations as number) < 100_000 || (body.kdf_iterations as number) > 2_000_000) {
      throw new HttpError(400, 'Cloud key configuration is invalid')
    }
    const values = {
      owner_id: user.id,
      format_version: 1,
      kdf_iterations: body.kdf_iterations,
      kdf_salt: assertBase64(body.kdf_salt, 16),
      wrapped_vmk: assertBase64(body.wrapped_vmk),
      wrap_iv: assertBase64(body.wrap_iv, 12),
      recovery_wrapped_vmk: assertBase64(body.recovery_wrapped_vmk),
      recovery_iv: assertBase64(body.recovery_iv, 12),
    }
    await supabase(env, user, 'cloud_vault_config', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(values),
    })
    return new Response(null, { status: 201 })
  }
  if (path === 'config/pending' && method === 'POST') {
    const body = await readJson(request)
    const rows = await selectRows<CloudKeyConfigRow>(
      env,
      user,
      `cloud_vault_config?owner_id=eq.${user.id}&select=format_version,kdf_salt,wrapped_vmk,wrap_iv,kdf_iterations,recovery_wrapped_vmk,recovery_iv,pending_kdf_salt,pending_wrapped_vmk,pending_wrap_iv,pending_kdf_iterations`,
    )
    if (!rows[0]) throw new HttpError(404, 'Cloud vault has not been initialized')
    if (rows[0].pending_wrapped_vmk) throw new HttpError(409, 'A password change is already pending')
    if (!Number.isSafeInteger(body.kdf_iterations)
      || (body.kdf_iterations as number) < 100_000 || (body.kdf_iterations as number) > 2_000_000) {
      throw new HttpError(400, 'Password wrapper is invalid')
    }
    const updated = await supabase(env, user, `cloud_vault_config?owner_id=eq.${user.id}&pending_wrapped_vmk=is.null`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        pending_kdf_salt: assertBase64(body.kdf_salt, 16),
        pending_wrapped_vmk: assertBase64(body.wrapped_vmk),
        pending_wrap_iv: assertBase64(body.wrap_iv, 12),
        pending_kdf_iterations: body.kdf_iterations,
      }),
    })
    if (!(await updated.json() as unknown[]).length) throw new HttpError(409, 'A password change is already pending')
    return new Response(null, { status: 204 })
  }
  if (path === 'config/finalize' && method === 'POST') {
    const rows = await selectRows<CloudKeyConfigRow>(
      env,
      user,
      `cloud_vault_config?owner_id=eq.${user.id}&select=format_version,kdf_salt,wrapped_vmk,wrap_iv,kdf_iterations,recovery_wrapped_vmk,recovery_iv,pending_kdf_salt,pending_wrapped_vmk,pending_wrap_iv,pending_kdf_iterations`,
    )
    const current = rows[0]
    if (!current?.pending_wrapped_vmk || !current.pending_kdf_salt
      || !current.pending_wrap_iv || !current.pending_kdf_iterations) {
      throw new HttpError(409, 'There is no password change to finalize')
    }
    await supabase(env, user, `cloud_vault_config?owner_id=eq.${user.id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        kdf_salt: current.pending_kdf_salt,
        wrapped_vmk: current.pending_wrapped_vmk,
        wrap_iv: current.pending_wrap_iv,
        kdf_iterations: current.pending_kdf_iterations,
        pending_kdf_salt: null,
        pending_wrapped_vmk: null,
        pending_wrap_iv: null,
        pending_kdf_iterations: null,
      }),
    })
    return new Response(null, { status: 204 })
  }
  if (path === 'config/pending' && method === 'DELETE') {
    await supabase(env, user, `cloud_vault_config?owner_id=eq.${user.id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        pending_kdf_salt: null,
        pending_wrapped_vmk: null,
        pending_wrap_iv: null,
        pending_kdf_iterations: null,
      }),
    })
    return new Response(null, { status: 204 })
  }
  if (path === 'config/recover' && method === 'POST') {
    const body = await readJson(request)
    if (body.format_version !== 1 || !Number.isSafeInteger(body.kdf_iterations)
      || (body.kdf_iterations as number) < 100_000 || (body.kdf_iterations as number) > 2_000_000) {
      throw new HttpError(400, 'Recovered cloud key configuration is invalid')
    }
    const response = await supabase(env, user, `cloud_vault_config?owner_id=eq.${user.id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        kdf_salt: assertBase64(body.kdf_salt, 16),
        wrapped_vmk: assertBase64(body.wrapped_vmk),
        wrap_iv: assertBase64(body.wrap_iv, 12),
        kdf_iterations: body.kdf_iterations,
        recovery_wrapped_vmk: assertBase64(body.recovery_wrapped_vmk),
        recovery_iv: assertBase64(body.recovery_iv, 12),
        pending_kdf_salt: null,
        pending_wrapped_vmk: null,
        pending_wrap_iv: null,
        pending_kdf_iterations: null,
      }),
    })
    if (!(await response.json() as unknown[]).length) throw new HttpError(404, 'Cloud vault has not been initialized')
    return new Response(null, { status: 204 })
  }
  if (path === 'items' && method === 'GET') {
    let rows: CloudListRow[]
    try {
      rows = await selectRows<CloudListRow>(
        env,
        user,
        `cloud_vault_items?owner_id=eq.${user.id}&select=id,item_kind,status,parent_id,parent_indexed,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at,updated_at&order=updated_at.desc`,
      )
    } catch (cause) {
      // Older/dev schemas may not have the newer parent_indexed column or a usable updated_at index.
      // The client does not need those fields for the list, so retry with the stable projection.
      if (!(cause instanceof HttpError) || (cause.status !== 400 && cause.status !== 404)) throw cause
      rows = await selectRows<CloudListRow>(
        env,
        user,
        `cloud_vault_items?owner_id=eq.${user.id}&select=id,item_kind,status,parent_id,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at`,
      )
    }
    return responseJson(rows.filter((item) => item.status === 'complete' || item.status === 'deleting'))
  }
  if (path === 'items/unindexed' && method === 'GET') {
    const rows = await selectUnindexedWithFallback(env, user)
    return responseJson(rows.filter((row) => (row as { status?: string }).status !== 'trashed'))
  }
  if (path === 'items/trash' && method === 'GET') {
    const rows = await selectListFallback<CloudListRow>(
      env,
      user,
      `cloud_vault_items?owner_id=eq.${user.id}&status=eq.trashed&select=id,item_kind,status,parent_id,parent_indexed,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at,updated_at&order=updated_at.asc`,
      `cloud_vault_items?owner_id=eq.${user.id}&status=eq.trashed&select=id,item_kind,status,parent_id,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at`,
    )
    return responseJson(rows)
  }
  if (path === 'items/favorites' && method === 'GET') {
    const favoriteIds = await selectRows<{ item_id: string }>(
      env,
      user,
      `cloud_vault_favorites?owner_id=eq.${user.id}&select=item_id`,
    )
    if (!favoriteIds.length) return responseJson([])
    const inList = favoriteIds.map((row) => row.item_id).join(',')
    const rows = await selectListFallback<CloudListRow>(
      env,
      user,
      `cloud_vault_items?owner_id=eq.${user.id}&id=in.(${inList})&status=eq.complete&select=id,item_kind,status,parent_id,parent_indexed,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at,updated_at&order=created_at.asc`,
      `cloud_vault_items?owner_id=eq.${user.id}&id=in.(${inList})&status=eq.complete&select=id,item_kind,status,parent_id,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at`,
    )
    return responseJson(rows)
  }
  if (path === 'items' && method === 'POST') {
    const body = await readJson(request)
    if (body.item_kind !== 'folder') throw new HttpError(400, 'Only encrypted folders can be created here')
    const id = assertUuid(typeof body.id === 'string' ? body.id : undefined)
    const parentId = readParentId(body, id)
    await assertParentFolder(env, user, parentId)
    const encryptedMetadata = assertBase64(body.encrypted_metadata)
    const metadataIv = assertBase64(body.metadata_iv, 12)
    const existing = await selectRows<{
      item_kind: string
      status: string
      parent_id: string | null
      parent_indexed: boolean
      encrypted_metadata: string
      metadata_iv: string
    }>(
      env,
      user,
      `cloud_vault_items?id=eq.${id}&owner_id=eq.${user.id}&select=item_kind,status,parent_id,parent_indexed,encrypted_metadata,metadata_iv`,
    )
    if (existing[0]) {
      const current = existing[0]
      if (current.item_kind === 'folder' && current.status === 'complete'
        && current.parent_indexed && current.parent_id === parentId
        && current.encrypted_metadata === encryptedMetadata && current.metadata_iv === metadataIv) {
        return new Response(null, { status: 200 })
      }
      throw new HttpError(409, 'Cloud item conflicts with an existing revision; no data was overwritten')
    }
    const payload = {
      id,
      owner_id: user.id,
      item_kind: 'folder',
      parent_id: parentId,
      parent_indexed: true,
      encrypted_metadata: encryptedMetadata,
      metadata_iv: metadataIv,
      status: 'complete',
      chunk_count: 0,
      chunk_size: 0,
      data_length: 0,
    }
    await supabase(env, user, 'cloud_vault_items', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(payload),
    })
    return new Response(null, { status: 201 })
  }
  if (path === 'uploads' && method === 'POST') {
    const body = await readJson(request)
    const id = assertUuid(typeof body.id === 'string' ? body.id : undefined)
    const parentId = readParentId(body, id)
    await assertParentFolder(env, user, parentId)
    if (body.item_kind !== 'file' || !Number.isSafeInteger(body.chunk_count)
      || (body.chunk_count as number) < 1 || (body.chunk_count as number) > MAX_CHUNKS
      || body.chunk_size !== CHUNK_SIZE || !Number.isSafeInteger(body.data_length)
      || (body.data_length as number) < 0
      || (body.chunk_count as number) !== Math.max(1, Math.ceil((body.data_length as number) / CHUNK_SIZE))) {
      throw new HttpError(400, 'File upload manifest is invalid')
    }
    const encryptedMetadata = assertBase64(body.encrypted_metadata)
    const metadataIv = assertBase64(body.metadata_iv, 12)
    const existing = await selectRows<{
      item_kind: string
      status: string
      parent_id: string | null
      parent_indexed: boolean
      encrypted_metadata: string
      metadata_iv: string
      chunk_count: number
      chunk_size: number
      data_length: number
    }>(
      env,
      user,
      `cloud_vault_items?id=eq.${id}&owner_id=eq.${user.id}&select=item_kind,status,parent_id,parent_indexed,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length`,
    )
    if (existing[0]) {
      const current = existing[0]
      if (current.item_kind === 'file' && current.status === 'uploading'
        && current.parent_indexed && current.parent_id === parentId
        && current.encrypted_metadata === encryptedMetadata && current.metadata_iv === metadataIv
        && current.chunk_count === body.chunk_count && current.chunk_size === body.chunk_size
        && Number(current.data_length) === Number(body.data_length)) {
        return new Response(null, { status: 200 })
      }
      throw new HttpError(409, 'Cloud item conflicts with an existing revision; no data was overwritten')
    }
    await supabase(env, user, 'cloud_vault_items', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        id,
        owner_id: user.id,
        item_kind: 'file',
        parent_id: parentId,
        parent_indexed: true,
        encrypted_metadata: encryptedMetadata,
        metadata_iv: metadataIv,
        status: 'uploading',
        chunk_count: body.chunk_count,
        chunk_size: CHUNK_SIZE,
        data_length: body.data_length,
      }),
    })
    return new Response(null, { status: 201 })
  }

  const parentIndex = path.match(/^items\/([0-9a-f-]+)\/parent$/i)
  if (parentIndex && method === 'PATCH') {
    const itemId = assertUuid(parentIndex[1])
    const body = await readJson(request)
    const parentId = readParentId(body, itemId)
    await assertParentFolder(env, user, parentId)
    await assertMoveTargetValid(env, user, itemId, parentId)
    const item = await requireItem(env, user, itemId)
    if (item.parent_indexed) {
      if (item.status !== 'complete') throw new HttpError(409, 'Only completed items can be moved')
      if (item.parent_id === parentId) return new Response(null, { status: 204 })
      const response = await supabase(
        env,
        user,
        `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&id=eq.${itemId}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ parent_id: parentId, updated_at: new Date().toISOString() }),
        },
      )
      const changed = await response.json() as unknown[]
      if (!changed.length) throw new HttpError(409, 'The item parent relationship could not be updated')
      return new Response(null, { status: 204 })
    }
    const response = await supabase(
      env,
      user,
      `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&parent_indexed=eq.false`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ parent_id: parentId, parent_indexed: true }),
      },
    )
    const changed = await response.json() as unknown[]
    if (!changed.length) {
      const current = await requireItem(env, user, itemId)
      if (current.parent_indexed && current.parent_id === parentId) return new Response(null, { status: 204 })
      throw new HttpError(409, 'The encrypted parent relationship could not be indexed')
    }
    return new Response(null, { status: 204 })
  }

  const itemMetadata = path.match(/^items\/([0-9a-f-]+)\/metadata$/i)
  if (itemMetadata && method === 'PATCH') {
    const itemId = assertUuid(itemMetadata[1])
    const body = await readJson(request)
    const encryptedMetadata = assertBase64(body.encrypted_metadata)
    const metadataIv = assertBase64(body.metadata_iv, 12)
    const item = await requireItem(env, user, itemId)
    if (item.status !== 'complete') throw new HttpError(409, 'Only completed items can be renamed')
    const updated = await supabase(env, user, `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&id=eq.${itemId}&status=eq.complete`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ encrypted_metadata: encryptedMetadata, metadata_iv: metadataIv, updated_at: new Date().toISOString() }),
    })
    const changed = await updated.json() as unknown[]
    if (!changed.length) throw new HttpError(409, 'Cloud item conflicts with an existing revision; no data was overwritten')
    return new Response(null, { status: 204 })
  }

  const chunkRoute = path.match(/^uploads\/([0-9a-f-]+)\/chunks\/([0-9]+)$/i)
  if (chunkRoute && method === 'PUT') {
    const itemId = assertUuid(chunkRoute[1])
    const chunkIndex = Number(chunkRoute[2])
    const item = await requireItem(env, user, itemId)
    if (item.item_kind !== 'file' || item.status !== 'uploading' || chunkIndex >= item.chunk_count) {
      throw new HttpError(409, 'Upload is not accepting this chunk')
    }
    const contentLength = Number(request.headers.get('Content-Length') ?? 0)
    if (contentLength > CHUNK_SIZE + 16) throw new HttpError(413, 'Encrypted chunk is too large')
    const bytes = await readLimitedBody(request, CHUNK_SIZE + 16)
    const dataLength = Number(item.data_length)
    const expectedLength = (dataLength === 0 ? 0 : Math.min(CHUNK_SIZE, dataLength - chunkIndex * CHUNK_SIZE)) + 16
    if (bytes.byteLength !== expectedLength) throw new HttpError(400, 'Encrypted chunk length is invalid')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const digestHex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
    const existing = (await listChunks(env, user, itemId)).find((chunk) => chunk.chunk_index === chunkIndex)
    if (existing) {
      if (existing.ciphertext_sha256 === digestHex && existing.ciphertext_bytes === bytes.byteLength) {
        return new Response(null, { status: 204 })
      }
      throw new HttpError(409, 'This chunk already exists with different encrypted content')
    }
    const objectKey = crypto.randomUUID()
    const bucket = env.VAULT_BUCKET
    if (!bucket) throw new HttpError(503, 'Cloud storage is not configured')
    await bucket.put(objectKey, bytes)
    try {
      await supabase(env, user, 'cloud_vault_chunks', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          item_id: itemId,
          owner_id: user.id,
          chunk_index: chunkIndex,
          object_key: objectKey,
          ciphertext_bytes: bytes.byteLength,
          ciphertext_sha256: digestHex,
        }),
      })
    } catch (cause) {
      await bucket.delete(objectKey)
      if (cause instanceof HttpError && cause.status === 502) throw new HttpError(409, 'This chunk could not be recorded; retry the same encrypted chunk')
      throw cause
    }
    return new Response(null, { status: 201 })
  }

  const uploadCompletion = path.match(/^uploads\/([0-9a-f-]+)\/complete$/i)
  if (uploadCompletion && method === 'POST') {
    const itemId = assertUuid(uploadCompletion[1])
    const item = await requireItem(env, user, itemId)
    if (item.item_kind !== 'file' || item.status !== 'uploading') throw new HttpError(409, 'Upload is no longer active')
    const chunks = await listChunks(env, user, itemId)
    if (chunks.length !== item.chunk_count
      || chunks.some((chunk, index) => chunk.chunk_index !== index)) {
      throw new HttpError(409, 'Upload is incomplete; no file was published')
    }
    await supabase(env, user, `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&status=eq.uploading`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'complete', updated_at: new Date().toISOString() }),
    })
    return new Response(null, { status: 204 })
  }

  const itemChunk = path.match(/^items\/([0-9a-f-]+)\/chunks\/([0-9]+)$/i)
  if (itemChunk && method === 'GET') {
    const itemId = assertUuid(itemChunk[1])
    const item = await requireItem(env, user, itemId)
    if (item.status !== 'complete') throw new HttpError(404, 'Cloud file not found')
    const index = Number(itemChunk[2])
    if (!Number.isSafeInteger(index) || index < 0 || index >= item.chunk_count) throw new HttpError(404, 'Encrypted chunk not found')
    const chunk = (await listChunks(env, user, itemId)).find((entry) => entry.chunk_index === index)
    if (!chunk) throw new HttpError(404, 'Encrypted chunk not found')
    const bucket = env.VAULT_BUCKET
    if (!bucket) throw new HttpError(503, 'Cloud storage is not configured')
    const object = await bucket.get(chunk.object_key)
    if (!object?.body) throw new HttpError(502, 'Encrypted file content is unavailable')
    return new Response(object.body, {
      headers: {
        'Cache-Control': 'no-store',
        'Content-Length': String(chunk.ciphertext_bytes),
        'Content-Type': 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  if (path === 'items/favorites' && method === 'GET') {
    const favoriteIds = await selectRows<{ item_id: string }>(
      env,
      user,
      `cloud_vault_favorites?owner_id=eq.${user.id}&select=item_id`,
    )
    if (!favoriteIds.length) return responseJson([])
    const inList = favoriteIds.map((row) => row.item_id).join(',')
    const rows = await selectListFallback<CloudListRow>(
      env,
      user,
      `cloud_vault_items?owner_id=eq.${user.id}&id=in.(${inList})&status=eq.complete&select=id,item_kind,status,parent_id,parent_indexed,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at,updated_at&order=created_at.asc`,
      `cloud_vault_items?owner_id=eq.${user.id}&id=in.(${inList})&status=eq.complete&select=id,item_kind,status,parent_id,encrypted_metadata,metadata_iv,chunk_count,chunk_size,data_length,created_at`,
    )
    return responseJson(rows)
  }
  const itemFavorite = path.match(/^items\/([0-9a-f-]+)\/favorite$/i)
  if (itemFavorite && (method === 'POST' || method === 'DELETE')) {
    const itemId = assertUuid(itemFavorite[1])
    const item = await requireItem(env, user, itemId)
    if (item.status !== 'complete') throw new HttpError(409, 'Only complete items can be favorited')
    if (method === 'DELETE') {
      await supabase(env, user, `cloud_vault_favorites?owner_id=eq.${user.id}&item_id=eq.${itemId}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' },
      })
      return new Response(null, { status: 204 })
    }
    const existing = await selectRows<{ owner_id: string }>(
      env,
      user,
      `cloud_vault_favorites?owner_id=eq.${user.id}&item_id=eq.${itemId}&select=owner_id`,
    )
    if (existing.length) {
      await supabase(env, user, `cloud_vault_favorites?owner_id=eq.${user.id}&item_id=eq.${itemId}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' },
      })
      return new Response(null, { status: 204 })
    }
    await supabase(env, user, 'cloud_vault_favorites', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates' },
      body: JSON.stringify({ owner_id: user.id, item_id: itemId }),
    })
    const check = await selectRows<{ owner_id: string }>(
      env,
      user,
      `cloud_vault_favorites?owner_id=eq.${user.id}&item_id=eq.${itemId}&select=owner_id`,
    )
    if (!check.length) throw new HttpError(409, 'The favorite could not be saved')
    return new Response(null, { status: 201 })
  }
  const itemTrash = path.match(/^items\/([0-9a-f-]+)\/trash$/i)
  if (itemTrash && method === 'POST') {
    const itemId = assertUuid(itemTrash[1])
    const item = await requireItem(env, user, itemId)
    if (item.status === 'trashed') return new Response(null, { status: 204 })
    if (item.status !== 'complete') throw new HttpError(409, 'Only completed items can be moved to trash')
    const items = await listOwnerItems(env, user)
    const ids = subtreeIds(items, item.id)
    for (const id of ids) {
      const row = items.find((entry) => entry.id === id)
      if (!row) throw new HttpError(404, 'Cloud item not found')
      if (row.status !== 'complete') throw new HttpError(409, 'Trash is blocked while an item is not complete')
    }
    const inList = ids.map((id) => id).join(',')
    const updated = await supabase(env, user, `cloud_vault_items?owner_id=eq.${user.id}&id=in.(${inList})`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'trashed', updated_at: new Date().toISOString() }),
    })
    const changed = await updated.json() as unknown[]
    if (!changed.length) throw new HttpError(409, 'The items could not be trashed')
    await supabase(env, user, `cloud_vault_favorites?owner_id=eq.${user.id}&item_id=in.(${inList})`, {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' },
    })
    return new Response(null, { status: 204 })
  }
  const itemRestore = path.match(/^items\/([0-9a-f-]+)\/restore$/i)
  if (itemRestore && method === 'POST') {
    const itemId = assertUuid(itemRestore[1])
    const item = await requireItem(env, user, itemId)
    if (item.status !== 'trashed') throw new HttpError(409, 'Only trashed items can be restored')
    const items = await listOwnerItems(env, user)
    const ids = subtreeIds(items, item.id)
    const idSet = new Set(ids)
    for (const id of ids) {
      const row = items.find((entry) => entry.id === id)
      if (!row) throw new HttpError(404, 'Cloud item not found')
      if (row.status !== 'trashed') throw new HttpError(409, 'Restore is blocked while an item is not trashed')
    }
    for (const id of ids) {
      const row = items.find((entry) => entry.id === id)
      if (!row || row.item_kind !== 'folder' || !row.parent_id || idSet.has(row.parent_id)) continue
      const parent = items.find((entry) => entry.id === row.parent_id)
      if (!parent || parent.status !== 'complete') throw new HttpError(409, 'Restore is blocked because a required parent folder is missing')
    }
    const inList = ids.map((id) => id).join(',')
    const updated = await supabase(env, user, `cloud_vault_items?owner_id=eq.${user.id}&id=in.(${inList})`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'complete', updated_at: new Date().toISOString() }),
    })
    const changed = await updated.json() as unknown[]
    if (!changed.length) throw new HttpError(409, 'The items could not be restored')
    return new Response(null, { status: 204 })
  }

  const itemDelete = path.match(/^items\/([0-9a-f-]+)$/i)
  if (itemDelete && method === 'DELETE') {
    await removeItem(env, user, assertUuid(itemDelete[1]))
    return new Response(null, { status: 204 })
  }
  const uploadDelete = path.match(/^uploads\/([0-9a-f-]+)$/i)
  if (uploadDelete && method === 'DELETE') {
    const itemId = assertUuid(uploadDelete[1])
    const items = await selectRows<ItemRow>(
      env,
      user,
      `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&select=id,item_kind,status,parent_id,parent_indexed,chunk_count,chunk_size,data_length`,
    )
    const item = items[0]
    if (!item) return new Response(null, { status: 204 })
    if (item.item_kind !== 'file' || item.status !== 'uploading') throw new HttpError(409, 'Only an unfinished upload can be cancelled')
    const chunks = await listChunks(env, user, itemId)
    if (chunks.length) await deleteObjects(env, chunks.map((chunk) => chunk.object_key))
    await supabase(env, user, `cloud_vault_items?id=eq.${itemId}&owner_id=eq.${user.id}&status=eq.uploading`, {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' },
    })
    return new Response(null, { status: 204 })
  }

  throw new HttpError(404, 'Cloud API route not found')
}

interface CloudKeyConfigRow {
  format_version: 1
  kdf_salt: string
  wrapped_vmk: string
  wrap_iv: string
  kdf_iterations: number
  recovery_wrapped_vmk: string
  recovery_iv: string
  pending_kdf_salt: string | null
  pending_wrapped_vmk: string | null
  pending_wrap_iv: string | null
  pending_kdf_iterations: number | null
}

export async function onRequest(context: { request: Request; env: CloudEnv }): Promise<Response> {
  const { request, env } = context
  try {
    if (!request.url.includes('/api/cloud')) throw new HttpError(404, 'Cloud API route not found')
    const clientIp = request.headers.get('CF-Connecting-IP') ?? 'unknown'
    if (!consumeRateLimit(`ip:${clientIp}`)) {
      throw new HttpError(429, 'Cloud API rate limit reached; wait before trying again')
    }
    const user = await authenticate(request, env)
    if (!consumeRateLimit(`user:${user.id}`)) {
      throw new HttpError(429, 'Cloud API rate limit reached; wait before trying again')
    }
    return await route(request, env, user)
} catch (cause) {
    if (cause instanceof HttpError) return responseJson({ error: cause.message }, cause.status)
    return responseJson({ error: 'Cloud storage operation failed; try again' }, 500)
  }
}
