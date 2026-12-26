/**
 * Resolves the single owner's internal Supabase authentication identity.
 *
 * The owner email is never displayed in the normal UI and is never a secret;
 * it is supplied through the build environment so no credential is hardcoded
 * in source. Authentication still goes through Supabase Auth.
 *
 * Returns null when the value is missing or malformed so callers fail closed
 * instead of sending null/undefined to Supabase Auth.
 */
export function isValidOwnerEmail(value: string | null | undefined): value is string {
  if (!value) return false
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  // Deliberately small and permissive: reject obvious malformed values without
  // trying to implement full RFC 5322 syntax. Supabase Auth remains the
  // authority on whether the account exists and the password is correct.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
}

export function resolveOwnerEmail(env: { VITE_OWNER_EMAIL?: string } | null | undefined): string | null {
  const value = env?.VITE_OWNER_EMAIL?.trim()
  if (!value) return null
  return isValidOwnerEmail(value) ? value : null
}