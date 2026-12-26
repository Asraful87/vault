import { highlightSearchMatches } from '../../lib/search/engine.ts'

export function HighlightedText({ text, tokens }: { text: string; tokens: readonly string[] }) {
  const segments = highlightSearchMatches(text, tokens)
  return (
    <>
      {segments.map((segment, index) => segment.highlighted
        ? <mark className="smart-search-mark" key={index}>{segment.text}</mark>
        : <span key={index}>{segment.text}</span>)}
    </>
  )
}
