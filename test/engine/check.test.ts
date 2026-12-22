/** check: contract 5.2 and the worked example of section 9, against fixtures/results. */
import { describe, expect, it } from 'vitest'
import type { CheckResult } from '../../src/contract'
import { createEngine } from '../../src/engine'
import { paymentV0, paymentV1Adopted, paymentV2Adopted } from '../../fixtures/models/payment'
import { resultFixtures } from '../../fixtures/results'
import { withoutMs } from './helpers'

const engine = createEngine({ clock: () => 0 })
const fixture = (k: string) => resultFixtures[k]!.result as CheckResult

describe('check on the worked example', () => {
  it('v0 is VIOLATED with exactly the traces, captions and cards of the fixture', () => {
    const r = engine.check(paymentV0)
    const want = fixture('check-v0-violated')
    expect(r.verdict).toBe('VIOLATED')
    expect(r.op).toBe('check')
    expect(r.provisional).toBe(false)
    expect(r.requirements).toEqual(want.requirements)
    expect(r.diagnostics).toEqual(want.diagnostics)
    expect(r.unknown).toBeUndefined()
  })

  it('v0 oneCharge in 8 steps and paid in 11, with the step kinds of section 9 in order', () => {
    const r = engine.check(paymentV0)
    const kinds = (id: string) => r.requirements.find((q) => q.id === id)!.trace!.steps.map((s) => (s.transition ? `${s.kind}(${s.transition})` : s.kind))
    expect(kinds('oneCharge')).toEqual(['act(start)', 'deliver(charge)', 'lose', 'tick', 'tick', 'tick', 'timeout(retry)', 'deliver(charge)'])
    expect(kinds('paid')).toEqual(['act(start)', 'lose', 'tick', 'tick', 'tick', 'timeout(stop)', 'tick', 'tick', 'tick', 'tick', 'tick'])
    expect(r.stats.longestTrace).toBe(11)
  })

  it('v1 with the rules policy adopted HOLDS, with no diagnostics', () => {
    const r = engine.check(paymentV1Adopted)
    const want = fixture('check-v1-holds')
    expect(r.verdict).toBe('HOLDS')
    expect(r.requirements).toEqual(want.requirements)
    expect(r.diagnostics).toEqual([])
  })

  it('v2 with its rules policy adopted HOLDS', () => {
    const r = engine.check(paymentV2Adopted)
    expect(r.verdict).toBe('HOLDS')
    expect(r.diagnostics).toEqual([])
  })

  it('v0 with maxStates 10 is UNKNOWN / STATE_LIMIT exactly as the fixture says', () => {
    const want = fixture('check-v0-unknown-state-limit')
    const r = engine.check(paymentV0, want.limits)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown).toEqual(want.unknown)
    expect(r.requirements).toEqual(want.requirements)
    expect(r.limits).toEqual(want.limits)
    expect(r.stats.states).toBe(10)
  })

  it('modelHash is the hash of the model', () => {
    expect(engine.check(paymentV0).modelHash).toBe(engine.hashModel(paymentV0))
  })
})

describe('determinism', () => {
  it('gives identical results apart from ms across 10 runs, with a real clock', () => {
    const real = createEngine()
    for (const m of [paymentV0, paymentV1Adopted, paymentV2Adopted]) {
      const first = JSON.stringify(withoutMs(real.check(m)))
      for (let k = 0; k < 9; k++) expect(JSON.stringify(withoutMs(real.check(m)))).toBe(first)
    }
  })

  it('does not change its input model', () => {
    const before = JSON.stringify(paymentV0)
    engine.check(paymentV0)
    expect(JSON.stringify(paymentV0)).toBe(before)
  })
})
