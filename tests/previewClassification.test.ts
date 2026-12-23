import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  PREVIEW_LIMITS,
  classifyPreview,
  extensionOf,
  isTextLikeKind,
  previewKindLabel,
  previewSizeIssue,
  unsupportedReason,
} from '../src/lib/filePreview.ts'

test('classifies supported image, media, PDF, text, and Office formats by extension or MIME', () => {
  const cases: Array<[string, string | undefined, string, number | null, boolean]> = [
    ['photo.png', undefined, 'image', PREVIEW_LIMITS.imageBytes, false],
    ['scan.PDF', 'application/octet-stream', 'pdf', PREVIEW_LIMITS.pdfBytes, false],
    ['clip.mp4', undefined, 'video', PREVIEW_LIMITS.mediaBytes, false],
    ['voice.m4a', undefined, 'audio', PREVIEW_LIMITS.mediaBytes, false],
    ['notes.txt', undefined, 'text', PREVIEW_LIMITS.textBytes, true],
    ['README.md', undefined, 'markdown', PREVIEW_LIMITS.textBytes, true],
    ['data.json', undefined, 'json', PREVIEW_LIMITS.textBytes, true],
    ['table.csv', undefined, 'csv', PREVIEW_LIMITS.textBytes, true],
    ['report.docx', undefined, 'docx', PREVIEW_LIMITS.ooxmlBytes, false],
    ['budget.xlsx', undefined, 'xlsx', PREVIEW_LIMITS.ooxmlBytes, false],
    ['deck.pptx', undefined, 'pptx', PREVIEW_LIMITS.ooxmlBytes, false],
  ]

  for (const [name, type, kind, limit, prefixOnly] of cases) {
    const result = classifyPreview(name, type)
    assert.equal(result.kind, kind, name)
    assert.equal(result.limitBytes, limit, name)
    assert.equal(result.prefixOnly, prefixOnly, name)
  }

  assert.equal(classifyPreview('mystery', 'image/webp').kind, 'image')
  assert.equal(classifyPreview('mystery', 'application/pdf').kind, 'pdf')
  assert.equal(classifyPreview('mystery', 'text/markdown').kind, 'markdown')
  assert.equal(classifyPreview('mystery', 'text/csv').kind, 'csv')
  assert.equal(classifyPreview('script.ts', 'text/typescript').kind, 'text')
  assert.equal(classifyPreview('page.html', 'text/html').mime, 'text/html')
  assert.equal(extensionOf('archive.tar.GZ'), 'gz')
  assert.equal(extensionOf('.env'), '')
  assert.equal(extensionOf('folder.with.dots/file'), '')
})

test('unsupported, legacy, binary-adjacent, and archive formats get explicit fallbacks', () => {
  const legacy = classifyPreview('old.doc')
  assert.equal(legacy.kind, 'unsupported')
  assert.equal(legacy.limitBytes, null)
  assert.match(unsupportedReason(legacy), /Legacy Office formats/)

  const heic = classifyPreview('IMG_0001.HEIC')
  assert.equal(heic.kind, 'unsupported')
  assert.match(unsupportedReason(heic), /HEIC/)

  const archive = classifyPreview('backup.zip')
  assert.match(unsupportedReason(archive), /Archive files/)

  const executable = classifyPreview('setup.exe')
  assert.match(unsupportedReason(executable), /never opened in the browser/)

  const avi = classifyPreview('clip.avi')
  assert.match(unsupportedReason(avi), /video container/)

  const unknown = classifyPreview('file.bin', 'application/octet-stream')
  assert.equal(unknown.kind, 'unsupported')
  assert.match(unsupportedReason(unknown), /cannot be previewed safely/)

  assert.equal(classifyPreview('noext', 'text/plain').kind, 'text')
  assert.equal(classifyPreview('noext', 'application/octet-stream').kind, 'unsupported')
})

test('size limits are enforced for bounded formats and text-like files use prefix reads', () => {
  const image = classifyPreview('photo.jpg')
  assert.equal(previewSizeIssue(image, PREVIEW_LIMITS.imageBytes), null)
  assert.match(
    previewSizeIssue(image, PREVIEW_LIMITS.imageBytes + 1) ?? '',
    /Image previews are limited to 64 MB/,
  )

  const video = classifyPreview('movie.webm')
  assert.match(previewSizeIssue(video, PREVIEW_LIMITS.mediaBytes + 1) ?? '', /limited to 256 MB/)

  const pdf = classifyPreview('doc.pdf')
  assert.match(previewSizeIssue(pdf, PREVIEW_LIMITS.pdfBytes + 1) ?? '', /limited to 128 MB/)

  const docx = classifyPreview('doc.docx')
  assert.match(previewSizeIssue(docx, PREVIEW_LIMITS.ooxmlBytes + 1) ?? '', /limited to 64 MB/)

  // Text-like files never fail for being large; only a bounded prefix is read.
  const text = classifyPreview('huge.log')
  assert.equal(text.prefixOnly, true)
  assert.equal(previewSizeIssue(text, 500 * 1024 * 1024), null)
  assert.equal(isTextLikeKind('text'), true)
  assert.equal(isTextLikeKind('csv'), true)
  assert.equal(isTextLikeKind('json'), true)
  assert.equal(isTextLikeKind('markdown'), true)
  assert.equal(isTextLikeKind('image'), false)

  assert.equal(previewKindLabel('docx'), 'Word')
  assert.equal(previewKindLabel('xlsx'), 'Excel')
  assert.equal(previewKindLabel('pptx'), 'PowerPoint')
  assert.equal(previewKindLabel('unsupported'), 'File')
})
