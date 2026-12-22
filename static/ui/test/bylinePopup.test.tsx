import { screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * T-207: the byline chip (module counterplay-byline, resource ui) opens the app in a popup. Booted exactly as main.tsx
 * does, with the Forge bridge stubbed: the page id comes from extension.content.id, as in the macro, and the popup
 * shows the macro's review card for that page.
 */
const invoke = vi.fn()
const answers: Record<string, unknown> = {
  getSettings: { ok: true, settings: {}, canEdit: false },
  getReview: { access: 'NOT_FOUND', pageId: '3964933', pageVersion: 4, canEdit: true },
}

async function startLikeMain(context: unknown) {
  ;(globalThis as unknown as { __forgeBridge: unknown }).__forgeBridge = { getContext: async () => context, invoke: (n: string, p?: unknown) => invoke(n, p) }
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  await import('../src/main')
}

beforeEach(() => {
  invoke.mockReset()
  invoke.mockImplementation(async (name: string) => answers[name])
  vi.spyOn(window, 'parent', 'get').mockReturnValue({} as Window) // Forge always runs Custom UI in an iframe
})
afterEach(() => vi.restoreAllMocks())

describe('the byline popup', () => {
  it('shows the review card for the page the chip is on', async () => {
    await startLikeMain({ moduleKey: 'counterplay-byline', extension: { content: { id: '3964933' } } })
    expect(await screen.findByText('This page has no review yet')).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('getReview', expect.objectContaining({ pageId: '3964933' }))
    expect(screen.queryByText(/does not know this module/)).not.toBeInTheDocument()
  })
})
