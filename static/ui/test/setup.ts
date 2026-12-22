import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

// The real engine runs in these tests; under a loaded machine an answer can take several times as long as alone.
configure({ asyncUtilTimeout: 30000 })
afterEach(() => cleanup())

// jsdom has no layout; components that measure fall back to defaults.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
}
