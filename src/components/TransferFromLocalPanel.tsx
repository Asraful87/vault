import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { HardDrive, LockKeyhole, X } from 'lucide-react'
import { Modal } from './Modal'
import { unlockLocalVault, listEncryptedRecords } from '../lib/localVault'
import { createLocalTransferSource } from '../lib/localTransferSource'
import type { LocalTransferSource } from '../lib/transferTypes'
import { createCloudTransferGateway, fetchCloudTransport } from '../lib/cloudTransfer'
import { runTransfer } from '../lib/transferEngine'
import { buildTransferPlan } from '../lib/transferPlanner'
import type { DecryptedCloudItem } from '../lib/transferTypes'
import {
  buildAvatarPairs,
  buildRetrySelection,
  buildTransferTree,
  collectAncestorIds,
  collectDescendantIds,
  partitionNodes,
  selectAllNodes,
  summarizePlan,
  toggleNodeSelection,
  type TransferTreeNode,
} from '../lib/transferPanel'
import { CLOUD_LOCK_EVENT, CLOUD_UNAUTHORIZED_EVENT } from '../lib/cloudApi'
import type { TransferNode, TransferPlan, TransferProgressSnapshot, TransferRunResult } from '../lib/transferTypes'
import '../transferPanel.css'

interface Props {
  open: boolean
  onClose: () => void
  ownerId: string
  cloudKey: CryptoKey
  getAccessToken: () => string | null
  cloudItems: DecryptedCloudItem[]
  onTransferred?: () => void | Promise<void>
}

const PHASES = ['unlock', 'browse', 'running', 'result'] as const
type Phase = (typeof PHASES)[number]

function formatBytes(value: number): string {
  if (value === 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

function leafCount(nodes: readonly TransferNode[], parentId: string | null): number {
  return nodes.filter((node) => node.parentId === parentId).length
}

export function TransferFromLocalPanel({
  open,
  onClose,
  ownerId,
  cloudKey,
  getAccessToken,
  cloudItems,
  onTransferred,
}: Props) {
  const [phase, setPhase] = useState<Phase>('unlock')
  const [localPassword, setLocalPassword] = useState('')
  const [unlockError, setUnlockError] = useState('')
  const [unlocking, setUnlocking] = useState(false)
  const [source, setSource] = useState<LocalTransferSource | null>(null)
  const [nodes, setNodes] = useState<TransferNode[]>([])
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [pendingRetryIds, setPendingRetryIds] = useState<string[] | null>(null)
  const [plan, setPlan] = useState<TransferPlan | null>(null)
  const [planLoading, setPlanLoading] = useState(false)
  const [planError, setPlanError] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [avatarPreviewUrls, setAvatarPreviewUrls] = useState<Record<string, string>>({})
  const [result, setResult] = useState<TransferRunResult | null>(null)
  const [progress, setProgress] = useState<TransferProgressSnapshot | null>(null)
  const [currentName, setCurrentName] = useState('')
  const [cancelConfirm, setCancelConfirm] = useState(false)
  const [running, setRunning] = useState(false)
  const [notice, setNotice] = useState('')
  const [banner, setBanner] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const objectUrlsRef = useRef<string[]>([])
  const mountedRef = useRef(true)

  const cleanupLocal = () => {
    abortRef.current?.abort()
    abortRef.current = null
    if (source) {
      try { source.close() } catch { /* already closed */ }
    }
    setSource(null)
    setNodes([])
    setSelection(new Set())
    setPlan(null)
    setPlanLoading(false)
    setPlanError('')
    setProgress(null)
    setCurrentName('')
    setRunning(false)
    setCancelConfirm(false)
    setNotice('')
    setBanner('')
    setResult(null)
    for (const url of objectUrlsRef.current) {
      try { URL.revokeObjectURL(url) } catch { /* already revoked */ }
    }
    objectUrlsRef.current = []
    setAvatarPreviewUrls({})
    setPendingRetryIds(null)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cleanupLocal()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!open) return
    const onLock = () => {
      cleanupLocal()
      setPhase('unlock')
      onClose()
    }
    const onUnauthorized = () => {
      cleanupLocal()
      setPhase('unlock')
      setBanner('Your cloud session has expired. Please sign in again.')
    }
    window.addEventListener(CLOUD_LOCK_EVENT, onLock)
    window.addEventListener(CLOUD_UNAUTHORIZED_EVENT, onUnauthorized)
    return () => {
      window.removeEventListener(CLOUD_LOCK_EVENT, onLock)
      window.removeEventListener(CLOUD_UNAUTHORIZED_EVENT, onUnauthorized)
    }
  }, [open, onClose])

  const avatarPairs = useMemo(() => buildAvatarPairs(nodes), [nodes])

  // Load avatar previews (small, in memory) for paired avatars.
  useEffect(() => {
    if (!source) return
    let cancelled = false
    const urls: string[] = []
    const load = async () => {
      const previews: Record<string, string> = {}
      for (const pair of buildAvatarPairs(nodes)) {
        if (pair.status !== 'paired' || !pair.avatar) continue
        try {
          const bytes = await source.readFileBytes(pair.avatar, 8 * 1024 * 1024)
          if (cancelled) return
          const blob = new Blob([bytes as unknown as BlobPart], { type: pair.avatar.type || 'image/webp' })
          const url = URL.createObjectURL(blob)
          urls.push(url)
          previews[pair.avatar.id] = url
        } catch {
          // Preview is optional.
        }
      }
      if (!cancelled) {
        objectUrlsRef.current.push(...urls)
        setAvatarPreviewUrls(previews)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [source, nodes])

  // Pre-select retry IDs once nodes are available after unlock.
  useEffect(() => {
    if (phase !== 'browse' || !nodes.length || !pendingRetryIds) return
    const available = new Set(nodes.map((node) => node.id))
    const next = new Set<string>()
    for (const id of pendingRetryIds) {
      if (available.has(id)) next.add(id)
    }
    // Include ancestors automatically via collectAncestorIds.
    const expanded = collectAncestorIds(nodes, [...next])
    setSelection(new Set(expanded))
    setPendingRetryIds(null)
  }, [phase, nodes, pendingRetryIds])

  // Build the plan automatically when selection changes.
  useEffect(() => {
    if (phase !== 'browse' || !source) return
    if (selection.size === 0) {
      setPlan(null)
      setPlanLoading(false)
      setPlanError('')
      return
    }
    let cancelled = false
    setPlanLoading(true)
    setPlanError('')
    const selectedIds = [...selection]
    buildTransferPlan(source, cloudItems, { selectedIds, ownerId })
      .then((next) => {
        if (cancelled) return
        setPlan(next)
        setPlanLoading(false)
      })
      .catch((error) => {
        if (cancelled) return
        setPlanError(error instanceof Error ? error.message : String(error))
        setPlanLoading(false)
      })
    return () => { cancelled = true }
  }, [phase, source, selection, cloudItems, ownerId])

  const { ordinary } = useMemo(() => partitionNodes(nodes), [nodes])
  const tree = useMemo(() => buildTransferTree(ordinary), [ordinary])

  const handleUnlock = async (event: FormEvent) => {
    event.preventDefault()
    setUnlocking(true)
    setUnlockError('')
    try {
      const key = await unlockLocalVault(localPassword)
      const records = await listEncryptedRecords()
      const created = await createLocalTransferSource({ key, records, ownerId })
      setSource(created)
      setNodes(created.listNodes())
      setLocalPassword('')
      setPhase('browse')
      setNotice('Local vault unlocked. It stays in memory only while this panel is open.')
    } catch (error) {
      setUnlockError(error instanceof Error ? error.message : String(error))
    } finally {
      setUnlocking(false)
    }
  }

  const handleToggle = (id: string) => {
    setSelection((current) => toggleNodeSelection(nodes, current, id))
  }

  const handleSelectAll = () => {
    setSelection(selectAllNodes(nodes, { includeAvatars: true }))
  }

  const handleSelectNone = () => {
    setSelection(new Set())
  }

  const handleStart = async () => {
    if (!source || !plan || plan.createOperations.length === 0) return
    const controller = new AbortController()
    abortRef.current = controller
    setRunning(true)
    setProgress(null)
    setCancelConfirm(false)
    setPhase('running')
    const gateway = createCloudTransferGateway({
      ownerId,
      cloudKey,
      getAccessToken,
      transport: fetchCloudTransport(),
    })
    try {
      const next = await runTransfer({
        source,
        cloud: gateway,
        selectedIds: plan.selectedIds,
        existingItems: cloudItems,
        ownerId,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === 'progress') setProgress(event.progress)
          if (event.type === 'item-start') {
            setCurrentName(event.operation.node.name)
            setProgress(event.progress)
          }
        },
        onSessionLost: (message) => {
          setBanner(message)
        },
      })
      setResult(next)
      setProgress(null)
      setCurrentName('')
      setPhase('result')
      if (next.status === 'completed' || next.status === 'partial') {
        try { await onTransferred?.() } catch { /* refresh failure is non-fatal */ }
      }
    } catch (error) {
      setResult(null)
      setBanner(error instanceof Error ? error.message : String(error))
      setPhase('result')
    } finally {
      setRunning(false)
      abortRef.current = null
      // Clear the Local unlocked state on completion, per the transfer contract.
      cleanupLocal()
    }
  }

  const handleCancelRequest = () => {
    setCancelConfirm(true)
  }

  const handleCancelConfirm = () => {
    abortRef.current?.abort()
    setCancelConfirm(false)
  }

  const handleCancelDismiss = () => {
    setCancelConfirm(false)
  }

  const handleClose = () => {
    cleanupLocal()
    setPhase('unlock')
    onClose()
  }

  const handleRetryFailed = () => {
    if (!result) return
    const retryIds = buildRetrySelection(result, nodes.length ? nodes : [])
    if (retryIds.length === 0) return
    setPendingRetryIds(retryIds)
    cleanupLocal()
    setPhase('unlock')
    setNotice('Re-enter your Local password to retry the failed items. Completed items will be skipped.')
  }

  if (!open) return null

  const summary = plan ? summarizePlan(plan) : null

  return (
    <Modal labelledBy="transfer-local-title" onClose={handleClose} className="transfer-panel-dialog">
      <div className="transfer-panel">
        <header className="transfer-panel-header">
          <div>
            <p className="transfer-panel-eyebrow">LOCAL TO CLOUD</p>
            <h2 id="transfer-local-title">Transfer from Local Vault</h2>
          </div>
          <button type="button" className="transfer-panel-close" onClick={handleClose} aria-label="Close transfer panel">
            <X size={18} />
          </button>
        </header>

        {banner && <div className="transfer-panel-banner" role="alert">{banner}</div>}
        {notice && <div className="transfer-panel-notice" role="status">{notice}</div>}

        {phase === 'unlock' && (
          <section className="transfer-panel-section">
            <p className="transfer-panel-copy">
              Unlock your Local Vault with its master password. The Local key is kept only in memory and is never
              persisted or mixed with the Cloud key. Avatars and ordinary files are never uploaded as plaintext.
            </p>
            <form onSubmit={(event) => void handleUnlock(event)} className="transfer-panel-form">
              <label htmlFor="transfer-local-password">Local vault master password</label>
              <input
                id="transfer-local-password"
                type="password"
                autoComplete="off" data-lpignore="true" data-1p-ignore data-bwignore data-bwignore
                value={localPassword}
                onChange={(event) => setLocalPassword(event.target.value)}
                disabled={unlocking}
                required
              />
              {unlockError && <div className="transfer-panel-error" role="alert">{unlockError}</div>}
              <div className="transfer-panel-actions">
                <button type="submit" className="ds-button ds-button--primary" disabled={unlocking || !localPassword}>
                  <LockKeyhole size={16} />{unlocking ? 'Unlocking…' : 'Unlock Local Vault'}
                </button>
                <button type="button" className="ds-button ds-button--ghost" onClick={handleClose} disabled={unlocking}>
                  Cancel
                </button>
              </div>
            </form>
          </section>
        )}

        {phase === 'browse' && (
          <section className="transfer-panel-section">
            <div className="transfer-panel-toolbar">
              <button type="button" className="ds-button ds-button--secondary" onClick={handleSelectAll}>Select all</button>
              <button type="button" className="ds-button ds-button--ghost" onClick={handleSelectNone}>Select none</button>
              <span className="transfer-panel-selection">{selection.size} selected</span>
            </div>

            <div className="transfer-panel-body">
              <div className="transfer-panel-tree">
                {avatarPairs.filter((pair) => pair.status === 'paired').map((pair) => (
                  <div key={pair.avatar.id} className="transfer-avatar-card">
                    <div className="transfer-avatar-preview">
                      {avatarPreviewUrls[pair.avatar.id] ? (
                        <img src={avatarPreviewUrls[pair.avatar.id]} alt="Local avatar" />
                      ) : (
                        <HardDrive size={24} />
                      )}
                    </div>
                    <div className="transfer-avatar-copy">
                      <strong>Local avatar</strong>
                      <small>Avatar + pointer transferred together. Ordinary files cannot expose it.</small>
                    </div>
                    <label className="transfer-avatar-select">
                      <input
                        type="checkbox"
                        checked={selection.has(pair.avatar.id) || selection.has(pair.pointer!.id)}
                        onChange={() => handleToggle(pair.avatar.id)}
                      />
                      <span>Select</span>
                    </label>
                  </div>
                ))}
                {avatarPairs.some((pair) => pair.status !== 'paired') && (
                  <div className="transfer-panel-warning">
                    Some avatar records are incomplete and will be skipped.
                  </div>
                )}
                <TransferTree
                  tree={tree}
                  nodes={nodes}
                  selection={selection}
                  expanded={expanded}
                  setExpanded={setExpanded}
                  onToggle={handleToggle}
                />
              </div>

              <aside className="transfer-panel-summary">
                <h3>Pre-transfer summary</h3>
                {planLoading && <p className="transfer-panel-muted">Updating summary…</p>}
                {planError && <p className="transfer-panel-error">{planError}</p>}
                {!planLoading && !plan && selection.size === 0 && (
                  <p className="transfer-panel-muted">Select Local items to see a transfer summary.</p>
                )}
                {summary && (
                  <dl className="transfer-summary-list">
                    <div><dt>Selected items</dt><dd>{summary.includedCount}</dd></div>
                    <div><dt>Folders</dt><dd>{summary.folderCount}</dd></div>
                    <div><dt>Files</dt><dd>{summary.fileCount}</dd></div>
                    <div><dt>Total size</dt><dd>{formatBytes(summary.totalBytes)}</dd></div>
                    <div><dt>Will transfer</dt><dd>{summary.createCount} · {formatBytes(summary.pendingBytes)}</dd></div>
                    <div><dt>Already in Cloud</dt><dd>{summary.alreadyTransferredCount}</dd></div>
                    <div><dt>Duplicates</dt><dd>{summary.duplicateCount}</dd></div>
                    <div><dt>Conflicts</dt><dd>{summary.conflictCount}</dd></div>
                    <div><dt>Unsupported</dt><dd>{summary.unsupportedCount}</dd></div>
                    <div><dt>Blocked</dt><dd>{summary.blockedCount}</dd></div>
                    <div><dt>Trashed excluded</dt><dd>{summary.excludedTrashedCount}</dd></div>
                  </dl>
                )}
                {summary && summary.warnings.length > 0 && (
                  <ul className="transfer-panel-warnings">
                    {summary.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                )}
                {summary && (summary.unsupportedItems.length > 0 || summary.conflictItems.length > 0 || summary.blockedItems.length > 0) && (
                  <div className="transfer-panel-warning">
                    Review the items above before confirming. Conflicts and blocked items are never overwritten.
                  </div>
                )}
              </aside>
            </div>

            <div className="transfer-panel-actions">
              <button
                type="button"
                className="ds-button ds-button--primary"
                disabled={!plan || planLoading || plan.createOperations.length === 0 || running}
                onClick={() => void handleStart()}
              >
                Transfer {plan?.createOperations.length ?? 0} item(s)
              </button>
              <button type="button" className="ds-button ds-button--ghost" onClick={handleClose}>
                Cancel
              </button>
            </div>
          </section>
        )}

        {phase === 'running' && (
          <section className="transfer-panel-section">
            <h3>Transferring…</h3>
            <p className="transfer-panel-copy">Current item: {currentName || 'Preparing…'}</p>
            {progress && (
              <div className="transfer-progress">
                <span>{progress.bytesUploaded} of {progress.bytesTotal} bytes · {progress.itemsDone} of {progress.itemsTotal} items</span>
                <progress value={progress.bytesUploaded} max={progress.bytesTotal || 1} />
                <span>{progress.succeeded} done · {progress.skipped} skipped · {progress.failed} failed · {progress.blocked} blocked</span>
              </div>
            )}
            <div className="transfer-panel-actions">
              <button type="button" className="ds-button ds-button--danger" onClick={handleCancelRequest} disabled={cancelConfirm}>
                {cancelConfirm ? 'Confirm cancel below' : 'Cancel transfer'}
              </button>
            </div>
            {cancelConfirm && (
              <div className="transfer-panel-confirm" role="dialog" aria-label="Confirm cancel transfer">
                <p>Cancel the transfer? Items already completed stay in Cloud; the in-flight upload is cancelled and cleaned up.</p>
                <div className="transfer-panel-actions">
                  <button type="button" className="ds-button ds-button--danger" onClick={handleCancelConfirm}>Confirm cancel</button>
                  <button type="button" className="ds-button ds-button--ghost" onClick={handleCancelDismiss}>Keep transferring</button>
                </div>
              </div>
            )}
          </section>
        )}

        {phase === 'result' && result && (
          <section className="transfer-panel-section">
            <h3>Transfer result: {result.status}</h3>
            <dl className="transfer-summary-list">
              <div><dt>Completed</dt><dd>{result.completedIds.length}</dd></div>
              <div><dt>Skipped</dt><dd>{result.skippedIds.length}</dd></div>
              <div><dt>Failed</dt><dd>{result.failures.length}</dd></div>
              <div><dt>Bytes transferred</dt><dd>{formatBytes(result.bytesTransferred)}</dd></div>
              <div><dt>Blocked</dt><dd>{result.blockedIds.length}</dd></div>
              <div><dt>Conflicts</dt><dd>{result.conflictIds.length}</dd></div>
              <div><dt>Unsupported</dt><dd>{result.unsupportedIds.length}</dd></div>
            </dl>
            {result.failures.length > 0 && (
              <ul className="transfer-panel-failures">
                {result.failures.map((failure) => (
                  <li key={failure.id}>
                    <strong>{failure.name}</strong> — {failure.code}: {failure.error}
                  </li>
                ))}
              </ul>
            )}
            {result.warnings.length > 0 && (
              <ul className="transfer-panel-warnings">
                {result.warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            )}
            <div className="transfer-panel-actions">
              {result.failures.length > 0 && (
                <button type="button" className="ds-button ds-button--primary" onClick={handleRetryFailed}>
                  Retry failed ({result.failures.length})
                </button>
              )}
              <button type="button" className="ds-button ds-button--ghost" onClick={handleClose}>
                Close
              </button>
            </div>
          </section>
        )}

        {phase === 'result' && !result && (
          <section className="transfer-panel-section">
            <p className="transfer-panel-error">{banner || 'The transfer did not finish.'}</p>
            <div className="transfer-panel-actions">
              <button type="button" className="ds-button ds-button--ghost" onClick={handleClose}>Close</button>
            </div>
          </section>
        )}
      </div>
    </Modal>
  )
}

function TransferTree({
  tree,
  nodes,
  selection,
  expanded,
  setExpanded,
  onToggle,
}: {
  tree: TransferTreeNode[]
  nodes: TransferNode[]
  selection: Set<string>
  expanded: Set<string>
  setExpanded: (value: Set<string> | ((current: Set<string>) => Set<string>)) => void
  onToggle: (id: string) => void
}) {
  const toggleExpanded = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const renderNode = (treeNode: TransferTreeNode) => {
    const node = treeNode.node
    const checked = selection.has(node.id)
    const descendantIds = collectDescendantIds(nodes, node.id)
    const selectableDescendants = [...descendantIds].filter((id) => {
      const candidate = nodes.find((entry) => entry.id === id)
      return candidate !== undefined && !candidate.trashed
    })
    const indeterminate = !checked && selectableDescendants.some((id) => selection.has(id))
    const hasChildren = treeNode.children.length > 0
    const isExpanded = expanded.has(node.id)
    return (
      <div key={node.id} className="transfer-tree-node" style={{ paddingLeft: `${treeNode.depth * 16}px` }}>
        <div className="transfer-tree-row">
          <button
            type="button"
            className="transfer-tree-toggle"
            onClick={() => hasChildren && toggleExpanded(node.id)}
            disabled={!hasChildren}
            aria-label={hasChildren ? (isExpanded ? 'Collapse' : 'Expand') : 'Leaf'}
          >
            {hasChildren ? (isExpanded ? '▾' : '▸') : '•'}
          </button>
          <label className="transfer-tree-label">
            <input
              type="checkbox"
              checked={checked}
              ref={(element) => {
                if (element) element.indeterminate = indeterminate
              }}
              onChange={() => onToggle(node.id)}
              disabled={node.trashed}
            />
            <span className={node.trashed ? 'transfer-tree-trashed' : ''}>
              {node.kind === 'folder' ? '📁' : '📄'} {node.name}
              {node.trashed && <small> (trashed — excluded)</small>}
              {!node.chunked && node.kind === 'file' && <small> (unsupported)</small>}
            </span>
          </label>
          <span className="transfer-tree-meta">
            {node.kind === 'file' ? formatBytes(node.bytes) : `${leafCount(nodes, node.id)} items`}
          </span>
        </div>
        {hasChildren && isExpanded && (
          <div className="transfer-tree-children">
            {treeNode.children.map((child) => renderNode(child))}
          </div>
        )}
      </div>
    )
  }

  return <div className="transfer-tree">{tree.map((node) => renderNode(node))}</div>
}
