import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

/** Review findings #1 and #2: an UNKNOWN test may carry why; the UI shows it under the status, in the review and in Jira. */
const open = (search: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
const WHY = /Unknown because: not checked since the last save\./

describe('why a regression test is Unknown', () => {
  it('in the review, under the test it belongs to', async () => {
    open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    const card = await screen.findByRole('region', { name: 'Regression tests' })
    const row = within(card).getByText('Duplicate confirmation after a pause').closest('li')!
    expect(row).toHaveTextContent(WHY)
    const other = within(card).getByText('Customer charged twice after a lost confirmation').closest('li')!
    expect(other).not.toHaveTextContent(/Unknown because/)
  })

  it('in the Jira panel, under the test it belongs to', async () => {
    open('?surface=jira')
    const panel = await screen.findByRole('region', { name: 'Counterplay regression tests' })
    const row = within(panel).getByText('Duplicate confirmation after a pause').closest('li')!
    expect(row).toHaveTextContent(WHY)
  })
})

describe('Guarded only on a design that holds (review finding #2)', () => {
  it('the violated sample shows no Guarded test, and says why its passing requirement reads Unknown', async () => {
    open('?surface=macro&scenario=v0')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    const card = await screen.findByRole('region', { name: 'Regression tests' })
    expect(within(card).queryByText('Guarded')).not.toBeInTheDocument()
    const row = within(card).getByText('Order not charged when the request is lost').closest('li')!
    expect(row).toHaveTextContent(/Unknown because: another requirement fails first; fix it, then rerun this test\./)
  })

  it('the fixed design (holds, not provisional) shows the Guarded example', async () => {
    open('?surface=macro&scenario=v1')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    const card = await screen.findByRole('region', { name: 'Regression tests' })
    const row = within(card).getByText('Customer charged twice after a lost confirmation').closest('li')!
    expect(within(row).getByText('Guarded')).toBeInTheDocument()
  })
})

describe('times are shown without seconds', () => {
  it('the Jira panel shows when a test last ran as date and time only', async () => {
    open('?surface=jira')
    const panel = await screen.findByRole('region', { name: 'Counterplay regression tests' })
    const expected = new Date('2026-12-16T09:30:00Z').toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    expect(within(panel).getAllByText(new RegExp(`last run ${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)).length).toBeGreaterThan(0)
    expect(panel).not.toHaveTextContent(/\d:\d\d:\d\d/)
  })
})
