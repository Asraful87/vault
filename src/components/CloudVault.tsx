import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react'
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { ArrowLeft, Cloud, Download, File as FileIcon, Folder, FolderPlus, LockKeyhole, LogOut, RefreshCw, Trash2, Upload } from 'lucide-react'
import { cloudBinary, cloudJson, createCloudConfig, fetchCloudConfig, indexCloudItemParent, listCloudItems, listUnindexedCloudItems, recoverCloudConfig, type CloudApiItem } from '../lib/cloudApi'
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
  return cause instanceof Error ? cause.message : fallback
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
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [folderName, setFolderName] = useState('')
  const [showFolderForm, setShowFolderForm] = useState(false)
  const [changingPassword, setChangingPassword] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [recoveryCodeToSave, setRecoveryCodeToSave] = useState('')
  const [backupPassword, setBackupPassword] = useState('')
  const [backupRecoveryCode, setBackupRecoveryCode] = useState('')
  const [backupRestoreCode, setBackupRestoreCode] = useState('')
  const [backupFile, setBackupFile] = useState<File | null>(null)
  const [showBackupTools, setShowBackupTools] = useState(false)
  const [localVaultBackupFile, setLocalVaultBackupFile] = useState<File | null>(null)
  const [localBackupRecoveryKey, setLocalBackupRecoveryKey] = useState('')
  const [showLocalMigration, setShowLocalMigration] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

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
        setCloudKey(null)
        setConfig(null)
        setItems([])
        setActiveFolderId(null)
      }
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [client])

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
    return Promise.all(records.map(async (record) => ({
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

  async function downloadFile(item: DecryptedItem) {
    if (!session || !cloudKey || item.record.status !== 'complete' || !isFileMetadata(item.metadata)) return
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
    } catch (cause) {
      if (writer) {
        try {
          await writer.abort()
        } catch (abortCause) {
          setError(`${errorMessage(cause, 'Could not download file')}; also could not clean up the partial download: ${errorMessage(abortCause, 'unknown error')}`)
          setBusy(false)
          return
        }
      }
      setError(errorMessage(cause, 'Could not download file'))
    } finally {
      setBusy(false)
    }
  }

  async function deleteFile(item: DecryptedItem) {
    if (!session || !cloudKey || !isFileMetadata(item.metadata)) return
    const key = cloudKey
    if (item.record.status !== 'deleting'
      && !window.confirm(`Permanently delete "${item.metadata.name}" from cloud storage?`)) return
    setBusy(true)
    setError('')
    try {
      await cloudJson<void>(`items/${item.record.id}`, session.access_token, { method: 'DELETE' })
      setItems((current) => current.filter((entry) => entry.record.id !== item.record.id))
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
    if (!window.confirm(`Permanently delete empty folder "${item.metadata.name}" from cloud storage?`)) return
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

  async function changePassword(event: FormEvent) {
    event.preventDefault()
    if (!client || !session?.user.email || !config || !cloudKey) return
    if (newPassword.length < 12 || newPassword !== confirmPassword) {
      setError(newPassword.length < 12 ? 'Use at least 12 characters for the new password' : 'The new passwords do not match')
      return
    }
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
      setChangingPassword(false)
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
    setBusy(true)
    const { error: signOutError } = await client.auth.signOut()
    if (signOutError) setError(signOutError.message)
    else {
      setSession(null)
      setCloudKey(null)
      setConfig(null)
      setItems([])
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
      for (const { record, metadata } of foldersToRestore) {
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

  const folders = useMemo(() => items.filter((item) => isFolderMetadata(item.metadata)), [items])
  const files = useMemo(() => items.filter((item) => isFileMetadata(item.metadata)), [items])
  const visibleFolders = folders.filter((item) => (item.metadata.parentId ?? null) === activeFolderId)
  const visibleFiles = files.filter((item) => (item.metadata.parentId ?? null) === activeFolderId)
  const activeFolder = folders.find((item) => item.record.id === activeFolderId)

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
          {session && config && <button className="cloud-text-button" type="button" onClick={() => setRecoveryMode((current) => !current)}>
            {recoveryMode ? 'Use account password instead' : 'Recover key with recovery credential'}
          </button>}
          {session && <button className="cloud-text-button" type="button" onClick={() => void signOut()} disabled={busy}>Sign out</button>}
        </section>
      </main>
    )
  }

  return (
    <main className="cloud-shell cloud-workspace">
      <header className="cloud-toolbar">
        <div className="cloud-brand"><span className="cloud-mark"><Cloud size={19} /></span><div><strong>Ashraful Vault</strong><small>PRIVATE CLOUD</small></div></div>
        <div className="cloud-toolbar-actions">
          <button className="cloud-secondary" onClick={() => void refresh()} disabled={busy} aria-label="Refresh cloud items"><RefreshCw size={16} />Refresh</button>
          <button className="cloud-secondary" onClick={() => setChangingPassword((current) => !current)} disabled={busy}>Change password</button>
          <button className="cloud-secondary" onClick={() => setShowBackupTools((current) => !current)} disabled={busy}>Backup / restore</button>
          <button className="cloud-secondary" onClick={() => setShowLocalMigration((current) => !current)} disabled={busy}>Import local vault</button>
          <button className="cloud-secondary" onClick={() => void signOut()} disabled={busy}><LogOut size={16} />Sign out</button>
          <button className="cloud-secondary" onClick={onBack}><ArrowLeft size={16} />Local vault</button>
        </div>
      </header>
      <section className="cloud-content">
        <div className="cloud-heading">
          <div>
            <p className="cloud-eyebrow">ENCRYPTED CLOUD STORAGE</p>
            <h1>{activeFolder?.metadata.name ?? 'Cloud files'}</h1>
            <p>Names and file contents are encrypted before upload. Opaque parent references are indexed to protect non-empty folders from deletion.</p>
          </div>
          <div className="cloud-actions">
            <button className="cloud-secondary" onClick={() => setShowFolderForm((current) => !current)} disabled={busy}><FolderPlus size={16} />New folder</button>
            <label className="cloud-primary cloud-upload">
              <Upload size={16} />Upload files
              <input type="file" multiple hidden disabled={busy} onChange={(event) => void uploadFiles(event)} />
            </label>
          </div>
        </div>
        {error && <div className="cloud-error" role="alert">{error}</div>}
        {notice && <div className="cloud-notice" role="status">{notice}</div>}
        {progress && <div className="cloud-progress" role="status">Uploading encrypted chunks: {progress.done} of {progress.total}<progress value={progress.done} max={progress.total} /></div>}
        {changingPassword && <form className="cloud-password-form" onSubmit={(event) => void changePassword(event)}>
          <h2>Change account and encryption password</h2>
          <p>Both authentication and the VMK wrapper change. The VMK and file ciphertext remain unchanged.</p>
          <label htmlFor="current-cloud-password">Current password</label>
          <input id="current-cloud-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
          <label htmlFor="new-cloud-password">New password</label>
          <input id="new-cloud-password" type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={12} required />
          <label htmlFor="confirm-cloud-password">Confirm new password</label>
          <input id="confirm-cloud-password" type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={12} required />
          <button className="cloud-primary" type="submit" disabled={busy}>Change password</button>
        </form>}
        {showBackupTools && <section className="cloud-backup-tools" aria-label="Encrypted cloud backup">
          <h2>Encrypted cloud backup</h2>
          <p>Backup files contain encrypted item data and an encrypted manifest. Keep each backup recovery credential separate from its backup file.</p>
          {!backupRecoveryCode && <form onSubmit={(event) => void exportCloudBackup(event)}>
            <label htmlFor="backup-auth-password">Account password to authorize export</label>
            <input id="backup-auth-password" type="password" autoComplete="current-password" value={backupPassword} onChange={(event) => setBackupPassword(event.target.value)} minLength={1} required />
            <button className="cloud-primary" type="submit" disabled={busy}>Export encrypted backup</button>
          </form>}
          {backupRecoveryCode && <div className="cloud-recovery-box">
            <strong>Backup recovery credential</strong>
            <p>Save this credential separately from the .avcloud file. Without it, the backup manifest and its VMK wrapper cannot be recovered.</p>
            <code>{backupRecoveryCode}</code>
            <button className="cloud-secondary" onClick={() => {
              void navigator.clipboard.writeText(backupRecoveryCode)
                .then(() => setNotice('Backup recovery credential copied. Store it separately from the backup file.'))
                .catch((cause: unknown) => setError(errorMessage(cause, 'Could not copy recovery credential')))
            }}>Copy backup credential</button>
            <button className="cloud-text-button" onClick={() => setBackupRecoveryCode('')}>I saved the credential</button>
          </div>}
          <form onSubmit={(event) => void restoreCloudBackup(event)}>
            <label htmlFor="cloud-backup-file">Encrypted backup file</label>
            <input id="cloud-backup-file" type="file" accept=".avcloud,application/vnd.ashraful-vault.cloud-backup" onChange={(event) => setBackupFile(event.target.files?.[0] ?? null)} required />
            <label htmlFor="cloud-backup-code">Backup recovery credential</label>
            <textarea id="cloud-backup-code" value={backupRestoreCode} onChange={(event) => setBackupRestoreCode(event.target.value)} rows={3} required />
            <label htmlFor="restore-auth-password">Current account password</label>
            <input id="restore-auth-password" type="password" autoComplete="current-password" value={backupPassword} onChange={(event) => setBackupPassword(event.target.value)} required />
            <button className="cloud-primary" type="submit" disabled={busy || !backupFile}>Restore to empty cloud vault</button>
          </form>
        </section>}
        {showLocalMigration && <section className="cloud-backup-tools" aria-label="Import local vault backup">
          <h2>Copy local vault to cloud</h2>
          <p>Choose an existing encrypted .avbackup and its recovery key. The backup is decrypted only in this browser, then its active files are encrypted with the cloud vault key and uploaded. This never edits or deletes local vault data; trashed local files are skipped.</p>
          <form onSubmit={(event) => void importLocalBackup(event)}>
            <label htmlFor="local-vault-backup-file">Encrypted local backup</label>
            <input id="local-vault-backup-file" type="file" accept=".avbackup,application/vnd.ashraful-vault.backup" onChange={(event) => setLocalVaultBackupFile(event.target.files?.[0] ?? null)} required />
            <label htmlFor="local-vault-recovery-key">Local backup recovery key</label>
            <textarea id="local-vault-recovery-key" value={localBackupRecoveryKey} onChange={(event) => setLocalBackupRecoveryKey(event.target.value)} rows={3} required />
            <button className="cloud-primary" type="submit" disabled={busy || !localVaultBackupFile}>Copy and re-encrypt backup contents</button>
          </form>
        </section>}
        {recoveryCodeToSave && <div className="cloud-recovery-box">
          <strong>Save your recovery credential now</strong>
          <p>Anyone with this credential can recover the vault encryption key. It is shown only during initial setup.</p>
          <code>{recoveryCodeToSave}</code>
          <button className="cloud-secondary" onClick={() => {
            void navigator.clipboard.writeText(recoveryCodeToSave)
              .then(() => setNotice('Recovery credential copied. Store it separately from your password manager and cloud account.'))
              .catch((cause: unknown) => setError(errorMessage(cause, 'Could not copy recovery credential')))
          }}>Copy recovery credential</button>
          <button className="cloud-text-button" onClick={() => setRecoveryCodeToSave('')}>I saved it</button>
        </div>}
        {showFolderForm && <form className="cloud-folder-form" onSubmit={(event) => void createFolder(event)}>
          <label htmlFor="new-cloud-folder">Folder name</label>
          <input id="new-cloud-folder" value={folderName} onChange={(event) => setFolderName(event.target.value)} maxLength={120} required autoFocus />
          <button className="cloud-primary" type="submit" disabled={busy}>Create folder</button>
          <button className="cloud-text-button" type="button" onClick={() => setShowFolderForm(false)}>Cancel</button>
        </form>}
        {activeFolderId && <button className="cloud-back cloud-folder-back" onClick={() => setActiveFolderId(activeFolder?.metadata.parentId ?? null)}><ArrowLeft size={15} />Back to parent folder</button>}
        <section className="cloud-list" aria-label="Cloud files and folders">
          {visibleFolders.map((item) => isFolderMetadata(item.metadata) && (
            <article className="cloud-row cloud-folder-row" key={item.record.id}>
              <button className="cloud-folder-open" onClick={() => setActiveFolderId(item.record.id)}>
                <Folder size={18} /><span><strong>{item.metadata.name}</strong><small>Folder</small></span><span className="cloud-row-action">Open</span>
              </button>
              <button className="cloud-icon-action danger" onClick={() => void deleteFolder(item)} disabled={busy} aria-label={`Delete folder ${item.metadata.name}`}><Trash2 size={17} /></button>
            </article>
          ))}
          {visibleFiles.map((item) => isFileMetadata(item.metadata) && (
            <article className="cloud-row" key={item.record.id}>
              <FileIcon size={18} /><span><strong>{item.metadata.name}</strong><small>{item.record.status === 'deleting' ? 'Deletion pending · retry to finish' : `${(item.metadata.bytes / 1024 / 1024).toFixed(2)} MB · ${new Date(item.metadata.modified).toLocaleString()}`}</small></span>
              {item.record.status === 'complete' && <button className="cloud-icon-action" onClick={() => void downloadFile(item)} disabled={busy} aria-label={`Download ${item.metadata.name}`}><Download size={17} /></button>}
              <button className="cloud-icon-action danger" onClick={() => void deleteFile(item)} disabled={busy} aria-label={item.record.status === 'deleting' ? `Retry deletion of ${item.metadata.name}` : `Delete ${item.metadata.name}`} title={item.record.status === 'deleting' ? 'Retry pending deletion' : 'Delete file'}><Trash2 size={17} /></button>
            </article>
          ))}
          {visibleFolders.length === 0 && visibleFiles.length === 0 && <div className="cloud-empty"><Cloud size={24} /><strong>This folder is empty</strong><span>Upload encrypted files or create a folder.</span></div>}
        </section>
        <p className="cloud-owner">{session.user.email} · {items.length} encrypted items</p>
      </section>
    </main>
  )
}
