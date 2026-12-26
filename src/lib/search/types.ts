export type SearchEntityKind = 'file' | 'folder'

export type SearchMatchField = 'name' | 'alias' | 'category' | 'folder' | 'content'

export type SearchMatchQuality = 'exact' | 'prefix' | 'partial' | 'phrase' | 'semantic'

export interface SearchEntity {
  id: string
  kind: SearchEntityKind
  name: string
  type?: string
  parentId?: string
  /** Display path of ancestor folder names, from vault root to the direct parent. */
  path?: readonly string[]
  /** Custom, user-authored aliases stored inside encrypted metadata. */
  aliases?: readonly string[]
  size?: number
  modified?: string
  starred?: boolean
  trashed?: boolean
  /** Present when the item exists but cannot currently be previewed/indexed. */
  unavailable?: string
  /** False for items that must never be read for content search (for example cloud trash). */
  contentEligible?: boolean
}

export type SemanticMatchVia = 'alias' | 'extension'

export interface ResolvedSemanticCategory {
  categoryId: string
  label: string
  labelBn: string
  /** Query token indexes covered by this category alias. */
  queryTokenIndexes: readonly number[]
  /** Alias phrase the user effectively searched for, if any. */
  queryAlias?: string
}

export interface SemanticCategoryMatch {
  categoryId: string
  label: string
  labelBn: string
  matchedAlias?: string
  matchedExtension?: string
  via: SemanticMatchVia
}

export interface SearchMatchReason {
  field: SearchMatchField
  quality: SearchMatchQuality
  /** Query tokens that matched through this reason. */
  tokens: readonly string[]
  /** Present when the user's query activated a category alias. */
  categoryId?: string
  categoryLabel?: string
  categoryLabelBn?: string
  matchedAlias?: string
  matchedExtension?: string
  /** Internal marker for semantic matches produced by the category registry. */
  via?: SemanticMatchVia
  /** Short plain-text excerpt around a content hit. Never rendered as HTML. */
  snippet?: string
}

export interface SearchResult {
  entity: SearchEntity
  score: number
  reasons: readonly SearchMatchReason[]
}

export interface SearchResponse {
  query: string
  normalizedQuery: string
  tokens: readonly string[]
  semanticCategories: readonly ResolvedSemanticCategory[]
  results: readonly SearchResult[]
  /** Total matches before the `limit` slice was applied. */
  totalResults: number
}

export interface SearchWeights {
  name: number
  alias: number
  category: number
  folder: number
  content: number
  exactNameBonus: number
  exactAliasBonus: number
  semanticBonus: number
  allTokensInNameBonus: number
}

export const DEFAULT_SEARCH_WEIGHTS: SearchWeights = {
  name: 1000,
  alias: 900,
  category: 760,
  folder: 420,
  content: 560,
  exactNameBonus: 1200,
  exactAliasBonus: 1000,
  semanticBonus: 300,
  allTokensInNameBonus: 260,
}

export type ContentIndexStatus = 'indexed' | 'truncated' | 'unsupported' | 'oversized' | 'error'

export type ContentSourceKind = 'text' | 'docx' | 'xlsx' | 'pptx' | 'pdf'

export interface ContentIndexLookup {
  get(id: string): ContentIndexEntry | undefined
}

export interface ContentIndexEntry {
  id: string
  signature: string
  status: ContentIndexStatus
  kind?: ContentSourceKind
  /** Bounded plaintext text extracted in memory for search snippets. */
  text: string
  normalizedText: string
  tokenSet: ReadonlySet<string>
  truncated: boolean
  reason?: string
  bytesRead?: number
}
