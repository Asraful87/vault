const REMEMBER_KEY = 'ashraful-cloud-remember'
const AUTH_KEY_PREFIX = 'ashraful-cloud-auth'

export interface CloudAuthStorageState {
  rememberRef: { current: boolean }
  memory: Map<string, string>
  keys: Set<string>
}

export function createCloudAuthStorage(state: CloudAuthStorageState) {
  const read = (key: string): string | null => {
    const memoryValue = state.memory.get(key)
    if (state.rememberRef.current) {
      try {
        const sessionValue = sessionStorage.getItem(key)
        if (sessionValue !== null) return sessionValue
      } catch {
        // Fall back to the in-memory copy when session storage is unavailable.
      }
    }
    return memoryValue ?? null
  }

  const write = (key: string, value: string) => {
    state.memory.set(key, value)
    state.keys.add(key)
    if (state.rememberRef.current) {
      try {
        sessionStorage.setItem(key, value)
      } catch {
        // The in-memory copy remains available for this tab.
      }
    } else {
      try {
        sessionStorage.removeItem(key)
      } catch {
        // Ignore storage blockers; the in-memory copy is still authoritative.
      }
    }
  }

  const remove = (key: string) => {
    state.memory.delete(key)
    state.keys.delete(key)
    try {
      sessionStorage.removeItem(key)
    } catch {
      // Ignore storage blockers.
    }
  }

  return {
    getItem: read,
    setItem: write,
    removeItem: remove,
    clear() {
      for (const key of [...state.keys]) remove(key)
      state.memory.clear()
      state.keys.clear()
    },
  }
}

export interface CloudAuthStorageController {
  storage: ReturnType<typeof createCloudAuthStorage>
  setRemember(enabled: boolean): void
  clearSessionStorage(): void
  clear(): void
}

export function createCloudAuthController(): CloudAuthStorageController {
  const rememberRef = { current: readRememberPreference() }
  const memory = new Map<string, string>()
  const keys = new Set<string>()
  const storage = createCloudAuthStorage({ rememberRef, memory, keys })

  const clearSessionStorage = () => {
    for (const key of [...keys]) {
      try { sessionStorage.removeItem(key) } catch { /* ignore */ }
    }
  }

  return {
    storage,
    setRemember(enabled) {
      rememberRef.current = enabled
      setRememberPreference(enabled)
      if (!enabled) clearSessionStorage()
    },
    clearSessionStorage,
    clear() {
      clearCloudAuthStorage({ rememberRef, memory, keys })
    },
  }
}

export function readRememberPreference(): boolean {
  try {
    return sessionStorage.getItem(REMEMBER_KEY) === 'true'
  } catch {
    return false
  }
}

export function setRememberPreference(enabled: boolean): void {
  try {
    if (enabled) sessionStorage.setItem(REMEMBER_KEY, 'true')
    else sessionStorage.removeItem(REMEMBER_KEY)
  } catch {
    // Remembering is best-effort; the default remains off.
  }
}

export function clearCloudAuthStorage(state: CloudAuthStorageState): void {
  for (const key of [...state.keys]) {
    state.memory.delete(key)
    try {
      sessionStorage.removeItem(key)
    } catch {
      // Ignore storage blockers.
    }
  }
  state.memory.clear()
  state.keys.clear()
  try {
    sessionStorage.removeItem(REMEMBER_KEY)
  } catch {
    // Ignore storage blockers.
  }
}

export function clearLegacyCloudAuthStorage(url: string): void {
  try {
    const projectRef = new URL(url).hostname.split('.')[0]
    const legacyKey = `sb-${projectRef}-auth-token`
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index)
      if (key && (key === legacyKey || key.startsWith(`${legacyKey}-`))) {
        localStorage.removeItem(key)
      }
    }
    localStorage.removeItem('cloud-sort')
  } catch {
    // Storage may be unavailable; the in-memory session still starts clean.
  }
}

export const CLOUD_AUTH_STORAGE_KEY = `${AUTH_KEY_PREFIX}-v1`