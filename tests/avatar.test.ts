import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  AVATAR_LIMITS,
  avatarInitials,
  clampCrop,
  defaultSquareCrop,
  detectImageType,
  isValidCrop,
  preferredOutputType,
  validateAvatarBytes,
  validateAvatarFile,
  zoomToScale,
} from '../src/lib/avatar.ts'

function bytes(...values: number[]): Uint8Array {
  return new Uint8Array(values)
}

const JPEG_MAGIC = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]
const WEBP_MAGIC = [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]
const SVG_MAGIC = [0x3c, 0x73, 0x76, 0x67, 0x20, 0x78, 0x6d, 0x6c, 0x6e, 0x73, 0x3d, 0x22]

test('AVATAR_LIMITS are sensible', () => {
  assert.strictEqual(AVATAR_LIMITS.maxInputBytes, 10 * 1024 * 1024)
  assert.strictEqual(AVATAR_LIMITS.maxOutputBytes, 512 * 1024)
  assert.strictEqual(AVATAR_LIMITS.outputSize, 512)
  assert.deepStrictEqual(AVATAR_LIMITS.allowedMimeTypes, ['image/jpeg', 'image/png', 'image/webp'])
})

test('detectImageType identifies JPEG/PNG/WebP from magic bytes', () => {
  assert.strictEqual(detectImageType(bytes(...JPEG_MAGIC)), 'image/jpeg')
  assert.strictEqual(detectImageType(bytes(...PNG_MAGIC)), 'image/png')
  assert.strictEqual(detectImageType(bytes(...WEBP_MAGIC)), 'image/webp')
})

test('detectImageType rejects SVG/HTML/unknown', () => {
  assert.strictEqual(detectImageType(bytes(...SVG_MAGIC)), null)
  assert.strictEqual(detectImageType(bytes(0x3c, 0x68, 0x74, 0x6d, 0x6c)), null)
  assert.strictEqual(detectImageType(bytes(0x00, 0x00, 0x00, 0x00)), null)
  assert.strictEqual(detectImageType(bytes(0xff, 0xd8)), null) // too short
})

test('validateAvatarFile rejects empty/oversized', () => {
  assert.strictEqual(validateAvatarFile({ size: 0 }).valid, false)
  assert.strictEqual(validateAvatarFile({ size: -1 }).valid, false)
  assert.strictEqual(validateAvatarFile({ size: 11 * 1024 * 1024 }).valid, false)
  assert.strictEqual(validateAvatarFile({ size: 100 }).valid, true)
})

test('validateAvatarBytes validates magic bytes and size', () => {
  assert.strictEqual(validateAvatarBytes(bytes(...JPEG_MAGIC)).valid, true)
  assert.strictEqual(validateAvatarBytes(bytes(...JPEG_MAGIC)).mimeType, 'image/jpeg')
  assert.strictEqual(validateAvatarBytes(bytes(...SVG_MAGIC)).valid, false)
  assert.strictEqual(validateAvatarBytes(new Uint8Array(0)).valid, false)
  const big = new Uint8Array(11 * 1024 * 1024)
  big.set(JPEG_MAGIC)
  assert.strictEqual(validateAvatarBytes(big).valid, false)
})

test('defaultSquareCrop centers on smaller dimension', () => {
  const crop = defaultSquareCrop(1920, 1080)
  assert.strictEqual(crop.width, 1080)
  assert.strictEqual(crop.height, 1080)
  assert.strictEqual(crop.x, 420)
  assert.strictEqual(crop.y, 0)
  const portrait = defaultSquareCrop(800, 1200)
  assert.strictEqual(portrait.width, 800)
  assert.strictEqual(portrait.height, 800)
  assert.strictEqual(portrait.x, 0)
  assert.strictEqual(portrait.y, 200)
})

test('clampCrop enforces square within bounds', () => {
  const clamped = clampCrop({ x: -10, y: 5, width: 2000, height: 2000 }, 100, 100)
  assert.strictEqual(clamped.width, 100)
  assert.strictEqual(clamped.height, 100)
  assert.strictEqual(clamped.x, 0)
  assert.strictEqual(clamped.y, 0)
})

test('isValidCrop checks square and bounds', () => {
  assert.strictEqual(isValidCrop({ x: 0, y: 0, width: 100, height: 100 }, 200, 200), true)
  assert.strictEqual(isValidCrop({ x: 0, y: 0, width: 100, height: 101 }, 200, 200), false) // not square
  assert.strictEqual(isValidCrop({ x: 0, y: 0, width: 0, height: 0 }, 200, 200), false)
  assert.strictEqual(isValidCrop({ x: 150, y: 0, width: 100, height: 100 }, 200, 200), false) // out of bounds
  assert.strictEqual(isValidCrop({ x: 0, y: -1, width: 100, height: 100 }, 200, 200), false)
})

test('zoomToScale maps 0-100 to 1x-4x', () => {
  assert.strictEqual(zoomToScale(0), 1)
  assert.strictEqual(zoomToScale(100), 4)
  assert.strictEqual(zoomToScale(50), 2.5)
  assert.strictEqual(zoomToScale(-10), 1)
  assert.strictEqual(zoomToScale(200), 4)
})

test('avatarInitials produces initials', () => {
  assert.strictEqual(avatarInitials('John Doe'), 'JD')
  assert.strictEqual(avatarInitials('Alice'), 'A')
  assert.strictEqual(avatarInitials(''), '?')
  assert.strictEqual(avatarInitials('  '), '?')
  assert.strictEqual(avatarInitials('Mary Jane Watson'), 'MW')
})

test('preferredOutputType returns a valid mime type', () => {
  const type = preferredOutputType()
  assert.ok(type === 'image/webp' || type === 'image/jpeg')
})
