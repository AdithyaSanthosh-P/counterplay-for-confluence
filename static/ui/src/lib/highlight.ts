import { resolveQuote } from '@shared/anchor'
import type { Model } from '@contract'

export interface Highlight {
  /** Offsets into the page's plain text. */
  start: number
  end: number
  /** Ids of the cards whose sentence this is. */
  cards: string[]
}

/** The sentences behind `cardIds`, as merged ranges in page order. Quotes that no longer resolve are skipped. */
export function highlightsFor(model: Model, text: string, cardIds: string[]): Highlight[] {
  const all = [...model.params, ...model.actors, ...model.vars, ...model.messages, ...model.timers, ...model.transitions, ...model.decisions, ...model.requirements]
  const ranges: Highlight[] = []
  for (const id of new Set(cardIds)) {
    const card = all.find((c) => c.id === id)
    for (const ref of card?.source ?? []) {
      const at = resolveQuote(text, ref)
      if (at) ranges.push({ ...at, cards: [id] })
    }
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: Highlight[] = []
  for (const r of ranges) {
    const last = merged[merged.length - 1]
    if (last && r.start < last.end) {
      last.end = Math.max(last.end, r.end)
      for (const c of r.cards) if (!last.cards.includes(c)) last.cards.push(c)
    } else merged.push({ ...r, cards: [...r.cards] })
  }
  return merged
}
