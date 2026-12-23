export interface ZipReaderOptions {
  maxEntries?: number
  maxEntryBytes?: number
  maxTotalReadBytes?: number
}

export interface ZipReader {
  readonly names: string[]
  has(name: string): boolean
  read(name: string): Promise<Uint8Array>
  readText(name: string): Promise<string | null>
}

interface ZipEntry {
  name: string
  flags: number
  method: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const MAX_COMMENT = 65_535
const DEFAULT_MAX_ENTRIES = 4096
const DEFAULT_MAX_ENTRY_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_TOTAL_READ_BYTES = 40 * 1024 * 1024

function zipError(message = 'Compressed document is malformed'): Error {
  return new Error(message)
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function decodeEntryName(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

async function inflateRaw(compressed: Uint8Array, expectedLength: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress this document preview')
  }
  let stream: ReadableStream<Uint8Array>
  try {
    const source = new Blob([compressed as BlobPart]).stream()
    stream = source.pipeThrough(new DecompressionStream('deflate-raw'))
  } catch {
    throw zipError()
  }
  const reader = stream.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > expectedLength) {
        await reader.cancel()
        throw zipError('Compressed document expands beyond its declared size')
      }
      parts.push(value)
    }
  } catch (cause) {
    if (cause instanceof Error && cause.message.startsWith('Compressed document')) throw cause
    throw zipError()
  }
  if (total !== expectedLength) throw zipError()
  const output = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

export async function openZip(bytes: Uint8Array, options: ZipReaderOptions = {}): Promise<ZipReader> {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES
  const maxTotalReadBytes = options.maxTotalReadBytes ?? DEFAULT_MAX_TOTAL_READ_BYTES
  if (bytes.byteLength < 22) throw zipError()

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const minimum = Math.max(0, bytes.byteLength - 22 - MAX_COMMENT)
  let eocd = -1
  for (let offset = bytes.byteLength - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) !== EOCD_SIGNATURE) continue
    const commentLength = view.getUint16(offset + 20, true)
    if (offset + 22 + commentLength === bytes.byteLength) {
      eocd = offset
      break
    }
  }
  if (eocd < 0) throw zipError()

  const diskNumber = view.getUint16(eocd + 4, true)
  const centralDisk = view.getUint16(eocd + 6, true)
  const entriesOnDisk = view.getUint16(eocd + 8, true)
  const totalEntries = view.getUint16(eocd + 10, true)
  const centralSize = view.getUint32(eocd + 12, true)
  const centralOffset = view.getUint32(eocd + 16, true)
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) throw zipError()
  if (totalEntries === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff) {
    throw new Error('ZIP64 documents are too large for in-app preview')
  }
  if (totalEntries > maxEntries) throw new Error('Document contains too many embedded entries to preview')
  if (centralOffset + centralSize > bytes.byteLength) throw zipError()

  const entries = new Map<string, ZipEntry>()
  let cursor = centralOffset
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > bytes.byteLength) throw zipError()
    if (view.getUint32(cursor, true) !== CENTRAL_SIGNATURE) throw zipError()
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const crc = view.getUint32(cursor + 16, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)
    if (flags & 0x1) throw new Error('Encrypted or password-protected documents are not supported in preview')
    if (method !== 0 && method !== 8) throw new Error('Document uses an unsupported compression method')
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error('ZIP64 documents are too large for in-app preview')
    }
    if (uncompressedSize > maxEntryBytes) throw zipError('Compressed document entry is too large to preview')
    const entryEnd = cursor + 46 + nameLength + extraLength + commentLength
    if (entryEnd > bytes.byteLength) throw zipError()
    const name = decodeEntryName(bytes.subarray(cursor + 46, cursor + 46 + nameLength)).replace(/\\/g, '/')
    if (!name || name.includes('\0')) throw zipError()
    if (!name.endsWith('/')) {
      if (entries.has(name)) throw zipError()
      entries.set(name, {
        name,
        flags,
        method,
        crc32: crc,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      })
    }
    cursor = entryEnd
  }

  let totalBytesRead = 0

  const readEntry = async (entry: ZipEntry): Promise<Uint8Array> => {
    if (totalBytesRead + entry.uncompressedSize > maxTotalReadBytes) {
      throw zipError('Document preview exceeds its memory budget')
    }
    const local = entry.localHeaderOffset
    if (local + 30 > bytes.byteLength) throw zipError()
    if (view.getUint32(local, true) !== LOCAL_SIGNATURE) throw zipError()
    const localNameLength = view.getUint16(local + 26, true)
    const localExtraLength = view.getUint16(local + 28, true)
    const dataStart = local + 30 + localNameLength + localExtraLength
    if (dataStart + entry.compressedSize > bytes.byteLength) throw zipError()
    const localName = decodeEntryName(bytes.subarray(local + 30, local + 30 + localNameLength)).replace(/\\/g, '/')
    if (localName !== entry.name) throw zipError()
    const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize)
    let output: Uint8Array
    if (entry.method === 0) {
      if (entry.compressedSize !== entry.uncompressedSize) throw zipError()
      output = compressed.slice()
    } else {
      output = await inflateRaw(compressed, entry.uncompressedSize)
    }
    if (crc32(output) !== entry.crc32) throw zipError('Compressed document failed its integrity check')
    totalBytesRead += output.byteLength
    return output
  }

  return {
    names: Array.from(entries.keys()),
    has(name: string): boolean {
      return entries.has(name)
    },
    async read(name: string): Promise<Uint8Array> {
      const entry = entries.get(name)
      if (!entry) throw zipError('Document entry is missing')
      return readEntry(entry)
    },
    async readText(name: string): Promise<string | null> {
      const entry = entries.get(name)
      if (!entry) return null
      const data = await readEntry(entry)
      return new TextDecoder('utf-8', { fatal: false }).decode(data).replace(/^\uFEFF/, '')
    },
  }
}
