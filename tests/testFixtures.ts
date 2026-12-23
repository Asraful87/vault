import { deflateRawSync } from 'node:zlib'
import { crc32 } from '../src/lib/zip.ts'

export interface ZipFixtureEntry {
  name: string
  data: string | Uint8Array
  method?: number
  flags?: number
  crcOverride?: number
  uncompressedSizeOverride?: number
  compressedOverride?: Uint8Array
}

const encoder = new TextEncoder()

/**
 * Builds an in-memory ZIP archive for tests. Supports stored (0) and deflated (8)
 * entries plus deliberate overrides so malformed archives can be exercised.
 */
export function buildZip(entries: ZipFixtureEntry[]): Uint8Array {
  const prepared = entries.map((entry) => {
    const nameBytes = encoder.encode(entry.name)
    const dataBytes = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data
    const method = entry.method ?? 0
    const compressed = entry.compressedOverride
      ?? (method === 8 ? new Uint8Array(deflateRawSync(dataBytes)) : dataBytes)
    return {
      nameBytes,
      compressed,
      method,
      flags: entry.flags ?? 0,
      crc: entry.crcOverride ?? crc32(dataBytes),
      uncompressedSize: entry.uncompressedSizeOverride ?? dataBytes.length,
      localOffset: 0,
    }
  })

  let localSize = 0
  for (const entry of prepared) {
    entry.localOffset = localSize
    localSize += 30 + entry.nameBytes.length + entry.compressed.length
  }
  const centralSize = prepared.reduce((sum, entry) => sum + 46 + entry.nameBytes.length, 0)
  const output = new Uint8Array(localSize + centralSize + 22)
  const view = new DataView(output.buffer)

  let offset = 0
  for (const entry of prepared) {
    view.setUint32(offset, 0x04034b50, true)
    view.setUint16(offset + 4, 20, true)
    view.setUint16(offset + 6, entry.flags, true)
    view.setUint16(offset + 8, entry.method, true)
    view.setUint16(offset + 10, 0, true)
    view.setUint16(offset + 12, 0, true)
    view.setUint32(offset + 14, entry.crc, true)
    view.setUint32(offset + 18, entry.compressed.length, true)
    view.setUint32(offset + 22, entry.uncompressedSize, true)
    view.setUint16(offset + 26, entry.nameBytes.length, true)
    view.setUint16(offset + 28, 0, true)
    output.set(entry.nameBytes, offset + 30)
    output.set(entry.compressed, offset + 30 + entry.nameBytes.length)
    offset += 30 + entry.nameBytes.length + entry.compressed.length
  }

  const centralOffset = offset
  for (const entry of prepared) {
    view.setUint32(offset, 0x02014b50, true)
    view.setUint16(offset + 4, 20, true)
    view.setUint16(offset + 6, 20, true)
    view.setUint16(offset + 8, entry.flags, true)
    view.setUint16(offset + 10, entry.method, true)
    view.setUint16(offset + 12, 0, true)
    view.setUint16(offset + 14, 0, true)
    view.setUint32(offset + 16, entry.crc, true)
    view.setUint32(offset + 20, entry.compressed.length, true)
    view.setUint32(offset + 24, entry.uncompressedSize, true)
    view.setUint16(offset + 28, entry.nameBytes.length, true)
    view.setUint16(offset + 30, 0, true)
    view.setUint16(offset + 32, 0, true)
    view.setUint16(offset + 34, 0, true)
    view.setUint16(offset + 36, 0, true)
    view.setUint32(offset + 38, 0, true)
    view.setUint32(offset + 42, entry.localOffset, true)
    output.set(entry.nameBytes, offset + 46)
    offset += 46 + entry.nameBytes.length
  }

  view.setUint32(offset, 0x06054b50, true)
  view.setUint16(offset + 4, 0, true)
  view.setUint16(offset + 6, 0, true)
  view.setUint16(offset + 8, prepared.length, true)
  view.setUint16(offset + 10, prepared.length, true)
  view.setUint32(offset + 12, centralSize, true)
  view.setUint32(offset + 16, centralOffset, true)
  view.setUint16(offset + 20, 0, true)
  return output
}

export const DOCX_DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly Report</w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:r><w:t>world &amp; team</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Second item</w:t></w:r></w:p>
    <w:tbl>
      <w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
  </w:body>
</w:document>`

const DOCX_NUMBERING_XML = `<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`

export function buildDocx(options: {
  documentXml?: string
  includeDocument?: boolean
  includeNumbering?: boolean
  method?: 0 | 8
} = {}): Uint8Array {
  const entries: ZipFixtureEntry[] = []
  if (options.includeDocument !== false) {
    entries.push({ name: 'word/document.xml', data: options.documentXml ?? DOCX_DOCUMENT_XML, method: options.method ?? 0 })
  }
  if (options.includeNumbering !== false) {
    entries.push({ name: 'word/numbering.xml', data: DOCX_NUMBERING_XML, method: options.method ?? 0 })
  }
  entries.push({ name: '[Content_Types].xml', data: '<Types/>' })
  return buildZip(entries)
}

const XLSX_WORKBOOK_XML = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="Raw" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`

const XLSX_RELS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`

const XLSX_SHARED_STRINGS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
  <si><t>Hello</t></si>
  <si><t>World</t></si>
</sst>`

const XLSX_SHEET1_XML = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>Inline text</t></is></c>
      <c r="B2" t="b"><v>1</v></c>
      <c r="C2"><v>42.5</v></c>
    </row>
  </sheetData>
</worksheet>`

const XLSX_SHEET2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData>
</worksheet>`

export function buildXlsx(options: {
  workbookXml?: string
  sheet1Xml?: string
  skipSharedStrings?: boolean
  method?: 0 | 8
} = {}): Uint8Array {
  const entries: ZipFixtureEntry[] = [
    { name: 'xl/workbook.xml', data: options.workbookXml ?? XLSX_WORKBOOK_XML, method: options.method ?? 0 },
    { name: 'xl/_rels/workbook.xml.rels', data: XLSX_RELS_XML, method: options.method ?? 0 },
    { name: 'xl/worksheets/sheet1.xml', data: options.sheet1Xml ?? XLSX_SHEET1_XML, method: options.method ?? 0 },
    { name: 'xl/worksheets/sheet2.xml', data: XLSX_SHEET2_XML, method: options.method ?? 0 },
  ]
  if (!options.skipSharedStrings) {
    entries.unshift({ name: 'xl/sharedStrings.xml', data: XLSX_SHARED_STRINGS_XML, method: options.method ?? 0 })
  }
  return buildZip(entries)
}

const PPTX_PRESENTATION_XML = `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rId2"/>
  </p:sldIdLst>
</p:presentation>`

const PPTX_RELS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`

function slideXml(title: string, bullets: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/>${bullets.map((bullet) => `<a:p><a:r><a:t>${bullet}</a:t></a:r></a:p>`).join('')}</p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="4" name="Footer"/><p:cNvSpPr/><p:nvPr><p:ph type="ftr"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Confidential footer</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`
}

export function buildPptx(options: { includePresentation?: boolean; slideCount?: number; method?: 0 | 8 } = {}): Uint8Array {
  const entries: ZipFixtureEntry[] = []
  if (options.includePresentation !== false) {
    entries.push({ name: 'ppt/presentation.xml', data: PPTX_PRESENTATION_XML, method: options.method ?? 0 })
    entries.push({ name: 'ppt/_rels/presentation.xml.rels', data: PPTX_RELS_XML, method: options.method ?? 0 })
  }
  const slideCount = options.slideCount ?? 2
  if (slideCount >= 1) {
    entries.push({ name: 'ppt/slides/slide1.xml', data: slideXml('Roadmap', ['Ship previews', 'Keep encryption']), method: options.method ?? 0 })
  }
  if (slideCount >= 2) {
    entries.push({ name: 'ppt/slides/slide2.xml', data: slideXml('Metrics', ['Zero plaintext leaks']), method: options.method ?? 0 })
  }
  return buildZip(entries)
}
