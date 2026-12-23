import { openZip, type ZipReader } from './zip.ts'
import {
  childNodes,
  descendants,
  firstChild,
  firstDescendant,
  getAttr,
  localName,
  parseXml,
  textContent,
  type XmlNode,
} from './xml.ts'

export type DocxBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list-item'; ordered: boolean; level: number; text: string }
  | { type: 'quote'; text: string }
  | { type: 'table'; rows: string[][] }

export interface DocxPreview {
  blocks: DocxBlock[]
  truncated: boolean
}

export interface XlsxSheet {
  name: string
  rows: string[][]
  truncated: boolean
}

export interface XlsxPreview {
  sheets: XlsxSheet[]
  truncated: boolean
}

export interface PptxSlide {
  index: number
  title: string
  lines: string[]
  truncated: boolean
}

export interface PptxPreview {
  slides: PptxSlide[]
  truncated: boolean
}

const MAX_DOCX_BLOCKS = 900
const MAX_DOCX_TABLE_ROWS = 80
const MAX_DOCX_TABLE_COLS = 24
const MAX_DOCX_CELL_CHARS = 4000
const MAX_XLSX_SHEETS = 10
const MAX_XLSX_ROWS = 200
const MAX_XLSX_COLS = 40
const MAX_XLSX_CELL_CHARS = 2000
const MAX_SHARED_STRINGS = 30_000
const MAX_PPTX_SLIDES = 80
const MAX_PPTX_LINES = 80
const MAX_PPTX_LINE_CHARS = 2000

const SKIP_TEXT_LOCALS = new Set(['rPh', 'phoneticPr', 'del', 'delText', 'instrText'])

function collapseWhitespace(value: string): string {
  return value.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
}

function xmlFor(zip: ZipReader, name: string, required = true): Promise<XmlNode> {
  return zip.readText(name).then((text) => {
    if (text === null) {
      if (required) throw new Error('Document is missing its main content')
      return null as unknown as XmlNode
    }
    return parseXml(text)
  })
}

function normalizeZipPath(baseDirectory: string, target: string): string {
  if (target.startsWith('/')) target = target.slice(1)
  const baseParts = baseDirectory ? baseDirectory.split('/').filter(Boolean) : []
  const parts = target.split('/')
  if (baseDirectory && !target.startsWith('xl/') && !target.startsWith('ppt/') && !target.startsWith('word/')) {
    // Relative relationship targets are resolved against the source part's directory.
    parts.unshift(...baseParts)
  }
  const resolved: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') resolved.pop()
    else resolved.push(part)
  }
  return resolved.join('/')
}

function readRelationships(xml: XmlNode | null): Map<string, string> {
  const relationships = new Map<string, string>()
  if (!xml) return relationships
  for (const node of descendants(xml, 'Relationship')) {
    const id = getAttr(node, 'Id')
    const target = getAttr(node, 'Target')
    if (id && target) relationships.set(id, target)
  }
  return relationships
}

function paragraphText(node: XmlNode): string {
  let output = ''
  for (const child of node.children) {
    const local = localName(child.name)
    if (local === 't') output += child.text
    else if (local === 'tab') output += '\t'
    else if (local === 'br' || local === 'cr') output += '\n'
    else if (local === 'noBreakHyphen') output += '-'
    else if (local === 'softHyphen') continue
    else if (SKIP_TEXT_LOCALS.has(local)) continue
    else output += paragraphText(child)
  }
  return output
}

function docxListFormats(xml: XmlNode | null): Map<string, Map<number, string>> {
  const formats = new Map<string, Map<number, string>>()
  if (!xml) return formats
  const abstractFormats = new Map<string, Map<number, string>>()
  for (const abstract of descendants(xml, 'abstractNum')) {
    const abstractId = getAttr(abstract, 'abstractNumId')
    if (!abstractId) continue
    const levels = new Map<number, string>()
    for (const level of childNodes(abstract, 'lvl')) {
      const levelIndex = Number(getAttr(level, 'ilvl') ?? '0')
      const formatNode = firstChild(level, 'numFmt')
      const format = formatNode ? getAttr(formatNode, 'val') : undefined
      if (Number.isSafeInteger(levelIndex) && format) levels.set(levelIndex, format)
    }
    abstractFormats.set(abstractId, levels)
  }
  for (const num of descendants(xml, 'num')) {
    const numId = getAttr(num, 'numId')
    const abstractRef = firstChild(num, 'abstractNumId')
    const abstractId = abstractRef ? getAttr(abstractRef, 'val') : undefined
    if (numId && abstractId) formats.set(numId, abstractFormats.get(abstractId) ?? new Map())
  }
  return formats
}

function docxTableBlocks(
  table: XmlNode,
  onBlock: (block: DocxBlock) => boolean,
): boolean {
  const rows: string[][] = []
  let truncated = false
  for (const row of childNodes(table, 'tr')) {
    if (rows.length >= MAX_DOCX_TABLE_ROWS) {
      truncated = true
      break
    }
    const cells: string[] = []
    for (const cell of childNodes(row, 'tc')) {
      if (cells.length >= MAX_DOCX_TABLE_COLS) {
        truncated = true
        break
      }
      const paragraphs = descendants(cell, 'p').map((paragraph) => collapseWhitespace(paragraphText(paragraph))).filter(Boolean)
      let cellText = paragraphs.length ? paragraphs.join('\n') : collapseWhitespace(textContent(cell))
      if (cellText.length > MAX_DOCX_CELL_CHARS) {
        cellText = `${cellText.slice(0, MAX_DOCX_CELL_CHARS)}…`
        truncated = true
      }
      cells.push(cellText)
    }
    if (cells.some(Boolean)) rows.push(cells)
  }
  if (rows.length && !onBlock({ type: 'table', rows })) return false
  return truncated
}

export async function parseDocx(bytes: Uint8Array): Promise<DocxPreview> {
  const zip = await openZip(bytes)
  const documentXml = await xmlFor(zip, 'word/document.xml')
  const numberingXml = await zip.readText('word/numbering.xml').then((text) => (text ? parseXml(text) : null)).catch(() => null)
  const listFormats = docxListFormats(numberingXml)
  const body = firstDescendant(documentXml, 'body')
  if (!body) throw new Error('Document is missing its main content')

  const blocks: DocxBlock[] = []
  let truncated = false
  const onBlock = (block: DocxBlock): boolean => {
    if (blocks.length >= MAX_DOCX_BLOCKS) {
      truncated = true
      return false
    }
    blocks.push(block)
    return true
  }

  const visitParagraph = (paragraph: XmlNode): boolean => {
    const text = collapseWhitespace(paragraphText(paragraph))
    if (!text) return true
    const properties = firstChild(paragraph, 'pPr')
    const styleNode = properties ? firstChild(properties, 'pStyle') : undefined
    const style = styleNode ? getAttr(styleNode, 'val') ?? '' : ''
    const headingMatch = style.match(/^Heading([1-6])$/i)
    if (headingMatch) {
      const level = Number(headingMatch[1]) as 1 | 2 | 3 | 4 | 5 | 6
      return onBlock({ type: 'heading', level, text })
    }
    if (/^Title$/i.test(style)) return onBlock({ type: 'heading', level: 1, text })
    if (/quote/i.test(style)) return onBlock({ type: 'quote', text })

    const numPr = properties ? firstChild(properties, 'numPr') : undefined
    if (numPr) {
      const ilvlNode = firstChild(numPr, 'ilvl')
      const numIdNode = firstChild(numPr, 'numId')
      const level = Math.min(5, Math.max(0, Number(ilvlNode ? getAttr(ilvlNode, 'val') : '0') || 0))
      const numId = numIdNode ? getAttr(numIdNode, 'val') : undefined
      const format = numId ? listFormats.get(numId)?.get(level) : undefined
      const ordered = Boolean(format && !['bullet', 'none'].includes(format)) || /listnumber/i.test(style)
      const block: DocxBlock = { type: 'list-item', ordered, level, text }
      if (!format && /listbullet/i.test(style)) block.ordered = false
      return onBlock(block)
    }

    const outlineNode = properties ? firstChild(properties, 'outlineLvl') : undefined
    if (outlineNode) {
      const outline = Number(getAttr(outlineNode, 'val'))
      if (Number.isSafeInteger(outline) && outline >= 0 && outline <= 5) {
        return onBlock({ type: 'heading', level: (outline + 1) as 1 | 2 | 3 | 4 | 5 | 6, text })
      }
    }
    return onBlock({ type: 'paragraph', text })
  }

  const walkContainer = (container: XmlNode): boolean => {
    for (const child of container.children) {
      const local = localName(child.name)
      if (local === 'p') {
        if (!visitParagraph(child)) return false
      } else if (local === 'tbl') {
        const tableTruncated = docxTableBlocks(child, onBlock)
        if (tableTruncated) truncated = true
        if (blocks.length >= MAX_DOCX_BLOCKS) {
          truncated = true
          return false
        }
      } else if (local === 'sdt') {
        const content = firstChild(child, 'sdtContent')
        if (content && !walkContainer(content)) return false
      }
    }
    return true
  }

  walkContainer(body)
  return { blocks, truncated }
}

function collectSharedString(node: XmlNode): string {
  let text = ''
  for (const child of node.children) {
    const local = localName(child.name)
    if (SKIP_TEXT_LOCALS.has(local)) continue
    if (local === 't') text += child.text
    else text += collectSharedString(child)
  }
  return text
}

function columnIndexFromRef(reference: string | undefined): number | null {
  if (!reference) return null
  const match = reference.match(/^([A-Z]+)\d+$/i)
  if (!match) return null
  let column = 0
  for (const character of match[1].toUpperCase()) {
    column = column * 26 + (character.charCodeAt(0) - 64)
  }
  return column - 1
}

function xlsxCellValue(cell: XmlNode, sharedStrings: string[]): string {
  const type = getAttr(cell, 't') ?? 'n'
  if (type === 'inlineStr') {
    const inline = firstChild(cell, 'is')
    return inline ? collectSharedString(inline) : ''
  }
  if (type === 's') {
    const valueNode = firstChild(cell, 'v')
    const raw = valueNode ? textContent(valueNode).trim() : ''
    const index = Number(raw)
    return Number.isSafeInteger(index) && index >= 0 && index < sharedStrings.length ? sharedStrings[index] : ''
  }
  const valueNode = firstChild(cell, 'v')
  const raw = valueNode ? textContent(valueNode) : ''
  if (type === 'b') return raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw
  return raw
}

export async function parseXlsx(bytes: Uint8Array): Promise<XlsxPreview> {
  const zip = await openZip(bytes)
  const workbook = await xmlFor(zip, 'xl/workbook.xml')
  const relationshipsXml = await zip.readText('xl/_rels/workbook.xml.rels')
    .then((text) => (text ? parseXml(text) : null))
    .catch(() => null)
  const relationships = readRelationships(relationshipsXml)
  const sheetsNode = firstDescendant(workbook, 'sheets')
  const sheetNodes = sheetsNode ? childNodes(sheetsNode, 'sheet') : []
  if (!sheetNodes.length) throw new Error('Workbook contains no readable sheets')

  const sharedStrings: string[] = []
  if (zip.has('xl/sharedStrings.xml')) {
    const sharedXml = await xmlFor(zip, 'xl/sharedStrings.xml')
    for (const item of childNodes(sharedXml, 'si')) {
      if (sharedStrings.length >= MAX_SHARED_STRINGS) break
      sharedStrings.push(collectSharedString(item))
    }
  }

  let truncated = false
  const sheets: XlsxSheet[] = []
  for (let sheetIndex = 0; sheetIndex < sheetNodes.length; sheetIndex += 1) {
    if (sheets.length >= MAX_XLSX_SHEETS) {
      truncated = true
      break
    }
    const sheetNode = sheetNodes[sheetIndex]
    const sheetName = getAttr(sheetNode, 'name') ?? `Sheet ${sheetIndex + 1}`
    const relationshipId = getAttr(sheetNode, 'r:id')
    const target = relationshipId ? relationships.get(relationshipId) : undefined
    const sheetPath = target
      ? normalizeZipPath('xl', target)
      : `xl/worksheets/sheet${sheetIndex + 1}.xml`
    if (!zip.has(sheetPath)) continue
    const sheetXml = await xmlFor(zip, sheetPath)
    const sheetData = firstDescendant(sheetXml, 'sheetData')
    const rowNodes = sheetData ? childNodes(sheetData, 'row') : []
    const rows: string[][] = []
    let sheetTruncated = rowNodes.length > MAX_XLSX_ROWS
    for (const rowNode of rowNodes) {
      if (rows.length >= MAX_XLSX_ROWS) {
        sheetTruncated = true
        break
      }
      const cells = childNodes(rowNode, 'c')
      const row: string[] = []
      let nextColumn = 0
      for (const cell of cells) {
        const referenceColumn = columnIndexFromRef(getAttr(cell, 'r'))
        const column = referenceColumn ?? nextColumn
        nextColumn = column + 1
        if (column >= MAX_XLSX_COLS) {
          sheetTruncated = true
          continue
        }
        let value = xlsxCellValue(cell, sharedStrings)
        if (value.length > MAX_XLSX_CELL_CHARS) {
          value = `${value.slice(0, MAX_XLSX_CELL_CHARS)}…`
          sheetTruncated = true
        }
        while (row.length <= column) row.push('')
        row[column] = value
      }
      while (row.length > 0 && row[row.length - 1] === '') row.pop()
      if (row.length) rows.push(row)
    }
    sheets.push({ name: sheetName, rows, truncated: sheetTruncated })
    if (sheetTruncated) truncated = true
  }

  if (!sheets.length) throw new Error('Workbook contains no readable sheets')
  return { sheets, truncated }
}

function pptxSlidePaths(zip: ZipReader): Promise<string[]> {
  const presentation = zip.readText('ppt/presentation.xml')
  const rels = zip.readText('ppt/_rels/presentation.xml.rels')
  return Promise.all([presentation, rels]).then(([presentationText, relsText]) => {
    if (presentationText && relsText) {
      try {
        const presentationXml = parseXml(presentationText)
        const relationships = readRelationships(parseXml(relsText))
        const slideIdList = firstDescendant(presentationXml, 'sldIdLst')
        const paths: string[] = []
        if (slideIdList) {
          for (const slideId of childNodes(slideIdList, 'sldId')) {
            const relationshipId = getAttr(slideId, 'r:id')
            const target = relationshipId ? relationships.get(relationshipId) : undefined
            if (target) {
              const path = normalizeZipPath('ppt', target)
              if (zip.has(path)) paths.push(path)
            }
          }
        }
        if (paths.length) return paths
      } catch {
        // Fall through to filename ordering for minimal or unconventional presentations.
      }
    }
    return zip.names
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((left, right) => {
        const leftNumber = Number(left.match(/(\d+)\.xml$/)?.[1] ?? 0)
        const rightNumber = Number(right.match(/(\d+)\.xml$/)?.[1] ?? 0)
        return leftNumber - rightNumber
      })
  })
}

function paragraphsFromTextBody(textBody: XmlNode): string[] {
  const lines: string[] = []
  for (const paragraph of descendants(textBody, 'p')) {
    let line = ''
    for (const child of paragraph.children) {
      const local = localName(child.name)
      if (local === 't') line += child.text
      else if (local === 'br') line += ' '
      else if (local === 'tab') line += '\t'
      else if (local === 'p') continue
      else line += collectPptxText(child)
    }
    const cleaned = collapseWhitespace(line)
    if (cleaned) lines.push(cleaned)
  }
  return lines
}

function collectPptxText(node: XmlNode): string {
  let text = ''
  for (const child of node.children) {
    const local = localName(child.name)
    if (local === 'p') continue
    if (local === 't') text += child.text
    else if (local === 'br') text += ' '
    else if (local === 'tab') text += '\t'
    else text += collectPptxText(child)
  }
  return text
}

function pptxPlaceholderType(shape: XmlNode): string {
  const nonVisual = firstDescendant(shape, 'nvSpPr')
  if (!nonVisual) return ''
  const properties = firstDescendant(nonVisual, 'nvPr')
  const placeholder = properties ? firstChild(properties, 'ph') : undefined
  return placeholder ? getAttr(placeholder, 'type') ?? 'body' : ''
}

export async function parsePptx(bytes: Uint8Array): Promise<PptxPreview> {
  const zip = await openZip(bytes)
  const slidePaths = await pptxSlidePaths(zip)
  if (!slidePaths.length) throw new Error('Presentation contains no readable slides')

  const slides: PptxSlide[] = []
  let truncated = false
  for (let index = 0; index < slidePaths.length; index += 1) {
    if (slides.length >= MAX_PPTX_SLIDES) {
      truncated = true
      break
    }
    const text = await zip.readText(slidePaths[index])
    if (!text) continue
    const root = parseXml(text)
    const titleParts: string[] = []
    const lines: string[] = []
    let slideTruncated = false

    for (const shape of descendants(root, 'sp')) {
      const placeholderType = pptxPlaceholderType(shape)
      if (placeholderType === 'sldNum' || placeholderType === 'dt' || placeholderType === 'ftr') continue
      const textBody = firstDescendant(shape, 'txBody')
      if (!textBody) continue
      const shapeLines = paragraphsFromTextBody(textBody)
      const isTitle = placeholderType === 'title' || placeholderType === 'ctrTitle'
      for (const line of shapeLines) {
        const clipped = line.length > MAX_PPTX_LINE_CHARS ? `${line.slice(0, MAX_PPTX_LINE_CHARS)}…` : line
        if (clipped.length !== line.length) slideTruncated = true
        if (isTitle) titleParts.push(clipped)
        else if (lines.length < MAX_PPTX_LINES) lines.push(clipped)
        else slideTruncated = true
      }
    }

    for (const table of descendants(root, 'tbl')) {
      for (const row of childNodes(table, 'tr')) {
        const cells: string[] = []
        for (const cell of childNodes(row, 'tc')) {
          const cellText = descendants(cell, 'p').map((paragraph) => collapseWhitespace(paragraphText(paragraph))).filter(Boolean).join(' ')
          cells.push(cellText)
        }
        const rowLine = cells.filter(Boolean).join('  ·  ')
        if (rowLine) {
          if (lines.length < MAX_PPTX_LINES) lines.push(rowLine)
          else slideTruncated = true
        }
      }
    }

    let title = collapseWhitespace(titleParts.join(' '))
    if (!title && lines.length) title = lines.shift() ?? ''
    slides.push({ index: index + 1, title, lines, truncated: slideTruncated })
  }

  return { slides, truncated }
}
