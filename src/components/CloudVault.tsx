import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import {
  Archive,
  ArrowLeft,
  ChevronRight,
  Cloud,
  Download,
  Eye,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  KeyRound,
  LayoutGrid,
  List,
  LockKeyhole,
  LogOut,
  RefreshCw,
  Search,
  Shield,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { cloudBinary, cloudJson, createCloudConfig, fetchCloudConfig, indexCloudItemParent, listCloudFavorites, listCloudItems, listCloudTrashItems, listUnindexedCloudItems, recoverCloudConfig, renameCloudItem, restoreCloudItem, toggleCloudFavorite, trashCloudItem, type CloudApiItem } from '../lib/cloudApi'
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
  getVaultSecuritySettings,
  saveVaultSecuritySettings,
} from '../lib/localVault'
import { Modal } from './Modal'
import { FileTypeIcon } from './FileTypeIcon'
import { PreviewDialog } from './preview/PreviewDialog'
import '../CloudVault.css'

interface DecryptedItem {
  record: CloudApiItem
  metadata: CloudMetadata
}

interface CloudFileWriter {
  write(chunk: Uint8Array): Promise<void>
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

export function CloudVault({ onBack }: { onBack: () => void }) {
  const [client] = useState<SupabaseClient | null>(() => {
    const url = import.meta.env.VITE_SUPABASE_URL
    const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
    return url && key
      ? createClient(url, key, {
        auth: { autoRefreshToken: true, detectSessionInUrl: true, persistSession: true },
      })
      : null
  })
  const [session, setSession] = useState<Session | null>(null)
  const [sessionLoading, setSessionLoading] = useState(Boolean(client))
  const [passwordResetSession, setPasswordResetSession] = useState(false)
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [recoveryCredential, setRecoveryCredential] = useState('')
  const [recoveryMode, setRecoveryMode] = useState(false)
  const [cloudKey, setCloudKey] = useState<CryptoKey | null>(null)
  const [config, setConfig] = useState<CloudKeyConfig | null>(null)
  const [items, setItems] = useState<DecryptedItem[]>([])
  const [cloudSection, setCloudSection] = useState<'files' | 'security' | 'backup' | 'import' | 'favorites' | 'trash'>('files')
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [folderName, setFolderName] = useState('')
  const [showFolderForm, setShowFolderForm] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list')
  const [sortBy, setSortBy] = useState<'modified' | 'name' | 'size'>('modified')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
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
  const [preview, setPreview] = useState<{ request: PreviewRequest; item: DecryptedItem } | null>(null)
  const [previewSession] = useState(() => new PreviewSessionHandle())
  const previewOpenRef = useRef(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [autoLockSettings, setAutoLockSettings] = useState<CloudAutoLockSettings>(defaultCloudAutoLockSettings)
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set())
  const [trashItems, setTrashItems] = useState<DecryptedItem[]>([])
  void [favoriteIds, trashItems]
  const [renameTarget, setRenameTarget] = useState<DecryptedItem | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [moveTarget, setMoveTarget] = useState<DecryptedItem | null>(null)
  const [moveDestination, setMoveDestination] = useState<string | null>(null)

  function closePreview() {
    previewOpenRef.current += 1
    previewSession.close()
    setPreview(null)
  }

  const clearUnlockedState = useCallback(() => {
    previewOpenRef.current += 1
    previewSession.close()
    setPreview(null)
    setCloudKey(null)
    setConfig(null)
    setItems([])
    setActiveFolderId(null)
    setCloudSection('files')
    setSearchQuery('')
    setFolderName('')
    setShowFolderForm(false)
    setSelectedIds(new Set())
    setPassword('')
    setNewPassword('')
    setConfirmPassword('')
    setRecoveryCredential('')
    setRecoveryMode(false)
    setRecoveryCodeToSave('')
    setBackupRecoveryCode('')
    setBackupRestoreCode('')
    setBackupFile(null)
    setBackupPassword('')
    setLocalVaultBackupFile(null)
    setLocalBackupRecoveryKey('')
    setProgress(null)
    setError('')
    setNotice('')
  }, [previewSession])

  const lockCloudVault = useCallback(() => {
    clearUnlockedState()
    setPasswordResetSession(false)
  }, [clearUnlockedState])

  useEffect(() => () => {
    previewOpenRef.current += 1
    previewSession.close()
  }, [previewSession])

  useEffect(() => {
    if (!client) return
    let active = true
    void client.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return
      if (sessionError) setError(sessionError.message)
      setSession(data.session)
      setSessionLoading(false)
    })
    const { data: { subscription } } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return
      if (event === 'PASSWORD_RECOVERY') setPasswordResetSession(true)
      setSession(nextSession)
      if (!nextSession) {
        clearUnlockedState()
      }
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [client, clearUnlockedState])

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
    if (!client) return
    setBusy(true)
    setError('')
    try {
      const { data, error: authError } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      })
      if (authError) throw authError
      if (!data.session) throw new Error('Sign-in did not create an authenticated session')
      setSession(data.session)
      setPassword('')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not sign in'))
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
    if (!client || !email.trim()) {
      setError('Enter your account email first')
      return
    }
    setBusy(true)
    setError('')
    try {
      const { error: resetError } = await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: window.location.origin,
      })
      if (resetError) throw resetError
      setNotice('Password reset instructions were sent if this account is eligible. After resetting, sign in and use your cloud recovery credential to rewrap the vault key.')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not request a password reset'))
    } finally {
      setBusy(false)
    }
  }

  async function unlock(event: FormEvent) {
    event.preventDefault()
    if (!session) return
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
          setItems(decrypted)
          setPassword('')
          return
        }
        loaded = created.config
        setRecoveryCodeToSave(created.recoveryCode)
        setNotice('Save this recovery credential somewhere safe. It is shown only during vault creation and can recover the encryption key after an authentication password reset.')
        const decrypted = await loadItems(session.access_token, session.user.id, created.key)
        setConfig(created.config)
        setCloudKey(created.key)
        setItems(decrypted)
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
      setItems(decrypted)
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
    } finally {
      setBusy(false)
    }
  }

  async function refresh() {
    if (!session || !cloudKey) return
    setBusy(true)
    setError('')
    try {
      setItems(await loadItems(session.access_token, session.user.id, cloudKey))
    } catch (cause) {
      setError(errorMessage(cause, 'Could not refresh cloud files'))
    } finally {
      setBusy(false)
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
      setItems(await loadItems(session.access_token, session.user.id, cloudKey))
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

  async function moveItemToTrash(item: DecryptedItem) {
    if (!session || !cloudKey) return
    try {
      await trashCloudItem(session.access_token, item.record.id)
      await refresh()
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
  void [applyRename, applyMove, toggleFavorite, moveItemToTrash, restoreFromTrash]

  async function uploadCloudFile(
    file: File,
    parentId: string | undefined,
    id: string,
    migration?: { sourceId: string; fingerprint: string },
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
        name: file.name,
        type: file.type || 'application/octet-stream',
        bytes: file.size,
        modified: new Date().toISOString(),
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
      setItems(await loadItems(session.access_token, session.user.id, cloudKey))
    } catch (cause) {
      setError(errorMessage(cause, 'Could not upload cloud file'))
    } finally {
      setProgress(null)
      setBusy(false)
    }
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
      setItems(await loadItems(session.access_token, session.user.id, cloudKey))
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
    await cloudJson<void>(`items/${item.record.id}`, session.access_token, { method: 'DELETE' })
    setItems((current) => current.filter((entry) => entry.record.id !== item.record.id))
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
    } catch (cause) {
      const deletionError = errorMessage(cause, 'Could not delete the cloud file')
      try {
        setItems(await loadItems(session.access_token, session.user.id, key))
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
      setError(`Downloaded ${succeeded} of ${downloadable.length} selected file(s). Failed: ${failed.join(', ')}${skipNotes.length > 0 ? `. Skipped: ${skipNotes.join('; ')}` : ''}`)
    } else if (skipNotes.length > 0) {
      setNotice(`Downloaded ${succeeded} of ${downloadable.length} selected file(s). Skipped: ${skipNotes.join('; ')}.`)
    } else {
      setNotice(`Downloaded ${succeeded} of ${downloadable.length} selected file(s).`)
    }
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
            setItems(await loadItems(session.access_token, session.user.id, cloudKey))
          } catch {
            // Keep the current list if the refresh fails.
          }
        }
      }
      setSelectedIds(new Set())
      if (failed.length > 0) {
        setError(`Deleted ${deleted.length} of ${targets.length} selected item(s). Failed: ${failed.join(', ')}${skipNotes.length > 0 ? `. Skipped: ${skipNotes.join('; ')}` : ''}`)
      } else if (skipNotes.length > 0) {
        setNotice(`Deleted ${deleted.length} selected item(s). Skipped: ${skipNotes.join('; ')}.`)
      } else {
        setNotice(`Deleted ${deleted.length} selected item(s).`)
      }
    } finally {
      setBusy(false)
    }
  }

  async function changePassword(event: FormEvent) {
    event.preventDefault()
    if (!client || !session?.user.email || !config || !cloudKey) return
    if (newPassword.length < 12 || newPassword !== confirmPassword) {
      setError(newPassword.length < 12 ? 'Use at least 12 characters for the new password' : 'The new passwords do not match')
      return
    }
    closePreview()
    setBusy(true)
    setError('')
    setNotice('')
    let pendingSaved = false
    try {
      const { data: reauthenticated, error: authError } = await client.auth.signInWithPassword({
        email: session.user.email,
        password,
      })
      if (authError) throw authError
      if (!reauthenticated.session) throw new Error('Password verification did not create a session')
      const token = reauthenticated.session.access_token
      const changed = await rewrapCloudKey(password, newPassword, session.user.id, config)
      await cloudJson<void>('config/pending', token, { method: 'POST', body: JSON.stringify(changed.config) })
      pendingSaved = true
      const { error: updateError } = await client.auth.updateUser({ password: newPassword })
      if (updateError) {
        await cloudJson<void>('config/pending', token, { method: 'DELETE' })
        pendingSaved = false
        throw updateError
      }
      try {
        await cloudJson<void>('config/finalize', token, { method: 'POST', body: '{}' })
        setConfig(changed.config)
        setCloudKey(changed.key)
        setNotice('Password changed. Your encrypted files were not re-encrypted; only the VMK wrapper changed.')
      } catch (cause) {
        setConfig({ ...changed.config, pending_kdf_salt: changed.config.kdf_salt, pending_wrapped_vmk: changed.config.wrapped_vmk, pending_wrap_iv: changed.config.wrap_iv, pending_kdf_iterations: changed.config.kdf_iterations })
        setCloudKey(changed.key)
        setNotice(`Password changed, but finalizing its encryption-key wrapper failed. Sign out and sign in with the new password to complete recovery. ${errorMessage(cause, '')}`)
      }
      setPassword('')
      setNewPassword('')
      setConfirmPassword('')
    } catch (cause) {
      if (pendingSaved) {
        try {
          await cloudJson<void>('config/pending', session.access_token, { method: 'DELETE' })
        } catch (cleanupCause) {
          setError(`${errorMessage(cause, 'Could not change password')}. A pending key wrapper could not be cleared: ${errorMessage(cleanupCause, 'cleanup failed')}`)
          setBusy(false)
          return
        }
      }
      setError(errorMessage(cause, 'Could not change password'))
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    if (!client) return
    closePreview()
    setBusy(true)
    const { error: signOutError } = await client.auth.signOut()
    if (signOutError) setError(signOutError.message)
    else {
      clearUnlockedState()
      setPasswordResetSession(false)
    }
    setBusy(false)
  }

  async function exportCloudBackup(event: FormEvent) {
    event.preventDefault()
    if (!client || !session || !config || !cloudKey || !session.user.email) return
    setBusy(true)
    setError('')
    setNotice('')
    let writer: CloudFileWriter | undefined
    try {
      const { error: authError } = await client.auth.signInWithPassword({
        email: session.user.email,
        password: backupPassword,
      })
      if (authError) throw authError
      const token = (await client.auth.getSession()).data.session?.access_token
      if (!token) throw new Error('Sign-in expired before backup could start')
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
    if (!client || !session || !cloudKey || !session.user.email || !backupFile) return
    closePreview()
    setBusy(true)
    setError('')
    setNotice('')
    let configWasUpdated = false
    try {
      const { data: authenticated, error: authError } = await client.auth.signInWithPassword({
        email: session.user.email,
        password: backupPassword,
      })
      if (authError) throw authError
      const token = authenticated.session?.access_token
      if (!token) throw new Error('Sign-in expired before backup restore could start')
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
      setItems(refreshed)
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
  const folderQuery = searchQuery.trim().toLowerCase()
  const visibleFolders = folders
    .filter((item) => (item.metadata.parentId ?? null) === activeFolderId
      && item.metadata.name.toLowerCase().includes(folderQuery))
    .sort((left, right) => left.metadata.name.localeCompare(right.metadata.name))
  const visibleFiles = files
    .filter((item) => isFileMetadata(item.metadata)
      && (item.metadata.parentId ?? null) === activeFolderId
      && item.metadata.name.toLowerCase().includes(folderQuery))
    .sort((left, right) => {
      if (!isFileMetadata(left.metadata) || !isFileMetadata(right.metadata)) return 0
      if (sortBy === 'name') return left.metadata.name.localeCompare(right.metadata.name)
      if (sortBy === 'size') return right.metadata.bytes - left.metadata.bytes
      return Date.parse(right.metadata.modified) - Date.parse(left.metadata.modified)
    })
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
          <button className="cloud-back" onClick={onBack}><ArrowLeft size={16} /> Local vault</button>
          <span className="cloud-mark"><Cloud size={22} /></span>
          <h1 id="cloud-auth-title">{session ? 'Unlock cloud vault' : 'Sign in to cloud vault'}</h1>
          <p>{session ? 'Unlock the encryption key on this device. Your cloud password is not sent to the vault API.' : 'Private single-owner account. Public registration is not available here.'}</p>
          {error && <div className="cloud-error" role="alert">{error}</div>}
          {notice && <div className="cloud-notice" role="status">{notice}</div>}
          <form onSubmit={session && passwordResetSession ? completePasswordReset : session ? unlock : signIn}>
            {!session && <>
              <label htmlFor="cloud-email">Account email</label>
              <input id="cloud-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </>}
            <label htmlFor="cloud-password">{passwordResetSession ? 'New account password' : recoveryMode ? 'New account password' : 'Password'}</label>
            <input id="cloud-password" type="password" autoComplete={passwordResetSession || recoveryMode ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} required minLength={passwordResetSession || recoveryMode ? 12 : undefined} />
            {passwordResetSession && <>
              <label htmlFor="reset-password-confirm">Confirm new account password</label>
              <input id="reset-password-confirm" type="password" autoComplete="new-password" value={resetPasswordConfirm} onChange={(event) => setResetPasswordConfirm(event.target.value)} required minLength={12} />
            </>}
            {recoveryMode && <>
              <label htmlFor="recovery-credential">Cloud recovery credential</label>
              <textarea id="recovery-credential" value={recoveryCredential} onChange={(event) => setRecoveryCredential(event.target.value)} rows={3} required autoComplete="off" />
            </>}
            <button className="cloud-primary" type="submit" disabled={busy}>
              <LockKeyhole size={16} />{busy ? 'Working…' : passwordResetSession ? 'Set new account password' : session ? recoveryMode ? 'Recover encryption key' : 'Unlock cloud vault' : 'Sign in'}
            </button>
          </form>
          {!session && <button className="cloud-text-button" type="button" onClick={() => void sendPasswordReset()} disabled={busy}>Forgot password?</button>}
          {session && <button className="cloud-text-button" type="button" onClick={() => setRecoveryMode((current) => !current)}>
            {recoveryMode ? 'Use account password instead' : 'Recover key with recovery credential'}
          </button>}
          {session && <button className="cloud-text-button" type="button" onClick={() => void signOut()} disabled={busy}>Sign out</button>}
        </section>
      </main>
    )
  }

  return (
    <main className="cloud-shell cloud-workspace">
      <aside className="cloud-sidebar">
        <div className="cloud-brand">
          <span className="cloud-mark"><Cloud size={19} /></span>
          <div><strong>Ashraful Vault</strong><small>PRIVATE CLOUD</small></div>
        </div>
        <div className="cloud-sidebar-label">WORKSPACE</div>
        <nav className="cloud-nav" aria-label="Cloud workspace">
          {([
            { id: 'files' as const, label: 'Files', icon: Folder },
            { id: 'favorites' as const, label: 'Favorites', icon: Star },
            { id: 'trash' as const, label: 'Trash', icon: Trash2 },
            { id: 'security' as const, label: 'Security', icon: Shield },
            { id: 'backup' as const, label: 'Backup & restore', icon: Archive },
            { id: 'import' as const, label: 'Import local', icon: Upload },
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
          <span className="cloud-avatar"><Cloud size={16} /></span>
          <div className="cloud-account-copy">
            <strong>{session.user.email ?? 'Cloud account'}</strong>
            <small>Unlocked on this device</small>
          </div>
          <button type="button" className="ds-icon-button" onClick={lockCloudVault} aria-label="Lock cloud vault" title="Lock cloud vault"><LockKeyhole size={16} /></button>
        </div>
        <button type="button" className="cloud-secondary cloud-sidebar-back" onClick={onBack}><ArrowLeft size={15} />Local vault</button>
      </aside>

      <section className="cloud-main">
        <header className="cloud-topbar">
          <div className="cloud-mobile-brand"><span className="cloud-mark"><Cloud size={18} /></span><strong>Cloud vault</strong></div>
          <label className="search cloud-search">
            <Search size={17} aria-hidden="true" />
            <input aria-label="Search cloud files" placeholder="Search files in this folder" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />
            {searchQuery && <button type="button" className="search-clear" onClick={() => setSearchQuery('')} aria-label="Clear search"><X size={15} /></button>}
          </label>
          <div className="cloud-topbar-actions">
            <button type="button" className="ds-button ds-button--secondary cloud-topbar-button" onClick={() => void refresh()} disabled={busy} aria-label="Refresh cloud items"><RefreshCw size={16} /><span>Refresh</span></button>
            <button type="button" className="ds-button ds-button--secondary cloud-topbar-button" onClick={() => void signOut()} disabled={busy}><LogOut size={16} /><span>Sign out</span></button>
          </div>
        </header>

        <div className="cloud-container">
          {error && <div className="cloud-error" role="alert">{error}</div>}
          {notice && <div className="cloud-notice" role="status">{notice}</div>}
          {progress && <div className="cloud-progress" role="status"><span>Processing encrypted chunks: {progress.done} of {progress.total}</span><progress value={progress.done} max={progress.total || 1} /></div>}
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

          {cloudSection === 'files' && <>
            <div className="cloud-heading cloud-page-heading">
              <div>
                <p className="cloud-eyebrow">ENCRYPTED CLOUD STORAGE</p>
                <h1>{activeFolder?.metadata.name ?? 'Cloud files'}</h1>
                <p>Names and file contents are encrypted before upload. Previews decrypt chunks locally in this browser.</p>
              </div>
              <div className="cloud-actions">
                <button type="button" className="ds-button ds-button--secondary" onClick={() => setShowFolderForm((current) => !current)} disabled={busy}><FolderPlus size={16} /><span>New folder</span></button>
                <label className={`ds-button ds-button--primary cloud-upload ${busy ? 'is-disabled' : ''}`}>
                  <Upload size={16} /><span>Upload files</span>
                  <input type="file" multiple hidden disabled={busy} onChange={(event) => void uploadFiles(event)} />
                </label>
              </div>
            </div>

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
                <button type="button" className="ds-button ds-button--secondary" onClick={selectAllVisible}>Select all visible</button>
              </div>
            </div>
            {selectedIds.size > 0 && (
              <div className="cloud-selection-bar" role="group" aria-label="Cloud item selection">
                <span>{selectedIds.size} selected</span>
                <button type="button" className="ds-button ds-button--secondary" onClick={selectAllVisible}>Select all visible</button>
                <button type="button" className="ds-button ds-button--ghost" onClick={clearSelected}>Clear</button>
                <button type="button" className="ds-button ds-button--secondary" onClick={() => void downloadSelected()}>Download selected</button>
                <button type="button" className="ds-button ds-button--danger" onClick={() => void deleteSelected()}>Delete selected</button>
                <small className="cloud-selection-hint">Bulk downloads run one file at a time. Your browser may block multiple downloads — allow them if prompted.</small>
              </div>
            )}

            <section className={`cloud-list ${viewMode === 'grid' ? 'cloud-grid' : 'cloud-list-table'}`} aria-label="Cloud files and folders">
              {visibleFolders.map((item) => isFolderMetadata(item.metadata) && (
                <article className="cloud-row cloud-folder-row" key={item.record.id}>
                  <label className="cloud-row-select">
                    <input type="checkbox" checked={selectedIds.has(item.record.id)} onChange={() => toggleSelected(item.record.id)} aria-label={`Select ${item.metadata.name}`} />
                  </label>
                  <button type="button" className="cloud-folder-open" onClick={() => setActiveFolderId(item.record.id)}>
                    <span className="cloud-row-icon cloud-folder-icon"><Folder size={18} /></span>
                    <span className="cloud-row-copy"><strong>{item.metadata.name}</strong><small>Folder · {formatDate(item.metadata.modified)}</small></span>
                    <span className="cloud-row-action">Open <ChevronRight size={14} /></span>
                  </button>
                  <button type="button" className="cloud-icon-action danger" onClick={() => void deleteFolder(item)} disabled={busy} aria-label={`Delete folder ${item.metadata.name}`} title="Delete empty folder"><Trash2 size={17} /></button>
                </article>
              ))}
              {visibleFiles.map((item) => isFileMetadata(item.metadata) && (
                <article className="cloud-row cloud-file-row" key={item.record.id}>
                  <label className="cloud-row-select">
                    <input type="checkbox" checked={selectedIds.has(item.record.id)} onChange={() => toggleSelected(item.record.id)} aria-label={`Select ${item.metadata.name}`} />
                  </label>
                  <FileTypeIcon name={item.metadata.name} type={item.metadata.type} size={18} className="file-icon cloud-row-icon" />
                  <span className="cloud-row-copy">
                    <strong>{item.metadata.name}</strong>
                    <small>{item.record.status === 'deleting' ? 'Deletion pending · retry to finish' : `${formatBytes(item.metadata.bytes)} · ${formatDate(item.metadata.modified)}`}</small>
                  </span>
                  <div className="cloud-row-actions">
                    <button type="button" className="cloud-icon-action" onClick={() => openCloudPreview(item)} disabled={busy} aria-label={`Preview ${item.metadata.name}`} title={`Preview ${item.metadata.name}`}><Eye size={17} /></button>
                    {item.record.status === 'complete' && <button type="button" className="cloud-icon-action" onClick={() => void downloadFile(item)} disabled={busy} aria-label={`Download ${item.metadata.name}`} title={`Download ${item.metadata.name}`}><Download size={17} /></button>}
                    <button type="button" className="cloud-icon-action danger" onClick={() => void deleteFile(item)} disabled={busy} aria-label={item.record.status === 'deleting' ? `Retry deletion of ${item.metadata.name}` : `Delete ${item.metadata.name}`} title={item.record.status === 'deleting' ? 'Retry pending deletion' : 'Delete file'}><Trash2 size={17} /></button>
                  </div>
                </article>
              ))}
              {visibleFolders.length === 0 && visibleFiles.length === 0 && <div className="cloud-empty">
                <Cloud size={24} />
                <strong>{searchQuery ? 'No matching files' : 'This folder is empty'}</strong>
                <span>{searchQuery ? 'Try another search.' : 'Upload encrypted files or create a folder.'}</span>
              </div>}
            </section>
            <p className="cloud-owner">{session.user.email} · {items.length} encrypted items</p>
          </>}

          {cloudSection === 'security' && <section className="cloud-section" aria-labelledby="cloud-security-title">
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
                  <span className="cloud-avatar"><Cloud size={18} /></span>
                  <div><strong>{session.user.email ?? 'Cloud account'}</strong><small>Unlocked on this device</small></div>
                  <span className="ds-badge ds-badge--success">Unlocked</span>
                </div>
                <div className="cloud-panel-actions">
                  <button type="button" className="ds-button ds-button--secondary" onClick={lockCloudVault}><LockKeyhole size={16} />Lock vault</button>
                  <button type="button" className="ds-button ds-button--danger" onClick={() => void signOut()} disabled={busy}><LogOut size={16} />Sign out</button>
                </div>
              </section>
              <section className="cloud-panel">
                <div className="cloud-panel-heading"><div><h2>Change password</h2><p>Both authentication and the VMK wrapper change. The VMK and file ciphertext remain unchanged.</p></div><KeyRound size={19} /></div>
                <form className="cloud-password-form cloud-form" onSubmit={(event) => void changePassword(event)}>
                  <label htmlFor="current-cloud-password">Current password</label>
                  <input id="current-cloud-password" className="ds-input" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
                  <label htmlFor="new-cloud-password">New password</label>
                  <input id="new-cloud-password" className="ds-input" type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={12} required />
                  <label htmlFor="confirm-cloud-password">Confirm new password</label>
                  <input id="confirm-cloud-password" className="ds-input" type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={12} required />
                  <button className="ds-button ds-button--primary" type="submit" disabled={busy}>Change password</button>
                </form>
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

          {cloudSection === 'backup' && <section className="cloud-section" aria-labelledby="cloud-backup-title">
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
                <input id="backup-auth-password" className="ds-input" type="password" autoComplete="current-password" value={backupPassword} onChange={(event) => setBackupPassword(event.target.value)} minLength={1} required />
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
                <input id="restore-auth-password" className="ds-input" type="password" autoComplete="current-password" value={backupPassword} onChange={(event) => setBackupPassword(event.target.value)} required />
                <button className="ds-button ds-button--primary" type="submit" disabled={busy || !backupFile}>Restore to empty cloud vault</button>
              </form>
            </section>
          </section>}

          {cloudSection === 'import' && <section className="cloud-section" aria-labelledby="cloud-import-title">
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
        </div>
      </section>

      <nav className="cloud-mobile-nav" aria-label="Cloud navigation">
        {([
          { id: 'files' as const, label: 'Files', icon: Folder },
          { id: 'favorites' as const, label: 'Favorites', icon: Star },
          { id: 'trash' as const, label: 'Trash', icon: Trash2 },
          { id: 'security' as const, label: 'Security', icon: Shield },
          { id: 'backup' as const, label: 'Backup', icon: Archive },
          { id: 'import' as const, label: 'Import', icon: Upload },
        ]).map((item) => (
          <button key={item.id} type="button" className={cloudSection === item.id ? 'active' : ''} onClick={() => setCloudSection(item.id)} aria-current={cloudSection === item.id ? 'page' : undefined}>
            <item.icon size={18} /><span>{item.label}</span>
          </button>
        ))}
        <button type="button" onClick={onBack}><ArrowLeft size={18} /><span>Local</span></button>
      </nav>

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
