import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The app as production starts it: src/main.tsx, no test-only props, inside an iframe, with the Forge bridge stubbed.
 * The live page once looped on the backend because <App /> rebuilt its deps on every render (346 calls in 40 s).
 */
const getContext = vi.fn()
const invoke = vi.fn()

const answers: Record<string, unknown> = {
  getSettings: { ok: true, settings: {}, canEdit: false },
  listReviews: [],
  previewSample: { ok: true, exists: false, willCreate: { pageTitle: 'Payment retry design (Counterplay sample)', space: 'personal', jira: 'nothing' } },
  getAudit: { access: 'OK', entries: [] },
}
const calls = (name: string) => invoke.mock.calls.filter((c) => c[0] === name).length
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms))

async function startLikeMain() {
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  await import('../src/main')
}

beforeEach(() => {
  getContext.mockReset()
  invoke.mockReset()
  getContext.mockResolvedValue({ moduleKey: 'counterplay-home', extension: { type: 'confluence:globalPage' } })
  invoke.mockImplementation(async (name: string) => answers[name])
  ;(globalThis as unknown as { __forgeBridge: unknown }).__forgeBridge = { getContext: () => getContext(), invoke: (n: string, p?: unknown) => invoke(n, p) }
  vi.spyOn(window, 'parent', 'get').mockReturnValue({} as Window) // Forge always runs Custom UI in an iframe
})
afterEach(() => vi.restoreAllMocks())

describe('booting exactly as main.tsx does', () => {
  it('asks for the context once, leaves the skeleton, and calls each resolver once more than it needs to', async () => {
    await startLikeMain()
    await screen.findByRole('region', { name: 'No designs reviewed yet' })
    await settle()
    expect(getContext).toHaveBeenCalledTimes(1)
    expect(calls('listReviews')).toBe(1)
    expect(calls('previewSample')).toBe(1)
    expect(calls('getSettings')).toBe(2) // the capability check, and the settings card
    expect(screen.queryByRole('status', { name: /Starting Counterplay|Loading/ })).not.toBeInTheDocument()
  })

  it('when a resolver rejects, shows an error with a retry that asks again once', async () => {
    let fail = true
    invoke.mockImplementation(async (name: string) => {
      if (name === 'listReviews' && fail) throw new Error('boom')
      return answers[name]
    })
    await startLikeMain()
    const retry = await screen.findByRole('button', { name: /try again|retry/i })
    await settle()
    expect(calls('listReviews')).toBe(1)
    fail = false
    await userEvent.click(retry)
    await screen.findByRole('region', { name: 'No designs reviewed yet' })
    await settle()
    expect(calls('listReviews')).toBe(2)
    await waitFor(() => expect(getContext).toHaveBeenCalledTimes(1))
  })
})
