import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Model } from '../../src/contract'
import { adfToText, collapseWhitespace, freshness, resolveQuote, type AdfNode } from '../../src/shared/anchor'
import { modelFixtures, paymentPageSentences } from '../../fixtures/models/payment'

// engine-contract section 8: a quote resolves by exact substring search on the page's plain text
// after collapsing whitespace runs to one space; `occurrence` is the 0-based index among identical substrings.

const pageAdf = JSON.parse(readFileSync(new URL('../../fixtures/pages/payment-retry.adf.json', import.meta.url), 'utf8')) as AdfNode
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const v0 = (): Model => clone(modelFixtures['payment-retry-v0'] as Model)
const doc = (...content: AdfNode[]): AdfNode => ({ type: 'doc', version: 1, content } as AdfNode)
const p = (...content: AdfNode[]): AdfNode => ({ type: 'paragraph', content })
const t = (text: string): AdfNode => ({ type: 'text', text })

function cards(model: Model) {
  return [
    ...model.params, ...model.actors, ...model.vars, ...model.messages, ...model.timers,
    ...model.transitions, ...model.decisions, ...model.requirements,
  ]
}

describe('adfToText', () => {
  it('keeps every sentence of the payment page fixture', () => {
    const text = collapseWhitespace(adfToText(pageAdf))
    for (const s of paymentPageSentences) expect(text).toContain(s)
    expect(text).toContain('Payment retry design')
  })

  it('separates blocks, so sentences in two paragraphs do not run together', () => {
    expect(collapseWhitespace(adfToText(doc(p(t('One.')), p(t('Two.')))))).toBe('One. Two.')
  })

  it('reads inline atoms as the text a reader sees, and ignores marks and extension nodes', () => {
    const text = adfToText(
      doc(
        p(
          { type: 'text', text: 'Bold', marks: [{ type: 'strong' }] },
          { type: 'hardBreak' },
          { type: 'mention', attrs: { id: 'x', text: '@Sam' } },
          t(' '),
          { type: 'emoji', attrs: { shortName: ':smile:', text: '😄' } },
          t(' '),
          { type: 'status', attrs: { text: 'DONE', color: 'green' } },
        ),
        { type: 'extension', attrs: { extensionType: 'x', extensionKey: 'y' } },
      ),
    )
    expect(collapseWhitespace(text)).toBe('Bold @Sam 😄 DONE')
  })
})

describe('resolveQuote', () => {
  it('resolves every quote of every fixture model on the fixture page', () => {
    const text = adfToText(pageAdf)
    for (const [name, model] of Object.entries(modelFixtures)) {
      for (const card of cards(model as Model)) {
        for (const ref of card.source ?? []) expect(resolveQuote(text, ref), `${name} ${card.id}`).not.toBeNull()
      }
    }
  })

  it('collapses whitespace runs, including newlines and no-break spaces, on both sides', () => {
    const text = 'A  customer\nmust never be charged twice.'
    const at = resolveQuote(text, { quote: 'customer must never  be', occurrence: 0 })
    expect(at).toEqual({ start: 3, end: 25 })
  })

  it('returns offsets into the text as given, so a reader can highlight it', () => {
    const text = 'x\n\n  retry once.  retry once.'
    const at = resolveQuote(text, { quote: 'retry once.', occurrence: 1 })
    expect(at).not.toBeNull()
    expect(text.slice(at!.start, at!.end)).toBe('retry once.')
    expect(at!.start).toBe(18)
  })

  it('counts occurrences from 0 and returns null past the last one', () => {
    const text = 'stop. stop. stop.'
    expect(resolveQuote(text, { quote: 'stop.', occurrence: 0 })).toEqual({ start: 0, end: 5 })
    expect(resolveQuote(text, { quote: 'stop.', occurrence: 2 })).toEqual({ start: 12, end: 17 })
    expect(resolveQuote(text, { quote: 'stop.', occurrence: 3 })).toBeNull()
  })

  it('never resolves an empty quote, a missing quote or a bad occurrence', () => {
    expect(resolveQuote('abc', { quote: '', occurrence: 0 })).toBeNull()
    expect(resolveQuote('abc', { quote: '   ', occurrence: 0 })).toBeNull()
    expect(resolveQuote('abc', { quote: 'abd', occurrence: 0 })).toBeNull()
    expect(resolveQuote('abc', { quote: 'b', occurrence: -1 })).toBeNull()
    expect(resolveQuote('abc', { quote: 'b', occurrence: 0.5 })).toBeNull()
  })

  it('trims the quote, so spaces around it neither help nor hurt', () => {
    expect(resolveQuote('Stop.Retry.', { quote: ' Retry. ', occurrence: 0 })).toEqual({ start: 5, end: 11 })
  })

  it('is case sensitive', () => {
    expect(resolveQuote('Retry once', { quote: 'retry once', occurrence: 0 })).toBeNull()
  })
})

describe('freshness', () => {
  const pageText = adfToText(pageAdf)

  it('is CURRENT when the hashes match and every quote resolves', () => {
    const r = freshness({ resultModelHash: 'h', storedModelHash: 'h', model: v0(), pageText })
    expect(r.freshness).toBe('CURRENT')
    expect(r.staleCardIds).toEqual([])
    expect(r.model).toEqual(v0())
  })

  it('is NEEDS_RECONFIRM when the stored model changed, with no card marked stale', () => {
    const r = freshness({ resultModelHash: 'old', storedModelHash: 'new', model: v0(), pageText })
    expect(r.freshness).toBe('NEEDS_RECONFIRM')
    expect(r.staleCardIds).toEqual([])
  })

  it('marks exactly the cards that quote an edited sentence, and sets them to draft', () => {
    const model = v0()
    const edited = model.requirements[0]!.source![0]!.quote
    const quoting = cards(model).filter((c) => c.source?.some((s) => s.quote === edited)).map((c) => c.id)
    expect(quoting.length).toBeGreaterThan(0)

    const r = freshness({
      resultModelHash: 'h',
      storedModelHash: 'h',
      model,
      pageText: pageText.replace(edited, edited.replace('never', 'not')),
    })
    expect(r.freshness).toBe('NEEDS_RECONFIRM')
    expect(r.staleCardIds).toEqual(quoting)
    for (const c of cards(r.model)) expect(c.status).toBe(quoting.includes(c.id) ? 'draft' : cards(model).find((m) => m.id === c.id)!.status)
    expect(model).toEqual(v0())
  })
})
