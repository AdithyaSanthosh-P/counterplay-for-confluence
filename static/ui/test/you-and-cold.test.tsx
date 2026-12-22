import { act, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { createForgeData } from '../src/data/forgeData'
import type { AppDeps } from '../src/App'

const open = (search: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)

describe('recent changes say you for your own account', () => {
  it('"by you" on the viewer\'s own rows, the short account form on everyone else\'s', async () => {
    open('?surface=home')
    const audit = await screen.findByRole('region', { name: 'Recent changes' })
    const rows = await within(audit).findAllByRole('listitem')
    expect(rows[0]).toHaveTextContent(/Saved the cards.* by you /)
    expect(rows[0]).not.toHaveTextContent(/by account/)
    expect(rows[rows.length - 1]).toHaveTextContent(/Loaded the sample.* by account …0001/)
  })

  it('in Forge the viewer is the account in the context, never anything the page was told', () => {
    expect(createForgeData({ moduleKey: 'm', extension: {}, accountId: 'acct-7' }).viewerId).toBe('acct-7')
    expect(createForgeData({ moduleKey: 'm', extension: {} }).viewerId).toBeUndefined()
  })
})

describe('cold start', () => {
  afterEach(() => vi.useRealTimers())
  const NOTE = 'Starting Counterplay. The first open after an update can take up to 20 seconds.'
  const never: AppDeps = { loadContext: () => new Promise(() => {}), fixturesAllowed: true, search: '' }

  it('adds one line under the skeleton once it has been up for 5 seconds, and not before', async () => {
    vi.useFakeTimers()
    render(<App deps={never} />)
    expect(screen.getByRole('status', { name: 'Starting Counterplay' })).toBeInTheDocument()
    await act(async () => void vi.advanceTimersByTime(4900))
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument()
    await act(async () => void vi.advanceTimersByTime(200))
    expect(screen.getByText(NOTE)).toBeInTheDocument()
  })

  it('never appears when the app starts quickly', async () => {
    vi.useFakeTimers()
    open('?surface=home')
    await act(async () => void vi.advanceTimersByTime(6000))
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument()
  })
})
