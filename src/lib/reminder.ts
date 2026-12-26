import { daysUntilExpiry, normalizeReminderDays, reminderDue } from './expiry.ts'
import type { ReminderState } from './localVault.ts'

export interface ReminderCandidate {
  id: string
  name: string
  expiryDate?: string | null
  reminderEnabled?: boolean
  reminderDays?: number[]
  trashed?: boolean
  savedSearch?: boolean
}

export interface DueReminder {
  id: string
  name: string
  expiryDate: string
  daysRemaining: number
  label: string
}

function reminderLabel(daysRemaining: number): string {
  if (daysRemaining === 0) return 'Expires today'
  if (daysRemaining === 1) return 'Expires tomorrow'
  return `Expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}`
}

/**
 * Pure reminder engine. Given candidate documents, the persisted dedup state,
 * and a reference date (ISO YYYY-MM-DD), returns the reminders that should fire
 * now and the next dedup state. Never mutates inputs.
 */
export function findDueReminders(
  items: readonly ReminderCandidate[],
  state: ReminderState,
  nowISO: string,
): { due: DueReminder[]; nextState: ReminderState } {
  const due: DueReminder[] = []
  const nextState: ReminderState = { ...state }

  for (const item of items) {
    if (item.trashed || item.savedSearch) continue
    if (!item.expiryDate) continue
    if (item.reminderEnabled === false) continue

    const days = daysUntilExpiry(item.expiryDate, nowISO)
    if (days === null) continue
    if (days < 0) continue

    const reminderDays = normalizeReminderDays(item.reminderDays)
    const last = state[item.id]?.lastNotifiedDay ?? null
    if (!reminderDue(item.expiryDate, reminderDays, last, nowISO)) continue

    due.push({
      id: item.id,
      name: item.name,
      expiryDate: item.expiryDate,
      daysRemaining: days,
      label: reminderLabel(days),
    })
    nextState[item.id] = { lastNotifiedDay: days, notifiedAt: nowISO }
  }

  return { due, nextState }
}

export function pruneReminderState(
  state: ReminderState,
  currentIds: ReadonlySet<string>,
): ReminderState {
  const next: ReminderState = {}
  for (const [id, entry] of Object.entries(state)) {
    if (currentIds.has(id)) next[id] = entry
  }
  return next
}

export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'

export function browserNotificationSupport(): boolean {
  return typeof window !== 'undefined' && typeof 'Notification' in window
}

export function currentNotificationPermission(): NotificationPermissionState {
  if (!browserNotificationSupport()) return 'unsupported'
  return (Notification.permission as NotificationPermissionState) ?? 'unsupported'
}

/**
 * Explicit user-initiated permission request. Never called automatically.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (!browserNotificationSupport()) return 'unsupported'
  if (Notification.permission === 'granted') return 'granted'
  if (Notification.permission === 'denied') return 'denied'
  try {
    const outcome = await Notification.requestPermission()
    return (outcome as NotificationPermissionState) ?? 'default'
  } catch {
    return 'denied'
  }
}

/**
 * Attempt a browser notification. Returns true if shown, false if unsupported
 * or denied (caller should fall back to an in-app notice).
 */
export function showBrowserNotification(title: string, body: string): boolean {
  if (currentNotificationPermission() !== 'granted') return false
  try {
    new Notification(title, { body })
    return true
  } catch {
    return false
  }
}
