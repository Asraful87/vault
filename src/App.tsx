import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import {
  Archive,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  Cloud,
  CloudOff,
  Download,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Info,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  List,
  LockKeyhole,
  MoreHorizontal,
  Pencil,
  Pin,
  RotateCcw,
  Search,
  Shield,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import './App.css'
import '@fontsource-variable/inter'
import './redesign.css'
import {
  decryptRecordData,
  decryptRecordChunks,
  decryptRecordMetadata,
  deleteEncryptedRecord,
  getVaultConfig,
  getEncryptedVaultSnapshot,
  getVaultFingerprint,
  getVaultSecuritySettings,
  initializeLocalVault,
  listEncryptedRecords,
  replaceLocalVault,
  saveVaultSecuritySettings,
  saveEncryptedFile,
  saveEncryptedRecord,
  unlockLocalVault,
  updateEncryptedRecordMetadata,
  defaultVaultSecuritySettings,
  type EncryptedRecord,
  type PlainVaultRecord,
  type VaultSecuritySettings,
} from './lib/localVault'
import { createEncryptedBackup, readEncryptedBackup } from './lib/backup'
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
} from './lib/folderArchive'
import { openLocalZipFile } from './lib/folderSources'
import { isAbortError, type ZipSink } from './lib/zipWriter'
import { formatBytes, formatDate } from './lib/format'
import { PreviewSessionHandle } from './lib/previewFlow'
import { createLocalPreviewRequest } from './lib/localPreview'
import type { PreviewRequest } from './lib/previewRequest'
import { Modal } from './components/Modal'
import { FileTypeIcon } from './components/FileTypeIcon'
import { PreviewDialog } from './components/preview/PreviewDialog'
import { CloudVault } from './components/CloudVault'
import { KeywordDialog } from './components/search/KeywordDialog'
import { SearchResultsPanel } from './components/search/SearchResultsPanel'
import { useSearchWorkspace } from './components/search/useSearchWorkspace'
import { normalizeCustomKeywords } from './lib/search/keywords'
import { folderPathFor, indexFoldersById } from './lib/search/paths'
import type { SearchEntity } from './lib/search/types'
import { createLocalPreviewReader } from './lib/previewSources'
import type { PreviewReader } from './lib/previewReader'
import {
  createAvatarObjectUrl,
  loadLocalAvatar,
  removeLocalAvatar,
  revokeAvatarObjectUrl,
  saveLocalAvatar,
} from './lib/avatarStorage'
import { validateAvatarFile, validateAvatarBytes, processAvatarImage, defaultSquareCrop } from './lib/avatar'
import { Avatar } from './components/Avatar'
import { AvatarEditor } from './components/AvatarEditor'
import { VaultDashboard } from './components/VaultDashboard'
import { type DashboardItem } from './lib/dashboard'
import { sortDocuments, normalizeTagName, addTag } from './lib/organization'
import {
  getExpiryStatus,
  daysUntilExpiry,
  getExpiryLabel,
  todayISO,
} from './lib/expiry'
import {
  type SavedSearch,
  getLocalSavedSearches,
  saveLocalSavedSearches,
  makeSavedSearchId,
  nowISO,
  getLocalReminderState,
  saveLocalReminderState,
  type ReminderState,
} from './lib/localVault'
import {
  findDueReminders,
  currentNotificationPermission,
  requestNotificationPermission,
  showBrowserNotification,
  type DueReminder,
  type NotificationPermissionState,
} from './lib/reminder'
import './dashboard.css'

interface WritableFile {
  write(chunk: ArrayBuffer | Uint8Array): Promise<void>
  truncate?(size: number): Promise<void>
  seek?(position: number): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

interface SaveFileHandle {
  createWritable(): Promise<WritableFile>
}

interface SavePickerWindow extends Window {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<SaveFileHandle>
}

type Section = 'Overview' | 'All Files' | 'Recent' | 'Starred' | 'Folders' | 'Trash' | 'Storage' | 'Settings'

interface VaultDocument {
  id: string
  name: string
  bytes: number
  size: string
  modified: string
  starred: boolean
  pinned?: boolean
  tags?: string[]
  expiryDate?: string | null
  reminderEnabled?: boolean
  reminderDays?: number[]
  documentCategory?: string
  parentId?: string
  type?: string
  /** Optional custom search keywords decrypted from item metadata. */
  keywords?: string[]
}

interface VaultFolder {
  id: string
  name: string
  parentId?: string
  pinned?: boolean
  tags?: string[]
  expiryDate?: string | null
  reminderEnabled?: boolean
  reminderDays?: number[]
  documentCategory?: string
  keywords?: string[]
}

function metadataForDocument(
  document: VaultDocument,
  trashed: boolean,
  overrides: Partial<Pick<VaultDocument, 'name' | 'parentId' | 'starred' | 'pinned' | 'tags' | 'modified' | 'keywords' | 'expiryDate' | 'reminderEnabled' | 'reminderDays' | 'documentCategory'>> = {},
) {
  const keywords = 'keywords' in overrides ? overrides.keywords : document.keywords
  const normalizedKeywords = normalizeCustomKeywords(keywords)
  const tags = 'tags' in overrides ? overrides.tags : document.tags
  const normalizedTags = Array.isArray(tags) ? tags : []
  return {
    name: overrides.name ?? document.name,
    bytes: document.bytes,
    starred: overrides.starred ?? document.starred,
    pinned: overrides.pinned ?? document.pinned ?? false,
    trashed,
    modified: overrides.modified ?? document.modified,
    type: document.type,
    parentId: 'parentId' in overrides ? overrides.parentId : document.parentId,
    // Omitted when empty so older records keep their existing metadata shape.
    keywords: normalizedKeywords.length > 0 ? normalizedKeywords : undefined,
    tags: normalizedTags.length > 0 ? normalizedTags : undefined,
    expiryDate: 'expiryDate' in overrides ? overrides.expiryDate : document.expiryDate,
    reminderEnabled: 'reminderEnabled' in overrides ? overrides.reminderEnabled : document.reminderEnabled,
    reminderDays: 'reminderDays' in overrides ? overrides.reminderDays : document.reminderDays,
    documentCategory: 'documentCategory' in overrides ? overrides.documentCategory : document.documentCategory,
  }
}

const navItems = [
  { name: 'Overview' as Section, icon: LayoutDashboard },
  { name: 'All Files' as Section, icon: FileText },
  { name: 'Recent' as Section, icon: Clock3 },
  { name: 'Starred' as Section, icon: Star },
  { name: 'Folders' as Section, icon: Folder },
]

const secondaryNavItems = [
  { name: 'Trash' as Section, icon: Trash2 },
  { name: 'Storage' as Section, icon: HardDrive },
]

function App({ settingsOnly = false }: { settingsOnly?: boolean }) {
  const [cloudMode, setCloudMode] = useState(!settingsOnly && (window.location.hash === '#cloud' || (import.meta.env.DEV && new URLSearchParams(window.location.search).has('demo'))))
  const [locked, setLocked] = useState(true)
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [unlocking, setUnlocking] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const [vaultInitialized, setVaultInitialized] = useState<boolean | null>(null)
  const [vaultKey, setVaultKey] = useState<CryptoKey | null>(null)
  const [vaultFingerprint, setVaultFingerprint] = useState('')
  const [securitySettings, setSecuritySettings] = useState<VaultSecuritySettings>(defaultVaultSecuritySettings)
  const [saving, setSaving] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ completed: number; total: number } | null>(null)
  const [downloadProgress, setDownloadProgress] = useState<{ id: string; completed: number; total: number } | null>(null)
  const [folderZip, setFolderZip] = useState<{ folderId: string; progress: FolderZipProgress } | null>(null)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null)
  const [avatarLoading, setAvatarLoading] = useState(false)
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const [showAvatarEditor, setShowAvatarEditor] = useState(false)
  const avatarObjectUrlRef = useRef<string | null>(null)
  const folderZipAbortRef = useRef<AbortController | null>(null)
  const [changingPassword, setChangingPassword] = useState(false)
  const [showChangePassword, setShowChangePassword] = useState(false)
  const [currentMasterPassword, setCurrentMasterPassword] = useState('')
  const [newMasterPassword, setNewMasterPassword] = useState('')
  const [newMasterPasswordConfirm, setNewMasterPasswordConfirm] = useState('')
  const [backupBusy, setBackupBusy] = useState(false)
  const [showRecoveryKey, setShowRecoveryKey] = useState(false)
  const [recoveryCode, setRecoveryCode] = useState('')
  const [showRestore, setShowRestore] = useState(false)
  const [backupFile, setBackupFile] = useState<File | null>(null)
  const [restoreCode, setRestoreCode] = useState('')
  const [restorePassword, setRestorePassword] = useState('')
  const [restorePasswordConfirm, setRestorePasswordConfirm] = useState('')
  const [confirmRestoreReplacement, setConfirmRestoreReplacement] = useState(false)
  const [sectionState, setActiveSection] = useState<Section>('Overview')
  const activeSection: Section = settingsOnly ? 'Settings' : sectionState
  const [searchQuery, setSearchQuery] = useState('')
  const [contentSearchEnabled, setContentSearchEnabled] = useState(false)
  const [keywordTargetId, setKeywordTargetId] = useState<string | null>(null)
  const [folders, setFolders] = useState<VaultFolder[]>([])
  const [documents, setDocuments] = useState<VaultDocument[]>([])
  const [trashedDocuments, setTrashedDocuments] = useState<VaultDocument[]>([])
  const [showCreateFolder, setShowCreateFolder] = useState(false)
  const [folderName, setFolderName] = useState('')
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list')
  const [sortBy, setSortBy] = useState<'name-asc' | 'name-desc' | 'newest' | 'oldest' | 'largest' | 'smallest' | 'type' | 'modified'>('modified')
  const [localTagFilter, setLocalTagFilter] = useState<Set<string>>(new Set())
  const [localPinFilter, setLocalPinFilter] = useState<boolean | null>(null)
  const [localStarredFilter, setLocalStarredFilter] = useState<boolean | null>(null)
  const [localTagDraft, setLocalTagDraft] = useState('')
  const [localSavedSearches, setLocalSavedSearches] = useState<SavedSearch[]>([])
  const [localSearchNameDraft, setLocalSearchNameDraft] = useState('')
  const [localEditingSearchId, setLocalEditingSearchId] = useState<string | null>(null)
  const [localEditNameDraft, setLocalEditNameDraft] = useState('')
  const [bulkTagDraft, setBulkTagDraft] = useState('')
  const [localExpiryFilter, setLocalExpiryFilter] = useState<string | null>(null)
  const [reminderState, setReminderState] = useState<ReminderState>({})
  const [dueReminders, setDueReminders] = useState<DueReminder[]>([])
  const [notificationPermission, setNotificationPermissionState] = useState<NotificationPermissionState>(() => currentNotificationPermission())
  const [showReminderPanel, setShowReminderPanel] = useState(false)
  const [visibleLimit, setVisibleLimit] = useState(60)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [actionItemId, setActionItemId] = useState<string | null>(null)
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [moveTargetId, setMoveTargetId] = useState<string | null>(null)
  const [moveFolderId, setMoveFolderId] = useState('')
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null)
  const [toast, setToast] = useState<{ message: string; action?: string; undoId?: string } | null>(null)
  const [settingsSection, setSettingsSection] = useState('Security')
  const [showMobileMore, setShowMobileMore] = useState(false)
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const backupInputRef = useRef<HTMLInputElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [previewRequest, setPreviewRequest] = useState<PreviewRequest | null>(null)
  const [previewSession] = useState(() => new PreviewSessionHandle())
  const previewOpenRef = useRef(0)
  const toastTimerRef = useRef<number | null>(null)
  const [records, setRecords] = useState<EncryptedRecord[]>([])
  const lockChannelRef = useRef<BroadcastChannel | null>(null)
  const vaultSessionRef = useRef(0)

  function showToast(message: string, action?: string, undoId?: string) {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    setToast({ message, action, undoId })
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200)
  }

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    previewOpenRef.current += 1
    previewSession.close()
    folderZipAbortRef.current?.abort()
  }, [previewSession])

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (!searchInputRef.current) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchInputRef.current.focus()
        searchInputRef.current.select()
      }
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [])

  function navigate(section: Section) {
    setActiveSection(section)
    setActiveFolderId(null)
    setSelectedIds(new Set())
    setVisibleLimit(60)
    setShowMobileMore(false)
  }

  const lockVault = useCallback((broadcast = true) => {
    vaultSessionRef.current += 1
    previewOpenRef.current += 1
    previewSession.close()
    folderZipAbortRef.current?.abort()
    folderZipAbortRef.current = null
    setFolderZip(null)
    if (broadcast) lockChannelRef.current?.postMessage({ type: 'lock' })
    setPreviewRequest(null)
    setVaultKey(null)
    setVaultFingerprint('')
    setLocked(true)
    setDocuments([])
    setTrashedDocuments([])
    setFolders([])
    setLocalSavedSearches([])
    setLocalSearchNameDraft('')
    setLocalEditingSearchId(null)
    setLocalEditNameDraft('')
    setReminderState({})
    setDueReminders([])
    setShowReminderPanel(false)
    setLocalExpiryFilter(null)
    setRecords([])
    setSearchQuery('')
    setContentSearchEnabled(false)
    setKeywordTargetId(null)
    setActiveFolderId(null)
    setSelectedIds(new Set())
    setActionItemId(null)
    setRenameTargetId(null)
    setMoveTargetId(null)
    setDeleteTargetId(null)
    setToast(null)
    setPassword('')
    setConfirmPassword('')
    setAvatarFile(null)
    setShowAvatarEditor(false)
    setAvatarLoading(false)
    setUploadProgress(null)
    setDownloadProgress(null)
    setShowMobileMore(false)
    setDragging(false)
    setActiveSection('Overview')
    setShowCreateFolder(false)
    setFolderName('')
    setShowChangePassword(false)
    setShowRecoveryKey(false)
    setRecoveryCode('')
    setShowRestore(false)
    setBackupFile(null)
    setRestoreCode('')
    setRestorePassword('')
    setRestorePasswordConfirm('')
    setCurrentMasterPassword('')
    setNewMasterPassword('')
    setNewMasterPasswordConfirm('')
    setError('')
  }, [previewSession])

  // Load and display the profile avatar after successful unlock. Revoke the
  // object URL and clear state when the vault is locked or unmounted.
  useEffect(() => {
    if (!vaultKey) return
    let cancelled = false
    const loadAvatar = async () => {
      setAvatarLoading(true)
      try {
        const avatar = await loadLocalAvatar(vaultKey)
        if (cancelled) return
        if (avatarObjectUrlRef.current) revokeAvatarObjectUrl(avatarObjectUrlRef.current)
        if (avatar) {
          const url = createAvatarObjectUrl(avatar.bytes, avatar.mimeType)
          avatarObjectUrlRef.current = url
          if (!cancelled) setAvatarUrl(url)
        } else {
          if (!cancelled) setAvatarUrl(null)
        }
      } catch {
        if (!cancelled) setAvatarUrl(null)
      } finally {
        if (!cancelled) setAvatarLoading(false)
      }
    }
    void loadAvatar()
    return () => {
      cancelled = true
      if (avatarObjectUrlRef.current) {
        revokeAvatarObjectUrl(avatarObjectUrlRef.current)
        avatarObjectUrlRef.current = null
      }
      setAvatarUrl(null)
      setAvatarLoading(false)
    }
  }, [vaultKey])

  async function refreshAvatarDisplay(): Promise<void> {
    if (!vaultKey) {
      if (avatarObjectUrlRef.current) {
        revokeAvatarObjectUrl(avatarObjectUrlRef.current)
        avatarObjectUrlRef.current = null
      }
      setAvatarUrl(null)
      return
    }
    if (avatarObjectUrlRef.current) {
      revokeAvatarObjectUrl(avatarObjectUrlRef.current)
      avatarObjectUrlRef.current = null
    }
    try {
      const avatar = await loadLocalAvatar(vaultKey)
      if (!vaultKey) return
      if (avatar) {
        const url = createAvatarObjectUrl(avatar.bytes, avatar.mimeType)
        avatarObjectUrlRef.current = url
        setAvatarUrl(url)
      } else {
        setAvatarUrl(null)
      }
    } catch {
      setAvatarUrl(null)
    }
  }

  async function saveAvatarFromBlob(blob: Blob): Promise<void> {
    if (!vaultKey) throw new Error('Unlock the vault before saving an avatar.')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const validated = validateAvatarBytes(bytes)
    if (!validated.valid) throw new Error(validated.reason ?? 'Invalid avatar image')
    // The editor already produces a 512x512 image; re-encoding defensively
    // guarantees the standardized output size/type and the 512 KB ceiling.
    const processed = await processAvatarImage(blob, defaultSquareCrop(512, 512))
    const outputBytes = new Uint8Array(await processed.blob.arrayBuffer())
    await saveLocalAvatar(vaultKey, outputBytes, processed.mimeType)
    const session = vaultSessionRef.current
    if (session !== vaultSessionRef.current) return
    await refreshAvatarDisplay()
  }

  function openAvatarEditor(file: File) {
    if (!vaultKey) return
    setAvatarFile(file)
    setShowAvatarEditor(true)
  }

  async function handleAvatarSelected(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !vaultKey) return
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
    openAvatarEditor(file)
  }

  async function removeAvatar(): Promise<void> {
    if (!vaultKey) return
    if (!window.confirm('Remove your profile picture? It will be replaced by your initials.')) return
    try {
      await removeLocalAvatar()
      await refreshAvatarDisplay()
      showToast('Profile picture removed')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not remove the profile picture')
    }
  }

  useEffect(() => {
    getVaultConfig()
      .then((config) => setVaultInitialized(Boolean(config)))
      .catch(() => setError('Could not access encrypted browser storage.'))
    getVaultSecuritySettings()
      .then(setSecuritySettings)
      .catch(() => setError('Could not load vault security settings.'))
  }, [])

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('ashraful-vault-lock')
    lockChannelRef.current = channel
    channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === 'lock') lockVault(false)
    }
    return () => {
      channel.close()
      lockChannelRef.current = null
    }
  }, [lockVault])

  useEffect(() => {
    if (locked || !vaultKey) return
    let timer = 0
    const resetTimer = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(
        () => lockVault(),
        securitySettings.inactivityMinutes * 60 * 1000,
      )
    }
    const onVisibilityChange = () => {
      if (document.hidden && securitySettings.lockWhenHidden) lockVault()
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
  }, [locked, vaultKey, securitySettings, lockVault])

  useEffect(() => {
    if (locked || !vaultKey) return
    let cancelled = false
    const check = async () => {
      if (cancelled) return
      const today = todayISO()
      const candidates = documents.map((document) => ({
        id: document.id,
        name: document.name,
        expiryDate: document.expiryDate,
        reminderEnabled: document.reminderEnabled,
        reminderDays: document.reminderDays,
        trashed: false,
      }))
      const { due, nextState } = findDueReminders(candidates, reminderState, today)
      if (cancelled || due.length === 0) return
      setDueReminders((current) => {
        const merged = [...current]
        for (const reminder of due) {
          if (!merged.some((entry) => entry.id === reminder.id && entry.daysRemaining === reminder.daysRemaining)) {
            merged.push(reminder)
          }
        }
        return merged
      })
      for (const reminder of due) {
        const shown = showBrowserNotification(
          'Document reminder',
          `${reminder.name}: ${reminder.label} (${reminder.expiryDate})`,
        )
        if (!shown) {
          // In-app fallback: surfacing dueReminders opens the reminder panel.
        }
      }
      setReminderState(nextState)
      try {
        await saveLocalReminderState(vaultKey, nextState)
      } catch {
        // Persistence failure does not block the in-app reminder.
      }
    }
    void check()
    const onVisibility = () => {
      if (!document.hidden) void check()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [locked, vaultKey, documents, reminderState])

  async function enableBrowserNotifications() {
    const result = await requestNotificationPermission()
    setNotificationPermissionState(result)
    if (result === 'granted') showToast('Browser notifications enabled')
    else if (result === 'denied') showToast('Browser notifications are blocked; using in-app reminders')
  }

  function dismissReminder(id: string, daysRemaining: number) {
    setDueReminders((current) => current.filter((entry) => !(entry.id === id && entry.daysRemaining === daysRemaining)))
  }

  function dismissAllReminders() {
    setDueReminders([])
  }

  async function unlock(event: FormEvent) {
    event.preventDefault()
    setError('')

    if (!password.trim()) {
      setError('Enter your vault password.')
      return
    }

    if (vaultInitialized === null) {
      setError('Encrypted storage is still initializing. Try again shortly.')
      return
    }

    setUnlocking(true)
    try {
      if (!vaultInitialized) {
        if (password.length < 12) {
          setError('Choose a master password with at least 12 characters.')
          return
        }
        if (password !== confirmPassword) {
          setError('The passwords do not match.')
          return
        }
      }

      const session = ++vaultSessionRef.current
      const key = vaultInitialized
        ? await unlockLocalVault(password)
        : await initializeLocalVault(password)
      const fingerprint = await getVaultFingerprint()
      const stored = await listEncryptedRecords()
      const settings = await getVaultSecuritySettings()
      const restoredDocuments: typeof documents = []
      const restoredTrash: typeof documents = []
      const restoredFolders: typeof folders = []

      for (const record of stored) {
        const metadata = await decryptRecordMetadata<{
          name: string
          bytes?: number
          starred?: boolean
          pinned?: boolean
          tags?: unknown
          trashed?: boolean
          modified?: string
          parentId?: string
          folderId?: string
          type?: string
          keywords?: unknown
        }>(key, record)
        if (record.kind === 'file') {
          const item = {
            id: record.id,
            name: metadata.name,
            bytes: metadata.bytes ?? 0,
            size: formatBytes(metadata.bytes ?? 0),
            modified: metadata.modified ?? 'Saved',
            starred: Boolean(metadata.starred),
            pinned: Boolean(metadata.pinned),
            tags: Array.isArray(metadata.tags) ? metadata.tags.filter((t): t is string => typeof t === 'string') : [],
            parentId: metadata.parentId ?? metadata.folderId,
            type: metadata.type,
            keywords: normalizeCustomKeywords(metadata.keywords),
            expiryDate: (metadata as any).expiryDate ?? null,
            reminderEnabled: (metadata as any).reminderEnabled,
            reminderDays: (metadata as any).reminderDays,
            documentCategory: (metadata as any).documentCategory,
          }
          if (metadata.trashed) restoredTrash.push(item)
          else restoredDocuments.push(item)
        } else {
          restoredFolders.push({
            id: record.id,
            name: metadata.name,
            parentId: metadata.parentId ?? metadata.folderId,
            pinned: metadata.pinned === true,
            tags: Array.isArray(metadata.tags) ? metadata.tags : [],
            keywords: normalizeCustomKeywords(metadata.keywords),
            expiryDate: (metadata as any).expiryDate ?? null,
            reminderEnabled: (metadata as any).reminderEnabled,
            reminderDays: (metadata as any).reminderDays,
            documentCategory: (metadata as any).documentCategory,
          })
        }
      }

      if (session !== vaultSessionRef.current) return
      setRecords(stored)
      setDocuments(restoredDocuments)
      setTrashedDocuments(restoredTrash)
      setFolders(restoredFolders)
      const restoredSearches = await getLocalSavedSearches(key)
      if (session === vaultSessionRef.current) setLocalSavedSearches(restoredSearches)
      const restoredReminderState = await getLocalReminderState(key)
      if (session === vaultSessionRef.current) {
        setReminderState(restoredReminderState)
        setNotificationPermissionState(currentNotificationPermission())
      }
      setVaultKey(key)
      setVaultFingerprint(fingerprint)
      setSecuritySettings(settings)
      setVaultInitialized(true)
      setLocked(false)
setActiveFolderId(null)
      setActiveSection('Overview')
      setPassword('')
      setConfirmPassword('')
      showToast(vaultInitialized ? 'Vault unlocked' : 'Encrypted vault created')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to unlock the local vault.')
    } finally {
      setUnlocking(false)
    }
  }

  async function changeMasterPassword(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (!vaultFingerprint || !vaultKey) {
      setError('Unlock the vault before changing its password.')
      return
    }
    if (newMasterPassword.length < 12) {
      setError('Choose a master password with at least 12 characters.')
      return
    }
    if (newMasterPassword !== newMasterPasswordConfirm) {
      setError('The new passwords do not match.')
      return
    }

    const session = vaultSessionRef.current
    setChangingPassword(true)
    try {
      const currentKey = await unlockLocalVault(currentMasterPassword)
      if (session !== vaultSessionRef.current) return
      const snapshot = await getEncryptedVaultSnapshot()
      if (snapshot.fingerprint !== vaultFingerprint) {
        throw new Error('Vault changed in another tab. Lock and unlock before retrying.')
      }
      const plainRecords: PlainVaultRecord[] = []
      for (const record of snapshot.records) {
        const [data, metadata] = await Promise.all([
          decryptRecordData(currentKey, record),
          decryptRecordMetadata<Record<string, unknown>>(currentKey, record),
        ])
        if (session !== vaultSessionRef.current) return
        plainRecords.push({ id: record.id, kind: record.kind, data, metadata })
      }

      if (session !== vaultSessionRef.current) return
      const newKey = await replaceLocalVault(newMasterPassword, plainRecords, {
        expectedFingerprint: vaultFingerprint,
        expectedRevision: snapshot.revision,
        settings: snapshot.settings,
      })
      const newFingerprint = await getVaultFingerprint()
      const nextRecords = await listEncryptedRecords()
      if (session !== vaultSessionRef.current) return
      closePreview()
      lockChannelRef.current?.postMessage({ type: 'lock' })
      setVaultKey(newKey)
      setVaultFingerprint(newFingerprint)
      setSecuritySettings(snapshot.settings)
      setRecords(nextRecords)
      setShowChangePassword(false)
      setCurrentMasterPassword('')
      setNewMasterPassword('')
      setNewMasterPasswordConfirm('')
      showToast('Master password changed')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not change the master password.')
      }
    } finally {
      setChangingPassword(false)
    }
  }

  async function updateSecuritySettings(next: VaultSecuritySettings) {
    try {
      await saveVaultSecuritySettings(next)
      setSecuritySettings(next)
      showToast('Security preferences saved')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save security settings.')
    }
  }

  function openFilePicker() {
    fileInputRef.current?.click()
  }

  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? [])
    if (selected.length === 0) return
    event.target.value = ''
    if (!vaultKey) return

    const session = vaultSessionRef.current
    const key = vaultKey
    const totalBytes = selected.reduce((total, file) => total + file.size, 0)
    let completedBytes = 0
    setSaving(true)
    setUploadProgress({ completed: 0, total: totalBytes })
    setError('')
    try {
      const added: typeof documents = []
      for (const file of selected) {
        const id = crypto.randomUUID()
        const metadata = {
          name: file.name,
          bytes: file.size,
          starred: false,
          trashed: false,
          modified: new Date().toISOString(),
          type: file.type,
          parentId: activeFolderId ?? undefined,
        }
        await saveEncryptedFile(
          key,
          id,
          file,
          metadata,
          vaultFingerprint,
          (fileCompleted) => {
            if (session === vaultSessionRef.current) {
              setUploadProgress({
                completed: completedBytes + fileCompleted,
                total: totalBytes,
              })
            }
          },
        )
        if (session !== vaultSessionRef.current) return
        completedBytes += file.size
        added.push({
          id,
          name: file.name,
          bytes: file.size,
          size: formatBytes(file.size),
          modified: 'Just now',
          starred: false,
          parentId: activeFolderId ?? undefined,
          type: file.type,
        })
      }
      if (session !== vaultSessionRef.current) return
      setDocuments((current) => [...added, ...current])
      const nextRecords = await listEncryptedRecords()
      if (session === vaultSessionRef.current) setRecords(nextRecords)
      if (session === vaultSessionRef.current) {
        showToast(selected.length === 1 ? 'File encrypted and added' : `${selected.length} files encrypted and added`)
      }
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not encrypt and save selected files.')
      }
    } finally {
      setSaving(false)
      setUploadProgress(null)
    }
  }

  function createFolder(event: FormEvent) {
    event.preventDefault()
    const name = folderName.trim()
    if (!name) return
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const id = crypto.randomUUID()
    const parentId = activeFolderId ?? undefined
    saveEncryptedRecord(
      vaultKey,
      id,
      'folder',
      new ArrayBuffer(0),
      { name, parentId },
      vaultFingerprint,
    )
      .then(() => {
        if (session !== vaultSessionRef.current) return
        setFolders((current) => [...current, { id, name, parentId }])
        return listEncryptedRecords().then((nextRecords) => {
          if (session === vaultSessionRef.current) setRecords(nextRecords)
        })
      })
      .then(() => {
        if (session !== vaultSessionRef.current) return
        setFolderName('')
        setShowCreateFolder(false)
        showToast('Folder created')
      })
      .catch((cause: unknown) => {
        if (session === vaultSessionRef.current) {
          setError(cause instanceof Error ? cause.message : 'Could not create folder.')
        }
      })
  }

  async function moveToTrash(id: string, announce = true) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id)
    const document = documents.find((item) => item.id === id)
    if (!record || !document) return
    try {
      const metadata = metadataForDocument(document, true, { modified: new Date().toISOString() })
      await updateEncryptedRecordMetadata(vaultKey, record, metadata, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setDocuments((current) => current.filter((item) => item.id !== id))
      setTrashedDocuments((current) => [...current, document])
      const nextRecords = await listEncryptedRecords()
      if (session === vaultSessionRef.current) setRecords(nextRecords)
      if (announce && session === vaultSessionRef.current) showToast('Moved to trash', 'Undo', id)
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not move file to trash.')
      }
    }
  }

  async function restoreFromTrash(id: string) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id)
    const document = trashedDocuments.find((item) => item.id === id)
    if (!record || !document) return
    try {
      await updateEncryptedRecordMetadata(vaultKey, record, {
        ...metadataForDocument(document, false, { modified: new Date().toISOString() }),
      }, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setTrashedDocuments((current) => current.filter((item) => item.id !== id))
      setDocuments((current) => [...current, document])
      const nextRecords = await listEncryptedRecords()
      if (session === vaultSessionRef.current) setRecords(nextRecords)
      if (session === vaultSessionRef.current) showToast('Restored from trash')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not restore file from trash.')
      }
    }
  }

  async function permanentlyDelete(id: string) {
    const session = vaultSessionRef.current
    try {
      await deleteEncryptedRecord(id, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setRecords((current) => current.filter((item) => item.id !== id))
      setTrashedDocuments((current) => current.filter((item) => item.id !== id))
      setDeleteTargetId(null)
      showToast('File permanently deleted')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not permanently delete this file.')
      }
    }
  }

  async function toggleStar(id: string) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id)
    const document = documents.find((item) => item.id === id)
    if (!record || !document) return
    const starred = !document.starred
    try {
      await updateEncryptedRecordMetadata(vaultKey, record, {
        ...metadataForDocument(document, false, { starred }),
      }, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setDocuments((current) =>
        current.map((item) => item.id === id ? { ...item, starred } : item),
      )
      const nextRecords = await listEncryptedRecords()
      if (session === vaultSessionRef.current) setRecords(nextRecords)
      if (session === vaultSessionRef.current) showToast(starred ? 'Added to starred' : 'Removed from starred')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not update file favorite.')
      }
    }
  }

  async function togglePin(id: string) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id)
    const document = documents.find((item) => item.id === id)
    if (!record || !document) return
    const pinned = !document.pinned
    try {
      await updateEncryptedRecordMetadata(vaultKey, record, {
        ...metadataForDocument(document, false, { pinned }),
      }, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setDocuments((current) =>
        current.map((item) => item.id === id ? { ...item, pinned } : item),
      )
      const nextRecords = await listEncryptedRecords()
      if (session === vaultSessionRef.current) setRecords(nextRecords)
      if (session === vaultSessionRef.current) showToast(pinned ? 'Pinned' : 'Unpinned')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not update pin.')
      }
    }
  }

  async function toggleLocalTag(id: string, tag: string) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id)
    const document = documents.find((item) => item.id === id)
    if (!record || !document) return
    const current = document.tags ?? []
    const normalized = normalizeTagName(tag)
    if (!normalized) return
    const next = current.includes(normalized) ? current.filter((t) => t !== normalized) : addTag(current, tag)
    try {
      await updateEncryptedRecordMetadata(vaultKey, record, {
        ...metadataForDocument(document, false, { tags: next }),
      }, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setDocuments((current) =>
        current.map((item) => item.id === id ? { ...item, tags: next } : item),
      )
      const nextRecords = await listEncryptedRecords()
      if (session === vaultSessionRef.current) setRecords(nextRecords)
      if (session === vaultSessionRef.current) showToast(next.includes(normalized) ? 'Tag added' : 'Tag removed')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not update tags.')
      }
    }
  }

  async function addLocalTagToItem(id: string) {
    if (!vaultKey || !localTagDraft.trim()) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id)
    const document = documents.find((item) => item.id === id)
    if (!record || !document) return
    const current = document.tags ?? []
    const next = addTag(current, localTagDraft)
    try {
      await updateEncryptedRecordMetadata(vaultKey, record, {
        ...metadataForDocument(document, false, { tags: next }),
      }, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setDocuments((current) =>
        current.map((item) => item.id === id ? { ...item, tags: next } : item),
      )
      setLocalTagDraft('')
      const nextRecords = await listEncryptedRecords()
      if (session === vaultSessionRef.current) setRecords(nextRecords)
      if (session === vaultSessionRef.current) showToast('Tag added')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not add tag.')
      }
    }
  }

  async function saveLocalSearch() {
    if (!vaultKey) return
    const name = localSearchNameDraft.trim()
    if (!name) return
    if (localSavedSearches.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      setError('A saved search with that name already exists.')
      return
    }
    const session = vaultSessionRef.current
    const search: SavedSearch = {
      id: makeSavedSearchId(),
      name,
      query: searchQuery,
      filters: {
        tags: [...localTagFilter],
        pinned: localPinFilter,
        starred: localStarredFilter,
      },
      sort: sortBy,
      createdAt: nowISO(),
      updatedAt: nowISO(),
    }
    const next = [...localSavedSearches, search]
    try {
      await saveLocalSavedSearches(vaultKey, next)
      if (session !== vaultSessionRef.current) return
      setLocalSavedSearches(next)
      setLocalSearchNameDraft('')
      showToast('Saved search created')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not save the search.')
      }
    }
  }

  async function renameLocalSearch(id: string, name: string) {
    if (!vaultKey || !name.trim()) return
    const session = vaultSessionRef.current
    const search = localSavedSearches.find((s) => s.id === id)
    if (!search) return
    if (
      localSavedSearches.some(
        (s) => s.id !== id && s.name.toLowerCase() === name.trim().toLowerCase(),
      )
    ) {
      setError('A saved search with that name already exists.')
      return
    }
    const next = localSavedSearches.map((s) =>
      s.id === id ? { ...s, name: name.trim(), updatedAt: nowISO() } : s,
    )
    try {
      await saveLocalSavedSearches(vaultKey, next)
      if (session !== vaultSessionRef.current) return
      setLocalSavedSearches(next)
      setLocalEditingSearchId(null)
      setLocalEditNameDraft('')
      showToast('Saved search renamed')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not rename the saved search.')
      }
    }
  }

  async function deleteLocalSearch(id: string) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const next = localSavedSearches.filter((s) => s.id !== id)
    try {
      await saveLocalSavedSearches(vaultKey, next)
      if (session !== vaultSessionRef.current) return
      setLocalSavedSearches(next)
      if (localEditingSearchId === id) setLocalEditingSearchId(null)
      showToast('Saved search deleted')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not delete the saved search.')
      }
    }
  }

  function openLocalSearch(search: SavedSearch) {
    setSearchQuery(search.query ?? '')
    setLocalTagFilter(new Set(search.filters?.tags ?? []))
    setLocalPinFilter(search.filters?.pinned ?? null)
    setLocalStarredFilter(search.filters?.starred ?? null)
    setSortBy(search.sort as typeof sortBy)
    setVisibleLimit(60)
    if (activeSection !== 'Overview' && activeSection !== 'All Files') {
      setActiveSection('All Files')
      setActiveFolderId(null)
    }
    showToast('Saved search opened')
  }

  async function bulkUpdateLocalItems(updates: {
    tags?: (current: string[]) => string[]
    pinned?: boolean
    starred?: boolean
  }) {
    if (!vaultKey || selectedIds.size === 0) return
    const session = vaultSessionRef.current
    const targets = [...selectedIds].map((id) => ({
      record: records.find((item) => item.id === id),
      document: documents.find((item) => item.id === id),
      folder: folders.find((item) => item.id === id),
    })).filter((t) => t.record && (t.document || t.folder))
    if (targets.length === 0) return
    const results: Array<{ ok: boolean; id: string; name: string; cause?: unknown }> = []
    for (const { record, document, folder } of targets) {
      if (!record) continue
      const source = document ?? folder
      if (!source) continue
      const name = source.name
      const isFolder = !document
      try {
        const currentTags = source.tags ?? []
        const base = metadataForDocument(source as VaultDocument, false, {
          tags: updates.tags ? updates.tags(currentTags) : currentTags,
          pinned: updates.pinned ?? (isFolder ? folder?.pinned : document?.pinned),
          starred: updates.starred ?? document?.starred,
        })
        await updateEncryptedRecordMetadata(vaultKey, record, base, vaultFingerprint)
        if (session !== vaultSessionRef.current) return
        results.push({ ok: true, id: record.id, name })
      } catch (cause) {
        results.push({ ok: false, id: record.id, name, cause })
      }
    }
    if (session !== vaultSessionRef.current) return
    try {
      const nextRecords = await listEncryptedRecords()
      if (session !== vaultSessionRef.current) return
      setRecords(nextRecords)
      // Re-derive documents/folders/trashed from refreshed records to stay consistent.
      const restoredDocuments: typeof documents = []
      const restoredTrash: typeof documents = []
      const restoredFolders: typeof folders = []
      for (const record of nextRecords) {
        const metadata = await decryptRecordMetadata<{
          name: string
          bytes?: number
          starred?: boolean
          pinned?: boolean
          tags?: unknown
          trashed?: boolean
          modified?: string
          parentId?: string
          folderId?: string
          type?: string
          keywords?: unknown
        }>(vaultKey, record)
        if (record.kind === 'file') {
          const item = {
            id: record.id,
            name: metadata.name,
            bytes: metadata.bytes ?? 0,
            size: formatBytes(metadata.bytes ?? 0),
            modified: metadata.modified ?? 'Saved',
            starred: Boolean(metadata.starred),
            pinned: Boolean(metadata.pinned),
            tags: Array.isArray(metadata.tags) ? metadata.tags.filter((t): t is string => typeof t === 'string') : [],
            parentId: metadata.parentId ?? metadata.folderId,
            type: metadata.type,
            keywords: normalizeCustomKeywords(metadata.keywords),
            expiryDate: (metadata as any).expiryDate ?? null,
            reminderEnabled: (metadata as any).reminderEnabled,
            reminderDays: (metadata as any).reminderDays,
            documentCategory: (metadata as any).documentCategory,
          }
          if (metadata.trashed) restoredTrash.push(item)
          else restoredDocuments.push(item)
        } else {
          restoredFolders.push({
            id: record.id,
            name: metadata.name,
            parentId: metadata.parentId ?? metadata.folderId,
            pinned: metadata.pinned === true,
            tags: Array.isArray(metadata.tags) ? metadata.tags : [],
            keywords: normalizeCustomKeywords(metadata.keywords),
            expiryDate: (metadata as any).expiryDate ?? null,
            reminderEnabled: (metadata as any).reminderEnabled,
            reminderDays: (metadata as any).reminderDays,
            documentCategory: (metadata as any).documentCategory,
          })
        }
      }
      setDocuments(restoredDocuments)
      setTrashedDocuments(restoredTrash)
      setFolders(restoredFolders)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not refresh vault after bulk update.')
    }
    const failed = results.filter((r) => !r.ok)
    if (failed.length > 0) {
      setError(`Bulk update completed with ${failed.length} failure(s).`)
    } else if (results.length > 0) {
      showToast(`Updated ${results.length} item(s).`)
    }
  }

  async function bulkAddTag() {
    if (!vaultKey || !bulkTagDraft.trim() || selectedIds.size === 0) return
    const tag = normalizeTagName(bulkTagDraft)
    if (!tag) return
    await bulkUpdateLocalItems({
      tags: (current) => addTag(current, tag),
    })
    setBulkTagDraft('')
  }

  async function bulkRemoveTag(tag: string) {
    if (!vaultKey || selectedIds.size === 0) return
    const normalized = normalizeTagName(tag)
    if (!normalized) return
    await bulkUpdateLocalItems({
      tags: (current) => current.filter((t) => normalizeTagName(t) !== normalized),
    })
  }

  async function bulkPin(pinned: boolean) {
    if (!vaultKey || selectedIds.size === 0) return
    await bulkUpdateLocalItems({ pinned })
  }

  async function bulkFavorite(starred: boolean) {
    if (!vaultKey || selectedIds.size === 0) return
    await bulkUpdateLocalItems({ starred })
  }

  async function updateExpiry(id: string, expiryDate: string | null, reminderEnabled?: boolean, reminderDays?: number[]) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id)
    const document = documents.find((item) => item.id === id)
    const folder = folders.find((item) => item.id === id)
    const source = document ?? folder
    if (!record || !source) return
    const nextReminderEnabled = reminderEnabled ?? source.reminderEnabled ?? true
    const nextReminderDays = reminderDays ?? source.reminderDays ?? [30, 15, 7, 1]
    try {
      await updateEncryptedRecordMetadata(vaultKey, record, {
        ...metadataForDocument(source as VaultDocument, false, {
          expiryDate,
          reminderEnabled: nextReminderEnabled,
          reminderDays: nextReminderDays,
        }),
      }, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setDocuments((current) =>
        current.map((item) => item.id === id ? { ...item, expiryDate, reminderEnabled: nextReminderEnabled, reminderDays: nextReminderDays } : item),
      )
      setFolders((current) =>
        current.map((item) => item.id === id ? { ...item, expiryDate, reminderEnabled: nextReminderEnabled, reminderDays: nextReminderDays } : item),
      )
      const nextRecords = await listEncryptedRecords()
      if (session === vaultSessionRef.current) setRecords(nextRecords)
      if (session === vaultSessionRef.current) showToast(expiryDate ? 'Expiry date set' : 'Expiry date cleared')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not update expiry.')
      }
    }
  }

  function beginRename(id: string) {
    const item = documents.find((document) => document.id === id)
      ?? trashedDocuments.find((document) => document.id === id)
      ?? folders.find((folder) => folder.id === id)
    if (!item) return
    setRenameTargetId(id)
    setRenameValue(item.name)
    setActionItemId(null)
  }

  async function renameItem(event: FormEvent) {
    event.preventDefault()
    const id = renameTargetId
    const name = renameValue.trim()
    const record = records.find((item) => item.id === id)
    if (!id || !name || !record || !vaultKey) return
    const document = documents.find((item) => item.id === id)
      ?? trashedDocuments.find((item) => item.id === id)
    const folder = folders.find((item) => item.id === id)
    const metadata = document
      ? metadataForDocument(document, trashedDocuments.some((item) => item.id === id), {
          name,
          modified: new Date().toISOString(),
        })
      : {
          name,
          parentId: folder?.parentId,
          keywords: normalizeCustomKeywords(folder?.keywords).length > 0
            ? normalizeCustomKeywords(folder?.keywords)
            : undefined,
        }
    const session = vaultSessionRef.current
    try {
      await updateEncryptedRecordMetadata(vaultKey, record, metadata, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setDocuments((current) => current.map((item) =>
        item.id === id ? { ...item, name, modified: document ? 'Just now' : item.modified } : item,
      ))
      setTrashedDocuments((current) => current.map((item) =>
        item.id === id ? { ...item, name, modified: 'Just now' } : item,
      ))
      setFolders((current) => current.map((item) => item.id === id ? { ...item, name } : item))
      const nextRecords = await listEncryptedRecords()
      if (session !== vaultSessionRef.current) return
      setRecords(nextRecords)
      setRenameTargetId(null)
      showToast('Name updated')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not rename this item.')
      }
    }
  }

  function beginMove(id: string) {
    const document = documents.find((item) => item.id === id)
      ?? trashedDocuments.find((item) => item.id === id)
    const folder = folders.find((item) => item.id === id)
    setMoveTargetId(id)
    setMoveFolderId(document?.parentId ?? folder?.parentId ?? '')
    setActionItemId(null)
  }

  async function moveItem(event: FormEvent) {
    event.preventDefault()
    const id = moveTargetId
    const record = records.find((item) => item.id === id)
    const document = documents.find((item) => item.id === id)
      ?? trashedDocuments.find((item) => item.id === id)
    const folder = folders.find((item) => item.id === id)
    if (!id || !record || !vaultKey) return
    const parentId = moveFolderId || undefined
    if (parentId === id) {
      setError('An item cannot be moved into itself.')
      return
    }
    if (folder) {
      let ancestor = parentId
      while (ancestor) {
        if (ancestor === id) {
          setError('A folder cannot be moved inside one of its own folders.')
          return
        }
        ancestor = folders.find((item) => item.id === ancestor)?.parentId
      }
    }
    const metadata = document
      ? metadataForDocument(document, trashedDocuments.some((item) => item.id === id), {
          parentId,
          modified: new Date().toISOString(),
        })
      : {
          name: folder?.name ?? '',
          parentId,
          keywords: normalizeCustomKeywords(folder?.keywords).length > 0
            ? normalizeCustomKeywords(folder?.keywords)
            : undefined,
        }
    const session = vaultSessionRef.current
    try {
      await updateEncryptedRecordMetadata(vaultKey, record, metadata, vaultFingerprint)
      if (session !== vaultSessionRef.current) return
      setDocuments((current) => current.map((item) => item.id === id ? { ...item, parentId } : item))
      setTrashedDocuments((current) => current.map((item) => item.id === id ? { ...item, parentId } : item))
      setFolders((current) => current.map((item) => item.id === id ? { ...item, parentId } : item))
      const nextRecords = await listEncryptedRecords()
      if (session !== vaultSessionRef.current) return
      setRecords(nextRecords)
      setMoveTargetId(null)
      showToast('Item moved')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not move this item.')
      }
    }
  }

  function toggleSelection(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function beginKeywords(id: string) {
    const exists = documents.some((item) => item.id === id)
      || trashedDocuments.some((item) => item.id === id)
      || folders.some((item) => item.id === id)
    if (!exists) return
    setActionItemId(null)
    setKeywordTargetId(id)
  }

  async function saveLocalKeywords(id: string, keywords: string[]) {
    if (!vaultKey) throw new Error('Unlock the vault before editing search keywords.')
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id)
    const document = documents.find((item) => item.id === id)
      ?? trashedDocuments.find((item) => item.id === id)
    const folder = folders.find((item) => item.id === id)
    if (!record || (!document && !folder)) {
      throw new Error('This item is no longer available. Refresh and try again.')
    }
    const normalized = normalizeCustomKeywords(keywords)
    const trashed = trashedDocuments.some((item) => item.id === id)
    const metadata = document
      ? metadataForDocument(document, trashed, { keywords: normalized })
      : {
          name: folder?.name ?? '',
          parentId: folder?.parentId,
          keywords: normalized.length > 0 ? normalized : undefined,
        }
    await updateEncryptedRecordMetadata(vaultKey, record, metadata, vaultFingerprint)
    if (session !== vaultSessionRef.current) return
    const stored = normalized.length > 0 ? normalized : undefined
    setDocuments((current) => current.map((item) => item.id === id ? { ...item, keywords: stored } : item))
    setTrashedDocuments((current) => current.map((item) => item.id === id ? { ...item, keywords: stored } : item))
    setFolders((current) => current.map((item) => item.id === id ? { ...item, keywords: stored } : item))
    const nextRecords = await listEncryptedRecords()
    if (session === vaultSessionRef.current) {
      setRecords(nextRecords)
      showToast(normalized.length > 0 ? 'Search keywords updated' : 'Search keywords removed')
    }
  }

  function openCloudVault() {
    folderZipAbortRef.current?.abort()
    setContentSearchEnabled(false)
    setKeywordTargetId(null)
    setSearchQuery('')
    setCloudMode(true)
  }

  async function trashSelected() {
    const ids = Array.from(selectedIds)
    for (const id of ids) await moveToTrash(id, false)
    setSelectedIds(new Set())
    showToast(ids.length === 1 ? 'Moved to trash' : `${ids.length} files moved to trash`)
  }

  async function downloadFile(id: string) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id && item.kind === 'file')
    if (!record) return
    try {
      const metadata = await decryptRecordMetadata<{ name: string; bytes?: number }>(vaultKey, record)
      if (session !== vaultSessionRef.current) return
      const total = record.dataLength ?? metadata.bytes ?? record.ciphertext.byteLength
      setDownloadProgress({ id, completed: 0, total })
      const savePicker = (window as SavePickerWindow).showSaveFilePicker
      if (savePicker) {
        const handle = await savePicker.call(window, { suggestedName: metadata.name })
        const writable = await handle.createWritable()
        let completed = 0
        try {
          for await (const chunk of decryptRecordChunks(vaultKey, record)) {
            if (session !== vaultSessionRef.current) {
              await writable.abort()
              return
            }
            await writable.write(chunk)
            if (session !== vaultSessionRef.current) {
              await writable.abort()
              return
            }
            completed += chunk.byteLength
            setDownloadProgress({ id, completed, total })
          }
          await writable.close()
        } catch (cause) {
          await writable.abort()
          throw cause
        }
      } else {
        const parts: BlobPart[] = []
        let completed = 0
        for await (const chunk of decryptRecordChunks(vaultKey, record)) {
          if (session !== vaultSessionRef.current) return
          parts.push(chunk)
          completed += chunk.byteLength
          setDownloadProgress({ id, completed, total })
        }
        if (session !== vaultSessionRef.current) return
        const url = URL.createObjectURL(new Blob(parts))
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = metadata.name
        anchor.hidden = true
        document.body.append(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      if (session === vaultSessionRef.current) showToast('Download ready')
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not decrypt this file.')
      }
    } finally {
      setDownloadProgress(null)
    }
  }

  function cancelFolderZip() {
    folderZipAbortRef.current?.abort()
  }

  function localFolderArchiveItems(): FolderArchiveItem[] {
    return [
      ...folders.map((folder) => ({
        id: folder.id,
        kind: 'folder' as const,
        name: folder.name,
        parentId: folder.parentId,
      })),
      ...documents.map((document) => ({
        id: document.id,
        kind: 'file' as const,
        name: document.name,
        parentId: document.parentId,
        size: document.bytes,
        modified: document.modified,
      })),
      ...trashedDocuments.map((document) => ({
        id: document.id,
        kind: 'file' as const,
        name: document.name,
        parentId: document.parentId,
        size: document.bytes,
        modified: document.modified,
        trashed: true,
      })),
    ]
  }

  async function downloadFolderZip(folderId: string) {
    if (!vaultKey || folderZipAbortRef.current || saving || downloadProgress) return
    const session = vaultSessionRef.current
    const key = vaultKey
    const folder = folders.find((item) => item.id === folderId)
    const folderRecord = records.find((item) => item.id === folderId && item.kind === 'folder')
    if (!folder || !folderRecord) {
      setError('The selected folder is no longer available.')
      return
    }
    const items = localFolderArchiveItems()
    let plan
    try {
      plan = planFolderArchive(items, folderId)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read this folder.')
      return
    }
    const suggestedName = zipFileNameForFolder(folder.name)
    const savePicker = (window as SavePickerWindow).showSaveFilePicker
    const abortController = new AbortController()
    folderZipAbortRef.current = abortController
    let writable: WritableFile | undefined
    let memorySink: MemoryZipSink | undefined
    setError('')
    try {
      let sink: ZipSink
      if (savePicker) {
        let handle: SaveFileHandle
        try {
          handle = await savePicker.call(window, { suggestedName })
        } catch (cause) {
          if (isAbortError(cause)) return
          throw cause
        }
        if (session !== vaultSessionRef.current || abortController.signal.aborted || folderZipAbortRef.current !== abortController) return
        writable = await handle.createWritable()
        if (session !== vaultSessionRef.current || abortController.signal.aborted || folderZipAbortRef.current !== abortController) {
          await writable.abort()
          writable = undefined
          return
        }
        sink = createWritableZipSink(writable)
      } else {
        memorySink = new MemoryZipSink()
        sink = memorySink
      }
      setFolderZip({ folderId, progress: initialFolderZipProgress(plan) })
      const result = await writeFolderZip({
        items,
        rootId: folderId,
        sink,
        signal: abortController.signal,
        onProgress: (progress) => {
          if (session === vaultSessionRef.current && !abortController.signal.aborted) {
            setFolderZip({ folderId, progress })
          }
        },
        shouldFinalize: (summary) => summary.failed.length === 0 || summary.filesWritten > 0,
        openFile: (entry) => {
          const record = records.find((candidate) => candidate.id === entry.itemId && candidate.kind === 'file')
          if (!record) throw new Error('The encrypted file record is missing')
          return openLocalZipFile(key, record, abortController.signal)
        },
      })
      if (!result.finalized) {
        if (writable) {
          await writable.abort()
          writable = undefined
        }
        const outcome = describeFolderZipOutcome(result)
        if (session === vaultSessionRef.current) setError(outcome.message)
        return
      }
      if (abortController.signal.aborted || session !== vaultSessionRef.current) {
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
      if (session !== vaultSessionRef.current) return
      if (outcome.partial) setError(outcome.message)
      else showToast(outcome.message)
    } catch (cause) {
      if (writable) {
        try {
          await writable.abort()
        } catch {
          // Keep the original failure; the handle is discarded with this operation.
        }
        writable = undefined
      }
      if (session !== vaultSessionRef.current || folderZipAbortRef.current !== abortController) return
      if (isAbortError(cause)) {
        showToast('Folder download cancelled')
        return
      }
      setError(cause instanceof Error ? cause.message : 'Could not download this folder as a ZIP.')
    } finally {
      if (folderZipAbortRef.current === abortController) {
        folderZipAbortRef.current = null
        if (session === vaultSessionRef.current) setFolderZip(null)
      }
    }
  }

  function closePreview() {
    previewOpenRef.current += 1
    previewSession.close()
    setPreviewRequest(null)
  }

  async function openPreview(id: string) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const key = vaultKey
    const record = records.find((item) => item.id === id && item.kind === 'file')
    if (!record) {
      setError('This file is no longer available to preview.')
      return
    }
    const fallback = documents.find((item) => item.id === id)
      ?? trashedDocuments.find((item) => item.id === id)
    const openId = ++previewOpenRef.current
    previewSession.close()
    setPreviewRequest(null)

    let metadata: {
      name?: string
      bytes?: number
      type?: string
      modified?: string
    } | null = null
    try {
      metadata = await decryptRecordMetadata(key, record)
    } catch {
      // Fall back to the already-decrypted directory entry so the dialog can
      // still present its failure card and Download action for damaged records.
      metadata = null
    }
    if (session !== vaultSessionRef.current || openId !== previewOpenRef.current) return
    if (!metadata && !fallback) {
      setError('Could not read this fileâ€™s metadata for preview.')
      return
    }
    try {
      const request = createLocalPreviewRequest(key, record, {
        name: metadata?.name ?? fallback?.name ?? 'Untitled file',
        bytes: metadata?.bytes ?? fallback?.bytes ?? record.dataLength ?? 0,
        type: metadata?.type ?? fallback?.type,
        modified: metadata?.modified ?? fallback?.modified,
      })
      setPreviewRequest(request)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open this file for preview.')
    }
  }

  async function exportBackup() {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    setBackupBusy(true)
    setError('')
    try {
      const { blob, recoveryKey } = await createEncryptedBackup(vaultKey, await listEncryptedRecords())
      if (session !== vaultSessionRef.current) return
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `ashraful-vault-${new Date().toISOString().slice(0, 10)}.avbackup`
      anchor.hidden = true
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setRecoveryCode(recoveryKey)
      setShowRecoveryKey(true)
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not create an encrypted backup.')
      }
    } finally {
      setBackupBusy(false)
    }
  }

  async function restoreBackup(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (!backupFile) {
      setError('Choose an encrypted backup file.')
      return
    }
    if (restorePassword.length < 12) {
      setError('Choose a new master password with at least 12 characters.')
      return
    }
    if (restorePassword !== restorePasswordConfirm) {
      setError('The new passwords do not match.')
      return
    }
    if (vaultInitialized && !confirmRestoreReplacement) {
      setError('Confirm that you understand this will replace the current browser vault.')
      return
    }

    setBackupBusy(true)
    const session = vaultSessionRef.current
    try {
      const entries = await readEncryptedBackup(await backupFile.arrayBuffer(), restoreCode.trim())
      if (session !== vaultSessionRef.current) return
      const key = await replaceLocalVault(restorePassword, entries)
      const fingerprint = await getVaultFingerprint()
      const nextRecords = await listEncryptedRecords()
      const nextDocuments: typeof documents = []
      const nextTrash: typeof documents = []
      const nextFolders: typeof folders = []
      for (const entry of entries) {
        const bytes = typeof entry.metadata.bytes === 'number' ? entry.metadata.bytes : 0
        const parentValue = entry.metadata.parentId ?? entry.metadata.folderId
        const parentId = typeof parentValue === 'string' ? parentValue : undefined
        const item = {
          id: entry.id,
          name: String(entry.metadata.name),
          bytes,
          size: formatBytes(bytes),
          modified: typeof entry.metadata.modified === 'string' ? entry.metadata.modified : 'Restored',
          starred: Boolean(entry.metadata.starred),
          parentId,
          type: typeof entry.metadata.type === 'string' ? entry.metadata.type : undefined,
        }
        if (entry.kind === 'folder') nextFolders.push({ id: entry.id, name: item.name, parentId })
        else if (entry.metadata.trashed) nextTrash.push(item)
        else nextDocuments.push(item)
      }
      if (session !== vaultSessionRef.current) return
      closePreview()
      lockChannelRef.current?.postMessage({ type: 'lock' })
      setVaultKey(key)
      setVaultFingerprint(fingerprint)
      setVaultInitialized(true)
      setRecords(nextRecords)
      setDocuments(nextDocuments)
      setTrashedDocuments(nextTrash)
      setFolders(nextFolders)
      setLocked(false)
      setActiveSection('Overview')
      setActiveFolderId(null)
      setLocalTagFilter(new Set())
      setLocalPinFilter(null)
      setLocalStarredFilter(null)
      setLocalExpiryFilter(null)
      setShowRestore(false)
      setBackupFile(null)
      setRestoreCode('')
      setRestorePassword('')
      setRestorePasswordConfirm('')
      setConfirmRestoreReplacement(false)
      showToast('Backup restored')
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Backup restore failed.')
      }
    } finally {
      setBackupBusy(false)
    }
  }

  const currentFolder = activeSection === 'All Files'
    ? folders.find((folder) => folder.id === activeFolderId)
    : undefined
  const breadcrumbPath: VaultFolder[] = []
  let folderCursor = currentFolder
  while (folderCursor) {
    breadcrumbPath.unshift(folderCursor)
    folderCursor = folderCursor.parentId
      ? folders.find((folder) => folder.id === folderCursor?.parentId)
      : undefined
  }
  const folderParentId = activeSection === 'All Files' ? activeFolderId ?? undefined : undefined
  const displayedFolders = folders
    .filter((folder) =>
      (activeSection === 'Overview' || activeSection === 'Folders' || activeSection === 'All Files')
      && folder.parentId === folderParentId,
    )
    .sort((left, right) => left.name.localeCompare(right.name))
  const sourceDocuments = activeSection === 'Trash'
    ? trashedDocuments
    : activeSection === 'Starred'
      ? documents.filter((document) => document.starred)
      : activeSection === 'Folders'
        ? []
        : activeSection === 'All Files'
          ? documents.filter((document) => document.parentId === folderParentId)
          : documents
  const tagFilter = localTagFilter
  const filteredSourceDocuments = sourceDocuments.filter((document) => {
    if (localPinFilter === true && document.pinned !== true) return false
    if (localPinFilter === false && document.pinned === true) return false
    if (localStarredFilter === true && document.starred !== true) return false
    if (localStarredFilter === false && document.starred === true) return false
    if (tagFilter.size > 0) {
      const tags = document.tags ?? []
      if (![...tagFilter].every((tag) => tags.includes(tag))) return false
    }
    if (localExpiryFilter) {
      const status = getExpiryStatus(document.expiryDate)
      const days = document.expiryDate ? daysUntilExpiry(document.expiryDate) : null
      if (localExpiryFilter === 'expired' && status !== 'expired') return false
      if (localExpiryFilter === 'today' && status !== 'today') return false
      if (localExpiryFilter === 'week' && (days === null || days < 0 || days > 7)) return false
      if (localExpiryFilter === 'month' && (days === null || days < 0 || days > 30)) return false
      if (localExpiryFilter === 'has' && !document.expiryDate) return false
      if (localExpiryFilter === 'none' && document.expiryDate) return false
    }
    return true
  })
  const sortedDocuments = sortDocuments(filteredSourceDocuments, sortBy)
  const filteredDocuments = activeSection === 'Overview' ? sortedDocuments.slice(0, 6) : sortedDocuments
  const pagedDocuments = filteredDocuments.slice(0, visibleLimit)
  const storageUsed = documents.concat(trashedDocuments)
    .reduce((sum, document) => sum + document.bytes, 0)
  const starredCount = documents.filter((document) => document.starred).length
  const dashboardItems: DashboardItem[] = useMemo(() => {
    const items: DashboardItem[] = []
    for (const document of documents) {
      items.push({
        id: document.id,
        kind: 'file',
        name: document.name,
        type: document.type,
        bytes: document.bytes,
        modified: document.modified,
        parentId: document.parentId ?? null,
        starred: document.starred,
        trashed: false,
      })
    }
    for (const folder of folders) {
      items.push({
        id: folder.id,
        kind: 'folder',
        name: folder.name,
        modified: new Date().toISOString(),
        parentId: folder.parentId ?? null,
        trashed: false,
      })
    }
    for (const trashed of trashedDocuments) {
      items.push({
        id: trashed.id,
        kind: 'file',
        name: trashed.name,
        type: trashed.type,
        bytes: trashed.bytes,
        modified: trashed.modified,
        parentId: trashed.parentId ?? null,
        starred: trashed.starred,
        trashed: true,
      })
    }
    return items
  }, [documents, folders, trashedDocuments])
  const expiryBuckets = useMemo(() => {
    const today = todayISO()
    const buckets = {
      expired: [] as VaultDocument[],
      today: [] as VaultDocument[],
      week: [] as VaultDocument[],
      month: [] as VaultDocument[],
      upcoming: [] as VaultDocument[],
    }
    for (const document of documents) {
      if (!document.expiryDate) continue
      const days = daysUntilExpiry(document.expiryDate, today)
      if (days === null) continue
      if (days < 0) buckets.expired.push(document)
      else if (days === 0) buckets.today.push(document)
      else if (days <= 7) buckets.week.push(document)
      else if (days <= 30) buckets.month.push(document)
      else buckets.upcoming.push(document)
    }
    return { today, buckets }
  }, [documents])
  const pageTitle = currentFolder?.name ?? (activeSection === 'All Files' ? 'All files' : activeSection)
  const pageDescription = activeFolderId && currentFolder
    ? 'Files and folders in this location.'
    : activeSection === 'Overview'
      ? 'A private space for the files that matter.'
      : activeSection === 'All Files'
        ? 'Browse your encrypted files and folders.'
        : activeSection === 'Recent'
          ? 'Your most recently updated files.'
          : activeSection === 'Starred'
            ? 'Quick access to your important files.'
            : activeSection === 'Trash'
              ? 'Restore items or permanently remove them from this browser.'
              : activeSection === 'Folders'
                ? 'Keep related documents organized.'
                : activeSection === 'Storage'
                  ? 'A clear view of space used by this local vault.'
                  : 'Manage your local vault and security preferences.'

  const localFoldersById = useMemo(() => indexFoldersById(folders), [folders])
  const searchActive = !cloudMode && !locked && activeSection !== 'Settings' && searchQuery.trim().length > 0
  const searchScopeLabel = activeSection === 'Overview' || activeSection === 'All Files' || activeSection === 'Recent' || activeSection === 'Storage'
    ? 'the whole Local Vault'
    : activeSection === 'Folders'
      ? 'all folders'
      : activeSection === 'Starred'
        ? 'Starred'
        : activeSection === 'Trash'
          ? 'Trash'
          : 'this view'

  const localSearchEntities = useMemo<SearchEntity[]>(() => {
    if (activeSection === 'Settings') return []
    const pathFor = (parentId?: string) => folderPathFor(parentId, localFoldersById)
    const entities: SearchEntity[] = []
    const includeFolders = activeSection === 'Overview' || activeSection === 'Folders' || activeSection === 'All Files'
    if (includeFolders) {
      for (const folder of folders) {
        entities.push({
          id: folder.id,
          kind: 'folder',
          name: folder.name,
          parentId: folder.parentId,
          path: pathFor(folder.parentId),
          aliases: normalizeCustomKeywords(folder.keywords),
          starred: false,
          trashed: false,
        })
      }
    }
    let source: VaultDocument[]
    let trashed = false
    if (activeSection === 'Trash') {
      source = trashedDocuments
      trashed = true
    } else if (activeSection === 'Starred') {
      source = documents.filter((document) => document.starred)
    } else if (activeSection === 'Folders') {
      source = []
    } else {
      source = documents
    }
    for (const document of source) {
      entities.push({
        id: document.id,
        kind: 'file',
        name: document.name,
        type: document.type,
        parentId: document.parentId,
        path: pathFor(document.parentId),
        aliases: normalizeCustomKeywords(document.keywords),
        size: document.bytes,
        modified: document.modified,
        starred: document.starred,
        trashed,
        contentEligible: !trashed,
      })
    }
    return entities
  }, [activeSection, documents, folders, localFoldersById, trashedDocuments])

  function openLocalContentReader(entity: SearchEntity): PreviewReader | null {
    if (!vaultKey) return null
    const record = records.find((item) => item.id === entity.id && item.kind === 'file')
    if (!record) return null
    try {
      return createLocalPreviewReader(vaultKey, record, entity.size ?? record.dataLength ?? 0)
    } catch {
      return null
    }
  }

  const localSearch = useSearchWorkspace({
    active: !locked && !cloudMode && activeSection !== 'Settings',
    entities: localSearchEntities,
    query: searchQuery,
    contentSearchEnabled,
    openContentReader: openLocalContentReader,
  })

  function toggleLocalContentSearch(enabled: boolean) {
    setContentSearchEnabled(enabled)
    if (!enabled) localSearch.clearContentIndex()
  }

  function openLocalSearchEntity(entity: SearchEntity) {
    if (entity.kind === 'folder') {
      setActiveSection('All Files')
      setActiveFolderId(entity.id)
      setSearchQuery('')
      setSelectedIds(new Set())
      setVisibleLimit(60)
      return
    }
    void openPreview(entity.id)
  }

  useEffect(() => {
    if (cloudMode) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (locked || activeSection === 'Settings') return
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeSection, cloudMode, locked])

  const restoreDialog = showRestore && backupFile ? (
    <Modal labelledBy="restore-title" onClose={() => {
      setShowRestore(false)
      setBackupFile(null)
      setConfirmRestoreReplacement(false)
    }}>
      <form onSubmit={restoreBackup}>
        <h2 id="restore-title">Restore encrypted backup</h2>
        <p className="dialog-copy">
          The recovery key decrypts this backup in your browser. Youâ€™ll choose a new master password.
          {vaultInitialized ? ' Restoring replaces the vault currently stored in this browser.' : ''}
        </p>
        <label className="field-label" htmlFor="recovery-code">Recovery key</label>
        <input id="recovery-code" className="dialog-input" value={restoreCode} onChange={(event) => setRestoreCode(event.target.value)} autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore spellCheck={false} required />
        <label className="field-label dialog-label" htmlFor="restore-password">New master password</label>
        <input id="restore-password" className="dialog-input" type="password" value={restorePassword} onChange={(event) => setRestorePassword(event.target.value)} autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore minLength={12} required />
        <label className="field-label dialog-label" htmlFor="restore-password-confirm">Confirm new password</label>
        <input id="restore-password-confirm" className="dialog-input" type="password" value={restorePasswordConfirm} onChange={(event) => setRestorePasswordConfirm(event.target.value)} autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore minLength={12} required />
        {vaultInitialized && <label className="confirm-replacement"><input type="checkbox" checked={confirmRestoreReplacement} onChange={(event) => setConfirmRestoreReplacement(event.target.checked)} /><span>I understand this will replace the current browser vault.</span></label>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button-secondary" onClick={() => { setShowRestore(false); setBackupFile(null); setConfirmRestoreReplacement(false) }}>Cancel</button>
          <button type="submit" className="button-primary" disabled={backupBusy}>{backupBusy ? 'Restoring securelyâ€¦' : 'Restore vault'}</button>
        </div>
      </form>
    </Modal>
  ) : null

  if (cloudMode) return <CloudVault onBack={() => setCloudMode(false)} />

  if (locked) {
    return (
      <main className="auth-shell">
        <div className="auth-frame">
          <header className="auth-brand"><img className="brand-mark brand-logo" src="/logo-neon.png" alt="" width={40} height={40} /><span>Ashraful Vault</span></header>
          <section className="auth-card" aria-labelledby="auth-title">
            <div className="auth-card-heading">
              <span className="auth-kicker"><Shield size={14} /> PRIVATE BY DESIGN</span>
              <h1 id="auth-title">{vaultInitialized ? 'Welcome back' : 'Create your private vault'}</h1>
              <p className="subtitle">{vaultInitialized ? 'Unlock this browserâ€™s encrypted vault to continue.' : 'Your files are encrypted on this device before they are saved.'}</p>
            </div>
            {error && <p className="error-banner" role="alert"><Info size={16} />{error}</p>}
            <form onSubmit={unlock}>
              <label className="field-label" htmlFor="vault-password">{vaultInitialized ? 'Master password' : 'Create a master password'}</label>
              <div className="password-wrap">
                <input id="vault-password" type={passwordVisible ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore autoFocus minLength={vaultInitialized ? undefined : 12} placeholder={vaultInitialized ? 'Enter your master password' : 'At least 12 characters'} required disabled={unlocking || vaultInitialized === null} />
                <button className="password-toggle" type="button" onClick={() => setPasswordVisible((visible) => !visible)} aria-label={passwordVisible ? 'Hide password' : 'Show password'} title={passwordVisible ? 'Hide password' : 'Show password'}>{passwordVisible ? <EyeOff size={17} /> : <Eye size={17} />}</button>
              </div>
              <p className="password-hint"><KeyRound size={14} /> Your browser may offer to save this password. Ashraful Vault never stores it.</p>
              {!vaultInitialized && <>
                {password && (() => {
                  const score = [password.length >= 12, password.length >= 16, /[a-z]/.test(password) && /[A-Z]/.test(password), /[^a-zA-Z]/.test(password)].filter(Boolean).length
                  return <div aria-live="polite"><div className="strength" aria-hidden="true">{[1, 2, 3, 4].map((n) => <i key={n} className={n <= score ? 'on' : ''} />)}</div><span className="strength-label">Strength estimate: {['Weak', 'Weak', 'Fair', 'Good', 'Strong'][score]}</span></div>
                })()}
                <label className="field-label confirm-label" htmlFor="confirm-password">Confirm master password</label>
                <input className="confirm-input" id="confirm-password" type={passwordVisible ? 'text' : 'password'} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore placeholder="Enter it again" minLength={12} required disabled={unlocking} />
                <p className="password-hint"><KeyRound size={14} /> Use at least 12 characters. Your password is not recoverable by us.</p>
              </>}
              <button className="primary-button" type="submit" disabled={unlocking || vaultInitialized === null}>
                {unlocking ? 'Unlocking encrypted vaultâ€¦' : vaultInitialized === null ? 'Preparing secure storageâ€¦' : vaultInitialized ? 'Unlock vault' : 'Create encrypted vault'}
                {!unlocking && vaultInitialized !== null && <ChevronRight size={17} />}
              </button>
              {vaultInitialized && <button className="secondary-button" type="button" onClick={() => backupInputRef.current?.click()}><Archive size={16} />Restore from encrypted backup</button>}
              <input ref={backupInputRef} type="file" accept=".avbackup,application/vnd.ashraful-vault.backup" hidden onChange={(event) => {
                const file = event.target.files?.[0] ?? null
                setBackupFile(file)
                setShowRestore(Boolean(file))
                setConfirmRestoreReplacement(false)
                event.target.value = ''
              }} />
            </form>
            <div className="auth-assurance"><span><Check size={14} /> AES-256-GCM encryption</span><span><Check size={14} /> Stored only in this browser</span></div>
            {!settingsOnly && <button className="secondary-button cloud-mode-button" type="button" onClick={() => openCloudVault()}><Cloud size={16} />Open cloud vault</button>}
            {!settingsOnly && <button className="button-secondary cloud-mode-button" type="button" onClick={() => { location.hash = 'guest' }}>Login as guest</button>}
            {!settingsOnly && <button className="button-secondary cloud-mode-button" type="button" onClick={() => { location.hash = 'admin' }}>Admin</button>}
          </section>
          <p className="auth-footnote"><CloudOff size={14} /> Local vault Â· Cloud Vault is separate</p>
        </div>
        {restoreDialog}
      </main>
    )
  }

  const canDrop = !saving && !['Settings', 'Trash', 'Folders'].includes(activeSection)
  const actionItem = documents.find((item) => item.id === actionItemId)
    ?? trashedDocuments.find((item) => item.id === actionItemId)
    ?? folders.find((item) => item.id === actionItemId)
  const actionRecord = records.find((item) => item.id === actionItemId)
  const actionIsTrash = trashedDocuments.some((item) => item.id === actionItemId)
  const keywordTarget = documents.find((item) => item.id === keywordTargetId)
    ?? trashedDocuments.find((item) => item.id === keywordTargetId)
    ?? folders.find((item) => item.id === keywordTargetId)
  const folderZipPercent = folderZip ? folderZipProgressPercent(folderZip.progress) : 0
  const folderZipProgressValue = folderZip
    ? folderZip.progress.bytesTotal > 0 ? folderZip.progress.bytesDone : folderZip.progress.filesDone
    : 0
  const folderZipProgressMax = folderZip
    ? folderZip.progress.bytesTotal > 0 ? folderZip.progress.bytesTotal : Math.max(1, folderZip.progress.filesTotal)
    : 1
  const moveableFolders = folders.filter((folder) => {
    if (folder.id === moveTargetId) return false
    let parentId = folder.parentId
    while (parentId) {
      if (parentId === moveTargetId) return false
      parentId = folders.find((item) => item.id === parentId)?.parentId
    }
    return true
  })

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <a className="sidebar-brand" href="#overview" aria-label="Ashraful Vault" title="Ashraful Vault" onClick={(event) => {
          event.preventDefault()
          navigate('Overview')
        }}>
          <img className="vault-mark brand-logo" src="/logo-neon.png" alt="" width={40} height={40} />
          <span className="brand-copy"><strong>Ashraful Vault</strong><small>PERSONAL VAULT</small></span>
        </a>
        <div className="sidebar-label">WORKSPACE</div>
        <nav className="nav-list" aria-label="Primary navigation">
          {navItems.map((item) => (
            <button
              key={item.name}
              className={`nav-item ${activeSection === item.name ? 'active' : ''}`}
              onClick={() => navigate(item.name)}
              aria-label={item.name}
              title={item.name}
              aria-current={activeSection === item.name ? 'page' : undefined}
            >
              <item.icon size={18} strokeWidth={1.8} />
              <span>{item.name}</span>
              {item.name === 'Starred' && starredCount > 0 && <span className="nav-count">{starredCount}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-label sidebar-label-spaced">LIBRARY</div>
        <nav className="nav-list" aria-label="Secondary navigation">
          {secondaryNavItems.map((item) => (
            <button
              key={item.name}
              className={`nav-item ${activeSection === item.name ? 'active' : ''}`}
              onClick={() => navigate(item.name)}
              aria-label={item.name}
              title={item.name}
              aria-current={activeSection === item.name ? 'page' : undefined}
            >
              <item.icon size={18} strokeWidth={1.8} />
              <span>{item.name}</span>
              {item.name === 'Trash' && trashedDocuments.length > 0 && <span className="nav-count">{trashedDocuments.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-spacer" />
        <div className="storage-card">
          <div className="storage-card-icon"><HardDrive size={17} /></div>
          <div className="storage-head"><span>Stored on this device</span><span>LOCAL</span></div>
          <strong>{formatBytes(storageUsed)}</strong>
          <span className="storage-caption">Encrypted content size</span>
          <button className="storage-link" onClick={() => navigate('Storage')}>View storage details <ChevronRight size={13} /></button>
        </div>
        <div className="profile-row">
          <Avatar name="Personal vault" objectUrl={avatarUrl} size={34} />
<div className="profile-copy">
            <strong>Personal vault</strong>
            <small>{avatarLoading ? 'Loading…' : avatarUrl ? null : 'Private to this browser'}</small>
          </div>
          <div className="profile-actions">
            <button className="profile-action" type="button" onClick={() => avatarInputRef.current?.click()} aria-label="Change profile picture" title="Change profile picture"><Pencil size={14} /></button>
            <button className="profile-action" type="button" onClick={() => void removeAvatar()} aria-label="Remove profile picture" title="Remove profile picture" disabled={!avatarUrl}><Trash2 size={14} /></button>
            <button className="profile-lock" onClick={() => lockVault()} aria-label="Lock vault" title="Lock vault"><LockKeyhole size={16} /></button>
          </div>
        </div>
      </aside>

      <section className="main"
        onDragOver={(event) => { if (!event.dataTransfer.types.includes('Files')) return; event.preventDefault(); setDragging(canDrop) }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false) }}
        onDrop={(event) => {
          event.preventDefault(); setDragging(false)
          const input = fileInputRef.current
          if (!canDrop || !input || !event.dataTransfer.files.length) return
          input.files = event.dataTransfer.files
          input.dispatchEvent(new Event('change', { bubbles: true }))
        }}>
        {dragging && <div className="drop-overlay"><Upload size={28} /><strong>Drop files to encrypt and upload</strong></div>}
        <header className="topbar">
          <div className="mobile-brand"><img className="vault-mark brand-logo" src="/logo-neon.png" alt="" width={40} height={40} /><strong>Ashraful Vault</strong></div>
          <label className="search">
            <Search size={17} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              aria-label="Search files, folders, and keywords"
              aria-keyshortcuts="Control+K Meta+K"
              placeholder={activeSection === 'Settings' ? 'Search is available in file sections' : 'Search files, folders, and keywords'}
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value)
                setVisibleLimit(60)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && searchQuery) {
                  event.preventDefault()
                  setSearchQuery('')
                  setVisibleLimit(60)
                }
              }}
              disabled={activeSection === 'Settings'}
            />
            {searchQuery ? <button className="search-clear" onClick={() => { setSearchQuery(''); setVisibleLimit(60); searchInputRef.current?.focus() }} aria-label="Clear search"><X size={15} /></button> : <kbd className="ds-kbd search-kbd" aria-hidden="true">âŒ˜K</kbd>}
          </label>
          <span className="local-status"><span className="status-dot" /> Local &amp; encrypted</span>
          <button className="button-secondary cloud-mode-button" onClick={() => openCloudVault()}><Cloud size={15} />Cloud vault</button>
          <button className="button-secondary cloud-mode-button" type="button" onClick={() => { location.hash = 'guest' }}>Login as guest</button>
          <button className="button-secondary cloud-mode-button" type="button" onClick={() => { location.hash = 'admin' }}>Admin</button>
          <button className="icon-button lock-button" aria-label="Lock vault" title="Lock vault" onClick={() => lockVault()}><LockKeyhole size={17} /></button>
        </header>
        <div className="local-notice"><CloudOff size={15} /><span>Encrypted on this device</span><i />No cloud sync configured</div>
        {error && <div className="error-banner" role="alert"><Info size={16} />{error}</div>}
        {folderZip && <div className="operation-progress folder-zip-progress" role="status" aria-live="polite">
          <div className="progress-copy">
            <span className="folder-zip-title">Creating ZIP &middot; {folderZip.progress.folderName}<small>{folderZip.progress.currentPath}</small></span>
            <span className="progress-actions"><strong>{folderZipPercent}%</strong><button type="button" className="progress-cancel" onClick={cancelFolderZip}>Cancel</button></span>
          </div>
          <progress aria-label="Folder ZIP download progress" max={folderZipProgressMax} value={folderZipProgressValue} />
          <div className="progress-meta"><span>{folderZip.progress.filesDone} of {folderZip.progress.filesTotal} files</span><span>{formatBytes(folderZip.progress.bytesDone)} of {formatBytes(folderZip.progress.bytesTotal)}</span></div>
        </div>}

        {activeSection === 'Settings' ? (
          <>
            <div className="page-heading settings-heading"><div><div className="eyebrow">PREFERENCES</div><h1>Settings</h1><p>Security and storage controls for this browser.</p></div></div>
            <div className="settings-layout">
              <nav className="settings-nav" aria-label="Settings sections">
                {[
                  { name: 'Account', icon: Shield },
                  { name: 'Security', icon: LockKeyhole },
                  { name: 'Master Password', icon: KeyRound },
                  { name: 'Automatic Lock', icon: Clock3 },
                  { name: 'Recovery Backup', icon: Archive },
                  { name: 'Appearance', icon: LayoutGrid },
                  { name: 'Storage', icon: HardDrive },
                  { name: 'About', icon: Info },
                ].map((item) => (
                  <button key={item.name} className={settingsSection === item.name ? 'selected' : ''} onClick={() => setSettingsSection(item.name)} aria-current={settingsSection === item.name ? 'page' : undefined}>
                    <item.icon size={17} strokeWidth={1.8} /><span>{item.name}</span>
                  </button>
                ))}
              </nav>
              <div className="settings-content">
                {settingsSection === 'Account' && <section className="settings-card" aria-labelledby="account-title">
                  <div className="settings-card-heading"><div><h2 id="account-title">Account</h2><p>This is a browser-local vault, not a hosted account.</p></div><Shield size={19} /></div>
                  <div className="account-summary"><span className="account-mark"><LockKeyhole size={20} /></span><div><strong>Personal vault</strong><small>Available only in this browser profile</small></div><span className="local-pill">LOCAL</span></div>
                  <p className="settings-note">There is no sign-in service or cross-device synchronization configured. Your encrypted records remain in this browserâ€™s storage.</p>
                </section>}
                {settingsSection === 'Security' && <section className="settings-card" aria-labelledby="security-title">
                  <div className="settings-card-heading"><div><h2 id="security-title">Security</h2><p>Controls that protect an unlocked vault.</p></div><LockKeyhole size={19} /></div>
                  <div className="security-callout"><Shield size={17} /><div><strong>Encrypted on this device</strong><span>Files and sensitive metadata are encrypted before they are written to IndexedDB.</span></div></div>
                  <p className="settings-note">Locking clears app-held decrypted state and drops the key reference. Browsers do not guarantee immediate zeroization of JavaScript memory.</p>
                </section>}
                {settingsSection === 'Master Password' && <section className="settings-card" aria-labelledby="password-title">
                  <div className="settings-card-heading"><div><h2 id="password-title">Master password</h2><p>Change the password used to unlock this local vault.</p></div><KeyRound size={19} /></div>
                  <p className="settings-note">Changing it re-encrypts the local vault with a new key. The operation may take time for large files. Existing recovery backups remain independently recoverable.</p>
                  <button className="button-secondary" onClick={() => setShowChangePassword(true)}>Change master password <ChevronRight size={15} /></button>
                </section>}
                {settingsSection === 'Automatic Lock' && <section className="settings-card" aria-labelledby="auto-lock-title">
                  <div className="settings-card-heading"><div><h2 id="auto-lock-title">Automatic lock</h2><p>Choose when this browser should lock an inactive vault.</p></div><Clock3 size={19} /></div>
                  <label className="field-label" htmlFor="inactivity-timeout">Lock after inactivity</label>
                  <select id="inactivity-timeout" value={securitySettings.inactivityMinutes} onChange={(event) => {
                    const minutes = ([1, 5, 10, 15, 30] as const).find((value) => value === Number(event.target.value))
                    if (minutes) void updateSecuritySettings({ ...securitySettings, inactivityMinutes: minutes })
                  }}><option value={1}>1 minute</option><option value={5}>5 minutes (default)</option><option value={10}>10 minutes</option><option value={15}>15 minutes</option><option value={30}>30 minutes</option></select>
                  <label className="settings-toggle"><span className="toggle-copy"><strong>Lock when tab is hidden</strong><small>Lock as soon as you switch away from this tab.</small></span><input type="checkbox" checked={securitySettings.lockWhenHidden} onChange={(event) => void updateSecuritySettings({ ...securitySettings, lockWhenHidden: event.target.checked })} /></label>
                  <p className="settings-note">Automatic locking is a convenience safeguard, not a substitute for protecting your device and browser.</p>
                </section>}
                {settingsSection === 'Recovery Backup' && <section className="settings-card" aria-labelledby="recovery-settings-title">
                  <div className="settings-card-heading"><div><h2 id="recovery-settings-title">Recovery backup</h2><p>Create or restore an encrypted copy of this vault.</p></div><Archive size={19} /></div>
                  <div className="recovery-warning"><Info size={17} /><p>The backup is encrypted. Its recovery key is shown once after export. Keep the key separately; anyone with both can read the backup.</p></div>
                  <div className="settings-actions"><button className="button-primary" onClick={() => void exportBackup()} disabled={backupBusy}><Archive size={16} />{backupBusy ? 'Preparing backupâ€¦' : 'Export encrypted backup'}</button><button className="button-secondary" onClick={() => backupInputRef.current?.click()} disabled={backupBusy}><Upload size={16} />Restore from backup</button></div>
                  <input ref={backupInputRef} type="file" accept=".avbackup,application/vnd.ashraful-vault.backup" hidden onChange={(event) => {
                    const file = event.target.files?.[0] ?? null
                    setBackupFile(file)
                    setShowRestore(Boolean(file))
                    setConfirmRestoreReplacement(false)
                    event.target.value = ''
                  }} />
                </section>}
                {settingsSection === 'Appearance' && <section className="settings-card" aria-labelledby="appearance-title">
                  <div className="settings-card-heading"><div><h2 id="appearance-title">Appearance</h2><p>A focused dark interface is active.</p></div><LayoutGrid size={19} /></div>
                  <div className="appearance-choice"><span className="appearance-preview" aria-hidden="true"><span /><span /><span /></span><div><strong>Dark</strong><small>Deep charcoal surfaces with restrained indigo accents</small></div><span className="selected-mark"><Check size={15} /> Active</span></div>
                  <p className="settings-note">Light appearance is not available yet. No theme control is shown until both themes can be supported consistently.</p>
                </section>}
                {settingsSection === 'Storage' && <section className="settings-card" aria-labelledby="storage-title">
                  <div className="settings-card-heading"><div><h2 id="storage-title">Storage</h2><p>Encrypted content stored in this browserâ€™s vault.</p></div><HardDrive size={19} /></div>
                  <div className="storage-metrics"><div><span>Encrypted content</span><strong>{formatBytes(storageUsed)}</strong></div><div><span>Files</span><strong>{documents.length + trashedDocuments.length}</strong></div><div><span>Folders</span><strong>{folders.length}</strong></div></div>
                  <p className="settings-note">This is the sum of file sizes recorded by the vault, not the browserâ€™s total quota. Browser storage may be cleared by the device or browser.</p>
                </section>}
                {settingsSection === 'About' && <section className="settings-card" aria-labelledby="about-title">
                  <div className="settings-card-heading"><div><h2 id="about-title">About Ashraful Vault</h2><p>Private document management, stored locally.</p></div><Info size={19} /></div>
                  <dl className="about-list"><div><dt>Encryption</dt><dd>AES-256-GCM</dd></div><div><dt>Password derivation</dt><dd>PBKDF2-SHA-256 Â· 600,000 iterations</dd></div><div><dt>Storage</dt><dd>Browser IndexedDB</dd></div><div><dt>Cloud synchronization</dt><dd>Not configured</dd></div></dl>
                </section>}
              </div>
            </div>
          </>
        ) : (
          <>
        <div className="page-heading">
          <div className="heading-copy">
            {activeSection === 'Overview' && <div className="eyebrow">YOUR PRIVATE SPACE</div>}
            <h1>{pageTitle}</h1>
            <p>{pageDescription}</p>
          </div>
          <div className="heading-actions">
            {activeSection !== 'Trash' && <button className="button-secondary new-folder-button" onClick={() => setShowCreateFolder(true)}><FolderPlus size={16} /><span>New folder</span></button>}
            {activeSection !== 'Trash' && activeSection !== 'Folders' && <button className="button-primary upload-button" onClick={openFilePicker} disabled={saving}><Upload size={16} /><span>{saving ? 'Encryptingâ€¦' : 'Upload files'}</span></button>}
            <input ref={fileInputRef} type="file" multiple hidden onChange={handleFiles} />
            <input ref={avatarInputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => void handleAvatarSelected(event)} />
          </div>
        </div>
        {activeSection === 'All Files' && <nav className="breadcrumbs" aria-label="Folder path">
          <button onClick={() => { setActiveFolderId(null); setVisibleLimit(60) }}>All files</button>
          {breadcrumbPath.map((folder) => <span className="breadcrumb-part" key={folder.id}><ChevronRight size={14} /><button onClick={() => { setActiveFolderId(folder.id); setVisibleLimit(60) }} aria-current={folder.id === activeFolderId ? 'page' : undefined}>{folder.name}</button></span>)}
        </nav>}

        {(saving || downloadProgress) && <div className="operation-progress" role="status" aria-live="polite">
          <div className="progress-copy"><span>{saving ? 'Encrypting files on this device' : 'Decrypting file for download'}</span><strong>{saving && uploadProgress?.total ? Math.floor((uploadProgress.completed / uploadProgress.total) * 100) : downloadProgress?.total ? Math.floor((downloadProgress.completed / downloadProgress.total) * 100) : 0}%</strong></div>
          <progress aria-label={saving ? 'File encryption progress' : 'File download progress'} max={saving ? uploadProgress?.total || 1 : downloadProgress?.total || 1} value={saving ? uploadProgress?.completed ?? 0 : downloadProgress?.completed ?? 0} />
        </div>}

        {!searchActive && activeSection === 'Overview' && (
          <section className="content-section expiry-dashboard" aria-labelledby="expiry-dashboard-heading">
            <div className="section-heading">
              <h2 id="expiry-dashboard-heading">Document expiry</h2>
              <span>{expiryBuckets.buckets.expired.length + expiryBuckets.buckets.today.length + expiryBuckets.buckets.week.length + expiryBuckets.buckets.month.length + expiryBuckets.buckets.upcoming.length} tracked</span>
            </div>
            {([
              ['expired', 'Expired', expiryBuckets.buckets.expired],
              ['today', 'Expires today', expiryBuckets.buckets.today],
              ['week', 'Within 7 days', expiryBuckets.buckets.week],
              ['month', 'Within 30 days', expiryBuckets.buckets.month],
              ['upcoming', 'Upcoming', expiryBuckets.buckets.upcoming],
            ] as const).map(([key, label, items]) => (
              <div key={key} className="expiry-bucket" style={{ marginTop: '0.5rem' }}>
                <strong style={{ fontSize: '0.8rem' }}>{label} ({items.length})</strong>
                {items.length === 0 ? null : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', marginTop: '0.25rem' }}>
                    {items.map((document) => (
                      <button key={document.id} type="button" className="button-secondary" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} onClick={() => { setSelectedIds(new Set()); void openPreview(document.id) }}>
                        <span>{document.name}</span>
                        <span style={{ fontSize: '0.72rem', opacity: 0.8 }}>{document.expiryDate} · {getExpiryLabel(getExpiryStatus(document.expiryDate), daysUntilExpiry(document.expiryDate ?? ''))}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </section>
        )}
        {!searchActive && activeSection === 'Overview' && (
          <VaultDashboard
            items={dashboardItems}
            onOpenFile={(id) => void openPreview(id)}
            onOpenFolder={(id) => { setActiveFolderId(id); setActiveSection('All Files'); setSelectedIds(new Set()); setVisibleLimit(60) }}
            onPreview={(id) => void openPreview(id)}
            onUpload={openFilePicker}
            onCreateFolder={() => setShowCreateFolder(true)}
            onSearch={() => { setSearchQuery(''); searchInputRef.current?.focus() }}
            onOpenFavorites={() => navigate('Starred')}
            busy={saving}
          />
        )}
        {(activeSection === 'Overview' || activeSection === 'Storage') && <section className="stats-grid" aria-label="Vault overview">
          <article className="stat-card"><span className="stat-icon blue"><FileText size={17} /></span><span className="stat-label">Files</span><strong>{documents.length + trashedDocuments.length}</strong><small>Including trash</small></article>
          <article className="stat-card"><span className="stat-icon violet"><Folder size={17} /></span><span className="stat-label">Folders</span><strong>{folders.length}</strong><small>Organized privately</small></article>
          <article className="stat-card"><span className="stat-icon teal"><HardDrive size={17} /></span><span className="stat-label">Encrypted content</span><strong>{formatBytes(storageUsed)}</strong><small>Stored in this browser</small></article>
          <article className="stat-card"><span className="stat-icon amber"><Star size={17} /></span><span className="stat-label">Starred</span><strong>{starredCount}</strong><small>Quick access</small></article>
        </section>}

        {searchActive && (
          <SearchResultsPanel
            response={localSearch.response}
            isDebouncing={localSearch.isDebouncing}
            scopeLabel={searchScopeLabel}
            searchableCount={localSearchEntities.length}
            contentSearchEnabled={contentSearchEnabled}
            onToggleContentSearch={toggleLocalContentSearch}
            onClearContentIndex={localSearch.clearContentIndex}
            contentIndexing={localSearch.contentIndexing}
            contentProgress={localSearch.contentProgress}
            contentProcessedCount={localSearch.contentProcessedCount}
            contentCandidateCount={localSearch.contentCandidateCount}
            onOpenFile={openLocalSearchEntity}
            onOpenFolder={openLocalSearchEntity}
            onEditKeywords={(entity) => beginKeywords(entity.id)}
            onClearQuery={() => { setSearchQuery(''); setVisibleLimit(60); searchInputRef.current?.focus() }}
          />
        )}

        {!searchActive && activeSection === 'Overview' && documents.length === 0 && folders.length === 0 && <section className="welcome-empty">
          <div className="welcome-empty-icon"><LockKeyhole size={23} /></div><span className="eyebrow">READY WHEN YOU ARE</span>
          <h2>Your private space starts here</h2><p>Upload a document or create a folder. Files are encrypted on this device before being saved.</p>
          <div className="empty-actions"><button className="button-primary" onClick={openFilePicker}><Upload size={16} />Upload your first file</button><button className="button-secondary" onClick={() => setShowCreateFolder(true)}><FolderPlus size={16} />Create a folder</button></div>
        </section>}

        {!searchActive && displayedFolders.length > 0 && (activeSection === 'Overview' || activeSection === 'All Files' || activeSection === 'Folders') && <section className="content-section" aria-labelledby="folders-heading">
          <div className="section-heading"><div><h2 id="folders-heading">Folders</h2><span>{displayedFolders.length} {displayedFolders.length === 1 ? 'folder' : 'folders'}</span></div>{activeSection === 'Overview' && <button className="text-button" onClick={() => navigate('Folders')}>Browse folders <ChevronRight size={14} /></button>}</div>
          <div className="folder-grid">
            {displayedFolders.slice(0, activeSection === 'Overview' ? 6 : visibleLimit).map((folder) => {
              const itemCount = documents.filter((item) => item.parentId === folder.id).length + folders.filter((item) => item.parentId === folder.id).length
              return <article className="folder-card" key={folder.id}>
                <button className="folder-open" onClick={() => { setActiveFolderId(folder.id); setActiveSection('All Files'); setSelectedIds(new Set()); setVisibleLimit(60) }}>
                  <FolderOpen size={19} /><span className="folder-name">{folder.name}</span><span className="folder-count">{itemCount} {itemCount === 1 ? 'item' : 'items'}</span>
                </button>
                <button className="item-more" aria-label={`Actions for folder ${folder.name}`} title={`Actions for ${folder.name}`} onClick={() => setActionItemId(folder.id)}><MoreHorizontal size={18} /></button>
              </article>
            })}
          </div>
        </section>}
        {!searchActive && activeSection === 'Folders' && displayedFolders.length === 0 && <div className="empty-state folder-empty"><span className="empty-state-icon"><FolderOpen size={20} /></span><strong>No folders yet</strong><span>Create folders to keep related files together.</span><button className="text-button" onClick={() => setShowCreateFolder(true)}><FolderPlus size={15} />Create a folder</button></div>}

        {!searchActive && activeSection !== 'Folders' && !(activeSection === 'Overview' && documents.length === 0 && folders.length === 0) && <section className="content-section files-section" aria-labelledby="files-heading">
          <div className="section-heading file-section-heading">
            <div><h2 id="files-heading">{activeSection === 'Overview' ? 'Recently updated' : activeSection === 'Trash' ? 'Deleted files' : activeSection === 'Starred' ? 'Starred files' : activeSection === 'Recent' ? 'Recent files' : activeSection === 'Storage' ? 'Stored files' : currentFolder ? 'Files in this folder' : 'Files'}</h2><span>{filteredDocuments.length} {filteredDocuments.length === 1 ? 'file' : 'files'}</span></div>
            <div className="file-controls">
              <label className="sort-control"><ArrowUpDown size={14} /><span className="sr-only">Sort files</span><select value={sortBy} onChange={(event) => { setSortBy(event.target.value as typeof sortBy); setVisibleLimit(60) }} aria-label="Sort files"><option value="modified">Recently updated</option><option value="name-asc">Name Aâ€“Z</option><option value="name-desc">Name Zâ€“A</option><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="largest">Largest first</option><option value="smallest">Smallest first</option><option value="type">File type</option></select><ChevronDown size={13} /></label>
              <div className="view-toggle" role="group" aria-label="File layout">
                <button className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')} aria-label="List view" aria-pressed={viewMode === 'list'} title="List view"><List size={16} /></button>
                <button className={viewMode === 'grid' ? 'active' : ''} onClick={() => setViewMode('grid')} aria-label="Grid view" aria-pressed={viewMode === 'grid'} title="Grid view"><LayoutGrid size={16} /></button>
              </div>
              <div className="cloud-filter-chips">
                <button type="button" className={`cloud-filter-chip ${localPinFilter === true ? 'active' : ''}`} onClick={() => setLocalPinFilter(localPinFilter === true ? null : true)} aria-pressed={localPinFilter === true} title="Pinned only"><Pin size={13} /></button>
                {[...localTagFilter].map((tag) => (
                  <button key={tag} type="button" className="cloud-filter-chip active" onClick={() => { const next = new Set(localTagFilter); next.delete(tag); setLocalTagFilter(next) }}>{tag}<span className="cloud-filter-chip-remove" onClick={(event) => { event.stopPropagation(); const next = new Set(localTagFilter); next.delete(tag); setLocalTagFilter(next) }}>Ã—</span></button>
                ))}
                {localStarredFilter === true && <button type="button" className="cloud-filter-chip active" onClick={() => setLocalStarredFilter(null)}>Starred<span className="cloud-filter-chip-remove" onClick={(event) => { event.stopPropagation(); setLocalStarredFilter(null) }}>Ã—</span></button>}
                {localStarredFilter === false && <button type="button" className="cloud-filter-chip active" onClick={() => setLocalStarredFilter(false)}>Not starred<span className="cloud-filter-chip-remove" onClick={(event) => { event.stopPropagation(); setLocalStarredFilter(null) }}>Ã—</span></button>}
                <button type="button" className="button-secondary cloud-clear-tags-local" onClick={() => { setLocalTagFilter(new Set()); setLocalPinFilter(null); setLocalStarredFilter(null); setLocalExpiryFilter(null) }}>Clear filters</button>
                <div className="local-expiry-filters" style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap' }}>
                  {([
                    ['expired', 'Expired'],
                    ['today', 'Today'],
                    ['week', '≤7 days'],
                    ['month', '≤30 days'],
                    ['has', 'Has expiry'],
                    ['none', 'No expiry'],
                  ] as const).map(([value, label]) => (
                    <button key={value} type="button" className={`cloud-filter-chip ${localExpiryFilter === value ? 'active' : ''}`} onClick={() => setLocalExpiryFilter(localExpiryFilter === value ? null : value)} aria-pressed={localExpiryFilter === value}>{label}</button>
                  ))}
                </div>
                <button type="button" className="button-secondary" onClick={() => setShowReminderPanel((open) => !open)} title="Document expiry reminders">Reminders{dueReminders.length > 0 ? ` (${dueReminders.length})` : ''}</button>
                <div className="local-save-search">
                  <input className="dialog-input" value={localSearchNameDraft} onChange={(event) => setLocalSearchNameDraft(event.target.value)} placeholder="Save search asâ€¦" maxLength={120} />
                  <button type="button" className="button-secondary" onClick={() => void saveLocalSearch()} disabled={!localSearchNameDraft.trim()}>Save</button>
                </div>
              </div>
            </div>
          </div>
          {selectedIds.size > 0 && activeSection !== 'Trash' && <div className="selection-bar"><span><Check size={15} />{selectedIds.size} selected</span>
            <div className="bulk-tag"><input className="dialog-input" value={bulkTagDraft} onChange={(event) => setBulkTagDraft(event.target.value)} placeholder="Tag" maxLength={32} /><button type="button" className="button-secondary" onClick={() => void bulkAddTag()} disabled={!bulkTagDraft.trim()}>Add tag</button><button type="button" className="button-secondary" onClick={() => void bulkRemoveTag(bulkTagDraft)} disabled={!bulkTagDraft.trim()}>Remove tag</button></div>
            <button type="button" className="button-secondary" onClick={() => void bulkPin(true)}><Pin size={14} />Pin</button>
            <button type="button" className="button-secondary" onClick={() => void bulkPin(false)}><Pin size={14} />Unpin</button>
            <button type="button" className="button-secondary" onClick={() => void bulkFavorite(true)}><Star size={14} />Favorite</button>
            <button type="button" className="button-secondary" onClick={() => void bulkFavorite(false)}><Star size={14} />Unfavorite</button>
            <button className="button-secondary" onClick={() => void trashSelected()}><Trash2 size={15} />Move to trash</button><button className="selection-clear" onClick={() => setSelectedIds(new Set())}>Clear selection</button></div>}
          {pagedDocuments.length > 0 ? viewMode === 'list' ? <div className={`file-table ${activeSection === 'Trash' ? 'trash-table' : ''}`}>
            <div className="file-table-head"><span>NAME</span><span>SIZE</span><span>LAST UPDATED</span><span className="sr-only">ACTIONS</span></div>
            {pagedDocuments.map((file) => <article onContextMenu={(event) => { event.preventDefault(); setActionItemId(file.id) }} className={`file-row ${selectedIds.has(file.id) ? 'selected' : ''} ${activeSection === 'Trash' ? 'no-select' : ''}`} key={file.id}>
              {activeSection !== 'Trash' && <label className="select-control"><input type="checkbox" checked={selectedIds.has(file.id)} onChange={() => toggleSelection(file.id)} aria-label={`Select ${file.name}`} /><span /></label>}
              <div className="file-main"><FileTypeIcon name={file.name} type={file.type} /><div className="file-name-block"><button className="file-name file-open" onClick={() => void openPreview(file.id)} title={`Preview ${file.name}`}>{file.name}</button><span>{file.type || 'Encrypted file'}</span>{file.pinned && <span className="tag-chip tag-chip--pin" title="Pinned">ðŸ“Œ</span>}{(file.tags ?? []).map((tag) => <span key={tag} className="tag-chip">{tag}</span>)}<span>{file.expiryDate ? <span className="tag-chip" style={{ color: getExpiryStatus(file.expiryDate) === 'expired' ? '#f87171' : getExpiryStatus(file.expiryDate) === 'today' ? '#fbbf24' : '#3b82f6' }}>{getExpiryLabel(getExpiryStatus(file.expiryDate), daysUntilExpiry(file.expiryDate))}</span> : null}</span></div>
                <button type="button" className="file-preview-action" onClick={() => void openPreview(file.id)} aria-label={`Preview ${file.name}`} title={`Preview ${file.name}`}><Eye size={16} /></button>
              </div>
              <div className="file-meta">{file.size}</div><div className="file-meta">{Number.isNaN(Date.parse(file.modified)) ? file.modified : new Date(file.modified).toLocaleDateString()}</div>
              <button className="item-more" aria-label={`Actions for ${file.name}`} title={`Actions for ${file.name}`} onClick={() => setActionItemId(file.id)}><MoreHorizontal size={18} /></button>
            </article>)}
          </div> : <div className="file-grid">
            {pagedDocuments.map((file) => <article onContextMenu={(event) => { event.preventDefault(); setActionItemId(file.id) }} className={`file-card ${selectedIds.has(file.id) ? 'selected' : ''}`} key={file.id}>
              {activeSection !== 'Trash' && <label className="select-control card-select"><input type="checkbox" checked={selectedIds.has(file.id)} onChange={() => toggleSelection(file.id)} aria-label={`Select ${file.name}`} /><span /></label>}
              <FileTypeIcon name={file.name} type={file.type} /><button className="file-name file-open card-file-name" onClick={() => void openPreview(file.id)} title={`Preview ${file.name}`}>{file.name}</button>{file.pinned && <span className="tag-chip tag-chip--pin" title="Pinned">ðŸ“Œ</span>}{(file.tags ?? []).map((tag) => <span key={tag} className="tag-chip">{tag}</span>)}<span>{file.expiryDate ? <span className="tag-chip" style={{ color: getExpiryStatus(file.expiryDate) === 'expired' ? '#f87171' : getExpiryStatus(file.expiryDate) === 'today' ? '#fbbf24' : '#3b82f6' }}>{getExpiryLabel(getExpiryStatus(file.expiryDate), daysUntilExpiry(file.expiryDate))}</span> : null}</span>
              <div className="card-file-meta"><span>{file.size}</span><span>{Number.isNaN(Date.parse(file.modified)) ? file.modified : formatDate(file.modified)}</span></div>
              <button type="button" className="file-preview-action card-preview" onClick={() => void openPreview(file.id)} aria-label={`Preview ${file.name}`} title={`Preview ${file.name}`}><Eye size={16} /></button>
              <button className="item-more card-more" aria-label={`Actions for ${file.name}`} title={`Actions for ${file.name}`} onClick={() => setActionItemId(file.id)}><MoreHorizontal size={18} /></button>
            </article>)}
          </div> : <div className="empty-state">
            <span className="empty-state-icon">{searchQuery ? <Search size={20} /> : activeSection === 'Trash' ? <Trash2 size={20} /> : activeSection === 'Starred' ? <Star size={20} /> : <FileText size={20} />}</span>
            <strong>{searchQuery ? 'No matching files' : activeSection === 'Trash' ? 'Trash is empty' : activeSection === 'Starred' ? 'Nothing starred yet' : activeSection === 'Overview' ? 'No files yet' : 'This folder is empty'}</strong>
            <span>{searchQuery ? 'Try another search.' : activeSection === 'Trash' ? 'Deleted files will appear here.' : activeSection === 'Starred' ? 'Star a file from its actions to find it quickly.' : activeSection === 'Overview' ? 'Your uploaded files will appear here.' : 'Upload a file to add it to this location.'}</span>
            {!searchQuery && activeSection !== 'Trash' && activeSection !== 'Starred' && <button className="text-button" onClick={openFilePicker}><Upload size={15} />Upload a file</button>}
          </div>}
          {filteredDocuments.length > pagedDocuments.length && <button className="load-more" onClick={() => setVisibleLimit((limit) => limit + 60)}>Show more files <ChevronDown size={15} /></button>}
        </section>}

        {localSavedSearches.length > 0 && (
          <section className="content-section" aria-labelledby="saved-searches-heading">
            <div className="section-heading">
              <h2 id="saved-searches-heading">Saved searches</h2>
              <span>{localSavedSearches.length} saved</span>
            </div>
            <div className="file-list">
              {localSavedSearches.map((search) => {
                const editing = localEditingSearchId === search.id
                return (
                  <article key={search.id} className="file-row">
                    {editing ? (
                      <>
                        <input
                          className="dialog-input"
                          value={localEditNameDraft}
                          onChange={(event) => setLocalEditNameDraft(event.target.value)}
                          maxLength={120}
                          autoFocus
                        />
                        <div className="dialog-actions" style={{ display: 'inline-flex', gap: 0.5, marginTop: 0.25 }}>
                          <button type="button" className="button-secondary" onClick={() => { setLocalEditingSearchId(null); setLocalEditNameDraft(search.name) }}>Cancel</button>
                          <button type="button" className="button-primary" onClick={() => void renameLocalSearch(search.id, localEditNameDraft)}>Save</button>
                        </div>
                      </>
                    ) : (
                      <>
                        <button className="file-name file-open" onClick={() => void openLocalSearch(search)} title={`Open "${search.name}"`}>{search.name}</button>
                        <span className="file-meta">{search.query ? `query: "${search.query}"` : 'all items'}</span>
                        <button className="item-more" aria-label={`Actions for saved search ${search.name}`} onClick={() => setLocalEditingSearchId(search.id)}><Pencil size={16} /></button>
                        <button className="item-more danger-action" aria-label={`Delete saved search ${search.name}`} onClick={() => { setLocalEditingSearchId(null); void deleteLocalSearch(search.id) }}><Trash2 size={16} /></button>
                      </>
                    )}
                  </article>
                )
              })}
            </div>
          </section>
        )}
          </>
        )}
      </section>

      <nav className="mobile-menu" aria-label="Mobile navigation">
        {[navItems[0], navItems[1], navItems[3]].map((item) => (
          <button key={item.name} className={activeSection === item.name ? 'active' : ''} onClick={() => navigate(item.name)} aria-label={item.name} aria-current={activeSection === item.name ? 'page' : undefined}>
            <item.icon size={19} /><span>{item.name === 'All Files' ? 'Files' : item.name}</span>
          </button>
        ))}
        {!['Settings', 'Trash', 'Folders'].includes(activeSection) && <button className="mobile-upload" onClick={openFilePicker} disabled={saving}><Upload size={18} /><span>Upload</span></button>}
        <button className={showMobileMore || !['Overview', 'All Files', 'Starred'].includes(activeSection) ? 'active' : ''} onClick={() => setShowMobileMore(true)} aria-label="More sections"><MoreHorizontal size={19} /><span>More</span></button>
      </nav>

      {showCreateFolder && (
        <Modal labelledBy="create-folder-title" onClose={() => setShowCreateFolder(false)}>
          <form onSubmit={createFolder}>
            <h2 id="create-folder-title">Create a folder</h2>
            <p className="dialog-copy">{activeFolderId ? `This folder will be created inside ${currentFolder?.name ?? 'the current folder'}.` : 'Give this folder a name. You can move it later.'}</p>
            <label className="field-label" htmlFor="folder-name">Folder name</label>
            <input id="folder-name" className="dialog-input" value={folderName} onChange={(event) => setFolderName(event.target.value)} autoFocus maxLength={120} required />
            <div className="dialog-actions"><button type="button" className="button-secondary" onClick={() => setShowCreateFolder(false)}>Cancel</button><button type="submit" className="button-primary"><FolderPlus size={15} />Create folder</button></div>
          </form>
        </Modal>
      )}
      {showChangePassword && (
        <Modal labelledBy="change-password-title" onClose={() => { if (!changingPassword) setShowChangePassword(false) }}>
          <form onSubmit={changeMasterPassword}>
            <h2 id="change-password-title">Change master password</h2>
            <p className="dialog-copy">Your files and metadata will be re-encrypted with a new key. A failed change leaves the original vault intact; recovery backups remain independent.</p>
            <label className="field-label" htmlFor="current-master-password">Current master password</label>
            <input id="current-master-password" className="dialog-input" type="password" autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore value={currentMasterPassword} onChange={(event) => setCurrentMasterPassword(event.target.value)} required />
            <label className="field-label dialog-label" htmlFor="new-master-password">New master password</label>
            <input id="new-master-password" className="dialog-input" type="password" autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore minLength={12} value={newMasterPassword} onChange={(event) => setNewMasterPassword(event.target.value)} required />
            <p className="password-hint"><KeyRound size={14} /> At least 12 characters.</p>
            <label className="field-label dialog-label" htmlFor="confirm-master-password">Confirm new password</label>
            <input id="confirm-master-password" className="dialog-input" type="password" autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore minLength={12} value={newMasterPasswordConfirm} onChange={(event) => setNewMasterPasswordConfirm(event.target.value)} required />
            {error && <p className="auth-error" role="alert">{error}</p>}
            <div className="dialog-actions"><button type="button" className="button-secondary" onClick={() => setShowChangePassword(false)} disabled={changingPassword}>Cancel</button><button type="submit" className="button-primary" disabled={changingPassword}>{changingPassword ? 'Re-encryptingâ€¦' : 'Change password'}</button></div>
          </form>
        </Modal>
      )}
      {showRecoveryKey && (
        <Modal labelledBy="recovery-title" className="recovery-dialog">
          <h2 id="recovery-title">Save your backup recovery key</h2>
          <p className="dialog-copy">This key is shown once. Keep it separate from the backup file. Anyone with both can read the backup; if you lose the key, this backup cannot be restored.</p>
          <code className="recovery-code">{recoveryCode}</code>
          <div className="dialog-actions">
            <button type="button" className="button-secondary" onClick={() => navigator.clipboard.writeText(recoveryCode).then(() => showToast('Recovery key copied')).catch(() => setError('Clipboard access was denied; copy the recovery key manually.'))}>Copy key</button>
            <button type="button" className="button-primary" onClick={() => { setShowRecoveryKey(false); setRecoveryCode('') }}>I saved it</button>
          </div>
        </Modal>
      )}
      {restoreDialog}
      {previewRequest && (
        <Modal labelledBy="file-preview-title" onClose={closePreview} className="preview-dialog">
          <PreviewDialog
            request={previewRequest}
            onClose={closePreview}
            onDownload={() => void downloadFile(previewRequest.id)}
            sessionHandle={previewSession}
          />
        </Modal>
      )}
      {actionItem && actionRecord && (
        <Modal labelledBy="item-actions-title" onClose={() => setActionItemId(null)} className="action-dialog">
          <div className="dialog-title-row"><div><div className="eyebrow">{actionRecord.kind === 'folder' ? 'FOLDER ACTIONS' : 'FILE ACTIONS'}</div><h2 id="item-actions-title">{actionItem.name}</h2></div><button className="dialog-close" onClick={() => setActionItemId(null)} aria-label="Close actions"><X size={18} /></button></div>
          <div className="action-list">
            {actionIsTrash ? <>
              {actionRecord.kind === 'file' && <button onClick={() => { setActionItemId(null); void openPreview(actionItem.id) }}><Eye size={17} /><span>Preview file</span></button>}
              <button onClick={() => { setActionItemId(null); void restoreFromTrash(actionItem.id) }}><RotateCcw size={17} /><span>Restore from trash</span></button>
              <button onClick={() => beginKeywords(actionItem.id)}><Tag size={17} /><span>Search keywords</span></button>
              <button className="danger-action" onClick={() => { setActionItemId(null); setDeleteTargetId(actionItem.id) }}><Trash2 size={17} /><span>Delete permanently</span></button>
            </> : <>
              {actionRecord.kind === 'file' && <button onClick={() => { setActionItemId(null); void openPreview(actionItem.id) }}><Eye size={17} /><span>Preview file</span></button>}
              {actionRecord.kind === 'file' && <button onClick={() => { setActionItemId(null); void downloadFile(actionItem.id) }}><Download size={17} /><span>Download file</span></button>}
              {actionRecord.kind === 'folder' && <button onClick={() => { setActionItemId(null); void downloadFolderZip(actionItem.id) }}><Archive size={17} /><span>Download folder as ZIP</span></button>}
              {actionRecord.kind === 'file' && <button onClick={() => { setActionItemId(null); void toggleStar(actionItem.id) }}><Star size={17} /><span>{'starred' in actionItem && actionItem.starred ? 'Remove from starred' : 'Add to starred'}</span></button>}
              {actionRecord.kind === 'file' && (
                <div className="tag-management">
                  <strong style={{ fontSize: '0.75rem', color: '#94a3b8' }}>Tags</strong>
                  {(actionItem.tags ?? []).map((tag) => (
                    <span key={tag} className="tag-chip" onClick={() => { void toggleLocalTag(actionItem.id, tag) }} style={{ cursor: 'pointer' }}>{tag} Ã—</span>
                  ))}
                  <input className="dialog-input tag-input" value={localTagDraft} onChange={(event) => setLocalTagDraft(event.target.value)} placeholder="Add tag" onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void addLocalTagToItem(actionItem.id) } }} maxLength={32} />
                  <button type="button" className="button-secondary" onClick={() => void addLocalTagToItem(actionItem.id)} disabled={!localTagDraft.trim()}>Add tag</button>
                </div>
              )}
              {actionRecord.kind === 'file' && (
                <div style={{ padding: '0.5rem 0', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <strong style={{ fontSize: '0.75rem', color: '#94a3b8' }}>Expiry date</strong>
                  <input type="date" className="dialog-input" value={('expiryDate' in actionItem && actionItem.expiryDate) ? actionItem.expiryDate : ''} onChange={(event) => void updateExpiry(actionItem.id, event.target.value || null)} />
                  <small style={{ color: '#94a3b8', fontSize: '0.7rem' }}>{'expiryDate' in actionItem && actionItem.expiryDate ? 'Expires ' + actionItem.expiryDate : 'No expiry set'}</small>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.75rem', color: '#94a3b8' }}>
                    <input type="checkbox" checked={!('reminderEnabled' in actionItem) || actionItem.reminderEnabled !== false} onChange={(event) => void updateExpiry(actionItem.id, ('expiryDate' in actionItem && actionItem.expiryDate) ? actionItem.expiryDate : null, event.target.checked, undefined)} />
                    Enable reminders
                  </label>
                  <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap' }}>
                    {[30, 15, 7, 1].map((day) => {
                      const currentDays = ('reminderDays' in actionItem && Array.isArray(actionItem.reminderDays)) ? actionItem.reminderDays : [30, 15, 7, 1]
                      const active = currentDays.includes(day)
                      return (
                        <button key={day} type="button" className={`tag-chip ${active ? 'active' : ''}`} aria-pressed={active} style={{ cursor: 'pointer', opacity: active ? 1 : 0.5 }} onClick={() => {
                          const next = active ? currentDays.filter((entry) => entry !== day) : [...currentDays, day].sort((a, b) => b - a)
                          void updateExpiry(actionItem.id, ('expiryDate' in actionItem && actionItem.expiryDate) ? actionItem.expiryDate : null, undefined, next)
                        }}>{day}d</button>
                      )
                    })}
                  </div>
                  <small style={{ color: '#94a3b8', fontSize: '0.68rem' }}>Reminders appear while the vault is unlocked.</small>
                </div>
              )}
              {actionRecord.kind === 'file' && <button onClick={() => { setActionItemId(null); void togglePin(actionItem.id) }}><Pin size={17} /><span>{'pinned' in actionItem && actionItem.pinned ? 'Unpin' : 'Pin'}</span></button>}
              <button onClick={() => beginMove(actionItem.id)}><FolderOpen size={17} /><span>Move to folder</span></button>
              <button onClick={() => beginKeywords(actionItem.id)}><Tag size={17} /><span>Search keywords</span></button>
              {actionRecord.kind === 'file' && <button className="danger-action" onClick={() => { setActionItemId(null); void moveToTrash(actionItem.id) }}><Trash2 size={17} /><span>Move to trash</span></button>}
              <button onClick={() => { setActionItemId(null); void beginRename(actionItem.id) }}><FileText size={17} /><span>Rename</span></button>
            </>}
          </div>
        </Modal>
      )}
      {renameTargetId && (
        <Modal labelledBy="rename-title" onClose={() => setRenameTargetId(null)}>
          <form onSubmit={renameItem}>
            <h2 id="rename-title">Rename item</h2>
            <p className="dialog-copy">The name is encrypted as part of this itemâ€™s metadata.</p>
            <label className="field-label" htmlFor="rename-value">Name</label>
            <input id="rename-value" className="dialog-input" value={renameValue} onChange={(event) => setRenameValue(event.target.value)} maxLength={240} autoFocus required />
            <div className="dialog-actions"><button type="button" className="button-secondary" onClick={() => setRenameTargetId(null)}>Cancel</button><button type="submit" className="button-primary">Save name</button></div>
          </form>
        </Modal>
      )}
      {moveTargetId && (
        <Modal labelledBy="move-title" onClose={() => setMoveTargetId(null)}>
          <form onSubmit={moveItem}>
            <h2 id="move-title">Move item</h2>
            <p className="dialog-copy">Choose the destination folder. Folder relationships are encrypted with the item metadata.</p>
            <label className="field-label" htmlFor="move-folder">Destination</label>
            <select id="move-folder" className="dialog-input" value={moveFolderId} onChange={(event) => setMoveFolderId(event.target.value)}>
              <option value="">All files (root)</option>
              {moveableFolders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <div className="dialog-actions"><button type="button" className="button-secondary" onClick={() => setMoveTargetId(null)}>Cancel</button><button type="submit" className="button-primary"><FolderOpen size={15} />Move item</button></div>
          </form>
        </Modal>
      )}
      {deleteTargetId && (
        <Modal labelledBy="delete-title" onClose={() => setDeleteTargetId(null)}>
          <div className="destructive-dialog">
            <span className="destructive-icon"><Trash2 size={20} /></span>
            <h2 id="delete-title">Delete this file permanently?</h2>
            <p className="dialog-copy">This removes the encrypted file and its chunks from this browser. This action cannot be undone.</p>
            <div className="dialog-actions"><button className="button-secondary" onClick={() => setDeleteTargetId(null)}>Cancel</button><button className="button-danger" onClick={() => void permanentlyDelete(deleteTargetId)}>Delete permanently</button></div>
          </div>
        </Modal>
      )}
      {showMobileMore && (
        <Modal labelledBy="mobile-more-title" onClose={() => setShowMobileMore(false)} className="action-dialog mobile-more-dialog">
          <div className="dialog-title-row"><h2 id="mobile-more-title">More sections</h2><button className="dialog-close" onClick={() => setShowMobileMore(false)} aria-label="Close navigation"><X size={18} /></button></div>
          <div className="action-list">
            {[navItems[2], navItems[4], secondaryNavItems[0], secondaryNavItems[1], secondaryNavItems[2]].map((item) => <button key={item.name} onClick={() => navigate(item.name)}><item.icon size={17} /><span>{item.name}</span></button>)}
          </div>
        </Modal>
      )}
      {keywordTarget && (
        <KeywordDialog
          itemName={keywordTarget.name}
          initialKeywords={normalizeCustomKeywords(keywordTarget.keywords)}
          onSave={(keywords) => saveLocalKeywords(keywordTarget.id, keywords)}
          onClose={() => setKeywordTargetId(null)}
        />
      )}
      {showAvatarEditor && avatarFile && (
        <AvatarEditor
          file={avatarFile}
          onSave={(blob) => saveAvatarFromBlob(blob)}
          onClose={() => { setShowAvatarEditor(false); setAvatarFile(null) }}
        />
      )}
      {(showReminderPanel || dueReminders.length > 0) && (
        <div className="reminder-panel" role="region" aria-label="Document expiry reminders" style={{ position: 'fixed', bottom: '1rem', right: '1rem', width: 340, maxHeight: '60vh', overflowY: 'auto', background: '#111827', border: '1px solid #374151', borderRadius: 12, padding: '0.75rem', zIndex: 60, color: '#e5e7eb', boxShadow: '0 10px 30px rgba(0,0,0,0.4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
            <strong style={{ fontSize: '0.85rem' }}>Expiry reminders</strong>
            <button type="button" className="button-secondary" onClick={() => setShowReminderPanel(false)} aria-label="Close reminders">×</button>
          </div>
          {notificationPermission !== 'granted' && (
            <div style={{ marginBottom: '0.5rem' }}>
              <small style={{ display: 'block', color: '#9ca3af', fontSize: '0.7rem' }}>
                {notificationPermission === 'denied'
                  ? 'Browser notifications are blocked. Reminders appear here while the vault is unlocked.'
                  : 'Browser notifications are off. Reminders appear here while the vault is unlocked.'}
              </small>
              {notificationPermission !== 'unsupported' && notificationPermission !== 'denied' && (
                <button type="button" className="button-secondary" onClick={() => void enableBrowserNotifications()} style={{ marginTop: '0.25rem' }}>Enable browser notifications</button>
              )}
            </div>
          )}
          {dueReminders.length === 0 ? (
            <small style={{ color: '#9ca3af', fontSize: '0.72rem' }}>No due reminders right now.</small>
          ) : (
            <>
              {dueReminders.map((reminder) => (
                <div key={`${reminder.id}-${reminder.daysRemaining}`} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.35rem 0', borderTop: '1px solid #1f2937' }}>
                  <span style={{ flex: 1, fontSize: '0.78rem' }}>{reminder.name} — {reminder.label} ({reminder.expiryDate})</span>
                  <button type="button" className="button-secondary" onClick={() => { setShowReminderPanel(false); void openPreview(reminder.id) }}>Open</button>
                  <button type="button" className="button-secondary" onClick={() => dismissReminder(reminder.id, reminder.daysRemaining)}>Dismiss</button>
                </div>
              ))}
              <button type="button" className="button-secondary" onClick={dismissAllReminders} style={{ marginTop: '0.4rem' }}>Dismiss all</button>
            </>
          )}
        </div>
      )}
      {toast && (
        <div className="toast" role="status" aria-live="polite">
          <Check size={16} /><span>{toast.message}</span>
          {toast.undoId && <button onClick={() => { const id = toast.undoId; if (id) void restoreFromTrash(id); setToast(null) }}>{toast.action}</button>}
        </div>
      )}
    </main>
  )
}

export default App

