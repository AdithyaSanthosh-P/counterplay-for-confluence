import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LIMITS } from '@contract'
import { App } from '../src/App'
import { createFixtureData } from '../src/data/fixtureData'
import { Home } from '../src/surfaces/Home'

const open = (search: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)

describe('home: the sample', () => {
  it('a first-time user reaches the sample review in two clicks, told first what loading creates', async () => {
    open('?surface=home&state=empty')
    const empty = await screen.findByRole('region', { name: 'No designs reviewed yet' })
    expect(within(empty).getByText(/creates one Confluence page, “Payment retry design \(Counterplay sample\)”, in your personal space/)).toBeInTheDocument()
    expect(within(empty).getByText(/Nothing is created in Jira/)).toBeInTheDocument()
    await userEvent.click(within(empty).getByRole('button', { name: 'Load the sample design' })) // click 1
    await userEvent.click(await screen.findByRole('button', { name: 'Open the sample review' })) // click 2
    expect(await screen.findByRole('heading', { level: 1, name: 'Payment retry design (Counterplay sample)' })).toBeInTheDocument()
  })

  it('remove lists exactly what will be deleted before deleting it', async () => {
    open('?surface=home')
    await userEvent.click(await screen.findByRole('button', { name: 'Remove the sample' }))
    const confirm = await screen.findByRole('dialog', { name: 'Remove the sample?' })
    expect(confirm).toHaveTextContent('Payment retry design (Counterplay sample)')
    for (const key of ['CP-1', 'CP-2', 'CP-3', 'CP-4']) expect(confirm).toHaveTextContent(key)
    expect(confirm).toHaveTextContent(/4 regression tests/)
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText(/The sample was removed: 1 page, 4 Jira issues and 4 regression tests/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open review: Payment retry design (Counterplay sample)' })).not.toBeInTheDocument()
  })

  it('cancel removes nothing', async () => {
    open('?surface=home')
    await userEvent.click(await screen.findByRole('button', { name: 'Remove the sample' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove the sample?' })).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Open review: Payment retry design (Counterplay sample)' })).toBeInTheDocument()
  })

  it('anyone may load the sample, not only a site admin (coord ruling on T-201)', async () => {
    open('?surface=home&state=empty&admin=no')
    expect(await screen.findByRole('button', { name: 'Load the sample design' })).toBeInTheDocument()
    // the Settings card says only admins change settings; nothing says the sample needs one
    expect(within(screen.getByRole('region', { name: 'No designs reviewed yet' })).queryByText(/site admin/i)).not.toBeInTheDocument()
  })
})

describe('home: settings and audit', () => {
  it('lists who changed which cards, newest first, with the design before and after', async () => {
    open('?surface=home')
    const audit = await screen.findByRole('region', { name: 'Recent changes' })
    const rows = within(audit).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent(/Saved the cards/)
    expect(rows[0]).toHaveTextContent(/charges/)
    expect(rows[rows.length - 1]).toHaveTextContent(/Loaded the sample/)
    expect(audit).toHaveTextContent(/before .{8}, after .{8}/)
  })
})

describe('the sample removal confirm (Codex review (12))', () => {
  it('reloads what will be removed when it opens, so a Jira issue created since is listed', async () => {
    const base = createFixtureData({ surface: 'home', state: 'ok', scenario: 'v0', admin: true } as never, { delayMs: 0 })
    let calls = 0
    const data = {
      ...base,
      previewSample: async () => {
        const p = await base.previewSample()
        // From the second read on, the ledger has an issue saved after the home page loaded.
        return calls++ === 0 || !p.ok || !p.exists ? p : { ...p, willDelete: { ...p.willDelete, issueKeys: [...p.willDelete.issueKeys, 'CP-9'] } }
      },
    }
    render(<Home data={data} caps={{ rovoEnabled: false, jiraConnected: true, configured: true }} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Remove the sample' }))
    const confirm = await screen.findByRole('dialog', { name: 'Remove the sample?' })
    expect(confirm).toHaveTextContent('CP-9')
  })
})

describe('home: a sample that is recorded but not in your list (review-fixes-6 items 2 and 8)', () => {
  const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
  const ledgerBy = (loadedBy: string) => ({ loadedBy, pageIds: ['page-9'], issueKeys: [], regressionIds: [], commentIds: [] })
  const removed = { ok: true as const, removed: ledgerBy('reviewer-0002') }
  const setup = (loadedBy: string, keepOthers = false) => {
    const d = createFixtureData({ surface: 'home', state: keepOthers ? 'ok' : 'empty', scenario: 'v0' } as never, { delayMs: 0 })
    const calls: string[] = []
    const data = {
      ...d,
      listReviews: async () => (await d.listReviews()).filter((r) => !r.isSample),
      previewSample: async () => ({ ok: true as const, exists: true as const, willDelete: ledgerBy(loadedBy) }),
      removeSample: async () => (calls.push('remove'), removed),
    }
    render(<Home data={data} caps={caps} />)
    return calls
  }

  it('your own load that stopped part way (a page and its ledger, no review) offers Remove', async () => {
    const calls = setup('reviewer-0002') // the fixture viewer
    expect(await screen.findByText(/Loading the sample stopped part way/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove the sample' }))
    const confirm = await screen.findByRole('dialog', { name: 'Remove the sample?' })
    expect(confirm).toHaveTextContent('page-9')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText(/The sample was removed/)).toBeInTheDocument()
    expect(calls).toEqual(['remove'])
  })

  it('the same when you have other designs listed', async () => {
    setup('reviewer-0002', true)
    expect(await screen.findByText(/Loading the sample stopped part way/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove the sample' })).toBeInTheDocument()
  })

  it('loaded by someone else, in a space you cannot open: says so, and offers no button the backend would refuse', async () => {
    setup('someone-else-0003')
    expect(
      await screen.findByText(
        'Someone on this site already loaded the sample, in a space you cannot open. Ask them to remove it, or add the Counterplay review macro to a page of your own.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove the sample' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load the sample design' })).not.toBeInTheDocument()
  })
})

describe('home: Open design page after the sample loads (review-fixes-6 item 6)', () => {
  it('opens the sample page the load created', async () => {
    const d = createFixtureData({ surface: 'home', state: 'empty', scenario: 'v0' } as never, { delayMs: 0 })
    const opened: string[] = []
    render(<Home data={{ ...d, openPage: async (id) => void opened.push(id) }} caps={{ rovoEnabled: false, jiraConnected: true, configured: true }} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Load the sample design' }))
    const ready = await screen.findByRole('region', { name: 'The sample is ready' })
    await userEvent.click(within(ready).getByRole('button', { name: 'Open design page' }))
    expect(opened).toEqual(['page-sample'])
  })
})

describe('home: Ask the reviewer from a review opened on the global page (Fable F5)', () => {
  it('opens the agent with the page id in the message, since the global page gives the agent no page', async () => {
    const d = createFixtureData({ surface: 'home', state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })
    const asked: (string | undefined)[] = []
    render(<Home data={{ ...d, openReviewer: async (prompt) => void asked.push(prompt) }} caps={{ rovoEnabled: true, jiraConnected: true, configured: true }} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open review: Payment retry design (Counterplay sample)' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Ask the reviewer' }))
    expect(asked).toEqual(['Check the design on page page-sample and show me the shortest failure.'])
  })
})
