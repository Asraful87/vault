import { normalizeSearchText } from './normalize.ts'

export const MAX_CUSTOM_KEYWORDS = 24
export const MAX_KEYWORD_LENGTH = 64
export const MAX_KEYWORD_INPUT_LENGTH = 500

function cleanKeyword(value: string): string {
  let output = ''
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    // Strip C0/C1 control characters and DEL; whitespace is collapsed below.
    if (code < 32 || (code >= 127 && code <= 159)) output += ' '
    else output += value[index]
  }
  return output.replace(/\s+/g, ' ').trim()
}

/**
 * Normalizes a stored or submitted keyword list for optional encrypted
 * metadata. Invalid, empty, overlong and duplicate entries are discarded;
 * order of first occurrence is preserved.
 */
export function normalizeCustomKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const display = cleanKeyword(entry)
    if (!display || display.length > MAX_KEYWORD_LENGTH) continue
    const normalized = normalizeSearchText(display)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    result.push(display)
    if (result.length >= MAX_CUSTOM_KEYWORDS) break
  }
  return result
}

/** Splits a comma, newline or semicolon separated keyword input. */
export function splitKeywordInput(value: string): string[] {
  if (value.length > MAX_KEYWORD_INPUT_LENGTH) {
    return normalizeCustomKeywords(value.slice(0, MAX_KEYWORD_INPUT_LENGTH).split(/[,;\n]/))
  }
  return normalizeCustomKeywords(value.split(/[,;\n]/))
}

/** Returns the next normalized keyword list after adding one keyword. */
export function addCustomKeyword(
  existing: readonly string[],
  candidate: string,
): { keywords: string[]; added: boolean; reason?: string } {
  const current = normalizeCustomKeywords([...existing])
  const cleaned = cleanKeyword(candidate)
  if (!cleaned) return { keywords: current, added: false, reason: 'Enter a keyword first.' }
  if (cleaned.length > MAX_KEYWORD_LENGTH) {
    return { keywords: current, added: false, reason: `Keywords can be up to ${MAX_KEYWORD_LENGTH} characters.` }
  }
  const normalized = normalizeSearchText(cleaned)
  if (!normalized) return { keywords: current, added: false, reason: 'That keyword has no searchable letters or numbers.' }
  if (current.some((keyword) => normalizeSearchText(keyword) === normalized)) {
    return { keywords: current, added: false, reason: 'That keyword is already saved.' }
  }
  if (current.length >= MAX_CUSTOM_KEYWORDS) {
    return { keywords: current, added: false, reason: `A file can have up to ${MAX_CUSTOM_KEYWORDS} custom keywords.` }
  }
  return { keywords: [...current, cleaned], added: true }
}

export function removeCustomKeyword(existing: readonly string[], target: string): string[] {
  const normalizedTarget = normalizeSearchText(target)
  return normalizeCustomKeywords(existing).filter((keyword) => normalizeSearchText(keyword) !== normalizedTarget)
}
