import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { SaveModelRequest, SaveModelResponse } from '@contract'
import { createFixtureData } from '../src/data/fixtureData'
import type { DataLayer } from '../src/data/types'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

/** Drafting on a blank page (contract approved 17 Dec): getReview NOT_FOUND carries the proposal, whose base is a skeleton model. */
const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const drafted = (state = 'drafted') => createFixtureData({ surface: 'macro', state, scenario: 'v0' } as never, { delayMs: 0 })
const panel = () => screen.findByRole('region', { name: 'Cards drafted from this page' })

/** Confirms the first `n` cards that can be confirmed (all of them when n is omitted), in the order they become confirmable. */
async function confirm(n = Infinity) {
  for (let i = 0; i < n; i++) {
    const p = await panel()
    const enabled = within(p)
      .queryAllByRole('button', { name: /^Confirm proposed / })
      .find((b) => !b.hasAttribute('disabled'))
    if (!enabled) return i
    await userEvent.click(enabled)
  }
  return n
}

describe('drafting on a blank page', () => {
  it('shows the drafted cards as proposals, not checked facts, before any review exists', async () => {
    render(<ReviewMacro data={drafted()} caps={caps} pageId="page-sample" />)
    const p = await panel()
    expect(p).toHaveTextContent(/drafted these cards from the page text/)
    expect(p).toHaveTextContent(/proposals, not checked facts, until you confirm them and the checker runs/)
    expect(within(p).getAllByRole('article').length).toBeGreaterThan(5)
    expect(screen.queryByRole('region', { name: 'Verdict' })).not.toBeInTheDocument()
  })

  it('confirmed cards go onto the draft base and start the review with one save at revision 0', async () => {
    const base = drafted()
    const sent: SaveModelRequest[] = []
    const data: DataLayer = { ...base, saveModel: async (req) => (sent.push(req), base.saveModel(req)) }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" />)
    await confirm(2)
    // two cards do not make a design the checker can run yet: starting waits, and says why
    expect(within(await panel()).getByRole('button', { name: 'Start the review with 2 confirmed cards' })).toBeDisabled()
    expect(await panel()).toHaveTextContent(/To start the review, the confirmed cards must make a design the checker can run/)
    const all = await confirm()
    expect(sent).toHaveLength(0) // nothing is stored while confirming
    await userEvent.click(within(await panel()).getByRole('button', { name: `Start the review with ${all + 2} confirmed cards` }))
    expect(sent).toHaveLength(1)
    expect(sent[0]!.baseRevision).toBe(0)
    const cards = [...sent[0]!.model.params, ...sent[0]!.model.actors, ...sent[0]!.model.vars, ...sent[0]!.model.messages, ...sent[0]!.model.timers, ...sent[0]!.model.transitions, ...sent[0]!.model.decisions, ...sent[0]!.model.requirements]
    expect(cards).toHaveLength(all + 2)
    expect(cards.every((c) => c.status === 'confirmed')).toBe(true)
    // the review now exists: its status card is shown
    expect(await screen.findByRole('button', { name: 'Open review' })).toBeInTheDocument()
  })

  it('a CONFLICT (someone started a review meanwhile) is said in words and nothing is overwritten', async () => {
    const base = drafted()
    const conflict: SaveModelResponse = { ok: false, reason: 'CONFLICT', detail: 'This page already has a review (revision 1).' }
    const data: DataLayer = { ...base, saveModel: async () => conflict }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" />)
    const all = await confirm()
    await userEvent.click(within(await panel()).getByRole('button', { name: `Start the review with ${all} confirmed cards` }))
    expect(await within(await panel()).findByText(/Someone started a review on this page while you were confirming, so yours was not saved\. Reload to see theirs\./)).toBeInTheDocument()
  })

  it('discarding the draft calls discardProposal and leaves the page with no review', async () => {
    const base = drafted()
    const discard = vi.fn(base.discardProposal)
    render(<ReviewMacro data={{ ...base, discardProposal: discard }} caps={caps} pageId="page-sample" />)
    const p = await panel()
    await userEvent.click(within(p).getByRole('button', { name: 'Discard the proposed cards' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discard the proposed cards?' })).getByRole('button', { name: 'Discard' }))
    expect(discard).toHaveBeenCalledWith({ pageId: 'page-sample', createdAt: '2026-12-17T08:00:00Z' }) // the draft the reader saw (Codex (10))
    expect(await screen.findByText('This page has no review yet')).toBeInTheDocument()
  })

  it('a reader sees the drafted cards but cannot confirm, start or discard', async () => {
    render(<ReviewMacro data={drafted('drafted-read-only')} caps={caps} pageId="page-sample" />)
    const p = await panel()
    expect(within(p).queryByRole('button', { name: /^Confirm proposed / })).not.toBeInTheDocument()
    expect(within(p).queryByRole('button', { name: /^Start the review/ })).not.toBeInTheDocument()
    expect(within(p).queryByRole('button', { name: 'Discard the proposed cards' })).not.toBeInTheDocument()
  })

  it('a page with no review and no draft offers to ask the reviewer to draft cards when Rovo is on', async () => {
    const base = createFixtureData({ surface: 'macro', state: 'empty', scenario: 'v0' } as never, { delayMs: 0 })
    const ask = vi.fn(async () => {})
    render(<ReviewMacro data={{ ...base, openReviewer: ask }} caps={{ ...caps, rovoEnabled: true }} pageId="page-dedupe" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Ask the reviewer to draft cards' }))
    expect(ask).toHaveBeenCalledTimes(1)
  })
})

/** As l1's backend (lane/L1/blank-draft, coord's rulings): the preview never shows what the product cannot. */
describe('the drafted page in the preview follows the backend', () => {
  const draft = async (d: DataLayer) => (await d.getReview('page-sample')).proposal!
  const without = (m: import('@contract').Model, id: string) => ({ ...m, requirements: m.requirements.filter((r) => r.id !== id) })
  const confirmedModel = async (d: DataLayer) => {
    const p = await draft(d)
    let m = p.base!
    const { applyProposed } = await import('../src/lib/modelEdit')
    for (const pc of p.cards) m = applyProposed(m, pc) ?? m
    return m
  }

  it('NOT_FOUND carries the page version and canEdit with the proposal', async () => {
    const r = await drafted().getReview('page-sample')
    expect(r).toMatchObject({ access: 'NOT_FOUND', canEdit: true, pageVersion: 1 })
    expect(r.proposal?.base).toBeDefined()
  })

  it('a first save with every card confirmed leaves no proposal', async () => {
    const d = drafted()
    const model = await confirmedModel(d)
    expect(await d.saveModel({ pageId: 'page-sample', pageVersion: 1, model, baseRevision: 0 })).toMatchObject({ ok: true, revision: 1 })
    expect((await d.getReview('page-sample')).proposal).toBeUndefined()
  })

  it('a first save keeps the cards not confirmed, moved to revision 1 and without the base', async () => {
    const d = drafted()
    const model = without(await confirmedModel(d), 'paid')
    expect(await d.saveModel({ pageId: 'page-sample', pageVersion: 1, model, baseRevision: 0 })).toMatchObject({ ok: true, revision: 1 })
    const p = (await d.getReview('page-sample')).proposal!
    expect(p.basedOnRevision).toBe(1)
    expect(p.base).toBeUndefined()
    expect(p.cards.map((c) => c.card.id)).toEqual(['paid'])
  })
})

describe('the draft screen shows what can go wrong (review-fixes-6 item 4)', () => {
  // Blank-page drafts start with no message losses, so correct cards can Hold where the real design fails (52 states, Violated).
  it('says no message losses are enabled, and lets the author turn them on before starting', async () => {
    const base = createFixtureData({ surface: 'macro', state: 'drafted', scenario: 'v0' } as never, { delayMs: 0 })
    const sent: SaveModelRequest[] = []
    render(<ReviewMacro data={{ ...base, saveModel: async (req) => (sent.push(req), base.saveModel(req)) }} caps={caps} pageId="page-sample" />)
    const p = await screen.findByRole('region', { name: 'Cards drafted from this page' })
    expect(within(p).getByText(/^No message losses enabled/)).toBeInTheDocument()
    const n = within(p).getAllByRole('article').length
    await userEvent.click(within(p).getByRole('button', { name: `Confirm all ${n} proposed cards` }))
    const faults = within(p).getByRole('region', { name: 'Faults' })
    expect(within(faults).getByText('What can go wrong')).toBeInTheDocument()
    await userEvent.click(within(within(faults).getByRole('group', { name: 'Messages that may be lost' })).getByRole('checkbox', { name: 'Payment request' }))
    expect(within(p).queryByText(/^No message losses enabled/)).not.toBeInTheDocument()
    await userEvent.click(within(p).getByRole('button', { name: `Start the review with ${n} confirmed cards` }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.model.faults.lose).toHaveLength(1)
  })
})
