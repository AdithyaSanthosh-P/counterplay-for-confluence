import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { createFixtureData } from '../src/data/fixtureData'
import type { DataLayer } from '../src/data/types'
import { Home } from '../src/surfaces/Home'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

/** coord's queue item 4: every write that can take more than 2 seconds says what it is doing at once, not only with a spinner. */
const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fx = (state = 'ok', surface = 'macro') => createFixtureData({ surface, state, scenario: 'v0' } as never, { delayMs: 0 })
const never = <T,>() => new Promise<T>(() => {})
const status = (text: RegExp) => screen.findByText(text, { selector: '[role="status"]' })

describe('a progress line during every slow write', () => {
  it('loading the sample', async () => {
    const d = fx('empty', 'home')
    render(<Home data={{ ...d, loadSample: never }} caps={caps} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Load the sample design' }))
    expect(await status(/Creating the sample page and its review/)).toBeInTheDocument()
  })

  it('removing the sample', async () => {
    const d = fx('ok', 'home')
    render(<Home data={{ ...d, removeSample: never }} caps={caps} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Remove the sample' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Remove the sample?' })).getByRole('button', { name: 'Remove' }))
    expect(await status(/Removing the sample/)).toBeInTheDocument()
  })

  it('starting from a pattern', async () => {
    const d = fx('empty')
    render(<ReviewMacro data={{ ...d, startFromPattern: never }} caps={caps} pageId="page-sample" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Start from a pattern' }))
    await userEvent.click(await screen.findByRole('button', { name: /^Start from Payment retry/ }))
    expect(await status(/Starting the review from this pattern/)).toBeInTheDocument()
  })

  it('starting the review from drafted cards', async () => {
    const d = fx('drafted')
    render(<ReviewMacro data={{ ...d, saveModel: never }} caps={caps} pageId="page-sample" />)
    const p = await screen.findByRole('region', { name: 'Cards drafted from this page' })
    await userEvent.click(within(p).getByRole('button', { name: /^Confirm all / }))
    await userEvent.click(within(p).getByRole('button', { name: /^Start the review with / }))
    expect(await status(/Starting the review: saving the confirmed cards/)).toBeInTheDocument()
  })

  it('saving a regression test, and rerunning the tests', async () => {
    const d = fx()
    const data: DataLayer = { ...d, createRegression: never, rerunRegressions: never }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await userEvent.click((await screen.findAllByRole('button', { name: /^Save as regression test: / }))[0]!)
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Save as a regression test' })).getByRole('button', { name: 'Save the test' }))
    expect(await status(/Saving the test: it is replayed on the saved design first\./)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Rerun the tests' }))
    expect(await status(/Replaying every test on the design as it is now/)).toBeInTheDocument()
  })
})
