import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  clearLegacyCloudAuthStorage,
  createCloudAuthController,
  readRememberPreference,
} from '../src/lib/cloudNoStoreAuth.ts'

function createStorageStub(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
    removeItem: (key: string) => {
      values.delete(key)
    },
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size
    },
  }
}

function installStorage(initialSession: Record<string, string> = {}, initialLocal: Record<string, string> = {}) {
  const session = createStorageStub(initialSession)
  const local = createStorageStub(initialLocal)
  const originalSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const originalLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: session })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: local })
  return {
    session,
    local,
    restore() {
      if (originalSession) Object.defineProperty(globalThis, 'sessionStorage', originalSession)
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage
      if (originalLocal) Object.defineProperty(globalThis, 'localStorage', originalLocal)
      else delete (globalThis as { localStorage?: unknown }).localStorage
    },
  }
}

test('cloud auth defaults to memory-only and writes no browser storage', () => {
  const storage = installStorage()
  try {
    const controller = createCloudAuthController()
    controller.storage.setItem('auth-key', 'token')
    assert.equal(controller.storage.getItem('auth-key'), 'token')
    assert.equal(storage.session.getItem('auth-key'), null)
    assert.equal(storage.local.getItem('auth-key'), null)
    assert.equal(readRememberPreference(), false)
  } finally {
    storage.restore()
  }
})

test('cloud auth remembers only in session storage when explicitly enabled', () => {
  const storage = installStorage()
  try {
    const controller = createCloudAuthController()
    controller.setRemember(true)
    controller.storage.setItem('auth-key', 'token')

    assert.equal(controller.storage.getItem('auth-key'), 'token')
    assert.equal(storage.session.getItem('auth-key'), 'token')
    assert.equal(storage.local.getItem('auth-key'), null)
    assert.equal(readRememberPreference(), true)

    const restored = createCloudAuthController()
    assert.equal(restored.storage.getItem('auth-key'), 'token')
  } finally {
    storage.restore()
  }
})

test('disabling cloud remember clears session tokens but keeps the active memory session', () => {
  const storage = installStorage()
  try {
    const controller = createCloudAuthController()
    controller.setRemember(true)
    controller.storage.setItem('auth-key', 'token')

    controller.setRemember(false)

    assert.equal(storage.session.getItem('auth-key'), null)
    assert.equal(controller.storage.getItem('auth-key'), 'token')
    assert.equal(readRememberPreference(), false)
  } finally {
    storage.restore()
  }
})

test('clearing cloud auth removes memory, session, and the remember preference', () => {
  const storage = installStorage()
  try {
    const controller = createCloudAuthController()
    controller.setRemember(true)
    controller.storage.setItem('auth-key', 'token')

    controller.clear()

    assert.equal(controller.storage.getItem('auth-key'), null)
    assert.equal(storage.session.getItem('auth-key'), null)
    assert.equal(readRememberPreference(), false)
  } finally {
    storage.restore()
  }
})

test('legacy cloud cleanup removes old Supabase and sort keys but preserves unrelated data', () => {
  const storage = installStorage({}, {
    'sb-project-auth-token': 'old-session',
    'sb-project-auth-token-user': 'old-user',
    'cloud-sort': 'name',
    unrelated: 'keep-me',
  })
  try {
    clearLegacyCloudAuthStorage('https://project.supabase.co')
    assert.equal(storage.local.getItem('sb-project-auth-token'), null)
    assert.equal(storage.local.getItem('sb-project-auth-token-user'), null)
    assert.equal(storage.local.getItem('cloud-sort'), null)
    assert.equal(storage.local.getItem('unrelated'), 'keep-me')
  } finally {
    storage.restore()
  }
})

test('Cloud Vault source uses custom no-store auth storage and autocomplete off', () => {
  const source = readFileSync(new URL('../src/components/CloudVault.tsx', import.meta.url), 'utf8')
  assert.ok(source.includes('storage: cloudAuthStorage'))
  assert.ok(source.includes('detectSessionInUrl: false'))
  assert.ok(source.includes('persistSession: true'))
  assert.ok(!/localStorage\s*\./.test(source))
  assert.ok(!/sessionStorage\s*\./.test(source))
  assert.ok(source.includes('autoComplete="off"'))
  assert.ok(source.includes('may offer to save this password'))
})

test('local App source avoids browser storage and clears local auth state on lock', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.ok(!/localStorage\s*\./.test(source))
  assert.ok(!/window\.localStorage\s*\./.test(source))
  assert.ok(!/sessionStorage\s*\./.test(source))
  assert.ok(!source.includes('autoComplete="current-password"'))
  assert.ok(!source.includes('autoComplete="new-password"'))
  assert.ok((source.match(/autoComplete="off"/g) ?? []).length >= 4)
  // The master password change fields moved into the shared credential form.
  const form = readFileSync(new URL('../src/components/CredentialForm.tsx', import.meta.url), 'utf8')
  assert.ok(form.includes('autoComplete="off"'))
  assert.doesNotMatch(form, /localStorage|sessionStorage|console\./)
  assert.ok(source.includes('setAvatarFile(null)'))
  assert.ok(source.includes('setShowAvatarEditor(false)'))
  assert.ok(source.includes('setUploadProgress(null)'))
  assert.ok(source.includes('setDownloadProgress(null)'))
  assert.ok(source.includes('setShowMobileMore(false)'))
  assert.ok(source.includes('setDragging(false)'))
})