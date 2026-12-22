import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'
import { createFixtureData } from '../src/data/fixtureData'
import { JiraPanel } from '../src/surfaces/JiraPanel'
import type { DataLayer } from '../src/data/types'
import { oneChargeTrace } from './fixtures'

const open = (search: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
const caps = { rovoEnabled: true, jiraConnected: true, configured: true }

describe('Jira panel (T-128)', () => {
  it('lists the tests on this issue with status, links to the design, and replays one', async () => {
    open('?surface=jira')
    const panel = await screen.findByRole('region', { name: 'Counterplay regression tests' })
    expect(within(panel).getAllByRole('listitem')).toHaveLength(4)
    expect(within(panel).getByText('Still failing')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Open the design' })).toBeInTheDocument()

    await userEvent.click(await within(panel).findByRole('button', { name: 'Replay: Customer charged twice after a lost confirmation' }))
    expect(await within(panel).findByText(/reproduces the violation on the design as it is now/)).toBeInTheDocument()

    await userEvent.click(within(panel).getByRole('button', { name: 'Watch: Customer charged twice after a lost confirmation' }))
    expect(await screen.findByRole('group', { name: 'Execution player' })).toBeInTheDocument()
  })

  it('without page access shows only titles and statuses, never a trace or a replay', async () => {
    open('?surface=jira&state=no-permission')
    const panel = await screen.findByRole('region', { name: 'Counterplay regression tests' })
    expect(within(panel).getByText("You don't have access to the design page")).toBeInTheDocument()
    expect(within(panel).getByText('Customer charged twice after a lost confirmation')).toBeInTheDocument()
    expect(within(panel).getByText('Still failing')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: /^Replay|^Watch|Open the design/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Execution player' })).not.toBeInTheDocument()
  })

  it('open the design explains itself in the preview', async () => {
    open('?surface=jira')
    await userEvent.click(await screen.findByRole('button', { name: 'Open the design' }))
    expect(await screen.findByText(/In Jira this opens the design page/)).toBeInTheDocument()
  })
})

describe('Watch any saved test (CR-012)', () => {
  it('offers Watch on every test and plays the steps replay returns', async () => {
    open('?surface=jira')
    const panel = await screen.findByRole('region', { name: 'Counterplay regression tests' })
    for (const title of ['Customer charged twice after a lost confirmation', 'Order not charged when the request is lost', 'Charged twice once the provider forgets the key'])
      expect(await within(panel).findByRole('button', { name: `Watch: ${title}` })).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Watch: Order not charged when the request is lost' }))
    const watching = await screen.findByRole('region', { name: 'Watching: Order not charged when the request is lost' })
    expect(within(watching).getByRole('group', { name: 'Execution player' })).toBeInTheDocument()
    expect(within(watching).getByText(/reproduces the violation on the design as it is now/)).toBeInTheDocument()
    expect(within(within(watching).getByRole('list', { name: 'Steps' })).getAllByRole('listitem')).toHaveLength(11)
  })

  it('a test that diverged plays up to the step that could not happen and says so', async () => {
    const base = createFixtureData({ surface: 'jira', state: 'ok', scenario: 'v0', admin: true }, { delayMs: 0 })
    const real = await base.listRegressions({ issueKey: 'CP-9' })
    const first = real.regressions[0]!
    // Two real steps at clock 0, then the payment timer firing at once: the third step cannot happen.
    const schedule = [...oneChargeTrace.steps.slice(0, 2).map((s) => ({ kind: s.kind, ...(s.actor ? { actor: s.actor } : {}), ...(s.transition ? { transition: s.transition } : {}), ...(s.message ? { message: s.message } : {}) })), { kind: 'timeout' as const, actor: 'client', transition: 'retry', timer: 'payTimer' }]
    const data: DataLayer = { ...base, listRegressions: async () => ({ ...real, regressions: [{ ...first, id: 'reg-x', title: 'Diverging test', schedule, status: 'UNKNOWN' as const }] }) }
    render(<JiraPanel data={data} issueKey="CP-9" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Watch: Diverging test' }))
    const watching = await screen.findByRole('region', { name: 'Watching: Diverging test' })
    expect(within(watching).getByText(/step 3 can no longer happen/)).toBeInTheDocument()
    expect(within(within(watching).getByRole('list', { name: 'Steps' })).getAllByRole('listitem')).toHaveLength(2)
  })
})

describe('macro card (T-129)', () => {
  it('shows the stored verdict, the bounds and Open review, and opens the review in place', async () => {
    open('?surface=macro')
    const card = await screen.findByRole('region', { name: 'Counterplay review' })
    expect(within(card).getByText('Payment retry design (Counterplay sample)')).toBeInTheDocument()
    expect(within(card).getAllByText('Violated').length).toBeGreaterThan(0)
    expect(within(card).getByText(/2 actors, up to 1 fault, 8 ticks/)).toBeInTheDocument()
    expect(within(card).getByText(/5 proposed cards wait for confirmation/)).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Open review' }))
    expect(await screen.findByText('What the checker found')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Close review' }))
    expect(await screen.findByRole('region', { name: 'Counterplay review' })).toBeInTheDocument()
  })

  it('puts the overall verdict on its own line under the title, so a narrow byline popup cannot squeeze it', async () => {
    open('?surface=macro')
    const card = await screen.findByRole('region', { name: 'Counterplay review' })
    const title = within(card).getByRole('heading', { name: 'Payment retry design (Counterplay sample)' })
    const below = title.nextElementSibling as HTMLElement
    expect(below).toHaveClass('cp-macro-verdict')
    expect(within(below).getByText('Violated')).toBeInTheDocument()
  })

  it('in edit mode shows the card only, with no review to open', async () => {
    const data = createFixtureData({ surface: 'macro', state: 'ok', scenario: 'v0', admin: true }, { delayMs: 0 })
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" editing />)
    const card = await screen.findByRole('region', { name: 'Counterplay review' })
    expect(within(card).getByText(/Publish the page to open the review/)).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Open review' })).not.toBeInTheDocument()
  })

  it('an unknown stored result is shown as unknown with its code', async () => {
    open('?surface=macro&scenario=limit')
    const card = await screen.findByRole('region', { name: 'Counterplay review' })
    expect(within(card).getAllByText('Unknown').length).toBeGreaterThan(0)
    expect(within(card).getByText(/STATE_LIMIT/)).toBeInTheDocument()
    expect(within(card).queryByText('Holds')).not.toBeInTheDocument()
  })
})
