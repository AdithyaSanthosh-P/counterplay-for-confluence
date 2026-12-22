import type { Card, Model, Review, SourceRef } from '@contract'
import { resolveQuote } from '@shared/anchor'

const cardsOf = (m: Model): Card[] => [...m.params, ...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.requirements]

/**
 * Contract section 8 in the review. Once the page text has loaded, staleness is computed from it: a card is stale when any of
 * its quotes does not resolve on that text (so a sentence deleted after the review opened counts). Until then the backend's
 * staleCardIds stand, for cards still in the design. A card the backend flagged that has no quote left stays stale. The page
 * text is unread when its fetch failed, or (until it loads) when the backend said so. A stored Holds is then not shown as
 * current; Violated stays Violated (5.2).
 */
export interface Staleness {
  ids: Set<string>
  unread: boolean
}

export function stalenessOf(review: Review, model: Model, pageText?: string, pageFailed = false): Staleness {
  const cards = cardsOf(model)
  const flagged = new Set(review.staleCardIds ?? [])
  const ids =
    pageText === undefined
      ? new Set(cards.filter((c) => flagged.has(c.id)).map((c) => c.id))
      : new Set(
          cards
            .filter((c) => {
              const source: SourceRef[] = c.source ?? []
              return source.length ? source.some((ref) => resolveQuote(pageText, ref) === null) : flagged.has(c.id)
            })
            .map((c) => c.id),
        )
  return { ids, unread: pageFailed || (pageText === undefined && review.pageTextUnread === true) }
}

/** The verdict word to show: HOLDS reads Needs reconfirming on a stale design, Unknown when staleness is unknown. */
export function shown(verdict: string, s: Staleness): string {
  if (verdict !== 'HOLDS') return verdict
  if (s.unread) return 'UNKNOWN'
  return s.ids.size ? 'NEEDS_RECONFIRM' : verdict
}

/** One line saying why, or null when nothing is stale. */
export function staleLine(s: Staleness): string | null {
  if (s.unread) return 'The page text could not be read just now, so this result is not shown as current.'
  if (!s.ids.size) return null
  return `${s.ids.size === 1 ? '1 card quotes a sentence' : `${s.ids.size} cards quote sentences`} that changed on the page. Reconfirm ${s.ids.size === 1 ? 'it' : 'them'} in the Cards tab before trusting a Holds.`
}
