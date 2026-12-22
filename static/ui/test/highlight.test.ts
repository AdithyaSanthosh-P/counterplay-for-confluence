import { describe, expect, it } from 'vitest'
import { highlightsFor } from '../src/lib/highlight'
import { page, v0 } from './fixtures'

describe('highlightsFor', () => {
  it('finds the sentence each card was read from, as offsets into the page text', () => {
    const hl = highlightsFor(v0, page.text, ['start', 'oneCharge'])
    const quoted = hl.map((h) => page.text.slice(h.start, h.end))
    expect(quoted).toContain('The checkout service sends one payment request to the payment provider for each order.')
    expect(quoted).toContain('A customer must never be charged more than once.')
  })

  it('names the cards behind each highlight', () => {
    const hl = highlightsFor(v0, page.text, ['start', 'actor-none', 'client'])
    expect(hl).toHaveLength(1)
    expect(hl[0]!.cards.sort()).toEqual(['client', 'start'])
  })

  it('ignores cards that do not exist and quotes that no longer resolve', () => {
    expect(highlightsFor(v0, page.text, ['nothing'])).toEqual([])
    expect(highlightsFor(v0, 'A page that was rewritten.', ['start'])).toEqual([])
  })

  it('returns highlights in page order', () => {
    const hl = highlightsFor(v0, page.text, ['oneCharge', 'start'])
    expect(hl.map((h) => h.start)).toEqual([...hl.map((h) => h.start)].sort((a, b) => a - b))
  })
})
