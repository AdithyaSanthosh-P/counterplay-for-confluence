import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

/** Renders the preview; on the macro surface, opens the review from the status card as a user would. */
const open = async (search: string) => {
  render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
  if (search.includes('surface=macro')) await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
}

describe('the demo moment, end to end on the fixtures', () => {
  it('plays to the timeout, asks, and reveals the two histories whichever way the viewer chooses', async () => {
    await open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Play the execution that breaks: At most one charge' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Go to the end' }))
    // playback stopped at the timeout and asks
    const prompt = await screen.findByRole('group', { name: /^Decision/ })
    expect(within(prompt).getByText(/Payment timer fires at tick 3/)).toBeInTheDocument()
    // the sentence behind the decision is highlighted in the page
    expect([...document.querySelectorAll('mark')].some((m) => /If no confirmation arrives within 3 ticks/.test(m.textContent ?? ''))).toBe(true)
    await userEvent.click(within(prompt).getByRole('button', { name: 'Stop' }))
    // the proof appears, with both histories, and says which one the viewer picked
    expect(await screen.findByTestId('claim')).toHaveTextContent(/No rule that maps what the Checkout service observes/)
    expect(within(screen.getByRole('region', { name: 'If it chooses Stop' })).getByText('You chose this')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'If it chooses Retry' })).toBeInTheDocument()
  })

  it('watches one failing execution from the proof and comes back to it', async () => {
    await open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Is there any correct choice?' }))
    await userEvent.click(within(await screen.findByRole('region', { name: 'If it chooses Retry' })).getByRole('button', { name: 'Watch this execution' }))
    expect(await screen.findByRole('group', { name: 'Execution player' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /^Decision/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to the proof' }))
    expect(await screen.findByTestId('claim')).toBeInTheDocument()
  })

  it('goes back to the review', async () => {
    await open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Play the execution that breaks: The order is charged by the deadline' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back to the review' }))
    expect(await screen.findByText('What the checker found')).toBeInTheDocument()
  })

  it('offers no execution to play when the design holds, and no false solve', async () => {
    await open('?surface=macro&scenario=v1')
    await screen.findByText('What the checker found')
    expect(screen.queryByRole('button', { name: /Play the execution/ })).not.toBeInTheDocument()
  })

  it('shows unknown with its reason, not a verdict, when the solver hits a limit', async () => {
    await open('?surface=macro&scenario=limit')
    await screen.findByText('What the checker found')
    expect(screen.queryByRole('button', { name: 'Is there any correct choice?' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Is there any correct choice?' }))
    expect(await screen.findByText('The checker could not decide')).toBeInTheDocument()
    expect(screen.getAllByText('STATE_LIMIT').length).toBeGreaterThan(0)
    expect(screen.queryByText('No correct choice exists')).not.toBeInTheDocument()
    expect(screen.queryByText('A correct choice exists')).not.toBeInTheDocument()
  })
})

describe('a violated result with requirements left unknown (CR-009)', () => {
  it('shows the violation and the reason the rest is unknown', async () => {
    const { VerdictCard } = await import('../src/workspace/Workspace')
    const { check0, v0 } = await import('./fixtures')
    const mixed = { ...check0, requirements: [check0.requirements[0]!, { id: 'paid', status: 'UNKNOWN' as const }], unknown: { code: 'DRAFT_CARDS' as const, detail: 'Card phase is a draft.' } }
    render(<VerdictCard model={v0} result={mixed} onPlay={() => {}} />)
    expect(screen.getByText('Some requirements could not be decided')).toBeInTheDocument()
    expect(screen.getByText('DRAFT_CARDS')).toBeInTheDocument()
    expect(screen.getByText('Violated')).toBeInTheDocument()
  })
})
