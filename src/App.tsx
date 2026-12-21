import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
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
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileText,
  FileVideo,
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
  RotateCcw,
  Search,
  Settings,
  Shield,
  Star,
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
import { CloudVault } from './components/CloudVault'

interface WritableFile {
  write(chunk: ArrayBuffer): Promise<void>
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
  parentId?: string
  type?: string
}

interface VaultFolder {
  id: string
  name: string
  parentId?: string
}

interface FilePreview {
  id: string
  name: string
  type: string
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'unsupported'
  url?: string
  text?: string
  size: string
  loading: boolean
  error?: string
}

function metadataForDocument(
  document: VaultDocument,
  trashed: boolean,
  overrides: Partial<Pick<VaultDocument, 'name' | 'parentId' | 'starred' | 'modified'>> = {},
) {
  return {
    name: overrides.name ?? document.name,
    bytes: document.bytes,
    starred: overrides.starred ?? document.starred,
    trashed,
    modified: overrides.modified ?? document.modified,
    type: document.type,
    parentId: 'parentId' in overrides ? overrides.parentId : document.parentId,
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
  { name: 'Settings' as Section, icon: Settings },
]

interface ModalProps {
  children: ReactNode
  labelledBy: string
  onClose?: () => void
  className?: string
}

function Modal({ children, labelledBy, onClose, className = '' }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)

  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const dialog = dialogRef.current
    const firstFocusable = dialog?.querySelector<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
    )
    ;(firstFocusable ?? dialog)?.focus()

    function trapFocus(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        closeRef.current?.()
        return
      }
      if (event.key !== 'Tab' || !dialog) return
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
      ))
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
      } else if (event.shiftKey && document.activeElement === focusable[0]) {
        event.preventDefault()
        focusable[focusable.length - 1].focus()
      } else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) {
        event.preventDefault()
        focusable[0].focus()
      }
    }

    document.addEventListener('keydown', trapFocus)
    return () => {
      document.removeEventListener('keydown', trapFocus)
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [])

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeRef.current?.()
      }}
    >
      <div
        ref={dialogRef}
        className={`folder-dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  )
}

function FileTypeIcon({ name, type }: { name: string; type?: string }) {
  const extension = name.split('.').pop()?.toLowerCase()
  const Icon = type?.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'svg', 'webp'].includes(extension ?? '')
    ? FileImage
    : type?.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv'].includes(extension ?? '')
      ? FileVideo
      : type?.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'ogg'].includes(extension ?? '')
        ? FileAudio
        : ['zip', 'rar', '7z', 'gz', 'tar'].includes(extension ?? '')
          ? FileArchive
          : ['js', 'ts', 'tsx', 'jsx', 'json', 'py', 'html', 'css'].includes(extension ?? '')
            ? FileCode2
            : ['pdf', 'doc', 'docx', 'txt', 'rtf', 'md'].includes(extension ?? '')
              ? FileText
              : File

  return (
    <span className="file-icon" aria-hidden="true">
      <Icon size={19} strokeWidth={1.8} />
    </span>
  )
}

function App() {
  const [cloudMode, setCloudMode] = useState(false)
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
  const [activeSection, setActiveSection] = useState<Section>('Overview')
  const [searchQuery, setSearchQuery] = useState('')
  const [folders, setFolders] = useState<VaultFolder[]>([])
  const [documents, setDocuments] = useState<VaultDocument[]>([])
  const [trashedDocuments, setTrashedDocuments] = useState<VaultDocument[]>([])
  const [showCreateFolder, setShowCreateFolder] = useState(false)
  const [folderName, setFolderName] = useState('')
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list')
  const [sortBy, setSortBy] = useState<'modified' | 'name' | 'size'>('modified')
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
  const backupInputRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<FilePreview | null>(null)
  const previewUrlRef = useRef<string | null>(null)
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
  }, [])

  function navigate(section: Section) {
    setActiveSection(section)
    setActiveFolderId(null)
    setSelectedIds(new Set())
    setVisibleLimit(60)
    setShowMobileMore(false)
  }

  function lockVault(broadcast = true) {
    vaultSessionRef.current += 1
    if (broadcast) lockChannelRef.current?.postMessage({ type: 'lock' })
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
    setPreview(null)
    setVaultKey(null)
    setVaultFingerprint('')
    setLocked(true)
    setDocuments([])
    setTrashedDocuments([])
    setFolders([])
    setRecords([])
    setSearchQuery('')
    setActiveFolderId(null)
    setSelectedIds(new Set())
    setActionItemId(null)
    setRenameTargetId(null)
    setMoveTargetId(null)
    setDeleteTargetId(null)
    setToast(null)
    setPassword('')
    setConfirmPassword('')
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
  }, [])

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
  }, [locked, vaultKey, securitySettings])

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
          trashed?: boolean
          modified?: string
          parentId?: string
          folderId?: string
          type?: string
        }>(key, record)
        if (record.kind === 'file') {
          const item = {
            id: record.id,
            name: metadata.name,
            bytes: metadata.bytes ?? 0,
            size: formatBytes(metadata.bytes ?? 0),
            modified: metadata.modified ?? 'Saved',
            starred: Boolean(metadata.starred),
            parentId: metadata.parentId ?? metadata.folderId,
            type: metadata.type,
          }
          if (metadata.trashed) restoredTrash.push(item)
          else restoredDocuments.push(item)
        } else {
          restoredFolders.push({
            id: record.id,
            name: metadata.name,
            parentId: metadata.parentId ?? metadata.folderId,
          })
        }
      }

      if (session !== vaultSessionRef.current) return
      setRecords(stored)
      setDocuments(restoredDocuments)
      setTrashedDocuments(restoredTrash)
      setFolders(restoredFolders)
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

  function formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
    return `${(bytes / 1024 ** unitIndex).toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`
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
      : { name, parentId: folder?.parentId }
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
      : { name: folder?.name ?? '', parentId }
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

  function previewKind(name: string, type?: string): FilePreview['kind'] {
    const extension = name.split('.').pop()?.toLowerCase() ?? ''
    if (type?.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'heic', 'heif'].includes(extension)) return 'image'
    if (type?.startsWith('video/') || ['mp4', 'webm', 'ogv', 'mov', 'm4v'].includes(extension)) return 'video'
    if (type?.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].includes(extension)) return 'audio'
    if (type === 'application/pdf' || extension === 'pdf') return 'pdf'
    if (
      type?.startsWith('text/')
      || type === 'application/json'
      || type === 'application/xml'
      || type === 'application/javascript'
      || ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'css', 'js', 'jsx', 'ts', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'cs', 'go', 'rs', 'php', 'rb', 'sh', 'yaml', 'yml', 'log', 'sql'].includes(extension)
    ) return 'text'
    return 'unsupported'
  }

  function closePreview() {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
    setPreview(null)
  }

  async function openPreview(id: string) {
    if (!vaultKey) return
    const session = vaultSessionRef.current
    const record = records.find((item) => item.id === id && item.kind === 'file')
    if (!record) return
    try {
      const metadata = await decryptRecordMetadata<{ name: string; bytes?: number; type?: string }>(vaultKey, record)
      if (session !== vaultSessionRef.current) return
      const kind = previewKind(metadata.name, metadata.type)
      setPreview({
        id,
        name: metadata.name,
        type: metadata.type || 'application/octet-stream',
        kind,
        size: formatBytes(metadata.bytes ?? record.dataLength ?? 0),
        loading: kind !== 'unsupported',
      })
      if (kind === 'unsupported') return

      const plaintext = await decryptRecordData(vaultKey, record)
      if (session !== vaultSessionRef.current) return
      const bytes = new Uint8Array(plaintext)
      const extension = metadata.name.split('.').pop()?.toLowerCase() ?? ''
      const mimeType = metadata.type || (extension === 'pdf' ? 'application/pdf' : kind === 'text' ? 'text/plain' : 'application/octet-stream')
      if (kind === 'text') {
        if (bytes.byteLength > 5 * 1024 * 1024) {
          setPreview((current) => current?.id === id ? { ...current, kind: 'unsupported', loading: false, error: 'This text file is larger than the 5 MB preview limit.' } : current)
          return
        }
        setPreview((current) => current?.id === id ? { ...current, text: new TextDecoder().decode(bytes), loading: false } : current)
        return
      }
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
      const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
      previewUrlRef.current = url
      setPreview((current) => current?.id === id ? { ...current, url, loading: false } : current)
    } catch (cause) {
      if (session === vaultSessionRef.current) {
        setPreview((current) => current?.id === id ? {
          ...current,
          loading: false,
          error: cause instanceof Error ? cause.message : 'Could not decrypt this file for preview.',
        } : current)
      }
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
      lockChannelRef.current?.postMessage({ type: 'lock' })
      setVaultKey(key)
      setVaultFingerprint(fingerprint)
      setVaultInitialized(true)
      setRecords(nextRecords)
      setDocuments(nextDocuments)
      setTrashedDocuments(nextTrash)
      setFolders(nextFolders)
      setLocked(false)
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
  const folderQuery = searchQuery.trim().toLowerCase()
  const displayedFolders = folders
    .filter((folder) =>
      (activeSection === 'Overview' || activeSection === 'Folders' || activeSection === 'All Files')
      && folder.parentId === folderParentId
      && folder.name.toLowerCase().includes(folderQuery),
    )
    .sort((left, right) => left.name.localeCompare(right.name))
  let sourceDocuments = activeSection === 'Trash'
    ? trashedDocuments
    : activeSection === 'Starred'
      ? documents.filter((document) => document.starred)
      : activeSection === 'Folders'
        ? []
        : activeSection === 'All Files'
          ? documents.filter((document) => document.parentId === folderParentId)
          : documents
  sourceDocuments = sourceDocuments.filter((document) =>
    document.name.toLowerCase().includes(folderQuery),
  )
  const sortedDocuments = [...sourceDocuments].sort((left, right) => {
    if (sortBy === 'name') return left.name.localeCompare(right.name)
    if (sortBy === 'size') return right.bytes - left.bytes
    return Date.parse(right.modified) - Date.parse(left.modified)
  })
  const filteredDocuments = activeSection === 'Overview' ? sortedDocuments.slice(0, 6) : sortedDocuments
  const pagedDocuments = filteredDocuments.slice(0, visibleLimit)
  const storageUsed = documents.concat(trashedDocuments)
    .reduce((sum, document) => sum + document.bytes, 0)
  const starredCount = documents.filter((document) => document.starred).length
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
  const restoreDialog = showRestore && backupFile ? (
    <Modal labelledBy="restore-title" onClose={() => {
      setShowRestore(false)
      setBackupFile(null)
      setConfirmRestoreReplacement(false)
    }}>
      <form onSubmit={restoreBackup}>
        <h2 id="restore-title">Restore encrypted backup</h2>
        <p className="dialog-copy">
          The recovery key decrypts this backup in your browser. You’ll choose a new master password.
          {vaultInitialized ? ' Restoring replaces the vault currently stored in this browser.' : ''}
        </p>
        <label className="field-label" htmlFor="recovery-code">Recovery key</label>
        <input id="recovery-code" className="dialog-input" value={restoreCode} onChange={(event) => setRestoreCode(event.target.value)} autoComplete="off" spellCheck={false} required />
        <label className="field-label dialog-label" htmlFor="restore-password">New master password</label>
        <input id="restore-password" className="dialog-input" type="password" value={restorePassword} onChange={(event) => setRestorePassword(event.target.value)} autoComplete="new-password" minLength={12} required />
        <label className="field-label dialog-label" htmlFor="restore-password-confirm">Confirm new password</label>
        <input id="restore-password-confirm" className="dialog-input" type="password" value={restorePasswordConfirm} onChange={(event) => setRestorePasswordConfirm(event.target.value)} autoComplete="new-password" minLength={12} required />
        {vaultInitialized && <label className="confirm-replacement"><input type="checkbox" checked={confirmRestoreReplacement} onChange={(event) => setConfirmRestoreReplacement(event.target.checked)} /><span>I understand this will replace the current browser vault.</span></label>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button-secondary" onClick={() => { setShowRestore(false); setBackupFile(null); setConfirmRestoreReplacement(false) }}>Cancel</button>
          <button type="submit" className="button-primary" disabled={backupBusy}>{backupBusy ? 'Restoring securely…' : 'Restore vault'}</button>
        </div>
      </form>
    </Modal>
  ) : null

  if (cloudMode) return <CloudVault onBack={() => setCloudMode(false)} />

  if (locked) {
    return (
      <main className="auth-shell">
        <div className="auth-frame">
          <header className="auth-brand"><span className="brand-mark"><LockKeyhole size={20} /></span><span>Ashraful Vault</span></header>
          <section className="auth-card" aria-labelledby="auth-title">
            <div className="auth-card-heading">
              <span className="auth-kicker"><Shield size={14} /> PRIVATE BY DESIGN</span>
              <h1 id="auth-title">{vaultInitialized ? 'Welcome back' : 'Create your private vault'}</h1>
              <p className="subtitle">{vaultInitialized ? 'Unlock this browser’s encrypted vault to continue.' : 'Your files are encrypted on this device before they are saved.'}</p>
            </div>
            {error && <p className="error-banner" role="alert"><Info size={16} />{error}</p>}
            <form onSubmit={unlock}>
              <label className="field-label" htmlFor="vault-password">{vaultInitialized ? 'Master password' : 'Create a master password'}</label>
              <div className="password-wrap">
                <input id="vault-password" type={passwordVisible ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={vaultInitialized ? 'current-password' : 'new-password'} autoFocus minLength={vaultInitialized ? undefined : 12} placeholder={vaultInitialized ? 'Enter your master password' : 'At least 12 characters'} required disabled={unlocking || vaultInitialized === null} />
                <button className="password-toggle" type="button" onClick={() => setPasswordVisible((visible) => !visible)} aria-label={passwordVisible ? 'Hide password' : 'Show password'} title={passwordVisible ? 'Hide password' : 'Show password'}>{passwordVisible ? <EyeOff size={17} /> : <Eye size={17} />}</button>
              </div>
              {!vaultInitialized && <>
                {password && (() => {
                  const score = [password.length >= 12, password.length >= 16, /[a-z]/.test(password) && /[A-Z]/.test(password), /[^a-zA-Z]/.test(password)].filter(Boolean).length
                  return <div aria-live="polite"><div className="strength" aria-hidden="true">{[1, 2, 3, 4].map((n) => <i key={n} className={n <= score ? 'on' : ''} />)}</div><span className="strength-label">Strength estimate: {['Weak', 'Weak', 'Fair', 'Good', 'Strong'][score]}</span></div>
                })()}
                <label className="field-label confirm-label" htmlFor="confirm-password">Confirm master password</label>
                <input className="confirm-input" id="confirm-password" type={passwordVisible ? 'text' : 'password'} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" placeholder="Enter it again" minLength={12} required disabled={unlocking} />
                <p className="password-hint"><KeyRound size={14} /> Use at least 12 characters. Your password is not recoverable by us.</p>
              </>}
              <button className="primary-button" type="submit" disabled={unlocking || vaultInitialized === null}>
                {unlocking ? 'Unlocking encrypted vault…' : vaultInitialized === null ? 'Preparing secure storage…' : vaultInitialized ? 'Unlock vault' : 'Create encrypted vault'}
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
            <button className="secondary-button cloud-mode-button" type="button" onClick={() => setCloudMode(true)}><Cloud size={16} />Open cloud vault</button>
          </section>
          <p className="auth-footnote"><CloudOff size={14} /> Local vault · Cloud Vault is separate</p>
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
        <a className="sidebar-brand" href="#overview" onClick={(event) => {
          event.preventDefault()
          navigate('Overview')
        }}>
          <span className="vault-mark"><LockKeyhole size={18} /></span>
          <span className="brand-copy"><strong>Ashraful Vault</strong><small>PERSONAL VAULT</small></span>
        </a>
        <div className="sidebar-label">WORKSPACE</div>
        <nav className="nav-list" aria-label="Primary navigation">
          {navItems.map((item) => (
            <button
              key={item.name}
              className={`nav-item ${activeSection === item.name ? 'active' : ''}`}
              onClick={() => navigate(item.name)}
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
          <span className="profile-avatar"><LockKeyhole size={16} /></span>
          <span className="profile-copy"><strong>Personal vault</strong><small>Private to this browser</small></span>
          <button className="profile-lock" onClick={() => lockVault()} aria-label="Lock vault" title="Lock vault"><LockKeyhole size={16} /></button>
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
          <div className="mobile-brand"><span className="vault-mark"><LockKeyhole size={17} /></span><strong>Ashraful Vault</strong></div>
          <label className="search">
            <Search size={17} aria-hidden="true" />
            <input aria-label="Search files and folders" placeholder="Search files and folders" value={searchQuery} onChange={(event) => { setSearchQuery(event.target.value); setVisibleLimit(60) }} />
            {searchQuery && <button className="search-clear" onClick={() => { setSearchQuery(''); setVisibleLimit(60) }} aria-label="Clear search"><X size={15} /></button>}
          </label>
          <span className="local-status"><span className="status-dot" /> Local &amp; encrypted</span>
          <button className="button-secondary cloud-mode-button" onClick={() => setCloudMode(true)}><Cloud size={15} />Cloud vault</button>
          <button className="icon-button lock-button" aria-label="Lock vault" title="Lock vault" onClick={() => lockVault()}><LockKeyhole size={17} /></button>
        </header>
        <div className="local-notice"><CloudOff size={15} /><span>Encrypted on this device</span><i />No cloud sync configured</div>
        {error && <div className="error-banner" role="alert"><Info size={16} />{error}</div>}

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
                  <p className="settings-note">There is no sign-in service or cross-device synchronization configured. Your encrypted records remain in this browser’s storage.</p>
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
                  <div className="settings-actions"><button className="button-primary" onClick={() => void exportBackup()} disabled={backupBusy}><Archive size={16} />{backupBusy ? 'Preparing backup…' : 'Export encrypted backup'}</button><button className="button-secondary" onClick={() => backupInputRef.current?.click()} disabled={backupBusy}><Upload size={16} />Restore from backup</button></div>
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
                  <div className="settings-card-heading"><div><h2 id="storage-title">Storage</h2><p>Encrypted content stored in this browser’s vault.</p></div><HardDrive size={19} /></div>
                  <div className="storage-metrics"><div><span>Encrypted content</span><strong>{formatBytes(storageUsed)}</strong></div><div><span>Files</span><strong>{documents.length + trashedDocuments.length}</strong></div><div><span>Folders</span><strong>{folders.length}</strong></div></div>
                  <p className="settings-note">This is the sum of file sizes recorded by the vault, not the browser’s total quota. Browser storage may be cleared by the device or browser.</p>
                </section>}
                {settingsSection === 'About' && <section className="settings-card" aria-labelledby="about-title">
                  <div className="settings-card-heading"><div><h2 id="about-title">About Ashraful Vault</h2><p>Private document management, stored locally.</p></div><Info size={19} /></div>
                  <dl className="about-list"><div><dt>Encryption</dt><dd>AES-256-GCM</dd></div><div><dt>Password derivation</dt><dd>PBKDF2-SHA-256 · 600,000 iterations</dd></div><div><dt>Storage</dt><dd>Browser IndexedDB</dd></div><div><dt>Cloud synchronization</dt><dd>Not configured</dd></div></dl>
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
            {activeSection !== 'Trash' && activeSection !== 'Folders' && <button className="button-primary upload-button" onClick={openFilePicker} disabled={saving}><Upload size={16} /><span>{saving ? 'Encrypting…' : 'Upload files'}</span></button>}
            <input ref={fileInputRef} type="file" multiple hidden onChange={handleFiles} />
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

        {(activeSection === 'Overview' || activeSection === 'Storage') && <section className="stats-grid" aria-label="Vault overview">
          <article className="stat-card"><span className="stat-icon blue"><FileText size={17} /></span><span className="stat-label">Files</span><strong>{documents.length + trashedDocuments.length}</strong><small>Including trash</small></article>
          <article className="stat-card"><span className="stat-icon violet"><Folder size={17} /></span><span className="stat-label">Folders</span><strong>{folders.length}</strong><small>Organized privately</small></article>
          <article className="stat-card"><span className="stat-icon teal"><HardDrive size={17} /></span><span className="stat-label">Encrypted content</span><strong>{formatBytes(storageUsed)}</strong><small>Stored in this browser</small></article>
          <article className="stat-card"><span className="stat-icon amber"><Star size={17} /></span><span className="stat-label">Starred</span><strong>{starredCount}</strong><small>Quick access</small></article>
        </section>}

        {activeSection === 'Overview' && documents.length === 0 && folders.length === 0 && <section className="welcome-empty">
          <div className="welcome-empty-icon"><LockKeyhole size={23} /></div><span className="eyebrow">READY WHEN YOU ARE</span>
          <h2>Your private space starts here</h2><p>Upload a document or create a folder. Files are encrypted on this device before being saved.</p>
          <div className="empty-actions"><button className="button-primary" onClick={openFilePicker}><Upload size={16} />Upload your first file</button><button className="button-secondary" onClick={() => setShowCreateFolder(true)}><FolderPlus size={16} />Create a folder</button></div>
        </section>}

        {displayedFolders.length > 0 && (activeSection === 'Overview' || activeSection === 'All Files' || activeSection === 'Folders') && <section className="content-section" aria-labelledby="folders-heading">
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
        {activeSection === 'Folders' && displayedFolders.length === 0 && <div className="empty-state folder-empty"><span className="empty-state-icon"><FolderOpen size={20} /></span><strong>No folders yet</strong><span>Create folders to keep related files together.</span><button className="text-button" onClick={() => setShowCreateFolder(true)}><FolderPlus size={15} />Create a folder</button></div>}

        {activeSection !== 'Folders' && !(activeSection === 'Overview' && documents.length === 0 && folders.length === 0) && <section className="content-section files-section" aria-labelledby="files-heading">
          <div className="section-heading file-section-heading">
            <div><h2 id="files-heading">{activeSection === 'Overview' ? 'Recently updated' : activeSection === 'Trash' ? 'Deleted files' : activeSection === 'Starred' ? 'Starred files' : activeSection === 'Recent' ? 'Recent files' : activeSection === 'Storage' ? 'Stored files' : currentFolder ? 'Files in this folder' : 'Files'}</h2><span>{filteredDocuments.length} {filteredDocuments.length === 1 ? 'file' : 'files'}</span></div>
            <div className="file-controls">
              <label className="sort-control"><ArrowUpDown size={14} /><span className="sr-only">Sort files</span><select value={sortBy} onChange={(event) => { setSortBy(event.target.value as typeof sortBy); setVisibleLimit(60) }} aria-label="Sort files"><option value="modified">Recently updated</option><option value="name">Name</option><option value="size">Largest</option></select><ChevronDown size={13} /></label>
              <div className="view-toggle" role="group" aria-label="File layout">
                <button className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')} aria-label="List view" aria-pressed={viewMode === 'list'} title="List view"><List size={16} /></button>
                <button className={viewMode === 'grid' ? 'active' : ''} onClick={() => setViewMode('grid')} aria-label="Grid view" aria-pressed={viewMode === 'grid'} title="Grid view"><LayoutGrid size={16} /></button>
              </div>
            </div>
          </div>
          {selectedIds.size > 0 && activeSection !== 'Trash' && <div className="selection-bar"><span><Check size={15} />{selectedIds.size} selected</span><button className="button-secondary" onClick={() => void trashSelected()}><Trash2 size={15} />Move to trash</button><button className="selection-clear" onClick={() => setSelectedIds(new Set())}>Clear selection</button></div>}
          {pagedDocuments.length > 0 ? viewMode === 'list' ? <div className={`file-table ${activeSection === 'Trash' ? 'trash-table' : ''}`}>
            <div className="file-table-head"><span>NAME</span><span>SIZE</span><span>LAST UPDATED</span><span className="sr-only">ACTIONS</span></div>
            {pagedDocuments.map((file) => <article onContextMenu={(event) => { event.preventDefault(); setActionItemId(file.id) }} className={`file-row ${selectedIds.has(file.id) ? 'selected' : ''} ${activeSection === 'Trash' ? 'no-select' : ''}`} key={file.id}>
              {activeSection !== 'Trash' && <label className="select-control"><input type="checkbox" checked={selectedIds.has(file.id)} onChange={() => toggleSelection(file.id)} aria-label={`Select ${file.name}`} /><span /></label>}
              <div className="file-main"><FileTypeIcon name={file.name} type={file.type} /><div className="file-name-block"><button className="file-name file-open" onClick={() => void openPreview(file.id)} title={`Preview ${file.name}`}>{file.name}</button><span>{file.type || 'Encrypted file'}</span></div></div>
              <div className="file-meta">{file.size}</div><div className="file-meta">{Number.isNaN(Date.parse(file.modified)) ? file.modified : new Date(file.modified).toLocaleDateString()}</div>
              <button className="item-more" aria-label={`Actions for ${file.name}`} title={`Actions for ${file.name}`} onClick={() => setActionItemId(file.id)}><MoreHorizontal size={18} /></button>
            </article>)}
          </div> : <div className="file-grid">
            {pagedDocuments.map((file) => <article onContextMenu={(event) => { event.preventDefault(); setActionItemId(file.id) }} className={`file-card ${selectedIds.has(file.id) ? 'selected' : ''}`} key={file.id}>
              {activeSection !== 'Trash' && <label className="select-control card-select"><input type="checkbox" checked={selectedIds.has(file.id)} onChange={() => toggleSelection(file.id)} aria-label={`Select ${file.name}`} /><span /></label>}
              <FileTypeIcon name={file.name} type={file.type} /><button className="file-name file-open card-file-name" onClick={() => void openPreview(file.id)} title={`Preview ${file.name}`}>{file.name}</button>
              <div className="card-file-meta"><span>{file.size}</span><span>{Number.isNaN(Date.parse(file.modified)) ? file.modified : new Date(file.modified).toLocaleDateString()}</span></div>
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
            <input id="current-master-password" className="dialog-input" type="password" autoComplete="current-password" value={currentMasterPassword} onChange={(event) => setCurrentMasterPassword(event.target.value)} required />
            <label className="field-label dialog-label" htmlFor="new-master-password">New master password</label>
            <input id="new-master-password" className="dialog-input" type="password" autoComplete="new-password" minLength={12} value={newMasterPassword} onChange={(event) => setNewMasterPassword(event.target.value)} required />
            <p className="password-hint"><KeyRound size={14} /> At least 12 characters.</p>
            <label className="field-label dialog-label" htmlFor="confirm-master-password">Confirm new password</label>
            <input id="confirm-master-password" className="dialog-input" type="password" autoComplete="new-password" minLength={12} value={newMasterPasswordConfirm} onChange={(event) => setNewMasterPasswordConfirm(event.target.value)} required />
            {error && <p className="auth-error" role="alert">{error}</p>}
            <div className="dialog-actions"><button type="button" className="button-secondary" onClick={() => setShowChangePassword(false)} disabled={changingPassword}>Cancel</button><button type="submit" className="button-primary" disabled={changingPassword}>{changingPassword ? 'Re-encrypting…' : 'Change password'}</button></div>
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
      {preview && (
        <Modal labelledBy="file-preview-title" onClose={closePreview} className="preview-dialog">
          <div className="dialog-title-row preview-title-row">
            <div className="preview-heading">
              <div className="eyebrow">FILE PREVIEW</div>
              <h2 id="file-preview-title">{preview.name}</h2>
              <p>{preview.type} · {preview.size}</p>
            </div>
            <button className="dialog-close" onClick={closePreview} aria-label="Close preview"><X size={18} /></button>
          </div>
          <div className={`preview-content preview-${preview.kind}`} aria-busy={preview.loading}>
            {preview.loading && <div className="preview-loading"><span className="preview-spinner" />Decrypting preview…</div>}
            {!preview.loading && preview.error && <div className="preview-unavailable"><File size={28} /><strong>Preview unavailable</strong><p>{preview.error}</p></div>}
            {!preview.loading && !preview.error && preview.kind === 'image' && preview.url && <img src={preview.url} alt={preview.name} />}
            {!preview.loading && !preview.error && preview.kind === 'video' && preview.url && <video src={preview.url} controls autoPlay={false}>Your browser cannot play this video.</video>}
            {!preview.loading && !preview.error && preview.kind === 'audio' && preview.url && <audio src={preview.url} controls>Your browser cannot play this audio.</audio>}
            {!preview.loading && !preview.error && preview.kind === 'pdf' && preview.url && <iframe src={preview.url} title={`Preview of ${preview.name}`} />}
            {!preview.loading && !preview.error && preview.kind === 'text' && preview.text !== undefined && (
              preview.name.toLowerCase().endsWith('.html') || preview.name.toLowerCase().endsWith('.htm')
                ? <iframe className="html-preview" sandbox="" srcDoc={preview.text} title={`Preview of ${preview.name}`} />
                : <pre className="text-preview"><code>{preview.text}</code></pre>
            )}
            {!preview.loading && !preview.error && preview.kind === 'unsupported' && (
              <div className="preview-unavailable"><File size={28} /><strong>No in-browser preview for this format</strong><p>You can still download and open <b>{preview.name}</b> in a compatible app.</p></div>
            )}
          </div>
          <div className="dialog-actions preview-actions">
            <button type="button" className="button-secondary" onClick={closePreview}>Close</button>
            <button type="button" className="button-primary" onClick={() => void downloadFile(preview.id)}><Download size={15} />Download file</button>
          </div>
        </Modal>
      )}
      {actionItem && actionRecord && (
        <Modal labelledBy="item-actions-title" onClose={() => setActionItemId(null)} className="action-dialog">
          <div className="dialog-title-row"><div><div className="eyebrow">{actionRecord.kind === 'folder' ? 'FOLDER ACTIONS' : 'FILE ACTIONS'}</div><h2 id="item-actions-title">{actionItem.name}</h2></div><button className="dialog-close" onClick={() => setActionItemId(null)} aria-label="Close actions"><X size={18} /></button></div>
          <div className="action-list">
            {actionIsTrash ? <>
              <button onClick={() => { setActionItemId(null); void restoreFromTrash(actionItem.id) }}><RotateCcw size={17} /><span>Restore from trash</span></button>
              <button className="danger-action" onClick={() => { setActionItemId(null); setDeleteTargetId(actionItem.id) }}><Trash2 size={17} /><span>Delete permanently</span></button>
            </> : <>
              {actionRecord.kind === 'file' && <button onClick={() => { setActionItemId(null); void openPreview(actionItem.id) }}><Eye size={17} /><span>Preview file</span></button>}
              {actionRecord.kind === 'file' && <button onClick={() => { setActionItemId(null); void downloadFile(actionItem.id) }}><Download size={17} /><span>Download file</span></button>}
              {actionRecord.kind === 'file' && <button onClick={() => { setActionItemId(null); void toggleStar(actionItem.id) }}><Star size={17} /><span>{'starred' in actionItem && actionItem.starred ? 'Remove from starred' : 'Add to starred'}</span></button>}
              <button onClick={() => beginRename(actionItem.id)}><FileText size={17} /><span>Rename</span></button>
              <button onClick={() => beginMove(actionItem.id)}><FolderOpen size={17} /><span>Move to folder</span></button>
              {actionRecord.kind === 'file' && <button className="danger-action" onClick={() => { setActionItemId(null); void moveToTrash(actionItem.id) }}><Trash2 size={17} /><span>Move to trash</span></button>}
            </>}
          </div>
        </Modal>
      )}
      {renameTargetId && (
        <Modal labelledBy="rename-title" onClose={() => setRenameTargetId(null)}>
          <form onSubmit={renameItem}>
            <h2 id="rename-title">Rename item</h2>
            <p className="dialog-copy">The name is encrypted as part of this item’s metadata.</p>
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
