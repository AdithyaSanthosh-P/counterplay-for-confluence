import { adfToText } from '@shared/anchor'
import type { AdfNode } from '@shared/anchor'

export interface DocBlock {
  kind: 'h1' | 'h2' | 'h3' | 'p' | 'li'
  text: string
  /** Offset of this block's text in `PageDoc.text`, so highlights from `resolveQuote` can be clipped to it. */
  start: number
}

/** The design page as the doc pane shows it. `text` is exactly what contract section 8 resolves quotes against. */
export interface PageDoc {
  text: string
  blocks: DocBlock[]
}

/** Confluence's `atlas_doc_format`: blocks for display, plus the plain text the anchors point into. */
export function adfToPage(doc: AdfNode): PageDoc {
  const text = adfToText(doc)
  const blocks: DocBlock[] = []
  let cursor = 0
  const walk = (n: AdfNode) => {
    const kind =
      n.type === 'heading'
        ? (`h${Math.min(Math.max(Number(n.attrs?.level ?? 1), 1), 3)}` as DocBlock['kind'])
        : n.type === 'paragraph'
          ? 'p'
          : n.type === 'listItem'
            ? 'li'
            : null
    if (!kind) return (n.content ?? []).forEach(walk)
    const t = adfToText(n)
    if (!t.trim()) return
    const at = text.indexOf(t, cursor)
    if (at < 0) return
    blocks.push({ kind, text: t, start: at })
    cursor = at + t.length
  }
  walk(doc)
  return { text, blocks }
}
