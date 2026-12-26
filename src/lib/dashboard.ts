export type DashboardItemKind = 'file' | 'folder'

export interface DashboardItem {
  id: string
  kind: DashboardItemKind
  name: string
  type?: string
  bytes?: number
  modified: string
  parentId: string | null
  starred?: boolean
  pinned?: boolean
  tags?: string[]
  trashed?: boolean
}

export type FileCategory = 'PDF' | 'Images' | 'Documents' | 'Videos' | 'Audio' | 'Archives' | 'Other'

export interface DashboardSummary {
  totalFiles: number
  totalFolders: number
  storageUsed: number
}

export interface CategoryGroup {
  category: FileCategory
  items: DashboardItem[]
  count: number
  bytes: number
}

const IMAGE_TYPES = ['image/']
const VIDEO_TYPES = ['video/']
const AUDIO_TYPES = ['audio/']
const ARCHIVE_EXTENSIONS = ['.zip', '.tar', '.gz', '.7z', '.rar', '.bz2', '.xz']
const DOCUMENT_TYPES = ['application/msword', 'application/vnd.openxmlformats-officedocument', 'application/vnd.oasis.opendocument', 'text/']
const PDF_TYPES = ['application/pdf']

export function isTrashed(item: DashboardItem): boolean {
  return item.trashed === true
}

export function activeItems(items: readonly DashboardItem[]): DashboardItem[] {
  return items.filter((item) => !isTrashed(item))
}

export function summarize(items: readonly DashboardItem[]): DashboardSummary {
  const active = activeItems(items)
  let totalFiles = 0
  let totalFolders = 0
  let storageUsed = 0
  for (const item of active) {
    if (item.kind === 'file') {
      totalFiles += 1
      storageUsed += item.bytes ?? 0
    } else {
      totalFolders += 1
    }
  }
  return { totalFiles, totalFolders, storageUsed }
}

export function recentFiles(items: readonly DashboardItem[], limit = 8): DashboardItem[] {
  return activeItems(items)
    .filter((item) => item.kind === 'file')
    .slice()
    .sort((left, right) => Date.parse(right.modified) - Date.parse(left.modified))
    .slice(0, limit)
}

export function favorites(items: readonly DashboardItem[], limit?: number): DashboardItem[] {
  const result = activeItems(items).filter((item) => item.starred === true)
  return typeof limit === 'number' ? result.slice(0, limit) : result
}

export function categoryOf(item: DashboardItem): FileCategory {
  if (item.kind !== 'file') return 'Other'
  const type = (item.type ?? '').toLowerCase()
  const name = item.name.toLowerCase()
  if (PDF_TYPES.some((entry) => type.startsWith(entry))) return 'PDF'
  if (IMAGE_TYPES.some((entry) => type.startsWith(entry))) return 'Images'
  if (VIDEO_TYPES.some((entry) => type.startsWith(entry))) return 'Videos'
  if (AUDIO_TYPES.some((entry) => type.startsWith(entry))) return 'Audio'
  if (DOCUMENT_TYPES.some((entry) => type.startsWith(entry))) return 'Documents'
  if (ARCHIVE_EXTENSIONS.some((entry) => name.endsWith(entry))) return 'Archives'
  if (type.startsWith('application/zip') || type.startsWith('application/x-')) {
    if (name.endsWith('.zip') || name.endsWith('.tar') || name.endsWith('.gz')) return 'Archives'
  }
  return 'Other'
}

export function categorize(items: readonly DashboardItem[]): CategoryGroup[] {
  const groups = new Map<FileCategory, DashboardItem[]>()
  const order: FileCategory[] = ['PDF', 'Images', 'Documents', 'Videos', 'Audio', 'Archives', 'Other']
  for (const category of order) groups.set(category, [])
  for (const item of activeItems(items)) {
    if (item.kind !== 'file') continue
    const category = categoryOf(item)
    groups.get(category)!.push(item)
  }
  return order.map((category) => {
    const groupItems = groups.get(category) ?? []
    return {
      category,
      items: groupItems,
      count: groupItems.length,
      bytes: groupItems.reduce((total, item) => total + (item.bytes ?? 0), 0),
    }
  })
}

export function quickAccessFolders(items: readonly DashboardItem[], limit = 6): DashboardItem[] {
  return activeItems(items)
    .filter((item) => item.kind === 'folder' && (item.parentId === null || item.parentId === undefined))
    .slice()
    .sort((left, right) => Date.parse(right.modified) - Date.parse(left.modified))
    .slice(0, limit)
}

export function importantDocuments(items: readonly DashboardItem[], limit = 6): DashboardItem[] {
  return activeItems(items)
    .filter((item) => item.kind === 'file' && item.starred === true)
    .slice()
    .sort((left, right) => Date.parse(right.modified) - Date.parse(left.modified))
    .slice(0, limit)
}

export function isEmptyDashboard(items: readonly DashboardItem[]): boolean {
  return activeItems(items).length === 0
}

export function formatBytes(value: number): string {
  if (value === 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}