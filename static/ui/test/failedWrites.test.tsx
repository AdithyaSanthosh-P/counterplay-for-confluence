import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { createFixtureData } from '../src/data/fixtureData'
import { DataError, type DataLayer } from '../src/data/types'
import { Home } from '../src/surfaces/Home'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

/**
 * review-fixes-6 (1): a load, remove or pattern start that throws said nothing and skipped the refresh, so the page went
 * on showing what it showed before the write, though the write may have stopped part way.
 */
const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fx = (state: string, surface: string) => createFixtureData({ surface, state, scenario: 'v0' } as never, { delayMs: 0 })
const boom = async (): Promise<never> => {
  throw new DataError('Confluence did not answer in time.', 'CP-TEST-1')
}

/** Counts the reads, to see that the page reads again after the failed write. */
function counting(d: DataLayer) {
  const n = { list: 0, preview: 0, review: 0 }
  const data: DataLayer = {
    ...d,
    listReviews: () => (n.list++, d.listReviews()),
    previewSample: () => (n.preview++, d.previewSample()),
    getReview: (id) => (n.review++, d.getReview(id)),
  }
  return { n, data }
}

describe('a write that throws says so and reads the page again', () => {
  it('loading the sample', async () => {
    const { n, data } = counting({ ...fx('empty', 'home'), loadSample: boom })
    render(<Home data={data} caps={caps} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Load the sample design' }))
    expect(await screen.findByText(/The sample was not loaded: Confluence did not answer in time\./)).toBeInTheDocument()
    await waitFor(() => expect(n.list).toBe(2))
    expect(n.preview).toBe(2)
    expect(await screen.findByRole('button', { name: 'Load the sample design' })).toBeEnabled()
  })

  it('removing the sample', async () => {
    const { n, data } = counting({ ...fx('ok', 'home'), removeSample: boom })
    render(<Home data={data} caps={caps} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Remove the sample' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove the sample?' })).getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText(/The sample was not removed: Confluence did not answer in time\./)).toBeInTheDocument()
    await waitFor(() => expect(n.list).toBe(2))
    expect(within(await screen.findByRole('dialog', { name: 'Remove the sample?' })).getByRole('button', { name: 'Remove' })).toBeEnabled()
  })

  it('starting from a pattern', async () => {
    const { n, data } = counting({ ...fx('empty', 'macro'), startFromPattern: boom })
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Start from a pattern' }))
    await userEvent.click(await screen.findByRole('button', { name: /^Start from Payment retry/ }))
    expect(await screen.findByText(/No review was started: Confluence did not answer in time\./)).toBeInTheDocument()
    expect(n.review).toBe(2)
    // Still on the picker, so the author can try again.
    expect(await screen.findByRole('button', { name: /^Start from Payment retry/ })).toBeEnabled()
  })
})
