const STREAM_KEYWORD = 'stream'
const ENDSTREAM_KEYWORD = 'endstream'
const DEFAULT_MAX_CHARS = 200_000
const DEFAULT_MAX_DECOMPRESSED_BYTES = 2 * 1024 * 1024
const MAX_STREAMS = 400

export interface PdfTextOptions {
  maxChars?: number
  maxDecompressedBytes?: number
}

export interface PdfTextResult {
  text: string
  truncated: boolean
  /** Number of content streams that yielded text. */
  contentStreams: number
}

function indexOfAscii(bytes: Uint8Array, keyword: string, from: number, to = bytes.length): number {
  const limit = Math.min(to, bytes.length) - keyword.length
  const first = keyword.charCodeAt(0)
  for (let index = Math.max(0, from); index <= limit; index += 1) {
    if (bytes[index] !== first) continue
    let matched = true
    for (let offset = 1; offset < keyword.length; offset += 1) {
      if (bytes[index + offset] !== keyword.charCodeAt(offset)) {
        matched = false
        break
      }
    }
    if (matched) return index
  }
  return -1
}

function bytesToLatin1(bytes: Uint8Array): string {
  let output = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))
    output += String.fromCharCode(...chunk)
  }
  return output
}

function decodeUtf16(bytes: Uint8Array, littleEndian: boolean): string {
  const decoder = new TextDecoder(littleEndian ? 'utf-16le' : 'utf-16be', { fatal: false })
  return decoder.decode(bytes.subarray(2)).split('\u0000').join('')
}

function decodePdfString(bytes: readonly number[]): string {
  if (bytes.length === 0) return ''
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return decodeUtf16(Uint8Array.from(bytes), false)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return decodeUtf16(Uint8Array.from(bytes), true)
  const data = Uint8Array.from(bytes)
  if (data.some((byte) => byte >= 0x80)) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch {
      // Legacy PDFDocEncoding is close enough to Latin-1 for best-effort text.
    }
  }
  return bytesToLatin1(data)
}

function parseLiteralString(source: string, start: number): { value: string; next: number } {
  const bytes: number[] = []
  let depth = 1
  let index = start + 1
  while (index < source.length && depth > 0) {
    const char = source[index]
    if (char === '\\') {
      index += 1
      if (index >= source.length) break
      const escaped = source[index]
      if (escaped === 'n') { bytes.push(10); index += 1 }
      else if (escaped === 'r') { bytes.push(13); index += 1 }
      else if (escaped === 't') { bytes.push(9); index += 1 }
      else if (escaped === 'b') { bytes.push(8); index += 1 }
      else if (escaped === 'f') { bytes.push(12); index += 1 }
      else if (escaped === '\r') {
        index += source[index + 1] === '\n' ? 2 : 1
      } else if (escaped === '\n') {
        index += 1
      } else if (escaped >= '0' && escaped <= '7') {
        let value = 0
        let digits = 0
        while (digits < 3 && index < source.length && source[index] >= '0' && source[index] <= '7') {
          value = value * 8 + (source.charCodeAt(index) - 48)
          index += 1
          digits += 1
        }
        bytes.push(value & 0xff)
      } else {
        bytes.push(escaped.charCodeAt(0) & 0xff)
        index += 1
      }
      continue
    }
    if (char === '(') {
      depth += 1
      bytes.push(40)
      index += 1
      continue
    }
    if (char === ')') {
      depth -= 1
      if (depth === 0) {
        index += 1
        break
      }
      bytes.push(41)
      index += 1
      continue
    }
    bytes.push(char.charCodeAt(0) & 0xff)
    index += 1
  }
  return { value: decodePdfString(bytes), next: index }
}

function parseHexString(source: string, start: number): { value: string; next: number } {
  const digits: string[] = []
  let index = start + 1
  while (index < source.length && source[index] !== '>') {
    const char = source[index]
    if (/[0-9a-fA-F]/.test(char)) digits.push(char)
    index += 1
  }
  if (index < source.length) index += 1
  if (digits.length % 2 === 1) digits.push('0')
  const bytes: number[] = []
  for (let offset = 0; offset < digits.length; offset += 2) {
    bytes.push(parseInt(`${digits[offset]}${digits[offset + 1]}`, 16))
  }
  return { value: decodePdfString(bytes), next: index }
}

function isPdfWhitespace(char: string): boolean {
  return char === ' ' || char === '\n' || char === '\r' || char === '\t' || char === '\f' || char === '\0'
}

function isPdfDelimiter(char: string): boolean {
  return char === '(' || char === ')' || char === '<' || char === '>' || char === '[' || char === ']'
    || char === '{' || char === '}' || char === '/' || char === '%'
}

/**
 * Extracts text operands from one PDF content stream. Supports literal and
 * hex strings, Tj/TJ/'/" operators and TJ kerning gaps. This is intentionally
 * best-effort: CID/ToUnicode font maps are not interpreted.
 */
function extractTextFromContentStream(source: string, maxChars: number): { text: string; truncated: boolean } {
  if (!source.includes('BT') || !(source.includes('Tj') || source.includes('TJ') || source.includes("'") || source.includes('"'))) {
    return { text: '', truncated: false }
  }
  let output = ''
  let truncated = false
  let pending: string[] = []
  let arrayMode = false
  let arrayParts: string[] = []

  const append = (value: string, separator = '') => {
    if (!value) return
    const cleaned = value.split('\u0000').join('')
    if (!cleaned.trim()) return
    if (output.length >= maxChars) {
      truncated = true
      return
    }
    let addition = cleaned
    const needsSeparator = separator !== ''
      && output.length > 0
      && !/\s$/.test(output)
    if (needsSeparator) addition = `${separator}${addition}`
    if (output.length + addition.length > maxChars) {
      addition = addition.slice(0, Math.max(0, maxChars - output.length))
      truncated = true
    }
    output += addition
  }

  let index = 0
  while (index < source.length && !truncated) {
    const char = source[index]
    if (isPdfWhitespace(char)) {
      index += 1
      continue
    }
    if (char === '%') {
      while (index < source.length && source[index] !== '\n' && source[index] !== '\r') index += 1
      continue
    }
    if (char === '(') {
      const parsed = parseLiteralString(source, index)
      if (arrayMode) arrayParts.push(parsed.value)
      else pending.push(parsed.value)
      index = parsed.next
      continue
    }
    if (char === '<') {
      if (source[index + 1] === '<') {
        // Dictionary start (for example BDC properties); treat as an operator boundary.
        pending = []
        index += 2
        continue
      }
      const parsed = parseHexString(source, index)
      if (arrayMode) arrayParts.push(parsed.value)
      else pending.push(parsed.value)
      index = parsed.next
      continue
    }
    if (char === '[') {
      arrayMode = true
      pending = []
      arrayParts = []
      index += 1
      continue
    }
    if (char === ']') {
      arrayMode = false
      pending.push(arrayParts.join(''))
      arrayParts = []
      index += 1
      continue
    }
    if (char === '/') {
      index += 1
      while (index < source.length && !isPdfWhitespace(source[index]) && !isPdfDelimiter(source[index])) index += 1
      continue
    }
    if (char === '<' || char === '>') {
      index += 1
      continue
    }
    if (char === '-' || char === '+' || char === '.' || (char >= '0' && char <= '9')) {
      const numberStart = index
      index += 1
      while (index < source.length && /[0-9.+-]/.test(source[index])) index += 1
      if (arrayMode) {
        const value = Number(source.slice(numberStart, index))
        if (Number.isFinite(value) && value <= -140) arrayParts.push(' ')
      }
      continue
    }
    if (/[A-Za-z*'"]/.test(char)) {
      const operatorStart = index
      index += 1
      while (index < source.length && !isPdfWhitespace(source[index]) && !isPdfDelimiter(source[index])) index += 1
      const operator = source.slice(operatorStart, index)
      if (operator === 'Tj' || operator === 'TJ' || operator === "'" || operator === '"') {
        if (operator === "'" || operator === '"') append('\n')
        append(pending.join(''), ' ')
        pending = []
        arrayParts = []
        arrayMode = false
      } else if (operator === 'ET') {
        pending = []
        arrayParts = []
        arrayMode = false
      } else if (operator !== 'BT') {
        pending = []
        arrayParts = []
        arrayMode = false
      }
      continue
    }
    index += 1
  }

  return { text: output, truncated }
}

async function inflateBounded(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('Flate decoding is unavailable')
  const stream = new Blob([Uint8Array.from(data)]).stream().pipeThrough(new DecompressionStream('deflate'))
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      const value = result.value
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('PDF stream exceeds the search decompression limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

function readStreamDictionary(bytes: Uint8Array, streamIndex: number): string {
  const start = Math.max(0, streamIndex - 4096)
  return bytesToLatin1(bytes.subarray(start, streamIndex)).toLowerCase()
}

function streamRange(
  bytes: Uint8Array,
  streamIndex: number,
  dictionary: string,
): { start: number; end: number } | null {
  let start = streamIndex + STREAM_KEYWORD.length
  if (bytes[start] === 13 && bytes[start + 1] === 10) start += 2
  else if (bytes[start] === 10 || bytes[start] === 13) start += 1
  else return null
  const lengthMatch = /\/length\s+(\d+)\b/.exec(dictionary)
  if (lengthMatch) {
    const length = Number(lengthMatch[1])
    if (Number.isSafeInteger(length) && length >= 0 && start + length <= bytes.length) {
      const end = start + length
      const after = indexOfAscii(bytes, ENDSTREAM_KEYWORD, end, Math.min(bytes.length, end + 64))
      if (after >= 0) return { start, end }
    }
  }
  let end = indexOfAscii(bytes, ENDSTREAM_KEYWORD, start)
  if (end < 0) return null
  while (end > start && (bytes[end - 1] === 10 || bytes[end - 1] === 13)) end -= 1
  return { start, end }
}

/**
 * Best-effort bounded text extraction from decrypted PDF bytes. It reads only
 * stream objects, skips image/non-Flate filters, caps decompression and output
 * characters, and never executes or renders PDF content.
 */
export async function extractPdfText(bytes: Uint8Array, options: PdfTextOptions = {}): Promise<PdfTextResult> {
  const maxChars = Math.max(1, Math.floor(options.maxChars ?? DEFAULT_MAX_CHARS))
  const maxDecompressedBytes = Math.max(4096, Math.floor(options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES))
  let output = ''
  let truncated = false
  let contentStreams = 0
  let cursor = 0
  let processed = 0

  while (cursor < bytes.length && !truncated && processed < MAX_STREAMS) {
    const streamIndex = indexOfAscii(bytes, STREAM_KEYWORD, cursor)
    if (streamIndex < 0) break
    cursor = streamIndex + STREAM_KEYWORD.length
    // Ignore the tail of "endstream".
    const previous = streamIndex >= 3 ? bytesToLatin1(bytes.subarray(streamIndex - 3, streamIndex)) : ''
    if (previous === 'end') continue
    processed += 1
    const dictionary = readStreamDictionary(bytes, streamIndex)
    if (dictionary.includes('/subtype/image')) continue
    if (dictionary.includes('/encrypt')) continue
    const range = streamRange(bytes, streamIndex, dictionary)
    if (!range) continue
    cursor = Math.max(cursor, range.end)

    const dictionaryTail = dictionary.slice(-600)
    const filterMatch = /\/filter\s*(\[[^\]]*\]|\/[a-z0-9]+)/.exec(dictionaryTail)
    const filterText = filterMatch?.[1] ?? ''
    const isFlate = /\/(flatedecode|fl)\b/.test(filterText)
    const hasUnsupportedFilter = Boolean(filterMatch) && !isFlate
      || (filterText.includes('/') && /\/[a-z0-9]+/.test(filterText.replace(/\/(flatedecode|fl)\b/g, '')))
      && filterText.split(/\s+/).filter((part) => part.startsWith('/')).length > 1
    if (hasUnsupportedFilter) continue

    let contentBytes: Uint8Array
    if (isFlate) {
      try {
        contentBytes = await inflateBounded(bytes.subarray(range.start, range.end), maxDecompressedBytes)
      } catch {
        continue
      }
    } else {
      contentBytes = bytes.subarray(range.start, range.end)
    }
    const source = bytesToLatin1(contentBytes)
    const extracted = extractTextFromContentStream(source, maxChars - output.length)
    if (!extracted.text.trim()) continue
    contentStreams += 1
    if (output && !/\s$/.test(output)) output += ' '
    output += extracted.text
    if (extracted.truncated) truncated = true
  }

  let text = output.replace(/[ \t\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
  if (text.length > maxChars) {
    text = text.slice(0, maxChars).trimEnd()
    truncated = true
  }
  return { text, truncated, contentStreams }
}
