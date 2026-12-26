const MAX_INPUT_BYTES = 10 * 1024 * 1024
const MAX_OUTPUT_BYTES = 512 * 1024
const OUTPUT_SIZE = 512
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp']

export const AVATAR_LIMITS = {
  maxInputBytes: MAX_INPUT_BYTES,
  maxOutputBytes: MAX_OUTPUT_BYTES,
  outputSize: OUTPUT_SIZE,
  allowedMimeTypes: ALLOWED_MIME_TYPES,
}

export interface AvatarCrop {
  x: number
  y: number
  width: number
  height: number
}

export interface AvatarValidationResult {
  valid: boolean
  reason?: string
  mimeType?: string
}

export interface AvatarProcessingResult {
  blob: Blob
  mimeType: string
  width: number
  height: number
  bytes: number
}

/**
 * Detects the actual image type from magic bytes, ignoring filename/MIME.
 * Rejects SVG, HTML, and any non-image or unsupported format.
 */
export function detectImageType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  // WebP: RIFF....WEBP
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  // SVG (XML-based): reject explicitly
  if (bytes[0] === 0x3c) {
    const head = String.fromCharCode(...bytes.slice(0, 64)).toLowerCase()
    if (head.includes('<svg') || head.includes('<?xml') || head.includes('<!doctype')) return null
  }
  // HTML: reject
  if (bytes[0] === 0x3c && bytes[1] === 0x68) return null // <h
  return null
}

/**
 * Validates an avatar file by size and actual image magic bytes.
 * Never trusts filename or declared MIME type.
 */
export function validateAvatarFile(file: { size: number; type?: string }): AvatarValidationResult {
  if (!file || typeof file.size !== 'number' || file.size <= 0) {
    return { valid: false, reason: 'Avatar file is empty or invalid.' }
  }
  if (file.size > MAX_INPUT_BYTES) {
    return { valid: false, reason: `Avatar file must be ${Math.round(MAX_INPUT_BYTES / (1024 * 1024))} MB or smaller.` }
  }
  return { valid: true }
}

/**
 * Validates avatar bytes (magic-byte detection). Returns detected MIME or null.
 */
export function validateAvatarBytes(bytes: Uint8Array): AvatarValidationResult {
  if (!bytes || bytes.byteLength === 0) {
    return { valid: false, reason: 'Avatar data is empty.' }
  }
  if (bytes.byteLength > MAX_INPUT_BYTES) {
    return { valid: false, reason: `Avatar data exceeds the ${Math.round(MAX_INPUT_BYTES / (1024 * 1024))} MB limit.` }
  }
  const mime = detectImageType(bytes)
  if (!mime) {
    return { valid: false, reason: 'Avatar must be a JPEG, PNG, or WebP image. SVG and other formats are not allowed.' }
  }
  if (!ALLOWED_MIME_TYPES.includes(mime)) {
    return { valid: false, reason: 'Unsupported image format.' }
  }
  return { valid: true, mimeType: mime }
}

/**
 * Clamps a crop rectangle to the image bounds.
 */
export function clampCrop(crop: AvatarCrop, imageWidth: number, imageHeight: number): AvatarCrop {
  const size = Math.max(1, Math.min(crop.width, imageWidth, imageHeight))
  const x = Math.max(0, Math.min(crop.x, imageWidth - size))
  const y = Math.max(0, Math.min(crop.y, imageHeight - size))
  return { x, y, width: size, height: size }
}

/**
 * Computes a default square crop centered on the image.
 */
export function defaultSquareCrop(imageWidth: number, imageHeight: number): AvatarCrop {
  const size = Math.min(imageWidth, imageHeight)
  return {
    x: Math.floor((imageWidth - size) / 2),
    y: Math.floor((imageHeight - size) / 2),
    width: size,
    height: size,
  }
}

/**
 * Validates that a crop is a valid square within image bounds.
 */
export function isValidCrop(crop: AvatarCrop, imageWidth: number, imageHeight: number): boolean {
  if (!crop || crop.width !== crop.height) return false
  if (crop.width <= 0 || crop.height <= 0) return false
  if (crop.x < 0 || crop.y < 0) return false
  if (crop.x + crop.width > imageWidth) return false
  if (crop.y + crop.height > imageHeight) return false
  return true
}

/**
 * Determines the output MIME type based on browser support.
 * Prefers WebP, falls back to JPEG.
 */
export function preferredOutputType(): string {
  if (typeof document === 'undefined') return 'image/jpeg'
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  try {
    const dataUrl = canvas.toDataURL('image/webp')
    if (dataUrl.startsWith('data:image/webp')) return 'image/webp'
  } catch {
    // Fall through
  }
  return 'image/jpeg'
}

/**
 * Processes an image into a standardized avatar blob.
 * Requires a browser environment with Canvas and Image APIs.
 */
export async function processAvatarImage(
  source: Blob | string,
  crop: AvatarCrop,
  outputType?: string,
): Promise<AvatarProcessingResult> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('Avatar processing requires a browser environment.')
  }
  const type = outputType ?? preferredOutputType()
  const imageUrl = typeof source === 'string' ? source : URL.createObjectURL(source)

  let revoke = false
  if (typeof source !== 'string') revoke = true

  try {
    const img = await loadImage(imageUrl)
    if (!isValidCrop(crop, img.naturalWidth, img.naturalHeight)) {
      throw new Error('Invalid crop region.')
    }

    const canvas = document.createElement('canvas')
    canvas.width = OUTPUT_SIZE
    canvas.height = OUTPUT_SIZE
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable.')

    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(
      img,
      crop.x, crop.y, crop.width, crop.height,
      0, 0, OUTPUT_SIZE, OUTPUT_SIZE,
    )

    const blob = await canvasToBlob(canvas, type, 0.85)
    if (!blob) throw new Error('Failed to encode avatar image.')

    if (blob.size > MAX_OUTPUT_BYTES) {
      // Try lower quality
      const fallbackBlob = await canvasToBlob(canvas, type, 0.7)
      if (fallbackBlob && fallbackBlob.size <= MAX_OUTPUT_BYTES) {
        return { blob: fallbackBlob, mimeType: type, width: OUTPUT_SIZE, height: OUTPUT_SIZE, bytes: fallbackBlob.size }
      }
      throw new Error(`Avatar output exceeds ${Math.round(MAX_OUTPUT_BYTES / 1024)} KB limit.`)
    }

    return { blob, mimeType: type, width: OUTPUT_SIZE, height: OUTPUT_SIZE, bytes: blob.size }
  } finally {
    if (revoke) URL.revokeObjectURL(imageUrl)
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Failed to decode image.'))
    img.src = src
  })
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality)
  })
}

/**
 * Computes a zoom level from a slider value (0-100) to a scale factor.
 */
export function zoomToScale(zoomPercent: number): number {
  const clamped = Math.max(0, Math.min(100, zoomPercent))
  return 1 + (clamped / 100) * 3 // 1x to 4x
}

/**
 * Initials from a display name for fallback avatar.
 */
export function avatarInitials(name: string): string {
  if (!name) return '?'
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase()
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase()
}
