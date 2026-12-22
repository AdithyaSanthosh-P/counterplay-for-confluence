import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'
import { UnknownReason } from '../src/components/UnknownReason'

/** Renders the preview; on the macro surface, opens the review from the status card as a user would. */
const open = async (search: string) => {
  render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
  if (search.includes('surface=macro')) await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
}
const cardsTab = async () => userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
const ORDER = ['Key retention (ticks)', 'When the request was first seen', 'Charge the card', 'Recognise a repeated request', 'Forget the request']

describe('the page\'s proposed fix (ADR-012)', () => {
  it('shows the proposed cards apart from the design\'s own, each with its own confirm', async () => {
    await open('?surface=macro')
    await cardsTab()
    const proposed = screen.getByRole('region', { name: 'Proposed fix' })
    expect(within(proposed).getAllByRole('article')).toHaveLength(5)
    expect(within(proposed).getByRole('article', { name: 'Proposed: Charge the card' })).toHaveTextContent(/Replaces the design's card/)
    expect(within(proposed).getByRole('article', { name: 'Proposed: Key retention (ticks)' })).toHaveTextContent(/New card/)
    // not yet in the design
    expect(within(screen.getByRole('region', { name: 'Constants' })).queryByText('Key retention (ticks)')).not.toBeInTheDocument()
  })

  it('confirming one card merges only that card, as confirmed, and saves', async () => {
    await open('?surface=macro')
    await cardsTab()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm proposed Key retention (ticks)' }))
    const constants = screen.getByRole('region', { name: 'Constants' })
    const merged = within(constants).getByRole('article', { name: 'constant: Key retention (ticks)' })
    expect(within(merged).getByText('Confirmed')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Proposed fix' })).getAllByRole('article')).toHaveLength(4)
    expect(await screen.findByText(/Saved as revision 2/)).toBeInTheDocument()
  })

  it('a card that needs another proposed card first cannot be confirmed yet, and says why', async () => {
    await open('?surface=macro')
    await cardsTab()
    const charge = screen.getByRole('button', { name: 'Confirm proposed Charge the card' })
    expect(charge).toBeDisabled()
    expect(within(screen.getByRole('article', { name: 'Proposed: Charge the card' })).getByText(/Confirm the cards it uses first/)).toBeInTheDocument()
  })

  it('judge path: confirm the fix, find the policy, adopt it, and the check holds', async () => {
    await open('?surface=macro')
    await cardsTab()
    for (const label of ORDER) await userEvent.click(await screen.findByRole('button', { name: `Confirm proposed ${label}` }))
    expect(await screen.findByText(/Every proposed card is now in the design/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Is there any correct choice?' }))
    expect(await screen.findByText('A correct choice exists')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Adopt this rule' }))
    const dialog = screen.getByRole('dialog', { name: 'Adopt this rule?' })
    expect(dialog).toHaveTextContent(/writes this rule into the card “On timeout: retry or stop\?” and saves the design/)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Adopt and save' }))

    const verdict = await screen.findByRole('region', { name: 'Verdict' })
    expect(await within(verdict).findAllByText('Holds')).not.toHaveLength(0)
  })

  it('a proposal made against an older revision is shown for rebasing, never merged silently', async () => {
    await open('?surface=macro&state=stale-proposal')
    await cardsTab()
    const proposed = screen.getByRole('region', { name: 'Proposed fix' })
    expect(within(proposed).getByText(/made against revision 0, and the design is now at revision 1/)).toBeInTheDocument()
    expect(within(proposed).queryByRole('button', { name: 'Confirm proposed Key retention (ticks)' })).not.toBeInTheDocument()
    await userEvent.click(within(proposed).getByRole('button', { name: 'Confirm proposed Key retention (ticks) on the current design' }))
    expect(within(screen.getByRole('region', { name: 'Constants' })).getByRole('article', { name: 'constant: Key retention (ticks)' })).toBeInTheDocument()
  })

  it('the review screen points to the proposed fix', async () => {
    await open('?surface=macro')
    const card = await screen.findByRole('region', { name: 'Proposed fix waiting' })
    expect(card).toHaveTextContent(/5 cards/)
    await userEvent.click(within(card).getByRole('button', { name: 'Review the proposed cards' }))
    expect(screen.getByRole('region', { name: 'Proposed fix' })).toBeInTheDocument()
  })

  it('hides confirm from a reader', async () => {
    await open('?surface=macro&state=read-only')
    await cardsTab()
    expect(screen.queryByRole('button', { name: /^Confirm proposed/ })).not.toBeInTheDocument()
  })
})

describe('saving edits', () => {
  it('an edit is unsaved until saved; saving moves the revision on', async () => {
    await open('?surface=macro')
    await cardsTab()
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Payment timer' }))
    // removing the timer leaves rules that use it, so saving waits for the problems to be fixed
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Checkout service can read Charges made' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Saved as revision 2/)).toBeInTheDocument()
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()
  })

  it('discard puts back the saved design', async () => {
    await open('?surface=macro')
    await cardsTab()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Payment request' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.getByRole('article', { name: 'message: Payment request' })).toBeInTheDocument()
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()
  })
})

describe('one-click structural edits', () => {
  it('lets the client read the charges with one click on the card', async () => {
    await open('?surface=macro')
    await cardsTab()
    const charges = screen.getByRole('article', { name: 'piece of state: Charges made' })
    await userEvent.click(within(charges).getByRole('checkbox', { name: 'Checkout service can read Charges made' }))
    expect(within(screen.getByRole('article', { name: 'piece of state: Charges made' })).getByText(/read by Checkout service/)).toBeInTheDocument()
    expect(within(screen.getByRole('article', { name: 'piece of state: Charges made' })).getByText('Draft')).toBeInTheDocument()
  })

  it('adds a condition to a rule with one click and opens it for editing', async () => {
    await open('?surface=macro')
    await cardsTab()
    await userEvent.click(screen.getByRole('button', { name: 'Add a condition to Retry' }))
    const form = screen.getByRole('form', { name: 'Edit Retry' })
    expect(within(form).getByText('Order phase is waiting and Requests sent is less than 2 and Order phase is idle')).toBeInTheDocument()
  })
})

describe('unknown is explained, never shown as a pass', () => {
  it('tells the author how to bound a loop that returns to the same state (ZENO)', () => {
    render(<UnknownReason unknown={{ code: 'ZENO', detail: 'A cycle of steps returns to the same state at clock 2.' }} />)
    expect(screen.getByText('ZENO')).toBeInTheDocument()
    expect(screen.getByText(/A cycle of steps returns to the same state at clock 2\./)).toBeInTheDocument()
    expect(screen.getByText(/Bound the loop with a counter or a guard/)).toBeInTheDocument()
  })

  it('offers what to do for a limit, and says nothing was proven', () => {
    render(<UnknownReason unknown={{ code: 'STATE_LIMIT', detail: 'Stopped after 10 states.' }} />)
    expect(screen.getByText(/not a pass/i)).toBeInTheDocument()
  })
})
