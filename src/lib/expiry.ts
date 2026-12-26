export type ExpiryStatus = 'expired' | 'today' | 'soon' | 'valid' | 'none'

export const DEFAULT_REMINDER_DAYS = [30, 15, 7, 1]

export function parseISODate(value: string): Date | null {
  if (!value) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
    return null
  }
  return date
}

export function formatISODate(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function todayISO(): string {
  return formatISODate(new Date())
}

export function daysBetween(fromISO: string, toISO: string): number | null {
  const from = parseISODate(fromISO)
  const to = parseISODate(toISO)
  if (!from || !to) return null
  const diff = to.getTime() - from.getTime()
  return Math.round(diff / (24 * 60 * 60 * 1000))
}

export function daysUntilExpiry(expiryDate: string, nowISO?: string): number | null {
  const now = nowISO ?? todayISO()
  return daysBetween(now, expiryDate)
}

export function getExpiryStatus(expiryDate: string | null | undefined, nowISO?: string): ExpiryStatus {
  if (!expiryDate) return 'none'
  const days = daysUntilExpiry(expiryDate, nowISO)
  if (days === null) return 'none'
  if (days < 0) return 'expired'
  if (days === 0) return 'today'
  if (days <= 30) return 'soon'
  return 'valid'
}

export function isExpiringWithin(expiryDate: string, days: number, nowISO?: string): boolean {
  const remaining = daysUntilExpiry(expiryDate, nowISO)
  if (remaining === null) return false
  return remaining >= 0 && remaining <= days
}

export function isExpired(expiryDate: string, nowISO?: string): boolean {
  const remaining = daysUntilExpiry(expiryDate, nowISO)
  if (remaining === null) return false
  return remaining < 0
}

export function reminderDue(
  expiryDate: string,
  reminderDays: number[],
  lastNotifiedDay: number | null,
  nowISO?: string,
): boolean {
  const remaining = daysUntilExpiry(expiryDate, nowISO)
  if (remaining === null || remaining < 0) return false
  if (!reminderDays.includes(remaining)) return false
  if (lastNotifiedDay === remaining) return false
  return true
}

export function getExpiryLabel(status: ExpiryStatus, days: number | null): string {
  switch (status) {
    case 'expired':
      return days === null ? 'Expired' : `Expired ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago`
    case 'today':
      return 'Expires today'
    case 'soon':
      return days === null ? 'Expiring soon' : `Expires in ${days} day${days === 1 ? '' : 's'}`
    case 'valid':
      return days === null ? 'Valid' : `Valid — ${days} days remaining`
    case 'none':
      return 'No expiry set'
  }
}

export function normalizeReminderDays(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_REMINDER_DAYS]
  const days = value
    .map((entry) => (typeof entry === 'number' ? entry : Number(entry)))
    .filter((entry) => Number.isFinite(entry) && entry >= 0 && entry <= 365)
  if (days.length === 0) return [...DEFAULT_REMINDER_DAYS]
  return [...new Set(days)].sort((left, right) => right - left)
}