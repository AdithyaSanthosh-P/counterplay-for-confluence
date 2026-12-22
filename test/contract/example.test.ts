import { describe, expect, it } from 'vitest'
import { runExample } from '../../scripts/contract-example'

// T-001: section 9 and the history-merging trap give the stated results on the engine and on the oracle alike.
describe('npm run contract:example', () => {
  it('has every row of section 9 agreeing on both implementations', () => {
    const rows = runExample()
    expect(rows.length).toBe(17)
    expect(rows.filter((r) => !r.ok)).toEqual([])
  }, 60_000)
})
