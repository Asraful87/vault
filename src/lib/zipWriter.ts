export interface ZipSink {
  write(chunk: Uint8Array): Promise<void>
  /** Optional random-access support used to discard a partially written entry. */
  truncate?(size: number): Promise<void>
  /** Optional for sinks whose truncate operation does not reset the write cursor. */
  seek?(position: number): Promise<void>
}

export interface ZipWriterOptions {
  signal?: AbortSignal
  now?: () => Date
}

export interface ZipEntryWriteOptions {
  modified?: Date | string
  signal?: AbortSignal
  /** Called after each decrypted source chunk has been written to the archive. */
  onBytes?: (byteLength: number) => void
}

export interface ZipFileResult {
  bytes: number
  crc32: number
}

export interface ZipCloseResult {
  bytesWritten: number
  entryCount: number
}

interface ZipCentralEntry {
  name: Uint8Array
  flags: number
  method: number
  time: number
  date: number
  crc: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  directory: boolean
}

const LOCAL_SIGNATURE = 0x04034b50
const CENTRAL_SIGNATURE = 0x02014b50
const EOCD_SIGNATURE = 0x06054b50
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50
const UTF8_FLAG = 0x0800
const DATA_DESCRIPTOR_FLAG = 0x0008
const VERSION_NEEDED = 20
const VERSION_MADE_BY = 20
const MAX_ZIP32_VALUE = 0xfffffffe
const MAX_ZIP_ENTRIES = 0xfffe
const ZIP_EPOCH_YEAR = 1980
const encoder = new TextEncoder()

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

export function createAbortError(): Error {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

export function isAbortError(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null
    && 'name' in cause && (cause as { name?: unknown }).name === 'AbortError'
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createAbortError()
}

class StreamingCrc32 {
  private value = 0xffffffff

  update(bytes: Uint8Array): void {
    let value = this.value
    for (let index = 0; index < bytes.length; index += 1) {
      value = CRC_TABLE[(value ^ bytes[index]) & 0xff] ^ (value >>> 8)
    }
    this.value = value
  }

  digest(): number {
    return (this.value ^ 0xffffffff) >>> 0
  }
}

function dosDateTime(input: Date | string | undefined, fallback: Date): { time: number; date: number } {
  let date = input instanceof Date ? input : input === undefined ? fallback : new Date(input)
  if (Number.isNaN(date.getTime())) date = fallback
  const year = Math.min(2107, Math.max(ZIP_EPOCH_YEAR, date.getFullYear()))
  const month = Math.min(12, Math.max(1, date.getMonth() + 1))
  const day = Math.min(31, Math.max(1, date.getDate()))
  const hours = Math.min(23, Math.max(0, date.getHours()))
  const minutes = Math.min(59, Math.max(0, date.getMinutes()))
  const seconds = Math.min(59, Math.max(0, date.getSeconds()))
  return {
    time: (hours << 11) | (minutes << 5) | Math.floor(seconds / 2),
    date: ((year - ZIP_EPOCH_YEAR) << 9) | (month << 5) | day,
  }
}

function validateEntryName(name: string, directory: boolean): string {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('ZIP entry name is empty')
  }
  if (name.includes('\0') || name.includes('\\')) {
    throw new Error('ZIP entry name contains an unsupported character')
  }
  if (name.startsWith('/')) throw new Error('ZIP entry name has an invalid path')
  const trimmed = directory && name.endsWith('/') ? name.slice(0, -1) : name
  if (trimmed.length === 0 || !directory && trimmed.endsWith('/')) {
    throw new Error('ZIP entry name has an invalid path')
  }
  const parts = trimmed.split('/')
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) {
    throw new Error('ZIP entry name has an invalid path segment')
  }
  return directory ? `${trimmed}/` : trimmed
}

function writeUint16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true)
}

function writeUint32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true)
}

export class ZipWriter {
  private readonly sink: ZipSink
  private readonly signal?: AbortSignal
  private readonly now: () => Date
  private readonly entries: ZipCentralEntry[] = []
  private offset = 0
  private closed = false
  private aborted = false

  constructor(sink: ZipSink, options: ZipWriterOptions = {}) {
    this.sink = sink
    this.signal = options.signal
    this.now = options.now ?? (() => new Date())
  }

  get bytesWritten(): number {
    return this.offset
  }

  get entryCount(): number {
    return this.entries.length
  }

  get canRollback(): boolean {
    return typeof this.sink.truncate === 'function'
  }

  /** Returns a random-access checkpoint that can be restored after a failed entry. */
  checkpoint(): number {
    this.assertOpen()
    return this.offset
  }

  async addDirectory(name: string, modified?: Date | string): Promise<void> {
    this.assertOpen()
    throwIfAborted(this.signal)
    const entryName = validateEntryName(name, true)
    const nameBytes = encoder.encode(entryName)
    if (nameBytes.byteLength > 0xffff) throw new Error('ZIP entry name is too long')
    this.assertEntryCapacity()
    const { time, date } = dosDateTime(modified, this.now())
    const localHeaderOffset = this.offset
    const header = this.localHeader(nameBytes, UTF8_FLAG, 0, 0, 0, time, date)
    await this.writeBytes(header)
    this.entries.push({
      name: nameBytes,
      flags: UTF8_FLAG,
      method: 0,
      time,
      date,
      crc: 0,
      compressedSize: 0,
      uncompressedSize: 0,
      localHeaderOffset,
      directory: true,
    })
  }

  async addFile(
    name: string,
    source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
    options: Omit<ZipEntryWriteOptions, 'modified'> & { modified?: Date | string } = {},
  ): Promise<ZipFileResult> {
    this.assertOpen()
    const signal = options.signal ?? this.signal
    throwIfAborted(signal)
    const entryName = validateEntryName(name, false)
    const nameBytes = encoder.encode(entryName)
    if (nameBytes.byteLength > 0xffff) throw new Error('ZIP entry name is too long')
    this.assertEntryCapacity()
    const { time, date } = dosDateTime(options.modified, this.now())
    const localHeaderOffset = this.offset
    const flags = UTF8_FLAG | DATA_DESCRIPTOR_FLAG
    await this.writeBytes(this.localHeader(nameBytes, flags, 0, 0, 0, time, date))

    const crc = new StreamingCrc32()
    let bytes = 0
    for await (const chunk of source) {
      throwIfAborted(signal)
      if (!(chunk instanceof Uint8Array)) {
        throw new Error('ZIP source produced an unsupported chunk')
      }
      if (chunk.byteLength === 0) continue
      if (bytes + chunk.byteLength > MAX_ZIP32_VALUE) {
        throw new Error('ZIP entry exceeds the 4 GiB ZIP32 limit')
      }
      crc.update(chunk)
      await this.writeBytes(chunk)
      bytes += chunk.byteLength
      options.onBytes?.(chunk.byteLength)
    }
    throwIfAborted(signal)
    const checksum = crc.digest()
    await this.writeBytes(this.dataDescriptor(checksum, bytes, bytes))
    this.entries.push({
      name: nameBytes,
      flags,
      method: 0,
      time,
      date,
      crc: checksum,
      compressedSize: bytes,
      uncompressedSize: bytes,
      localHeaderOffset,
      directory: false,
    })
    return { bytes, crc32: checksum }
  }

  /**
   * Discards everything written after `checkpoint`. The caller must invoke this
   * only before the failed file entry has been committed to the central directory.
   */
  async rollback(checkpoint: number): Promise<void> {
    if (this.closed || this.aborted) throw new Error('ZIP archive is already closed')
    if (!Number.isSafeInteger(checkpoint) || checkpoint < 0 || checkpoint > this.offset) {
      throw new Error('ZIP rollback checkpoint is invalid')
    }
    if (!this.sink.truncate) {
      throw new Error('The download destination cannot discard a partially written file')
    }
    await this.sink.truncate(checkpoint)
    if (this.sink.seek) await this.sink.seek(checkpoint)
    this.offset = checkpoint
  }

  async close(): Promise<ZipCloseResult> {
    this.assertOpen()
    throwIfAborted(this.signal)
    const centralOffset = this.offset
    for (const entry of this.entries) {
      await this.writeBytes(this.centralHeader(entry))
    }
    const centralSize = this.offset - centralOffset
    const eocd = new Uint8Array(22)
    const view = new DataView(eocd.buffer)
    writeUint32(view, 0, EOCD_SIGNATURE)
    writeUint16(view, 4, 0)
    writeUint16(view, 6, 0)
    writeUint16(view, 8, this.entries.length)
    writeUint16(view, 10, this.entries.length)
    writeUint32(view, 12, centralSize)
    writeUint32(view, 16, centralOffset)
    writeUint16(view, 20, 0)
    await this.writeBytes(eocd)
    this.closed = true
    return { bytesWritten: this.offset, entryCount: this.entries.length }
  }

  /** Marks the archive as abandoned. The owning sink/file must be discarded by the caller. */
  abort(): void {
    this.aborted = true
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('ZIP archive is already closed')
    if (this.aborted) throw new Error('ZIP archive was abandoned')
  }

  private assertEntryCapacity(): void {
    if (this.entries.length >= MAX_ZIP_ENTRIES) {
      throw new Error('ZIP archive exceeds the 65,534 entry ZIP32 limit')
    }
  }

  private localHeader(
    name: Uint8Array,
    flags: number,
    crc: number,
    compressedSize: number,
    uncompressedSize: number,
    time: number,
    date: number,
  ): Uint8Array {
    const header = new Uint8Array(30 + name.byteLength)
    const view = new DataView(header.buffer)
    writeUint32(view, 0, LOCAL_SIGNATURE)
    writeUint16(view, 4, VERSION_NEEDED)
    writeUint16(view, 6, flags)
    writeUint16(view, 8, 0)
    writeUint16(view, 10, time)
    writeUint16(view, 12, date)
    writeUint32(view, 14, crc)
    writeUint32(view, 18, compressedSize)
    writeUint32(view, 22, uncompressedSize)
    writeUint16(view, 26, name.byteLength)
    writeUint16(view, 28, 0)
    header.set(name, 30)
    return header
  }

  private dataDescriptor(crc: number, compressedSize: number, uncompressedSize: number): Uint8Array {
    const descriptor = new Uint8Array(16)
    const view = new DataView(descriptor.buffer)
    writeUint32(view, 0, DATA_DESCRIPTOR_SIGNATURE)
    writeUint32(view, 4, crc)
    writeUint32(view, 8, compressedSize)
    writeUint32(view, 12, uncompressedSize)
    return descriptor
  }

  private centralHeader(entry: ZipCentralEntry): Uint8Array {
    const header = new Uint8Array(46 + entry.name.byteLength)
    const view = new DataView(header.buffer)
    writeUint32(view, 0, CENTRAL_SIGNATURE)
    writeUint16(view, 4, VERSION_MADE_BY)
    writeUint16(view, 6, VERSION_NEEDED)
    writeUint16(view, 8, entry.flags)
    writeUint16(view, 10, entry.method)
    writeUint16(view, 12, entry.time)
    writeUint16(view, 14, entry.date)
    writeUint32(view, 16, entry.crc)
    writeUint32(view, 20, entry.compressedSize)
    writeUint32(view, 24, entry.uncompressedSize)
    writeUint16(view, 28, entry.name.byteLength)
    writeUint16(view, 30, 0)
    writeUint16(view, 32, 0)
    writeUint16(view, 34, 0)
    writeUint16(view, 36, 0)
    writeUint32(view, 38, entry.directory ? 0x10 : 0)
    writeUint32(view, 42, entry.localHeaderOffset)
    header.set(entry.name, 46)
    return header
  }

  private async writeBytes(bytes: Uint8Array): Promise<void> {
    if (this.offset + bytes.byteLength > MAX_ZIP32_VALUE) {
      throw new Error('ZIP archive exceeds the 4 GiB ZIP32 limit')
    }
    await this.sink.write(bytes)
    this.offset += bytes.byteLength
  }
}
