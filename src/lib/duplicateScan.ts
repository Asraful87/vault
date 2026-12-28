export interface DuplicateEntry {
  id: string
  name: string
  bytes: number
  fingerprint: string | null
  status: string
}

export interface DuplicateGroups {
  exact: DuplicateEntry[][]
  possible: DuplicateEntry[][]
}

export function buildDuplicateGroups(entries: DuplicateEntry[]): DuplicateGroups {
  const candidates = entries.filter((entry) => entry.status === 'complete' || entry.status === 'deleting')
  const exactGroups = new Map<string, DuplicateEntry[]>()
  const possibleGroups = new Map<string, DuplicateEntry[]>()
  const byNameAndSize = new Map<string, DuplicateEntry[]>()

  for (const entry of candidates) {
    if (entry.fingerprint) {
      const key = `${entry.bytes}|${entry.fingerprint}`
      const group = exactGroups.get(key) ?? []
      group.push(entry)
      exactGroups.set(key, group)
    }
    const name = entry.name.trim().toLowerCase()
    const key = `${name}|${entry.bytes}`
    const group = byNameAndSize.get(key) ?? []
    group.push(entry)
    byNameAndSize.set(key, group)
  }

  for (const group of byNameAndSize.values()) {
    if (group.length <= 1) continue
    if (group.every((entry) => entry.fingerprint)) continue
    const key = `${group[0].name.trim().toLowerCase()}|${group[0].bytes}`
    possibleGroups.set(key, group)
  }

  return {
    exact: [...exactGroups.values()].filter((group) => group.length > 1),
    possible: [...possibleGroups.values()].filter((group) => group.length > 1),
  }
}