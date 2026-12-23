export function toggleSelection(current: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(current)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

export function selectVisible(current: ReadonlySet<string>, visibleIds: readonly string[]): Set<string> {
  const next = new Set(current)
  for (const id of visibleIds) next.add(id)
  return next
}

export function clearSelection(): Set<string> {
  return new Set()
}
