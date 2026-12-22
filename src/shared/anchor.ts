/**
 * Sentence anchoring and staleness, engine-contract section 8. Pure: used unchanged by the UI and the backend.
 * A quote resolves by exact substring search on the page's plain text after collapsing whitespace runs to one space.
 */
import type { Freshness } from '../contract/api'
import type { Card, Model, SourceRef } from '../contract/model'

/** The part of an Atlassian Document Format node this module reads. */
export interface AdfNode {
  type: string
  text?: string
  attrs?: Record<string, unknown>
  marks?: unknown[]
  content?: AdfNode[]
}

const INLINE = new Set(['text', 'hardBreak', 'mention', 'emoji', 'status', 'date', 'inlineCard', 'inlineExtension', 'mediaInline', 'placeholder'])

const attrText = (node: AdfNode, key: string) => (typeof node.attrs?.[key] === 'string' ? (node.attrs[key] as string) : '')

/** Plain text of an ADF document: inline content concatenated, blocks separated by a newline. */
export function adfToText(node: AdfNode): string {
  switch (node.type) {
    case 'text':
      return node.text ?? ''
    case 'hardBreak':
      return '\n'
    case 'mention':
    case 'status':
      return attrText(node, 'text')
    case 'emoji':
      return attrText(node, 'text') || attrText(node, 'shortName')
    case 'inlineCard':
      return attrText(node, 'url')
  }
  const children = node.content ?? []
  const parts = children.map(adfToText)
  // Blocks are separated by a newline; a block with no text (an extension, a media item) adds nothing.
  return children.some((c) => !INLINE.has(c.type)) ? parts.filter((s) => s !== '').join('\n') : parts.join('')
}

export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ')
}

/**
 * Where `ref` resolves in `text`, as offsets into `text` itself (so a reader can highlight it), or null.
 * The quote is collapsed and trimmed; occurrences are counted at every start position (overlaps included) in the collapsed text.
 */
export function resolveQuote(text: string, ref: Pick<SourceRef, 'quote' | 'occurrence'>): { start: number; end: number } | null {
  const quote = collapseWhitespace(ref.quote).trim()
  if (quote === '' || !Number.isInteger(ref.occurrence) || ref.occurrence < 0) return null

  // collapsed[i] stands for text[origin[i]] .. text[origin[i] + length[i]]: one character, or one whitespace run.
  let collapsed = ''
  const origin: number[] = []
  const length: number[] = []
  for (const m of text.matchAll(/\s+|\S/g)) {
    collapsed += /\s/.test(m[0]) ? ' ' : m[0]
    origin.push(m.index!)
    length.push(m[0].length)
  }

  let at = -1
  for (let n = 0; n <= ref.occurrence; n++) {
    at = collapsed.indexOf(quote, at + 1)
    if (at < 0) return null
  }
  const last = at + quote.length - 1
  return { start: origin[at]!, end: origin[last]! + length[last]! }
}

function modelCards(model: Model): Card[] {
  return [
    ...model.params, ...model.actors, ...model.vars, ...model.messages, ...model.timers,
    ...model.transitions, ...model.decisions, ...model.requirements,
  ]
}

/**
 * Section 8 for a stored result on a page: CURRENT when the result's model hash equals the stored model's hash
 * and every SourceRef of every card resolves on the current page text; NEEDS_RECONFIRM otherwise, with the cards
 * whose quotes no longer resolve returned set to draft. The input model is not changed.
 */
export function freshness(input: { resultModelHash: string; storedModelHash: string; model: Model; pageText: string }): {
  freshness: Freshness
  staleCardIds: string[]
  model: Model
} {
  const model = structuredClone(input.model)
  const stale = modelCards(model).filter((c) => (c.source ?? []).some((ref) => resolveQuote(input.pageText, ref) === null))
  for (const c of stale) c.status = 'draft'
  const current = input.resultModelHash === input.storedModelHash && stale.length === 0
  return { freshness: current ? 'CURRENT' : 'NEEDS_RECONFIRM', staleCardIds: stale.map((c) => c.id), model }
}
