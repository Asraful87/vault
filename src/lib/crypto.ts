const textEncoder = new TextEncoder()
export const KDF_ITERATIONS = 600_000

export interface AesGcmEnvelope {
  ciphertext: ArrayBuffer
  iv: Uint8Array
}

export function randomBytes(length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 1 || length > 65_536) {
    throw new Error('Random byte length must be between 1 and 65536')
  }
  return crypto.getRandomValues(new Uint8Array(length))
}

export async function deriveAesKey(
  password: string,
  salt: Uint8Array,
  iterations = KDF_ITERATIONS,
): Promise<CryptoKey> {
  if (salt.byteLength < 16) throw new Error('PBKDF2 salt must be at least 16 bytes')
  if (!Number.isSafeInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) {
    throw new Error('PBKDF2 iteration count is outside supported security bounds')
  }
  const baseKey = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  )

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt as BufferSource,
      iterations,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

export async function encryptAesGcm(
  plaintext: ArrayBuffer,
  key: CryptoKey,
  iv = randomBytes(12),
  additionalData?: Uint8Array,
): Promise<AesGcmEnvelope> {
  if (iv.byteLength !== 12) throw new Error('AES-GCM IV must be 12 bytes')
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: additionalData as BufferSource | undefined,
    },
    key,
    plaintext,
  )

  return { ciphertext, iv }
}

export async function decryptAesGcm(
  ciphertext: ArrayBuffer,
  key: CryptoKey,
  iv: Uint8Array,
  additionalData?: Uint8Array,
): Promise<ArrayBuffer> {
  if (iv.byteLength !== 12) throw new Error('AES-GCM IV must be 12 bytes')
  return crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: additionalData as BufferSource | undefined,
    },
    key,
    ciphertext,
  )
}
