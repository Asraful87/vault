const SEARCH_FILE_SECTIONS = new Set(['files', 'favorites', 'trash'])

export function shouldNavigateToFilesForSearch(query: string, section: string): boolean {
  return query.trim().length > 0 && !SEARCH_FILE_SECTIONS.has(section)
}