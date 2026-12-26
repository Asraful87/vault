export interface PathFolder {
  id: string
  name: string
  parentId?: string
}

export function indexFoldersById(folders: readonly PathFolder[]): Map<string, PathFolder> {
  const map = new Map<string, PathFolder>()
  for (const folder of folders) map.set(folder.id, folder)
  return map
}

/**
 * Returns ancestor folder names from the vault root to the direct parent.
 * Missing parents and cycles stop traversal safely; names are returned in
 * display order and are never interpreted as HTML.
 */
export function folderPathFor(
  parentId: string | undefined,
  foldersById: ReadonlyMap<string, PathFolder>,
): string[] {
  if (!parentId) return []
  const names: string[] = []
  const visited = new Set<string>()
  let cursor: string | undefined = parentId
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    const folder = foldersById.get(cursor)
    if (!folder) break
    names.unshift(folder.name)
    cursor = folder.parentId
  }
  return names
}

/** Ancestor ids from the vault root down to the direct parent (cycle-safe). */
export function folderIdsFor(
  parentId: string | undefined,
  foldersById: ReadonlyMap<string, PathFolder>,
): string[] {
  if (!parentId) return []
  const ids: string[] = []
  const visited = new Set<string>()
  let cursor: string | undefined = parentId
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    const folder = foldersById.get(cursor)
    if (!folder) break
    ids.unshift(folder.id)
    cursor = folder.parentId
  }
  return ids
}
