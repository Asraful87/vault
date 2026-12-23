import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  decodePreviewText,
  formatJsonPreview,
  isProbablyBinary,
  isSafeMarkdownUrl,
  parseCsvPreview,
  parseMarkdown,
  parseInlineMarkdown,
} from '../src/lib/textFormats.ts'

test('Markdown parses headings, emphasis, code, lists, tables, and drops unsafe links', () => {
  const source = [
    '# Title *em* and **bold**',
    '',
    'Paragraph with `inline code` and [safe](https://example.com/docs).',
    'Unsafe [link](javascript:alert(1)) and [file](file:///etc/passwd).',
    '',
    '> quoted line',
    '',
    '- first item',
    '- second item',
    '',
    '1. ordered one',
    '2. ordered two',
    '',
    '```ts',
    'const answer = 42',
    '```',
    '',
    '| Name | Value |',
    '| --- | ---: |',
    '| Alpha | 1 |',
    '| Beta | 2 |',
    '',
    '---',
  ].join('\n')

  const parsed = parseMarkdown(source)
  assert.equal(parsed.truncated, false)
  assert.deepEqual(parsed.blocks.map((block) => block.type), [
    'heading',
    'paragraph',
    'quote',
    'list',
    'list',
    'code',
    'table',
    'hr',
  ])

  const heading = parsed.blocks[0]
  assert.equal(heading.type, 'heading')
  if (heading.type === 'heading') {
    assert.equal(heading.level, 1)
    assert.equal(heading.children.some((token) => token.type === 'em'), true)
    assert.equal(heading.children.some((token) => token.type === 'strong'), true)
  }

  const paragraph = parsed.blocks[1]
  assert.equal(paragraph.type, 'paragraph')
  if (paragraph.type === 'paragraph') {
    const links = paragraph.children.filter((token) => token.type === 'link')
    assert.equal(links.length, 1)
    assert.equal(links[0].type === 'link' ? links[0].url : '', 'https://example.com/docs')
    // Unsafe schemes are rendered as plain text, not anchors.
    const flattened = JSON.stringify(paragraph.children)
    assert.doesNotMatch(flattened, /javascript:/)
    assert.doesNotMatch(flattened, /file:\/\/\//)
  }

  const unordered = parsed.blocks[3]
  if (unordered.type === 'list') {
    assert.equal(unordered.ordered, false)
    assert.equal(unordered.items.length, 2)
  }
  const ordered = parsed.blocks[4]
  if (ordered.type === 'list') {
    assert.equal(ordered.ordered, true)
    assert.equal(ordered.items.length, 2)
  }

  const code = parsed.blocks[5]
  if (code.type === 'code') {
    assert.equal(code.language, 'ts')
    assert.equal(code.text, 'const answer = 42')
  }

  const table = parsed.blocks[6]
  if (table.type === 'table') {
    assert.equal(table.header.length, 2)
    assert.equal(table.rows.length, 2)
  }
})

test('Markdown parser bounds large input and handles escaped characters and newlines', () => {
  const huge = Array.from({ length: 2200 }, (_, index) => `Paragraph ${index}`).join('\n\n')
  const parsed = parseMarkdown(huge)
  assert.equal(parsed.truncated, true)
  assert.ok(parsed.blocks.length <= 1500)

  const inline = parseInlineMarkdown('escaped \\*star\\* and `code`\nnext')
  assert.equal(inline[0]?.type, 'text')
  assert.match(inline.filter((token) => token.type === 'text').map((token) => token.type === 'text' ? token.text : '').join(''), /escaped \*star\* and/)
  assert.equal(inline.some((token) => token.type === 'code'), true)

  assert.equal(isSafeMarkdownUrl('https://example.com'), true)
  assert.equal(isSafeMarkdownUrl('mailto:user@example.com'), true)
  assert.equal(isSafeMarkdownUrl('javascript:alert(1)'), false)
  assert.equal(isSafeMarkdownUrl('java\nscript:alert(1)'), false)
  assert.equal(isSafeMarkdownUrl(''), false)
})

test('CSV parser handles quoted fields, escaped quotes, tabs, and row/column bounds', () => {
  const csv = 'name,note\r\n"Ada","said ""hello"""\r\n"Multi\nline",plain\r\n'
  const parsed = parseCsvPreview(csv)
  assert.equal(parsed.delimiter, ',')
  assert.equal(parsed.truncated, false)
  assert.deepEqual(parsed.rows, [
    ['name', 'note'],
    ['Ada', 'said "hello"'],
    ['Multi\nline', 'plain'],
  ])

  const tsv = parseCsvPreview('a\tb\n1\t2\n')
  assert.equal(tsv.delimiter, '\t')
  assert.deepEqual(tsv.rows, [['a', 'b'], ['1', '2']])

  const bounded = parseCsvPreview('a,b,c\n1,2,3\n4,5,6\n', { maxRows: 2, maxCols: 2 })
  assert.equal(bounded.truncated, true)
  assert.deepEqual(bounded.rows, [['a', 'b'], ['1', '2']])

  assert.deepEqual(parseCsvPreview('').rows, [])
  assert.deepEqual(parseCsvPreview('\uFEFF').rows, [])
})

test('JSON preview formats valid documents and preserves invalid text verbatim', () => {
  const valid = formatJsonPreview('{"b":1,"a":[true,null]}')
  assert.equal(valid.valid, true)
  assert.equal(valid.formatted, JSON.stringify({ b: 1, a: [true, null] }, null, 2))

  const invalid = formatJsonPreview('{"broken":')
  assert.equal(invalid.valid, false)
  assert.equal(invalid.formatted, '{"broken":')

  assert.deepEqual(formatJsonPreview('   '), { valid: true, formatted: '' })
})

test('binary detection and text decoding guard against mislabeled binary files', () => {
  assert.equal(isProbablyBinary(new Uint8Array([0, 1, 2, 3])), true)
  assert.equal(isProbablyBinary(new TextEncoder().encode('plain utf-8 text')), false)
  assert.equal(isProbablyBinary(new Uint8Array()), false)

  const decoded = decodePreviewText(new TextEncoder().encode('\uFEFFhello'))
  assert.deepEqual(decoded, { text: 'hello', binary: false })

  const binary = decodePreviewText(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]))
  assert.equal(binary.binary, true)
  assert.equal(binary.text, '')
})

test('Markdown inline parsing stays bounded on adversarial delimiter and token floods', () => {
  const brackets = `${'['.repeat(50_000)}]`
  const parsed = parseMarkdown(brackets)
  assert.equal(parsed.blocks.length, 1)
  const block = parsed.blocks[0]
  assert.equal(block.type, 'paragraph')
  if (block.type === 'paragraph') {
    let total = 0
    for (const token of block.children) if (token.type === 'text') total += token.text.length
    // The literal fallback keeps every character without generating 50k tokens.
    assert.equal(total, brackets.length)
    assert.ok(block.children.length <= 50_000)
  }

  const manyEmphasis = parseInlineMarkdown('*a* '.repeat(6_000))
  assert.ok(manyEmphasis.length < 6_000, 'inline token budget must cap generated tokens')

  const oversized = parseMarkdown('a'.repeat(300_001))
  assert.equal(oversized.truncated, true)
})

test('JSON preview refuses to amplify deeply nested or very wide documents', () => {
  const deep = `${'['.repeat(2_000)}${']'.repeat(2_000)}`
  const deepResult = formatJsonPreview(deep)
  assert.equal(deepResult.valid, true)
  assert.equal(deepResult.formatted, deep, 'complex JSON falls back to raw text without pretty-print amplification')

  const wide = JSON.stringify(Array.from({ length: 25_000 }, (_, index) => index))
  const wideResult = formatJsonPreview(wide)
  assert.equal(wideResult.valid, true)
  assert.equal(wideResult.formatted, wide)
})

test('CSV preview caps cell length without dropping later rows', () => {
  const parsed = parseCsvPreview(`${'a'.repeat(5_000)},b\n1,2\n`)
  assert.equal(parsed.truncated, true)
  assert.equal(parsed.rows.length, 2)
  assert.equal(parsed.rows[0][0].length, 2_000)
  assert.equal(parsed.rows[0][1], 'b')
  assert.deepEqual(parsed.rows[1], ['1', '2'])
})
