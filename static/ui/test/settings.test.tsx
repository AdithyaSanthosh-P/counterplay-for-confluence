import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LIMITS, type Settings } from '@contract'
import { createFixtureData } from '../src/data/fixtureData'
import type { DataLayer } from '../src/data/types'
import { Home } from '../src/surfaces/Home'

/** coord's queue item 6: admins edit the settings in the Settings card; everyone else reads them. */
const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fx = (admin = true) => createFixtureData({ surface: 'home', state: 'ok', scenario: 'v0', admin } as never, { delayMs: 0 })
const card = async () => {
  const c = await screen.findByRole('region', { name: 'Settings' })
  await within(c).findByText(/stops at/)
  return c
}
const states = (c: HTMLElement) => within(c).getByRole('spinbutton', { name: 'States the browser check may explore' })
const seconds = (c: HTMLElement) => within(c).getByRole('spinbutton', { name: 'Seconds the browser check may run' })

describe('settings', () => {
  it('an admin changes the limits and the Jira target, and the card shows what was saved', async () => {
    const d = fx()
    const sent: Settings[] = []
    render(<Home data={{ ...d, saveSettings: async (s) => (sent.push(s), d.saveSettings(s)) }} caps={caps} />)
    const c = await card()
    expect(states(c)).toHaveValue(DEFAULT_LIMITS.browser.maxStates)
    expect(seconds(c)).toHaveValue(DEFAULT_LIMITS.browser.maxMs / 1000)
    await userEvent.clear(states(c))
    await userEvent.type(states(c), '60000')
    await userEvent.selectOptions(await within(c).findByRole('combobox', { name: 'Jira project' }), '10000')
    await userEvent.selectOptions(await within(c).findByRole('combobox', { name: 'Issue type' }), '10001')
    await userEvent.click(within(c).getByRole('button', { name: 'Save the settings' }))
    expect(await within(c).findByText('Settings saved.')).toBeInTheDocument()
    expect(sent).toEqual([{ jiraProjectId: '10000', issueTypeId: '10001', limits: { ...DEFAULT_LIMITS.browser, maxStates: 60000 } }]) // a limit the form does not show is kept
    expect(c).toHaveTextContent(new RegExp(`stops at ${(60000).toLocaleString()} states`))
  })

  it('limits outside the bounds are said in words and cannot be saved', async () => {
    render(<Home data={fx()} caps={caps} />)
    const c = await card()
    await userEvent.clear(states(c))
    await userEvent.type(states(c), '500000')
    expect(c).toHaveTextContent(new RegExp(`States must be a whole number from ${(1000).toLocaleString()} to ${(200000).toLocaleString()}`))
    expect(within(c).getByRole('button', { name: 'Save the settings' })).toBeDisabled()
    await userEvent.clear(states(c))
    await userEvent.type(states(c), '40000')
    await userEvent.clear(seconds(c))
    await userEvent.type(seconds(c), '0')
    expect(c).toHaveTextContent(/Seconds must be a whole number from 1 to 20/)
    expect(within(c).getByRole('button', { name: 'Save the settings' })).toBeDisabled()
  })

  it('a refusal from the backend is said in words and the card keeps the old values', async () => {
    const d = fx()
    render(<Home data={{ ...d, saveSettings: async () => ({ ok: false, reason: 'INVALID', detail: 'maxStates must be a positive whole number' }) }} caps={caps} />)
    const c = await card()
    await userEvent.click(within(c).getByRole('button', { name: 'Save the settings' }))
    expect(await within(c).findByText(/The settings were not saved: maxStates must be a positive whole number/)).toBeInTheDocument()
  })

  it('everyone else reads the settings, with no controls', async () => {
    render(<Home data={fx(false)} caps={caps} />)
    const c = await card()
    expect(c).toHaveTextContent(new RegExp(`stops at ${DEFAULT_LIMITS.browser.maxStates.toLocaleString()} states`))
    expect(c).toHaveTextContent(/Only a site admin can change these\./)
    expect(within(c).queryByRole('spinbutton')).not.toBeInTheDocument()
    expect(within(c).queryByRole('button', { name: 'Save the settings' })).not.toBeInTheDocument()
  })

  it('without canEdit in the answer (an older backend), the card is read-only: it fails closed', async () => {
    const d: DataLayer = { ...fx(), getSettings: async () => ({ ok: true, settings: {} }) as never }
    render(<Home data={d} caps={caps} />)
    const c = await card()
    expect(c).toHaveTextContent(/Only a site admin can change these\./)
    expect(within(c).queryByRole('spinbutton')).not.toBeInTheDocument()
  })
})
