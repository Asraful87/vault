import type { Session } from '@supabase/supabase-js'
import { isValidOwnerEmail } from './ownerIdentity.ts'

/**
 * Minimal structural view of the Supabase auth surface used by the Cloud Vault
 * login/reset flows. Injecting it keeps the flows testable with mocks and
 * avoids storing credentials anywhere outside the in-memory request.
 */
export interface CloudAuthClient {
  signInWithPassword(credentials: { email: string; password: string }): Promise<{
    data: { session: Session | null; user: unknown | null }
    error: { message: string } | null
  }>
  resetPasswordForEmail(email: string, options: { redirectTo: string }): Promise<{
    data: unknown
    error: { message: string } | null
  }>
}

export interface CloudAuthFailure {
  ok: false
  error: string
}

export type CloudAuthResult =
  | { ok: true }
  | CloudAuthFailure

export interface CloudSignInSuccess {
  ok: true
  session: Session
}

export type CloudSignInResult = CloudSignInSuccess | CloudAuthFailure

const OWNER_IDENTITY_ERROR = 'This build is not configured with the owner account identity. Contact your administrator.'
const INVALID_CREDENTIALS_ERROR = 'Incorrect password or unable to sign in.'
const RESET_ERROR = 'Could not request a password reset. Try again later.'

/**
 * Validates the fixed owner identity and the password before any Auth call.
 * Returns the trimmed email only when it is configured and well formed.
 */
export function resolveSignInCredentials(
  ownerEmail: string | null | undefined,
  password: string,
): { ok: true; email: string; password: string } | CloudAuthFailure {
  const email = ownerEmail?.trim() ?? ''
  if (!isValidOwnerEmail(email)) return { ok: false, error: OWNER_IDENTITY_ERROR }
  if (password.length === 0) return { ok: false, error: 'Enter your password.' }
  return { ok: true, email, password }
}

/**
 * Signs in with the resolved owner email and the user's password. Supabase
 * Auth remains the only authenticator. Failures are reported without
 * echoing the email or password, and no value is persisted.
 */
export async function signInWithOwner(
  client: CloudAuthClient,
  ownerEmail: string | null | undefined,
  password: string,
): Promise<CloudSignInResult> {
  const credentials = resolveSignInCredentials(ownerEmail, password)
  if (!credentials.ok) return credentials
  try {
    const { data, error } = await client.signInWithPassword({
      email: credentials.email,
      password: credentials.password,
    })
    if (error) return { ok: false, error: INVALID_CREDENTIALS_ERROR }
    if (!data.session) return { ok: false, error: 'Sign-in did not create an authenticated session.' }
    return { ok: true, session: data.session }
  } catch {
    return { ok: false, error: INVALID_CREDENTIALS_ERROR }
  }
}

/**
 * Requests a password reset for the resolved owner email. The reset link is
 * sent by Supabase; this app never receives, logs, or stores it.
 */
export async function requestOwnerPasswordReset(
  client: CloudAuthClient,
  ownerEmail: string | null | undefined,
  redirectTo: string,
): Promise<CloudAuthResult> {
  const email = ownerEmail?.trim() ?? ''
  if (!isValidOwnerEmail(email)) return { ok: false, error: OWNER_IDENTITY_ERROR }
  try {
    const { error } = await client.resetPasswordForEmail(email, { redirectTo })
    if (error) return { ok: false, error: RESET_ERROR }
    return { ok: true }
  } catch {
    return { ok: false, error: RESET_ERROR }
  }
}

export interface AuthSessionState {
  session: Session | null
  passwordResetSession: boolean
}

/**
 * Reduces an Auth state change into the login screen's session/reset flags.
 * SIGNED_OUT or a missing session clears both; PASSWORD_RECOVERY enters reset
 * mode; other session events preserve the current reset flag.
 */
export function reduceAuthEvent(
  event: string,
  session: Session | null,
  current: AuthSessionState,
): AuthSessionState {
  if (event === 'SIGNED_OUT' || !session) return { session: null, passwordResetSession: false }
  if (event === 'PASSWORD_RECOVERY') return { session, passwordResetSession: true }
  return { session, passwordResetSession: current.passwordResetSession }
}