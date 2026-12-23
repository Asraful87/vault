import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { openZip } from '../src/lib/zip.ts'
import {
  childNodes,
  decodeXmlEntities,
  descendants,
  firstChild,
  firstDescendant,
  getAttr,
  localName,
  parseXml,
  textContent,
} from '../src/lib/xml.ts'
import { parseDocx, parsePptx, parseXlsx } from '../src/lib/ooxmlPreview.ts'
import { buildDocx, buildPptx, buildXlsx, buildZip } from './testFixtures.ts'

test('ZIP reader extracts stored and deflated entries with CRC validation', async () => {
  const archive = buildZip([
    { name: 'hello.txt', data: 'hello world' },
    { name: 'nested/data.bin', data: new Uint8Array([1, 2, 3, 250]), method: 8 },
  ])
  const zip = await openZip(archive)
  assert.deepEqual(zip.names, ['hello.txt', 'nested/data.bin'])
  assert.equal(zip.has('hello.txt'), true)
  assert.equal(zip.has('missing.txt'), false)
  assert.equal(await zip.readText('hello.txt'), 'hello world')
  assert.equal(await zip.readText('missing.txt'), null)
  assert.deepEqual(Array.from(await zip.read('nested/data.bin')), [1, 2, 3, 250])
  await assert.rejects(() => zip.read('missing.txt'), /entry is missing/)
})

test('ZIP reader rejects malformed, encrypted, oversized, and unsupported archives', async () => {
  const good = buildZip([{ name: 'a.txt', data: 'abcdef' }])
  await assert.rejects(() => openZip(good.slice(0, good.length - 8)), /malformed/)
  await assert.rejects(() => openZip(new TextEncoder().encode('not a zip archive at all')), /malformed/)

  await assert.rejects(
    () => openZip(buildZip([{ name: 'secret.txt', data: 'hidden', flags: 0x1 }])),
    /password-protected/,
  )
  await assert.rejects(
    () => openZip(buildZip([{ name: 'a.txt', data: 'abc', method: 12 }])),
    /unsupported compression/,
  )
  await assert.rejects(
    () => openZip(buildZip([{ name: 'a.txt', data: 'abcdef' }]), { maxEntryBytes: 4 }),
    /too large/,
  )
  await assert.rejects(
    () => openZip(buildZip([{ name: 'a.txt', data: 'a' }, { name: 'a.txt', data: 'b' }])),
    /malformed/,
  )
  await assert.rejects(
    () => openZip(buildZip([{ name: 'a.txt', data: 'x'.repeat(64) }]), { maxEntries: 0 }),
    /too many embedded entries/,
  )
})

test('ZIP reader verifies integrity, expansion bounds, and cumulative read budgets', async () => {
  const badCrc = buildZip([{ name: 'a.txt', data: 'hello', crcOverride: 0xdeadbeef }])
  const zipBadCrc = await openZip(badCrc)
  await assert.rejects(() => zipBadCrc.read('a.txt'), /integrity check/)

  const bomb = buildZip([{
    name: 'bomb.bin',
    data: new Uint8Array(2048),
    method: 8,
    uncompressedSizeOverride: 16,
  }])
  const zipBomb = await openZip(bomb)
  await assert.rejects(() => zipBomb.read('bomb.bin'), /expands beyond its declared size/)

  const budget = await openZip(buildZip([{ name: 'a.txt', data: '0123456789' }]), { maxTotalReadBytes: 4 })
  await assert.rejects(() => budget.read('a.txt'), /memory budget/)

  const truncatedDeflate = await openZip(buildZip([{
    name: 'broken.bin',
    data: new Uint8Array([0, 1, 2, 3, 4]),
    method: 8,
    compressedOverride: new Uint8Array([0xff, 0xff, 0xff]),
  }]))
  await assert.rejects(() => truncatedDeflate.read('broken.bin'), /malformed/)
})

test('XML parser handles namespaces, entities, comments, CDATA, and helper traversal', () => {
  const xml = parseXml(`\uFEFF<?xml version="1.0"?>
  <w:root xmlns:w="urn:w" data-id="7" empty="a&amp;b&#65;&#x42;">
    <!-- comment -->
    <w:item r:id="rId1"><![CDATA[<raw & text>]]></w:item>
    <w:item>Second &lt;item&gt;</w:item>
  </w:root>`)
  assert.equal(xml.name, 'w:root')
  assert.equal(localName(xml.name), 'root')
  assert.equal(getAttr(xml, 'data-id'), '7')
  assert.equal(getAttr(xml, 'empty'), 'a&bAB')
  assert.equal(textContent(xml), '<raw & text>Second <item>')
  const items = childNodes(xml, 'item')
  assert.equal(items.length, 2)
  assert.equal(localName(items[0].name), 'item')
  // Prefixed attribute lookup by local name.
  assert.equal(getAttr(items[0], 'r:id'), 'rId1')
  assert.equal(getAttr(items[0], 'missing'), undefined)
  assert.equal(firstChild(xml, 'item'), items[0])
  assert.equal(firstDescendant(xml, 'item'), items[0])
  assert.equal(descendants(xml, 'item').length, 2)
  assert.equal(decodeXmlEntities('&quot;&apos;&gt;&lt;&amp;'), `"'><&`)
})

test('XML parser rejects DTDs, unknown entities, malformed tags, and excessive depth', () => {
  assert.throws(
    () => parseXml('<!DOCTYPE root [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><root>&xxe;</root>'),
    /Document type declarations are not allowed/,
  )
  assert.throws(() => parseXml('<root>&unknown;</root>'), /malformed XML/)
  assert.throws(() => parseXml('<root><a></root>'), /malformed XML/)
  assert.throws(() => parseXml('<root>'), /malformed XML/)
  assert.throws(() => parseXml('<root/><root/>'), /malformed XML/)
  assert.throws(() => parseXml('<root a="1" a="2"/>'), /malformed XML/)
  assert.throws(() => parseXml(''), /malformed XML/)
  assert.throws(() => parseXml('<root>&#0;</root>'), /malformed XML/)

  const deep = `${'<a>'.repeat(70)}text${'</a>'.repeat(70)}`
  assert.throws(() => parseXml(deep), /nested too deeply/)
})

test('DOCX preview extracts headings, paragraphs, lists, and tables from stored and deflated archives', async () => {
  for (const method of [0, 8] as const) {
    const preview = await parseDocx(buildDocx({ method }))
    assert.equal(preview.truncated, false)
    assert.deepEqual(preview.blocks, [
      { type: 'heading', level: 1, text: 'Quarterly Report' },
      { type: 'paragraph', text: 'Hello world & team' },
      { type: 'list-item', ordered: true, level: 0, text: 'First item' },
      { type: 'list-item', ordered: true, level: 0, text: 'Second item' },
      { type: 'table', rows: [['A1', 'B1'], ['A2', 'B2']] },
    ])
  }
})

test('DOCX preview rejects missing content, rejects DTDs, and bounds huge documents', async () => {
  await assert.rejects(() => parseDocx(buildDocx({ includeDocument: false })), /missing its main content/)
  await assert.rejects(() => parseDocx(new TextEncoder().encode('not a zip')), /malformed/)
  await assert.rejects(
    () => parseDocx(buildDocx({
      documentXml: '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>&e;</w:t></w:r></w:p></w:body></w:document>',
    })),
    /Document type declarations are not allowed/,
  )

  const paragraphs = Array.from({ length: 920 }, (_, index) => `<w:p><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`).join('')
  const huge = await parseDocx(buildDocx({
    documentXml: `<w:document xmlns:w="urn:w"><w:body>${paragraphs}</w:body></w:document>`,
    includeNumbering: false,
  }))
  assert.equal(huge.truncated, true)
  assert.equal(huge.blocks.length, 900)
})

test('XLSX preview resolves sheets, shared strings, inline strings, booleans, and numbers', async () => {
  for (const method of [0, 8] as const) {
    const preview = await parseXlsx(buildXlsx({ method }))
    assert.equal(preview.truncated, false)
    assert.deepEqual(preview.sheets.map((sheet) => sheet.name), ['Summary', 'Raw'])
    assert.deepEqual(preview.sheets[0].rows, [
      ['Hello', 'World'],
      ['Inline text', 'TRUE', '42.5'],
    ])
    assert.deepEqual(preview.sheets[1].rows, [['7']])
  }
})

test('XLSX preview rejects invalid workbooks and bounds rows and columns', async () => {
  await assert.rejects(
    () => parseXlsx(buildXlsx({ workbookXml: '<workbook xmlns="urn:w"><sheets/></workbook>' })),
    /no readable sheets/,
  )
  await assert.rejects(() => parseXlsx(buildZip([{ name: 'xl/workbook.xml', data: '<!DOCTYPE x><x/>' }])), /Document type declarations/)

  const rows = Array.from({ length: 205 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}"><v>${index}</v></c><c r="AO1"><v>99</v></c></row>`).join('')
  const sheetXml = `<worksheet xmlns="urn:s"><sheetData>${rows}</sheetData></worksheet>`
  const bounded = await parseXlsx(buildXlsx({ sheet1Xml: sheetXml, skipSharedStrings: true }))
  assert.equal(bounded.truncated, true)
  assert.equal(bounded.sheets[0].rows.length, 200)
  assert.equal(bounded.sheets[0].truncated, true)
  // Column AO is beyond the 40-column preview bound.
  assert.equal(bounded.sheets[0].rows[0].length, 1)
})

test('PPTX preview resolves slide order, titles, body text, and excludes footers', async () => {
  for (const method of [0, 8] as const) {
    const preview = await parsePptx(buildPptx({ method }))
    assert.equal(preview.truncated, false)
    assert.equal(preview.slides.length, 2)
    assert.equal(preview.slides[0].title, 'Roadmap')
    assert.deepEqual(preview.slides[0].lines, ['Ship previews', 'Keep encryption'])
    assert.equal(preview.slides[1].title, 'Metrics')
    assert.deepEqual(preview.slides[1].lines, ['Zero plaintext leaks'])
  }

  const fallbackOrder = await parsePptx(buildPptx({ includePresentation: false }))
  assert.deepEqual(fallbackOrder.slides.map((slide) => slide.title), ['Roadmap', 'Metrics'])
})

test('PPTX preview rejects presentations without readable slides', async () => {
  await assert.rejects(
    () => parsePptx(buildPptx({ includePresentation: false, slideCount: 0 })),
    /no readable slides/,
  )
  await assert.rejects(() => parsePptx(new Uint8Array()), /malformed/)
})
