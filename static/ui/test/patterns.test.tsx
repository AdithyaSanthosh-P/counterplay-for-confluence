import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

const open = (search: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)

/** Selects `quote` inside the doc pane, as a mouse drag would, and lets go. */
function selectInPage(quote: string) {
  const pane = screen.getByRole('region', { name: 'Design page' })
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const at = n.textContent!.indexOf(quote)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(n, at)
    range.setEnd(n, at + quote.length)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.mouseUp(pane)
    return
  }
  throw new Error(`"${quote}" is not in the page`)
}

async function startLeases() {
  open('?surface=macro&state=empty')
  await userEvent.click(await screen.findByRole('button', { name: 'Start from a pattern' }))
  const list = await screen.findByRole('list', { name: 'Patterns' })
  expect(within(list).getAllByRole('listitem')).toHaveLength(5)
  await userEvent.click(within(list).getByRole('button', { name: 'Start from Lease-protected writes' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
}

describe('starting a review from a pattern (T-124)', () => {
  it('offers the five families, each with what it is about', async () => {
    open('?surface=macro&state=empty')
    await userEvent.click(await screen.findByRole('button', { name: 'Start from a pattern' }))
    const list = await screen.findByRole('list', { name: 'Patterns' })
    for (const title of ['Payment retry', 'Lease-protected writes', 'Order shipping through an outbox', 'Read-through cache', 'Renaming a column during a rolling deploy'])
      expect(within(list).getByRole('button', { name: `Start from ${title}` })).toBeInTheDocument()
  })

  it('builds the lease review: every card arrives as a draft with no sentence, and confirming them all gives the engine\'s verdict', async () => {
    await startLeases()
    const cards = screen.getByRole('region', { name: 'Cards' })
    expect(within(cards).queryAllByText('Confirmed')).toHaveLength(0)
    expect(within(cards).getAllByText(/No sentence from the page yet/).length).toBeGreaterThan(10)
    for (let b = screen.queryAllByRole('button', { name: /^Confirm (?!proposed)/ })[0]; b; b = screen.queryAllByRole('button', { name: /^Confirm (?!proposed)/ })[0]) await userEvent.click(b)
    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    const verdict = await screen.findByRole('region', { name: 'Verdict' })
    expect(await within(verdict).findAllByText('Violated')).not.toHaveLength(0)
  }, 180_000) // 17 s alone, past 60 s at 100% CPU (lane/L3/flaky): it confirms every card of the lease design one by one
})

describe('card from a sentence (T-124)', () => {
  it('quotes a selected sentence on an existing card, which goes back to draft', async () => {
    await startLeases()
    const first = within(screen.getByRole('region', { name: 'Cards' })).getAllByRole('article')[0]!
    const label = first.getAttribute('aria-label')!.split(': ').slice(1).join(': ')
    const sentence = screen.getByRole('region', { name: 'Design page' }).querySelector('p')!.textContent!.split('. ')[0]!
    selectInPage(sentence)
    const bar = await screen.findByRole('region', { name: 'Selected sentence' })
    expect(bar).toHaveTextContent(sentence)
    await userEvent.selectOptions(within(bar).getByLabelText('Card to quote it on'), label)
    await userEvent.click(within(bar).getByRole('button', { name: 'Quote it on this card' }))
    const card = within(screen.getByRole('region', { name: 'Cards' })).getAllByRole('article').find((a) => a.getAttribute('aria-label')!.endsWith(`: ${label}`))!
    expect(card).toHaveTextContent(`From the page: “${sentence}`)
    expect(within(card).getByText('Draft')).toBeInTheDocument()
  })

  it('creates a new card that quotes the selected sentence', async () => {
    open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await screen.findByText('What the checker found')
    selectInPage('Every order must be charged by tick 8.')
    const bar = await screen.findByRole('region', { name: 'Selected sentence' })
    await userEvent.selectOptions(within(bar).getByLabelText('Kind of new card'), 'requirement')
    await userEvent.click(within(bar).getByRole('button', { name: 'Make a new card from it' }))
    const reqs = screen.getByRole('region', { name: 'Requirements' })
    const made = within(reqs).getByRole('article', { name: 'requirement: New requirement' })
    expect(made).toHaveTextContent('From the page: “Every order must be charged by tick 8.”')
    expect(within(made).getByText('Draft')).toBeInTheDocument()
  })

  it('offers nothing to a reader', async () => {
    open('?surface=macro&state=read-only')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await screen.findByText('What the checker found')
    selectInPage('Every order must be charged by tick 8.')
    expect(screen.queryByRole('region', { name: 'Selected sentence' })).not.toBeInTheDocument()
  })
})
