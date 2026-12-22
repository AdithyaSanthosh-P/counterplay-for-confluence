import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

/** Renders the preview; on the macro surface, opens the review from the status card as a user would. */
const open = async (search: string) => {
  render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
  if (search.includes('surface=macro')) await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
}
const cardsTab = async () => userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
const card = (name: string) => screen.getByRole('article', { name })

describe('card editor', () => {
  it('lists the cards by kind, with each card quoting its sentence and its status', async () => {
    await open('?surface=macro')
    await cardsTab()
    const states = screen.getByRole('region', { name: 'State' })
    const charges = within(states).getByRole('article', { name: 'piece of state: Charges made' })
    expect(within(charges).getByText('Confirmed')).toBeInTheDocument()
    expect(within(charges).getByText(/From the page: “The payment provider charges the card/)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Messages' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Requirements' })).toBeInTheDocument()
  })

  it('a tester adds the client as a reader of Charges made and gets the v2 answer', async () => {
    await open('?surface=macro&scenario=v1')
    await cardsTab()
    // the attack found that a short retention breaks the fix; the tester sets it, then lets the client read the charges
    await userEvent.click(screen.getByRole('button', { name: 'Edit Key retention (ticks)' }))
    const value = within(screen.getByRole('form', { name: 'Edit Key retention (ticks)' })).getByLabelText('Value')
    await userEvent.clear(value)
    await userEvent.type(value, '2')
    expect(within(card('constant: Key retention (ticks)')).getByText('Draft')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Key retention (ticks)' }))

    await userEvent.click(screen.getByRole('button', { name: 'Edit Charges made' }))
    const readers = within(screen.getByRole('form', { name: 'Edit Charges made' })).getByRole('group', { name: 'Who can read it' })
    await userEvent.click(within(readers).getByRole('checkbox', { name: 'Checkout service' }))
    expect(within(card('piece of state: Charges made')).getByText(/read by Checkout service/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Charges made' }))

    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Is there any correct choice?' }))
    expect(await screen.findByText('A correct choice exists')).toBeInTheDocument()
    expect(screen.getByText(/Charges made is 0: choose Retry/)).toBeInTheDocument()
    expect(screen.getByText(/Charges made is 1: choose Stop/)).toBeInTheDocument()
  })

  it('does not call an unconfirmed edit settled', async () => {
    await open('?surface=macro&scenario=v1')
    await cardsTab()
    await userEvent.click(screen.getByRole('button', { name: 'Edit Key retention (ticks)' }))
    const value = within(screen.getByRole('form', { name: 'Edit Key retention (ticks)' })).getByLabelText('Value')
    await userEvent.clear(value)
    await userEvent.type(value, '2')
    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Is there any correct choice?' }))
    expect(await screen.findByText(/DRAFT_CARDS/)).toBeInTheDocument()
    expect(screen.queryByText('A correct choice exists')).not.toBeInTheDocument()
  })

  it('shows a validation message on the card that caused it, stops the check, and does not crash', async () => {
    await open('?surface=macro')
    await cardsTab()
    await userEvent.click(screen.getByRole('button', { name: 'Add a decision' }))
    const bad = screen.getByRole('article', { name: 'decision: New decision' })
    expect(within(bad).getByText(/needs at least 2 options/)).toBeInTheDocument()
    expect(within(bad).getByRole('button', { name: 'Confirm New decision' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('1 problem marked below')
    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect(await screen.findByText(/nothing was checked/i)).toBeInTheDocument()
    expect(screen.queryByText('What the checker found')).not.toBeInTheDocument()
  })

  it('shows the problem a removal causes on the card that still uses what was removed', async () => {
    await open('?surface=macro')
    await cardsTab()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Payment request' }))
    expect(within(card('rule: Send the payment request')).getByText(/sends unknown message "pay"/)).toBeInTheDocument()
  })

  it('undo and redo step through the edits', async () => {
    await open('?surface=macro')
    await cardsTab()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Payment request' }))
    expect(screen.queryByRole('article', { name: 'message: Payment request' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByRole('article', { name: 'message: Payment request' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Redo' }))
    expect(screen.queryByRole('article', { name: 'message: Payment request' })).not.toBeInTheDocument()
  })

  it('builds a condition from choices, and says in words what it means', async () => {
    await open('?surface=macro')
    await cardsTab()
    await userEvent.click(screen.getByRole('button', { name: 'Edit Retry' }))
    const form = screen.getByRole('form', { name: 'Edit Retry' })
    expect(within(form).getByText('Order phase is waiting and Requests sent is less than 2')).toBeInTheDocument()
    const number = within(form).getByLabelText('Condition, part 2, part 2: number')
    fireEvent.change(number, { target: { value: '3' } })
    expect(within(form).getByText('Order phase is waiting and Requests sent is less than 3')).toBeInTheDocument()
  })

  it('changes the faults', async () => {
    await open('?surface=macro')
    await cardsTab()
    const faults = screen.getByRole('region', { name: 'Faults' })
    expect(within(faults).getByText(/Up to 1 fault in one execution: may lose Payment request, Confirmation/)).toBeInTheDocument()
    await userEvent.selectOptions(within(faults).getByLabelText('Faults in one execution'), '2')
    expect(within(faults).getByText(/Up to 2 faults/)).toBeInTheDocument()
    await userEvent.selectOptions(within(faults).getByLabelText('Faults in one execution'), '0')
    expect(within(faults).getByText('Nothing goes wrong.')).toBeInTheDocument()
  })

  it('hides every edit control from a reader', async () => {
    await open('?surface=macro&state=read-only')
    await cardsTab()
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Add / })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
  })

  it('stays usable after any single edit of any card (no crash)', async () => {
    await open('?surface=macro')
    await cardsTab()
    for (const name of ['Edit Order phase', 'Edit Requests sent', 'Edit Payment request', 'Edit Payment timer', 'Edit Retry', 'Edit On timeout: retry or stop?', 'Edit At most one charge', 'Edit The order is charged by the deadline']) {
      await userEvent.click(screen.getByRole('button', { name }))
      await userEvent.click(screen.getByRole('button', { name: name.replace('Edit', 'Close') }))
    }
    await waitFor(() => expect(screen.getByRole('region', { name: 'Cards' })).toBeInTheDocument())
  })
})
