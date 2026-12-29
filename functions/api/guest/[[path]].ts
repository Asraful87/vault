import { cleanName, fileProblem, looksExecutable, GUEST_MAX_BYTES } from '../../../src/lib/guestRules.ts'

export interface GuestEnv {
  GUEST_BUCKET?: {
    put(key: string, value: ArrayBuffer): Promise<unknown>
    get(key: string): Promise<{ body: ReadableStream<Uint8Array> | null } | null>
    delete(key: string): Promise<void>
  }
  SUPABASE_URL: string
  SUPABASE_PUBLISHABLE_KEY: string
  SUPABASE_SERVICE_ROLE_KEY?: string
  VAULT_OWNER_ID: string
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
const fail = (status: number, error: string) => json({ error }, status)

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function db(env: GuestEnv, path: string, method = 'GET', body?: unknown) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY!
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new Error('database')
  const text = await response.text()
  return text ? JSON.parse(text) : null
}

async function readCapped(request: Request, max: number): Promise<ArrayBuffer | null> {
  const reader = request.body?.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let total = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) { await reader.cancel(); return null }
    parts.push(new Uint8Array(value))
  }
  return new Blob(parts).arrayBuffer()
}

async function isOwner(request: Request, env: GuestEnv): Promise<boolean> {
  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) return false
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: authorization },
  })
  if (!response.ok) return false
  return ((await response.json()) as { id?: string }).id === env.VAULT_OWNER_ID
}

async function ownerRoute(request: Request, env: GuestEnv, path: string): Promise<Response> {
  if (!(await isOwner(request, env))) return fail(403, 'Owner sign-in required')
  const method = request.method
  if (path === 'owner/settings' && method === 'GET') {
    const [row] = await db(env, 'guest_settings?select=enabled,password_hashes,current_index,pins_display')
    const count = Array.isArray(row.password_hashes) ? row.password_hashes.length : 0
    return json({ enabled: row.enabled, hasPassword: count >= 5, nextPassword: count >= 5 ? row.current_index + 1 : null, pins: Array.isArray(row.pins_display) ? row.pins_display : [] })
  }
  if (path === 'owner/settings' && method === 'PUT') {
    const body = (await request.json()) as { enabled?: unknown; password?: unknown; passwords?: unknown }
    const passwords = Array.isArray(body.passwords) ? body.passwords.filter((x): x is string => typeof x === 'string') : (typeof body.password === 'string' && body.password ? [body.password] : null)
    const result = await db(env, 'rpc/guest_configure', 'POST', {
      p_enabled: body.enabled === true,
      p_passwords: passwords && passwords.length ? passwords : null,
    })
    if (result === 'weak') return fail(400, 'Use 4 to 72 characters for all 5 passwords.')
    if (result === 'nopassword') return fail(400, 'Set 5 guest passwords first.')
    // guest_configure turns uploads on when it saves PINs, so restore the "off" choice.
    if (passwords?.length && body.enabled !== true) await db(env, 'rpc/guest_configure', 'POST', { p_enabled: false, p_passwords: null })
    return json({ ok: true })
  }
  if (path === 'owner/history' && method === 'GET') {
    return json(await db(env, 'guest_uploads?status=neq.uploading&select=id,guest_name,file_name,bytes,created_at,status&order=created_at.desc&limit=1000'))
  }
  if (path === 'owner/inbox' && method === 'GET') {
    return json(await db(env, 'guest_uploads?status=eq.ready&select=id,guest_name,file_name,bytes,created_at&order=created_at.desc&limit=500'))
  }
  const id = path.match(/^owner\/files\/([^/]+)$/)?.[1]
  if (id && UUID.test(id) && method === 'GET') {
    const object = await env.GUEST_BUCKET!.get(id)
    if (!object?.body) return fail(404, 'File not found')
    return new Response(object.body, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
  }
  if (id && UUID.test(id) && method === 'DELETE') {
    await env.GUEST_BUCKET!.delete(id)
    await db(env, `guest_uploads?id=eq.${id}`, 'PATCH', { status: 'removed' })
    return json({ ok: true })
  }
  return fail(404, 'Not found')
}

export async function onRequest({ request, env }: { request: Request; env: GuestEnv }): Promise<Response> {
  try {
    if (!env.GUEST_BUCKET || !env.SUPABASE_SERVICE_ROLE_KEY) return fail(503, 'Guest upload is not set up yet.')
    const url = new URL(request.url)
    const path = url.pathname.replace(/^\/api\/guest\/?/, '')
    if (path.startsWith('owner/')) return await ownerRoute(request, env, path)

    if (path === 'login' && request.method === 'POST') {
      const raw = await readCapped(request, 4096)
      const body = JSON.parse(new TextDecoder().decode(raw ?? new ArrayBuffer(0))) as { name?: unknown; password?: unknown }
      const name = cleanName(typeof body.name === 'string' ? body.name : '', 40)
      if (!name || typeof body.password !== 'string' || !body.password) return fail(400, 'Please enter your name and the guest password.')
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
      const result = await db(env, 'rpc/guest_login', 'POST', {
        p_password: body.password,
        p_name: name,
        p_ip: await sha256(`${request.headers.get('CF-Connecting-IP') ?? 'unknown'}|${env.SUPABASE_SERVICE_ROLE_KEY}`),
        p_token_hash: await sha256(token),
      })
      if (result === 'ok') return json({ token, name })
      if (result === 'locked') return fail(429, 'Too many tries. Please wait 15 minutes, then try again.')
      if (result === 'disabled') return fail(403, 'Guest upload is turned off right now.')
      return fail(401, 'That password did not match. Please check it and try again.')
    }

    const token = request.headers.get('X-Guest-Token') ?? ''
    if (path !== 'uploads' || !/^[0-9a-f]{64}$/.test(token)) return fail(401, 'Please sign in again.')
    const hash = await sha256(token)
    const sessions = await db(env, `guest_sessions?token_hash=eq.${hash}&expires_at=gt.${new Date().toISOString()}&select=guest_name`)
    if (!sessions.length) return fail(401, 'Your visit timed out. Please sign in again.')

    if (request.method === 'GET') {
      return json(await db(env, `guest_uploads?session_hash=eq.${hash}&status=neq.uploading&select=id,file_name,bytes,created_at&order=created_at.desc`))
    }
    if (request.method === 'POST') {
      const name = cleanName(url.searchParams.get('name') ?? '', 180)
      const declared = Number(request.headers.get('Content-Length') ?? 0)
      const early = fileProblem(name, declared || 1)
      if (early) return fail(400, early)
      const data = await readCapped(request, GUEST_MAX_BYTES)
      if (!data) return fail(413, 'This file is bigger than 50 MB.')
      const problem = fileProblem(name, data.byteLength) ?? (looksExecutable(new Uint8Array(data)) ? 'Programs and scripts are not allowed.' : null)
      if (problem) return fail(400, problem)
      const slot = await db(env, 'rpc/guest_reserve', 'POST', { p_token_hash: hash, p_file: name, p_bytes: data.byteLength })
      if (slot.status === 'expired') return fail(401, 'Your visit timed out. Please sign in again.')
      if (slot.status !== 'ok') return fail(429, 'The drop-box is full right now. Please tell Ashraful.')
      try {
        await env.GUEST_BUCKET.put(slot.id, data)
        await db(env, `guest_uploads?id=eq.${slot.id}`, 'PATCH', { status: 'ready' })
      } catch (cause) {
        await db(env, `guest_uploads?id=eq.${slot.id}`, 'PATCH', { status: 'removed' })
        throw cause
      }
      return json({ ok: true }, 201)
    }
    return fail(405, 'Not allowed')
  } catch {
    return fail(500, 'Something went wrong. Please try again.')
  }
}
