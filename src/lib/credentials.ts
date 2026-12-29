/** Credential-change rules. Nothing here stores, logs or persists a password. */
export const MIN_PASSWORD = 12

export function passwordStrength(value: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  const score = [value.length >= MIN_PASSWORD, value.length >= 16, /[a-z]/.test(value) && /[A-Z]/.test(value), /[^a-zA-Z]/.test(value)].filter(Boolean).length as 0 | 1 | 2 | 3 | 4
  return { score, label: ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'][score] }
}

export function validateNewPassword(current: string, next: string, confirm: string): string | null {
  if (!current) return 'Enter your current password.'
  if (next.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters for the new password.`
  if (next === current) return 'The new password must differ from the current one.'
  if (next !== confirm) return 'The new passwords do not match.'
  return null
}

/** In-memory lockout: 5 wrong current passwords pause 30 s, doubling each further miss. Resets on reload. */
export function createLockout(now: () => number = Date.now, free = 5) {
  let misses = 0
  let until = 0
  return {
    remaining: () => Math.max(0, Math.ceil((until - now()) / 1000)),
    fail() {
      misses += 1
      if (misses >= free) until = now() + Math.min(30_000 * 2 ** (misses - free), 15 * 60_000)
    },
    reset() { misses = 0; until = 0 },
  }
}
export const cloudLockout = createLockout()
export const localLockout = createLockout()

export type ChangeResult = { ok: true } | { ok: false; message: string; wrongCurrent?: boolean }

export interface CloudChangeDeps<C> {
  verify(): Promise<{ ok: true; token: string } | { ok: false; error: string }>
  rewrap(): Promise<C>
  savePending(token: string, next: C): Promise<void>
  clearPending(token: string): Promise<void>
  updateAuthPassword(): Promise<{ error: { name?: string; message: string } | null }>
  finalize(token: string): Promise<void>
  signOutOthers(): Promise<{ error: unknown }>
}

export type CloudChangeResult<C> =
  | { ok: true; next: C; finalized: boolean; othersSignedOut: boolean }
  | { ok: false; message: string; wrongCurrent?: boolean }

const UNCERTAIN = 'The server did not confirm the change, so both key wrappers were kept. Sign out, then sign in with the new password; if that fails, use the old one.'

export async function changeCloudCredential<C>(deps: CloudChangeDeps<C>): Promise<CloudChangeResult<C>> {
  let token = ''
  let next: C
  try {
    const verified = await deps.verify()
    if (!verified.ok) return { ok: false, message: verified.error, wrongCurrent: true }
    token = verified.token
    next = await deps.rewrap()
    await deps.savePending(token, next)
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : 'Could not change password.' }
  }
  try {
    const { error } = await deps.updateAuthPassword()
    // A dropped connection may hide a successful update: deleting the pending wrapper could strand the key.
    if (error?.name === 'AuthRetryableFetchError') return { ok: false, message: UNCERTAIN }
    if (error) {
      try { await deps.clearPending(token) } catch { return { ok: false, message: `${error.message} A pending key wrapper could not be cleared; it is cleared at your next unlock.` } }
      return { ok: false, message: error.message }
    }
  } catch {
    return { ok: false, message: UNCERTAIN }
  }
  const finalized = await deps.finalize(token).then(() => true, () => false)
  const othersSignedOut = await deps.signOutOthers().then((r) => !r.error, () => false)
  return { ok: true, next, finalized, othersSignedOut }
}
