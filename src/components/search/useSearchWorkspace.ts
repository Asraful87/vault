import { useEffect, useMemo, useRef, useState } from 'react'
import {
  SEARCH_CONTENT_LIMITS,
  contentFailureEntry,
  createContentIndexStore,
  indexContentSource,
  isContentIndexEligible,
  selectContentIndexCandidates,
  type ContentIndexStore,
} from '../../lib/search/content.ts'
import { createSearchIndex } from '../../lib/search/engine.ts'
import { isPreviewAbort, type PreviewReader } from '../../lib/previewReader.ts'
import type { ContentIndexEntry, SearchEntity, SearchResponse } from '../../lib/search/types.ts'

export interface UseSearchWorkspaceOptions {
  /** False while locked, signed out, or switched away from this vault. Clears the index. */
  active: boolean
  entities: readonly SearchEntity[]
  query: string
  contentSearchEnabled: boolean
  /**
   * Returns a bounded PreviewReader for an eligible file, or null when the
   * file is no longer available. Must not download/decrypt until read.
   */
  openContentReader: (entity: SearchEntity) => PreviewReader | null
  debounceMs?: number
}

export interface SearchContentProgress {
  done: number
  total: number
  indexed: number
  failed: number
}

export interface SearchWorkspace {
  debouncedQuery: string
  isDebouncing: boolean
  response: SearchResponse
  contentIndexing: boolean
  contentProgress: SearchContentProgress
  contentProcessedCount: number
  contentCandidateCount: number
  clearContentIndex: () => void
}

const EMPTY_PROGRESS: SearchContentProgress = { done: 0, total: 0, indexed: 0, failed: 0 }
const EMPTY_RESPONSE: SearchResponse = {
  query: '',
  normalizedQuery: '',
  tokens: [],
  semanticCategories: [],
  results: [],
  totalResults: 0,
}

/**
 * Shared in-memory search lifecycle for Local and Cloud vaults. Precomputes
 * normalized field indexes once per entity-list change, debounces query
 * updates, and only indexes file contents after explicit opt-in. Every index
 * and any in-flight content read is discarded when `active` becomes false or
 * the component unmounts. Nothing is written to Web Storage, IndexedDB, or
 * the network by this hook beyond the caller's own bounded PreviewReader.
 */
export function useSearchWorkspace(options: UseSearchWorkspaceOptions): SearchWorkspace {
  const { active, entities, query, contentSearchEnabled, debounceMs = 120 } = options
  const [debouncedQuery, setDebouncedQuery] = useState(query)
  const [store] = useState<ContentIndexStore>(() => createContentIndexStore())
  const [revision, setRevision] = useState(0)
  const [contentIndexing, setContentIndexing] = useState(false)
  const [contentProgress, setContentProgress] = useState<SearchContentProgress>(EMPTY_PROGRESS)
  const openContentReaderRef = useRef(options.openContentReader)

  useEffect(() => {
    openContentReaderRef.current = options.openContentReader
  }, [options.openContentReader])

  useEffect(() => {
    if (!active) {
      // Clear the debounced value asynchronously when the vault is inactive;
      // the effective query is already empty during the same render.
      const timer = window.setTimeout(() => setDebouncedQuery(''), 0)
      return () => window.clearTimeout(timer)
    }
    const delay = query.trim() ? Math.max(0, debounceMs) : 0
    const timer = window.setTimeout(() => setDebouncedQuery(query), delay)
    return () => window.clearTimeout(timer)
  }, [active, debounceMs, query])

  // Drop the in-memory index when the hook unmounts (for example switching
  // between Local and Cloud vaults).
  useEffect(() => () => {
    store.clear()
  }, [store])

  const searchIndex = useMemo(() => createSearchIndex(active ? entities : []), [active, entities])

  const eligibleEntities = useMemo(
    () => (active ? entities.filter((entity) => isContentIndexEligible(entity)) : []),
    [active, entities],
  )

  const effectiveQuery = active ? (query.trim() ? debouncedQuery : '') : ''
  const debouncedHasQuery = effectiveQuery.trim().length > 0

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()

    const stopProgress = () => {
      if (cancelled) return
      setContentIndexing(false)
      setContentProgress(EMPTY_PROGRESS)
    }

    const clearStore = () => {
      if (store.size === 0) return
      store.clear()
      if (!cancelled) setRevision((value) => value + 1)
    }

    const worker = async (candidates: readonly SearchEntity[], state: { cursor: number; done: number; indexed: number; failed: number }) => {
      while (!cancelled && !controller.signal.aborted) {
        const index = state.cursor
        state.cursor += 1
        if (index >= candidates.length) return
        const entity = candidates[index]
        try {
          const reader = openContentReaderRef.current(entity)
          if (!reader) {
            state.failed += 1
            store.set(contentFailureEntry(entity, 'error', 'This file is no longer available for content search.'))
          } else {
            const entry = await indexContentSource({ entity, reader, signal: controller.signal })
            if (cancelled || controller.signal.aborted) return
            store.set(entry)
            if (entry.status === 'indexed' || entry.status === 'truncated') state.indexed += 1
            else state.failed += 1
          }
        } catch (cause) {
          if (cancelled || controller.signal.aborted || isPreviewAbort(cause)) return
          state.failed += 1
          store.set(contentFailureEntry(entity, 'error', 'This file could not be read for content search.'))
        }
        if (cancelled || controller.signal.aborted) return
        state.done += 1
        setRevision((value) => value + 1)
        setContentProgress({
          done: state.done,
          total: candidates.length,
          indexed: state.indexed,
          failed: state.failed,
        })
      }
    }

    const run = async () => {
      if (!active) {
        clearStore()
        stopProgress()
        return
      }

      // Drop cached content for removed files before planning work. Modified
      // files keep their old signature and are re-indexed by the candidate
      // selector below.
      const current = new Map(eligibleEntities.map((entity) => [entity.id, entity]))
      let pruned = false
      for (const entry of [...store.values()]) {
        if (!current.has(entry.id)) {
          store.delete(entry.id)
          pruned = true
        }
      }
      if (pruned && !cancelled) setRevision((value) => value + 1)

      if (!contentSearchEnabled) {
        // Turning "search inside files" off discards decrypted text as well.
        clearStore()
        stopProgress()
        return
      }

      if (!debouncedHasQuery || eligibleEntities.length === 0) {
        stopProgress()
        return
      }

      const candidates = selectContentIndexCandidates(eligibleEntities, store)
      if (candidates.length === 0) {
        stopProgress()
        return
      }

      const state = { cursor: 0, done: 0, indexed: 0, failed: 0 }
      const total = candidates.length
      const concurrency = Math.max(1, Math.min(SEARCH_CONTENT_LIMITS.concurrency, total))
      setContentIndexing(true)
      setContentProgress({ done: 0, total, indexed: 0, failed: 0 })

      await Promise.all(Array.from({ length: concurrency }, () => worker(candidates, state)))
      if (cancelled || controller.signal.aborted) return
      setContentIndexing(false)
      setContentProgress({ done: state.done, total, indexed: state.indexed, failed: state.failed })
    }

    void run()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [active, contentSearchEnabled, debouncedHasQuery, effectiveQuery, eligibleEntities, store])

  const processedCount = useMemo(() => {
    void revision
    if (!active || !contentSearchEnabled) return 0
    let count = 0
    for (const entity of eligibleEntities) {
      if (store.get(entity.id)) count += 1
    }
    return count
  }, [active, contentSearchEnabled, eligibleEntities, revision, store])

  const response = useMemo(() => {
    void revision
    if (!active || !effectiveQuery.trim()) return EMPTY_RESPONSE
    return searchIndex.search(effectiveQuery, {
      content: store,
      includeContent: contentSearchEnabled,
    })
  }, [active, contentSearchEnabled, effectiveQuery, revision, searchIndex, store])

  const clearContentIndex = useMemo(() => () => {
    if (store.size > 0) {
      store.clear()
      setRevision((value) => value + 1)
    }
    setContentIndexing(false)
    setContentProgress(EMPTY_PROGRESS)
  }, [store])

  return {
    debouncedQuery: effectiveQuery,
    isDebouncing: active && Boolean(query.trim()) && query !== debouncedQuery,
    response,
    contentIndexing,
    contentProgress,
    contentProcessedCount: processedCount,
    contentCandidateCount: eligibleEntities.length,
    clearContentIndex,
  }
}

export type { ContentIndexEntry }
