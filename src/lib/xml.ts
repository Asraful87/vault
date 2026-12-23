export interface XmlNode {
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
  text: string
}

const MAX_XML_LENGTH = 12_000_000
const MAX_XML_NODES = 150_000
const MAX_XML_DEPTH = 64
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]*$/
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

export function localName(name: string): string {
  const separator = name.lastIndexOf(':')
  return separator >= 0 ? name.slice(separator + 1) : name
}

function malformed(): Error {
  return new Error('Document contains malformed XML')
}

export function decodeXmlEntities(value: string): string {
  if (!value.includes('&')) return value
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);/g, (_match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16)
      if (!Number.isSafeInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
        throw malformed()
      }
      return String.fromCodePoint(codePoint)
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10)
      if (!Number.isSafeInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
        throw malformed()
      }
      return String.fromCodePoint(codePoint)
    }
    const decoded = NAMED_ENTITIES[entity]
    if (decoded === undefined) throw malformed()
    return decoded
  })
}

export function parseXml(input: string): XmlNode {
  if (input.length > MAX_XML_LENGTH) throw new Error('Document XML is too large to preview')
  let source = input
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1)
  let index = 0
  let root: XmlNode | null = null
  const stack: XmlNode[] = []
  let nodeCount = 0

  const appendText = (raw: string): void => {
    const decoded = decodeXmlEntities(raw)
    if (stack.length === 0) {
      if (decoded.trim()) throw malformed()
      return
    }
    stack[stack.length - 1].text += decoded
  }

  while (index < source.length) {
    if (source[index] !== '<') {
      const nextTag = source.indexOf('<', index)
      const end = nextTag === -1 ? source.length : nextTag
      appendText(source.slice(index, end))
      index = end
      continue
    }

    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4)
      if (end === -1) throw malformed()
      index = end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', index)) {
      const end = source.indexOf(']]>', index + 9)
      if (end === -1) throw malformed()
      if (stack.length === 0) throw malformed()
      stack[stack.length - 1].text += source.slice(index + 9, end)
      index = end + 3
      continue
    }
    if (source.startsWith('<?', index)) {
      const end = source.indexOf('?>', index + 2)
      if (end === -1) throw malformed()
      index = end + 2
      continue
    }
    if (source.startsWith('<!', index)) {
      throw new Error('Document type declarations are not allowed in previews')
    }

    if (source.startsWith('</', index)) {
      const end = source.indexOf('>', index + 2)
      if (end === -1) throw malformed()
      const name = source.slice(index + 2, end).trim()
      const current = stack.pop()
      if (!current || current.name !== name) throw malformed()
      index = end + 1
      continue
    }

    const tagStart = index + 1
    let cursor = tagStart
    let quote = ''
    while (cursor < source.length) {
      const character = source[cursor]
      if (quote) {
        if (character === quote) quote = ''
      } else if (character === '"' || character === "'") {
        quote = character
      } else if (character === '>') {
        break
      }
      cursor += 1
    }
    if (cursor >= source.length) throw malformed()
    let inner = source.slice(tagStart, cursor).trim()
    let selfClosing = false
    if (inner.endsWith('/')) {
      selfClosing = true
      inner = inner.slice(0, -1).trimEnd()
    }
    if (!inner) throw malformed()

    let nameEnd = 0
    while (nameEnd < inner.length && !/\s/.test(inner[nameEnd])) nameEnd += 1
    const name = inner.slice(0, nameEnd)
    if (!NAME_PATTERN.test(name)) throw malformed()

    const attrs: Record<string, string> = {}
    let attributeIndex = nameEnd
    while (attributeIndex < inner.length) {
      while (attributeIndex < inner.length && /\s/.test(inner[attributeIndex])) attributeIndex += 1
      if (attributeIndex >= inner.length) break
      let attrEnd = attributeIndex
      while (attrEnd < inner.length && !/[\s=]/.test(inner[attrEnd])) attrEnd += 1
      const attrName = inner.slice(attributeIndex, attrEnd)
      if (!NAME_PATTERN.test(attrName)) throw malformed()
      attributeIndex = attrEnd
      while (attributeIndex < inner.length && /\s/.test(inner[attributeIndex])) attributeIndex += 1
      if (inner[attributeIndex] !== '=') throw malformed()
      attributeIndex += 1
      while (attributeIndex < inner.length && /\s/.test(inner[attributeIndex])) attributeIndex += 1
      const quoteCharacter = inner[attributeIndex]
      if (quoteCharacter !== '"' && quoteCharacter !== "'") throw malformed()
      attributeIndex += 1
      const valueEnd = inner.indexOf(quoteCharacter, attributeIndex)
      if (valueEnd === -1) throw malformed()
      if (Object.prototype.hasOwnProperty.call(attrs, attrName)) throw malformed()
      attrs[attrName] = decodeXmlEntities(inner.slice(attributeIndex, valueEnd))
      attributeIndex = valueEnd + 1
      if (Object.keys(attrs).length > 128) throw malformed()
    }

    nodeCount += 1
    if (nodeCount > MAX_XML_NODES) throw new Error('Document XML is too complex to preview')
    const node: XmlNode = { name, attrs, children: [], text: '' }
    if (stack.length === 0) {
      if (root) throw malformed()
      root = node
    } else {
      stack[stack.length - 1].children.push(node)
    }
    if (!selfClosing) {
      stack.push(node)
      if (stack.length > MAX_XML_DEPTH) throw new Error('Document XML is nested too deeply to preview')
    }
    index = cursor + 1
  }

  if (stack.length !== 0 || !root) throw malformed()
  return root
}

export function getAttr(node: XmlNode, name: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(node.attrs, name)) return node.attrs[name]
  // OOXML frequently prefixes attributes (w:val, r:id, ...). Match by local name
  // when the exact spelling was not found so namespace prefixes remain optional.
  const expectedLocal = localName(name)
  for (const [key, value] of Object.entries(node.attrs)) {
    if (localName(key) === expectedLocal) return value
  }
  return undefined
}

export function childNodes(node: XmlNode, local?: string): XmlNode[] {
  if (!local) return node.children
  return node.children.filter((child) => localName(child.name) === local)
}

export function firstChild(node: XmlNode, local: string): XmlNode | undefined {
  return node.children.find((child) => localName(child.name) === local)
}

export function firstDescendant(node: XmlNode, local: string): XmlNode | undefined {
  for (const child of node.children) {
    if (localName(child.name) === local) return child
    const nested = firstDescendant(child, local)
    if (nested) return nested
  }
  return undefined
}

export function descendants(node: XmlNode, local: string, output: XmlNode[] = []): XmlNode[] {
  for (const child of node.children) {
    if (localName(child.name) === local) output.push(child)
    descendants(child, local, output)
  }
  return output
}

export function textContent(node: XmlNode, skipLocals: ReadonlySet<string> = new Set()): string {
  if (skipLocals.has(localName(node.name))) return ''
  let text = node.text
  for (const child of node.children) {
    text += textContent(child, skipLocals)
  }
  return text.trim()
}
