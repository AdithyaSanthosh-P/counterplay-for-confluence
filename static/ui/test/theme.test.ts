import { beforeEach, describe, expect, it, vi } from 'vitest'

const enable = vi.fn(async () => {})
vi.mock('@forge/bridge', () => ({ view: { theme: { enable } } }))

describe('theme', () => {
  beforeEach(() => enable.mockClear())

  it('follows the host theme inside Forge', async () => {
    const { enableTheme } = await import('../src/forge/context')
    await enableTheme(true)
    expect(enable).toHaveBeenCalledTimes(1)
  })

  it('uses the system light or dark preference anywhere else', async () => {
    const { enableTheme } = await import('../src/forge/context')
    await enableTheme(false)
    expect(enable).not.toHaveBeenCalled()
    expect(document.documentElement.getAttribute('data-color-mode')).toBe('light')
  })
})
