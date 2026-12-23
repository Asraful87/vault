import { Fragment, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, FileSpreadsheet } from 'lucide-react'
import { parseMarkdown, type MarkdownBlock, type MarkdownInline } from '../../lib/textFormats.ts'
import type { DocxPreview, PptxPreview, XlsxPreview } from '../../lib/ooxmlPreview.ts'

function MarkdownInlines({ tokens }: { tokens: MarkdownInline[] }) {
  return (
    <>
      {tokens.map((token, index) => {
        switch (token.type) {
          case 'text':
            return <Fragment key={index}>{token.text}</Fragment>
          case 'code':
            return <code key={index}>{token.text}</code>
          case 'strong':
            return <strong key={index}><MarkdownInlines tokens={token.children} /></strong>
          case 'em':
            return <em key={index}><MarkdownInlines tokens={token.children} /></em>
          case 'link':
            return (
              <a key={index} href={token.url} target="_blank" rel="noreferrer noopener">
                <MarkdownInlines tokens={token.children} />
              </a>
            )
        }
      })}
    </>
  )
}

function MarkdownBlockView({ block }: { block: MarkdownBlock }) {
  switch (block.type) {
    case 'heading': {
      const level = Math.min(6, block.level + 1) as 2 | 3 | 4 | 5 | 6
      const Tag = `h${level}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      return <Tag><MarkdownInlines tokens={block.children} /></Tag>
    }
    case 'paragraph':
      return <p><MarkdownInlines tokens={block.children} /></p>
    case 'code':
      return (
        <div className="pv-md-code-block">
          <span className="pv-md-code-lang">{block.language}</span>
          <pre><code>{block.text}</code></pre>
        </div>
      )
    case 'quote':
      return <blockquote><MarkdownInlines tokens={block.children} /></blockquote>
    case 'hr':
      return <hr />
    case 'list':
      return block.ordered
        ? <ol>{block.items.map((item, index) => <li key={index}><MarkdownInlines tokens={item} /></li>)}</ol>
        : <ul>{block.items.map((item, index) => <li key={index}><MarkdownInlines tokens={item} /></li>)}</ul>
    case 'table':
      return (
        <div className="pv-table-scroll">
          <table className="pv-table pv-md-table">
            <thead>
              <tr>{block.header.map((cell, index) => <th key={index}><MarkdownInlines tokens={cell} /></th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}><MarkdownInlines tokens={cell} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}

export function MarkdownView({ text }: { text: string }) {
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered')
  const parsed = useMemo(() => parseMarkdown(text), [text])

  return (
    <div className="pv-markdown">
      <div className="pv-view-bar">
        <div className="pv-segmented" role="group" aria-label="Markdown display mode">
          <button type="button" className={mode === 'rendered' ? 'active' : ''} aria-pressed={mode === 'rendered'} onClick={() => setMode('rendered')}>Rendered</button>
          <button type="button" className={mode === 'source' ? 'active' : ''} aria-pressed={mode === 'source'} onClick={() => setMode('source')}>Source</button>
        </div>
        <span className="pv-view-note">Markdown is rendered as plain React elements. Remote images are not loaded.</span>
      </div>
      {mode === 'source' ? (
        <pre className="pv-code pv-markdown-source"><code>{text}</code></pre>
      ) : parsed.blocks.length === 0 ? (
        <p className="pv-empty-note">This Markdown document is empty.</p>
      ) : (
        <article className="pv-markdown-body">
          {parsed.blocks.map((block, index) => <MarkdownBlockView block={block} key={index} />)}
          {parsed.truncated && <p className="pv-truncated-note">Preview truncated after the first rendered sections.</p>}
        </article>
      )}
    </div>
  )
}

export function DocxView({ docx }: { docx: DocxPreview }) {
  const rendered = useMemo(() => {
    let orderedCounter = 0
    let previousType = ''
    return docx.blocks.map((block, index) => {
      if (block.type === 'list-item' && block.ordered) {
        if (previousType !== 'ordered-list') orderedCounter = 0
        orderedCounter += 1
        previousType = 'ordered-list'
        return { block, index, marker: `${orderedCounter}.` }
      }
      previousType = ''
      return { block, index, marker: block.type === 'list-item' ? '•' : '' }
    })
  }, [docx])

  if (docx.blocks.length === 0) {
    return (
      <div className="pv-document pv-docx">
        <p className="pv-empty-note">This document has no extractable text. It may contain only images or embedded objects; download it to view the full layout.</p>
      </div>
    )
  }

  return (
    <article className="pv-document pv-docx">
      {rendered.map(({ block, index, marker }) => {
        switch (block.type) {
          case 'heading': {
            const level = Math.min(6, block.level + 1) as 2 | 3 | 4 | 5 | 6
            const Tag = `h${level}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
            return <Tag key={index}>{block.text}</Tag>
          }
          case 'paragraph':
            return <p key={index}>{block.text}</p>
          case 'quote':
            return <blockquote key={index}>{block.text}</blockquote>
          case 'list-item':
            return (
              <div className="pv-docx-li" key={index} style={{ paddingLeft: `${block.level * 1.4}rem` }}>
                <span className="pv-docx-marker" aria-hidden="true">{marker}</span>
                <span>{block.text}</span>
              </div>
            )
          case 'table':
            return (
              <div className="pv-table-scroll" key={index}>
                <table className="pv-table pv-docx-table">
                  <tbody>
                    {block.rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        }
      })}
      {docx.truncated && <p className="pv-truncated-note">This document is long. Preview truncated after {docx.blocks.length} blocks.</p>}
      <p className="pv-docx-note">Text and table preview. Fonts, images, headers, and exact page layout are not rendered.</p>
    </article>
  )
}

function columnName(index: number): string {
  let value = index + 1
  let name = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    value = Math.floor((value - 1) / 26)
  }
  return name
}

export function XlsxView({ xlsx }: { xlsx: XlsxPreview }) {
  const [active, setActive] = useState(0)
  const sheet = xlsx.sheets[Math.min(active, xlsx.sheets.length - 1)]
  if (!sheet) return <p className="pv-empty-note">This workbook has no readable sheets.</p>
  const columns = sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)

  return (
    <div className="pv-spreadsheet">
      <div className="pv-sheet-tabs" role="tablist" aria-label="Workbook sheets">
        {xlsx.sheets.map((item, index) => (
          <button
            key={`${item.name}-${index}`}
            type="button"
            role="tab"
            aria-selected={index === active}
            className={index === active ? 'active' : ''}
            onClick={() => setActive(index)}
          >
            {item.name}
          </button>
        ))}
      </div>
      {sheetTruncatedNotice(sheet.truncated, xlsx.truncated)}
      {sheet.rows.length === 0 || columns === 0 ? (
        <div className="pv-empty-chart"><FileSpreadsheet size={26} /><strong>No cell values on this sheet</strong><span>Formatted values stored as formulas only are not calculated in this preview.</span></div>
      ) : (
        <div className="pv-table-scroll pv-sheet-scroll">
          <table className="pv-table pv-sheet-table">
            <thead>
              <tr>
                <th className="pv-corner" aria-hidden="true" />
                {Array.from({ length: columns }, (_, column) => <th key={column} scope="col">{columnName(column)}</th>)}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  <th scope="row">{rowIndex + 1}</th>
                  {Array.from({ length: columns }, (_, column) => <td key={column}>{row[column] ?? ''}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="pv-docx-note">Cell values and shared strings only. Formulas are not evaluated; charts, images, and styling are not rendered.</p>
    </div>
  )
}

function sheetTruncatedNotice(sheetTruncated: boolean, workbookTruncated: boolean) {
  if (!sheetTruncated && !workbookTruncated) return null
  return <p className="pv-truncated-note">Showing a bounded preview: up to 200 rows and 40 columns per sheet, and the first 10 sheets.</p>
}

export function PptxView({ pptx }: { pptx: PptxPreview }) {
  const [active, setActive] = useState(0)
  const index = Math.min(active, pptx.slides.length - 1)
  const slide = pptx.slides[index]
  if (!slide) return <p className="pv-empty-note">This presentation has no readable slides.</p>

  return (
    <div className="pv-deck">
      <div className="pv-slide-rail" role="tablist" aria-label="Presentation slides" aria-orientation="vertical">
        {pptx.slides.map((item, slideIndex) => (
          <button
            key={item.index}
            type="button"
            role="tab"
            aria-selected={slideIndex === index}
            className={`pv-slide-thumb ${slideIndex === index ? 'active' : ''}`}
            onClick={() => setActive(slideIndex)}
          >
            <span className="pv-slide-number">{slideIndex + 1}</span>
            <span className="pv-slide-thumb-title">{item.title || 'Untitled slide'}</span>
          </button>
        ))}
      </div>
      <div className="pv-slide-main">
        <div className="pv-slide-nav">
          <button type="button" className="pv-tool" onClick={() => setActive((current) => Math.max(0, current - 1))} disabled={index === 0} aria-label="Previous slide"><ChevronLeft size={17} /></button>
          <span>Slide {index + 1} of {pptx.slides.length}</span>
          <button type="button" className="pv-tool" onClick={() => setActive((current) => Math.min(pptx.slides.length - 1, current + 1))} disabled={index >= pptx.slides.length - 1} aria-label="Next slide"><ChevronRight size={17} /></button>
        </div>
        <div className="pv-slide-canvas">
          <h2>{slide.title || 'Untitled slide'}</h2>
          {slide.lines.length > 0 ? (
            <ul>{slide.lines.map((line, lineIndex) => <li key={lineIndex}>{line}</li>)}</ul>
          ) : (
            <p className="pv-empty-note">No text on this slide.</p>
          )}
        </div>
        {slide.truncated && <p className="pv-truncated-note">Text on this slide was truncated for preview.</p>}
        {pptx.truncated && <p className="pv-truncated-note">Showing the first {pptx.slides.length} slides.</p>}
        <p className="pv-docx-note">Text-only slide preview. Images, charts, geometry, and exact layout are not rendered. Speaker notes are not included.</p>
      </div>
    </div>
  )
}
