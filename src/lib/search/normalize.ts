const ZERO_WIDTH_CHARACTERS = /[\u200B-\u200D\uFEFF]/g
const SEPARATORS = /[^\p{L}\p{M}\p{N}]+/gu
const TOKEN_PATTERN = /[\p{L}\p{M}\p{N}]+/gu

/**
 * Converts Bengali and Arabic-Indic decimal digits to ASCII digits before
 * search matching. Display text is never changed.
 */
function normalizeDigits(value: string): string {
  let output = ''
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0x09e6 && code <= 0x09ef) output += String(code - 0x09e6)
    else if (code >= 0x0660 && code <= 0x0669) output += String(code - 0x0660)
    else if (code >= 0x06f0 && code <= 0x06f9) output += String(code - 0x06f0)
    else output += value[index]
  }
  return output
}

/**
 * Unicode NFC normalization, case folding, Bengali digit folding and
 * separator/punctuation normalization used by every search field.
 */
export function normalizeSearchText(value: string): string {
  if (!value) return ''
  const normalized = normalizeDigits(value.normalize('NFC').toLowerCase())
    .replace(ZERO_WIDTH_CHARACTERS, '')
  return normalized
    .replace(SEPARATORS, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

export function tokenizeNormalized(value: string): string[] {
  if (!value) return []
  return value.match(TOKEN_PATTERN) ?? []
}

export function tokenizeSearchText(value: string): string[] {
  return tokenizeNormalized(normalizeSearchText(value))
}

export function uniqueTokens(tokens: readonly string[]): string[] {
  return [...new Set(tokens.filter(Boolean))]
}

export function queryTokens(query: string): string[] {
  return uniqueTokens(tokenizeSearchText(query))
}

/** Search quality of one candidate field token against one query token. */
export type TokenMatchQuality = 'exact' | 'prefix' | 'partial'

/**
 * - exact: identical normalized tokens
 * - prefix: the field token starts with the query token
 * - partial: a query token of 3+ characters appears inside the field token
 *
 * Short queries (1–2 characters) intentionally only match at the start of a
 * word so searching "a" or "ন" does not produce quadratic substring noise.
 */
export function matchToken(fieldToken: string, queryToken: string): TokenMatchQuality | null {
  if (!fieldToken || !queryToken) return null
  if (fieldToken === queryToken) return 'exact'
  if (fieldToken.startsWith(queryToken)) return 'prefix'
  if (queryToken.length >= 3 && fieldToken.includes(queryToken)) return 'partial'
  return null
}

export function tokenQualityValue(quality: TokenMatchQuality | null): number {
  if (quality === 'exact') return 1
  if (quality === 'prefix') return 0.82
  if (quality === 'partial') return 0.56
  return 0
}

/**
 * Best quality for one query token against a pre-tokenized field. Callers can
 * use a Set for exact checks and only scan tokens when exact misses.
 */
export function matchTokenInField(
  fieldTokens: readonly string[],
  fieldTokenSet: ReadonlySet<string> | undefined,
  queryToken: string,
): TokenMatchQuality | null {
  if (fieldTokenSet?.has(queryToken)) return 'exact'
  let best: TokenMatchQuality | null = null
  for (const fieldToken of fieldTokens) {
    const quality = matchToken(fieldToken, queryToken)
    if (quality === 'exact') return 'exact'
    if (quality === 'prefix') best = 'prefix'
    else if (quality === 'partial' && best === null) best = 'partial'
  }
  return best
}

/** Same matching rules over a precomputed token Set without allocating arrays. */
export function matchTokenInSet(fieldTokenSet: ReadonlySet<string>, queryToken: string): TokenMatchQuality | null {
  if (!queryToken) return null
  if (fieldTokenSet.has(queryToken)) return 'exact'
  let best: TokenMatchQuality | null = null
  for (const fieldToken of fieldTokenSet) {
    const quality = matchToken(fieldToken, queryToken)
    if (quality === 'exact') return 'exact'
    if (quality === 'prefix') best = 'prefix'
    else if (quality === 'partial' && best === null) best = 'partial'
  }
  return best
}

/** True when the full query phrase appears as a contiguous normalized phrase. */
export function containsPhrase(normalizedField: string, normalizedQuery: string): boolean {
  if (!normalizedField || !normalizedQuery) return false
  return ` ${normalizedField} `.includes(` ${normalizedQuery} `)
}
