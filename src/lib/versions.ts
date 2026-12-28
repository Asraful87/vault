import type { CloudMetadata } from './cloudCrypto'

export interface VersionFields { versionSeries?: string; versionArchivedAt?: string | null }
export type Versioned = { record: { id: string }; metadata: CloudMetadata }

const fields = (item: Versioned) => item.metadata as CloudMetadata & VersionFields
export const seriesOf = (item: Versioned) => fields(item).versionSeries ?? item.record.id
export const archivedAt = (item: Versioned) => fields(item).versionArchivedAt ?? null

/** Splits items into current files and previous versions. A series never ends up with no current file. */
export function splitVersions<T extends Versioned>(items: T[]): { current: T[]; previous: T[] } {
  const alive = new Set(items.filter((i) => !archivedAt(i)).map(seriesOf))
  const promoted = new Map<string, T>()
  for (const item of items) {
    const series = seriesOf(item)
    if (alive.has(series)) continue
    const best = promoted.get(series)
    if (!best || (archivedAt(item) ?? '') > (archivedAt(best) ?? '')) promoted.set(series, item)
  }
  const keep = new Set([...promoted.values()])
  return {
    current: items.filter((i) => !archivedAt(i) || keep.has(i)),
    previous: items.filter((i) => archivedAt(i) && !keep.has(i)),
  }
}

/** Previous versions that a retention rule would remove. `previous` belongs to one series. */
export function outsideRetention<T extends Versioned>(previous: T[], keepLast: number, maxDays: number, now = Date.now()): T[] {
  const newestFirst = [...previous].sort((a, b) => (archivedAt(b) ?? '').localeCompare(archivedAt(a) ?? ''))
  return newestFirst.filter((item, index) => (keepLast > 0 && index >= keepLast) || (maxDays > 0 && now - Date.parse(archivedAt(item) ?? '') > maxDays * 86_400_000))
}
