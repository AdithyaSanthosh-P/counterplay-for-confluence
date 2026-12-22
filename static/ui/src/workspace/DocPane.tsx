import { Fragment, useEffect, useRef } from 'react'
import { selectedQuote } from '../lib/selection'
import type { Highlight } from '../lib/highlight'
import { scrollBehavior } from '../lib/motion'
import type { DocBlock, PageDoc } from '../lib/doc'

function Block({ block, highlights }: { block: DocBlock; highlights: Highlight[] }) {
  const end = block.start + block.text.length
  const parts: React.ReactNode[] = []
  let at = block.start
  for (const h of highlights) {
    const s = Math.max(h.start, block.start)
    const e = Math.min(h.end, end)
    if (e <= s) continue
    if (s > at) parts.push(<Fragment key={`t${at}`}>{text(block, at, s)}</Fragment>)
    parts.push(
      <mark key={`m${s}`} data-cards={h.cards.join(' ')} className="cp-mark">
        {text(block, s, e)}
      </mark>,
    )
    at = e
  }
  if (at < end) parts.push(<Fragment key={`t${at}`}>{text(block, at, end)}</Fragment>)
  const body = parts.length ? parts : block.text
  switch (block.kind) {
    case 'h1':
      return <h1 className="cp-doc-h1" data-start={block.start}>{body}</h1>
    case 'h2':
      return <h2 className="cp-doc-h2" data-start={block.start}>{body}</h2>
    case 'h3':
      return <h3 className="cp-doc-h3" data-start={block.start}>{body}</h3>
    case 'li':
      return <li data-start={block.start}>{body}</li>
    default:
      return <p data-start={block.start}>{body}</p>
  }
}
const text = (b: DocBlock, from: number, to: number) => b.text.slice(from - b.start, to - b.start)

/** The design page's text, with the sentences behind the cards in focus marked. */
export function DocPane({ page, highlights, onSelect }: { page: PageDoc; highlights: Highlight[]; onSelect?: (s: { quote: string; start: number }) => void }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const first = ref.current?.querySelector('mark')
    if (first && typeof first.scrollIntoView === 'function') first.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() })
  }, [highlights])
  return (
    <section
      ref={ref}
      className="cp-doc"
      aria-label="Design page"
      onMouseUp={() => {
        const s = onSelect && ref.current ? selectedQuote(ref.current) : null
        if (s) onSelect!(s)
      }}
      onKeyUp={(e) => {
        if (!e.shiftKey) return
        const s = onSelect && ref.current ? selectedQuote(ref.current) : null
        if (s) onSelect!(s)
      }}
    >
      {page.blocks.map((b) => (
        <Block key={b.start} block={b} highlights={highlights} />
      ))}
    </section>
  )
}
