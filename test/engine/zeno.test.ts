/**
 * CR-008, the section 6 ZENO ruling: a standalone env transition that would change nothing does
 * not happen. Every other cycle stays ZENO.
 */
import { describe, expect, it } from 'vitest'
import type { CheckResult, Model, SolveResult } from '../../src/contract'
import { createEngine, toSchedule } from '../../src/engine'
import { paymentV1 } from '../../fixtures/models/payment'
import { add, and, bool, clone, decision, eq, int, lit, message, model, ne, not, safety, completion, trans, v, variable } from './helpers'
import { withPolicy } from './trap'

const engine = createEngine({ clock: () => 0 })

/** Everything of a result that a model's own hash does not change. */
const outcome = (r: CheckResult | SolveResult) => ({ verdict: r.verdict, unknown: r.unknown, diagnostics: r.diagnostics, stats: r.stats, requirements: (r as CheckResult).requirements })

const without = (m: Model, id: string): Model => {
  const c = clone(m)
  c.transitions = c.transitions.filter((t) => t.id !== id)
  return c
}

/** a sets x to 1 at once; `touch` (env) sets x to 1 again whenever it already is 1. */
const idleBase = model({
  vars: [variable('x', 'a', int(0, 1), 0)],
  transitions: [
    trans('go', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }]),
    trans('touch', 'a', { on: 'env' }, eq(v('x'), lit(1)), [{ set: 'x', to: lit(1) }]),
  ],
  requirements: [safety('small', ne(v('x'), lit(2))), completion('done', eq(v('x'), lit(1)))],
})

/** As above, but at x = 1 an urgent internal step of b is pending while `touch` is enabled. */
const urgentBase = model({
  vars: [variable('x', 'shared', int(0, 1), 0, { readers: ['a', 'b'], writers: ['a'] }), variable('y', 'b', int(0, 1), 0)],
  transitions: [
    trans('go', 'a', { on: 'env' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }]),
    trans('touch', 'a', { on: 'env' }, eq(v('x'), lit(1)), [{ set: 'x', to: lit(1) }]),
    trans('follow', 'b', { on: 'internal' }, and(eq(v('x'), lit(1)), eq(v('y'), lit(0))), [{ set: 'y', to: lit(1) }]),
  ],
  requirements: [safety('small', ne(v('y'), lit(2)))],
})

describe('CR-008: a standalone env transition that would change nothing is not enabled', () => {
  it('(a) where nothing is urgent: no ZENO, and the result equals the model without it', () => {
    const r = engine.check(idleBase)
    expect(r.unknown).toBeUndefined()
    expect(r.verdict).toBe('HOLDS')
    expect(outcome(r)).toEqual(outcome(engine.check(without(idleBase, 'touch'))))
  })

  it('(a) also when its guard is literally true and every effect is a no-op everywhere', () => {
    const m = clone(idleBase)
    m.timers.push({ id: 'k', label: 'K', status: 'confirmed', actor: 'a' })
    m.transitions.push(trans('noop', 'a', { on: 'env' }, lit(true), [{ set: 'x', to: v('x') }, { cancelTimer: 'k' }]))
    const r = engine.check(m)
    expect(r.unknown).toBeUndefined()
    expect(outcome(r)).toEqual(outcome(engine.check(idleBase)))
  })

  it('(b) where an urgent step is pending: no ZENO, and the result equals the model without it', () => {
    const r = engine.check(urgentBase)
    expect(r.unknown).toBeUndefined()
    expect(r.verdict).toBe('HOLDS')
    expect(outcome(r)).toEqual(outcome(engine.check(without(urgentBase, 'touch'))))
  })

  it('makes no trace step: a schedule that takes it diverges', () => {
    const steps = engine.check(model({ ...idleBase, requirements: [safety('never', eq(v('x'), lit(0)))] })).requirements[0]!.trace!.steps
    expect(steps.map((s) => s.transition)).toEqual(['go'])
    const sched = [...toSchedule(steps), { kind: 'env' as const, actor: 'a', transition: 'touch' }]
    expect(engine.replay(idleBase, sched, 'small')).toMatchObject({ status: 'DIVERGED', atStep: 1 })
  })

  it('an env transition that changes only a timer still happens', () => {
    const m = model({
      vars: [variable('x', 'a', int(0, 1), 0)],
      timers: [{ id: 'k', label: 'K', status: 'confirmed', actor: 'a' }],
      transitions: [
        trans('arm', 'a', { on: 'env' }, eq(v('x'), lit(0)), [{ startTimer: 'k', after: lit(1) }]),
        trans('fire', 'a', { on: 'timeout', timer: 'k' }, lit(true), [{ set: 'x', to: lit(1) }]),
      ],
      requirements: [safety('neverFires', eq(v('x'), lit(0)))],
    })
    const r = engine.check(m)
    expect(r.verdict).toBe('VIOLATED')
    expect(r.requirements[0]!.trace!.steps.map((s) => s.kind)).toEqual(['env', 'tick', 'timeout'])
  })
})

describe('CR-008: every other cycle is still ZENO', () => {
  it('(c) an env no-op that is a decision option stays enabled and is a ZENO self-loop', () => {
    const m = clone(idleBase)
    m.vars.push(variable('y', 'a', int(0, 1), 0))
    m.transitions.push(trans('mark', 'a', { on: 'env' }, eq(v('x'), lit(1)), [{ set: 'y', to: lit(1) }]))
    m.decisions.push(decision('d', 'a', ['touch', 'mark']))
    expect(engine.check(m).unknown?.code).toBe('ZENO')
    // With a policy that picks the no-op option, the option alone is followed: still ZENO.
    expect(engine.check(withPolicy(m, 'd', { kind: 'rules', rules: [{ when: lit(true), choose: 'touch' }] })).unknown?.code).toBe('ZENO')
  })

  it('(d) an internal transition that changes nothing is ZENO', () => {
    const m = clone(idleBase)
    m.transitions.push(trans('spin', 'a', { on: 'internal' }, eq(v('x'), lit(1)), [{ set: 'x', to: lit(1) }]))
    expect(engine.check(m).unknown?.code).toBe('ZENO')
  })

  it('(e) two env transitions that toggle a flag back and forth are ZENO', () => {
    const m = model({
      vars: [variable('t', 'a', bool, false)],
      transitions: [
        trans('on', 'a', { on: 'env' }, not(v('t')), [{ set: 't', to: lit(true) }]),
        trans('off', 'a', { on: 'env' }, v('t'), [{ set: 't', to: lit(false) }]),
      ],
      requirements: [safety('ok', lit(true))],
    })
    expect(engine.check(m).unknown?.code).toBe('ZENO')
  })

  it('a cycle on which the clock could still advance is ZENO', () => {
    const m = model({
      horizon: 3,
      vars: [variable('t', 'a', bool, false)],
      transitions: [trans('flip', 'a', { on: 'env' }, lit(true), [{ set: 't', to: not(v('t')) }])],
      requirements: [safety('ok', lit(true))],
    })
    expect(engine.check(m).unknown?.code).toBe('ZENO')
  })

  it('a receive, timeout or restart step that changes nothing else is not exempt (it consumes its trigger)', () => {
    // A message to a that a may receive and resend to itself would be a cycle: still ZENO.
    const m = model({
      actors: [{ id: 'a', label: 'A', status: 'confirmed' }],
      vars: [variable('x', 'a', int(0, 1), 0)],
      messages: [message('m', 'a', 'a', 1)],
      transitions: [
        trans('start', 'a', { on: 'env' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }, { send: 'm' }]),
        trans('echo', 'a', { on: 'receive', message: 'm' }, lit(true), [{ send: 'm' }]),
      ],
      requirements: [safety('ok', lit(true))],
    })
    expect(engine.check(m).unknown?.code).toBe('ZENO')
  })
})

describe('CR-008: solve and range errors', () => {
  /** v1 of the worked example with a client env step that rewrites the phase it already has. */
  const v1Touch = (() => {
    const m = clone(paymentV1)
    m.transitions.push(trans('touch', 'client', { on: 'env' }, eq(v('phase'), lit('waiting')), [{ set: 'phase', to: lit('waiting') }]))
    return m
  })()

  it('(f) solve for its owner: no observation event, no ZENO, the same strategy, and the adopted table policy HOLDS', () => {
    const r = engine.solve(v1Touch, 'client')
    expect(r.unknown).toBeUndefined()
    expect(r.verdict).toBe('STRATEGY_EXISTS')
    for (const e of r.strategy!) expect(e.observation.map((o) => o.transition)).not.toContain('touch')
    const base = engine.solve(paymentV1, 'client')
    expect(r.strategy).toEqual(base.strategy)
    expect(r.policies).toEqual(base.policies)
    expect(r.stats).toEqual(base.stats)
    const table = r.policies!.onTimeout!.find((p) => p.kind === 'table')!
    const c = engine.check(withPolicy(v1Touch, 'onTimeout', table))
    expect(c.verdict).toBe('HOLDS')
    expect(c.diagnostics).toEqual([])
  })

  it('(g) an env transition whose effect raises a range error is RANGE_ERROR, even if the rest would change nothing', () => {
    const m = clone(idleBase)
    m.timers.push({ id: 'k', label: 'K', status: 'confirmed', actor: 'a' })
    m.transitions.push(trans('bad', 'a', { on: 'env' }, eq(v('x'), lit(1)), [{ set: 'x', to: v('x') }, { startTimer: 'k', after: lit(-1) }]))
    const r = engine.check(m)
    expect(r.unknown?.code).toBe('RANGE_ERROR')
    expect(r.unknown!.trace!.steps.map((s) => s.transition)).toEqual(['go', 'bad'])
  })

  it('(g) an env transition whose guard raises a range error is RANGE_ERROR', () => {
    const m = clone(idleBase)
    m.params.push({ id: 'big', label: 'Big', status: 'confirmed', value: Number.MAX_SAFE_INTEGER })
    m.transitions.push(trans('bad', 'a', { on: 'env' }, eq(add({ param: 'big' }, v('x')), lit(0)), [{ set: 'x', to: v('x') }]))
    expect(engine.check(m).unknown?.code).toBe('RANGE_ERROR')
  })

  it('an env step that would put a fifth message in flight is INFLIGHT_OVERFLOW as before', () => {
    const m = clone(idleBase)
    m.messages.push(message('m', 'a', 'b', 4))
    m.transitions.push(trans('blast', 'a', { on: 'env' }, eq(v('x'), lit(1)), Array.from({ length: 5 }, () => ({ send: 'm' }))))
    expect(engine.check(m).unknown?.code).toBe('INFLIGHT_OVERFLOW')
  })
})
