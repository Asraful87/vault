import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ComponentType, type FormEvent } from 'react'
import { AdminPage } from './AdminPage'
import { alreadyImported } from '../lib/guestImport.ts'
import { isAdminRoute, navigate, setVaultHoldsAdmin } from '../lib/routing.ts'
import { CredentialForm } from './CredentialForm'
import { changeCloudCredential, cloudLockout, type ChangeResult } from '../lib/credentials'
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import {
  Archive,
  ArrowLeft,
  ChevronRight,
  Cloud,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  KeyRound,
  LayoutGrid,
  List,
  LockKeyhole,
  LogOut,
  MoreHorizontal,
  Pencil,
  Pin,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
  CalendarClock } from 'lucide-react'
import { cloudBinary, CLOUD_UNAUTHORIZED_EVENT, CLOUD_LOCK_EVENT, cloudJson, createCloudConfig, fetchCloudConfig, indexCloudItemParent, listCloudFavorites, listCloudItems, listCloudTrashItems, listUnindexedCloudItems, recoverCloudConfig, renameCloudItem, restoreCloudItem, toggleCloudFavorite, trashCloudItem, type CloudApiItem } from '../lib/cloudApi'
import { createCloudSavedSearch, deleteCloudSavedSearch, isSavedSearchMetadata, loadCloudSavedSearches, type CloudSavedSearch, updateCloudSavedSearch } from '../lib/cloudSavedSearches'
import { GuestOwnerPanel, type GuestInboxItem } from './GuestOwnerPanel'
import { requestOwnerPasswordReset, reduceAuthEvent, signInWithOwner, type AuthSessionState, type CloudAuthClient } from '../lib/cloudAuth'
import {
  clearLegacyCloudAuthStorage,
  createCloudAuthController,
  readRememberPreference,
  CLOUD_AUTH_STORAGE_KEY,
} from '../lib/cloudNoStoreAuth'
import { readEncryptedBackup } from '../lib/backup'
import {
  CLOUD_CHUNK_SIZE,
  bytesToArrayBuffer,
  createCloudKey,
  createCloudKeyFromVmk,
  decodeBase64,
  decryptCloudMetadata,
  encryptCloudMetadata,
  encodeBase64,
  recoverCloudKey,
  recoverVmkFromBackup,
  rewrapCloudKey,
  unlockCloudKey,
  unwrapCloudDek,
  wrapCloudDek,
  wrapCloudVmkForBackup,
  type CloudFileMetadata,
  type CloudFolderMetadata,
  type CloudKeyConfig,
  type CloudMetadata,
} from '../lib/cloudCrypto'
import { decryptFileChunk, encryptFileChunk, encryptedChunkId, trackUniqueChunkIv } from '../lib/chunkCrypto'
import { randomBytes, sha256 } from '../lib/crypto'
import {
  cloudBackupChunkPrefix,
  encryptCloudBackupManifest,
  readCloudBackupChunk,
  readCloudBackupManifest,
  type CloudBackupChunk,
} from '../lib/cloudBackup'
import { formatBytes, formatDate } from '../lib/format'
import { PreviewSessionHandle } from '../lib/previewFlow'
import { createCloudPreviewRequest } from '../lib/cloudPreview'
import { classifyPreview } from '../lib/filePreview'
import type { PreviewRequest } from '../lib/previewRequest'
import {
  CLOUD_AUTO_LOCK_TIMEOUTS,
  cloudAutoLockDelayMs,
  defaultCloudAutoLockSettings,
  normalizeCloudAutoLockSettings,
  type CloudAutoLockSettings,
} from '../lib/cloudAutoLock'
import { clearSelection, selectVisible, toggleSelection } from '../lib/cloudSelection'
import {
  MemoryZipSink,
  createWritableZipSink,
  describeFolderZipOutcome,
  folderZipProgressPercent,
  initialFolderZipProgress,
  planFolderArchive,
  writeFolderZip,
  zipFileNameForFolder,
  type FolderArchiveItem,
  type FolderZipProgress,
} from '../lib/folderArchive'
import { openCloudZipFile } from '../lib/folderSources'
import { isAbortError, type ZipSink } from '../lib/zipWriter'
import {
  getVaultSecuritySettings,
  saveVaultSecuritySettings,
  type SavedSearch,
} from '../lib/localVault'
import { getExpiryStatus, daysUntilExpiry, getExpiryLabel, todayISO } from '../lib/expiry'
import { findDueReminders, showBrowserNotification, type DueReminder } from '../lib/reminder'
import type { ReminderState } from '../lib/localVault'
import { Modal } from './Modal'
import { TransferFromLocalPanel } from './TransferFromLocalPanel'
import { FileTypeIcon } from './FileTypeIcon'
import { Toasts } from './Toasts'
import { RowMenu } from './RowMenu'
import '../vault-polish.css'
import { PreviewDialog } from './preview/PreviewDialog'
import { KeywordDialog } from './search/KeywordDialog'
import { SearchResultsPanel } from './search/SearchResultsPanel'
import { useSearchWorkspace } from './search/useSearchWorkspace'
import { normalizeCustomKeywords } from '../lib/search/keywords'
import { resolveOwnerEmail } from '../lib/ownerIdentity'
import { loadCloudAvatar, removeCloudAvatar, replaceCloudAvatar, type CloudAvatarStore } from '../lib/cloudAvatar'
import { defaultSquareCrop, processAvatarImage, validateAvatarBytes, validateAvatarFile } from '../lib/avatar'
import { createAvatarObjectUrl, revokeAvatarObjectUrl } from '../lib/avatarStorage'
import { Avatar } from './Avatar'
import { AvatarEditor } from './AvatarEditor'
import '../avatar.css'
import { folderPathFor, indexFoldersById } from '../lib/search/paths'
import type { SearchEntity } from '../lib/search/types'
import { createCloudPreviewReader } from '../lib/previewSources'
import type { PreviewReader } from '../lib/previewReader'
import { shouldNavigateToFilesForSearch } from '../lib/cloudSearchNavigation'
import { VIDEO_THUMBNAIL_BYTES, createVideoPoster, thumbnailBadge } from '../lib/thumbnail'
import { VaultDashboard } from './VaultDashboard'
import '../dashboard.css'
import '../CloudVault.css'
import '../cloudTheme.css'
import '../publicSession'
import '../premium.css'
import '../aurora.css'
import '../simplify'
import '../wow'
import { VersionCenter } from './VersionCenter'
import { archivedAt, seriesOf, splitVersions, type VersionFields } from '../lib/versions'
import { buildDuplicateGroups, type DuplicateEntry } from '../lib/duplicateScan'
import { DuplicateCenter, type DupFile } from './DuplicateCenter'
import { ExpiryCenter } from './ExpiryCenter'

interface DecryptedItem {
  record: CloudApiItem
  metadata: CloudMetadata
}

interface CloudFileWriter {
  write(chunk: Uint8Array): Promise<void>
  truncate?(size: number): Promise<void>
  seek?(position: number): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

interface CloudSaveFilePickerWindow extends Window {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{
    createWritable(): Promise<CloudFileWriter>
  }>
}

function isCloudKeyConfig(value: unknown): value is CloudKeyConfig {
  if (!value || typeof value !== 'object') return false
  return 'format_version' in value && value.format_version === 1
    && 'kdf_salt' in value && typeof value.kdf_salt === 'string'
    && 'wrapped_vmk' in value && typeof value.wrapped_vmk === 'string'
    && 'wrap_iv' in value && typeof value.wrap_iv === 'string'
    && 'kdf_iterations' in value && typeof value.kdf_iterations === 'number'
    && 'recovery_wrapped_vmk' in value && typeof value.recovery_wrapped_vmk === 'string'
    && 'recovery_iv' in value && typeof value.recovery_iv === 'string'
}

function configWithPending(config: CloudKeyConfig): CloudKeyConfig | null {
  if (!config.pending_kdf_salt || !config.pending_wrapped_vmk || !config.pending_wrap_iv
    || !config.pending_kdf_iterations) return null
  return {
    ...config,
    kdf_salt: config.pending_kdf_salt,
    wrapped_vmk: config.pending_wrapped_vmk,
    wrap_iv: config.pending_wrap_iv,
    kdf_iterations: config.pending_kdf_iterations,
  }
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.trim() ? cause.message : fallback
}

function isFolderMetadata(metadata: CloudMetadata): metadata is CloudFolderMetadata {
  return metadata.kind === 'folder'
}

function isFileMetadata(metadata: CloudMetadata): metadata is CloudFileMetadata {
  return metadata.kind === 'file'
}

function isAvatarFile(item: DecryptedItem): item is DecryptedItem & { metadata: CloudFileMetadata } {
  return isFileMetadata(item.metadata) && (item.metadata.avatarRole === 'avatar' || item.metadata.avatarRole === 'avatar-pointer')
}

function isAvatarPointerItem(item: DecryptedItem): item is DecryptedItem & {
  metadata: CloudFileMetadata & { avatarRole: 'avatar-pointer'; activeId?: string }
} {
  return isFileMetadata(item.metadata) && item.metadata.avatarRole === 'avatar-pointer'
}

function splitAvatarItems(source: DecryptedItem[]): { user: DecryptedItem[]; avatars: DecryptedItem[] } {
  const user: DecryptedItem[] = []
  const avatars: DecryptedItem[] = []
  for (const item of source) {
    if (isAvatarFile(item)) avatars.push(item)
    else user.push(item)
  }
  return { user, avatars }
}

function cloudFolderArchiveItems(
  items: readonly DecryptedItem[],
  trashItems: readonly DecryptedItem[],
): FolderArchiveItem[] {
  const mapped = new Map<string, FolderArchiveItem>()
  for (const item of items) {
    const metadata = item.metadata
    const status = item.record.status
    if (isFolderMetadata(metadata)) {
      mapped.set(item.record.id, {
        id: item.record.id,
        kind: 'folder',
        name: metadata.name,
        parentId: metadata.parentId,
        modified: metadata.modified,
        trashed: status === 'trashed',
        unavailable: status !== 'complete' && status !== 'trashed'
          ? 'Folder is not ready for download'
          : undefined,
      })
    } else {
      mapped.set(item.record.id, {
        id: item.record.id,
        kind: 'file',
        name: metadata.name,
        parentId: metadata.parentId,
        size: metadata.bytes,
        modified: metadata.modified,
        trashed: status === 'trashed',
        unavailable: status === 'deleting'
          ? 'Deletion pending'
          : status === 'uploading'
            ? 'Upload not complete'
            : undefined,
      })
    }
  }
  for (const item of trashItems) {
    if (mapped.has(item.record.id)) continue
    const metadata = item.metadata
    if (isFolderMetadata(metadata)) {
      mapped.set(item.record.id, {
        id: item.record.id,
        kind: 'folder',
        name: metadata.name,
        parentId: metadata.parentId,
        modified: metadata.modified,
        trashed: true,
      })
    } else {
      mapped.set(item.record.id, {
        id: item.record.id,
        kind: 'file',
        name: metadata.name,
        parentId: metadata.parentId,
        size: metadata.bytes,
        modified: metadata.modified,
        trashed: true,
      })
    }
  }
  return [...mapped.values()]
}

const DEMO = import.meta.env.DEV && new URLSearchParams(window.location.search).has('demo')

export function CloudVault({ onBack, admin = false, localSettings: LocalSettings = () => null }: { onBack: () => void; admin?: boolean; localSettings?: ComponentType }) {
const [authStorage] = useState(() => createCloudAuthController())
  const [rememberSession, setRememberSession] = useState(readRememberPreference())
  const cloudAuthStorage = authStorage.storage
  const [client] = useState<SupabaseClient | null>(() => {
    const url = import.meta.env.VITE_SUPABASE_URL
    const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
    if (!url || !key) return null
    clearLegacyCloudAuthStorage(url)
    return createClient(url, key, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: false,
        persistSession: true,
        storage: cloudAuthStorage,
        storageKey: CLOUD_AUTH_STORAGE_KEY,
      },
    })
  })
  const authClient = client ? (client.auth as unknown as CloudAuthClient) : null
  const [session, setSession] = useState<Session | null>(null)
  const [sessionLoading, setSessionLoading] = useState(Boolean(client))
  const [passwordResetSession, setPasswordResetSession] = useState(false)
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('')
  const ownerEmail = resolveOwnerEmail(import.meta.env as { VITE_OWNER_EMAIL?: string })
  const [showPassword, setShowPassword] = useState(false)
  const [password, setPassword] = useState('')
  const [recoveryCredential, setRecoveryCredential] = useState('')
  const [recoveryMode, setRecoveryMode] = useState(false)
  const [cloudKey, setCloudKey] = useState<CryptoKey | null>(null)
  const [config, setConfig] = useState<CloudKeyConfig | null>(null)
  const [items, setItems] = useState<DecryptedItem[]>([])
  const autoUnlockRef = useRef(false)
  const [adminOpen, setAdminOpen] = useState(admin)
  const [showCloudMore, setShowCloudMore] = useState(false)
  const heldRef = useRef(false)
  const wasUnlockedRef = useRef(false)
  const failuresRef = useRef(0)
  const [cloudAvatarUrl, setCloudAvatarUrl] = useState<string | null>(null)
  const [cloudAvatarLoading, setCloudAvatarLoading] = useState(false)
  const [cloudAvatarFile, setCloudAvatarFile] = useState<File | null>(null)
  const [showCloudAvatarEditor, setShowCloudAvatarEditor] = useState(false)
  const [showTransferPanel, setShowTransferPanel] = useState(false)
  const cloudAvatarObjectUrlRef = useRef<string | null>(null)
  const cloudAvatarIdRef = useRef<string | null>(null)
  const cloudAvatarStoreRef = useRef<CloudAvatarStore | null>(null)
  const cloudAvatarInputRef = useRef<HTMLInputElement>(null)
  const cloudUploadInputRef = useRef<HTMLInputElement>(null)
  const [cloudSection, setCloudSection] = useState<'dashboard' | 'files' | 'security' | 'backup' | 'import' | 'favorites' | 'trash' | 'duplicates' | 'expiry' | 'versions' | 'admin'>('dashboard')
  const [cloudActionId, setCloudActionId] = useState<string | null>(null)
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [folderName, setFolderName] = useState('')
  const [showFolderForm, setShowFolderForm] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list')
  const [sortBy, setSortBy] = useState<'modified' | 'name' | 'size'>('modified')
  const [cloudPinFilter, setCloudPinFilter] = useState<boolean | null>(null)
  const [cloudTagFilter, setCloudTagFilter] = useState<Set<string>>(new Set())
  const [cloudExpiryFilter, setCloudExpiryFilter] = useState<string | null>(null)
  const [tagDraft, setTagDraft] = useState('')
  const [cloudBulkTagDraft, setCloudBulkTagDraft] = useState('')
  const [cloudSavedSearches, setCloudSavedSearches] = useState<CloudSavedSearch[]>([])
  const [cloudSearchNameDraft, setCloudSearchNameDraft] = useState('')
  const [cloudEditingSearchId, setCloudEditingSearchId] = useState<string | null>(null)
  const [cloudEditNameDraft, setCloudEditNameDraft] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [folderZip, setFolderZip] = useState<{ folderId: string; progress: FolderZipProgress } | null>(null)
  const folderZipAbortRef = useRef<AbortController | null>(null)
  const [recoveryCodeToSave, setRecoveryCodeToSave] = useState('')
  const [backupPassword, setBackupPassword] = useState('')
  const [backupRecoveryCode, setBackupRecoveryCode] = useState('')
  const [backupRestoreCode, setBackupRestoreCode] = useState('')
  const [backupFile, setBackupFile] = useState<File | null>(null)
  const [localVaultBackupFile, setLocalVaultBackupFile] = useState<File | null>(null)
  const [localBackupRecoveryKey, setLocalBackupRecoveryKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [undo, setUndo] = useState<{ message: string; run: () => Promise<unknown> } | null>(null)
  const [selectMode, setSelectMode] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [preview, setPreview] = useState<{ request: PreviewRequest; item: DecryptedItem } | null>(null)
  const [previewSession] = useState(() => new PreviewSessionHandle())
  const previewOpenRef = useRef(0)
  const authStateRef = useRef<AuthSessionState>({ session: null, passwordResetSession: false })
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [autoLockSettings, setAutoLockSettings] = useState<CloudAutoLockSettings>(defaultCloudAutoLockSettings)
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set())
  const [trashItems, setTrashItems] = useState<DecryptedItem[]>([])
  const [cloudReminderState, setCloudReminderState] = useState<ReminderState>({})
  const [cloudDueReminders, setCloudDueReminders] = useState<DueReminder[]>([])
  const [duplicateScanProgress, setDuplicateScanProgress] = useState<{ done: number; total: number } | null>(null)
  const [duplicateScanAbort, setDuplicateScanAbort] = useState<AbortController | null>(null)
  const [duplicateGroups, setDuplicateGroups] = useState<DecryptedItem[][]>([])
  const [duplicatePossibleGroups, setDuplicatePossibleGroups] = useState<DecryptedItem[][]>([])

  const [versions, setVersions] = useState<DecryptedItem[]>([])
  function applyDecryptedItems(source: DecryptedItem[]): void {
    const nonSaved = source.filter((item) => !isSavedSearchMetadata(item.metadata))
    const split = splitAvatarItems(nonSaved)
    const history = splitVersions(split.user)
    setItems(history.current)
    setVersions(history.previous)
    const mapped: { id: string; metadata: CloudMetadata }[] = nonSaved.map((item) => ({
      id: item.record.id,
      metadata: item.metadata,
    }))
    void loadCloudSavedSearches(mapped).then((searches) => {
      setCloudSavedSearches(searches)
    })
  }

  const [contentSearchEnabled, setContentSearchEnabled] = useState(false)
  const [keywordTargetId, setKeywordTargetId] = useState<string | null>(null)
  const cloudSessionEpochRef = useRef(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [thumbnailUrls, setThumbnailUrls] = useState<Record<string, string>>({})
  const [thumbnailBadges, setThumbnailBadges] = useState<Record<string, string>>({})
  const thumbnailUrlRef = useRef<Record<string, string>>({})
  const loadedThumbnailIds = useRef<Set<string>>(new Set())
  const thumbnailAbortControllers = useRef<Map<string, AbortController>>(new Map())
  const [renameTarget, setRenameTarget] = useState<DecryptedItem | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [moveTarget, setMoveTarget] = useState<DecryptedItem | null>(null)
  const [moveDestination, setMoveDestination] = useState<string | null>(null)

  function closePreview() {
    previewOpenRef.current += 1
    previewSession.close()
    setPreview(null)
  }

  const revokeThumbnails = useCallback(() => {
    Object.values(thumbnailUrlRef.current).forEach((url) => {
      try { URL.revokeObjectURL(url) } catch { /* already revoked */ }
    })
    setThumbnailUrls({})
    setThumbnailBadges({})
    thumbnailUrlRef.current = {}
    loadedThumbnailIds.current.clear()
    thumbnailAbortControllers.current.forEach((controller) => controller.abort())
    thumbnailAbortControllers.current.clear()
  }, [])

  const loadThumbnail = useCallback(async (item: DecryptedItem) => {
    if (!session || !cloudKey || !isFileMetadata(item.metadata)) return
    const id = item.record.id
    if (loadedThumbnailIds.current.has(id)) return
    const controller = new AbortController()
    thumbnailAbortControllers.current.set(id, controller)
    try {
      const classification = classifyPreview(item.metadata.name, item.metadata.type)
      const badge = thumbnailBadge(item.metadata.name, item.metadata.type, item.metadata.bytes)
      if (badge) {
        if (controller.signal.aborted) return
        setThumbnailBadges((current) => current[id] ? current : { ...current, [id]: badge })
        loadedThumbnailIds.current.add(id)
        return
      }
      const request = createCloudPreviewRequest({
        token: session.access_token,
        ownerId: session.user.id,
        key: cloudKey,
        record: item.record,
        metadata: item.metadata,
      })
      const limit = classification.kind === 'video'
        ? VIDEO_THUMBNAIL_BYTES
        : classification.limitBytes ?? item.metadata.bytes
      const blob = await request.reader.readBlob(limit, item.metadata.type, undefined, controller.signal)
      if (controller.signal.aborted) return
      let url: string
      if (classification.kind === 'image') {
        url = URL.createObjectURL(blob)
      } else if (classification.kind === 'video') {
        url = await createVideoPoster(blob)
      } else {
        return
      }
      if (controller.signal.aborted) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url)
        return
      }
      setThumbnailUrls((current) => ({ ...current, [id]: url }))
      thumbnailUrlRef.current[id] = url
      loadedThumbnailIds.current.add(id)
    } catch {
      // Thumbnail generation is optional; fall back to the static file icon.
    } finally {
      thumbnailAbortControllers.current.delete(id)
    }
  }, [session, cloudKey])

  function fileThumb(item: DecryptedItem) {
    const url = thumbnailUrls[item.record.id]
    if (url) return <img src={url} alt="" className="cloud-thumbnail" draggable={false} />
    const badge = thumbnailBadges[item.record.id]
    if (badge) return <span className="cloud-thumbnail-badge" title={`${badge} thumbnail`}>{badge}</span>
    if (!isFileMetadata(item.metadata)) return null
    return <FileTypeIcon name={item.metadata.name} type={item.metadata.type} size={18} className="file-icon" />
  }

  const clearUnlockedState = useCallback(() => {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CLOUD_LOCK_EVENT))
    revokeThumbnails()
authStorage.clear()
    cloudSessionEpochRef.current += 1
    previewOpenRef.current += 1
    previewSession.close()
    if (cloudAvatarObjectUrlRef.current) {
      revokeAvatarObjectUrl(cloudAvatarObjectUrlRef.current)
      cloudAvatarObjectUrlRef.current = null
    }
    cloudAvatarIdRef.current = null
    setCloudAvatarUrl(null)
    setCloudAvatarLoading(false)
    setCloudAvatarFile(null)
    setShowCloudAvatarEditor(false)
    setPreview(null)
    setCloudKey(null)
    setConfig(null)
    setItems([])
    setTrashItems([])
    setFavoriteIds(new Set())
    setCloudReminderState({})
    setCloudDueReminders([])
    setActiveFolderId(null)
    setCloudSection('dashboard')
    setSearchQuery('')
    setContentSearchEnabled(false)
    setKeywordTargetId(null)
    setFolderName('')
    setShowFolderForm(false)
    setSelectedIds(new Set())
    setPassword('')
    setShowPassword(false)
    setRecoveryCredential('')
    setRecoveryMode(false)
    setRecoveryCodeToSave('')
    setBackupRecoveryCode('')
    setBackupRestoreCode('')
    setBackupFile(null)
    setBackupPassword('')
    setLocalVaultBackupFile(null)
    setLocalBackupRecoveryKey('')
    setVersions([])
    setDuplicateGroups([])
    setDuplicatePossibleGroups([])
    setDuplicateScanProgress(null)
    setDuplicateScanAbort(null)
    setCloudSavedSearches([])
    setCloudPinFilter(null)
    setCloudTagFilter(new Set())
    setCloudExpiryFilter(null)
    setTagDraft('')
    setCloudBulkTagDraft('')
    setCloudSearchNameDraft('')
    setCloudEditingSearchId(null)
    setCloudEditNameDraft('')
    setRenameTarget(null)
    setMoveTarget(null)
    setShowTransferPanel(false)
    setProgress(null)
    folderZipAbortRef.current?.abort()
    folderZipAbortRef.current = null
    setFolderZip(null)
    setError('')
    setNotice('')
  }, [previewSession, revokeThumbnails, authStorage])

  const lockCloudVault = useCallback(() => {
    clearUnlockedState()
    setPasswordResetSession(false)
    setRememberSession(false)
  }, [clearUnlockedState])

  useEffect(() => () => {
    cloudSessionEpochRef.current += 1
    previewOpenRef.current += 1
    previewSession.close()
    folderZipAbortRef.current?.abort()
    folderZipAbortRef.current = null
  }, [previewSession])

  useEffect(() => {
    authStateRef.current = { session, passwordResetSession }
  }, [session, passwordResetSession])

  useEffect(() => {
    authStorage.setRemember(rememberSession)
    if (!rememberSession) authStorage.clearSessionStorage()
  }, [authStorage, rememberSession])

  // Dev-only demo (npm run dev, then ?demo): sample items, no login. Compiled out of builds.
  useEffect(() => {
    if (!DEMO) return
    const now = new Date().toISOString()
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
    const sample = ['Contracts', 'Photos', 'Invoices', 'passport-scan.jpg', 'proposal.pdf', 'notes.txt', 'proposal (copy).pdf', 'notes.txt'].map((name, i) => {
      const kind = i < 3 ? 'folder' as const : 'file' as const
      return {
        record: { id: `demo-${i}`, item_kind: kind, status: 'complete' as const, parent_id: null, parent_indexed: true, encrypted_metadata: '', metadata_iv: '', chunk_count: 0, chunk_size: 0, data_length: 0, created_at: now, updated_at: now },
        metadata: kind === 'folder'
          ? { kind, name, modified: now }
          : { kind, name, modified: now, expiryDate: inDays([-12, 6, 24][i - 3] ?? 90), chunkSize: 0, chunkIvs: [], wrappedDek: '', dekIv: '', bytes: i === 6 ? 960_000 : 240_000 * i, type: name.endsWith('.pdf') ? 'application/pdf' : name.endsWith('.jpg') ? 'image/jpeg' : 'text/plain' },
      }
    })
    void crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']).then((key) => {
      setSession({ access_token: 'demo', user: { id: 'demo', email: 'demo@localhost' } } as Session)
      setItems(sample)
      setVersions([3, 20].map((ago, i) => ({ ...sample[4], record: { ...sample[4].record, id: `demo-v${i}` }, metadata: { ...sample[4].metadata, versionSeries: 'demo-4', versionArchivedAt: new Date(Date.now() - ago * 86_400_000).toISOString() } as never }) as typeof sample[number]))
      setCloudKey(key)
      setSessionLoading(false)
    })
  }, [])

  // Drag files from the desktop onto the unlocked vault to upload them.
  useEffect(() => {
    if (!session || !cloudKey) return
    const body = document.body
    const accepts = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files') && !!document.querySelector('[data-cv-upload]:not(:disabled)') && !document.querySelector('.modal-backdrop')
    const over = (event: DragEvent) => {
      if (!accepts(event)) return
      event.preventDefault()
      body.classList.add('cv-drag')
    }
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) body.classList.remove('cv-drag')
    }
    const drop = (event: DragEvent) => {
      body.classList.remove('cv-drag')
      if (!accepts(event)) return
      event.preventDefault()
      const input = document.querySelector<HTMLInputElement>('[data-cv-upload]')
      if (!input || !event.dataTransfer?.files.length) return
      input.files = event.dataTransfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      body.classList.remove('cv-drag')
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [session, cloudKey])

  useEffect(() => {
    if (!client || DEMO) return
    let active = true
    void client.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return
      if (sessionError) setError(sessionError.message)
      const next = reduceAuthEvent('INITIAL_SESSION', data.session, { session: null, passwordResetSession: false })
      authStateRef.current = next
      setSession(next.session)
      setPasswordResetSession(next.passwordResetSession)
      setSessionLoading(false)
    })
    const { data: { subscription } } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return
      const next = reduceAuthEvent(event, nextSession, authStateRef.current)
      authStateRef.current = next
      setSession(next.session)
      setPasswordResetSession(next.passwordResetSession)
      if (!next.session) {
        clearUnlockedState()
      }
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [client, clearUnlockedState])

  useEffect(() => {
    if (!client) return
    const onUnauthorized = () => {
      if (!session || DEMO) return
      clearUnlockedState()
      setPasswordResetSession(false)
      setSession(null)
      setNotice('Your cloud session has expired. Please sign in again.')
      void client.auth.signOut().catch(() => undefined)
    }
    window.addEventListener(CLOUD_UNAUTHORIZED_EVENT, onUnauthorized)
    return () => window.removeEventListener(CLOUD_UNAUTHORIZED_EVENT, onUnauthorized)
  }, [client, session, clearUnlockedState])

  useEffect(() => {
    let active = true
    void getVaultSecuritySettings()
      .then((settings) => {
        if (active) {
          const normalized = normalizeCloudAutoLockSettings(settings)
          if (normalized) setAutoLockSettings(normalized)
        }
      })
      .catch(() => {
        // Local vault settings are unavailable; keep the defaults for this session.
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!session || !cloudKey) return
    let cancelled = false
    const check = async () => {
      if (cancelled) return
      const today = todayISO()
      const candidates = items.map((item) => ({
        id: item.record.id,
        name: item.metadata.name,
        expiryDate: item.metadata.expiryDate ?? null,
        reminderEnabled: item.metadata.reminderEnabled,
        reminderDays: item.metadata.reminderDays,
        trashed: false,
      }))
      const { due, nextState } = findDueReminders(candidates, cloudReminderState, today)
      if (cancelled || due.length === 0) return
      setCloudDueReminders((current) => {
        const merged = [...current]
        for (const reminder of due) {
          if (!merged.some((entry) => entry.id === reminder.id && entry.daysRemaining === reminder.daysRemaining)) {
            merged.push(reminder)
          }
        }
        return merged
      })
      for (const reminder of due) {
        showBrowserNotification('Cloud document reminder', `${reminder.name}: ${reminder.label} (${reminder.expiryDate})`)
      }
      setCloudReminderState(nextState)
    }
    void check()
    const onVisible = () => {
      if (!document.hidden) void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [session, cloudKey, items, cloudReminderState])

  useEffect(() => {
    if (!cloudKey || !autoLockSettings) return
    let timer = 0
    const resetTimer = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => lockCloudVault(), cloudAutoLockDelayMs(autoLockSettings.inactivityMinutes))
    }
    const onVisibilityChange = () => {
      if (document.hidden && autoLockSettings.lockWhenHidden) lockCloudVault()
      else resetTimer()
    }
    const activityEvents = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel']
    activityEvents.forEach((name) => window.addEventListener(name, resetTimer, { passive: true }))
    document.addEventListener('visibilitychange', onVisibilityChange)
    resetTimer()
    return () => {
      window.clearTimeout(timer)
      activityEvents.forEach((name) => window.removeEventListener(name, resetTimer))
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [cloudKey, autoLockSettings, lockCloudVault])

  // One password: unlock straight after sign-in.
  useEffect(() => {
    if (!session || cloudKey || busy || !autoUnlockRef.current) return
    autoUnlockRef.current = false
    void unlock({ preventDefault() {} } as FormEvent).finally(() => setPassword(''))
  })

  useEffect(() => {
    if (!cloudActionId) return
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Element && !event.target.closest('.cloud-row-more, .cloud-row-menu')) {
        setCloudActionId(null)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setCloudActionId(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [cloudActionId])

  // One instance shows both Cloud Vault and /admin, so the key never leaves this component's memory.
  useEffect(() => {
    const sync = () => setAdminOpen(isAdminRoute(window.location))
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])

  useEffect(() => {
    if (!cloudKey) return
    heldRef.current = true
    setVaultHoldsAdmin(true)
    return () => setVaultHoldsAdmin(false)
  }, [cloudKey])

  // Locked or signed out while on /admin: hand over to the password-protected Admin login.
  useEffect(() => {
    if (cloudKey || !heldRef.current) return
    heldRef.current = false
    if (isAdminRoute(window.location)) window.dispatchEvent(new PopStateEvent('popstate'))
  }, [cloudKey])

  function openAdminPanel() {
    window.history.pushState(null, '', '/admin')
    setAdminOpen(true)
  }

  function backToCloud() {
    window.history.pushState(null, '', '/')
    setAdminOpen(false)
  }

  // Any lock (button, idle, hidden tab) also ends the session in this browser.
  useEffect(() => {
    if (cloudKey) { wasUnlockedRef.current = true; return }
    if (!wasUnlockedRef.current) return
    wasUnlockedRef.current = false
    autoUnlockRef.current = false
    setPassword('')
    setSession(null)
    void client?.auth.signOut({ scope: 'local' })
  }, [cloudKey, client])

  async function updateAutoLockSettings(next: CloudAutoLockSettings) {
    setAutoLockSettings(next)
    try {
      await saveVaultSecuritySettings(next)
    } catch {
      // Persistence failure keeps the in-session preference.
    }
  }

  async function loadItems(token: string, ownerId: string, key: CryptoKey): Promise<DecryptedItem[]> {
    const records = await listCloudItems(token)
    const unindexed = await listUnindexedCloudItems(token)
    const knownItems = new Map([...records, ...unindexed].map((record) => [record.id, record]))
    for (const record of unindexed) {
      const metadata = await decryptCloudMetadata(key, ownerId, record.id, record.item_kind, record.encrypted_metadata, record.metadata_iv)
      const parentId = metadata.parentId ?? null
      if (parentId && knownItems.get(parentId)?.item_kind !== 'folder') continue
      await indexCloudItemParent(token, record.id, parentId)
    }
    const result = await Promise.all(records.map(async (record) => ({
      record,
      metadata: await decryptCloudMetadata(
        key,
        ownerId,
        record.id,
        record.item_kind,
        record.encrypted_metadata,
        record.metadata_iv,
      ),
    })))
    const favorites = await listCloudFavorites(token)
    setFavoriteIds(new Set(favorites.map((favorite) => favorite.id)))
    const trashRecords = await listCloudTrashItems(token)
    const trashed = await Promise.all(trashRecords.map(async (record) => ({
      record,
      metadata: await decryptCloudMetadata(
        key,
        ownerId,
        record.id,
        record.item_kind,
        record.encrypted_metadata,
        record.metadata_iv,
      ),
    })))
    setTrashItems(trashed)
    return result
  }

  async function signIn(event: FormEvent) {
    event.preventDefault()
    if (!client || !authClient) return
    setBusy(true)
    setError('')
    try {
      const result = await signInWithOwner(authClient, ownerEmail, password)
      if (!result.ok) {
        setError(result.error)
        setPassword('')
        // Slows guessing from this tab only. The real limit is Supabase Auth's rate limit.
        failuresRef.current += 1
        await new Promise((resolve) => window.setTimeout(resolve, Math.min(30_000, 500 * 2 ** failuresRef.current)))
        return
}
        authStorage.setRemember(rememberSession)
        failuresRef.current = 0
        autoUnlockRef.current = true
        setSession(result.session)
        setShowPassword(false)
    } catch {
      setError('Incorrect password or unable to sign in.')
      setPassword('')
    } finally {
      setBusy(false)
    }
  }

  async function completePasswordReset(event: FormEvent) {
    event.preventDefault()
    if (!client || !session) return
    if (password.length < 12 || password !== resetPasswordConfirm) {
      setError(password.length < 12 ? 'Use at least 12 characters for the new password' : 'The passwords do not match')
      return
    }
    setBusy(true)
    setError('')
    try {
      const { error: updateError } = await client.auth.updateUser({ password })
      if (updateError) throw updateError
      setPasswordResetSession(false)
      setRecoveryMode(true)
      setResetPasswordConfirm('')
      setRecoveryCredential('')
      setNotice('Account password reset. Enter your cloud recovery credential to restore access to encrypted files.')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not set the new account password'))
    } finally {
      setBusy(false)
    }
  }

  async function sendPasswordReset() {
    if (!client || !authClient) return
    setBusy(true)
    setError('')
    setPassword('')
    try {
      const result = await requestOwnerPasswordReset(authClient, ownerEmail, window.location.origin)
      if (result.ok) {
        setNotice('Password reset instructions were sent if this account is eligible. After resetting, sign in and use your cloud recovery credential to rewrap the vault key.')
      } else {
        setError(result.error)
      }
    } finally {
      setBusy(false)
    }
  }

  async function unlock(event: FormEvent) {
    event.preventDefault()
    if (!session) return
    if (password.length === 0) {
      setError('Enter your vault password.')
      return
    }
    if (recoveryMode && recoveryCredential.trim().length === 0) {
      setError('Enter your cloud recovery credential.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      let loaded = await fetchCloudConfig(session.access_token)
      if ('exists' in loaded && loaded.exists === false) {
        if (recoveryMode) throw new Error('There is no cloud vault to recover for this account')
        const created = await createCloudKey(password, session.user.id)
        try {
          await createCloudConfig(session.access_token, created.config)
        } catch (cause) {
          if (!(cause instanceof Error) || !cause.message.includes('already initialized')) throw cause
          loaded = await fetchCloudConfig(session.access_token)
          if (!isCloudKeyConfig(loaded)) throw new Error('Cloud vault initialization could not be completed')
          setConfig(loaded)
          const existingKey = await unlockCloudKey(password, session.user.id, loaded)
          const decrypted = await loadItems(session.access_token, session.user.id, existingKey)
          setCloudKey(existingKey)
          applyDecryptedItems(decrypted)
          setCloudSection('dashboard')
          setPassword('')
          return
        }
        loaded = created.config
        setRecoveryCodeToSave(created.recoveryCode)
        setNotice('Save this recovery credential somewhere safe. It is shown only during vault creation and can recover the encryption key after an authentication password reset.')
        const decrypted = await loadItems(session.access_token, session.user.id, created.key)
        setConfig(created.config)
        setCloudKey(created.key)
        applyDecryptedItems(decrypted)
        setCloudSection('dashboard')
        setPassword('')
        return
      }
      if (!isCloudKeyConfig(loaded)) throw new Error('Cloud vault key configuration is invalid')
      setConfig(loaded)
      let unlockedKey: CryptoKey
      if (recoveryMode) {
        const recovered = await recoverCloudKey(recoveryCredential, password, session.user.id, loaded)
        await recoverCloudConfig(session.access_token, recovered.config)
        setConfig(recovered.config)
        unlockedKey = recovered.key
        setRecoveryMode(false)
        setRecoveryCredential('')
        setNotice('Encryption key recovered and rewrapped using the current account password.')
      } else {
        try {
          unlockedKey = await unlockCloudKey(password, session.user.id, loaded)
          if (loaded.pending_wrapped_vmk) {
            await cloudJson<void>('config/pending', session.access_token, { method: 'DELETE' })
            setConfig({ ...loaded, pending_kdf_salt: null, pending_wrapped_vmk: null, pending_wrap_iv: null, pending_kdf_iterations: null })
          }
        } catch (activeError) {
          const pending = configWithPending(loaded)
          if (!pending) throw activeError
          unlockedKey = await unlockCloudKey(password, session.user.id, pending)
          await cloudJson<void>('config/finalize', session.access_token, { method: 'POST', body: '{}' })
          setConfig(pending)
          setNotice('Finished an interrupted password change.')
        }
      }
      const decrypted = await loadItems(session.access_token, session.user.id, unlockedKey)
      setCloudKey(unlockedKey)
      applyDecryptedItems(decrypted)
      setCloudSection('dashboard')
      setPassword('')
    } catch (cause) {
      if (!recoveryMode && password) {
        try {
          const loaded = await fetchCloudConfig(session.access_token)
          if (isCloudKeyConfig(loaded)) setConfig(loaded)
        } catch {
          setError(errorMessage(cause, 'Could not unlock the cloud vault'))
          setPassword('')
          setBusy(false)
          return
        }
      }
      setError(errorMessage(cause, recoveryMode ? 'Cloud key recovery failed' : 'Could not unlock the cloud vault'))
      setPassword('')
    } finally {
      setBusy(false)
    }
  }

  async function refresh() {
    if (!session || !cloudKey) return
    setBusy(true)
    setError('')
    try {
      applyDecryptedItems(await loadItems(session.access_token, session.user.id, cloudKey))
      return true
    } catch (cause) {
      setError(errorMessage(cause, 'Could not refresh cloud files'))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function manualRefresh() {
    setRefreshing(true)
    setNotice('')
    if (await refresh()) setNotice('Vault is up to date')
    setRefreshing(false)
  }

  async function renameItem(item: DecryptedItem, name: string, isUndo = false) {
    if (!session || !cloudKey) return
    setError('')
    try {
      const metadata: CloudMetadata = { ...item.metadata, name, modified: new Date().toISOString() }
      const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, item.record.id, metadata)
      await renameCloudItem(session.access_token, item.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
      if (!await refresh()) return
      const message = isUndo ? 'Rename undone' : 'Renamed'
      setNotice(message)
      setUndo(isUndo ? null : { message, run: () => renameItem({ record: item.record, metadata }, item.metadata.name, true) })
    } catch (cause) {
      setError(errorMessage(cause, 'Could not rename the item'))
    }
  }

  async function createFolder(event: FormEvent) {
    event.preventDefault()
    if (!session || !cloudKey || !folderName.trim()) return
    setBusy(true)
    setError('')
    try {
      const id = crypto.randomUUID()
      const metadata: CloudFolderMetadata = {
        kind: 'folder',
        name: folderName.trim(),
        parentId: activeFolderId ?? undefined,
        modified: new Date().toISOString(),
      }
      const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, id, metadata)
      await cloudJson<void>('items', session.access_token, {
        method: 'POST',
        body: JSON.stringify({ id, item_kind: 'folder', parent_id: metadata.parentId ?? null, ...encrypted }),
      })
      applyDecryptedItems(await loadItems(session.access_token, session.user.id, cloudKey))
      setFolderName('')
      setShowFolderForm(false)
    } catch (cause) {
      setError(errorMessage(cause, 'Could not create folder'))
    } finally {
      setBusy(false)
    }
  }

  async function applyRename() {
    if (!session || !cloudKey || !renameTarget) return
    const item = renameTarget
    const newName = renameDraft.trim()
    if (!newName) return
    const metadata: CloudMetadata = isFileMetadata(item.metadata)
      ? { ...item.metadata, name: newName, modified: new Date().toISOString() }
      : { ...item.metadata, name: newName, modified: new Date().toISOString() }
    try {
      const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, item.record.id, metadata)
      await renameCloudItem(session.access_token, item.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
      setRenameTarget(null)
      setRenameDraft('')
      await refresh()
    } catch (cause) {
      setError(errorMessage(cause, 'Could not rename the item'))
    }
  }

  async function applyMove() {
    if (!session || !moveTarget) return
    try {
      await indexCloudItemParent(session.access_token, moveTarget.record.id, moveDestination)
      const siblings = items.filter((other) => other.record.id !== moveTarget.record.id && seriesOf(other) === seriesOf(moveTarget) && archivedAt(other))
      for (const old of siblings) {
        await indexCloudItemParent(session.access_token, old.record.id, moveDestination)
      }
      setMoveTarget(null)
      setMoveDestination(null)
      await refresh()
    } catch (cause) {
      setError(errorMessage(cause, 'Could not move the item'))
    }
  }

  async function toggleFavorite(item: DecryptedItem) {
    if (!session || !cloudKey) return
    try {
      await toggleCloudFavorite(session.access_token, item.record.id)
      await refresh()
    } catch (cause) {
      setError(errorMessage(cause, 'Could not update the favorite'))
    }
  }

  async function toggleCloudPin(item: DecryptedItem) {
    if (!session || !cloudKey) return
    const pinned = item.metadata.pinned !== true
    try {
      const metadata: CloudMetadata = {
        ...item.metadata,
        pinned,
        modified: new Date().toISOString(),
      }
      const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, item.record.id, metadata)
      await renameCloudItem(session.access_token, item.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
      await refresh()
      setError(pinned ? '' : '')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not update pin'))
    }
  }

  async function toggleCloudTag(item: DecryptedItem, tag: string) {
    if (!session || !cloudKey) return
    const current = Array.isArray(item.metadata.tags) ? [...item.metadata.tags] : []
    const normalized = tag.trim().toLowerCase()
    if (!normalized) return
    const next = current.includes(normalized) ? current.filter((t) => t !== normalized) : [...current, normalized]
    try {
      const metadata: CloudMetadata = {
        ...item.metadata,
        tags: next,
        modified: new Date().toISOString(),
      }
      const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, item.record.id, metadata)
      await renameCloudItem(session.access_token, item.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
      await refresh()
    } catch (cause) {
      setError(errorMessage(cause, 'Could not update tags'))
    }
  }

  async function updateCloudExpiry(item: DecryptedItem, expiryDate: string | null, reminderEnabled?: boolean, reminderDays?: number[]) {
    if (!session || !cloudKey) return
    try {
      const metadata: CloudMetadata = {
        ...item.metadata,
        expiryDate,
        reminderEnabled: reminderEnabled ?? item.metadata.reminderEnabled ?? true,
        reminderDays: reminderDays ?? item.metadata.reminderDays ?? [30, 15, 7, 1],
        modified: new Date().toISOString(),
      }
      const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, item.record.id, metadata)
      await renameCloudItem(session.access_token, item.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
      await refresh()
      setError('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not update expiry date'))
    }
  }

  function saveExpiry(id: string, date: string | null) {
    const item = items.find((entry) => entry.record.id === id)
    if (!item) return
    if (DEMO) setItems((current) => current.map((entry) => entry.record.id === id ? { ...entry, metadata: { ...entry.metadata, expiryDate: date } } : entry))
    else void updateCloudExpiry(item, date)
  }

  async function applyCloudTagDraft() {
    if (!tagDraft.trim()) return
    const targets = tagTargetItems.length > 0 ? tagTargetItems : []
    if (targets.length === 0) {
      setError('Select one or more items to apply a tag.')
      return
    }
    try {
      await Promise.all(targets.map((item) => toggleCloudTag(item, tagDraft)))
      setTagDraft('')
      setError('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not apply tag'))
    }
  }

  async function cloudBulkPin(pinned: boolean) {
    if (!session || !cloudKey || selectedIds.size === 0) return
    const targets = [...visibleFolders, ...visibleFiles].filter((item) => selectedIds.has(item.record.id))
    try {
      await Promise.all(targets.map((item) => {
        const updated = { ...item.metadata, pinned, modified: new Date().toISOString() }
        return encryptCloudMetadata(cloudKey, session.user.id, item.record.id, updated).then((enc) =>
          renameCloudItem(session.access_token, item.record.id, enc.encrypted_metadata, enc.metadata_iv),
        )
      }))
      await refresh()
      setError('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not update pins.'))
    }
  }

  async function cloudBulkFavorite(starred: boolean) {
    if (!session || !cloudKey || selectedIds.size === 0) return
    const targets = [...visibleFolders, ...visibleFiles].filter((item) => selectedIds.has(item.record.id))
    try {
      await Promise.all(targets.map(async (item) => {
        const isFav = favoriteIds.has(item.record.id)
        if (starred && !isFav) {
          await toggleCloudFavorite(session.access_token, item.record.id)
        } else if (!starred && isFav) {
          await toggleCloudFavorite(session.access_token, item.record.id)
        }
      }))
      await refresh()
      setError('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not update favorites.'))
    }
  }

  async function cloudBulkTagAdd() {
    if (!cloudBulkTagDraft.trim() || selectedIds.size === 0) return
    const targets = [...visibleFolders, ...visibleFiles].filter((item) => selectedIds.has(item.record.id))
    try {
      await Promise.all(targets.map((item) => toggleCloudTag(item, cloudBulkTagDraft)))
      setCloudBulkTagDraft('')
      setError('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not apply tag.'))
    }
  }

  async function saveCloudSearch() {
    if (!session || !cloudKey) return
    const name = cloudSearchNameDraft.trim()
    if (!name) return
    if (cloudSavedSearches.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      setError('A saved search with that name already exists.')
      return
    }
    const search: SavedSearch = {
      id: crypto.randomUUID(),
      name,
      query: searchQuery,
      filters: {
        tags: [...cloudTagFilter],
        pinned: cloudPinFilter,
        starred: null,
      },
      sort: sortBy,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    try {
      await createCloudSavedSearch(session.user.id, cloudKey, () => session.access_token, search)
      await refresh()
      setCloudSearchNameDraft('')
      setError('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not save the cloud search.'))
    }
  }

  async function renameCloudSearch(itemId: string, name: string) {
    if (!session || !cloudKey || !name.trim()) return
    const search = cloudSavedSearches.find((s) => s.itemId === itemId)
    if (!search) return
    if (cloudSavedSearches.some((s) => s.itemId !== itemId && s.name.toLowerCase() === name.trim().toLowerCase())) {
      setError('A saved search with that name already exists.')
      return
    }
    const updated: SavedSearch = { ...search, name: name.trim(), updatedAt: new Date().toISOString() }
    try {
      await updateCloudSavedSearch(itemId, session.user.id, cloudKey, () => session.access_token, updated)
      await refresh()
      setCloudEditingSearchId(null)
      setCloudEditNameDraft('')
      setError('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not rename the saved search.'))
    }
  }

  async function deleteCloudSearch(itemId: string) {
    if (!session || !cloudKey) return
    try {
      await deleteCloudSavedSearch(itemId, session.user.id, cloudKey, () => session.access_token)
      await refresh()
      setError('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not delete the saved search.'))
    }
  }

  function openCloudSearch(search: CloudSavedSearch) {
    setSearchQuery(search.query ?? '')
    setCloudTagFilter(new Set(search.filters?.tags ?? []))
    setCloudPinFilter(search.filters?.pinned ?? null)
    setSortBy(search.sort as typeof sortBy)
    setActiveFolderId(null)
    setCloudSection('files')
    setNotice('Saved search opened')
  }

  async function moveItemToTrash(item: DecryptedItem) {
    if (!session || !cloudKey) return
    try {
      await trashCloudItem(session.access_token, item.record.id)
      await refresh()
      setNotice('Moved to trash')
      setUndo({ message: 'Moved to trash', run: async () => { await restoreFromTrash(item); setNotice('Restored') } })
    } catch (cause) {
      setError(errorMessage(cause, 'Could not move the item to trash'))
    }
  }

  async function restoreFromTrash(item: DecryptedItem) {
    if (!session || !cloudKey) return
    try {
      await restoreCloudItem(session.access_token, item.record.id)
      await refresh()
    } catch (cause) {
      setError(errorMessage(cause, 'Could not restore the item'))
    }
  }
  function findCloudItem(id: string): DecryptedItem | undefined {
    return items.find((item) => item.record.id === id)
      ?? trashItems.find((item) => item.record.id === id)
  }

  function beginCloudKeywords(item: DecryptedItem) {
    setKeywordTargetId(item.record.id)
  }

  async function saveCloudKeywords(id: string, keywords: string[]): Promise<void> {
    if (!session || !cloudKey) throw new Error('Unlock the cloud vault before editing search keywords.')
    const epoch = cloudSessionEpochRef.current
    const target = findCloudItem(id)
    if (!target) throw new Error('This item is no longer available. Refresh and try again.')
    const normalized = normalizeCustomKeywords(keywords)
    const metadata: CloudMetadata = isFileMetadata(target.metadata)
      ? { ...target.metadata, keywords: normalized.length > 0 ? normalized : undefined }
      : { ...target.metadata, keywords: normalized.length > 0 ? normalized : undefined }
    const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, target.record.id, metadata)
    await renameCloudItem(session.access_token, target.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
    if (epoch !== cloudSessionEpochRef.current) return
    const updated: DecryptedItem = { record: target.record, metadata }
    setItems((current) => current.map((item) => item.record.id === id ? updated : item))
    setTrashItems((current) => current.map((item) => item.record.id === id ? updated : item))
    try {
      const refreshed = await loadItems(session.access_token, session.user.id, cloudKey)
      if (epoch === cloudSessionEpochRef.current) applyDecryptedItems(refreshed)
    } catch {
      // The encrypted metadata update succeeded; keep the optimistic local copy
      // until the next manual refresh rather than discarding the change.
    }
    if (epoch === cloudSessionEpochRef.current) {
      setNotice(normalized.length > 0 ? 'Search keywords updated' : 'Search keywords removed')
    }
  }

  void [applyRename, applyMove, toggleFavorite, moveItemToTrash, restoreFromTrash]

  async function uploadCloudFile(
    file: File,
    parentId: string | undefined,
    id: string,
    migration?: { sourceId: string; fingerprint: string },
    avatarRole?: 'avatar' | 'avatar-pointer',
    modifiedAt?: string,
  ) {
    if (!session || !cloudKey) throw new Error('Unlock the cloud vault before uploading')
    let uploadStarted = false
    try {
      const chunkCount = Math.max(1, Math.ceil(file.size / CLOUD_CHUNK_SIZE))
      if (chunkCount > 1024) throw new Error('This MVP supports files up to 4 GiB')
      const dekBytes = randomBytes(32)
      const dek = await crypto.subtle.importKey('raw', bytesToArrayBuffer(dekBytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
      const wrapped = await wrapCloudDek(cloudKey, session.user.id, id, dekBytes)
      dekBytes.fill(0)
      const ivs: Uint8Array[] = []
      const seenIvs = new Set<string>()
      for (let index = 0; index < chunkCount; index += 1) {
        const iv = randomBytes(12)
        trackUniqueChunkIv(iv, seenIvs)
        ivs.push(iv)
      }
      const metadata: CloudFileMetadata = {
        kind: 'file',
        name: avatarRole === 'avatar' ? 'avatar.webp' : avatarRole === 'avatar-pointer' ? 'avatar-pointer.json' : file.name,
        type: avatarRole === 'avatar'
          ? (file.type || 'image/webp')
          : avatarRole === 'avatar-pointer'
            ? 'application/json'
            : (file.type || 'application/octet-stream'),
        avatarRole,
        bytes: file.size,
        modified: modifiedAt ?? new Date().toISOString(),
        parentId,
        chunkSize: CLOUD_CHUNK_SIZE,
        chunkIvs: ivs.map(encodeBase64),
        ...wrapped,
        ...(migration ? {
          migrationSourceId: migration.sourceId,
          migrationFingerprint: migration.fingerprint,
        } : {}),
      }
      const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, id, metadata)
      uploadStarted = true
      await cloudJson<void>('uploads', session.access_token, {
        method: 'POST',
        body: JSON.stringify({
          id,
          item_kind: 'file',
          parent_id: parentId ?? null,
          chunk_count: chunkCount,
          chunk_size: CLOUD_CHUNK_SIZE,
          data_length: file.size,
          ...encrypted,
        }),
      })
      setProgress({ done: 0, total: chunkCount })
      for (let index = 0; index < chunkCount; index += 1) {
        const plaintext = await file.slice(index * CLOUD_CHUNK_SIZE, (index + 1) * CLOUD_CHUNK_SIZE).arrayBuffer()
        const chunk = await encryptFileChunk(
          dek,
          id,
          index,
          chunkCount,
          file.size,
          CLOUD_CHUNK_SIZE,
          plaintext,
          ivs[index],
        )
        await cloudJson<void>(`uploads/${id}/chunks/${index}`, session.access_token, {
          method: 'PUT',
          body: chunk.ciphertext,
        })
        setProgress({ done: index + 1, total: chunkCount })
      }
      await cloudJson<void>(`uploads/${id}/complete`, session.access_token, { method: 'POST', body: '{}' })
    } catch (cause) {
      let cleanupMessage = ''
      if (uploadStarted) {
        try {
          await cloudJson<void>(`uploads/${id}`, session.access_token, { method: 'DELETE' })
        } catch (cleanupCause) {
          cleanupMessage = ` Incomplete encrypted data may remain in cloud storage: ${errorMessage(cleanupCause, 'cleanup failed')}.`
        }
      }
      throw new Error(`${errorMessage(cause, `Could not upload ${file.name}`)}${cleanupMessage}`)
    }
  }

  async function uploadFiles(event: ChangeEvent<HTMLInputElement>) {
    if (!session || !cloudKey) return
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length) return
    setBusy(true)
    setError('')
    try {
      for (const file of files) {
        await uploadCloudFile(file, activeFolderId ?? undefined, crypto.randomUUID())
      }
      applyDecryptedItems(await loadItems(session.access_token, session.user.id, cloudKey))
      setNotice(files.length === 1 ? 'File uploaded' : `${files.length} files uploaded`)
    } catch (cause) {
      setError(errorMessage(cause, 'Could not upload cloud file'))
    } finally {
      setProgress(null)
      setBusy(false)
    }
  }

  async function importGuestFile(file: File, item: GuestInboxItem) {
    if (!session || !cloudKey) throw new Error('Unlock the cloud vault before importing')
    const token = session.access_token
    const ownerId = session.user.id
    let list = await loadItems(token, ownerId, cloudKey)
    const sourceId = `guest:${item.id}`
    // A retry after a failed cleanup must not import the same file twice.
    if (alreadyImported(list, sourceId)) return
    let parentId: string | undefined
    for (const name of ['Guest uploads', item.guest_name]) {
      const found = list.find((entry) => isFolderMetadata(entry.metadata) && entry.metadata.name === name && (entry.metadata.parentId ?? undefined) === parentId)
      if (found) { parentId = found.record.id; continue }
      const id = crypto.randomUUID()
      const metadata: CloudFolderMetadata = { kind: 'folder', name, parentId, modified: new Date().toISOString() }
      const encrypted = await encryptCloudMetadata(cloudKey, ownerId, id, metadata)
      await cloudJson<void>('items', token, { method: 'POST', body: JSON.stringify({ id, item_kind: 'folder', parent_id: parentId ?? null, ...encrypted }) })
      parentId = id
    }
    try {
      await uploadCloudFile(file, parentId, crypto.randomUUID(), { sourceId, fingerprint: item.id }, undefined, item.created_at)
    } finally {
      setProgress(null)
    }
    list = await loadItems(token, ownerId, cloudKey)
    applyDecryptedItems(list)
  }

  async function localMigrationId(sourceId: string, kind: string): Promise<string> {
    const seed = new TextEncoder().encode(`ashraful-cloud-migration:v1:${session?.user.id}:${kind}:${sourceId}`)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytesToArrayBuffer(seed)))
    const bytes = digest.slice(0, 16)
    bytes[6] = (bytes[6] & 0x0f) | 0x50
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }

  async function importLocalBackup(event: FormEvent) {
    event.preventDefault()
    if (!session || !cloudKey || !localVaultBackupFile) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const entries = await readEncryptedBackup(await localVaultBackupFile.arrayBuffer(), localBackupRecoveryKey.trim())
      const trashedCount = entries.filter((entry) => entry.kind === 'file' && Boolean(entry.metadata.trashed)).length
      if (trashedCount && !window.confirm(`${trashedCount} trashed local file(s) will be skipped. All active files and folders will be copied; nothing will be removed from the local vault. Continue?`)) {
        return
      }
      const currentItems = await loadItems(session.access_token, session.user.id, cloudKey)
      const existingById = new Map(currentItems.map((item) => [item.record.id, item]))
      const idMap = new Map<string, string>()
      for (const entry of entries) idMap.set(entry.id, await localMigrationId(entry.id, entry.kind))

      for (const entry of entries.filter((item) => item.kind === 'folder')) {
        const name = typeof entry.metadata.name === 'string' ? entry.metadata.name : ''
        if (!name) throw new Error('Local backup contains a folder without a name')
        const localParent = entry.metadata.parentId ?? entry.metadata.folderId
        const parentId = typeof localParent === 'string' ? idMap.get(localParent) : undefined
        if (typeof localParent === 'string' && !parentId) throw new Error('Local backup folder relationship is invalid')
        const id = idMap.get(entry.id)
        if (!id) throw new Error('Could not map a local folder identifier')
        const fingerprint = await sha256(bytesToArrayBuffer(new TextEncoder().encode(JSON.stringify({
          kind: 'folder',
          name,
          parentId,
        }))))
        const existing = existingById.get(id)
        if (existing) {
          if (isFolderMetadata(existing.metadata)
            && existing.metadata.migrationSourceId === entry.id
            && existing.metadata.migrationFingerprint === fingerprint) continue
          throw new Error(`Cloud folder "${name}" conflicts with a prior migration; no item was overwritten`)
        }
        await cloudJson<void>(`uploads/${id}`, session.access_token, { method: 'DELETE' })
        const metadata: CloudFolderMetadata = {
          kind: 'folder',
          name,
          parentId,
          modified: typeof entry.metadata.modified === 'string' ? entry.metadata.modified : new Date().toISOString(),
          migrationSourceId: entry.id,
          migrationFingerprint: fingerprint,
        }
        const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, id, metadata)
        await cloudJson<void>('items', session.access_token, {
          method: 'POST',
          body: JSON.stringify({ id, item_kind: 'folder', parent_id: parentId ?? null, ...encrypted }),
        })
      }

      const fileEntries = entries.filter((entry) => entry.kind === 'file' && !entry.metadata.trashed)
      for (const [index, entry] of fileEntries.entries()) {
        const name = typeof entry.metadata.name === 'string' ? entry.metadata.name : ''
        if (!name) throw new Error('Local backup contains a file without a name')
        const localParent = entry.metadata.parentId ?? entry.metadata.folderId
        const parentId = typeof localParent === 'string' ? idMap.get(localParent) : undefined
        if (typeof localParent === 'string' && !parentId) throw new Error('Local backup folder relationship is invalid')
        const id = idMap.get(entry.id)
        if (!id) throw new Error('Could not map a local file identifier')
        const type = typeof entry.metadata.type === 'string' ? entry.metadata.type : 'application/octet-stream'
        const contentFingerprint = await sha256(entry.data)
        const fingerprint = await sha256(bytesToArrayBuffer(new TextEncoder().encode(JSON.stringify({
          contentFingerprint,
          name,
          parentId,
          type,
        }))))
        const existing = existingById.get(id)
        if (existing) {
          if (isFileMetadata(existing.metadata)
            && existing.metadata.migrationSourceId === entry.id
            && existing.metadata.migrationFingerprint === fingerprint) continue
          throw new Error(`Cloud file "${name}" conflicts with a prior migration; no item was overwritten`)
        }
        await cloudJson<void>(`uploads/${id}`, session.access_token, { method: 'DELETE' })
        const file = new File(
          [entry.data],
          name,
          { type },
        )
        setNotice(`Re-encrypting local backup file ${index + 1} of ${fileEntries.length}. The local vault is unchanged.`)
        await uploadCloudFile(file, parentId, id, { sourceId: entry.id, fingerprint })
      }
      applyDecryptedItems(await loadItems(session.access_token, session.user.id, cloudKey))
      setLocalVaultBackupFile(null)
      setLocalBackupRecoveryKey('')
      setNotice(`Local backup import finished. ${trashedCount} trashed file(s) were skipped; the local vault and backup were not modified.`)
    } catch (cause) {
      setError(errorMessage(cause, 'Could not import the local vault backup'))
    } finally {
      setProgress(null)
      setBusy(false)
    }
  }

  function cancelFolderZip() {
    folderZipAbortRef.current?.abort()
  }

  async function downloadFolderZip(folder: DecryptedItem) {
    if (!session || !cloudKey || !isFolderMetadata(folder.metadata) || folderZipAbortRef.current) return
    if (folder.record.status !== 'complete') {
      setError('Only completed folders can be downloaded.')
      return
    }
    const token = session.access_token
    const ownerId = session.user.id
    const key = cloudKey
    const archiveItems = cloudFolderArchiveItems(items, trashItems)
    let plan
    try {
      plan = planFolderArchive(archiveItems, folder.record.id)
    } catch (cause) {
      setError(errorMessage(cause, 'Could not read this folder'))
      return
    }
    const suggestedName = zipFileNameForFolder(folder.metadata.name)
    const savePicker = (window as CloudSaveFilePickerWindow).showSaveFilePicker
    const abortController = new AbortController()
    folderZipAbortRef.current = abortController
    let writable: CloudFileWriter | undefined
    let memorySink: MemoryZipSink | undefined
    setBusy(true)
    setError('')
    setNotice('')
    try {
      let sink: ZipSink
      if (savePicker) {
        let handle
        try {
          handle = await savePicker.call(window, { suggestedName })
        } catch (cause) {
          if (isAbortError(cause)) return
          throw cause
        }
        if (abortController.signal.aborted || folderZipAbortRef.current !== abortController) return
        writable = await handle.createWritable()
        if (abortController.signal.aborted || folderZipAbortRef.current !== abortController) {
          await writable.abort()
          writable = undefined
          return
        }
        sink = createWritableZipSink(writable)
      } else {
        memorySink = new MemoryZipSink()
        sink = memorySink
      }
      setFolderZip({ folderId: folder.record.id, progress: initialFolderZipProgress(plan) })
      const result = await writeFolderZip({
        items: archiveItems,
        rootId: folder.record.id,
        sink,
        signal: abortController.signal,
        onProgress: (progress) => {
          if (!abortController.signal.aborted) {
            setFolderZip({ folderId: folder.record.id, progress })
          }
        },
        shouldFinalize: (summary) => summary.failed.length === 0 || summary.filesWritten > 0,
        openFile: (entry) => {
          const archiveItem = items.find((candidate) => candidate.record.id === entry.itemId)
          if (!archiveItem || archiveItem.record.item_kind !== 'file' || !isFileMetadata(archiveItem.metadata)) {
            throw new Error('The cloud file record is missing')
          }
          return openCloudZipFile({
            key,
            ownerId,
            token,
            record: archiveItem.record,
            metadata: archiveItem.metadata,
            signal: abortController.signal,
            fetchChunk: cloudBinary,
          })
        },
      })
      if (!result.finalized) {
        if (writable) {
          await writable.abort()
          writable = undefined
        }
        const outcome = describeFolderZipOutcome(result)
        if (folderZipAbortRef.current === abortController) setError(outcome.message)
        return
      }
      if (abortController.signal.aborted) {
        if (writable) {
          await writable.abort()
          writable = undefined
        }
        return
      }
      if (writable) {
        await writable.close()
        writable = undefined
      } else if (memorySink) {
        const blob = memorySink.toBlob()
        memorySink.clear()
        memorySink = undefined
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = suggestedName
        anchor.hidden = true
        document.body.append(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      const outcome = describeFolderZipOutcome(result)
      if (folderZipAbortRef.current !== abortController) return
      if (outcome.partial) setError(outcome.message)
      else setNotice(outcome.message)
    } catch (cause) {
      if (writable) {
        try {
          await writable.abort()
        } catch {
          // Keep the original failure; the handle is discarded with this operation.
        }
        writable = undefined
      }
      if (folderZipAbortRef.current !== abortController) return
      if (isAbortError(cause)) {
        setNotice('Folder download cancelled.')
        return
      }
      setError(errorMessage(cause, 'Could not download this folder as a ZIP'))
    } finally {
      if (folderZipAbortRef.current === abortController) {
        folderZipAbortRef.current = null
        setFolderZip(null)
      }
      setBusy(false)
    }
  }

  async function downloadFile(item: DecryptedItem): Promise<boolean> {
    if (!session || !cloudKey || item.record.status !== 'complete' || !isFileMetadata(item.metadata)) return false
    setBusy(true)
    setError('')
    let writer: CloudFileWriter | undefined
    try {
      const metadata = item.metadata
      const dek = await unwrapCloudDek(cloudKey, session.user.id, item.record.id, metadata.wrappedDek, metadata.dekIv)
      const saveWindow = window as CloudSaveFilePickerWindow
      if (saveWindow.showSaveFilePicker) {
        const handle = await saveWindow.showSaveFilePicker({ suggestedName: metadata.name })
        writer = await handle.createWritable()
      }
      const chunks: BlobPart[] = []
      for (let index = 0; index < item.record.chunk_count; index += 1) {
        const ciphertext = await cloudBinary(`items/${item.record.id}/chunks/${index}`, session.access_token)
        const iv = decodeBase64(metadata.chunkIvs[index])
        const plaintext = await decryptFileChunk(dek, {
          id: encryptedChunkId(item.record.id, index),
          fileId: item.record.id,
          index,
          iv,
          ciphertext,
        }, item.record.chunk_count, metadata.bytes, metadata.chunkSize)
        if (writer) await writer.write(new Uint8Array(plaintext))
        else chunks.push(plaintext)
      }
      if (writer) {
        await writer.close()
      } else {
        const blob = new Blob(chunks, { type: metadata.type })
        const objectUrl = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = objectUrl
        anchor.download = metadata.name
        anchor.click()
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      }
      return true
    } catch (cause) {
      if (writer) {
        try {
          await writer.abort()
        } catch (abortCause) {
          setError(`${errorMessage(cause, 'Could not download file')}; also could not clean up the partial download: ${errorMessage(abortCause, 'unknown error')}`)
          setBusy(false)
          return false
        }
      }
      setError(errorMessage(cause, 'Could not download file'))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function requestFileDelete(item: DecryptedItem): Promise<void> {
    if (!session || !cloudKey || !isFileMetadata(item.metadata)) return
    const siblings = items.filter((other) => other.record.id !== item.record.id && seriesOf(other) === seriesOf(item) && archivedAt(other))
    for (const old of siblings) {
      try { await cloudJson<void>(`items/${old.record.id}`, session.access_token, { method: 'DELETE' }) } catch { /* best effort */ }
    }
    await cloudJson<void>(`items/${item.record.id}`, session.access_token, { method: 'DELETE' })
    setItems((current) => current.filter((entry) => entry.record.id !== item.record.id && !siblings.some((s) => s.record.id === entry.record.id)))
  }

  async function deleteFile(item: DecryptedItem) {
    if (!session || !cloudKey || !isFileMetadata(item.metadata)) return
    const key = cloudKey
    const permanentMessage = item.record.status === 'trashed'
      ? `Permanently delete "${item.metadata.name}" from cloud storage? This removes the file and its encrypted chunks.`
      : `Permanently delete "${item.metadata.name}" from cloud storage?`
    if (item.record.status !== 'deleting' && item.record.status !== 'trashed'
      && !window.confirm(permanentMessage)) return
    setBusy(true)
    setError('')
    try {
      await requestFileDelete(item)
      setNotice('File deleted')
    } catch (cause) {
      const deletionError = errorMessage(cause, 'Could not delete the cloud file')
      try {
        applyDecryptedItems(await loadItems(session.access_token, session.user.id, key))
        setError(deletionError)
      } catch (refreshCause) {
        setError(`${deletionError}. Could not refresh the pending deletion state: ${errorMessage(refreshCause, 'refresh failed')}`)
      }
    } finally {
      setBusy(false)
    }
  }

  async function deleteFolder(item: DecryptedItem) {
    if (!session || !isFolderMetadata(item.metadata)) return
    if (items.some((child) => child.metadata.parentId === item.record.id)) {
      setError('Only empty folders can be deleted. Move or delete their contents first.')
      return
    }
    if (item.record.status === 'trashed') {
      if (!window.confirm(`Permanently delete "${item.metadata.name}" from cloud storage? This removes the folder and its trashed contents.`)) return
    } else if (!window.confirm(`Permanently delete empty folder "${item.metadata.name}" from cloud storage?`)) return
    setBusy(true)
    setError('')
    try {
      await cloudJson<void>(`items/${item.record.id}`, session.access_token, { method: 'DELETE' })
      setItems((current) => current.filter((entry) => entry.record.id !== item.record.id))
      setNotice('Folder deleted')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not delete the cloud folder'))
    } finally {
      setBusy(false)
    }
  }

  async function downloadSelected() {
    if (!session || !cloudKey) return
    const selected = items.filter((item) => selectedIds.has(item.record.id))
    const downloadable: DecryptedItem[] = []
    let skippedFolders = 0
    let skippedPending = 0
    for (const item of selected) {
      if (isFileMetadata(item.metadata) && item.record.status === 'complete') downloadable.push(item)
      else if (isFolderMetadata(item.metadata)) skippedFolders += 1
      else if (isFileMetadata(item.metadata) && item.record.status === 'deleting') skippedPending += 1
    }
    const skipNotes: string[] = []
    if (skippedFolders > 0) skipNotes.push(`${skippedFolders} folder(s) skipped (folders are not downloaded)`)
    if (skippedPending > 0) skipNotes.push(`${skippedPending} file(s) skipped (deletion already pending)`)
    if (downloadable.length === 0) {
      setNotice(`No complete files are selected for download.${skipNotes.length > 0 ? ` ${skipNotes.join('; ')}.` : ''}`)
      return
    }
    setBusy(true)
    setError('')
    let succeeded = 0
    const failed: string[] = []
    try {
      for (const item of downloadable) {
        if (!isFileMetadata(item.metadata)) continue
        const ok = await downloadFile(item)
        if (ok) succeeded += 1
        else failed.push(item.metadata.name)
      }
    } finally {
      setBusy(false)
    }
    setSelectedIds(new Set())
    if (failed.length > 0) {
      setError(`Downloaded ${succeeded} of ${downloadable.length} selected file(s). Failed:\n• ${failed.join('\n• ')}\n${skipNotes.length > 0 ? `. Skipped: ${skipNotes.join('; ')}` : ''}`)
    } else if (skipNotes.length > 0) {
      setNotice(`Downloaded ${succeeded} of ${downloadable.length} selected file(s). Skipped: ${skipNotes.join('; ')}.`)
    } else {
      setNotice(`Downloaded ${succeeded} of ${downloadable.length} selected file(s).`)
    }
  }

  function toDupFile(item: DecryptedItem): DupFile {
    const file = isFileMetadata(item.metadata) ? item.metadata : null
    return { id: item.record.id, name: item.metadata.name, bytes: file?.bytes ?? 0, modified: item.metadata.modified, hash: file?.contentFingerprint }
  }

  // Version history: each version is an ordinary encrypted item, linked through its encrypted metadata.
  async function writeVersionFields(item: DecryptedItem, change: VersionFields) {
    if (!session || !cloudKey) throw new Error('Unlock the cloud vault first')
    const metadata = { ...item.metadata, ...change } as CloudMetadata
    const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, item.record.id, metadata)
    await renameCloudItem(session.access_token, item.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
  }

  async function runVersionAction(label: string, action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (cause) {
      setError(errorMessage(cause, label))
    } finally {
      if (!DEMO && session && cloudKey) {
        try { applyDecryptedItems(await loadItems(session.access_token, session.user.id, cloudKey)) } catch { /* keep the current list */ }
      }
      setBusy(false)
    }
  }

  function uploadVersion(current: DecryptedItem, file: File) {
    void runVersionAction('Could not add the new version', async () => {
      if (DEMO) throw new Error('Uploading needs a real unlock')
      if (!session || !cloudKey) return
      const id = crypto.randomUUID()
      await uploadCloudFile(file, current.record.parent_id ?? undefined, id)
      const added = (await loadItems(session.access_token, session.user.id, cloudKey)).find((item) => item.record.id === id)
      if (!added || added.record.status !== 'complete') throw new Error('Upload did not finish. The current version is unchanged.')
      // Link the new file first, so a failure leaves both files visible.
      await writeVersionFields(added, { versionSeries: seriesOf(current) })
      // Inherit expiry date, tags, favorite and pin from the file it replaces.
      const inherited: CloudMetadata = {
        ...added.metadata,
        expiryDate: current.metadata.expiryDate,
        tags: current.metadata.tags,
        pinned: current.metadata.pinned,
      }
      const inheritedEncrypted = await encryptCloudMetadata(cloudKey, session.user.id, added.record.id, inherited)
      await renameCloudItem(session.access_token, added.record.id, inheritedEncrypted.encrypted_metadata, inheritedEncrypted.metadata_iv)
      if (favoriteIds.has(current.record.id)) await toggleCloudFavorite(session.access_token, added.record.id)
      await writeVersionFields(current, { versionSeries: seriesOf(current), versionArchivedAt: new Date().toISOString() })
    })
  }

  function restoreVersion(current: DecryptedItem, version: DecryptedItem) {
    void runVersionAction('Could not restore that version', async () => {
      const stamp = new Date().toISOString()
      if (DEMO) {
        const mark = (item: DecryptedItem, value: string | null) => ({ ...item, metadata: { ...item.metadata, versionSeries: seriesOf(current), versionArchivedAt: value } as never }) as DecryptedItem
        setItems((list) => list.map((item) => item.record.id === current.record.id ? mark(version, null) : item))
        setVersions((list) => list.map((item) => item.record.id === version.record.id ? mark(current, stamp) : item))
        return
      }
      // Unhide the old version before archiving the current one: neither can be lost.
      await writeVersionFields(version, { versionArchivedAt: null })
      await writeVersionFields(current, { versionSeries: seriesOf(current), versionArchivedAt: stamp })
    })
  }

  function deleteVersions(targets: DecryptedItem[]) {
    void runVersionAction('Could not delete the old version', async () => {
      for (const target of targets) {
        // Only archived versions of a series that still has a current file.
        if (!archivedAt(target) || !items.some((item) => seriesOf(item) === seriesOf(target))) continue
        if (!DEMO) await requestFileDelete(target)
        setVersions((list) => list.filter((item) => item.record.id !== target.record.id))
      }
    })
  }

  async function deleteSelected() {
    if (!session || !cloudKey) return
    const selected = items.filter((item) => selectedIds.has(item.record.id))
    if (selected.length === 0) return
    const targets: DecryptedItem[] = []
    const skippedFolders: DecryptedItem[] = []
    const skippedDeleting: DecryptedItem[] = []
    for (const item of selected) {
      if (isFileMetadata(item.metadata) && item.record.status === 'complete') targets.push(item)
      else if (isFolderMetadata(item.metadata)) skippedFolders.push(item)
      else if (item.record.status === 'deleting') skippedDeleting.push(item)
    }
    const skipNotes: string[] = []
    if (skippedFolders.length > 0) skipNotes.push(`${skippedFolders.length} folder(s) skipped (only empty folders can be deleted)`)
    if (skippedDeleting.length > 0) skipNotes.push(`${skippedDeleting.length} file(s) skipped (deletion already pending)`)
    if (targets.length === 0) {
      setNotice(`Nothing to delete. ${skipNotes.join('; ')}`)
      return
    }
    if (!window.confirm(`Permanently delete ${targets.length} selected item(s)?`)) return
    setBusy(true)
    setError('')
    const deleted: string[] = []
    const failed: string[] = []
    try {
      for (const item of targets) {
        if (!isFileMetadata(item.metadata)) continue
        try {
          await requestFileDelete(item)
          deleted.push(item.metadata.name)
        } catch (cause) {
          failed.push(`${item.metadata.name} (${errorMessage(cause, 'Could not delete the cloud file')})`)
          try {
            applyDecryptedItems(await loadItems(session.access_token, session.user.id, cloudKey))
          } catch {
            // Keep the current list if the refresh fails.
          }
        }
      }
      setSelectedIds(new Set())
      if (failed.length > 0) {
        setError(`Deleted ${deleted.length} of ${targets.length} selected item(s). Failed:\n• ${failed.join('\n• ')}\n${skipNotes.length > 0 ? `. Skipped: ${skipNotes.join('; ')}` : ''}`)
      } else if (skipNotes.length > 0) {
        setNotice(`Deleted ${deleted.length} selected item(s). Skipped: ${skipNotes.join('; ')}.`)
      } else {
        setNotice(`Deleted ${deleted.length} selected item(s).`)
      }
    } finally {
      setBusy(false)
    }
  }

  async function changePassword(current: string, next: string): Promise<ChangeResult> {
    if (!client || !authClient || !session || !ownerEmail || !config || !cloudKey) return { ok: false, message: 'Unlock the cloud vault first.' }
    closePreview()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await changeCloudCredential({
        verify: async () => {
          const verified = await signInWithOwner(authClient, ownerEmail, current)
          return verified.ok ? { ok: true, token: verified.session.access_token } : verified
        },
        rewrap: () => rewrapCloudKey(current, next, session.user.id, config),
        savePending: (token, changed) => cloudJson<void>('config/pending', token, { method: 'POST', body: JSON.stringify(changed.config) }),
        clearPending: (token) => cloudJson<void>('config/pending', token, { method: 'DELETE' }),
        updateAuthPassword: () => client.auth.updateUser({ password: next }),
        finalize: (token) => cloudJson<void>('config/finalize', token, { method: 'POST', body: '{}' }),
        signOutOthers: () => client.auth.signOut({ scope: 'others' }),
      })
      if (!result.ok) return result
      const { config: changed, key } = result.next
      setConfig(result.finalized ? changed : { ...changed, pending_kdf_salt: changed.kdf_salt, pending_wrapped_vmk: changed.wrapped_vmk, pending_wrap_iv: changed.wrap_iv, pending_kdf_iterations: changed.kdf_iterations })
      setCloudKey(key)
      setNotice([
        'Password changed. Files were not re-encrypted.',
        result.finalized ? '' : 'Sign out and sign in with the new password to finish.',
        result.othersSignedOut ? 'Other sessions were signed out.' : 'Other sessions could not be signed out.',
      ].filter(Boolean).join(' '))
      return { ok: true }
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    if (!client) return
    closePreview()
    setBusy(true)
    setError('')
    try {
      const { error: signOutError } = await client.auth.signOut()
      if (signOutError) setError(signOutError.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not sign out.')
    } finally {
authStorage.clear()
      setRememberSession(false)
      setPasswordResetSession(false)
      clearUnlockedState()
      setBusy(false)
    }
  }

  async function exportCloudBackup(event: FormEvent) {
    event.preventDefault()
    if (!client || !authClient || !session || !config || !cloudKey || !ownerEmail || !backupPassword) return
    setBusy(true)
    setError('')
    setNotice('')
    let writer: CloudFileWriter | undefined
    try {
      const verified = await signInWithOwner(authClient, ownerEmail, backupPassword)
      if (!verified.ok) throw new Error(verified.error)
      const token = verified.session.access_token
      const itemsToBackUp = await listCloudItems(token)
      if (itemsToBackUp.some((item) => item.status === 'deleting')) {
        throw new Error('Finish pending cloud deletions before exporting a backup')
      }
      const chunkManifest: Record<string, CloudBackupChunk[]> = {}
      let totalChunks = itemsToBackUp.reduce((total, item) => total + item.chunk_count, 0)
      let completeChunks = 0
      if (totalChunks > 0) setProgress({ done: 0, total: totalChunks })
      else setProgress(null)
      for (const record of itemsToBackUp) {
        if (record.item_kind !== 'file') continue
        const descriptors: CloudBackupChunk[] = []
        for (let index = 0; index < record.chunk_count; index += 1) {
          const bytes = await cloudBinary(`items/${record.id}/chunks/${index}`, token)
          descriptors.push({ length: bytes.byteLength, sha256: await sha256(bytes) })
          completeChunks += 1
          setProgress({ done: completeChunks, total: totalChunks })
        }
        chunkManifest[record.id] = descriptors
      }
      if (totalChunks === 0) setProgress(null)
      const backupBytes = randomBytes(32)
      const backupCode = encodeBase64(backupBytes)
      const backupKey = await crypto.subtle.importKey(
        'raw',
        bytesToArrayBuffer(backupBytes),
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt'],
      )
      backupBytes.fill(0)
      const wrappedVmk = await wrapCloudVmkForBackup(backupPassword, session.user.id, config, backupKey)
      const { header, ciphertext } = await encryptCloudBackupManifest({
        format: 1,
        ownerId: session.user.id,
        items: itemsToBackUp,
        chunks: chunkManifest,
        wrappedVmk: wrappedVmk.wrappedVmk,
        vmkIv: wrappedVmk.iv,
      }, backupKey, session.user.id)
      const saveWindow = window as CloudSaveFilePickerWindow
      if (saveWindow.showSaveFilePicker) {
        const handle = await saveWindow.showSaveFilePicker({
          suggestedName: `ashraful-cloud-${new Date().toISOString().slice(0, 10)}.avcloud`,
        })
        writer = await handle.createWritable()
      }
      const pieces: BlobPart[] = []
      const append = async (part: Uint8Array) => {
        if (writer) await writer.write(part)
        else pieces.push(bytesToArrayBuffer(part))
      }
      await append(header)
      await append(ciphertext)
      totalChunks = itemsToBackUp.reduce((total, item) => total + item.chunk_count, 0)
      completeChunks = 0
      if (totalChunks > 0) setProgress({ done: 0, total: totalChunks })
      else setProgress(null)
      for (const record of itemsToBackUp) {
        if (record.item_kind !== 'file') continue
        for (let index = 0; index < record.chunk_count; index += 1) {
          const bytes = new Uint8Array(await cloudBinary(`items/${record.id}/chunks/${index}`, token))
          const descriptor = chunkManifest[record.id][index]
          if (bytes.byteLength !== descriptor.length || await sha256(bytes.buffer) !== descriptor.sha256) {
            throw new Error('Cloud file changed while the backup was being created')
          }
          await append(cloudBackupChunkPrefix(bytes.byteLength))
          await append(bytes)
          completeChunks += 1
          setProgress({ done: completeChunks, total: totalChunks })
        }
      }
      if (writer) {
        await writer.close()
        writer = undefined
      } else {
        const blob = new Blob(pieces, { type: 'application/vnd.ashraful-vault.cloud-backup' })
        const objectUrl = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = objectUrl
        anchor.download = `ashraful-cloud-${new Date().toISOString().slice(0, 10)}.avcloud`
        anchor.click()
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      }
      backupBytes.fill(0)
      setBackupRecoveryCode(backupCode)
      setBackupPassword('')
      setNotice('Encrypted cloud backup exported. Save its backup recovery credential separately; it can restore the VMK if your account password and cloud recovery credential are unavailable.')
    } catch (cause) {
      if (writer) {
        try {
          await writer.abort()
        } catch (abortCause) {
          setError(`${errorMessage(cause, 'Cloud backup export failed')}. The partial backup file could not be cleaned up: ${errorMessage(abortCause, 'unknown error')}`)
          setBusy(false)
          setProgress(null)
          return
        }
      }
      setError(errorMessage(cause, 'Cloud backup export failed'))
    } finally {
      setProgress(null)
      setBusy(false)
    }
  }

  async function restoreCloudBackup(event: FormEvent) {
    event.preventDefault()
    if (!client || !authClient || !session || !cloudKey || !ownerEmail || !backupFile || !backupPassword) return
    closePreview()
    setBusy(true)
    setError('')
    setNotice('')
    let configWasUpdated = false
    try {
      const verified = await signInWithOwner(authClient, ownerEmail, backupPassword)
      if (!verified.ok) throw new Error(verified.error)
      const token = verified.session.access_token
      const currentItems = await listCloudItems(token)
      if (currentItems.some((item) => item.status === 'deleting')) {
        throw new Error('Finish pending cloud deletions before restoring a backup')
      }
      const parsed = await readCloudBackupManifest(backupFile, backupRestoreCode, session.user.id)
      const backupItemIds = new Set<string>()
      for (const record of parsed.manifest.items) {
        if (backupItemIds.has(record.id)) throw new Error('Backup contains duplicate item identifiers')
        backupItemIds.add(record.id)
      }
      const existingById = new Map(currentItems.map((record) => [record.id, record]))
      if (currentItems.some((record) => !backupItemIds.has(record.id))) {
        throw new Error('Restore cannot replace cloud items that are not present in this backup.')
      }
      for (const record of parsed.manifest.items) {
        const existing = existingById.get(record.id)
        if (existing && (existing.item_kind !== record.item_kind
          || existing.encrypted_metadata !== record.encrypted_metadata
          || existing.metadata_iv !== record.metadata_iv
          || existing.chunk_count !== record.chunk_count
          || existing.chunk_size !== record.chunk_size
          || Number(existing.data_length) !== Number(record.data_length))) {
          throw new Error('A cloud item conflicts with this backup. No existing item was overwritten.')
        }
      }
      const vmkBytes = await recoverVmkFromBackup(
        parsed.backupKey,
        session.user.id,
        parsed.manifest.wrappedVmk,
        parsed.manifest.vmkIv,
      )
      const recovered = await createCloudKeyFromVmk(backupPassword, session.user.id, vmkBytes)
      const decryptedItems = await Promise.all(parsed.manifest.items.map(async (record) => {
        if (!record || typeof record.id !== 'string'
          || (record.item_kind !== 'file' && record.item_kind !== 'folder')
          || typeof record.encrypted_metadata !== 'string' || typeof record.metadata_iv !== 'string') {
          throw new Error('Backup contains an invalid item record')
        }
        const metadata = await decryptCloudMetadata(
          recovered.key,
          session.user.id,
          record.id,
          record.item_kind,
          record.encrypted_metadata,
          record.metadata_iv,
        )
        if (record.item_kind === 'folder') {
          if (!isFolderMetadata(metadata) || record.chunk_count !== 0) throw new Error('Backup folder record is inconsistent')
        } else {
          if (!isFileMetadata(metadata) || metadata.bytes !== Number(record.data_length)
            || metadata.chunkSize !== CLOUD_CHUNK_SIZE || metadata.chunkIvs.length !== record.chunk_count
            || record.chunk_size !== CLOUD_CHUNK_SIZE
            || record.chunk_count < 1 || record.chunk_count > 1024) {
            throw new Error('Backup file manifest is inconsistent')
          }
          const descriptors = parsed.manifest.chunks[record.id]
          if (!descriptors || descriptors.length !== record.chunk_count) throw new Error('Backup is missing encrypted file chunks')
          descriptors.forEach((descriptor, index) => {
            const expected = (metadata.bytes === 0 ? 0 : Math.min(CLOUD_CHUNK_SIZE, metadata.bytes - index * CLOUD_CHUNK_SIZE)) + 16
            if (descriptor.length !== expected || !/^[0-9a-f]{64}$/.test(descriptor.sha256)) {
              throw new Error('Backup contains an invalid encrypted chunk')
            }
          })
        }
        return { record, metadata }
      }))
      const foldersToRestore = decryptedItems.filter((item) => item.record.item_kind === 'folder')
      const filesToRestore = decryptedItems.filter((item) => item.record.item_kind === 'file')
      const expectedChunkIds = new Set(filesToRestore.map((item) => item.record.id))
      if (Object.keys(parsed.manifest.chunks).some((id) => !expectedChunkIds.has(id))) {
        throw new Error('Backup contains an unexpected chunk manifest')
      }
      let verifiedOffset = parsed.nextOffset
      for (const { record } of filesToRestore) {
        const existing = existingById.get(record.id)
        const descriptors = parsed.manifest.chunks[record.id]
        for (let index = 0; index < descriptors.length; index += 1) {
          const result = await readCloudBackupChunk(backupFile, verifiedOffset, descriptors[index].length)
          verifiedOffset = result.nextOffset
          if (await sha256(result.ciphertext) !== descriptors[index].sha256) {
            throw new Error(`Backup chunk ${index + 1} of ${record.id} failed its integrity check`)
          }
          if (existing) {
            const existingChunk = await cloudBinary(`items/${record.id}/chunks/${index}`, token)
            if (await sha256(existingChunk) !== descriptors[index].sha256) {
              throw new Error(`Existing cloud chunk ${index + 1} of ${record.id} differs from the backup`)
            }
          }
        }
      }
      if (verifiedOffset !== backupFile.size) throw new Error('Backup contains unexpected trailing data')
      await recoverCloudConfig(token, recovered.config)
      configWasUpdated = true
      setCloudKey(recovered.key)
      setConfig(recovered.config)
      setRecoveryCodeToSave(recovered.recoveryCode)
      setNotice('Restoring encrypted backup. Keep this page open until all chunks finish.')
      const orderedFolders = [...foldersToRestore].sort((left, right) => {
        const depthOf = (folder: (typeof foldersToRestore)[number]): number => {
          let depth = 0
          let parentId = folder.metadata.parentId
          const visited = new Set([folder.record.id])
          while (parentId && !visited.has(parentId)) {
            const parent = foldersToRestore.find((candidate) => candidate.record.id === parentId)
            if (!parent) break
            visited.add(parentId)
            depth += 1
            parentId = parent.metadata.parentId
          }
          return depth
        }
        return depthOf(left) - depthOf(right)
      })
      for (const { record, metadata } of orderedFolders) {
        if (existingById.has(record.id)) continue
        await cloudJson<void>('items', token, {
          method: 'POST',
          body: JSON.stringify({
            id: record.id,
            item_kind: 'folder',
            parent_id: metadata.parentId ?? null,
            encrypted_metadata: record.encrypted_metadata,
            metadata_iv: record.metadata_iv,
          }),
        })
      }
      let offset = parsed.nextOffset
      let completed = 0
      const chunkTotal = filesToRestore.reduce((total, item) => total + item.record.chunk_count, 0)
      if (chunkTotal > 0) setProgress({ done: 0, total: chunkTotal })
      else setProgress(null)
      for (const { record, metadata } of filesToRestore) {
        const existing = existingById.get(record.id)
        if (!existing) {
          await cloudJson<void>('uploads', token, {
            method: 'POST',
            body: JSON.stringify({
              id: record.id,
              item_kind: 'file',
              parent_id: metadata.parentId ?? null,
              chunk_count: record.chunk_count,
              chunk_size: record.chunk_size,
              data_length: record.data_length,
              encrypted_metadata: record.encrypted_metadata,
              metadata_iv: record.metadata_iv,
            }),
          })
        }
        const descriptors = parsed.manifest.chunks[record.id]
        for (let index = 0; index < descriptors.length; index += 1) {
          const result = await readCloudBackupChunk(backupFile, offset, descriptors[index].length)
          offset = result.nextOffset
          if (await sha256(result.ciphertext) !== descriptors[index].sha256) {
            throw new Error(`Backup chunk ${index + 1} of ${record.id} failed its integrity check`)
          }
          if (existing) {
            const existingChunk = await cloudBinary(`items/${record.id}/chunks/${index}`, token)
            if (await sha256(existingChunk) !== descriptors[index].sha256) {
              throw new Error(`Existing cloud chunk ${index + 1} of ${record.id} differs from the backup`)
            }
          } else {
            await cloudJson<void>(`uploads/${record.id}/chunks/${index}`, token, {
              method: 'PUT',
              body: result.ciphertext,
            })
          }
          completed += 1
          setProgress({ done: completed, total: chunkTotal })
        }
        if (!existing) await cloudJson<void>(`uploads/${record.id}/complete`, token, { method: 'POST', body: '{}' })
      }
      if (offset !== backupFile.size) throw new Error('Backup contains unexpected trailing data')
      const refreshed = await loadItems(token, session.user.id, recovered.key)
      applyDecryptedItems(refreshed)
      setCloudSection('dashboard')
      setBackupFile(null)
      setBackupRestoreCode('')
      setBackupPassword('')
      setNotice('Encrypted cloud backup restored. Save the new cloud recovery credential displayed above.')
    } catch (cause) {
      const partial = configWasUpdated ? ' The vault key configuration was restored; some items may already have been copied. ' : ''
      setError(`${partial}${errorMessage(cause, 'Cloud backup restore failed')}`)
    } finally {
      setProgress(null)
      setBusy(false)
    }
  }

  function openCloudPreview(item: DecryptedItem) {
    if (!session || !cloudKey || !isFileMetadata(item.metadata)) return
    const key = cloudKey
    const token = session.access_token
    const ownerId = session.user.id
    const openId = ++previewOpenRef.current
    previewSession.close()
    setPreview(null)
    const request = createCloudPreviewRequest({
      token,
      ownerId,
      key,
      record: item.record,
      metadata: item.metadata,
    })
    if (openId !== previewOpenRef.current) return
    setPreview({ request, item })
  }

  const folders = useMemo(() => items.filter((item) => isFolderMetadata(item.metadata)), [items])
  const files = useMemo(() => items.filter((item) => isFileMetadata(item.metadata)), [items])
  const activeFolder = folders.find((item) => item.record.id === activeFolderId)
  const folderPath: DecryptedItem[] = []
  let folderCursor = activeFolder
  while (folderCursor) {
    folderPath.unshift(folderCursor)
    folderCursor = folderCursor.metadata.parentId
      ? folders.find((item) => item.record.id === folderCursor?.metadata.parentId)
      : undefined
  }
  const visibleFolders = useMemo(() => {
    const tagFilter = cloudTagFilter
    return folders
      .filter((item) => (item.metadata.parentId ?? null) === activeFolderId)
      .filter((item) => {
        if (cloudPinFilter === true && item.metadata.pinned !== true) return false
        if (cloudPinFilter === false && item.metadata.pinned === true) return false
        if (tagFilter.size > 0) {
          const tags = Array.isArray(item.metadata.tags) ? item.metadata.tags : []
          if (![...tagFilter].every((tag) => tags.includes(tag))) return false
        }
        if (cloudExpiryFilter) {
          const expiryDate = item.metadata.expiryDate ?? null
          const status = getExpiryStatus(expiryDate)
          const days = expiryDate ? daysUntilExpiry(expiryDate) : null
          if (cloudExpiryFilter === 'expired' && status !== 'expired') return false
          if (cloudExpiryFilter === 'today' && status !== 'today') return false
          if (cloudExpiryFilter === 'week' && (days === null || days < 0 || days > 7)) return false
          if (cloudExpiryFilter === 'month' && (days === null || days < 0 || days > 30)) return false
          if (cloudExpiryFilter === 'has' && !expiryDate) return false
          if (cloudExpiryFilter === 'none' && expiryDate) return false
        }
        if (searchQuery.trim()) {
          const q = searchQuery.trim().toLowerCase()
          if (!item.metadata.name.toLowerCase().includes(q)) return false
        }
        return true
      })
      .sort((left, right) => left.metadata.name.localeCompare(right.metadata.name))
  }, [folders, activeFolderId, cloudPinFilter, cloudTagFilter, cloudExpiryFilter, searchQuery])

  const visibleFiles = useMemo(() => {
    const tagFilter = cloudTagFilter
    return items
      .filter((item) => isFileMetadata(item.metadata))
      .filter((item) => (item.metadata.parentId ?? null) === activeFolderId)
      .filter((item) => {
        if (cloudPinFilter === true && item.metadata.pinned !== true) return false
        if (cloudPinFilter === false && item.metadata.pinned === true) return false
        if (tagFilter.size > 0) {
          const tags = Array.isArray(item.metadata.tags) ? item.metadata.tags : []
          if (![...tagFilter].every((tag) => tags.includes(tag))) return false
        }
        if (cloudExpiryFilter) {
          const expiryDate = item.metadata.expiryDate ?? null
          const status = getExpiryStatus(expiryDate)
          const days = expiryDate ? daysUntilExpiry(expiryDate) : null
          if (cloudExpiryFilter === 'expired' && status !== 'expired') return false
          if (cloudExpiryFilter === 'today' && status !== 'today') return false
          if (cloudExpiryFilter === 'week' && (days === null || days < 0 || days > 7)) return false
          if (cloudExpiryFilter === 'month' && (days === null || days < 0 || days > 30)) return false
          if (cloudExpiryFilter === 'has' && !expiryDate) return false
          if (cloudExpiryFilter === 'none' && expiryDate) return false
        }
        if (searchQuery.trim()) {
          const q = searchQuery.trim().toLowerCase()
          if (!item.metadata.name.toLowerCase().includes(q)) return false
        }
        return true
      })
      .sort((left, right) => {
        if (sortBy === 'name') return left.metadata.name.localeCompare(right.metadata.name)
        if (sortBy === 'size') return (right.metadata as CloudFileMetadata).bytes - (left.metadata as CloudFileMetadata).bytes
        return Date.parse(right.metadata.modified) - Date.parse(left.metadata.modified)
      })
  }, [items, activeFolderId, cloudPinFilter, cloudTagFilter, cloudExpiryFilter, sortBy, searchQuery])

  const availableCloudTags = useMemo(() => {
    const tags = new Set<string>()
    for (const item of visibleFolders.concat(visibleFiles)) {
      const t = Array.isArray(item.metadata.tags) ? item.metadata.tags : []
      for (const tag of t) tags.add(tag)
    }
    return [...tags].sort()
  }, [visibleFolders, visibleFiles])

  const tagTargetItems = useMemo(() => {
    if (selectedIds.size > 0) {
      const idSet = selectedIds
      return [...visibleFolders, ...visibleFiles].filter((item) => idSet.has(item.record.id))
    }
    return []
  }, [selectedIds, visibleFolders, visibleFiles])

  useEffect(() => {
    let active = true
    const loadVisible = async () => {
      const fileItems = visibleFiles.filter((item) => isFileMetadata(item.metadata))
      let running = 0
      for (const item of fileItems) {
        if (!active) break
        while (running >= 3) {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        running += 1
        void loadThumbnail(item).finally(() => { running -= 1 })
      }
    }
    void loadVisible()
    return () => {
      active = false
      revokeThumbnails()
    }
  }, [visibleFiles, loadThumbnail, revokeThumbnails])

  const cloudStorageUsed = files.reduce(
    (total, item) => total + (isFileMetadata(item.metadata) ? item.metadata.bytes : 0),
    0,
  )

  const visibleSelectableIds = useMemo(() => [
    ...visibleFolders.map((item) => item.record.id),
    ...visibleFiles.map((item) => item.record.id),
  ], [visibleFolders, visibleFiles])

  function toggleSelected(id: string) {
    setSelectedIds((current) => toggleSelection(current, id))
  }

  function selectAllVisible() {
    setSelectedIds((current) => selectVisible(current, visibleSelectableIds))
  }

  function clearSelected() {
    setSelectedIds(clearSelection())
  }

  async function readCloudFileBytes(item: DecryptedItem): Promise<Uint8Array> {
    if (!session || !cloudKey || !isFileMetadata(item.metadata)) throw new Error('This item is not an encrypted file')
    const metadata = item.metadata
    const dek = await unwrapCloudDek(cloudKey, session.user.id, item.record.id, metadata.wrappedDek, metadata.dekIv)
    const chunks: Uint8Array[] = []
    for (let index = 0; index < item.record.chunk_count; index += 1) {
      const ciphertext = await cloudBinary(`items/${item.record.id}/chunks/${index}`, session.access_token)
      const iv = decodeBase64(metadata.chunkIvs[index])
      const plaintext = await decryptFileChunk(
        dek,
        {
          id: encryptedChunkId(item.record.id, index),
          fileId: item.record.id,
          index,
          iv,
          ciphertext,
        },
        item.record.chunk_count,
        metadata.bytes,
        metadata.chunkSize,
      )
      chunks.push(new Uint8Array(plaintext))
    }
    const result = new Uint8Array(metadata.bytes)
    let offset = 0
    for (const chunk of chunks) {
      const end = Math.min(offset + chunk.byteLength, result.byteLength)
      result.set(chunk.subarray(0, end - offset), offset)
      offset = end
    }
    return result
  }

  async function computeContentFingerprint(item: DecryptedItem): Promise<string> {
    if (!session || !cloudKey || !isFileMetadata(item.metadata)) throw new Error('This item is not an encrypted file')
    if (item.metadata.contentFingerprint && item.metadata.fingerprintModified === item.metadata.modified) {
      return item.metadata.contentFingerprint
    }
    const bytes = await readCloudFileBytes(item)
    const digest = await sha256(bytes.buffer as ArrayBuffer)

    const metadata: CloudFileMetadata = {
      ...item.metadata,
      contentFingerprint: digest,
      fingerprintModified: item.metadata.modified,
      modified: item.metadata.modified,
    }
    const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, item.record.id, metadata)
    await renameCloudItem(session.access_token, item.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
    return digest
  }

  async function scanForDuplicates() {
    if (!session || !cloudKey) return
    if (duplicateScanAbort) return
    const controller = new AbortController()
    setDuplicateScanAbort(controller)
    setDuplicateScanProgress({ done: 0, total: 0 })
    setDuplicateGroups([])
    setError('')
    try {
      const candidates = items.filter((item) => isFileMetadata(item.metadata) && (item.record.status === 'complete' || item.record.status === 'deleting') && !isSavedSearchMetadata(item.metadata))
      setDuplicateScanProgress({ done: 0, total: candidates.length })
      const fingerprintById = new Map<string, string | null>()
      for (let index = 0; index < candidates.length; index += 1) {
        if (controller.signal.aborted) throw new Error('Duplicate scan cancelled')
        const item = candidates[index]
        if (!isFileMetadata(item.metadata)) continue
        let fingerprint: string | null = null
        try {
          fingerprint = await computeContentFingerprint(item)
        } catch {
          fingerprint = null
        }
        fingerprintById.set(item.record.id, fingerprint)
        if (!controller.signal.aborted) {
          setDuplicateScanProgress({ done: index + 1, total: candidates.length })
        }
      }
      if (controller.signal.aborted) throw new Error('Duplicate scan cancelled')
      const entries: DuplicateEntry[] = candidates.flatMap((item) => {
        const metadata = item.metadata
        if (!isFileMetadata(metadata)) return []
        return [{
          id: item.record.id,
          name: metadata.name,
          bytes: metadata.bytes,
          fingerprint: fingerprintById.get(item.record.id) ?? null,
          status: item.record.status,
        }]
      })
      const { exact, possible } = buildDuplicateGroups(entries)
      const resolveGroup = (group: DuplicateEntry[]) => group
        .map((entry) => items.find((item) => item.record.id === entry.id))
        .filter((item): item is DecryptedItem => Boolean(item))
      const exactGroups = exact.map(resolveGroup)
      const possibleGroups = possible.map(resolveGroup)
      const sizeCompare = (left: DecryptedItem[], right: DecryptedItem[]) => {
        const lb = isFileMetadata(left[0].metadata) ? left[0].metadata.bytes : 0
        const rb = isFileMetadata(right[0].metadata) ? right[0].metadata.bytes : 0
        return rb - lb
      }
      exactGroups.sort(sizeCompare)
      possibleGroups.sort(sizeCompare)
      setDuplicateGroups(exactGroups)
      setDuplicatePossibleGroups(possibleGroups)
      if (exactGroups.length === 0 && possibleGroups.length === 0) {
        setNotice('No duplicates found.')
      } else if (exactGroups.length === 0) {
        setNotice(`Found ${possibleGroups.length} possible duplicate group(s) with unverified content.`)
      } else if (possibleGroups.length === 0) {
        setNotice(`Found ${exactGroups.length} duplicate group(s).`)
      } else {
        setNotice(`Found ${exactGroups.length} exact and ${possibleGroups.length} possible duplicate group(s).`)
      }
    } catch (cause) {
      if (controller.signal.aborted) {
        setNotice('Duplicate scan cancelled.')
      } else {
        setError(errorMessage(cause, 'Could not scan for duplicates'))
      }
    } finally {
      setDuplicateScanAbort(null)
      setDuplicateScanProgress(null)
    }
  }

  function cancelDuplicateScan() {
    duplicateScanAbort?.abort()
  }

  const cloudAvatarStore: CloudAvatarStore | null = (() => {
    if (!session || !cloudKey) return null
    const findPointer = async () => {
      const items = await loadItems(session.access_token, session.user.id, cloudKey)
      return items.find(isAvatarPointerItem)
    }
    const applyLoaded = async () => {
      const loaded = await loadItems(session.access_token, session.user.id, cloudKey)
      applyDecryptedItems(loaded)
    }
    return {
      createId: () => crypto.randomUUID(),
      refresh: applyLoaded,
      async uploadAvatar(bytes, mimeType, id) {
        const file = new File([bytes as unknown as BlobPart], 'avatar.webp', { type: mimeType })
        await uploadCloudFile(file, undefined, id, undefined, 'avatar')
      },
      async readAvatar(id) {
        const items = await loadItems(session.access_token, session.user.id, cloudKey)
        const item = items.find(
          (item): item is DecryptedItem & { metadata: CloudFileMetadata } =>
            isAvatarFile(item) && item.metadata.avatarRole === 'avatar' && item.record.id === id,
        )
        if (!item) throw new Error('Avatar record not found')
        const bytes = await readCloudFileBytes(item)
        return { bytes, mimeType: item.metadata.type || 'image/webp' }
      },
      async readPointerId() {
        const items = await loadItems(session.access_token, session.user.id, cloudKey)
        const pointer = items.filter(isAvatarPointerItem)[0]
        const activeId = pointer?.metadata.activeId
        if (activeId) return activeId
        const avatars = items.filter(isAvatarFile).filter((item) => item.metadata.avatarRole === 'avatar')
        return avatars.length === 1 ? avatars[0].record.id : null
      },
      async ensurePointer() {
        if (await findPointer()) return
        const file = new File(['{}'], 'avatar-pointer.json', { type: 'application/json' })
        await uploadCloudFile(file, undefined, crypto.randomUUID(), undefined, 'avatar-pointer')
        await applyLoaded()
      },
      async writePointerId(id) {
        const items = await loadItems(session.access_token, session.user.id, cloudKey)
        let pointer = items.find(isAvatarPointerItem)
        if (!pointer) {
          const file = new File(['{}'], 'avatar-pointer.json', { type: 'application/json' })
          await uploadCloudFile(file, undefined, crypto.randomUUID(), undefined, 'avatar-pointer')
          const refreshed = await loadItems(session.access_token, session.user.id, cloudKey)
          pointer = refreshed.find(isAvatarPointerItem)
        }
        if (!pointer) throw new Error('Could not create the avatar pointer')
        const metadata: CloudFileMetadata = { ...pointer.metadata, activeId: id }
        const encrypted = await encryptCloudMetadata(cloudKey, session.user.id, pointer.record.id, metadata)
        await renameCloudItem(session.access_token, pointer.record.id, encrypted.encrypted_metadata, encrypted.metadata_iv)
      },
      async deletePointer() {
        const pointer = await findPointer()
        if (pointer) await requestFileDelete(pointer)
      },
      async listAvatarIds() {
        const items = await loadItems(session.access_token, session.user.id, cloudKey)
        return items
          .filter(isAvatarFile)
          .filter((item) => item.metadata.avatarRole === 'avatar')
          .map((item) => item.record.id)
      },
      async deleteItem(id) {
        const items = await loadItems(session.access_token, session.user.id, cloudKey)
        const item = items.find((entry) => entry.record.id === id)
        if (!item) return
        await requestFileDelete(item)
      },
    }
  })()

  useEffect(() => {
    cloudAvatarStoreRef.current = cloudAvatarStore
  }, [cloudAvatarStore])

  useEffect(() => {
    const store = cloudAvatarStoreRef.current
    if (!cloudKey || !store) return
    let cancelled = false
    const load = async () => {
      setCloudAvatarLoading(true)
      try {
        const activeId = await store.readPointerId()
        if (cancelled) return
        if (activeId && activeId === cloudAvatarIdRef.current && cloudAvatarObjectUrlRef.current) return
        if (cloudAvatarObjectUrlRef.current) {
          revokeAvatarObjectUrl(cloudAvatarObjectUrlRef.current)
          cloudAvatarObjectUrlRef.current = null
        }
        if (!activeId) {
          cloudAvatarIdRef.current = null
          setCloudAvatarUrl(null)
          return
        }
        const avatar = await loadCloudAvatar(store)
        if (cancelled) return
        if (!avatar) {
          cloudAvatarIdRef.current = null
          setCloudAvatarUrl(null)
          return
        }
        const url = createAvatarObjectUrl(avatar.bytes, avatar.mimeType)
        cloudAvatarObjectUrlRef.current = url
        cloudAvatarIdRef.current = avatar.id
        setCloudAvatarUrl(url)
      } catch {
        if (!cancelled) {
          cloudAvatarIdRef.current = null
          setCloudAvatarUrl(null)
        }
      } finally {
        if (!cancelled) setCloudAvatarLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
      if (cloudAvatarObjectUrlRef.current) {
        revokeAvatarObjectUrl(cloudAvatarObjectUrlRef.current)
        cloudAvatarObjectUrlRef.current = null
      }
      setCloudAvatarUrl(null)
      setCloudAvatarLoading(false)
    }
    // The store is refreshed through a ref so unrelated item refreshes do not
    // revoke/rebuild the avatar object URL; cloudKey changes do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudKey])

  async function refreshCloudAvatarDisplay(bytes: Uint8Array, mimeType: string, id: string): Promise<void> {
    if (cloudAvatarObjectUrlRef.current) revokeAvatarObjectUrl(cloudAvatarObjectUrlRef.current)
    const url = createAvatarObjectUrl(bytes, mimeType)
    cloudAvatarObjectUrlRef.current = url
    cloudAvatarIdRef.current = id
    setCloudAvatarUrl(url)
  }

  async function saveCloudAvatarFromBlob(blob: Blob): Promise<void> {
    if (!session || !cloudKey || !cloudAvatarStore) throw new Error('Unlock the cloud vault before saving an avatar.')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const validated = validateAvatarBytes(bytes)
    if (!validated.valid) throw new Error(validated.reason ?? 'Invalid avatar image')
    const processed = await processAvatarImage(blob, defaultSquareCrop(512, 512))
    const output = new Uint8Array(await processed.blob.arrayBuffer())
    const epoch = cloudSessionEpochRef.current
    const avatar = await replaceCloudAvatar(cloudAvatarStore, output, processed.mimeType)
    if (epoch !== cloudSessionEpochRef.current) return
    await refreshCloudAvatarDisplay(avatar.bytes, avatar.mimeType, avatar.id)
    setNotice('Profile picture updated')
  }

  async function handleCloudAvatarSelected(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !cloudKey) return
    const sizeCheck = validateAvatarFile(file)
    if (!sizeCheck.valid) {
      setError(sizeCheck.reason ?? 'Invalid avatar file')
      return
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const contentCheck = validateAvatarBytes(bytes)
    if (!contentCheck.valid) {
      setError(contentCheck.reason ?? 'Invalid avatar image')
      return
    }
    setCloudAvatarFile(file)
    setShowCloudAvatarEditor(true)
  }

  async function removeCloudAvatarImage(): Promise<void> {
    if (!cloudKey || !cloudAvatarStore) return
    if (!window.confirm('Remove your profile picture? It will be replaced by your initials.')) return
    try {
      await removeCloudAvatar(cloudAvatarStore)
      if (cloudAvatarObjectUrlRef.current) {
        revokeAvatarObjectUrl(cloudAvatarObjectUrlRef.current)
        cloudAvatarObjectUrlRef.current = null
      }
      cloudAvatarIdRef.current = null
      setCloudAvatarUrl(null)
      setNotice('Profile picture removed')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not remove the profile picture'))
    }
  }

  const favoriteItems = useMemo(
    () => items.filter((item) => favoriteIds.has(item.record.id)),
    [favoriteIds, items],
  )
  const keywordTarget = keywordTargetId ? findCloudItem(keywordTargetId) : undefined

  const cloudFoldersById = useMemo(() => indexFoldersById(
    [...items, ...trashItems]
      .filter((item) => isFolderMetadata(item.metadata))
      .map((item) => ({
        id: item.record.id,
        name: item.metadata.name,
        parentId: item.metadata.parentId,
      })),
  ), [items, trashItems])

  const cloudSearchSection = cloudSection === 'files' || cloudSection === 'favorites' || cloudSection === 'trash'
  const cloudSearchEligible = Boolean(client && session && cloudKey)
  const cloudSearchActive = cloudSearchEligible && searchQuery.trim().length > 0
  const cloudSearchScopeLabel = cloudSection === 'favorites'
    ? 'Favorites'
    : cloudSection === 'trash'
      ? 'Trash'
      : 'the whole Cloud Vault'

  const cloudSearchEntities = useMemo<SearchEntity[]>(() => {
    if (!cloudSearchEligible) return []
    const source = cloudSection === 'favorites'
      ? favoriteItems
      : cloudSection === 'trash'
        ? trashItems
        : items
    return source.map((item) => {
      const metadata = item.metadata
      const isFolder = isFolderMetadata(metadata)
      const trashed = cloudSection === 'trash' || item.record.status === 'trashed'
      return {
        id: item.record.id,
        kind: isFolder ? 'folder' : 'file',
        name: metadata.name,
        type: isFolder ? undefined : metadata.type,
        parentId: metadata.parentId,
        path: folderPathFor(metadata.parentId, cloudFoldersById),
        aliases: normalizeCustomKeywords(metadata.keywords),
        size: isFolder ? undefined : metadata.bytes,
        modified: metadata.modified,
        starred: favoriteIds.has(item.record.id),
        pinned: metadata.pinned === true,
        tags: Array.isArray(metadata.tags) ? metadata.tags : [],
        trashed,
        unavailable: isFolder
          ? (item.record.status !== 'complete' && item.record.status !== 'trashed' ? 'Folder is not ready' : undefined)
          : item.record.status === 'deleting'
            ? 'Deletion pending'
            : item.record.status === 'uploading'
              ? 'Upload not complete'
              : undefined,
        contentEligible: !trashed && !isFolder && item.record.status === 'complete',
      }
    })
  }, [cloudFoldersById, cloudSearchEligible, cloudSection, favoriteIds, favoriteItems, items, trashItems])

  function openCloudContentReader(entity: SearchEntity): PreviewReader | null {
    if (!session || !cloudKey || cloudSection === 'trash') return null
    const item = items.find((candidate) => candidate.record.id === entity.id)
    if (!item || !isFileMetadata(item.metadata) || item.record.status !== 'complete') return null
    try {
      return createCloudPreviewReader({
        token: session.access_token,
        ownerId: session.user.id,
        key: cloudKey,
        record: item.record,
        metadata: item.metadata,
      })
    } catch {
      return null
    }
  }

  const cloudSearch = useSearchWorkspace({
    active: cloudSearchEligible,
    entities: cloudSearchEntities,
    query: searchQuery,
    contentSearchEnabled,
    openContentReader: openCloudContentReader,
  })

  function toggleCloudContentSearch(enabled: boolean) {
    setContentSearchEnabled(enabled)
    if (!enabled) cloudSearch.clearContentIndex()
  }

  function openCloudSearchEntity(entity: SearchEntity) {
    const item = findCloudItem(entity.id)
    if (entity.kind === 'folder') {
      if (entity.trashed) {
        setSearchQuery('')
        return
      }
      setCloudSection('files')
      setActiveFolderId(entity.id)
      setSearchQuery('')
      return
    }
    if (item) openCloudPreview(item)
  }

  useEffect(() => {
    if (!cloudSearchEligible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [cloudSearchEligible])

  const clearCloudQuery = () => {
    setSearchQuery('')
    searchInputRef.current?.focus()
  }

  function updateCloudSearch(value: string) {
    if (shouldNavigateToFilesForSearch(value, cloudSection)) {
      setCloudSection('files')
      setActiveFolderId(null)
    }
    setSearchQuery(value)
  }

  const cloudSearchPanel = cloudSearchActive ? (
    <SearchResultsPanel
      headingId="cloud-smart-search-heading"
      response={cloudSearch.response}
      isDebouncing={cloudSearch.isDebouncing}
      scopeLabel={cloudSearchScopeLabel}
      searchableCount={cloudSearchEntities.length}
      contentSearchEnabled={contentSearchEnabled}
      onToggleContentSearch={toggleCloudContentSearch}
      onClearContentIndex={cloudSearch.clearContentIndex}
      contentIndexing={cloudSearch.contentIndexing}
      contentProgress={cloudSearch.contentProgress}
      contentProcessedCount={cloudSearch.contentProcessedCount}
      contentCandidateCount={cloudSearch.contentCandidateCount}
      onOpenFile={openCloudSearchEntity}
      onOpenFolder={openCloudSearchEntity}
      onEditKeywords={(entity) => setKeywordTargetId(entity.id)}
      onClearQuery={clearCloudQuery}
    />
  ) : null

  if (!client) {
    return (
      <main className="cloud-shell">
        <section className="cloud-card">
          <button className="cloud-back" onClick={onBack}><ArrowLeft size={16} /> Local vault</button>
          <Cloud size={28} />
          <h1>Cloud vault setup required</h1>
          <p>Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in the Pages build environment, then rebuild the app.</p>
        </section>
      </main>
    )
  }

  if (sessionLoading) {
    return <main className="cloud-shell"><section className="cloud-card"><p>Checking cloud session…</p></section></main>
  }

  if (!session || !cloudKey) {
    return (
      <main className="cloud-shell">
        <section className="cloud-card" aria-labelledby="cloud-auth-title">
          {!admin && <button className="cloud-back" onClick={onBack}><ArrowLeft size={16} /> Local vault</button>}
          <img className="cloud-mark brand-logo" src="/logo-neon.png" alt="" width={40} height={40} />
          <h1 id="cloud-auth-title">{adminOpen ? 'Mili Admin Panel' : session ? 'Unlock cloud vault' : 'Sign in to cloud vault'}</h1>
          <p>{session ? 'Unlock the encryption key on this device. Your cloud password is not sent to the vault API.' : 'Private single-owner account. Public registration is not available here.'}</p>
          {error && <div className="cloud-error" role="alert">{error}</div>}
          {notice && <div className="cloud-notice" role="status" style={{ whiteSpace: 'pre-line' }}>{notice}</div>}
          {cloudDueReminders.length > 0 && (
            <div className="cloud-notice" role="region" aria-label="Document expiry reminders" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              <strong style={{ fontSize: '0.8rem' }}>Expiry reminders (session-only)</strong>
              <small style={{ color: '#9ca3af', fontSize: '0.7rem' }}>Browser notifications are unavailable or denied; reminders appear here while the vault is unlocked.</small>
              {cloudDueReminders.map((reminder) => (
                <div key={`${reminder.id}-${reminder.daysRemaining}`} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ flex: 1, fontSize: '0.78rem' }}>{reminder.name} — {reminder.label} ({reminder.expiryDate})</span>
                  <button type="button" className="ds-button ds-button--ghost" onClick={() => { const it = items.find((x) => x.record.id === reminder.id); if (it) openCloudPreview(it) }}>Open</button>
                  <button type="button" className="ds-button ds-button--ghost" onClick={() => setCloudDueReminders((current) => current.filter((entry) => !(entry.id === reminder.id && entry.daysRemaining === reminder.daysRemaining)))}>Dismiss</button>
                </div>
              ))}
            </div>
          )}
          <form onSubmit={session && passwordResetSession ? completePasswordReset : session ? unlock : signIn} aria-busy={busy}>
            {!ownerEmail && !session && <div className="cloud-error" role="alert">This build is not configured with the owner account identity. Sign-in is disabled until the build configuration is corrected.</div>}
            <label htmlFor="cloud-password">{passwordResetSession ? 'New account password' : recoveryMode ? 'New account password' : 'Password'}</label>
            <div className="cloud-password-field">
              <div className="cloud-password-input">
                <input
                  id="cloud-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={passwordResetSession || recoveryMode ? 'new-password' : 'off'} data-lpignore="true" data-1p-ignore
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value)
                    if (error) setError('')
                  }}
                  required
                  minLength={passwordResetSession || recoveryMode ? 12 : undefined}
                  disabled={busy}
                  aria-invalid={error ? true : undefined}
                />
                <button
                  type="button"
                  className="cloud-password-toggle"
                  onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  disabled={busy}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>
            {!session && !passwordResetSession && !recoveryMode && (
              <label className="cloud-remember">
                <input
                  type="checkbox"
                  checked={rememberSession}
                  onChange={(event) => setRememberSession(event.target.checked)}
                />
                <span>
                  Keep this tab signed in
                  <small>Session-only and off by default. Nothing is written to localStorage; it clears when the tab closes.</small>
                </span>
              </label>
            )}
            {passwordResetSession && <>
              <label htmlFor="reset-password-confirm">Confirm new account password</label>
              <input id="reset-password-confirm" type="password" autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore value={resetPasswordConfirm} onChange={(event) => setResetPasswordConfirm(event.target.value)} required minLength={12} />
            </>}
            {recoveryMode && <>
              <label htmlFor="recovery-credential">Cloud recovery credential</label>
              <textarea id="recovery-credential" value={recoveryCredential} onChange={(event) => setRecoveryCredential(event.target.value)} rows={3} required autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore />
            </>}
            <button className="cloud-primary" type="submit" disabled={busy || (!session && !ownerEmail)}>
              <LockKeyhole size={16} />{busy ? 'Working…' : adminOpen && !passwordResetSession && !recoveryMode ? 'Sign in to Admin' : passwordResetSession ? 'Set new account password' : session ? recoveryMode ? 'Recover encryption key' : 'Unlock cloud vault' : 'Sign in'}
            </button>
          </form>
          <p className="cloud-no-store-note">Your browser may offer to save this password. Ashraful Vault never stores it in this browser. The session stays in memory, or in sessionStorage only if you opted in above, and clears on lock, sign-out, or tab close.</p>
          {!session && <button className="cloud-text-button" type="button" onClick={() => void sendPasswordReset()} disabled={busy || !ownerEmail}>Forgot password?</button>}
          {session && <button className="cloud-text-button" type="button" onClick={() => setRecoveryMode((current) => !current)}>
            {recoveryMode ? 'Use account password instead' : 'Recover key with recovery credential'}
          </button>}
          {session && <button className="cloud-text-button" type="button" onClick={() => void signOut()} disabled={busy}>Sign out</button>}
          {!session && !adminOpen && <button type="button" className="ds-button ds-button--secondary" onClick={() => { navigate('/guest') }}>Login as guest</button>}
          {!session && !adminOpen && <button type="button" className="ds-button ds-button--secondary" onClick={() => { navigate('/admin') }}>Admin</button>}
        </section>
      </main>
    )
  }

  if (adminOpen) {
    const toast = (message: string, bad?: boolean) => bad ? setError(message) : setNotice(message)
    return <AdminPage
      token={session.access_token}
      onLock={lockCloudVault}
      onExit={backToCloud}
      onLocal={() => { backToCloud(); cancelFolderZip(); onBack() }}
      onSignOut={() => void signOut()}
      files={items.filter((item) => !isSavedSearchMetadata(item.metadata)).map((item) => ({
        id: item.record.id, name: item.metadata.name, folder: !isFileMetadata(item.metadata),
        bytes: isFileMetadata(item.metadata) ? item.metadata.bytes : 0, status: item.record.status,
        created: item.record.created_at, updated: item.record.updated_at, expiry: item.metadata.expiryDate ?? null,
      }))}
      messages={<>
        <Toasts notice={notice} error={error} clearNotice={() => setNotice('')} clearError={() => setError('')} />
        {progress && <div className="cloud-progress" role="status"><span>Processing encrypted chunks: {progress.done} of {progress.total}</span><progress value={progress.done} max={progress.total || 1} /></div>}
        {recoveryCodeToSave && <div className="cloud-recovery-box" role="status"><strong>Save your recovery credential now</strong><p>It is shown only during initial setup.</p><code>{recoveryCodeToSave}</code><button type="button" className="ds-button ds-button--ghost" onClick={() => setRecoveryCodeToSave('')}>I saved it</button></div>}
      </>}
      guest={(view) => <GuestOwnerPanel view={view} token={session.access_token} onToast={toast} onImport={importGuestFile} />}
      security={{ session: <>
          {<section className="cloud-section" aria-labelledby="cloud-security-title">
            <div className="cloud-heading cloud-page-heading">
              <div>
                <p className="cloud-eyebrow">SECURITY</p>
                <h1 id="cloud-security-title">Security &amp; session</h1>
                <p>Manage your account password and the in-memory encryption key session.</p>
              </div>
            </div>
            <div className="cloud-settings-grid">
              <section className="cloud-panel cloud-panel-session">
                <div className="cloud-panel-heading"><div><h2>Active session</h2><p>Encryption keys stay in memory until you lock or sign out.</p></div><Shield size={19} /></div>
                <div className="cloud-account-summary">
                  <Avatar name="Private Cloud" objectUrl={cloudAvatarUrl} size={32} />
                  <div><strong>Private Cloud</strong><small>Single-owner Vault</small></div>
                  <span className="ds-badge ds-badge--success">Unlocked</span>
                </div>
              </section>
              <section className="cloud-panel">
                <div className="cloud-panel-heading"><div><h2>Change password</h2><p>Both authentication and the VMK wrapper change. The VMK and file ciphertext remain unchanged.</p></div><KeyRound size={19} /></div>
                <CredentialForm id="cloud-credential" noun="Password" lockout={cloudLockout} onSubmit={changePassword}
                  consequences={['Changes your sign-in password and re-wraps the encryption key. Other sessions are signed out.', 'Your recovery credential stays the same. Without the password or that credential (or a backup and its credential), cloud files cannot be recovered.']}
                  acknowledge="I have my recovery credential saved and understand these changes." />
              </section>
              <section className="cloud-panel">
                <div className="cloud-panel-heading"><div><h2>Auto-lock</h2><p>Lock the cloud vault after inactivity on this device. Applies only while the cloud vault is unlocked.</p></div></div>
                <label htmlFor="cloud-auto-lock-minutes">Lock after (minutes)</label>
                <select
                  id="cloud-auto-lock-minutes"
                  className="ds-select"
                  value={autoLockSettings.inactivityMinutes}
                  onChange={(event) => {
                    const next = normalizeCloudAutoLockSettings({
                      inactivityMinutes: Number(event.target.value),
                      lockWhenHidden: autoLockSettings.lockWhenHidden,
                    })
                    if (next) void updateAutoLockSettings(next)
                  }}
                >
                  {CLOUD_AUTO_LOCK_TIMEOUTS.map((minutes) => (
                    <option key={minutes} value={minutes}>{minutes} minute(s)</option>
                  ))}
                </select>
                <label className="cloud-settings-toggle">
                  <span className="cloud-settings-toggle-copy"><strong>Lock when tab is hidden</strong><small>Lock as soon as you switch away from this tab.</small></span>
                  <input type="checkbox" checked={autoLockSettings.lockWhenHidden} onChange={(event) => void updateAutoLockSettings({ ...autoLockSettings, lockWhenHidden: event.target.checked })} />
                </label>
              </section>
              <section className="cloud-panel">
                <div className="cloud-panel-heading"><div><h2>Encryption at rest</h2><p>No plaintext or keys are written to cloud storage.</p></div><Shield size={19} /></div>
                <dl className="cloud-facts">
                  <div><dt>Content encryption</dt><dd>AES-256-GCM · 4 MiB authenticated chunks</dd></div>
                  <div><dt>Key derivation</dt><dd>PBKDF2-SHA-256 · 600,000 iterations</dd></div>
                  <div><dt>Key hierarchy</dt><dd>Account-wrapped VMK · per-file DEK</dd></div>
                  <div><dt>Previews</dt><dd>Decrypted in memory · object URLs revoked on close, lock, sign-out, or unmount</dd></div>
                </dl>
              </section>
            </div>
          </section>}

        </>, backup: <>
          {<section className="cloud-section" aria-labelledby="cloud-backup-title">
            <div className="cloud-heading cloud-page-heading">
              <div>
                <p className="cloud-eyebrow">RECOVERY</p>
                <h1 id="cloud-backup-title">Backup &amp; restore</h1>
                <p>Export or restore an encrypted cloud backup. The backup recovery credential is never stored on the server.</p>
              </div>
            </div>
            <section className="cloud-panel cloud-backup-tools" aria-label="Encrypted cloud backup">
              <h2>Encrypted cloud backup</h2>
              <p>Backup files contain encrypted item data and an encrypted manifest. Keep each backup recovery credential separate from its backup file.</p>
              {!backupRecoveryCode && <form className="cloud-form" onSubmit={(event) => void exportCloudBackup(event)}>
                <label htmlFor="backup-auth-password">Account password to authorize export</label>
                <input id="backup-auth-password" className="ds-input" type="password" autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore value={backupPassword} onChange={(event) => setBackupPassword(event.target.value)} minLength={1} required />
                <button className="ds-button ds-button--primary" type="submit" disabled={busy}><Archive size={16} />Export encrypted backup</button>
              </form>}
              {backupRecoveryCode && <div className="cloud-recovery-box">
                <strong>Backup recovery credential</strong>
                <p>Save this credential separately from the .avcloud file. Without it, the backup manifest and its VMK wrapper cannot be recovered.</p>
                <code>{backupRecoveryCode}</code>
                <div className="cloud-recovery-actions">
                  <button className="ds-button ds-button--secondary" type="button" onClick={() => {
                    void navigator.clipboard.writeText(backupRecoveryCode)
                      .then(() => setNotice('Backup recovery credential copied. Store it separately from the backup file.'))
                      .catch((cause: unknown) => setError(errorMessage(cause, 'Could not copy recovery credential')))
                  }}>Copy backup credential</button>
                  <button className="ds-button ds-button--ghost" type="button" onClick={() => setBackupRecoveryCode('')}>I saved the credential</button>
                </div>
              </div>}
              <form className="cloud-form" onSubmit={(event) => void restoreCloudBackup(event)}>
                <label htmlFor="cloud-backup-file">Encrypted backup file</label>
                <input id="cloud-backup-file" className="ds-input cloud-file-input" type="file" accept=".avcloud,application/vnd.ashraful-vault.cloud-backup" onChange={(event) => setBackupFile(event.target.files?.[0] ?? null)} required />
                <label htmlFor="cloud-backup-code">Backup recovery credential</label>
                <textarea id="cloud-backup-code" className="ds-textarea" value={backupRestoreCode} onChange={(event) => setBackupRestoreCode(event.target.value)} rows={3} required />
                <label htmlFor="restore-auth-password">Current account password</label>
                <input id="restore-auth-password" className="ds-input" type="password" autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore value={backupPassword} onChange={(event) => setBackupPassword(event.target.value)} required />
                <button className="ds-button ds-button--primary" type="submit" disabled={busy || !backupFile}>Restore to empty cloud vault</button>
              </form>
            </section>
          </section>}

          {<section className="cloud-section" aria-labelledby="cloud-import-title">
            <div className="cloud-heading cloud-page-heading">
              <div>
                <p className="cloud-eyebrow">MIGRATION</p>
                <h1 id="cloud-import-title">Import local vault</h1>
                <p>Copy active files and folders from an encrypted local backup. The local vault and backup are never modified.</p>
              </div>
            </div>
            <section className="cloud-panel cloud-backup-tools" aria-label="Import local vault backup">
              <h2>Copy local vault to cloud</h2>
              <p>Choose an existing encrypted .avbackup and its recovery key. The backup is decrypted only in this browser, then its active files are encrypted with the cloud vault key and uploaded. This never edits or deletes local vault data; trashed local files are skipped.</p>
              <form className="cloud-form" onSubmit={(event) => void importLocalBackup(event)}>
                <label htmlFor="local-vault-backup-file">Encrypted local backup</label>
                <input id="local-vault-backup-file" className="ds-input cloud-file-input" type="file" accept=".avbackup,application/vnd.ashraful-vault.backup" onChange={(event) => setLocalVaultBackupFile(event.target.files?.[0] ?? null)} required />
                <label htmlFor="local-vault-recovery-key">Local backup recovery key</label>
                <textarea id="local-vault-recovery-key" className="ds-textarea" value={localBackupRecoveryKey} onChange={(event) => setLocalBackupRecoveryKey(event.target.value)} rows={3} required />
                <button className="ds-button ds-button--primary" type="submit" disabled={busy || !localVaultBackupFile}><Upload size={16} />Copy and re-encrypt backup contents</button>
              </form>
            </section>
          </section>}
        </>, local: <div className="admin-local"><h2>Local Vault</h2><p>Unlock the vault stored in this browser to manage its settings, backup and restore.</p><LocalSettings /></div> }}
      duplicates={<>
          {<DuplicateCenter busy={busy} groups={(DEMO ? [items.filter((i) => i.record.id === 'demo-4' || i.record.id === 'demo-6')] : duplicateGroups).map((g) => g.map(toDupFile))} possibleGroups={(DEMO ? [] : duplicatePossibleGroups).map((g) => g.map(toDupFile))} files={items.filter((i) => isFileMetadata(i.metadata) && (i.record.status === 'complete' || i.record.status === 'deleting')).map(toDupFile)} onRemove={async (id) => {
            const item = items.find((i) => i.record.id === id)
            if (!item) return
            if (DEMO) setItems((current) => current.filter((i) => i.record.id !== id))
            else await requestFileDelete(item)
          }} />}
          {(
            <section className="cloud-section" aria-labelledby="cloud-duplicates-title">
              <div className="cloud-heading cloud-page-heading">
                <div>
                  <p className="cloud-eyebrow">DUPLICATES</p>
                  <h1 id="cloud-duplicates-title">Duplicate detection</h1>
                  <p>Files with identical content are grouped together. Filenames do not determine duplicates.</p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" className="ds-button ds-button--primary" onClick={() => void scanForDuplicates()} disabled={busy || duplicateScanProgress !== null}>Scan for duplicates</button>
                  {duplicateScanProgress && <button type="button" className="ds-button ds-button--ghost" onClick={cancelDuplicateScan}>Cancel</button>}
                </div>
              </div>
              {duplicateScanProgress && (
                <div className="cloud-progress" role="status">
                  <span>Scanning: {duplicateScanProgress.done} of {duplicateScanProgress.total}</span>
                  <progress value={duplicateScanProgress.done} max={duplicateScanProgress.total || 1} />
                </div>
              )}
              {duplicateGroups.length + duplicatePossibleGroups.length === 0 && duplicateScanProgress === null && (
                <div className="cloud-empty"><Cloud size={24} /><strong>No duplicate scan yet</strong><span>Run a scan to find identical files.</span></div>
              )}
            </section>
          )}
      </>}
    />
  }

  return (
    <main className="cloud-shell cloud-workspace">
      <input ref={cloudAvatarInputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => void handleCloudAvatarSelected(event)} />
      <input ref={cloudUploadInputRef} type="file" multiple hidden data-cv-upload onChange={(event) => void uploadFiles(event)} />
      <aside className="cloud-sidebar">
<div className="cloud-brand">
          <img className="cloud-mark brand-logo" src="/logo-neon.png" alt="" width={40} height={40} />
          <div><strong>Ashraful Vault</strong><small>PRIVATE CLOUD</small></div>
        </div>
        <div className="cloud-sidebar-label">WORKSPACE</div>
        <nav className="cloud-nav" aria-label="Cloud workspace">
          {([
            { id: 'dashboard' as const, label: 'Dashboard', icon: LayoutGrid },
            { id: 'files' as const, label: 'Files', icon: Folder },
            { id: 'favorites' as const, label: 'Favorites', icon: Star },
            { id: 'trash' as const, label: 'Trash', icon: Trash2 },
            { id: 'expiry' as const, label: 'Expiry', icon: CalendarClock },
            { id: 'versions' as const, label: 'Versions', icon: CalendarClock },
            ...(session ? [{ id: 'admin' as const, label: 'Admin', icon: Shield }] : []),
          ]).map((item) => (
            <button
              key={item.id}
              type="button"
              className={`cloud-nav-item ${cloudSection === item.id ? 'active' : ''}`}
              onClick={() => setCloudSection(item.id)}
              aria-current={cloudSection === item.id ? 'page' : undefined}
            >
              <item.icon size={17} strokeWidth={1.8} /><span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="cloud-sidebar-spacer" />
        <div className="cloud-status-card">
          <div className="cloud-status-head"><span>Encrypted storage</span><HardDrive size={15} /></div>
          <strong>{formatBytes(cloudStorageUsed)}</strong>
          <span>{files.length} {files.length === 1 ? 'file' : 'files'} · {folders.length} {folders.length === 1 ? 'folder' : 'folders'}</span>
          <div className="ds-badge ds-badge--success"><Shield size={12} /> Encrypted</div>
        </div>
        <div className="cloud-account-card">
          <Avatar name="Private Cloud" objectUrl={cloudAvatarUrl} size={32} />
          <div className="cloud-account-copy">
            <strong>Private Cloud</strong>
            <small>{cloudAvatarLoading ? 'Loading picture…' : cloudAvatarUrl ? null : 'Single-owner Vault'}</small>
          </div>
          <div className="profile-actions">
            <button type="button" className="profile-action" onClick={() => cloudAvatarInputRef.current?.click()} aria-label="Change profile picture" title="Change profile picture"><Pencil size={14} /></button>
            <button type="button" className="profile-action" onClick={() => void removeCloudAvatarImage()} aria-label="Remove profile picture" title="Remove profile picture" disabled={!cloudAvatarUrl}><Trash2 size={14} /></button>
            <button type="button" className="ds-icon-button" onClick={lockCloudVault} aria-label="Lock cloud vault" title="Lock cloud vault"><LockKeyhole size={16} /></button>
          </div>
        </div>
        <button type="button" className="cloud-secondary cloud-sidebar-back" onClick={() => { cancelFolderZip(); onBack() }}><ArrowLeft size={15} />Local vault</button>
      </aside>

      <section className="cloud-main">
        <header className={`cloud-topbar${cloudSection === 'admin' ? ' has-admin-link' : ''}`}>
          <div className="cloud-mobile-brand"><img className="cloud-mark brand-logo" src="/logo-neon.png" alt="" width={40} height={40} /><strong>Cloud vault</strong></div>
          <label className="search cloud-search">
            <Search size={17} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              aria-label="Search cloud files, folders, and keywords"
              aria-keyshortcuts="Control+K Meta+K"
              placeholder={cloudSearchSection
                ? cloudSection === 'favorites'
                  ? 'Search Favorites'
                  : cloudSection === 'trash'
                    ? 'Search Trash'
                    : 'Search the whole Cloud Vault'
                : 'Search the whole Cloud Vault'}
              value={searchQuery}
              onChange={(event) => updateCloudSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && searchQuery) {
                  event.preventDefault()
                  setSearchQuery('')
                }
              }}
              disabled={!cloudSearchEligible}
            />
            {searchQuery && <button type="button" className="search-clear" onClick={clearCloudQuery} aria-label="Clear search" disabled={!cloudSearchEligible}><X size={15} /></button>}
          </label>
          <div className="cloud-topbar-actions">
            {cloudSection === 'admin' && <button type="button" className="ds-button ds-button--secondary" onClick={openAdminPanel}><Shield size={16} />Mini Admin Panel</button>}
            {cloudSection === 'dashboard' && (
                <button type="button" className="cv-dash-avatar" onClick={() => cloudAvatarInputRef.current?.click()} aria-label="Change profile picture">
                  <Avatar name="Ashraful" objectUrl={cloudAvatarUrl} size={32} />
                </button>
            )}
            <button type="button" className="ds-button ds-button--secondary cloud-topbar-button" onClick={() => void manualRefresh()} disabled={busy || refreshing} aria-busy={refreshing} aria-label="Refresh cloud items"><RefreshCw size={16} className={refreshing ? 'cv-spin' : undefined} /><span>Refresh</span></button>
            <button type="button" className="ds-button ds-button--secondary cloud-topbar-button" onClick={() => void signOut()} disabled={busy}><LogOut size={16} /><span>Sign out</span></button>
          </div>
        </header>

        <div className="cloud-container">
          <Toasts notice={notice} error={error} clearNotice={() => { setNotice(''); setUndo(null) }} clearError={() => setError('')}
            undo={cloudKey && undo?.message === notice ? () => { const task = undo.run; setUndo(null); setNotice(''); void task() } : undefined} />
          {cloudDueReminders.length > 0 && (
            <div className="cloud-notice" role="region" aria-label="Document expiry reminders" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              <strong style={{ fontSize: '0.8rem' }}>Expiry reminders (session-only)</strong>
              <small style={{ color: '#9ca3af', fontSize: '0.7rem' }}>Browser notifications are unavailable or denied; reminders appear here while the vault is unlocked.</small>
              {cloudDueReminders.map((reminder) => (
                <div key={`${reminder.id}-${reminder.daysRemaining}`} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ flex: 1, fontSize: '0.78rem' }}>{reminder.name} — {reminder.label} ({reminder.expiryDate})</span>
                  <button type="button" className="ds-button ds-button--ghost" onClick={() => { const it = items.find((x) => x.record.id === reminder.id); if (it) openCloudPreview(it) }}>Open</button>
                  <button type="button" className="ds-button ds-button--ghost" onClick={() => setCloudDueReminders((current) => current.filter((entry) => !(entry.id === reminder.id && entry.daysRemaining === reminder.daysRemaining)))}>Dismiss</button>
                </div>
              ))}
            </div>
          )}
          {progress && <div className="cloud-progress" role="status"><span>Processing encrypted chunks: {progress.done} of {progress.total}</span><progress value={progress.done} max={progress.total || 1} /></div>}
          {folderZip && <div className="cloud-progress cloud-folder-zip-progress" role="status" aria-live="polite">
            <div className="cloud-progress-copy">
              <span className="cloud-zip-title">Creating ZIP &middot; {folderZip.progress.folderName}<small>{folderZip.progress.currentPath}</small></span>
              <span className="cloud-progress-actions"><strong>{folderZipProgressPercent(folderZip.progress)}%</strong><button type="button" className="ds-button ds-button--ghost cloud-progress-cancel" onClick={cancelFolderZip}>Cancel</button></span>
            </div>
            <progress aria-label="Folder ZIP download progress" max={folderZip.progress.bytesTotal > 0 ? folderZip.progress.bytesTotal : Math.max(1, folderZip.progress.filesTotal)} value={folderZip.progress.bytesTotal > 0 ? folderZip.progress.bytesDone : folderZip.progress.filesDone} />
            <span className="cloud-zip-meta">{folderZip.progress.filesDone} of {folderZip.progress.filesTotal} files &middot; {formatBytes(folderZip.progress.bytesDone)} of {formatBytes(folderZip.progress.bytesTotal)}</span>
          </div>}
          {recoveryCodeToSave && <div className="cloud-recovery-box" role="status">
            <strong>Save your recovery credential now</strong>
            <p>Anyone with this credential can recover the vault encryption key. It is shown only during initial setup.</p>
            <code>{recoveryCodeToSave}</code>
            <div className="cloud-recovery-actions">
              <button className="ds-button ds-button--secondary" type="button" onClick={() => {
                void navigator.clipboard.writeText(recoveryCodeToSave)
                  .then(() => setNotice('Recovery credential copied. Store it separately from your password manager and cloud account.'))
                  .catch((cause: unknown) => setError(errorMessage(cause, 'Could not copy recovery credential')))
              }}>Copy recovery credential</button>
              <button className="ds-button ds-button--ghost" type="button" onClick={() => setRecoveryCodeToSave('')}>I saved it</button>
            </div>
          </div>}

{cloudSection === 'dashboard' && (
            <section className="cloud-section" aria-labelledby="cloud-dashboard-title">
              <div className="cloud-heading cloud-page-heading">
                <div>
                  <p className="cloud-eyebrow">OVERVIEW</p>
                  <h1 id="cloud-dashboard-title">Dashboard</h1>
                  <p>Quick overview of your encrypted cloud vault.</p>
                </div>
              </div>
              <VaultDashboard
                items={items.map((item) => ({
                  id: item.record.id,
                  kind: isFileMetadata(item.metadata) ? 'file' : 'folder',
                  name: item.metadata.name,
                  type: isFileMetadata(item.metadata) ? item.metadata.type : undefined,
                  bytes: isFileMetadata(item.metadata) ? item.metadata.bytes : undefined,
                  modified: item.metadata.modified,
                  parentId: item.metadata.parentId ?? null,
                  starred: favoriteIds.has(item.record.id),
                  pinned: item.metadata.pinned === true,
                  tags: Array.isArray(item.metadata.tags) ? item.metadata.tags : [],
                }))}
                onOpenFile={(id) => { const it = items.find((x) => x.record.id === id); if (it) openCloudPreview(it) }}
                onOpenFolder={(id) => { setCloudSection('files'); setActiveFolderId(id) }}
                onPreview={(id) => { const it = items.find((x) => x.record.id === id); if (it) openCloudPreview(it) }}
                onUpload={() => {
                  const input = cloudUploadInputRef.current
                  if (input) {
                    input.value = ''
                    input.click()
                  }
                }}
                onCreateFolder={() => { setCloudSection('files'); setShowFolderForm(true) }}
                onSearch={() => { setCloudSection('files'); searchInputRef.current?.focus() }}
                onOpenFavorites={() => setCloudSection('favorites')}
                thumbnails={thumbnailUrls}
                thumbnailBadges={thumbnailBadges}
              />
            </section>
          )}

          {cloudSection === 'dashboard' && <ExpiryCenter compact entries={items.map((item) => ({ id: item.record.id, name: item.metadata.name, expiryDate: item.metadata.expiryDate ?? null }))} onOpen={() => setCloudSection('expiry')} onSave={saveExpiry} />}
          {cloudSection === 'dashboard' && (() => {
            const today = todayISO()
            const buckets: Record<string, typeof items> = { expired: [], today: [], week: [], month: [], upcoming: [] }
            for (const it of items) {
              if (!isFileMetadata(it.metadata)) continue
              const expiry = it.metadata.expiryDate ?? null
              if (!expiry) continue
              const days = daysUntilExpiry(expiry, today)
              if (days === null) continue
              if (days < 0) buckets.expired.push(it)
              else if (days === 0) buckets.today.push(it)
              else if (days <= 7) buckets.week.push(it)
              else if (days <= 30) buckets.month.push(it)
              else buckets.upcoming.push(it)
            }
            const entries = [
              ['expired', 'Expired'],
              ['today', 'Expires today'],
              ['week', 'Within 7 days'],
              ['month', 'Within 30 days'],
              ['upcoming', 'Upcoming'],
            ] as const
            const total = entries.reduce((sum, [key]) => sum + buckets[key].length, 0)
            return (
              <section className="cloud-section cloud-expiry-dashboard" aria-labelledby="cloud-expiry-dashboard-heading">
                <div className="cloud-heading cloud-page-heading">
                  <div>
                    <p className="cloud-eyebrow">EXPIRY</p>
                    <h2 id="cloud-expiry-dashboard-heading">Document expiry</h2>
                    <p>{total} tracked</p>
                  </div>
                </div>
                {entries.map(([key, label]) => (
                  <div key={key} style={{ marginTop: '0.5rem' }}>
                    <strong style={{ fontSize: '0.8rem' }}>{label} ({buckets[key].length})</strong>
                    {buckets[key].length === 0 ? null : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', marginTop: '0.25rem' }}>
                        {buckets[key].map((it) => (
                          <button key={it.record.id} type="button" className="ds-button ds-button--secondary" style={{ display: 'flex', justifyContent: 'space-between' }} onClick={() => openCloudPreview(it)}>
                            <span>{it.metadata.name}</span>
                            <span style={{ fontSize: '0.72rem', opacity: 0.8 }}>{it.metadata.expiryDate} · {getExpiryLabel(getExpiryStatus(it.metadata.expiryDate), daysUntilExpiry(it.metadata.expiryDate ?? ''))}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </section>
            )
          })()}

          {cloudSection === 'files' && <>
            <div className="cloud-heading cloud-page-heading">
              <div>
                <p className="cloud-eyebrow">ENCRYPTED CLOUD STORAGE</p>
                <h1>{activeFolder?.metadata.name ?? 'Cloud files'}</h1>
                <p>Names and file contents are encrypted before upload. Previews decrypt chunks locally in this browser.</p>
              </div>
              <div className="cloud-actions">
                <button type="button" className="ds-button ds-button--secondary" onClick={() => setShowTransferPanel(true)} disabled={busy || !session || !cloudKey}><Upload size={16} /><span>Transfer from Local</span></button>
                <button type="button" className="ds-button ds-button--secondary" onClick={() => setShowFolderForm((current) => !current)} disabled={busy}><FolderPlus size={16} /><span>New folder</span></button>
                <label className={`ds-button ds-button--primary cloud-upload ${busy ? 'is-disabled' : ''}`}>
                  <Upload size={16} /><span>Upload files</span>
                  <input type="file" multiple hidden disabled={busy} data-cv-upload onChange={(event) => void uploadFiles(event)} />
                </label>
              </div>
            </div>

            {cloudSearchActive ? cloudSearchPanel : <>
            <nav className="cloud-breadcrumbs" aria-label="Folder path">
              <button type="button" onClick={() => setActiveFolderId(null)} aria-current={!activeFolderId ? 'page' : undefined}>Cloud files</button>
              {folderPath.map((folder) => (
                <span className="cloud-breadcrumb-part" key={folder.record.id}>
                  <ChevronRight size={14} />
                  <button type="button" onClick={() => setActiveFolderId(folder.record.id)} aria-current={folder.record.id === activeFolderId ? 'page' : undefined}>{folder.metadata.name}</button>
                </span>
              ))}
            </nav>

            {showFolderForm && <form className="cloud-folder-form cloud-inline-form" onSubmit={(event) => void createFolder(event)}>
              <label htmlFor="new-cloud-folder">Folder name</label>
              <input id="new-cloud-folder" className="ds-input" value={folderName} onChange={(event) => setFolderName(event.target.value)} maxLength={120} required autoFocus />
              <button className="ds-button ds-button--primary" type="submit" disabled={busy}>Create folder</button>
              <button className="ds-button ds-button--ghost" type="button" onClick={() => setShowFolderForm(false)}>Cancel</button>
            </form>}

            <section className="cloud-stats" aria-label="Cloud vault summary">
              <article className="cloud-stat"><span className="cloud-stat-icon"><FileText size={16} /></span><span>Files</span><strong>{files.length}</strong></article>
              <article className="cloud-stat"><span className="cloud-stat-icon"><Folder size={16} /></span><span>Folders</span><strong>{folders.length}</strong></article>
              <article className="cloud-stat"><span className="cloud-stat-icon"><HardDrive size={16} /></span><span>Encrypted size</span><strong>{formatBytes(cloudStorageUsed)}</strong></article>
            </section>

            <div className="cloud-file-controls">
              <div className="cloud-list-meta"><strong>{visibleFolders.length + visibleFiles.length}</strong><span>{visibleFolders.length + visibleFiles.length === 1 ? 'item' : 'items'} in this folder</span></div>
              <div className="cloud-file-toolbar">
                <label className="cloud-sort">
                  <span className="ds-sr-only">Sort cloud files</span>
                  <select className="ds-select" value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)} aria-label="Sort cloud files">
                    <option value="modified">Recently updated</option>
                    <option value="name">Name</option>
                    <option value="size">Largest</option>
                  </select>
                </label>
                <div className="ds-segmented cloud-view-toggle" role="group" aria-label="Cloud file layout">
                  <button type="button" className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')} aria-label="List view" aria-pressed={viewMode === 'list'}><List size={15} /></button>
                  <button type="button" className={viewMode === 'grid' ? 'active' : ''} onClick={() => setViewMode('grid')} aria-label="Grid view" aria-pressed={viewMode === 'grid'}><LayoutGrid size={15} /></button>
                </div>
                <div className="cloud-filter-chips">
                  <button type="button" className={`cloud-filter-chip ${cloudPinFilter === true ? 'active' : ''}`} onClick={() => setCloudPinFilter(cloudPinFilter === true ? null : true)} aria-pressed={cloudPinFilter === true} title="Pinned only"><Pin size={13} /></button>
                  {availableCloudTags.map((tag) => {
                    const active = cloudTagFilter.has(tag)
                    return (
                      <button key={tag} type="button" className={`cloud-filter-chip ${active ? 'active' : ''}`} onClick={() => { const next = new Set(cloudTagFilter); if (active) next.delete(tag); else next.add(tag); setCloudTagFilter(next) }} aria-pressed={active} title={active ? `Remove ${tag} filter` : `Filter by ${tag}`}>{tag}</button>
                    )
                  })}
                  {cloudTagFilter.size > 0 && <button type="button" className="ds-button ds-button--ghost cloud-clear-tags" onClick={() => setCloudTagFilter(new Set())}>Clear tags</button>}
                  <div className="cloud-expiry-filters" style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap' }}>
                    {([
                      ['expired', 'Expired'],
                      ['today', 'Today'],
                      ['week', '≤7 days'],
                      ['month', '≤30 days'],
                      ['has', 'Has expiry'],
                      ['none', 'No expiry'],
                    ] as const).map(([value, label]) => (
                      <button key={value} type="button" className={`cloud-filter-chip ${cloudExpiryFilter === value ? 'active' : ''}`} onClick={() => setCloudExpiryFilter(cloudExpiryFilter === value ? null : value)} aria-pressed={cloudExpiryFilter === value}>{label}</button>
                    ))}
                  </div>
                  <div className="cloud-tag-input">
                    <input className="ds-input cloud-tag-input-field" value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} placeholder="New tag" onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void applyCloudTagDraft() } } } maxLength={32} />
                    <button type="button" className="ds-button ds-button--secondary cloud-tag-apply" onClick={() => void applyCloudTagDraft()} disabled={!tagDraft.trim() || tagTargetItems.length === 0}>Apply tag</button>
                  </div>
                  <div className="cloud-save-search">
                    <input className="ds-input cloud-tag-input-field" value={cloudSearchNameDraft} onChange={(event) => setCloudSearchNameDraft(event.target.value)} placeholder="Save search as…" maxLength={120} />
                    <button type="button" className="ds-button ds-button--secondary" onClick={() => void saveCloudSearch()} disabled={!cloudSearchNameDraft.trim() || !session || !cloudKey}>Save</button>
                  </div>
                </div>
                <button type="button" className="ds-button ds-button--secondary" aria-pressed={selectMode} onClick={() => { if (selectMode) clearSelected(); setSelectMode(!selectMode) }}>{selectMode ? 'Done' : 'Select'}</button>
              </div>
            </div>
            {selectedIds.size > 0 && (
              <div className="cloud-selection-bar" role="group" aria-label="Cloud item selection">
                <span>{selectedIds.size} selected</span>
                <button type="button" className="ds-button ds-button--secondary" onClick={selectAllVisible}>Select all visible</button>
                <button type="button" className="ds-button ds-button--ghost" onClick={clearSelected}>Clear</button>
                <input className="ds-input cloud-tag-input-field" value={cloudBulkTagDraft} onChange={(event) => setCloudBulkTagDraft(event.target.value)} placeholder="Tag" maxLength={32} />
                <button type="button" className="ds-button ds-button--secondary" onClick={() => void cloudBulkTagAdd()} disabled={!cloudBulkTagDraft.trim()}>Add tag</button>
                <button type="button" className="ds-button ds-button--secondary" onClick={() => void cloudBulkPin(true)}>Pin</button>
                <button type="button" className="ds-button ds-button--secondary" onClick={() => void cloudBulkPin(false)}>Unpin</button>
                <button type="button" className="ds-button ds-button--secondary" onClick={() => void cloudBulkFavorite(true)}>Favorite</button>
                <button type="button" className="ds-button ds-button--secondary" onClick={() => void downloadSelected()}>Download selected</button>
                <button type="button" className="ds-button ds-button--danger" onClick={() => void deleteSelected()}>Delete selected</button>
                <small className="cloud-selection-hint">Bulk downloads run one file at a time. Your browser may block multiple downloads — allow them if prompted.</small>
              </div>
            )}

            <section className={`cloud-list ${viewMode === 'grid' ? 'cloud-grid' : 'cloud-list-table'}${selectMode || selectedIds.size > 0 ? ' cv-selecting' : ''}`} aria-label="Cloud files and folders">
              {visibleFolders.map((item) => isFolderMetadata(item.metadata) && (
                <article className="cloud-row cloud-folder-row" key={item.record.id}>
                  <span className="cloud-row-icon-wrap">
                    <label className="cloud-row-select">
                      <input type="checkbox" checked={selectedIds.has(item.record.id)} onChange={() => toggleSelected(item.record.id)} aria-label={`Select ${item.metadata.name}`} />
                    </label>
                    <button type="button" className="cloud-folder-open" onClick={() => selectMode || selectedIds.size > 0 ? toggleSelected(item.record.id) : setActiveFolderId(item.record.id)}>
                    <span className="cloud-row-icon cloud-folder-icon"><Folder size={18} /></span>
                    <span className="cloud-row-copy"><strong>{item.metadata.name}</strong>{(item.metadata.tags ?? []).map((tag) => <span key={tag} className="cloud-tag-chip">{tag}</span>)}<small>{item.metadata.pinned === true && <Pin size={11} aria-label="Pinned" />}{favoriteIds.has(item.record.id) && <Star size={11} aria-label="Favorite" />}Folder · {formatDate(item.metadata.modified)}</small></span>
                    <span className="cloud-row-action">Open <ChevronRight size={14} /></span>
                  </button>
                  </span>
                  <button type="button" className="cloud-row-more" aria-label={`Actions for ${item.metadata.name}`} aria-haspopup="menu" aria-expanded={cloudActionId === item.record.id} onClick={() => setCloudActionId((current) => current === item.record.id ? null : item.record.id)}><MoreHorizontal size={18} /></button>
                    {cloudActionId === item.record.id && (
                      <RowMenu name={item.metadata.name} tags={item.metadata.tags ?? []} pinned={item.metadata.pinned === true} starred={favoriteIds.has(item.record.id)} busy={busy}
                        onClose={() => setCloudActionId(null)} onPin={() => void toggleCloudPin(item)} onStar={() => void toggleFavorite(item)}
                        onTag={(tag) => void toggleCloudTag(item, tag)} onRename={(name) => void renameItem(item, name)} onKeywords={() => beginCloudKeywords(item)}
                        downloadLabel="Download as ZIP" onDownload={() => void downloadFolderZip(item)} deleteLabel="Delete empty folder" onDelete={() => void deleteFolder(item)} />
                    )}
                  </article>
                ))}
              {visibleFiles.map((item) => isFileMetadata(item.metadata) && (
                <article className="cloud-row cloud-file-row" key={item.record.id} data-type={isFileMetadata(item.metadata) ? item.metadata.type.split('/')[0] : undefined} onClick={(event) => { if (event.target instanceof Element && event.target.closest('.cloud-row-actions, .cloud-row-more, .cloud-row-menu, .cloud-row-select')) return; if (selectMode || selectedIds.size > 0) toggleSelected(item.record.id); else openCloudPreview(item) }}>
                  <span className="cloud-row-icon-wrap">
                    <label className="cloud-row-select">
                      <input type="checkbox" checked={selectedIds.has(item.record.id)} onChange={() => toggleSelected(item.record.id)} aria-label={`Select ${item.metadata.name}`} />
                    </label>
                    <span className="cloud-row-icon">
                      {fileThumb(item)}
                    </span>
                    </span>
                  <span className="cloud-row-copy">
                    <strong>{item.metadata.name}</strong>{(item.metadata.tags ?? []).map((tag) => <span key={tag} className="cloud-tag-chip">{tag}</span>)}
                    {item.metadata.expiryDate ? (() => {
                      const status = getExpiryStatus(item.metadata.expiryDate)
                      return <span className="cloud-expiry-chip" style={{ marginLeft: '0.35rem', fontSize: '0.7rem', color: status === 'expired' ? '#f87171' : status === 'today' ? '#fbbf24' : '#60a5fa' }}>{status === 'expired' ? 'Expired' : getExpiryLabel(status, daysUntilExpiry(item.metadata.expiryDate))}</span>
                    })() : null}
                    <small>{item.metadata.pinned === true && <Pin size={11} aria-label="Pinned" />}{favoriteIds.has(item.record.id) && <Star size={11} aria-label="Favorite" />}{item.record.status === 'deleting' ? 'Deletion pending · retry to finish' : `${formatBytes(item.metadata.bytes)} · ${formatDate(item.metadata.modified)}`}</small>
                  </span>
                  <button type="button" className="cloud-row-more" aria-label={`Actions for ${item.metadata.name}`} aria-haspopup="menu" aria-expanded={cloudActionId === item.record.id} onClick={() => setCloudActionId((current) => current === item.record.id ? null : item.record.id)}><MoreHorizontal size={18} /></button>
                    {cloudActionId === item.record.id && (
                      <RowMenu name={item.metadata.name} tags={item.metadata.tags ?? []} pinned={item.metadata.pinned === true} starred={favoriteIds.has(item.record.id)} busy={busy}
                        onClose={() => setCloudActionId(null)} onPin={() => void toggleCloudPin(item)} onStar={() => void toggleFavorite(item)}
                        onTag={(tag) => void toggleCloudTag(item, tag)} onRename={(name) => void renameItem(item, name)} onKeywords={() => beginCloudKeywords(item)}
                        downloadLabel="Download" onDownload={item.record.status === 'complete' ? () => void downloadFile(item) : undefined} onPreview={() => openCloudPreview(item)} deleteLabel={item.record.status === 'deleting' ? 'Retry deletion' : 'Delete'} onDelete={() => void deleteFile(item)} />
                    )}
                  </article>
                ))}
              {busy && visibleFolders.length === 0 && visibleFiles.length === 0 && <div className="cv-skeleton" role="status" aria-label="Loading"><i /><i /><i /></div>}
              {!busy && visibleFolders.length === 0 && visibleFiles.length === 0 && <div className="cloud-empty">
                <Cloud size={24} />
                <strong>This folder is empty</strong>
                <span>Upload encrypted files or create a folder.</span>
              </div>}
            </section>
            <p className="cloud-owner">{items.length} encrypted items · Single-owner Vault</p>
            </>}
          </>}

          {cloudSavedSearches.length > 0 && (
            <section className="cloud-section cloud-saved-searches-section" aria-labelledby="cloud-saved-searches-heading">
              <div className="cloud-heading cloud-page-heading">
                <div>
                  <p className="cloud-eyebrow">SAVED SEARCHES</p>
                  <h2 id="cloud-saved-searches-heading">Saved searches</h2>
                  <span>{cloudSavedSearches.length} saved</span>
                </div>
              </div>
              <section className="cloud-list cloud-list-table" aria-label="Saved cloud searches">
                {cloudSavedSearches.map((search) => {
                  const editing = cloudEditingSearchId === search.itemId
                  return (
                    <article className="cloud-row" key={search.itemId}>
                      <span className="cloud-row-icon"><Search size={18} /></span>
                      <span className="cloud-row-copy">
                        {editing ? (
                          <input className="ds-input" value={cloudEditNameDraft} onChange={(event) => setCloudEditNameDraft(event.target.value)} maxLength={120} autoFocus />
                        ) : (
                          <strong onClick={() => void openCloudSearch(search)} style={{ cursor: 'pointer' }}>{search.name}</strong>
                        )}
                        {editing ? (
                          <>
                            <button type="button" className="cloud-icon-action" onClick={() => { setCloudEditingSearchId(null); setCloudEditNameDraft(search.name) }}>Cancel</button>
                            <button type="button" className="cloud-icon-action" onClick={() => void renameCloudSearch(search.itemId, cloudEditNameDraft)}>Save</button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="cloud-icon-action" onClick={() => setCloudEditingSearchId(search.itemId)}><Pencil size={16} /></button>
                            <button type="button" className="cloud-icon-action danger" onClick={() => { setCloudEditingSearchId(null); void deleteCloudSearch(search.itemId) }}><Trash2 size={16} /></button>
                          </>
                        )}
                        <br />
                        <small>{search.query ? `query: "${search.query}"` : 'all items'} {search.filters?.tags?.length ? `· tags: ${search.filters?.tags?.join(', ')}` : ''}</small>
                      </span>
                    </article>
                  )
                })}
              </section>
            </section>
          )}


          {(cloudSection === 'favorites' || cloudSection === 'trash') && <>
            <div className="cloud-heading cloud-page-heading">
              <div>
                <p className="cloud-eyebrow">{cloudSection === 'trash' ? 'DELETED ITEMS' : 'QUICK ACCESS'}</p>
                <h1>{cloudSection === 'trash' ? 'Trash' : 'Favorites'}</h1>
                <p>
                  {cloudSection === 'trash'
                    ? 'Restore items or permanently remove them. Trash items are matched by name, keywords, and category only.'
                    : 'Starred files and folders from anywhere in the Cloud Vault.'}
                </p>
              </div>
            </div>

            {cloudSearchActive ? cloudSearchPanel : (
              <section className="cloud-list cloud-list-table" aria-label={cloudSection === 'trash' ? 'Trashed cloud items' : 'Favorite cloud items'}>
                {(cloudSection === 'trash' ? trashItems : favoriteItems).map((item) => {
                  const metadata = item.metadata
                  const isFolder = isFolderMetadata(metadata)
                  return (
                    <article className="cloud-row" key={item.record.id}>
                      <span className="cloud-row-icon">
                        {isFolder
                          ? <Folder size={18} />
                          : <FileTypeIcon name={metadata.name} type={metadata.type} size={18} className="file-icon" />}
                      </span>
                      <span className="cloud-row-copy">
                        <strong>{metadata.name}</strong>
                        <small>
                          {isFolder
                            ? `Folder · ${metadata.parentId ? folderPathFor(metadata.parentId, cloudFoldersById).join(' / ') || 'Cloud files' : 'Cloud files'}`
                            : `${formatBytes(metadata.bytes)} · ${formatDate(metadata.modified)}`}
                        </small>
                      </span>
                      <div className="cloud-row-actions">
                        <button
                          type="button"
                          className="cloud-icon-action"
                          onClick={() => beginCloudKeywords(item)}
                          aria-label={`Edit search keywords for ${metadata.name}`}
                          title="Add or edit search keywords"
                        ><Tag size={17} /></button>
                        {cloudSection === 'trash' ? (
                          <button
                            type="button"
                            className="cloud-icon-action"
                            onClick={() => void restoreFromTrash(item)}
                            disabled={busy}
                            aria-label={`Restore ${metadata.name} from trash`}
                            title="Restore from trash"
                          ><RotateCcw size={17} /></button>
                        ) : (
                          <>
                            {!isFolder && (
                              <button
                                type="button"
                                className="cloud-icon-action"
                                onClick={() => openCloudPreview(item)}
                                aria-label={`Preview ${metadata.name}`}
                                title={`Preview ${metadata.name}`}
                              ><Eye size={17} /></button>
                            )}
                            <button
                              type="button"
                              className="cloud-icon-action"
                              onClick={() => void toggleFavorite(item)}
                              disabled={busy}
                              aria-label={`Remove ${metadata.name} from favorites`}
                              title="Remove from favorites"
                            ><Star size={17} /></button>
                            <button
                              type="button"
                              className="cloud-icon-action danger"
                              onClick={() => void moveItemToTrash(item)}
                              disabled={busy}
                              aria-label={`Move ${metadata.name} to trash`}
                              title="Move to trash"
                            ><Trash2 size={17} /></button>
                          </>
                        )}
                      </div>
                    </article>
                  )
                })}
                {(cloudSection === 'trash' ? trashItems.length === 0 : favoriteItems.length === 0) && (
                  <div className="cloud-empty">
                    {cloudSection === 'trash' ? <Trash2 size={24} /> : <Star size={24} />}
                    <strong>{cloudSection === 'trash' ? 'Trash is empty' : 'No favorites yet'}</strong>
                    <span>{cloudSection === 'trash' ? 'Deleted items will appear here so you can restore them.' : 'Star an item to find it quickly in this view.'}</span>
                  </div>
                )}
              </section>
            )}
          </>}

          {cloudSection === 'expiry' && <ExpiryCenter entries={items.map((item) => ({ id: item.record.id, name: item.metadata.name, expiryDate: item.metadata.expiryDate ?? null }))} onOpen={() => setCloudSection('expiry')} onSave={saveExpiry} />}
          {cloudSection === 'admin' && <GuestOwnerPanel view="inbox" importOnly token={session.access_token} onToast={(message, bad) => bad ? setError(message) : setNotice(message)} onImport={importGuestFile} />}
          {cloudSection === 'versions' && <VersionCenter busy={busy} current={items.filter((item) => isFileMetadata(item.metadata) && item.record.status === 'complete')} previous={versions} onUpload={uploadVersion} onRestore={restoreVersion} onDelete={deleteVersions} onPreview={(item) => void openCloudPreview(item)} onDownload={(item) => void downloadFile(item)} />}
        </div>
      </section>

      <nav className="cloud-mobile-nav" aria-label="Cloud navigation">
        <button type="button" className={cloudSection === 'dashboard' ? 'active' : ''} onClick={() => setCloudSection('dashboard')} aria-current={cloudSection === 'dashboard' ? 'page' : undefined}><LayoutGrid size={18} /><span>Dashboard</span></button>
        <button type="button" className={cloudSection === 'files' ? 'active' : ''} onClick={() => setCloudSection('files')} aria-current={cloudSection === 'files' ? 'page' : undefined}><Folder size={18} /><span>Files</span></button>
        <button type="button" className={cloudSection === 'admin' ? 'active' : ''} onClick={() => setCloudSection('admin')} aria-current={cloudSection === 'admin' ? 'page' : undefined}><Shield size={18} /><span>Admin</span></button>
        <button type="button" onClick={() => { cancelFolderZip(); onBack() }}><ArrowLeft size={18} /><span>Local</span></button>
        <button type="button" className={['favorites', 'trash', 'expiry', 'versions'].includes(cloudSection) ? 'active' : ''} onClick={() => setShowCloudMore(true)} aria-haspopup="dialog"><MoreHorizontal size={18} /><span>More</span></button>
      </nav>

      {showCloudMore && (
        <Modal labelledBy="cloud-more-title" onClose={() => setShowCloudMore(false)} className="action-dialog mobile-more-dialog">
          <div className="dialog-title-row"><h2 id="cloud-more-title">More</h2><button type="button" className="dialog-close" onClick={() => setShowCloudMore(false)} aria-label="Close menu"><X size={18} /></button></div>
          <div className="action-list">
            {([
              { label: 'Favorites', icon: Star, run: () => setCloudSection('favorites') },
              { label: 'Trash', icon: Trash2, run: () => setCloudSection('trash') },
              { label: 'Expiry', icon: CalendarClock, run: () => setCloudSection('expiry') },
              { label: 'Versions', icon: CalendarClock, run: () => setCloudSection('versions') },
              { label: 'Mini Admin Panel', icon: Shield, run: openAdminPanel },
              { label: 'Change profile picture', icon: Pencil, run: () => cloudAvatarInputRef.current?.click() },
              { label: 'Remove profile picture', icon: X, run: () => void removeCloudAvatarImage(), disabled: !cloudAvatarUrl },
              { label: 'Lock cloud vault', icon: LockKeyhole, run: lockCloudVault },
              { label: 'Refresh', icon: RefreshCw, run: () => void manualRefresh(), disabled: busy || refreshing },
              { label: 'Sign out', icon: LogOut, run: () => void signOut(), disabled: busy },
            ]).map((action) => <button type="button" key={action.label} disabled={action.disabled} onClick={() => { setShowCloudMore(false); action.run() }}><action.icon size={17} /><span>{action.label}</span></button>)}
          </div>
        </Modal>
      )}

      {showCloudAvatarEditor && cloudAvatarFile && (
        <AvatarEditor
          file={cloudAvatarFile}
          onSave={(blob) => saveCloudAvatarFromBlob(blob)}
          onClose={() => { setShowCloudAvatarEditor(false); setCloudAvatarFile(null) }}
        />
      )}

      {keywordTarget && (
        <KeywordDialog
          itemName={keywordTarget.metadata.name}
          initialKeywords={normalizeCustomKeywords(keywordTarget.metadata.keywords)}
          onSave={(keywords) => saveCloudKeywords(keywordTarget.record.id, keywords)}
          onClose={() => setKeywordTargetId(null)}
        />
      )}

{showTransferPanel && session && cloudKey && (
        <TransferFromLocalPanel
          open
          onClose={() => setShowTransferPanel(false)}
          ownerId={session.user.id}
          cloudKey={cloudKey}
          getAccessToken={() => session.access_token}
          cloudItems={items.map((item) => ({
            id: item.record.id,
            itemKind: item.record.item_kind,
            parentId: item.metadata.parentId ?? null,
            metadata: item.metadata,
          }))}
          onTransferred={async () => {
            if (session && cloudKey) applyDecryptedItems(await loadItems(session.access_token, session.user.id, cloudKey))
          }}
        />
      )}

      {preview && (
        <Modal labelledBy="file-preview-title" onClose={closePreview} className="preview-dialog">
          <PreviewDialog
            request={preview.request}
            onClose={closePreview}
            onDownload={() => void downloadFile(preview.item)}
            sessionHandle={previewSession}
          />
        </Modal>
      )}
    </main>
  )
}



