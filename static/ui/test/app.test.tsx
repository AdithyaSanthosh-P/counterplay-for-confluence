import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'
import { createFixtureData } from '../src/data/fixtureData'
import { JiraPanel } from '../src/surfaces/JiraPanel'

const outsideForge = async () => null
const EMPTY_LINE = 'No saved regressions for this issue. Save a failing test from a Counterplay review to pin it here.'
const inForge = (type: string) => async () => ({ moduleKey: 'm', extension: { type, content: { id: 'p1' }, issue: { key: 'CP-1' } } }) as never

const fixtures = (search: string) =>
  render(<App deps={{ loadContext: outsideForge, fixturesAllowed: true, search, delayMs: 0 }} />)

describe('routing in Forge', () => {
  it('shows the home surface for confluence:globalPage', async () => {
    render(<App deps={{ loadContext: inForge('confluence:globalPage'), fixturesAllowed: false, search: '', delayMs: 0 }} />)
    expect(await screen.findByRole('heading', { name: 'Counterplay' })).toBeInTheDocument()
  })

  it('refuses to show fixtures in a production bundle opened outside Forge', async () => {
    render(<App deps={{ loadContext: outsideForge, fixturesAllowed: false, search: '', delayMs: 0 }} />)
    expect(await screen.findByText(/open Counterplay from Confluence or Jira/i)).toBeInTheDocument()
    expect(screen.queryByText(/Violated/)).not.toBeInTheDocument()
  })

  it('says so when the module is not one it knows', async () => {
    render(<App deps={{ loadContext: inForge('confluence:spacePage'), fixturesAllowed: false, search: '', delayMs: 0 }} />)
    expect(await screen.findByText(/does not know this module/i)).toBeInTheDocument()
  })
})

describe('surface picker outside Forge', () => {
  it('lets you switch between the three surfaces', async () => {
    fixtures('')
    const picker = await screen.findByRole('group', { name: 'Preview controls' })
    expect(await screen.findByRole('heading', { name: 'Counterplay' })).toBeInTheDocument()
    await userEvent.click(within(picker).getByRole('button', { name: 'Review macro' }))
    expect(await screen.findByText('Payment retry design (Counterplay sample)')).toBeInTheDocument()
    await userEvent.click(within(picker).getByRole('button', { name: 'Jira panel' }))
    expect(await screen.findByText('Counterplay regression tests')).toBeInTheDocument()
  })
})

// Architecture section 9: every cell of the table must be reachable.
describe('home states', () => {
  it('ok lists the designs with verdicts', async () => {
    fixtures('?surface=home')
    expect(await screen.findByText('Payment retry design (Counterplay sample)')).toBeInTheDocument()
    expect(screen.getByText('Violated')).toBeInTheDocument()
    // the list does not read every page (coord's ruling on listReviews): the verdict is the one from the last check
    expect(screen.getByText('Payment retry design (Counterplay sample)').closest('li')).toHaveTextContent(/Violated at last check/)
    expect(screen.getByText(/Each verdict is from the design’s last check; open the review to confirm it is current\./)).toBeInTheDocument()
  })
  it('empty offers to load the sample and says what it will create', async () => {
    fixtures('?surface=home&state=empty')
    expect(await screen.findByText('No designs reviewed yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Load the sample design' })).toBeInTheDocument()
    expect(screen.getByText(/creates one Confluence page/i)).toBeInTheDocument()
  })
  it('loading shows a skeleton', async () => {
    fixtures('?surface=home&state=loading')
    expect(await screen.findByRole('status', { name: 'Loading designs' })).toBeInTheDocument()
  })
  it('error shows a message, a retry and an error id', async () => {
    fixtures('?surface=home&state=error')
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.getByText(/Error id/)).toBeInTheDocument()
  })
  it('no permission lists only readable pages and says so', async () => {
    fixtures('?surface=home&state=no-permission')
    expect(await screen.findByText(/Only pages you can read are listed/)).toBeInTheDocument()
  })
  it('rovo off hides the agent tips', async () => {
    fixtures('?surface=home&state=ok')
    expect(await screen.findByText(/Ask the reviewer/)).toBeInTheDocument()
    fixtures('?surface=home&state=rovo-off')
    await screen.findAllByText('Payment retry design (Counterplay sample)')
    expect(screen.getAllByText(/Ask the reviewer/)).toHaveLength(1)
  })
  it('jira off explains that saving to Jira is unavailable', async () => {
    fixtures('?surface=home&state=jira-off')
    expect(await screen.findByText(/Saving to Jira is unavailable/)).toBeInTheDocument()
  })
  it('not configured shows the defaults', async () => {
    fixtures('?surface=home&state=not-configured')
    expect(await screen.findByText(/Using default settings/)).toBeInTheDocument()
  })
  it('opens a review from the list and comes back', async () => {
    fixtures('?surface=home')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review: Payment retry design (Counterplay sample)' }))
    expect(await screen.findByRole('heading', { name: 'Payment retry design (Counterplay sample)' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to designs' }))
    expect(await screen.findByText('Your reviewed designs')).toBeInTheDocument()
  })
  it('loading the sample from the empty state fills the list', async () => {
    fixtures('?surface=home&state=empty')
    await userEvent.click(await screen.findByRole('button', { name: 'Load the sample design' }))
    expect(await screen.findByText('Payment retry design (Counterplay sample)')).toBeInTheDocument()
  })
})

describe('review macro states', () => {
  it('ok shows the title, verdict and each requirement with its own status', async () => {
    fixtures('?surface=macro')
    expect(await screen.findByText('Payment retry design (Counterplay sample)')).toBeInTheDocument()
    expect(await screen.findAllByText('Violated')).not.toHaveLength(0)
    expect(screen.getByText('At most one charge')).toBeInTheDocument()
    expect(screen.getByText('The order is charged by the deadline')).toBeInTheDocument()
  })
  it('empty offers a pattern', async () => {
    fixtures('?surface=macro&state=empty')
    expect(await screen.findByText('This page has no review yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start from a pattern' })).toBeInTheDocument()
  })
  it('starting from a pattern leads to a review', async () => {
    fixtures('?surface=macro&state=empty')
    await userEvent.click(await screen.findByRole('button', { name: 'Start from a pattern' }))
    await userEvent.click(await screen.findByRole('button', { name: /Payment retry/ }))
    const card = await screen.findByRole('region', { name: 'Counterplay review' })
    expect(within(card).getByRole('heading', { name: 'Payment retry' })).toBeInTheDocument()
  })
  it('loading shows a skeleton card', async () => {
    fixtures('?surface=macro&state=loading')
    expect(await screen.findByRole('status', { name: 'Loading review' })).toBeInTheDocument()
  })
  it('error shows retry and an error id', async () => {
    fixtures('?surface=macro&state=error')
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
  it('no permission says so', async () => {
    fixtures('?surface=macro&state=no-permission')
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument()
  })
  it('read only hides edit controls and says so', async () => {
    fixtures('?surface=macro&state=read-only')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    expect(await screen.findByText(/You can read this review but not change it/)).toBeInTheDocument()
  })
  it('rovo off hides the Ask the reviewer button', async () => {
    fixtures('?surface=macro&state=ok')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    expect(await screen.findByRole('button', { name: 'Ask the reviewer' })).toBeInTheDocument()
    cleanup()
    fixtures('?surface=macro&state=rovo-off')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await screen.findAllByText('At most one charge')
    expect(screen.queryByRole('button', { name: 'Ask the reviewer' })).not.toBeInTheDocument()
  })
  it('jira off says regression tests stay in Confluence', async () => {
    fixtures('?surface=macro&state=jira-off')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    expect(await screen.findByText(/stay in Confluence only/)).toBeInTheDocument()
  })
  it('checking shows a moving progress line, and Stop ends it without a verdict', async () => {
    fixtures('?surface=macro&state=checking')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    expect(await screen.findByRole('progressbar')).toBeInTheDocument()
    expect(await screen.findByText(/s so far/i)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await screen.findByText(/You stopped the check/)).toBeInTheDocument()
    expect(screen.queryByText('What the checker found')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run it again' })).toBeInTheDocument()
  })
  it('shows UNKNOWN as unknown with its reason, never as a pass', async () => {
    fixtures('?surface=macro&scenario=limit')
    expect(await screen.findByText(/STATE_LIMIT/)).toBeInTheDocument()
    expect(screen.getAllByText('Unknown').length).toBeGreaterThan(0)
    expect(screen.queryByText('Holds')).not.toBeInTheDocument()
  })
  it('shows HOLDS with its bounds, not as a proof', async () => {
    fixtures('?surface=macro&scenario=v1')
    expect(await screen.findAllByText('Holds')).not.toHaveLength(0)
    expect(screen.getByText(/2 actors, up to 1 fault, 8 ticks/)).toBeInTheDocument()
  })
})

describe('jira panel states', () => {
  it('ok lists regression tests with status in plain words', async () => {
    fixtures('?surface=jira')
    expect(await screen.findByText('Counterplay regression tests')).toBeInTheDocument()
    expect(screen.getByText('Still failing')).toBeInTheDocument()
    expect(screen.getByText('Failing a different way')).toBeInTheDocument()
    expect(screen.getAllByText('Unknown')).toHaveLength(2)
    // the sample design is violated, so no test on it can read Guarded (review finding #2)
    expect(screen.queryByText('Guarded')).not.toBeInTheDocument()
  })
  it('with no saved tests the panel says so in one line, never renders empty', async () => {
    fixtures('?surface=jira&state=empty')
    expect(await screen.findByText(EMPTY_LINE)).toBeInTheDocument()
  })
  it('the same line in Jira itself, where the data layer is the Forge one', async () => {
    const base = createFixtureData({ surface: 'jira', state: 'empty', scenario: 'v0' } as never, { delayMs: 0 })
    const { container } = render(<JiraPanel data={{ ...base, mode: 'forge' }} issueKey="CP-9" />)
    expect(await screen.findByText(EMPTY_LINE)).toBeInTheDocument()
    expect(container).not.toBeEmptyDOMElement()
  })
  it('loading, error and no permission', async () => {
    fixtures('?surface=jira&state=loading')
    expect(await screen.findByRole('status', { name: 'Loading regression tests' })).toBeInTheDocument()
    fixtures('?surface=jira&state=error')
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument()
    fixtures('?surface=jira&state=no-permission')
    expect(await screen.findByText("You don't have access to the design page")).toBeInTheDocument()
  })
})

describe('the Jira panel starts without the Rovo and settings probes (review-fixes-6 item 7)', () => {
  // capabilities() asks Rovo and reads the settings; the panel uses neither, and its first load in Jira took 10 to 20 s.
  const counted = (surface: string) => {
    const base = createFixtureData({ surface, state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })
    const n = { caps: 0 }
    return { n, data: { ...base, mode: 'forge' as const, capabilities: () => (n.caps++, base.capabilities()) } }
  }

  it('in Jira: the panel renders, and capabilities is never asked', async () => {
    const { n, data } = counted('jira')
    render(<App deps={{ loadContext: inForge('jira:issuePanel'), fixturesAllowed: false, search: '', delayMs: 0, createForgeData: () => data }} />)
    expect(await screen.findByText('Counterplay regression tests')).toBeInTheDocument()
    expect(n.caps).toBe(0)
  })

  it('in Confluence the surfaces still ask it once', async () => {
    const { n, data } = counted('home')
    render(<App deps={{ loadContext: inForge('confluence:globalPage'), fixturesAllowed: false, search: '', delayMs: 0, createForgeData: () => data }} />)
    expect(await screen.findByRole('heading', { name: 'Counterplay' })).toBeInTheDocument()
    expect(n.caps).toBe(1)
  })
})
