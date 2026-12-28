import { useMemo } from 'react'
import { Folder, FileText, HardDrive, Star, Upload, FolderPlus, Search, LayoutGrid } from 'lucide-react'
import {
  summarize,
  recentFiles,
  favorites,
  categorize,
  quickAccessFolders,
  importantDocuments,
  isEmptyDashboard,
  formatBytes,
  type DashboardItem,
  type FileCategory,
} from '../lib/dashboard'
import '../dashboard.css'

interface Props {
  items: DashboardItem[]
  onOpenFile?: (id: string) => void
  onOpenFolder?: (id: string) => void
  onPreview?: (id: string) => void
  onUpload?: () => void
  onCreateFolder?: () => void
  onSearch?: () => void
  onOpenFavorites?: () => void
  busy?: boolean
  thumbnails?: Record<string, string>
  thumbnailBadges?: Record<string, string>
}

const CATEGORY_ICONS: Record<FileCategory, string> = {
  PDF: '📕',
  Images: '🖼️',
  Documents: '📄',
  Videos: '🎬',
  Audio: '🎵',
  Archives: '📦',
  Other: '📁',
}

export function VaultDashboard({
  items,
  onOpenFile,
  onOpenFolder,
  onPreview,
  onUpload,
  onCreateFolder,
  onSearch,
  onOpenFavorites,
  busy,
  thumbnails,
  thumbnailBadges,
}: Props) {
  const summary = useMemo(() => summarize(items), [items])
  const recent = useMemo(() => recentFiles(items, 8), [items])
  const favs = useMemo(() => favorites(items, 8), [items])
  const categories = useMemo(() => categorize(items), [items])
  const quickFolders = useMemo(() => quickAccessFolders(items, 6), [items])
  const important = useMemo(() => importantDocuments(items, 6), [items])
  const empty = isEmptyDashboard(items)

  return (
    <section className="vault-dashboard" aria-label="Vault dashboard">
      <div className="vault-dashboard-overview">
        <article className="vault-dashboard-card">
          <span className="vault-dashboard-card-icon"><FileText size={18} /></span>
          <div>
            <strong>{summary.totalFiles}</strong>
            <small>Files</small>
          </div>
        </article>
        <article className="vault-dashboard-card">
          <span className="vault-dashboard-card-icon"><Folder size={18} /></span>
          <div>
            <strong>{summary.totalFolders}</strong>
            <small>Folders</small>
          </div>
        </article>
        <article className="vault-dashboard-card">
          <span className="vault-dashboard-card-icon"><HardDrive size={18} /></span>
          <div>
            <strong>{formatBytes(summary.storageUsed)}</strong>
            <small>Storage used</small>
          </div>
        </article>
      </div>

      <div className="vault-dashboard-quick-actions">
        <button type="button" className="vault-dashboard-action" onClick={onUpload} disabled={busy}>
          <Upload size={16} /><span>Upload file</span>
        </button>
        <button type="button" className="vault-dashboard-action" onClick={onCreateFolder} disabled={busy}>
          <FolderPlus size={16} /><span>Create folder</span>
        </button>
        <button type="button" className="vault-dashboard-action" onClick={onSearch} disabled={busy}>
          <Search size={16} /><span>Search</span>
        </button>
        <button type="button" className="vault-dashboard-action" onClick={onOpenFavorites} disabled={busy}>
          <Star size={16} /><span>Favorites</span>
        </button>
      </div>

      {empty ? (
        <div className="vault-dashboard-empty">
          <LayoutGrid size={28} />
          <strong>Your vault is empty</strong>
          <span>Upload a file or create a folder to get started.</span>
        </div>
      ) : (
        <>
          <div className="vault-dashboard-grid">
            <section className="vault-dashboard-panel">
              <header className="vault-dashboard-panel-header">
                <h3>Recent files</h3>
              </header>
              {recent.length === 0 ? (
                <p className="vault-dashboard-muted">No recent files.</p>
              ) : (
                <ul className="vault-dashboard-list">
                  {recent.map((item) => {
                    const thumb = thumbnails?.[item.id]
                    const badge = thumbnailBadges?.[item.id]
                    return (
                      <li key={item.id}>
                        <button type="button" className="vault-dashboard-list-item" onClick={() => onPreview ? onPreview(item.id) : onOpenFile?.(item.id)}>
                          {thumb ? <img src={thumb} alt="" className="vault-dashboard-thumb" draggable={false} /> : badge ? <span className="vault-dashboard-thumb-badge">{badge}</span> : <FileText size={16} />}
                          <span className="vault-dashboard-list-name">{item.name}</span>
                          <small>{formatBytes(item.bytes ?? 0)}</small>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            <section className="vault-dashboard-panel">
              <header className="vault-dashboard-panel-header">
                <h3>Favorites</h3>
              </header>
              {favs.length === 0 ? (
                <p className="vault-dashboard-muted">No favorites yet.</p>
              ) : (
                <ul className="vault-dashboard-list">
                  {favs.map((item) => (
                    <li key={item.id}>
                      <button type="button" className="vault-dashboard-list-item" onClick={() => (item.kind === 'folder' ? onOpenFolder?.(item.id) : onPreview ? onPreview(item.id) : onOpenFile?.(item.id))}>
                        {item.kind === 'folder' ? <Folder size={16} /> : <FileText size={16} />}
                        <span className="vault-dashboard-list-name">{item.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section className="vault-dashboard-panel">
            <header className="vault-dashboard-panel-header">
              <h3>File categories</h3>
            </header>
            <div className="vault-dashboard-categories">
              {categories.filter((group) => group.count > 0).map((group) => (
                <div key={group.category} className="vault-dashboard-category">
                  <span className="vault-dashboard-category-icon">{CATEGORY_ICONS[group.category]}</span>
                  <strong>{group.category}</strong>
                  <small>{group.count} · {formatBytes(group.bytes)}</small>
                </div>
              ))}
              {categories.every((group) => group.count === 0) && (
                <p className="vault-dashboard-muted">No files to categorize.</p>
              )}
            </div>
          </section>

          <div className="vault-dashboard-grid">
            <section className="vault-dashboard-panel">
              <header className="vault-dashboard-panel-header">
                <h3>Quick access folders</h3>
              </header>
              {quickFolders.length === 0 ? (
                <p className="vault-dashboard-muted">No top-level folders.</p>
              ) : (
                <ul className="vault-dashboard-list">
                  {quickFolders.map((item) => (
                    <li key={item.id}>
                      <button type="button" className="vault-dashboard-list-item" onClick={() => onOpenFolder?.(item.id)}>
                        <Folder size={16} />
                        <span className="vault-dashboard-list-name">{item.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="vault-dashboard-panel">
              <header className="vault-dashboard-panel-header">
                <h3>Important documents</h3>
              </header>
              {important.length === 0 ? (
                <p className="vault-dashboard-muted">No starred documents.</p>
              ) : (
                <ul className="vault-dashboard-list">
                  {important.map((item) => (
                    <li key={item.id}>
                      <button type="button" className="vault-dashboard-list-item" onClick={() => (onPreview ? onPreview(item.id) : onOpenFile?.(item.id))}>
                        <Star size={16} />
                        <span className="vault-dashboard-list-name">{item.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </section>
  )
}
