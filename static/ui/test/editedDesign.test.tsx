import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { createFixtureData } from '../src/data/fixtureData'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

/** review-fixes-6 items 3 and 5: what the workspace shows follows the design as edited, not the review as loaded. */
const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fixtures = () => createFixtureData({ surface: 'macro', state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })

async function openCards() {
  render(<ReviewMacro data={fixtures()} caps={caps} pageId="page-sample" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
}
const bounds = () => document.querySelector<HTMLElement>('.cp-ws-head p.cp-subtle')!

describe('the header bounds follow the edited design (item 3)', () => {
  it('after an edit to the fault budget and the horizon', async () => {
    await openCards()
    expect(bounds()).toHaveTextContent(/up to 1 fault,/)
    const faults = screen.getByRole('region', { name: 'Faults' })
    await userEvent.selectOptions(within(faults).getByLabelText('Faults in one execution'), '2')
    expect(bounds()).toHaveTextContent(/up to 2 faults,/)
    const ticks = screen.getByLabelText('Ticks (1 to 12)')
    await userEvent.clear(ticks)
    await userEvent.type(ticks, '9')
    expect(bounds()).toHaveTextContent(/, 9 ticks/)
  })
})

describe('a fully confirmed proposal is retired after the save, as the backend does (item 5)', () => {
  it('a later edit to one of its cards (retention 99 to 2) does not bring it back as pending', async () => {
    await openCards()
    const p = screen.getByRole('region', { name: 'Proposed fix' })
    const n = within(p).getAllByRole('article').length
    await userEvent.click(within(p).getByRole('button', { name: `Confirm all ${n} proposed cards` }))
    expect(await screen.findByText(/Saved as revision 2/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Edit Key retention (ticks)' }))
    const value = within(screen.getByRole('form', { name: 'Edit Key retention (ticks)' })).getByLabelText('Value')
    await userEvent.clear(value)
    await userEvent.type(value, '2')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Key retention (ticks)' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Saved as revision 3/)).toBeInTheDocument()

    const after = screen.getByRole('region', { name: 'Proposed fix' })
    expect(after).toHaveTextContent('Every proposed card is now in the design.')
    expect(within(after).queryByRole('button', { name: /^Confirm/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect(screen.queryByRole('region', { name: 'Proposed fix waiting' })).not.toBeInTheDocument()
  })
})
