import { decryptAesGcm, encryptAesGcm } from './crypto.ts'

export interface EncryptedFileChunk {
  id: string
  fileId: string
  index: number
  iv: Uint8Array
  ciphertext: ArrayBuffer
}

export function encryptedChunkId(fileId: string, index: number): string {
  return `${fileId}:${index.toString().padStart(10, '0')}`
}

function chunkAdditionalData(
  fileId: string,
  index: number,
  count: number,
  byteLength: number,
  chunkSize: number,
): Uint8Array {
  return new TextEncoder().encode(
    `file-chunk:v1:${fileId}:${index}:${count}:${byteLength}:${chunkSize}`,
  )
}

export function validateChunkDescriptor(
  chunk: EncryptedFileChunk,
  fileId: string,
  index: number,
  count: number,
  byteLength: number,
  chunkSize: number,
): void {
  if (
    !Number.isSafeInteger(index) || index < 0 ||
    !Number.isSafeInteger(count) || count < 1 ||
    !Number.isSafeInteger(byteLength) || byteLength < 0 ||
    !Number.isSafeInteger(chunkSize) || chunkSize < 1
  ) {
    throw new Error('Encrypted file chunks are missing, reordered, or malformed')
  }
  const expectedCount = Math.max(1, Math.ceil(byteLength / chunkSize))
  if (count !== expectedCount || index < 0 || index >= count) {
    throw new Error('Encrypted file chunks are missing, reordered, or malformed')
  }
  const expectedPlaintextLength = byteLength === 0
    ? 0
    : Math.min(chunkSize, byteLength - index * chunkSize)
  if (
    chunk.fileId !== fileId ||
    chunk.index !== index ||
    chunk.id !== encryptedChunkId(fileId, index) ||
    chunk.iv.byteLength !== 12 ||
    chunk.ciphertext.byteLength !== expectedPlaintextLength + 16
  ) {
    throw new Error('Encrypted file chunks are missing, reordered, or malformed')
  }
}

export function trackUniqueChunkIv(iv: Uint8Array, seen: Set<string>): void {
  if (iv.byteLength !== 12) throw new Error('Encrypted file chunk has an invalid IV')
  const identifier = Array.from(iv, (byte) => byte.toString(16).padStart(2, '0')).join('')
  if (seen.has(identifier)) throw new Error('Encrypted file contains a duplicate chunk IV')
  seen.add(identifier)
}

export async function encryptFileChunk(
  key: CryptoKey,
  fileId: string,
  index: number,
  count: number,
  byteLength: number,
  chunkSize: number,
  plaintext: ArrayBuffer,
  iv: Uint8Array,
): Promise<EncryptedFileChunk> {
  const encrypted = await encryptAesGcm(
    plaintext,
    key,
    iv,
    chunkAdditionalData(fileId, index, count, byteLength, chunkSize),
  )
  return {
    id: encryptedChunkId(fileId, index),
    fileId,
    index,
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
  }
}

export async function decryptFileChunk(
  key: CryptoKey,
  chunk: EncryptedFileChunk,
  count: number,
  byteLength: number,
  chunkSize: number,
): Promise<ArrayBuffer> {
  validateChunkDescriptor(chunk, chunk.fileId, chunk.index, count, byteLength, chunkSize)
  const plaintext = await decryptAesGcm(
    chunk.ciphertext,
    key,
    chunk.iv,
    chunkAdditionalData(chunk.fileId, chunk.index, count, byteLength, chunkSize),
  )
  const expectedLength = byteLength === 0
    ? 0
    : Math.min(chunkSize, byteLength - chunk.index * chunkSize)
  if (plaintext.byteLength !== expectedLength) {
    throw new Error('Encrypted file chunk length does not match its authenticated manifest')
  }
  return plaintext
}
