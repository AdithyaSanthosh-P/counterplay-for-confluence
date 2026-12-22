import { describe, expect, it } from 'vitest'
import { surfaceFromContext } from '../src/forge/context'

const ctx = (extension: Record<string, unknown>, moduleKey = 'x') => ({ moduleKey, extension }) as never

describe('surfaceFromContext', () => {
  it('routes the three module types', () => {
    expect(surfaceFromContext(ctx({ type: 'confluence:globalPage' }))).toBe('home')
    expect(surfaceFromContext(ctx({ type: 'macro' }))).toBe('macro')
    expect(surfaceFromContext(ctx({ type: 'jira:issuePanel' }))).toBe('jira')
  })

  it('falls back to the module key from the manifest', () => {
    expect(surfaceFromContext(ctx({}, 'counterplay-home'))).toBe('home')
    expect(surfaceFromContext(ctx({}, 'counterplay-review'))).toBe('macro')
    expect(surfaceFromContext(ctx({}, 'counterplay-regressions'))).toBe('jira')
  })

  it('returns null for a module it does not know, never a guess', () => {
    expect(surfaceFromContext(ctx({ type: 'confluence:spacePage' }, 'other'))).toBeNull()
  })
})
