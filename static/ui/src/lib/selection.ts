import { collapseWhitespace, resolveQuote } from '@shared/anchor'

/**
 * The `occurrence` (contract section 8) of `quote` whose match lies nearest to `start`, an offset into the page text,
 * counted with the same function that resolves quotes. Undefined when the quote does not resolve at all.
 */
export function occurrenceAt(text: string, quote: string, start: number): number | undefined {
  let best: { k: number; d: number } | undefined
  for (let k = 0; ; k++) {
    const r = resolveQuote(text, { quote, occurrence: k })
    if (!r) break
    const d = Math.abs(r.start - start)
    if (!best || d < best.d) best = { k, d }
  }
  return best?.k
}

/** The page text the user selected inside `root`, with its offset in the page text; null when nothing usable is selected. */
export function selectedQuote(root: HTMLElement): { quote: string; start: number } | null {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null
  const range = sel.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const quote = collapseWhitespace(sel.toString()).trim()
  if (!quote) return null
  const block = (range.startContainer.nodeType === 1 ? (range.startContainer as Element) : range.startContainer.parentElement)?.closest('[data-start]')
  if (!block) return { quote, start: 0 }
  const before = document.createRange()
  before.setStart(block, 0)
  before.setEnd(range.startContainer, range.startOffset)
  return { quote, start: Number(block.getAttribute('data-start')) + before.toString().length }
}
