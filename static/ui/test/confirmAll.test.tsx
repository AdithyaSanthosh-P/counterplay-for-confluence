import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { SaveModelRequest } from '@contract'
import { createFixtureData } from '../src/data/fixtureData'
import type { DataLayer } from '../src/data/types'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

/** coord's queue item 1 (T-202 dry run: five confirms took about 30 s): confirm every card that can be merged, in one save. */
const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fixtures = (state = 'ok') => createFixtureData({ surface: 'macro', state, scenario: 'v0' } as never, { delayMs: 0 })

async function cardsOf(data: DataLayer) {
  render(<ReviewMacro data={data} caps={caps} pageId="page-sample" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
  return screen.findByRole('region', { name: 'Proposed fix' })
}

describe('Confirm all', () => {
  it('merges every proposed card that can be merged and saves once', async () => {
    const base = fixtures()
    const sent: SaveModelRequest[] = []
    const p = await cardsOf({ ...base, saveModel: async (req) => (sent.push(req), base.saveModel(req)) })
    const n = within(p).getAllByRole('article').length
    expect(n).toBeGreaterThan(1)
    await userEvent.click(within(p).getByRole('button', { name: `Confirm all ${n} proposed cards` }))
    expect(await screen.findByText(/Saved as revision 2/)).toBeInTheDocument()
    expect(sent).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'Proposed fix' })).toHaveTextContent(/Every proposed card is now in the design\./)
  })

  it('afterwards the card on the page no longer says proposed cards wait (it said 5 on the site, l1 19:24)', async () => {
    const p = await cardsOf(fixtures())
    const n = within(p).getAllByRole('article').length
    await userEvent.click(within(p).getByRole('button', { name: `Confirm all ${n} proposed cards` }))
    expect(await screen.findByText(/Saved as revision 2/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Close review' }))
    const card = await screen.findByRole('region', { name: 'Counterplay review' })
    expect(card).not.toHaveTextContent(/proposed cards? waits?/)
  })

  it('is not offered on a proposal made against an older revision: each card must be read against the design as it is now', async () => {
    const p = await cardsOf(fixtures('stale-proposal'))
    expect(within(p).queryByRole('button', { name: /^Confirm all/ })).not.toBeInTheDocument()
  })

  it('on a blank page, confirms every drafted card into the new review without saving anything yet', async () => {
    const base = createFixtureData({ surface: 'macro', state: 'drafted', scenario: 'v0' } as never, { delayMs: 0 })
    const sent: SaveModelRequest[] = []
    render(<ReviewMacro data={{ ...base, saveModel: async (req) => (sent.push(req), base.saveModel(req)) }} caps={caps} pageId="page-sample" />)
    const p = await screen.findByRole('region', { name: 'Cards drafted from this page' })
    const n = within(p).getAllByRole('article').length
    await userEvent.click(within(p).getByRole('button', { name: `Confirm all ${n} proposed cards` }))
    expect(sent).toHaveLength(0)
    expect(within(p).getByRole('button', { name: `Start the review with ${n} confirmed cards` })).toBeEnabled()
  })
})
