/** Limits and Unknown: one test per rule of contract section 6, plus drafts and invalid models. */
import { describe, expect, it } from 'vitest'
import type { Model, Schedule } from '../../src/contract'
import { createEngine } from '../../src/engine'
import { paymentV0, paymentV1Adopted } from '../../fixtures/models/payment'
import { add, and, bool, clone, decision, eq, int, le, lit, message, model, not, p, param, safety, trans, v, variable } from './helpers'

const engine = createEngine({ clock: () => 0 })

/** a sets x to 5, outside 0..3. */
const rangeModel = model({
  vars: [variable('x', 'a', int(0, 3), 0), variable('done', 'a', bool, false)],
  transitions: [trans('bad', 'a', { on: 'env' }, eq(v('done'), lit(false)), [{ set: 'x', to: lit(5) }, { set: 'done', to: lit(true) }])],
  requirements: [safety('ok', lit(true))],
})

/** a sends five messages at once. */
const overflowModel = model({
  vars: [variable('done', 'a', bool, false)],
  messages: [message('m', 'a', 'b', 4)],
  transitions: [trans('blast', 'a', { on: 'env' }, eq(v('done'), lit(false)), [{ set: 'done', to: lit(true) }, ...Array.from({ length: 5 }, () => ({ send: 'm' }))])],
  requirements: [safety('ok', lit(true))],
})

/** a flips t forever within one instant. */
const zenoModel = model({
  vars: [variable('t', 'a', bool, false)],
  transitions: [trans('flip', 'a', { on: 'env' }, lit(true), [{ set: 't', to: not(v('t')) }])],
  requirements: [safety('ok', lit(true))],
})

describe('section 6 rules', () => {
  it('a range error makes the result UNKNOWN / RANGE_ERROR with the trace to the attempted step', () => {
    const r = engine.check(rangeModel)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.requirements).toEqual([{ id: 'ok', status: 'UNKNOWN' }])
    expect(r.unknown?.code).toBe('RANGE_ERROR')
    const steps = r.unknown!.trace!.steps
    expect(steps.map((s) => s.transition)).toEqual(['bad'])
    expect(steps[0]!.set).toContainEqual({ var: 'x', from: 0, to: 5 })
    expect(r.unknown!.detail).toContain('outside 0..3')
  })

  it('a timer started below 0 is a range error', () => {
    const m = model({
      vars: [variable('done', 'a', bool, false)],
      timers: [{ id: 'k', label: 'K', status: 'confirmed', actor: 'a' }],
      transitions: [trans('arm', 'a', { on: 'env' }, eq(v('done'), lit(false)), [{ set: 'done', to: lit(true) }, { startTimer: 'k', after: lit(-1) }])],
      requirements: [safety('ok', lit(true))],
    })
    expect(engine.check(m).unknown?.code).toBe('RANGE_ERROR')
  })

  it('a send whose field value is outside the field type is a range error', () => {
    const m = model({
      vars: [variable('done', 'a', bool, false)],
      messages: [message('m', 'a', 'b', 1, [{ name: 'n', type: int(0, 1) }])],
      transitions: [trans('snd', 'a', { on: 'env' }, eq(v('done'), lit(false)), [{ set: 'done', to: lit(true) }, { send: 'm', fields: { n: lit(7) } }])],
      requirements: [safety('ok', lit(true))],
    })
    expect(engine.check(m).unknown?.code).toBe('RANGE_ERROR')
  })

  it('arithmetic outside the safe-integer range is a range error', () => {
    const m = model({
      params: [{ id: 'big', label: 'Big', status: 'confirmed', value: Number.MAX_SAFE_INTEGER }],
      vars: [variable('done', 'a', bool, false)],
      transitions: [trans('boom', 'a', { on: 'env' }, eq({ op: 'add', args: [{ param: 'big' }, lit(1)] }, lit(0)), [{ set: 'done', to: lit(true) }])],
      requirements: [safety('ok', lit(true))],
    })
    expect(engine.check(m).unknown?.code).toBe('RANGE_ERROR')
  })

  it('a fifth message in flight is UNKNOWN / INFLIGHT_OVERFLOW with the trace to the attempted step', () => {
    const r = engine.check(overflowModel)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown?.code).toBe('INFLIGHT_OVERFLOW')
    expect(r.unknown!.trace!.steps.map((s) => s.transition)).toEqual(['blast'])
  })

  it('a loop within one instant is UNKNOWN / ZENO', () => {
    const r = engine.check(zenoModel)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown?.code).toBe('ZENO')
  })

  it('ZENO is found on the state projection when histories are tracked, before the state limit', () => {
    const m = clone(zenoModel)
    m.transitions.push(trans('o1', 'a', { on: 'internal' }, lit(false)), trans('o2', 'a', { on: 'internal' }, lit(false)))
    m.decisions.push(decision('d', 'a', ['o1', 'o2'], { policy: { kind: 'table', entries: [] } }))
    const r = engine.check(m)
    expect(r.unknown?.code).toBe('ZENO')
    expect(r.stats.states).toBeLessThan(10_000)
  })

  it('the state limit stops exploration with UNKNOWN / STATE_LIMIT, never HOLDS, for every small limit', () => {
    const full = engine.check(paymentV1Adopted)
    expect(full.verdict).toBe('HOLDS')
    for (let n = 1; n < full.stats.states; n++) {
      const r = engine.check(paymentV1Adopted, { maxStates: n })
      expect(r.verdict, `maxStates ${n}`).toBe('UNKNOWN')
      expect(r.unknown?.code).toBe('STATE_LIMIT')
    }
    expect(engine.check(paymentV1Adopted, { maxStates: full.stats.states }).verdict).toBe('HOLDS')
  })

  it('the time limit is checked between states, through the injected clock, and gives UNKNOWN / TIME_LIMIT', () => {
    let t = 0
    const slow = createEngine({ clock: () => (t += 1) })
    const r = slow.check(paymentV1Adopted, { maxMs: 20 })
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown?.code).toBe('TIME_LIMIT')
    t = 0
    const again = slow.check(paymentV1Adopted, { maxMs: 20 })
    expect(again.stats.states).toBe(r.stats.states)
  })

  it('a violation found before a limit is still reported; the other requirements are UNKNOWN', () => {
    const r = engine.check(paymentV0, { maxStates: 40 })
    expect(r.verdict).toBe('VIOLATED')
    const byId = Object.fromEntries(r.requirements.map((q) => [q.id, q.status]))
    expect(byId).toEqual({ oneCharge: 'VIOLATED', paid: 'UNKNOWN' })
    expect(r.unknown?.code).toBe('STATE_LIMIT')
    expect(r.unknown?.detail).toBe('Stopped after 40 states. Raise the limit or run a deep check.')
  })

  it('reports the first applicable code in the order of section 6', () => {
    // Both a range error and an overflow are reachable: RANGE_ERROR wins.
    const both = clone(rangeModel)
    both.vars.push(variable('sent', 'a', bool, false))
    both.messages.push(message('m', 'a', 'b', 4))
    both.transitions.push(trans('blast', 'a', { on: 'env' }, eq(v('sent'), lit(false)), [{ set: 'sent', to: lit(true) }, ...Array.from({ length: 5 }, () => ({ send: 'm' }))]))
    expect(engine.check(both).unknown?.code).toBe('RANGE_ERROR')
    // An overflow and a loop: INFLIGHT_OVERFLOW wins over ZENO.
    const loop = clone(overflowModel)
    loop.vars.push(variable('t', 'a', bool, false))
    loop.transitions.push(trans('flip', 'a', { on: 'env' }, lit(true), [{ set: 't', to: not(v('t')) }]))
    expect(engine.check(loop).unknown?.code).toBe('INFLIGHT_OVERFLOW')
    // A loop and a state limit: ZENO wins.
    const capped = engine.check(zenoModel, { maxStates: 3 })
    expect(capped.stats.states).toBe(3)
    expect(capped.unknown?.code).toBe('ZENO')
  })
})

describe('drafts and invalid models', () => {
  const withDraft = (m: Model): Model => {
    const c = clone(m)
    c.transitions[0]!.status = 'draft'
    return c
  }

  it('a draft card turns HOLDS into UNKNOWN / DRAFT_CARDS and marks the result provisional', () => {
    const r = engine.check(withDraft(paymentV1Adopted))
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.provisional).toBe(true)
    expect(r.unknown?.code).toBe('DRAFT_CARDS')
    expect(r.requirements.every((q) => q.status === 'UNKNOWN')).toBe(true)
  })

  it('a violation with draft cards is still VIOLATED, and provisional', () => {
    const r = engine.check(withDraft(paymentV0))
    expect(r.verdict).toBe('VIOLATED')
    expect(r.provisional).toBe(true)
  })

  it('an invalid model is UNKNOWN / INVALID_MODEL with the validation diagnostics', () => {
    const m = clone(paymentV0)
    m.horizon = 13
    const r = engine.check(m)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown?.code).toBe('INVALID_MODEL')
    expect(r.diagnostics.map((d) => d.code)).toContain('HORIZON_RANGE')
    expect(r.requirements.every((q) => q.status === 'UNKNOWN')).toBe(true)
  })
})

describe('violated states are absorbing (contract section 4)', () => {
  it('nothing is explored beyond a violating state', () => {
    const m = model({
      vars: [variable('x', 'a', int(0, 1), 0), variable('y', 'a', int(0, 1), 0)],
      transitions: [
        trans('first', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }]),
        trans('second', 'a', { on: 'internal' }, eq(v('x'), lit(1)), [{ set: 'y', to: lit(1) }]),
      ],
      requirements: [safety('xStays', eq(v('x'), lit(0))), safety('yStays', eq(v('y'), lit(0)))],
    })
    const r = engine.check(m)
    expect(r.verdict).toBe('VIOLATED')
    expect(r.requirements.map((q) => q.status)).toEqual(['VIOLATED', 'HOLDS'])
    expect(r.stats.states).toBe(2)
  })
})

describe('CR-005: a requirement predicate that raises a range error at a state', () => {
  /** "safeSum" overflows the safe-integer range once x is 1; from there "second" would reach a state that violates "yStays". */
  const predicateRange = model({
    params: [param('big', Number.MAX_SAFE_INTEGER)],
    vars: [variable('x', 'a', int(0, 1), 0), variable('y', 'a', int(0, 1), 0)],
    transitions: [
      trans('first', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }]),
      trans('second', 'a', { on: 'internal' }, eq(v('x'), lit(1)), [{ set: 'y', to: lit(1) }]),
    ],
    requirements: [safety('safeSum', le(add(p('big'), v('x')), p('big'))), safety('yStays', eq(v('y'), lit(0)))],
  })

  it('that state gets no successors, so no verdict rests on a state beyond it: UNKNOWN / RANGE_ERROR', () => {
    const r = engine.check(predicateRange)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.requirements).toEqual([{ id: 'safeSum', status: 'UNKNOWN' }, { id: 'yStays', status: 'UNKNOWN' }])
    expect(r.unknown?.code).toBe('RANGE_ERROR')
    expect(r.unknown!.detail).toContain('"SAFESUM" cannot be evaluated')
    expect(r.unknown!.trace!.steps.map((s) => s.transition)).toEqual(['first'])
    expect(r.unknown!.trace!.final.vals).toEqual({ x: 1, y: 0 })
    expect(r.stats.states).toBe(2)
  })

  it('a violation reached without passing through that state is still reported', () => {
    const m = clone(predicateRange)
    m.transitions.push(trans('direct', 'a', { on: 'internal' }, and(eq(v('x'), lit(0)), eq(v('y'), lit(0))), [{ set: 'y', to: lit(1) }]))
    const r = engine.check(m)
    expect(r.verdict).toBe('VIOLATED')
    expect(r.requirements.map((q) => q.status)).toEqual(['UNKNOWN', 'VIOLATED'])
    expect(r.requirements[1]!.trace!.steps.map((s) => s.transition)).toEqual(['direct'])
    expect(r.unknown?.code).toBe('RANGE_ERROR')
  })

  it('replay stops there too: the next step is not enabled', () => {
    const sched: Schedule = [
      { kind: 'act', actor: 'a', transition: 'first' },
      { kind: 'act', actor: 'a', transition: 'second' },
    ]
    const r = engine.replay(predicateRange, sched, 'yStays')
    expect(r).toMatchObject({ status: 'DIVERGED', atStep: 1 })
    expect(r.steps!.map((s) => s.transition)).toEqual(['first'])
    expect(r.final!.vals).toEqual({ x: 1, y: 0 })
  })
})

describe('review of T-002: inputs that must not give a verdict', () => {
  it('MUST 1: a wrong schema string is INVALID_MODEL', () => {
    const m = clone(paymentV1Adopted) as unknown as Record<string, unknown>
    m.schema = 'counterplay.model/2'
    const r = engine.check(m as unknown as Model)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown?.code).toBe('INVALID_MODEL')
    expect(r.diagnostics.map((d) => d.code)).toContain('SCHEMA')
  })

  it('MUST 1: a card status other than draft or confirmed is INVALID_MODEL, and a missing status is never confirmed', () => {
    for (const status of [undefined, 'Draft', 'confirmed ']) {
      const m = clone(paymentV1Adopted)
      ;(m.vars[0] as unknown as Record<string, unknown>).status = status
      const r = engine.check(m)
      expect(r.verdict, String(status)).toBe('UNKNOWN')
      expect(r.diagnostics.map((d) => d.code)).toContain('BAD_STATUS')
    }
  })

  it('MUST 2: two pause entries for one actor are a validation error', () => {
    const m = clone(paymentV1Adopted)
    m.faults.pause = [{ actor: 'client', maxTicks: 2 }, { actor: 'client', maxTicks: 1 }]
    const r = engine.check(m)
    expect(r.unknown?.code).toBe('INVALID_MODEL')
    expect(r.diagnostics.map((d) => d.code)).toContain('BAD_PAUSE')
  })

  it('MUST 3: ids equal to Object.prototype keys behave like any other id', () => {
    for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      const renamed = JSON.parse(JSON.stringify(paymentV1Adopted).replaceAll('"client"', `"${name}"`)) as Model
      expect(engine.validate(renamed), name).toEqual([])
      const r = engine.check(renamed)
      expect(r.verdict, name).toBe('HOLDS')
      expect(r.stats.states, name).toBe(engine.check(paymentV1Adopted).stats.states)
    }
  })

  it('MUST 3: a send field named like an Object.prototype key must still be given', () => {
    const m = model({
      vars: [variable('done', 'a', bool, false)],
      messages: [message('m', 'a', 'b', 1, [{ name: 'toString', type: int(0, 1) }])],
      transitions: [trans('snd', 'a', { on: 'env' }, eq(v('done'), lit(false)), [{ set: 'done', to: lit(true) }, { send: 'm' }])],
      requirements: [safety('ok', lit(true))],
    })
    expect(engine.validate(m).map((d) => d.code)).toContain('SEND_FIELDS')
  })
})
