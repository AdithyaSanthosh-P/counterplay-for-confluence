import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Proof, SolveResult } from '@contract'
import { SolveOutcome } from '../src/proof/SolveOutcome'
import { oneChargeTrace, paidTrace, solve0, solve1, solve2, v0 } from './fixtures'

const renderOutcome = (props: Partial<React.ComponentProps<typeof SolveOutcome>> = {}) => render(<SolveOutcome model={v0} result={solve0} {...props} />)

describe('proof view for NO_STRATEGY (contract 5.3)', () => {
  it('states the claim in the contract wording, and what it does not say', () => {
    renderOutcome()
    expect(screen.getByText('No correct choice exists')).toBeInTheDocument()
    const claim = screen.getByTestId('claim')
    expect(claim).toHaveTextContent(
      'No rule that maps what the Checkout service observes to one of the listed options (Retry, Stop) satisfies every requirement under the stated faults and delays.',
    )
    expect(screen.getByText(/It says nothing about options the design does not list/)).toBeInTheDocument()
  })

  it('shows two histories side by side, one per option, each ending in a broken requirement', () => {
    renderOutcome()
    const retry = screen.getByRole('region', { name: 'If it chooses Retry' })
    const stop = screen.getByRole('region', { name: 'If it chooses Stop' })
    expect(within(retry).getByText('At most one charge')).toBeInTheDocument()
    expect(within(retry).getByText(/Violated/)).toBeInTheDocument()
    expect(within(stop).getByText('The order is charged by the deadline')).toBeInTheDocument()
  })

  it('shows what each history hid from the deciding service: the confirmation lost in one, the request lost in the other', () => {
    renderOutcome()
    const retry = screen.getByRole('region', { name: 'If it chooses Retry' })
    const stop = screen.getByRole('region', { name: 'If it chooses Stop' })
    expect(within(retry).getByText('Confirmation is lost')).toBeInTheDocument()
    expect(within(retry).getByText('Payment provider: receives Payment request → Charge the card')).toBeInTheDocument()
    expect(within(stop).getByText('Payment request is lost')).toBeInTheDocument()
    expect(within(stop).queryByText('Confirmation is lost')).not.toBeInTheDocument()
    expect(within(retry).getAllByText('Hidden from the Checkout service').length).toBeGreaterThan(0)
  })

  it('shows the one observation both histories give the Checkout service, between them', () => {
    renderOutcome()
    const seen = screen.getByRole('region', { name: 'What the Checkout service has seen' })
    expect(within(seen).getByText(/Checkout service: Send the payment request/)).toBeInTheDocument()
    expect(within(seen).getByText(/Payment timer fires at tick 3/)).toBeInTheDocument()
    expect(within(seen).getByText(/the same in both histories/i)).toBeInTheDocument()
    expect(within(seen).getByText(/Order phase is waiting, Requests sent is 1/)).toBeInTheDocument()
  })

  it('marks the option the viewer chose', () => {
    renderOutcome({ chosen: 'stop' })
    expect(within(screen.getByRole('region', { name: 'If it chooses Stop' })).getByText('You chose this')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'If it chooses Retry' })).queryByText('You chose this')).not.toBeInTheDocument()
  })

  it('lets the viewer watch the failing execution of an option', async () => {
    const onWatch = vi.fn()
    renderOutcome({ onWatch })
    await userEvent.click(within(screen.getByRole('region', { name: 'If it chooses Retry' })).getByRole('button', { name: 'Watch this execution' }))
    expect(onWatch).toHaveBeenCalledWith(oneChargeTrace, 'retry')
    await userEvent.click(within(screen.getByRole('region', { name: 'If it chooses Stop' })).getByRole('button', { name: 'Watch this execution' }))
    expect(onWatch).toHaveBeenLastCalledWith(paidTrace, 'stop')
  })

  it('drills into a nested dilemma on request', async () => {
    const inner = (solve0.proof as Extract<Proof, { kind: 'dilemma' }>)
    const nested: SolveResult = {
      ...solve0,
      proof: { ...inner, options: [{ ...inner.options[0]!, outcome: { kind: 'later', proof: inner } }, inner.options[1]!] },
    }
    renderOutcome({ result: nested })
    expect(screen.getAllByRole('region', { name: 'If it chooses Retry' })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Show the next dilemma' }))
    expect(screen.getAllByRole('region', { name: 'If it chooses Retry' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Hide the next dilemma' })).toBeInTheDocument()
  })

  it('says plainly when the adversary wins before the service gets any say', () => {
    const tr = oneChargeTrace
    renderOutcome({ result: { ...solve0, proof: { kind: 'unavoidable', trace: tr } } })
    expect(screen.getByText(/breaks before the Checkout service gets to choose anything/i)).toBeInTheDocument()
  })
})

describe('other solve results', () => {
  it('STRATEGY_EXISTS shows the choice per situation, in plain words', () => {
    renderOutcome({ result: solve1 })
    expect(screen.getByText('A correct choice exists')).toBeInTheDocument()
    expect(screen.getByText(/Order phase is waiting, Requests sent is 1: choose Retry/)).toBeInTheDocument()
    expect(screen.queryByTestId('claim')).not.toBeInTheDocument()
  })

  it('STRATEGY_EXISTS with a lookup shows a different choice for each thing the service can see', () => {
    renderOutcome({ result: solve2 })
    expect(screen.getByText(/Charges made is 0: choose Retry/)).toBeInTheDocument()
    expect(screen.getByText(/Charges made is 1: choose Stop/)).toBeInTheDocument()
  })

  it('UNKNOWN is shown as unknown with its reason and never as an answer', () => {
    const unknown: SolveResult = { ...solve0, verdict: 'UNKNOWN', proof: undefined, unknown: { code: 'STATE_LIMIT', detail: 'Stopped after 10 states.' } }
    renderOutcome({ result: unknown })
    expect(screen.getByText('Unknown')).toBeInTheDocument()
    expect(screen.getByText(/STATE_LIMIT/)).toBeInTheDocument()
    expect(screen.queryByText('No correct choice exists')).not.toBeInTheDocument()
    expect(screen.queryByText('A correct choice exists')).not.toBeInTheDocument()
  })

  it('a NO_STRATEGY result with no proof attached is shown as unknown, not as a verdict it cannot back', () => {
    renderOutcome({ result: { ...solve0, proof: undefined } })
    expect(screen.queryByTestId('claim')).not.toBeInTheDocument()
    expect(screen.getByText('Unknown')).toBeInTheDocument()
  })
})

describe('a correct choice on a design that is not current (l1 site note, coord: solve-stale)', () => {
  it('on a stale design says it exists for the cards as they are, but the design needs reconfirming; no holds line', () => {
    renderOutcome({ result: solve1, staleness: { ids: new Set(['retryTimeout']), unread: false } })
    const view = screen.getByRole('region', { name: 'Is there any correct choice?' })
    expect(view).toHaveTextContent('A correct choice exists for the cards as they are, but the design needs reconfirming.')
    expect(within(view.querySelector('.cp-ws-head') as HTMLElement).getByText('Needs reconfirming')).toBeInTheDocument()
    expect(view).not.toHaveTextContent(/This holds within the bounds/)
  })

  it('with unread page text says the same with the reason, and the badge reads Unknown', () => {
    renderOutcome({ result: solve1, staleness: { ids: new Set(), unread: true } })
    const view = screen.getByRole('region', { name: 'Is there any correct choice?' })
    expect(view).toHaveTextContent('A correct choice exists for the cards as they are, but the page text could not be read, so the design is not shown as current.')
    expect(within(view.querySelector('.cp-ws-head') as HTMLElement).getByText('Unknown')).toBeInTheDocument()
    expect(view).not.toHaveTextContent(/This holds within the bounds/)
  })
})
