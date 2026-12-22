import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'
import type { Model, Review } from '@contract'
import { stalenessOf } from '../src/lib/stale'

/**
 * Contract section 8 in the review (coord's (c), lane/L1/review-stale): a card whose quote no longer resolves on the page
 * means a stored Holds cannot be shown as current. Violated stays Violated (5.2).
 */
const open = (q: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search: `?surface=macro&${q}`, delayMs: 0 }} />)
const card = () => screen.findByRole('region', { name: 'Counterplay review' })

describe('a design whose page changed under it', () => {
  it('the card on the page says Needs reconfirming instead of Holds, and why', async () => {
    open('scenario=v1&state=stale')
    const c = await card()
    expect(await within(c).findAllByText('Needs reconfirming')).not.toHaveLength(0)
    expect(within(c).queryByText('Holds')).not.toBeInTheDocument()
    expect(c).toHaveTextContent(/2 cards quote sentences that changed on the page/) // both cards that quote the edited sentence
  })

  it('in the review: no Holds, the stale card marked, and the Guarded test reads Unknown with the reason', async () => {
    open('scenario=v1&state=stale')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    const verdict = await screen.findByRole('region', { name: 'Verdict' })
    expect(await within(verdict).findAllByText('Needs reconfirming')).not.toHaveLength(0)
    expect(within(verdict).queryByText('Holds')).not.toBeInTheDocument()
    const header = screen.getByRole('heading', { level: 1, name: 'Payment retry with deduplication' }).closest('header')!
    expect(within(header).getByText('Needs reconfirming')).toBeInTheDocument() // the badge at the top was still Holds
    expect(within(header).queryByText('Holds')).not.toBeInTheDocument()
    const attack = screen.getByRole('region', { name: 'Attack the fix' })
    expect(attack).not.toHaveTextContent(/The design holds/) // the heading said so on a stale design
    expect(attack).toHaveTextContent('Needs reconfirming: reconfirm the cards whose sentences changed before attacking the fix.')
    expect(within(attack).queryByRole('button', { name: 'Break my fix' })).not.toBeInTheDocument() // coord's ruling: no attack while stale
    const tests = screen.getByRole('region', { name: 'Regression tests' })
    expect(within(tests).queryByText('Guarded')).not.toBeInTheDocument()
    expect(tests).toHaveTextContent(/Unknown because: a sentence this design relies on changed on the page\./)
    await userEvent.click(screen.getByRole('button', { name: 'Cards' }))
    const stale = await screen.findByRole('article', { name: 'constant: Key retention (ticks)' })
    expect(stale).toHaveTextContent('This sentence changed on the page; reconfirm the card.')
    expect(screen.getByRole('article', { name: 'constant: Retry timeout (ticks)' })).not.toHaveTextContent(/changed on the page/)
  })

  it('when the page text could not be read, Holds is not shown as current either', async () => {
    open('scenario=v1&state=text-unread')
    const c = await card()
    expect(c).toHaveTextContent(/The page text could not be read just now, so this result is not shown as current\./)
    expect(within(c).queryByText('Holds')).not.toBeInTheDocument()
    await userEvent.click(within(c).getByRole('button', { name: 'Open review' }))
    const header = (await screen.findByRole('heading', { level: 1, name: 'Payment retry with deduplication' })).closest('header')!
    expect(within(header).getByText('Unknown')).toBeInTheDocument()
    expect(within(header).queryByText('Holds')).not.toBeInTheDocument()
    const attack = screen.getByRole('region', { name: 'Attack the fix' })
    expect(attack).not.toHaveTextContent(/The design holds/)
    expect(attack).toHaveTextContent(/The page text could not be read just now/)
    expect(within(attack).queryByRole('button', { name: 'Break my fix' })).not.toBeInTheDocument()
  })

  it('a violated design stays Violated', async () => {
    open('scenario=v0&state=stale')
    const c = await card()
    expect(await within(c).findAllByText('Violated')).not.toHaveLength(0)
  })
})

describe('stalenessOf: when a re-quoted card leaves the stale set (Codex review (2))', () => {
  const ref = (quote: string) => ({ quote, occurrence: 0, pageVersion: 2 })
  const modelWith = (source: ReturnType<typeof ref>[]) =>
    ({ params: [{ id: 'k', label: 'Key retention', source }], actors: [], vars: [], messages: [], timers: [], transitions: [], decisions: [], requirements: [] }) as unknown as Model
  const review = { staleCardIds: ['k'], model: modelWith([ref('within 3 ticks')]) } as unknown as Review
  const page = 'If no confirmation arrives within 4 ticks, the service may retry.'

  it('stays stale when the new quote does not resolve on the page text either', () => {
    expect(stalenessOf(review, modelWith([ref('within 5 ticks')]), page).ids.has('k')).toBe(true)
  })

  it('stays stale when only some of its quotes resolve', () => {
    expect(stalenessOf(review, modelWith([ref('within 4 ticks'), ref('within 3 ticks')]), page).ids.has('k')).toBe(true)
  })

  it('leaves the set when every one of its quotes resolves on the page text', () => {
    expect(stalenessOf(review, modelWith([ref('within 4 ticks'), ref('may retry')]), page).ids.has('k')).toBe(false)
  })

  it('stays stale while the page text is not loaded, even if its source changed', () => {
    expect(stalenessOf(review, modelWith([ref('within 4 ticks')])).ids.has('k')).toBe(true)
  })

  it('leaves the set when the card was removed from the design', () => {
    expect(stalenessOf(review, { ...modelWith([]), params: [] }, page).ids.has('k')).toBe(false)
  })
})

describe('stalenessOf from the loaded page text (Codex review 2, (b))', () => {
  const ref = (quote: string) => ({ quote, occurrence: 0, pageVersion: 2 })
  const model = (k: ReturnType<typeof ref>[], r: ReturnType<typeof ref>[] = [ref('may retry')]) =>
    ({ params: [{ id: 'k', label: 'Key retention', source: k }, { id: 'r', label: 'Retry', source: r }], actors: [], vars: [], messages: [], timers: [], transitions: [], decisions: [], requirements: [] }) as unknown as Model
  const page = 'If no confirmation arrives within 4 ticks, the service may retry.'

  it('a card the backend did not flag is stale once its sentence is gone from the loaded text', () => {
    const review = { staleCardIds: [], model: model([ref('within 4 ticks')], [ref('may stop')]) } as unknown as Review
    expect([...stalenessOf(review, review.model!, page).ids]).toEqual(['r'])
  })

  it('a card the backend flagged with no quote left stays stale', () => {
    const review = { staleCardIds: ['k'], model: model([]) } as unknown as Review
    expect(stalenessOf(review, review.model!, page).ids.has('k')).toBe(true)
  })

  it('a failed page-text fetch reads as unread', () => {
    const review = { staleCardIds: [], model: model([ref('within 4 ticks')]) } as unknown as Review
    expect(stalenessOf(review, review.model!, undefined, true).unread).toBe(true)
    expect(stalenessOf(review, review.model!, page).unread).toBe(false)
  })
})

/** Selects `quote` in the design page, as a mouse user would (patterns.test does the same). */
function selectInPage(quote: string) {
  const pane = screen.getByRole('region', { name: 'Design page' })
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const at = n.textContent!.indexOf(quote)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(n, at)
    range.setEnd(n, at + quote.length)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    fireEvent.mouseUp(pane)
    return
  }
  throw new Error(`"${quote}" is not in the page`)
}

describe('reconfirming a stale card (Codex review 2, (a))', () => {
  it('Replace the quote swaps the sentence that no longer resolves for the new one; confirmed and saved, the design holds again', async () => {
    open('scenario=v1&state=stale')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    const staleCards = () => within(screen.getByRole('region', { name: 'Cards' })).queryAllByRole('article').filter((a) => /This sentence changed on the page/.test(a.textContent ?? ''))
    await waitFor(() => expect(staleCards().length).toBeGreaterThan(0))
    for (let guard = 0; staleCards().length && guard < 8; guard++) {
      const card = staleCards()[0]!
      const label = card.getAttribute('aria-label')!.split(': ').slice(1).join(': ')
      await userEvent.click(within(card).getByRole('button', { name: `Replace the quote: ${label}` }))
      expect(card).toHaveTextContent(/Select the sentence in the page that this card reads now/)
      selectInPage('once the key retention period has passed, unless told otherwise.')
      const bar = await screen.findByRole('region', { name: 'Selected sentence' })
      expect(within(bar).getByLabelText('Card to quote it on')).toHaveDisplayValue(label)
      await userEvent.click(within(bar).getByRole('button', { name: 'Replace the quote' }))
      const now = within(screen.getByRole('region', { name: 'Cards' })).getAllByRole('article').find((a) => a.getAttribute('aria-label')!.endsWith(`: ${label}`))!
      expect(now).not.toHaveTextContent(/This sentence changed on the page/)
      expect(now).toHaveTextContent('once the key retention period has passed, unless told otherwise.')
      await userEvent.click(within(now).getByRole('button', { name: `Confirm ${label}` }))
    }
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Saved as revision 2/)).toBeInTheDocument()
    const header = screen.getByRole('heading', { level: 1, name: 'Payment retry with deduplication' }).closest('header')!
    expect(await within(header).findByText('Holds')).toBeInTheDocument()
  })
})

describe('the correct choice in the review, on a design whose page changed', () => {
  it('is said for the cards as they are, with Needs reconfirming and no holds line', async () => {
    open('scenario=v1&state=stale')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Is there any correct choice?' }))
    const view = await screen.findByRole('region', { name: 'Is there any correct choice?' })
    await waitFor(() => expect(view).toHaveTextContent('A correct choice exists for the cards as they are, but the design needs reconfirming.'))
    expect(view).not.toHaveTextContent(/This holds within the bounds/)
  })
})
