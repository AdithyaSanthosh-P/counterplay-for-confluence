import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { DiscardProposalResponse } from '@contract'
import { App } from '../src/App'
import { createFixtureData } from '../src/data/fixtureData'
import type { DataLayer } from '../src/data/types'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const open = async (search: string) => {
  render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
}

describe('discarding the proposed cards', () => {
  it('asks first, says the cards are deleted and the design is unchanged, and Cancel keeps them', async () => {
    await open('?surface=macro')
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    const confirm = screen.getByRole('dialog', { name: 'Discard the proposed cards?' })
    expect(confirm).toHaveTextContent(/deleted/)
    expect(confirm).toHaveTextContent(/design is unchanged/i)
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Proposed fix' })).getAllByRole('article')).toHaveLength(5)
  })

  it('discarding removes the proposal and leaves the design as it was', async () => {
    await open('?surface=macro')
    const before = within(screen.getByRole('region', { name: 'Constants' })).getAllByRole('article').length
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByText(/The proposed cards were discarded\. The design is unchanged\./)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cards' }))
    expect(screen.queryByRole('region', { name: 'Proposed fix' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Constants' })).getAllByRole('article')).toHaveLength(before)
  })

  it('is not offered to someone who cannot edit the page', async () => {
    await open('?surface=macro&state=read-only')
    expect(screen.getByRole('region', { name: 'Proposed fix' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Discard the proposed cards' })).not.toBeInTheDocument()
  })

  it('says "1 proposed card" when there is one', async () => {
    const base = createFixtureData({ surface: 'macro', state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })
    const data: DataLayer = {
      ...base,
      getReview: async (id) => {
        const r = await base.getReview(id)
        return { ...r, proposal: r.proposal && { ...r.proposal, cards: r.proposal.cards.slice(0, 1) } }
      },
    }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    expect(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).toHaveTextContent(/The 1 proposed card is deleted and cannot be brought back\./)
  })

  it('a discard that fails says nothing was discarded, with the message, and keeps the proposal', async () => {
    const base = createFixtureData({ surface: 'macro', state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })
    const data: DataLayer = { ...base, discardProposal: async () => Promise.reject(new Error('Network down')) }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByText(/Nothing was discarded: Network down/)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Proposed fix' })).toBeInTheDocument()
  })

  it.each([
    ['READ_ONLY', /You can view this page but not edit it, so nothing was discarded/],
    ['NOT_VISIBLE', /You can no longer read this page, so nothing was discarded/],
  ] as const)('an answer of %s is said in words and the proposal stays', async (reason, words) => {
    const base = createFixtureData({ surface: 'macro', state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })
    const res: DiscardProposalResponse = { ok: false, reason, detail: 'Edit permission could not be confirmed.' }
    const data: DataLayer = { ...base, discardProposal: async () => res }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByText(words)).toBeInTheDocument()
    expect(screen.getByText(/Edit permission could not be confirmed/)).toBeInTheDocument()
    expect(screen.queryByText(/Error id/)).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Proposed fix' })).toBeInTheDocument()
  })
})

describe('discarding only the proposal you saw (Codex review (10))', () => {
  const fixtures = () => createFixtureData({ surface: 'macro', state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })
  const discardFromCards = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).getByRole('button', { name: 'Discard' }))
  }

  it("sends the proposal's createdAt", async () => {
    const base = fixtures()
    const sent: unknown[] = []
    render(<ReviewMacro data={{ ...base, discardProposal: async (req) => (sent.push(req), base.discardProposal(req)) }} caps={caps} pageId="page-sample" start="workspace" />)
    await discardFromCards()
    expect(await screen.findByText(/The proposed cards were discarded/)).toBeInTheDocument()
    expect(sent).toEqual([{ pageId: 'page-sample', createdAt: '2026-12-16T09:30:00Z' }])
  })

  it('on CONFLICT shows the detail and reloads the review', async () => {
    const base = fixtures()
    let reads = 0
    const data: DataLayer = {
      ...base,
      getReview: async (id) => (reads++, base.getReview(id)),
      discardProposal: async () => ({ ok: false, reason: 'CONFLICT', detail: 'The proposal changed since you opened it; reload.' }),
    }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
    await discardFromCards()
    expect(await screen.findByText(/The proposal changed since you opened it; reload\./)).toBeInTheDocument()
    expect(reads).toBe(2)
    expect(await screen.findByRole('heading', { level: 1, name: 'Payment retry design (Counterplay sample)' })).toBeInTheDocument()
  })

  it('on CONFLICT with unsaved changes, shows the detail and keeps the changes (no reload)', async () => {
    const base = fixtures()
    let reads = 0
    const data: DataLayer = {
      ...base,
      getReview: async (id) => (reads++, base.getReview(id)),
      discardProposal: async () => ({ ok: false, reason: 'CONFLICT', detail: 'The proposal changed since you opened it; reload.' }),
    }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add an actor' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByText(/The proposal changed since you opened it; reload\./)).toBeInTheDocument()
    expect(screen.getByText(/Save your changes first/)).toBeInTheDocument()
    expect(reads).toBe(1)
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('the fixture answers like the backend: a missing or different createdAt is a CONFLICT and keeps the proposal', async () => {
    const base = fixtures()
    const wrong = await base.discardProposal({ pageId: 'page-sample', createdAt: '2026-01-01T00:00:00Z' })
    expect(wrong).toEqual({ ok: false, reason: 'CONFLICT', detail: 'The proposal changed since you opened it; reload.' })
    const missing = await base.discardProposal({ pageId: 'page-sample' } as never)
    expect(missing.ok).toBe(false)
    expect((await base.getReview('page-sample')).proposal).toBeDefined()
    expect(await base.discardProposal({ pageId: 'page-sample', createdAt: '2026-12-16T09:30:00Z' })).toEqual({ ok: true })
    expect((await base.getReview('page-sample')).proposal).toBeUndefined()
    expect(await base.discardProposal({ pageId: 'page-sample', createdAt: '2026-12-16T09:30:00Z' })).toEqual({ ok: true }) // nothing left: ok
  })
})

describe('a discard CONFLICT never loses work started while it was answered (Codex review 2, (c))', () => {
  const fixtures = () => createFixtureData({ surface: 'macro', state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })
  const CONFLICT = { ok: false, reason: 'CONFLICT', detail: 'The proposal changed since you opened it; reload.' } as const

  it('an edit made while the discard was waiting is kept: no reload', async () => {
    const base = fixtures()
    let reads = 0
    let answer!: (r: DiscardProposalResponse) => void
    const data: DataLayer = { ...base, getReview: async (id) => (reads++, base.getReview(id)), discardProposal: () => new Promise((r) => (answer = r)) }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).getByRole('button', { name: 'Discard' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add an actor' })) // while the discard is still out
    answer(CONFLICT)
    expect(await screen.findByText(/Save your changes first/)).toBeInTheDocument()
    expect(reads).toBe(1)
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('a second reading being compared counts as unsaved work: no reload', async () => {
    const base = fixtures()
    let reads = 0
    const data: DataLayer = { ...base, getReview: async (id) => (reads++, base.getReview(id)), discardProposal: async () => CONFLICT }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getAllByRole('button', { name: /^Add another reading of / })[0]!)
    await userEvent.click(screen.getByRole('button', { name: 'Discard the proposed cards' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByText(/Save your changes first/)).toBeInTheDocument()
    expect(reads).toBe(1)
  })
})
