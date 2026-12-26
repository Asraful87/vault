export interface NormalizedTag { name: string; color?: string }

export const TAG_LIMIT = 20
export const TAG_NAME_MAX = 32

export function normalizeTagName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function dedupeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const tag of tags) {
    const normalized = normalizeTagName(tag)
    if (!normalized) continue
    if (seen.has(normalized)) continue
    seen.add(normalized)
    result.push(normalized)
  }
  return result
}

export function validateTagName(value: string): { ok: boolean; error?: string } {
  const normalized = normalizeTagName(value)
  if (!normalized) return { ok: false, error: 'Tag name cannot be empty' }
  if (normalized.length > TAG_NAME_MAX) return { ok: false, error: `Tag name must be ${TAG_NAME_MAX} characters or fewer` }
  return { ok: true }
}

export function addTag(tags: readonly string[], tag: string): string[] {
  const normalized = normalizeTagName(tag)
  if (!normalized) return [...tags]
  if (tags.includes(normalized)) return [...tags]
  if (tags.length >= TAG_LIMIT) return [...tags]
  return dedupeTags([...tags, normalized])
}

export function removeTag(tags: readonly string[], tag: string): string[] {
  const normalized = normalizeTagName(tag)
  return tags.filter((entry) => normalizeTagName(entry) !== normalized)
}

export function renameTagEverywhere(items: Array<{ tags?: string[] }>, from: string, to: string): void {
  const source = normalizeTagName(from)
  const target = normalizeTagName(to)
  if (!source || !target || source === target) return
  for (const item of items) {
    if (!item.tags) continue
    item.tags = dedupeTags(item.tags.map((tag) => (normalizeTagName(tag) === source ? target : tag)))
  }
}

export type SortKey = 'name-asc' | 'name-desc' | 'newest' | 'oldest' | 'largest' | 'smallest' | 'type' | 'modified'

export function sortDocuments<T extends { name: string; modified: string; bytes?: number; type?: string; kind?: string }>(
  items: readonly T[],
  key: SortKey,
): T[] {
  const copy = [...items]
  const compareText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' })
  copy.sort((left, right) => {
    switch (key) {
      case 'name-asc': return compareText(left.name, right.name)
      case 'name-desc': return compareText(right.name, left.name)
      case 'newest': return Date.parse(right.modified) - Date.parse(left.modified)
      case 'oldest': return Date.parse(left.modified) - Date.parse(right.modified)
      case 'largest': return (right.bytes ?? 0) - (left.bytes ?? 0)
      case 'smallest': return (left.bytes ?? 0) - (right.bytes ?? 0)
      case 'type': return compareText(left.type ?? '', right.type ?? '')
      case 'modified': return Date.parse(right.modified) - Date.parse(left.modified)
      default: return 0
    }
  })
  return copy
}

export interface FilterState {
  query?: string
  tags?: string[]
  pinned?: boolean | null
  starred?: boolean | null
  category?: string | null
  minSize?: number | null
  maxSize?: number | null
  modifiedAfter?: string | null
}

export function applyFilters<T extends { name: string; tags?: string[]; pinned?: boolean; starred?: boolean; type?: string; bytes?: number; modified: string; trashed?: boolean }>(
  items: readonly T[],
  filter: FilterState,
): T[] {
  return items.filter((item) => {
    if (item.trashed) return false
    if (filter.query) {
      const q = filter.query.toLowerCase()
      if (!item.name.toLowerCase().includes(q) && !(item.tags ?? []).some((tag) => tag.includes(q))) return false
    }
    if (filter.tags && filter.tags.length > 0) {
      const itemTags = item.tags ?? []
      if (!filter.tags.every((tag) => itemTags.includes(tag))) return false
    }
    if (filter.pinned === true && !item.pinned) return false
    if (filter.pinned === false && item.pinned) return false
    if (filter.starred === true && !item.starred) return false
    if (filter.starred === false && item.starred) return false
    if (filter.minSize != null && (item.bytes ?? 0) < filter.minSize) return false
    if (filter.maxSize != null && (item.bytes ?? 0) > filter.maxSize) return false
    if (filter.modifiedAfter) {
      if (Date.parse(item.modified) < Date.parse(filter.modifiedAfter)) return false
    }
    return true
  })
}