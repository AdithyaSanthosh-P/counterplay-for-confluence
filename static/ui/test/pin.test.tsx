import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { PinExecutionRequest, PinExecutionResponse } from '@contract'
import { createFixtureData } from '../src/data/fixtureData'
import type { DataLayer } from '../src/data/types'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

/** T-207 second half: pin a failing execution to the page as inline comments, preview first, then confirm with its previewHash. */
const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fx = (state = 'ok') => createFixtureData({ surface: 'macro', state, scenario: 'v0' } as never, { delayMs: 0 })
const PIN = 'Pin this execution to the page: At most one charge'
const dialog = () => screen.findByRole('dialog', { name: 'Pin this execution to the page?' })

async function openPin(data: DataLayer) {
  render(<ReviewMacro data={data} caps={caps} pageId="page-sample" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
  await userEvent.click(await screen.findByRole('button', { name: PIN }))
  return dialog()
}
const spy = (d: DataLayer, sent: PinExecutionRequest[], answer?: (req: PinExecutionRequest) => PinExecutionResponse | undefined): DataLayer => ({
  ...d,
  pinExecution: async (req) => (sent.push(req), answer?.(req) ?? d.pinExecution(req)),
})

describe('pinning an execution to the page', () => {
  it('previews every comment with its sentence and exact text, then pins with the preview hash', async () => {
    const sent: PinExecutionRequest[] = []
    const d = await openPin(spy(fx(), sent))
    const items = await within(d).findAllByRole('listitem')
    expect(items.length).toBeGreaterThan(0)
    for (const li of items) expect(li).toHaveTextContent(/Counterplay: steps? \d.* of the execution that breaks "At most one charge": /)
    expect(d).toHaveTextContent('Everyone who can read this page will see these comments.')
    expect(sent).toEqual([{ pageId: 'page-sample', requirement: 'oneCharge' }]) // the preview writes nothing
    await userEvent.click(within(d).getByRole('button', { name: `Pin ${items.length} comment${items.length === 1 ? '' : 's'}` }))
    expect(await screen.findByText(new RegExp(`Pinned ${items.length} comments? to the page\\.`))).toBeInTheDocument()
    const preview = sent[0]
    expect(sent[1]).toMatchObject({ ...preview, confirm: true })
    expect(typeof sent[1]!.previewHash).toBe('string')
  })

  it('a second pin of the same execution says it is already pinned and creates nothing', async () => {
    const data = fx()
    await openPin(data)
    await userEvent.click(within(await dialog()).getByRole('button', { name: /^Pin \d+ comments?$/ }))
    await screen.findByText(/Pinned \d+ comments? to the page/)
    await userEvent.click(screen.getByRole('button', { name: PIN }))
    const d = await dialog()
    expect(await within(d).findByText(/Already pinned to this page/)).toBeInTheDocument()
  })

  it('CHANGED: says the design changed and offers Preview again, which asks for a new preview', async () => {
    const sent: PinExecutionRequest[] = []
    const d = await openPin(spy(fx(), sent, (req) => (req.confirm ? { ok: false, reason: 'CHANGED', detail: 'The design changed since the preview; preview again' } : undefined)))
    await userEvent.click(within(d).getByRole('button', { name: /^Pin \d+ comments?$/ }))
    expect(await within(d).findByText(/The design changed since the preview; preview again/)).toBeInTheDocument()
    await userEvent.click(within(d).getByRole('button', { name: 'Preview again' }))
    await within(d).findByRole('button', { name: /^Pin \d+ comments?$/ })
    expect(sent.filter((r) => !r.confirm)).toHaveLength(2)
  })

  it('FAILED part way lists the comments that were created, so they can be found', async () => {
    const d = await openPin(spy(fx(), [], (req) => (req.confirm ? { ok: false, reason: 'FAILED', detail: 'Confluence refused the third comment.', created: ['c-11', 'c-12'] } : undefined)))
    await userEvent.click(within(d).getByRole('button', { name: /^Pin \d+ comments?$/ }))
    expect(await within(d).findByText(/Confluence refused the third comment\./)).toBeInTheDocument()
    expect(d).toHaveTextContent(/2 comments were created before it stopped: c-11, c-12/)
  })

  it('sentences no longer on the page are named and never sent', async () => {
    const d = await openPin(
      spy(fx(), [], (req) => (req.confirm ? undefined : { ok: true, comments: [{ sentence: 'A', text: 'Counterplay: step 1 of the execution that breaks "At most one charge": x.' }], previewHash: 'h', notOnPage: ['The old sentence.'] })),
    )
    expect(await within(d).findByText(/Not on the page any more, so not pinned: “The old sentence\.”/)).toBeInTheDocument()
  })

  it('is not offered to a reader', async () => {
    render(<ReviewMacro data={fx('read-only')} caps={caps} pageId="page-sample" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await screen.findByRole('region', { name: 'Verdict' })
    expect(screen.queryByRole('button', { name: PIN })).not.toBeInTheDocument()
  })
})
