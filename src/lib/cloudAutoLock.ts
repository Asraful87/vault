export const CLOUD_AUTO_LOCK_TIMEOUTS = [1, 5, 10, 15, 30] as const
export type CloudAutoLockTimeoutMinutes = (typeof CLOUD_AUTO_LOCK_TIMEOUTS)[number]

export interface CloudAutoLockSettings {
  inactivityMinutes: CloudAutoLockTimeoutMinutes
  lockWhenHidden: boolean
}

export const defaultCloudAutoLockSettings: CloudAutoLockSettings = {
  inactivityMinutes: 5,
  lockWhenHidden: false,
}

export function normalizeCloudAutoLockSettings(value: unknown): CloudAutoLockSettings | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  const minutes = (CLOUD_AUTO_LOCK_TIMEOUTS as readonly unknown[]).find(
    (option) => option === candidate.inactivityMinutes,
  )
  if (!minutes || typeof candidate.lockWhenHidden !== 'boolean') return null
  return {
    inactivityMinutes: minutes as CloudAutoLockTimeoutMinutes,
    lockWhenHidden: candidate.lockWhenHidden,
  }
}

export function cloudAutoLockDelayMs(minutes: CloudAutoLockTimeoutMinutes): number {
  return minutes * 60 * 1000
}
