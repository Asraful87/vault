import { Eye, Folder, FolderOpen, Search, Sparkles, Star, Tag, Trash2, X } from 'lucide-react'
import { formatBytes } from '../../lib/format.ts'
import type { SearchEntity, SearchMatchQuality, SearchMatchReason, SearchResponse, SearchResult } from '../../lib/search/types.ts'
import { FileTypeIcon } from '../FileTypeIcon.tsx'
import { HighlightedText } from './HighlightedText.tsx'
import type { SearchContentProgress } from './useSearchWorkspace.ts'
import './search.css'

export interface SearchResultsPanelProps {
  headingId?: string
  response: SearchResponse
  isDebouncing: boolean
  scopeLabel: string
  searchableCount: number
  contentSearchEnabled: boolean
  onToggleContentSearch: (enabled: boolean) => void
  onClearContentIndex: () => void
  contentIndexing: boolean
  contentProgress: SearchContentProgress
  contentProcessedCount: number
  contentCandidateCount: number
  onOpenFile: (entity: SearchEntity) => void
  onOpenFolder: (entity: SearchEntity) => void
  onEditKeywords: (entity: SearchEntity) => void
  onClearQuery: () => void
}

interface ReasonChip {
  key: string
  kind: 'category' | 'name' | 'alias' | 'folder' | 'content'
  label: string
  detail?: string
  snippet?: string
}

const QUALITY_RANK: Record<SearchMatchQuality, number> = {
  exact: 4,
  phrase: 3,
  prefix: 2,
  partial: 1,
  semantic: 0,
}

function nameReasonLabel(quality: SearchMatchQuality): string {
  if (quality === 'exact') return 'Filename · exact match'
  if (quality === 'phrase') return 'Filename · exact phrase'
  if (quality === 'prefix') return 'Filename · starts with query'
  return 'Filename · contains query'
}

function aliasReasonLabel(quality: SearchMatchQuality): string {
  if (quality === 'exact') return 'exact keyword'
  if (quality === 'phrase') return 'keyword phrase'
  if (quality === 'prefix') return 'keyword prefix'
  return 'keyword contains query'
}

function summarizeReasons(reasons: readonly SearchMatchReason[]): ReasonChip[] {
  const categories = new Map<string, { label: string; labelBn: string; aliases: Set<string>; extensions: Set<string> }>()
  const aliases = new Map<string, { quality: SearchMatchQuality }>()
  let bestName: { quality: SearchMatchQuality } | null = null
  let folderMatch = false
  let contentSnippet: string | undefined
  let hasContent = false

  for (const reason of reasons) {
    if (reason.field === 'category' && reason.categoryId) {
      const existing = categories.get(reason.categoryId) ?? {
        label: reason.categoryLabel ?? reason.categoryId,
        labelBn: reason.categoryLabelBn ?? '',
        aliases: new Set<string>(),
        extensions: new Set<string>(),
      }
      if (reason.matchedAlias) existing.aliases.add(reason.matchedAlias)
      if (reason.matchedExtension) existing.extensions.add(reason.matchedExtension)
      categories.set(reason.categoryId, existing)
      continue
    }
    if (reason.field === 'name') {
      if (!bestName || QUALITY_RANK[reason.quality] > QUALITY_RANK[bestName.quality]) {
        bestName = { quality: reason.quality }
      }
      continue
    }
    if (reason.field === 'alias') {
      const label = reason.matchedAlias ?? 'custom keyword'
      const existing = aliases.get(label)
      if (!existing || QUALITY_RANK[reason.quality] > QUALITY_RANK[existing.quality]) {
        aliases.set(label, { quality: reason.quality })
      }
      continue
    }
    if (reason.field === 'folder') {
      folderMatch = true
      continue
    }
    if (reason.field === 'content') {
      hasContent = true
      if (reason.snippet && contentSnippet === undefined) contentSnippet = reason.snippet
    }
  }

  const chips: ReasonChip[] = []
  for (const [categoryId, category] of categories) {
    const parts: string[] = []
    if (category.aliases.size > 0) parts.push(`via keyword ${[...category.aliases].map((alias) => `“${alias}”`).join(', ')}`)
    if (category.extensions.size > 0) parts.push(`file type ${[...category.extensions].map((extension) => `.${extension}`).join(', ')}`)
    chips.push({
      key: `category:${categoryId}`,
      kind: 'category',
      label: category.labelBn ? `${category.label} · ${category.labelBn}` : category.label,
      detail: `Semantic category match${parts.length ? ` ${parts.join(' · ')}` : ''} — not an exact filename match`,
    })
  }
  if (bestName) {
    chips.push({ key: 'name', kind: 'name', label: nameReasonLabel(bestName.quality) })
  }
  for (const [alias, match] of aliases) {
    chips.push({ key: `alias:${alias}`, kind: 'alias', label: `Keyword “${alias}”`, detail: aliasReasonLabel(match.quality) })
  }
  if (folderMatch) chips.push({ key: 'folder', kind: 'folder', label: 'Folder path match' })
  if (hasContent) {
    chips.push({
      key: 'content',
      kind: 'content',
      label: 'Inside file',
      detail: contentSnippet ? undefined : 'Text found in this document',
      snippet: contentSnippet,
    })
  }
  return chips
}

function resultPathLabel(entity: SearchEntity): string {
  if (!entity.path || entity.path.length === 0) return 'Vault root'
  return entity.path.join(' › ')
}

function ResultRow({
  result,
  tokens,
  onOpenFile,
  onOpenFolder,
  onEditKeywords,
}: {
  result: SearchResult
  tokens: readonly string[]
  onOpenFile: (entity: SearchEntity) => void
  onOpenFolder: (entity: SearchEntity) => void
  onEditKeywords: (entity: SearchEntity) => void
}) {
  const { entity } = result
  const isFolder = entity.kind === 'folder'
  const chips = summarizeReasons(result.reasons)
  const unavailable = Boolean(entity.unavailable)
  const openLabel = isFolder ? `Open folder ${entity.name}` : `Preview ${entity.name}`
  const aliases = entity.aliases && entity.aliases.length > 0 ? entity.aliases : []

  return (
    <li className={`smart-search-result ${unavailable ? 'is-unavailable' : ''}`}>
      <div className="smart-search-result-main">
        <span className="smart-search-result-icon" aria-hidden="true">
          {isFolder
            ? <Folder size={19} />
            : <FileTypeIcon name={entity.name} type={entity.type} />}
        </span>
        <div className="smart-search-result-copy">
          <button
            type="button"
            className="smart-search-result-name"
            onClick={() => (isFolder ? onOpenFolder(entity) : onOpenFile(entity))}
            disabled={unavailable}
            title={unavailable ? entity.unavailable : openLabel}
            aria-label={openLabel}
          >
            <HighlightedText text={entity.name} tokens={tokens} />
          </button>
          <div className="smart-search-result-meta">
            <span className="smart-search-result-path">{resultPathLabel(entity)}</span>
            {!isFolder && entity.size !== undefined && <span>{formatBytes(entity.size)}</span>}
            {isFolder && <span>Folder</span>}
            {entity.starred && <span className="smart-search-badge smart-search-badge--star"><Star size={11} aria-hidden="true" />Starred</span>}
            {entity.trashed && <span className="smart-search-badge smart-search-badge--trash"><Trash2 size={11} aria-hidden="true" />In trash</span>}
            {unavailable && <span className="smart-search-badge smart-search-badge--warn">{entity.unavailable}</span>}
          </div>
          {aliases.length > 0 && (
            <div className="smart-search-result-aliases">
              <Tag size={12} aria-hidden="true" />
              <span>Keywords: {aliases.slice(0, 4).join(' · ')}{aliases.length > 4 ? ` · +${aliases.length - 4} more` : ''}</span>
            </div>
          )}
        </div>
        <div className="smart-search-result-actions">
          <button
            type="button"
            className="smart-search-icon-button"
            onClick={() => onEditKeywords(entity)}
            aria-label={`Edit search keywords for ${entity.name}`}
            title="Add or edit search keywords"
          >
            <Tag size={16} />
          </button>
          <button
            type="button"
            className="smart-search-icon-button"
            onClick={() => (isFolder ? onOpenFolder(entity) : onOpenFile(entity))}
            disabled={unavailable}
            aria-label={openLabel}
            title={openLabel}
          >
            {isFolder ? <FolderOpen size={16} /> : <Eye size={16} />}
          </button>
        </div>
      </div>
      {chips.length > 0 && (
        <ul className="smart-search-reasons" aria-label="Match reasons">
          {chips.map((chip) => (
            <li key={chip.key} className={`smart-search-reason smart-search-reason--${chip.kind}`}>
              {chip.kind === 'category' && <Sparkles size={12} aria-hidden="true" />}
              <span className="smart-search-reason-copy">
                <strong>{chip.label}</strong>
                {chip.detail && <em>{chip.detail}</em>}
                {chip.snippet && (
                  <span className="smart-search-snippet">
                    <HighlightedText text={chip.snippet} tokens={tokens} />
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

/**
 * Accessible, keyboard-friendly search results panel shared by the Local and
 * Cloud vaults. Every dynamic value is rendered as React text (never as HTML),
 * filename highlights are word-segmented spans, and semantic category hits
 * are explicitly labelled as semantic rather than exact filename matches.
 */
export function SearchResultsPanel({
  headingId = 'smart-search-results-heading',
  response,
  isDebouncing,
  scopeLabel,
  searchableCount,
  contentSearchEnabled,
  onToggleContentSearch,
  onClearContentIndex,
  contentIndexing,
  contentProgress,
  contentProcessedCount,
  contentCandidateCount,
  onOpenFile,
  onOpenFolder,
  onEditKeywords,
  onClearQuery,
}: SearchResultsPanelProps) {
  const total = response.totalResults
  const contentPending = contentSearchEnabled
    && searchableCount > 0
    && contentCandidateCount > 0
    && contentProcessedCount < contentCandidateCount
  const lookingInsideFiles = !isDebouncing && total === 0 && (contentIndexing || (contentPending && response.results.length === 0))
  const loading = isDebouncing || lookingInsideFiles

  let countLabel = `${total} ${total === 1 ? 'result' : 'results'} in ${scopeLabel}`
  if (isDebouncing) countLabel = 'Searching…'
  else if (lookingInsideFiles) countLabel = contentIndexing ? 'Looking inside files…' : 'Preparing file search…'

  const toggleCopy = !contentSearchEnabled
    ? 'Off · names, keywords, folders, and smart categories only'
    : contentIndexing
      ? `Indexing ${contentProgress.done} of ${contentProgress.total} eligible files · memory only`
      : contentProcessedCount > 0
        ? `${contentProcessedCount} of ${contentCandidateCount} eligible files checked · memory only`
        : 'On · reads eligible files into memory only, never disk or server'

  const showProgress = contentSearchEnabled && contentIndexing && contentProgress.total > 0
  const failedContent = contentSearchEnabled && contentProcessedCount > 0 && contentProgress.failed > 0 && !contentIndexing

  return (
    <section className="smart-search-results content-section" aria-labelledby={headingId} data-search-panel>
      <div className="smart-search-header">
        <div className="smart-search-heading">
          <p className="smart-search-eyebrow"><Search size={13} aria-hidden="true" /> Smart search</p>
          <div className="smart-search-heading-row">
            <h2 id={headingId}>Search results</h2>
            <span className="smart-search-count" role="status" aria-live="polite">{countLabel}</span>
          </div>
        </div>
        <div className="smart-search-controls">
          <button
            type="button"
            role="switch"
            aria-checked={contentSearchEnabled}
            className={`smart-search-switch ${contentSearchEnabled ? 'is-on' : ''}`}
            onClick={() => onToggleContentSearch(!contentSearchEnabled)}
          >
            <span className="smart-search-switch-track" aria-hidden="true"><span /></span>
            <span className="smart-search-switch-copy">
              <strong>Search inside files</strong>
              <small>{toggleCopy}</small>
            </span>
          </button>
          {(contentProcessedCount > 0 || contentIndexing) && (
            <button type="button" className="smart-search-clear-index" onClick={onClearContentIndex}>
              Clear in-memory index
            </button>
          )}
        </div>
      </div>

      {showProgress && (
        <div className="smart-search-progress" role="status" aria-live="polite">
          <progress
            aria-label="Content search indexing progress"
            max={contentProgress.total}
            value={contentProgress.done}
          />
          <span>
            {contentProgress.done} of {contentProgress.total} checked · {contentProgress.indexed} readable
            {contentProgress.failed > 0 ? ` · ${contentProgress.failed} skipped` : ''}
          </span>
        </div>
      )}
      {failedContent && (
        <p className="smart-search-progress-note">
          {contentProgress.failed} {contentProgress.failed === 1 ? 'file was' : 'files were'} skipped for in-file search
          (unsupported, oversized, damaged, or unavailable). Name, keyword, and category matches still apply.
        </p>
      )}

      {response.semanticCategories.length > 0 && (
        <div className="smart-search-semantic" role="note" aria-label="Smart category interpretation">
          <Sparkles size={14} aria-hidden="true" />
          <span className="smart-search-semantic-label">Smart category</span>
          {response.semanticCategories.map((category) => (
            <span className="smart-search-semantic-chip" key={category.categoryId}>
              <strong>{category.label}</strong>
              <span lang="bn">{category.labelBn}</span>
              <em>
                Semantic category match via “{category.queryAlias}” — not an exact filename match
              </em>
            </span>
          ))}
        </div>
      )}

      {loading && response.results.length === 0 ? (
        <div className="smart-search-state" role="status" aria-live="polite">
          <span className="smart-search-state-icon"><Search size={20} aria-hidden="true" /></span>
          <strong>{isDebouncing ? 'Searching your vault…' : 'Looking inside eligible files…'}</strong>
          <span>
            {isDebouncing
              ? 'Normalizing names, keywords, and smart categories.'
              : 'Reading only supported text, Office, and text-based PDF files within the in-memory limits.'}
          </span>
        </div>
      ) : response.results.length > 0 ? (
        <ol className="smart-search-list" aria-label={`Search results for ${response.query}`}>
          {response.results.map((result) => (
            <ResultRow
              key={`${result.entity.kind}:${result.entity.id}`}
              result={result}
              tokens={response.tokens}
              onOpenFile={onOpenFile}
              onOpenFolder={onOpenFolder}
              onEditKeywords={onEditKeywords}
            />
          ))}
        </ol>
      ) : !isDebouncing && !lookingInsideFiles ? (
        <div className="smart-search-state" role="status">
          <span className="smart-search-state-icon"><Search size={20} aria-hidden="true" /></span>
          {searchableCount === 0 ? (
            <>
              <strong>Nothing to search in {scopeLabel}</strong>
              <span>Upload or restore items here, or switch to another section to search the rest of the vault.</span>
            </>
          ) : (
            <>
              <strong>No results for “{response.query.trim()}”</strong>
              <span>
                Try a shorter prefix, a different spelling, a custom keyword, or a smart category such as
                “birth certificate”, “NID”, “passport”, “resume”, or “জীবনবৃত্তান্ত”.
                {contentSearchEnabled
                  ? contentCandidateCount === 0
                    ? ' No files in this view support in-file text search.'
                    : ' In-file search reads text, Office, and text-based PDF files only.'
                  : contentCandidateCount > 0
                    ? ' Turn on “Search inside files” to look inside readable documents.'
                    : ' Media and binary files are matched by name, keyword, and category only.'}
              </span>
              <div className="smart-search-state-actions">
                <button type="button" className="smart-search-secondary-button" onClick={onClearQuery}>
                  <X size={14} aria-hidden="true" />Clear search
                </button>
                {!contentSearchEnabled && contentCandidateCount > 0 && (
                  <button
                    type="button"
                    className="smart-search-secondary-button"
                    onClick={() => onToggleContentSearch(true)}
                  >
                    <Search size={14} aria-hidden="true" />Search inside {contentCandidateCount} eligible {contentCandidateCount === 1 ? 'file' : 'files'}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}
    </section>
  )
}
