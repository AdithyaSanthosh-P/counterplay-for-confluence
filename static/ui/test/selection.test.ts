import { describe, expect, it } from 'vitest'
import { resolveQuote } from '@shared/anchor'
import { occurrenceAt } from '../src/lib/selection'

describe('occurrenceAt', () => {
  const text = 'The client retries. The provider retries.\nThe client  stops.'
  it('picks the occurrence nearest the selection, counted as section 8 counts them', () => {
    expect(occurrenceAt(text, 'retries', 11)).toBe(0)
    expect(occurrenceAt(text, 'retries', 33)).toBe(1)
    expect(occurrenceAt(text, 'The client stops.', 42)).toBe(0) // whitespace collapses
    const k = occurrenceAt(text, 'The client', 42)!
    expect(resolveQuote(text, { quote: 'The client', occurrence: k })!.start).toBe(42)
  })
  it('is undefined for text that is not on the page', () => {
    expect(occurrenceAt(text, 'nowhere', 0)).toBeUndefined()
  })
})
