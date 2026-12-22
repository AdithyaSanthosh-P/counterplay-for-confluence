/** attack (contract 5.5) and replay (5.6). */
import { describe, expect, it } from 'vitest'
import type { AttackResult, Model } from '../../src/contract'
import { createEngine, toSchedule } from '../../src/engine'
import { buildMutants } from '../../src/engine/attack'
import { paymentV0, paymentV1Adopted } from '../../fixtures/models/payment'
import { resultFixtures } from '../../fixtures/results'
import { actor, and, bool, clone, completion, eq, int, lit, message, model, safety, trans, v, variable, withoutMs } from './helpers'
import { withPolicy } from './trap'

const engine = createEngine({ clock: () => 0 })

describe('attack on the worked example', () => {
  it('v1 adopted is BROKEN: smallest keyRetention = 2 in 9 steps, budget = 2 violated in 13, the other eight hold, all exactly as the fixture', () => {
    const r = engine.attack(paymentV1Adopted)
    const want = resultFixtures['attack-v1-broken']!.result as AttackResult
    expect(r.op).toBe('attack')
    expect(r.verdict).toBe('BROKEN')
    expect(r.smallest).toBe('param:keyRetention=2')
    expect(r.attacks).toEqual(want.attacks)
    expect(r.attacks.filter((a) => a.verdict === 'HOLDS')).toHaveLength(8)
    expect(r.attacks.find((a) => a.id === 'param:keyRetention=2')!.trace!.steps).toHaveLength(9)
    expect(r.attacks.find((a) => a.id === 'budget=2')!.trace!.steps).toHaveLength(13)
    expect(r.stats.longestTrace).toBe(13)
  })

  it('the 9-step trace has the step kinds of section 9 in order', () => {
    const t = engine.attack(paymentV1Adopted).attacks[0]!.trace!
    expect(t.steps.map((s) => (s.transition ? `${s.kind}(${s.transition})` : s.kind))).toEqual([
      'act(start)', 'deliver(charge)', 'lose', 'tick', 'tick', 'env(forget)', 'tick', 'timeout(retry)', 'deliver(charge)',
    ])
  })

  it('is UNKNOWN when the original does not hold', () => {
    const r = engine.attack(paymentV0)
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.attacks).toEqual([])
  })

  it('gives identical results apart from ms across 10 runs', () => {
    const real = createEngine()
    const first = JSON.stringify(withoutMs(real.attack(paymentV1Adopted)))
    for (let k = 0; k < 9; k++) expect(JSON.stringify(withoutMs(real.attack(paymentV1Adopted)))).toBe(first)
  })

  it('SURVIVED when every mutant holds; UNKNOWN, never SURVIVED, when a mutant is cut off by a limit', () => {
    const calm = model({
      vars: [variable('x', 'a', int(0, 1), 0)],
      transitions: [trans('go', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }])],
      requirements: [safety('ok', lit(true))],
    })
    const full = engine.attack(calm)
    expect(full.verdict).toBe('SURVIVED')
    expect(full.smallest).toBeUndefined()
    expect(full.attacks.every((a) => a.verdict === 'HOLDS')).toBe(true)
    const cap = engine.check(calm).stats.states
    const cut = engine.attack(calm, { maxStates: cap })
    expect(cut.verdict).toBe('UNKNOWN')
    expect(cut.attacks.some((a) => a.verdict === 'UNKNOWN')).toBe(true)
  })
})

describe('smallest (5.5)', () => {
  it('ties go to the earlier mutant', () => {
    const m = model({
      vars: [variable('sent', 'a', bool, false), variable('got1', 'b', bool, false), variable('got2', 'b', bool, false)],
      messages: [message('m1', 'a', 'b', 0), message('m2', 'a', 'b', 0)],
      transitions: [
        trans('start', 'a', { on: 'internal' }, eq(v('sent'), lit(false)), [{ set: 'sent', to: lit(true) }, { send: 'm1' }, { send: 'm2' }]),
        trans('r1', 'b', { on: 'receive', message: 'm1' }, lit(true), [{ set: 'got1', to: lit(true) }]),
        trans('r2', 'b', { on: 'receive', message: 'm2' }, lit(true), [{ set: 'got2', to: lit(true) }]),
      ],
      requirements: [completion('both', and(eq(v('got1'), lit(true)), eq(v('got2'), lit(true))))],
    })
    const r = engine.attack(m)
    const violated = r.attacks.filter((a) => a.verdict === 'VIOLATED')
    expect(violated.map((a) => [a.id, a.trace!.steps.length])).toEqual([
      ['lose:m1', 5],
      ['lose:m2', 5],
    ])
    expect(r.smallest).toBe('lose:m1')
  })
})

describe('mutants (5.5)', () => {
  const m: Model = model({
    actors: [actor('a'), actor('b'), actor('c')],
    params: [{ id: 'n', label: 'N', status: 'confirmed', value: 1, domain: [3, 1, 2] }, { id: 'plain', label: 'Plain', status: 'confirmed', value: 5 }],
    vars: [variable('x', 'a', int(0, 1), 0)],
    messages: [message('m1', 'a', 'b', 4), message('m2', 'a', 'b', 1), message('m3', 'b', 'a', 2)],
    transitions: [trans('go', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }, { send: 'm1' }, { send: 'm2' }])],
    faults: { budget: 0, lose: ['m2'], duplicate: ['m1'], crash: ['b'], pause: [{ actor: 'c', maxTicks: 2 }] },
    requirements: [safety('ok', lit(true))],
  })

  it('come in group order, declaration order within groups, one change each, budget 0 raised to 1 for faults', () => {
    const ms = buildMutants(m)
    expect(ms.map((x) => x.id)).toEqual([
      'param:n=3', 'param:n=2',
      'maxDelay:m2=2', 'maxDelay:m3=3',
      'lose:m1', 'lose:m3', 'duplicate:m2', 'duplicate:m3',
      'crash:a', 'crash:c', 'pause:a', 'pause:b',
      'budget=1',
    ])
    const byId = Object.fromEntries(ms.map((x) => [x.id, x]))
    expect(byId['param:n=3']!.model.params[0]!.value).toBe(3)
    expect(byId['param:n=3']!.model.faults.budget).toBe(0)
    expect(byId['lose:m1']!.model.faults).toEqual({ ...m.faults, budget: 1, lose: ['m2', 'm1'] })
    expect(byId['pause:a']!.model.faults.pause).toEqual([{ actor: 'c', maxTicks: 2 }, { actor: 'a', maxTicks: 1 }])
    expect(byId['crash:a']!.model.faults.crash).toEqual(['b', 'a'])
    expect(byId['maxDelay:m3=3']!.change).toEqual({ kind: 'maxDelay', message: 'm3', from: 2, to: 3 })
    expect(byId['budget=1']!.label).toBe('One fault instead of none')
    expect(byId['maxDelay:m2=2']!.model.messages[1]!.maxDelay).toEqual(lit(2))
    for (const x of ms) expect(engine.validate(x.model).filter((d) => d.severity === 'error')).toEqual([])
    expect(JSON.stringify(m)).toBe(JSON.stringify(model({ ...m })))
  })

  it('every violated attack trace replays as REPRODUCED on its mutant', () => {
    const r = engine.attack(paymentV1Adopted)
    const mutants = Object.fromEntries(buildMutants(paymentV1Adopted).map((x) => [x.id, x.model]))
    for (const a of r.attacks) if (a.trace) expect(engine.replay(mutants[a.id]!, toSchedule(a.trace.steps), a.trace.requirement).status).toBe('REPRODUCED')
    expect(mutants['param:keyRetention=2']).toEqual({ ...resultFixtures['attack-v1-broken']!.mutants!['param:keyRetention=2'], id: mutants['param:keyRetention=2']!.id })
  })
})

describe('replay (5.6)', () => {
  const v0check = engine.check(paymentV0)
  const one = v0check.requirements[0]!.trace!

  it('REPRODUCED for the trace check returned', () => {
    const r = engine.replay(paymentV0, toSchedule(one.steps), 'oneCharge')
    expect(r.status).toBe('REPRODUCED')
    expect(r.final).toEqual(one.final)
  })

  it('NOT_REPRODUCED when every step is enabled but the requirement is not violated at the end', () => {
    const r = engine.replay(paymentV0, toSchedule(one.steps.slice(0, 7)), 'oneCharge')
    expect(r.status).toBe('NOT_REPRODUCED')
    expect(engine.replay(paymentV0, toSchedule(one.steps), 'paid').status).toBe('NOT_REPRODUCED')
  })

  it('DIVERGED with the step index when a step is not enabled', () => {
    const steps = toSchedule(one.steps)
    steps[2] = { kind: 'lose', message: { type: 'pay', fields: {}, sentAt: 0 } }
    expect(engine.replay(paymentV0, steps, 'oneCharge')).toMatchObject({ status: 'DIVERGED', atStep: 2 })
  })

  it('follows policies: a step naming an option the policy would not choose is not enabled', () => {
    const stopOnly = withPolicy(paymentV0, 'onTimeout', { kind: 'rules', rules: [{ when: lit(true), choose: 'stop' }] })
    expect(engine.replay(stopOnly, toSchedule(one.steps), 'oneCharge')).toMatchObject({ status: 'DIVERGED', atStep: 6 })
  })

  it('no step is enabled after a violation (violated states are absorbing)', () => {
    const steps = [...toSchedule(one.steps), { kind: 'tick' as const }]
    expect(engine.replay(paymentV0, steps, 'oneCharge')).toMatchObject({ status: 'DIVERGED', atStep: 8 })
  })

  it('CR-012: REPRODUCED returns the executed steps, equal to the check trace they came from', () => {
    for (const q of v0check.requirements) {
      const r = engine.replay(paymentV0, toSchedule(q.trace!.steps), q.id)
      expect(r.status).toBe('REPRODUCED')
      expect(r.steps).toEqual(q.trace!.steps)
    }
  })

  it('CR-012: NOT_REPRODUCED on the fixed design returns one step per scheduled step, with captions and cards', () => {
    const sched = toSchedule(one.steps.slice(0, 7))
    const r = engine.replay(paymentV1Adopted, sched, 'oneCharge')
    expect(r.status).toBe('NOT_REPRODUCED')
    expect(r.steps).toHaveLength(sched.length)
    expect(toSchedule(r.steps!)).toEqual(sched)
    expect(r.steps!.map((x) => x.i)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(r.steps![6]!.text).toBe(one.steps[6]!.text)
    expect(r.steps![6]!.cards).toEqual(one.steps[6]!.cards)
  })

  it('CR-012: DIVERGED returns the steps before the one that was not enabled', () => {
    const steps = toSchedule(one.steps)
    steps[2] = { kind: 'lose', message: { type: 'pay', fields: {}, sentAt: 0 } }
    const r = engine.replay(paymentV0, steps, 'oneCharge')
    expect(r).toMatchObject({ status: 'DIVERGED', atStep: 2 })
    expect(r.steps).toEqual(one.steps.slice(0, 2))
    const after = engine.replay(paymentV0, [...toSchedule(one.steps), { kind: 'tick' as const }], 'oneCharge')
    expect(after).toMatchObject({ status: 'DIVERGED', atStep: 8 })
    expect(after.steps).toEqual(one.steps)
    expect(engine.replay(paymentV0, [{ kind: 'tick' }], 'oneCharge')).toMatchObject({ status: 'DIVERGED', atStep: 0, steps: [] })
  })

  it('refuses a requirement id the model does not have', () => {
    expect(() => engine.replay(paymentV0, [], 'nope')).toThrow()
  })
})
