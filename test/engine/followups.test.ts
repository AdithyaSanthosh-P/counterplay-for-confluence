/** T-005b follow-ups: CR-006 validation errors, resolveLimits, CR-007 NO_ATTACKS. */
import { describe, expect, it } from 'vitest'
import type { Model } from '../../src/contract'
import { DEFAULT_LIMITS } from '../../src/contract'
import { createEngine } from '../../src/engine'
import { paymentV1Adopted } from '../../fixtures/models/payment'
import { actor, clone, eq, int, lit, message, model, safety, trans, v, variable } from './helpers'

const engine = createEngine({ clock: () => 0 })

describe('CR-006 validation errors', () => {
  it('a model with no requirements is NO_REQUIREMENTS', () => {
    const m = clone(paymentV1Adopted)
    m.requirements = []
    const r = engine.check(m)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown?.code).toBe('INVALID_MODEL')
    expect(r.diagnostics.map((d) => d.code)).toContain('NO_REQUIREMENTS')
    expect(engine.solve(m, 'client').unknown?.code).toBe('INVALID_MODEL')
    expect(engine.attack(m).verdict).toBe('UNKNOWN')
  })

  const strip = (fn: (m: Record<string, unknown>) => void): Model => {
    const m = clone(paymentV1Adopted) as unknown as Record<string, unknown>
    fn(m)
    return m as unknown as Model
  }
  const cases: [string, (m: Record<string, unknown>) => void][] = [
    ['faults', (m) => delete m.faults],
    ['faults.lose', (m) => delete (m.faults as Record<string, unknown>).lose],
    ['faults.duplicate', (m) => delete (m.faults as Record<string, unknown>).duplicate],
    ['faults.crash', (m) => delete (m.faults as Record<string, unknown>).crash],
    ['faults.pause', (m) => delete (m.faults as Record<string, unknown>).pause],
    ['faults.budget', (m) => delete (m.faults as Record<string, unknown>).budget],
    ['transitions', (m) => delete m.transitions],
    ['vars', (m) => delete m.vars],
    ['decisions', (m) => delete m.decisions],
  ]
  for (const [name, fn] of cases) {
    it(`missing ${name} is a validation error in every operation, never a throw`, () => {
      const m = strip(fn)
      expect(engine.validate(m).some((d) => d.severity === 'error')).toBe(true)
      expect(engine.check(m).unknown?.code).toBe('INVALID_MODEL')
      expect(engine.solve(m, 'client').unknown?.code).toBe('INVALID_MODEL')
      expect(engine.attack(m).verdict).toBe('UNKNOWN')
    })
  }
})

describe('resolveLimits', () => {
  it('ignores undefined and NaN, keeping the defaults', () => {
    const r = engine.check(paymentV1Adopted, { maxStates: undefined, maxMs: Number.NaN, maxInformationSets: undefined } as never)
    expect(r.limits).toEqual(DEFAULT_LIMITS.browser)
    expect(r.verdict).toBe('HOLDS')
  })
  it('keeps the numbers it is given', () => {
    expect(engine.check(paymentV1Adopted, { maxStates: 10 }).limits).toEqual({ ...DEFAULT_LIMITS.browser, maxStates: 10 })
  })
})

describe('CR-007: attack with nothing to try', () => {
  it('is UNKNOWN with diagnostic NO_ATTACKS, never SURVIVED', () => {
    // Every weakening already present: no domain, maxDelay 4, every message lost and duplicated,
    // every actor crashes and pauses, budget 2.
    const m = model({
      actors: [actor('a'), actor('b')],
      vars: [variable('x', 'a', int(0, 1), 0)],
      messages: [message('m', 'a', 'b', 4)],
      transitions: [trans('go', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }])],
      faults: { budget: 2, lose: ['m'], duplicate: ['m'], crash: ['a', 'b'], pause: [{ actor: 'a', maxTicks: 1 }, { actor: 'b', maxTicks: 1 }] },
      requirements: [safety('ok', lit(true))],
    })
    expect(engine.check(m).verdict).toBe('HOLDS')
    const r = engine.attack(m)
    expect(r.attacks).toEqual([])
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.diagnostics.find((d) => d.code === 'NO_ATTACKS')?.severity).toBe('info')
    expect(r.unknown?.code as string).toBe('NO_ATTACKS')
  })
})
