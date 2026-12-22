/**
 * T-004 acceptance, the part that does not depend on machine speed: under the browser's count limits every
 * seed model gets a non-UNKNOWN answer from check, solve (for each deciding actor) and attack (on a design
 * that holds). Time is measured by `npm run bench`, not here: this test freezes the clock.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_LIMITS } from '../../../src/contract'
import { createEngine } from '../../../src/engine'
import { benchCases, grid } from './cases'

const engine = createEngine({ clock: () => 0 })
const limits = { ...DEFAULT_LIMITS.browser }

describe('T-004: seed models inside the browser limits', () => {
  for (const c of benchCases([]).filter((x) => x.group === 'seed')) {
    it(`${c.id}: check, solve and attack answer without UNKNOWN`, () => {
      const r = engine.check(c.model, limits)
      expect(r.unknown, `check ${c.id}`).toBeUndefined()
      expect(r.verdict).not.toBe('UNKNOWN')
      for (const a of new Set(c.model.decisions.map((d) => d.actor))) {
        const s = engine.solve(c.model, a, limits)
        expect(s.unknown, `solve ${c.id} ${a}`).toBeUndefined()
      }
      if (r.verdict === 'HOLDS') expect(engine.attack(c.model, limits).verdict, `attack ${c.id}`).not.toBe('UNKNOWN')
    })
  }

  it('the calibration grid is a valid model of the expected size', () => {
    expect(engine.validate(grid(6))).toEqual([])
    const r = engine.check(grid(3), limits)
    expect(r.verdict).toBe('HOLDS')
    expect(r.stats.states).toBe(4 ** 4 * 3)
  })
})
