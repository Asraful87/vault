import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { thumbnailBadge } from '../src/lib/thumbnail.ts'

describe('thumbnailBadge', () => {
  it('returns a PDF badge for PDFs', () => {
    assert.equal(thumbnailBadge('report.pdf', 'application/pdf', 2_000_000), 'PDF')
  })

  it('returns an archive badge for archive extensions', () => {
    assert.equal(thumbnailBadge('photos.zip', 'application/zip', 10_000_000), 'ZIP')
    assert.equal(thumbnailBadge('backup.tar.gz', 'application/gzip', 10_000_000), 'GZ')
  })

  it('returns a video badge only for oversized videos', () => {
    assert.equal(thumbnailBadge('clip.mp4', 'video/mp4', 8 * 1024 * 1024), null)
    assert.equal(thumbnailBadge('clip.mp4', 'video/mp4', 64 * 1024 * 1024), 'MP4')
  })

  it('returns no badge for images and small other files', () => {
    assert.equal(thumbnailBadge('photo.jpg', 'image/jpeg', 2_000_000), null)
    assert.equal(thumbnailBadge('song.mp3', 'audio/mpeg', 2_000_000), null)
  })
})