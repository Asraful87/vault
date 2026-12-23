export type MarkdownInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: MarkdownInline[] }
  | { type: 'em'; children: MarkdownInline[] }
  | { type: 'link'; url: string; children: MarkdownInline[] }

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInline[] }
  | { type: 'paragraph'; children: MarkdownInline[] }
  | { type: 'code'; language: string; text: string }
  | { type: 'quote'; children: MarkdownInline[] }
  | { type: 'list'; ordered: boolean; items: MarkdownInline[][] }
  | { type: 'table'; header: MarkdownInline[][]; rows: MarkdownInline[][][] }
  | { type: 'hr' }

export interface MarkdownPreview {
  blocks: MarkdownBlock[]
  truncated: boolean
}

export interface CsvPreview {
  rows: string[][]
  truncated: boolean
  delimiter: ',' | '\t'
}

export interface JsonPreview {
  valid: boolean
  formatted: string
}

const MAX_MARKDOWN_BLOCKS = 1500
const MAX_MARKDOWN_CHARS = 300_000
const MAX_MARKDOWN_INLINE_TOKENS = 20_000
const MAX_INLINE_TOKENS = 2_000
const MAX_INLINE_SCAN_BUDGET = 4_000_000
const MAX_CSV_ROWS = 200
const MAX_CSV_COLUMNS = 40
const MAX_CSV_CELL_CHARS = 2_000
const MAX_JSON_DEPTH = 64
const MAX_JSON_NODES = 20_000
const INLINE_SPECIAL_CHARACTERS = new Set(['\\', '`', '*', '_', '[', ']', '\n'])

interface InlineBudget {
  remaining: number
  tokens: number
}

function spendInlineBudget(budget: InlineBudget, amount: number): boolean {
  budget.remaining -= amount
  return budget.remaining >= 0
}

function hasInlineTokens(budget: InlineBudget): boolean {
  return budget.tokens > 0
}

function takeInlineToken(budget: InlineBudget): void {
  budget.tokens -= 1
}

export function isSafeMarkdownUrl(url: string): boolean {
  const trimmed = url.trim()
  if (!trimmed) return false
  for (const character of trimmed) {
    const code = character.charCodeAt(0)
    if (code <= 0x20 || code === 0x7f || /\s/.test(character)) return false
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:'
  } catch {
    return false
  }
}

function pushText(tokens: MarkdownInline[], text: string): void {
  if (!text) return
  const last = tokens[tokens.length - 1]
  if (last?.type === 'text') last.text += text
  else tokens.push({ type: 'text', text })
}

export function parseInlineMarkdown(
  source: string,
  depth = 0,
  budget: InlineBudget = { remaining: MAX_INLINE_SCAN_BUDGET, tokens: MAX_INLINE_TOKENS },
): MarkdownInline[] {
  if (depth > 4) return [{ type: 'text', text: source }]
  const tokens: MarkdownInline[] = []
  let index = 0
  while (index < source.length) {
    if (budget.remaining < 0 || !hasInlineTokens(budget)) {
      // Budget exhausted: render the remainder as literal text rather than
      // allowing adversarial delimiter nesting to freeze the renderer.
      pushText(tokens, source.slice(index))
      break
    }
    const character = source[index]

    if (character === '\\' && index + 1 < source.length && /[\\`*_{}[\]()#+\-.!>~|]/.test(source[index + 1])) {
      pushText(tokens, source[index + 1])
      index += 2
      continue
    }

    if (character === '`') {
      const end = source.indexOf('`', index + 1)
      if (!spendInlineBudget(budget, (end === -1 ? source.length : end) - index)) {
        pushText(tokens, source.slice(index))
        break
      }
      if (end > index + 1) {
        takeInlineToken(budget)
        tokens.push({ type: 'code', text: source.slice(index + 1, end) })
        index = end + 1
        continue
      }
    }

    if (character === '[') {
      const closeLabel = source.indexOf(']', index + 1)
      if (!spendInlineBudget(budget, (closeLabel === -1 ? source.length : closeLabel) - index)) {
        pushText(tokens, source.slice(index))
        break
      }
      if (closeLabel > index + 1 && source[closeLabel + 1] === '(') {
        const closeUrl = source.indexOf(')', closeLabel + 2)
        if (!spendInlineBudget(budget, (closeUrl === -1 ? source.length : closeUrl) - closeLabel)) {
          pushText(tokens, source.slice(index))
          break
        }
        if (closeUrl > closeLabel + 2) {
          const label = source.slice(index + 1, closeLabel)
          const rawUrl = source.slice(closeLabel + 2, closeUrl).trim()
          const url = rawUrl.split(/\s+/)[0]?.replace(/^<|>$/g, '') ?? ''
          if (isSafeMarkdownUrl(url)) {
            takeInlineToken(budget)
            tokens.push({ type: 'link', url, children: parseInlineMarkdown(label, depth + 1, budget) })
          } else {
            tokens.push(...parseInlineMarkdown(label, depth + 1, budget))
          }
          index = closeUrl + 1
          continue
        }
      }
    }

    if ((character === '*' || character === '_') && source[index + 1] === character) {
      const marker = character + character
      const end = source.indexOf(marker, index + 2)
      if (!spendInlineBudget(budget, (end === -1 ? source.length : end) - index)) {
        pushText(tokens, source.slice(index))
        break
      }
      if (end > index + 2) {
        takeInlineToken(budget)
        tokens.push({ type: 'strong', children: parseInlineMarkdown(source.slice(index + 2, end), depth + 1, budget) })
        index = end + 2
        continue
      }
    }

    if (character === '*' || character === '_') {
      const end = source.indexOf(character, index + 1)
      if (!spendInlineBudget(budget, (end === -1 ? source.length : end) - index)) {
        pushText(tokens, source.slice(index))
        break
      }
      if (end > index + 1 && source[index + 1] !== ' ' && source[end - 1] !== ' ') {
        takeInlineToken(budget)
        tokens.push({ type: 'em', children: parseInlineMarkdown(source.slice(index + 1, end), depth + 1, budget) })
        index = end + 1
        continue
      }
    }

    if (character === '\n') {
      pushText(tokens, '\n')
      index += 1
      continue
    }

    const nextSpecial = source[index + 1]
    if (nextSpecial === undefined) {
      pushText(tokens, character)
      break
    }
    let end = index + 1
    while (end < source.length && !INLINE_SPECIAL_CHARACTERS.has(source[end])) end += 1
    pushText(tokens, source.slice(index, end))
    index = end
  }
  return tokens
}

function isTableSeparator(line: string): boolean {
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')
  return cells.length > 0 && cells.every((cell) => /^\s*:?-{2,}:?\s*$/.test(cell))
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim()
  const body = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
  const withoutTrailing = body.endsWith('|') ? body.slice(0, -1) : body
  const cells: string[] = []
  let current = ''
  for (let index = 0; index < withoutTrailing.length; index += 1) {
    const character = withoutTrailing[index]
    if (character === '\\' && withoutTrailing[index + 1] === '|') {
      current += '|'
      index += 1
    } else if (character === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += character
    }
  }
  cells.push(current.trim())
  return cells
}

function isBlockStart(line: string, nextLine?: string): boolean {
  return /^\s*(```|~~~)/.test(line)
    || /^#{1,6}\s+/.test(line)
    || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)
    || /^\s*>/.test(line)
    || /^\s*([-*+]|\d+[.)])\s+/.test(line)
    || (line.includes('|') && nextLine !== undefined && isTableSeparator(nextLine))
}

export function parseMarkdown(text: string): MarkdownPreview {
  const boundedText = text.length > MAX_MARKDOWN_CHARS ? text.slice(0, MAX_MARKDOWN_CHARS) : text
  const lines = boundedText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let truncated = boundedText.length < text.length
  let index = 0
  const inlineBudget: InlineBudget = {
    remaining: MAX_INLINE_SCAN_BUDGET,
    tokens: MAX_MARKDOWN_INLINE_TOKENS,
  }

  const addBlock = (block: MarkdownBlock): boolean => {
    if (blocks.length >= MAX_MARKDOWN_BLOCKS) {
      truncated = true
      return false
    }
    blocks.push(block)
    return true
  }

  while (index < lines.length && !truncated) {
    const line = lines[index]
    if (!line.trim()) {
      index += 1
      continue
    }

    const fence = line.match(/^\s*(```|~~~)\s*([A-Za-z0-9_+-]*)/)
    if (fence) {
      const marker = fence[1]
      const language = fence[2] || 'text'
      const codeLines: string[] = []
      index += 1
      while (index < lines.length && !lines[index].trim().startsWith(marker)) {
        codeLines.push(lines[index])
        index += 1
      }
      if (index < lines.length) index += 1
      if (!addBlock({ type: 'code', language, text: codeLines.join('\n') })) break
      continue
    }

    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/)
    if (heading) {
      const level = Math.min(6, heading[1].length) as 1 | 2 | 3 | 4 | 5 | 6
      if (!addBlock({ type: 'heading', level, children: parseInlineMarkdown(heading[2], 0, inlineBudget) })) break
      index += 1
      continue
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      if (!addBlock({ type: 'hr' })) break
      index += 1
      continue
    }

    if (/^\s*>/.test(line)) {
      const quoted: string[] = []
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quoted.push(lines[index].replace(/^\s*>\s?/, ''))
        index += 1
      }
      if (!addBlock({ type: 'quote', children: parseInlineMarkdown(quoted.join('\n'), 0, inlineBudget) })) break
      continue
    }

    if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      const headerCells = splitTableRow(line).slice(0, 12)
      const rows: MarkdownInline[][][] = []
      index += 2
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        if (rows.length >= 100) {
          truncated = true
          break
        }
        const cells = splitTableRow(lines[index]).slice(0, headerCells.length)
        rows.push(headerCells.map((_, cellIndex) => parseInlineMarkdown(cells[cellIndex] ?? '', 0, inlineBudget)))
        index += 1
      }
      if (!addBlock({
        type: 'table',
        header: headerCells.map((cell) => parseInlineMarkdown(cell, 0, inlineBudget)),
        rows,
      })) break
      continue
    }

    const listItem = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
    if (listItem) {
      const ordered = /\d/.test(listItem[2])
      const items: MarkdownInline[][] = []
      while (index < lines.length) {
        const match = lines[index].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
        if (!match || /\d/.test(match[2]) !== ordered) break
        if (items.length >= 200) {
          truncated = true
          break
        }
        items.push(parseInlineMarkdown(match[3], 0, inlineBudget))
        index += 1
      }
      if (!addBlock({ type: 'list', ordered, items })) break
      continue
    }

    const paragraphLines: string[] = [line.trim()]
    index += 1
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index], lines[index + 1])) {
      paragraphLines.push(lines[index].trim())
      index += 1
    }
    if (!addBlock({ type: 'paragraph', children: parseInlineMarkdown(paragraphLines.join('\n'), 0, inlineBudget) })) break
  }

  return { blocks, truncated }
}

function detectCsvDelimiter(text: string): ',' | '\t' {
  const sample = text.slice(0, 4096)
  let commas = 0
  let tabs = 0
  let inQuotes = false
  for (let index = 0; index < sample.length; index += 1) {
    const character = sample[index]
    if (character === '"') {
      if (inQuotes && sample[index + 1] === '"') index += 1
      else inQuotes = !inQuotes
    } else if (!inQuotes) {
      if (character === ',') commas += 1
      else if (character === '\t') tabs += 1
      else if (character === '\n') break
    }
  }
  return tabs > commas ? '\t' : ','
}

export function parseCsvPreview(
  text: string,
  options: { delimiter?: ',' | '\t'; maxRows?: number; maxCols?: number } = {},
): CsvPreview {
  const cleaned = text.replace(/^\uFEFF/, '')
  const delimiter = options.delimiter ?? detectCsvDelimiter(cleaned)
  const maxRows = Math.max(0, options.maxRows ?? MAX_CSV_ROWS)
  const maxCols = Math.max(0, options.maxCols ?? MAX_CSV_COLUMNS)
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let fieldStarted = false
  let truncated = false

  const appendFieldCharacter = (character: string): void => {
    if (field.length >= MAX_CSV_CELL_CHARS) {
      truncated = true
      return
    }
    field += character
  }

  const pushField = (): void => {
    if (row.length < maxCols) row.push(field)
    else truncated = true
    field = ''
    fieldStarted = false
  }

  const finishRow = (): boolean => {
    pushField()
    const onlyEmpty = row.length === 1 && row[0] === ''
    if (!onlyEmpty) {
      if (rows.length >= maxRows) {
        truncated = true
        row = []
        field = ''
        fieldStarted = false
        return false
      }
      rows.push(row)
    }
    row = []
    return true
  }

  for (let index = 0; index < cleaned.length; index += 1) {
    const character = cleaned[index]
    if (inQuotes) {
      if (character === '"') {
        if (cleaned[index + 1] === '"') {
          appendFieldCharacter('"')
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        appendFieldCharacter(character)
      }
      continue
    }
    if (character === '"' && field.length === 0 && !fieldStarted) {
      inQuotes = true
      fieldStarted = true
      continue
    }
    if (character === delimiter) {
      pushField()
      continue
    }
    if (character === '\n') {
      if (!finishRow()) break
      continue
    }
    if (character === '\r') {
      if (cleaned[index + 1] === '\n') index += 1
      if (!finishRow()) break
      continue
    }
    appendFieldCharacter(character)
  }

  if (field.length > 0 || fieldStarted || row.length > 0) {
    finishRow()
  }

  return { rows, truncated, delimiter }
}

function isJsonTooComplex(root: unknown): boolean {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }]
  let nodes = 0
  while (stack.length > 0) {
    const entry = stack.pop()
    if (!entry) break
    nodes += 1
    if (nodes > MAX_JSON_NODES || entry.depth > MAX_JSON_DEPTH) return true
    const { value, depth } = entry
    if (Array.isArray(value)) {
      for (const item of value) stack.push({ value: item, depth: depth + 1 })
    } else if (value !== null && typeof value === 'object') {
      for (const item of Object.values(value)) stack.push({ value: item, depth: depth + 1 })
    }
  }
  return false
}

export function formatJsonPreview(text: string): JsonPreview {
  const trimmed = text.trim()
  if (!trimmed) return { valid: true, formatted: '' }
  try {
    const parsed: unknown = JSON.parse(text)
    // Pretty-printing deeply nested JSON can amplify a tiny input into megabytes
    // of indentation. Keep the raw text when the document exceeds safe bounds.
    if (isJsonTooComplex(parsed)) return { valid: true, formatted: text }
    return { valid: true, formatted: JSON.stringify(parsed, null, 2) ?? 'null' }
  } catch {
    return { valid: false, formatted: text }
  }
}

export function isProbablyBinary(bytes: Uint8Array): boolean {
  const sampleLength = Math.min(bytes.length, 8192)
  if (sampleLength === 0) return false
  let suspicious = 0
  for (let index = 0; index < sampleLength; index += 1) {
    const byte = bytes[index]
    if (byte === 0) return true
    if (byte < 7 || (byte > 13 && byte < 32 && byte !== 27)) suspicious += 1
  }
  return suspicious / sampleLength > 0.1
}

export function decodePreviewText(bytes: Uint8Array): { text: string; binary: boolean } {
  if (isProbablyBinary(bytes)) return { text: '', binary: true }
  let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/^\uFEFF/, '')
  if (text.endsWith('\uFFFD')) text = text.slice(0, -1)
  return { text, binary: false }
}
