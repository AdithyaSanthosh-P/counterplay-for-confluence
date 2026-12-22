import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

/** l1's T-202 dry run on development (17 Dec), the three things seen for l3. */
const open = (search: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)

describe('T-202 dry run findings', () => {
  it('(a) an audit row with no design hashes says nothing about the design', async () => {
    open('?surface=home')
    const audit = await screen.findByRole('region', { name: 'Recent changes' })
    const row = (await within(audit).findByText('Saved a regression test')).closest('li')!
    expect(row).not.toHaveTextContent(/design before/)
    expect(audit).not.toHaveTextContent(/before none, after none/)
  })

  it('(b) once the last proposed card is confirmed, the panel closes down to one line: no count, no Discard', async () => {
    open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    for (;;) {
      const p = screen.getByRole('region', { name: 'Proposed fix' })
      const b = within(p).queryAllByRole('button', { name: /^Confirm proposed / }).find((x) => !x.hasAttribute('disabled'))
      if (!b) break
      await userEvent.click(b)
      await screen.findByText(/Saved as revision/)
    }
    const p = screen.getByRole('region', { name: 'Proposed fix' })
    expect(p).toHaveTextContent(/^Proposed fixEvery proposed card is now in the design\.$/)
    expect(screen.queryByRole('button', { name: 'Discard the proposed cards' })).not.toBeInTheDocument()
  })

  it('(c) while a confirmed card is saved, the proposal panel says so at once', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { createFixtureData } = await import('../src/data/fixtureData')
    const base = createFixtureData({ surface: 'macro', state: 'ok', scenario: 'v0' } as never, { delayMs: 0 })
    const { ReviewMacro } = await import('../src/surfaces/ReviewMacro')
    render(<ReviewMacro data={{ ...base, saveModel: async (req) => (await gate, base.saveModel(req)) }} caps={{ rovoEnabled: false, jiraConnected: true, configured: true }} pageId="page-sample" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    const p = await screen.findByRole('region', { name: 'Proposed fix' })
    await userEvent.click(within(p).getAllByRole('button', { name: /^Confirm proposed / }).find((x) => !x.hasAttribute('disabled'))!)
    expect(within(p).getByRole('status')).toHaveTextContent(/Saving the confirmed cards; the checker then reruns on the design\./)
    release()
    await screen.findByText(/Saved as revision/)
  })
})
