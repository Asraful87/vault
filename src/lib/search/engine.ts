import { extensionOf } from '../filePreview.ts'
import { normalizeCustomKeywords } from './keywords.ts'
import {
  containsPhrase,
  matchToken,
  matchTokenInField,
  matchTokenInSet,
  normalizeSearchText,
  queryTokens,
  tokenQualityValue,
  tokenizeNormalized,
} from './normalize.ts'
import { contentSignatureForEntity } from './content.ts'
import { matchSemanticCategories, resolveSemanticCategories, type SemanticCandidateTokens } from './registry.ts'
import {
  DEFAULT_SEARCH_WEIGHTS,
  type ContentIndexLookup,
  type SearchEntity,
  type SearchMatchField,
  type SearchMatchQuality,
  type SearchMatchReason,
  type SearchResponse,
  type SearchResult,
  type SearchWeights,
} from './types.ts'

export const DEFAULT_SEARCH_LIMIT = 200
const WORD_PATTERN = /[\p{L}\p{M}\p{N}]+/gu
const MAX_SNIPPET_CHARS = 220

interface IndexedAlias {
  display: string
  normalized: string
  tokens: readonly string[]
  tokenSet: ReadonlySet<string>
}

interface IndexedEntity {
  entity: SearchEntity
  normalizedName: string
  baseNameNormalized: string
  nameTokens: readonly string[]
  nameTokenSet: ReadonlySet<string>
  extension: string
  pathNormalized: string
  pathTokens: readonly string[]
  pathTokenSet: ReadonlySet<string>
  aliases: readonly IndexedAlias[]
  semanticCandidate: SemanticCandidateTokens
}

export interface SearchOptions {
  weights?: Partial<SearchWeights>
  /** In-memory content index entries keyed by entity id. */
  content?: ContentIndexLookup
  includeContent?: boolean
  limit?: number
}

export interface SearchIndex {
  readonly size: number
  readonly entities: readonly SearchEntity[]
  search(query: string, options?: SearchOptions): SearchResponse
}

interface TokenOption {
  score: number
  reason: SearchMatchReason
  field: SearchMatchField
  exactAlias: boolean
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function makeReason(
  field: SearchMatchField,
  quality: SearchMatchQuality,
  tokens: readonly string[],
  extra: Partial<SearchMatchReason> = {},
): SearchMatchReason {
  return { field, quality, tokens: [...tokens], ...extra }
}

function baseName(name: string): string {
  const trimmed = name.trim()
  const index = trimmed.lastIndexOf('.')
  if (index <= 0 || index === trimmed.length - 1) return trimmed
  return trimmed.slice(0, index)
}

function indexEntity(entity: SearchEntity): IndexedEntity {
  const normalizedName = normalizeSearchText(entity.name)
  const nameTokens = tokenizeNormalized(normalizedName)
  const pathNormalized = normalizeSearchText((entity.path ?? []).join(' '))
  const pathTokens = tokenizeNormalized(pathNormalized)
  const aliases = normalizeCustomKeywords(entity.aliases).map((display) => {
    const normalized = normalizeSearchText(display)
    const tokens = tokenizeNormalized(normalized)
    return {
      display,
      normalized,
      tokens,
      tokenSet: new Set(tokens),
    }
  })
  return {
    entity,
    normalizedName,
    baseNameNormalized: normalizeSearchText(baseName(entity.name)),
    nameTokens,
    nameTokenSet: new Set(nameTokens),
    extension: extensionOf(entity.name),
    pathNormalized,
    pathTokens,
    pathTokenSet: new Set(pathTokens),
    aliases,
    semanticCandidate: {
      nameTokens,
      aliasTokenGroups: aliases.map((alias) => alias.tokens),
      extension: extensionOf(entity.name),
    },
  }
}

export function createSearchIndex(entities: readonly SearchEntity[]): SearchIndex {
  const indexed = entities.map(indexEntity)
  return {
    size: indexed.length,
    entities: indexed.map((entry) => entry.entity),
    search(query, options = {}) {
      return searchIndexed(indexed, query, options)
    },
  }
}

function searchIndexed(
  indexed: readonly IndexedEntity[],
  query: string,
  options: SearchOptions,
): SearchResponse {
  const normalizedQuery = normalizeSearchText(query)
  const tokens = queryTokens(query)
  const empty: SearchResponse = {
    query,
    normalizedQuery,
    tokens,
    semanticCategories: [],
    results: [],
    totalResults: 0,
  }
  if (!normalizedQuery || tokens.length === 0) return empty

  const weights: SearchWeights = { ...DEFAULT_SEARCH_WEIGHTS, ...options.weights }
  const activeCategories = resolveSemanticCategories(tokens)
  const semanticCategories = activeCategories.map((entry) => ({
    categoryId: entry.category.definition.id,
    label: entry.category.definition.label,
    labelBn: entry.category.definition.labelBn,
    queryTokenIndexes: [...entry.queryTokenIndexes],
    queryAlias: entry.alias,
  }))
  const includeContent = options.includeContent !== false
  const limit = Math.max(0, Math.floor(options.limit ?? DEFAULT_SEARCH_LIMIT))
  if (limit === 0) return { ...empty, semanticCategories }

  const results: SearchResult[] = []
  for (const doc of indexed) {
    const semanticMatches = matchSemanticCategories(activeCategories, doc.semanticCandidate)
    const contentEntry = includeContent ? options.content?.get(doc.entity.id) : undefined
    const contentUsable = Boolean(
      contentEntry
      && (contentEntry.status === 'indexed' || contentEntry.status === 'truncated')
      && contentEntry.signature === contentSignatureForEntity(doc.entity),
    )

    let score = 0
    let matchedAllTokens = true
    let matchedAllInName = true
    const reasons: SearchMatchReason[] = []

    for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex += 1) {
      const token = tokens[tokenIndex]
      const tokenOptions: TokenOption[] = []

      const nameQuality = matchTokenInField(doc.nameTokens, doc.nameTokenSet, token)
      if (nameQuality) {
        tokenOptions.push({
          field: 'name',
          score: weights.name * tokenQualityValue(nameQuality),
          reason: makeReason('name', nameQuality, [token]),
          exactAlias: false,
        })
      } else {
        matchedAllInName = false
      }

      let aliasBest: TokenOption | null = null
      for (const alias of doc.aliases) {
        const quality = matchTokenInField(alias.tokens, alias.tokenSet, token)
        if (!quality) continue
        const option: TokenOption = {
          field: 'alias',
          score: weights.alias * tokenQualityValue(quality),
          reason: makeReason('alias', quality, [token], { matchedAlias: alias.display }),
          exactAlias: quality === 'exact',
        }
        if (!aliasBest || option.score > aliasBest.score) aliasBest = option
      }
      if (aliasBest) tokenOptions.push(aliasBest)

      const folderQuality = doc.pathTokens.length > 0 ? matchTokenInField(doc.pathTokens, doc.pathTokenSet, token) : null
      if (folderQuality) {
        tokenOptions.push({
          field: 'folder',
          score: weights.folder * tokenQualityValue(folderQuality),
          reason: makeReason('folder', folderQuality, [token]),
          exactAlias: false,
        })
      }

      let contentOption: TokenOption | null = null
      if (contentUsable && contentEntry) {
        const quality = matchTokenInSet(contentEntry.tokenSet, token)
        if (quality) {
          contentOption = {
            field: 'content',
            score: weights.content * tokenQualityValue(quality),
            reason: makeReason('content', quality, [token], {
              snippet: buildContentSnippet(contentEntry.text, [token]),
            }),
            exactAlias: false,
          }
          tokenOptions.push(contentOption)
        }
      }

      for (const match of semanticMatches) {
        if (!match.queryTokenIndexes.includes(tokenIndex)) continue
        tokenOptions.push({
          field: 'category',
          score: weights.category,
          reason: makeReason('category', 'semantic', [token], {
            categoryId: match.category.definition.id,
            categoryLabel: match.category.definition.label,
            categoryLabelBn: match.category.definition.labelBn,
            matchedAlias: match.alias ?? undefined,
            matchedExtension: match.extension ?? undefined,
            via: match.alias ? 'alias' : 'extension',
          }),
          exactAlias: false,
        })
      }

      if (tokenOptions.length === 0) {
        matchedAllTokens = false
        break
      }
      tokenOptions.sort((left, right) => right.score - left.score)
      const best = tokenOptions[0]
      score += best.score
      reasons.push(best.reason)
      // Label semantic hits even when the filename also matched.
      for (const option of tokenOptions) {
        if (option.field === 'category') reasons.push(option.reason)
      }
      // Custom aliases stay visible when they are an exact match but name won the score.
      const exactAliasOption = tokenOptions.find((option) => option.field === 'alias' && option.exactAlias)
      if (exactAliasOption && best !== exactAliasOption) reasons.push(exactAliasOption.reason)
    }

    if (!matchedAllTokens) continue

    // Whole-query bonuses are independent of token order so results stay deterministic.
    if (containsPhrase(doc.normalizedName, normalizedQuery)) {
      score += weights.exactNameBonus
      reasons.push(makeReason('name', 'phrase', tokens))
    }
    if (doc.baseNameNormalized === normalizedQuery) {
      score += Math.round(weights.exactNameBonus * 0.15)
    }
    let aliasPhraseMatched = false
    for (const alias of doc.aliases) {
      if (containsPhrase(alias.normalized, normalizedQuery) || alias.normalized === normalizedQuery) {
        if (!aliasPhraseMatched) {
          score += weights.exactAliasBonus
          aliasPhraseMatched = true
        }
        reasons.push(makeReason('alias', 'phrase', tokens, { matchedAlias: alias.display }))
      }
    }
    if (matchedAllInName) score += weights.allTokensInNameBonus
    if (semanticMatches.length > 0) score += weights.semanticBonus

    results.push({
      entity: doc.entity,
      score: Math.round(score * 1000) / 1000,
      reasons: dedupeReasons(reasons),
    })
  }

  results.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    const leftName = normalizeSearchText(left.entity.name)
    const rightName = normalizeSearchText(right.entity.name)
    const nameOrder = compareText(leftName, rightName)
    if (nameOrder !== 0) return nameOrder
    return compareText(left.entity.id, right.entity.id)
  })

  return {
    query,
    normalizedQuery,
    tokens,
    semanticCategories,
    results: results.slice(0, limit),
    totalResults: results.length,
  }
}

function dedupeReasons(reasons: readonly SearchMatchReason[]): SearchMatchReason[] {
  const seen = new Set<string>()
  const output: SearchMatchReason[] = []
  for (const reason of reasons) {
    const key = [
      reason.field,
      reason.quality,
      reason.tokens.join(' '),
      reason.categoryId ?? '',
      reason.matchedAlias ?? '',
      reason.matchedExtension ?? '',
    ].join('|')
    if (seen.has(key)) continue
    seen.add(key)
    output.push(reason)
  }
  return output
}

/**
 * Builds a short plain-text excerpt around the first matching word in indexed
 * content. Output is plain text and must be rendered as text, never injected
 * as HTML.
 */
export function buildContentSnippet(text: string, tokens: readonly string[]): string {
  if (!text || tokens.length === 0) return ''
  WORD_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = WORD_PATTERN.exec(text)) !== null) {
    const normalizedWord = normalizeSearchText(match[0])
    if (!tokens.some((token) => matchToken(normalizedWord, token) !== null)) continue
    const start = Math.max(0, match.index - 70)
    const end = Math.min(text.length, match.index + match[0].length + 115)
    let snippet = text.slice(start, end).replace(/\s+/g, ' ').trim()
    if (snippet.length > MAX_SNIPPET_CHARS) snippet = snippet.slice(0, MAX_SNIPPET_CHARS).trimEnd()
    return `${start > 0 ? '…' : ''}${snippet}${end < text.length ? '…' : ''}`
  }
  return ''
}

export interface HighlightSegment {
  text: string
  highlighted: boolean
}

/**
 * Splits display text into safe highlighted/unhighlighted segments without
 * producing HTML. Word-level matching avoids index drift from Unicode
 * normalization, punctuation folding or Bengali digit folding.
 */
export function highlightSearchMatches(text: string, tokens: readonly string[]): HighlightSegment[] {
  if (!text) return []
  if (tokens.length === 0) return [{ text, highlighted: false }]
  const segments: HighlightSegment[] = []
  let cursor = 0
  WORD_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = WORD_PATTERN.exec(text)) !== null) {
    if (match.index > cursor) segments.push({ text: text.slice(cursor, match.index), highlighted: false })
    const normalizedWord = normalizeSearchText(match[0])
    const highlighted = tokens.some((token) => matchToken(normalizedWord, token) !== null)
    segments.push({ text: match[0], highlighted })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), highlighted: false })
  return segments
}
