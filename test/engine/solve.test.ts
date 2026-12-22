/** solve: contract 5.3 and 5.4, against the worked example and small hand models. */
import { describe, expect, it } from 'vitest'
import type { Execution, Model, Policy, Proof, SolveResult } from '../../src/contract'
import { canonicalJson, createEngine, sha256Hex, toSchedule } from '../../src/engine'
import { paymentV0, paymentV1, paymentV2 } from '../../fixtures/models/payment'
import { resultFixtures } from '../../fixtures/results'
import { and, clone, decision, enm, eq, lit, model, ne, observationOf, safety, trans, v, variable, bool, withoutMs } from './helpers'
import { withPolicy } from './trap'

const engine = createEngine({ clock: () => 0 })
const fixture = (k: string) => resultFixtures[k]!.result as SolveResult

/** Checks a proof the way section 5.3 says a reader can: replay traces, compare observations. */
function checkProof(m: Model, actor: string, proof: Proof, parent?: { history: Execution; option: string }): void {
  const free = clone(m)
  for (const d of free.decisions) if (d.actor === actor) delete d.policy
  if (proof.kind === 'unavoidable') {
    expect(engine.replay(free, toSchedule(proof.trace.steps), proof.trace.requirement).status).toBe('REPRODUCED')
    return
  }
  expect(proof.options.length).toBeGreaterThanOrEqual(1)
  for (const o of proof.options) {
    // Every history shows the actor the same thing, and replays.
    expect(observationOf(m, actor, o.history)).toEqual(proof.observation)
    const r = engine.replay(free, toSchedule(o.history.steps), m.requirements[0]!.id)
    expect(r.status).not.toBe('DIVERGED')
    expect(r.final).toEqual(o.history.final)
    if (parent) expect(o.history.steps.some((s) => s.transition === parent.option && s.decision !== undefined)).toBe(true)
    if (o.outcome.kind === 'violation') {
      const t = o.outcome.trace
      expect(t.steps.slice(0, o.history.steps.length)).toEqual(o.history.steps)
      expect(t.steps[o.history.steps.length]!.transition).toBe(o.option)
      expect(engine.replay(free, toSchedule(t.steps), t.requirement).status).toBe('REPRODUCED')
    } else checkProof(m, actor, o.outcome.proof, { history: o.history, option: o.option })
  }
}

describe('solve on the worked example', () => {
  it('v0 is NO_STRATEGY with exactly the dilemma of the fixture', () => {
    const r = engine.solve(paymentV0, 'client')
    const want = fixture('solve-v0-no-strategy')
    expect(r.op).toBe('solve')
    expect(r.verdict).toBe('NO_STRATEGY')
    expect(r.actor).toBe('client')
    expect(r.proof).toEqual(want.proof)
    expect(r.strategy).toBeUndefined()
    expect(r.diagnostics).toEqual([])
    checkProof(paymentV0, 'client', r.proof!)
  })

  it('v0: the two histories differ and the client cannot tell them apart', () => {
    const p = engine.solve(paymentV0, 'client').proof!
    if (p.kind !== 'dilemma') throw new Error('expected a dilemma')
    expect(p.decision).toBe('onTimeout')
    expect(p.trigger).toEqual({ via: 'timeout', timer: 'payTimer', at: 3 })
    const [a, b] = p.options.map((o) => o.history)
    expect(canonicalJson(a)).not.toBe(canonicalJson(b))
    expect(observationOf(paymentV0, 'client', a!)).toEqual(observationOf(paymentV0, 'client', b!))
  })

  it('v1 is STRATEGY_EXISTS: retry, with the fixture strategy and rules policy, and a table keyed by the information-set hash', () => {
    const r = engine.solve(paymentV1, 'client')
    const want = fixture('solve-v1-strategy')
    expect(r.verdict).toBe('STRATEGY_EXISTS')
    expect(r.strategy).toEqual(want.strategy)
    const [table, rules] = r.policies!.onTimeout!
    expect(rules).toEqual(want.policies!.onTimeout![1])
    const e = r.strategy![0]!
    const id = { history: e.observation, decision: e.decision, via: e.trigger.via, timer: e.trigger.timer, at: e.trigger.at, before: e.before }
    expect(table).toEqual({ kind: 'table', entries: [{ key: sha256Hex(canonicalJson(id)), choose: 'retry' }] })
  })

  it('v2 is STRATEGY_EXISTS with the rules policy stop when charges == 1 and retry when charges == 0', () => {
    const r = engine.solve(paymentV2, 'client')
    const want = fixture('solve-v2-strategy')
    expect(r.verdict).toBe('STRATEGY_EXISTS')
    expect(r.strategy).toEqual(want.strategy)
    expect(r.policies!.onTimeout![1]).toEqual(want.policies!.onTimeout![1])
    expect((r.policies!.onTimeout![0] as Extract<Policy, { kind: 'table' }>).entries.map((x) => x.choose)).toEqual(['retry', 'stop'])
  })

  it('check HOLDS with either returned policy adopted, for v1 and v2', () => {
    for (const m of [paymentV1, paymentV2]) {
      const r = engine.solve(m, 'client')
      for (const pol of r.policies!.onTimeout!) {
        const adopted = withPolicy(m, 'onTimeout', pol)
        const c = engine.check(adopted)
        expect(c.verdict, `${m.id} ${pol.kind}`).toBe('HOLDS')
        expect(c.diagnostics).toEqual([])
      }
    }
  })

  it('ignores a policy stored on the solved actor’s own decision', () => {
    const adoptedStop = withPolicy(paymentV0, 'onTimeout', { kind: 'rules', rules: [{ when: lit(true), choose: 'stop' }] })
    expect(withoutMs(engine.solve(adoptedStop, 'client')).proof).toEqual(engine.solve(paymentV0, 'client').proof)
  })

  it('gives identical results apart from ms across 10 runs', () => {
    const real = createEngine()
    for (const m of [paymentV0, paymentV1, paymentV2]) {
      const first = JSON.stringify(withoutMs(real.solve(m, 'client')))
      for (let k = 0; k < 9; k++) expect(JSON.stringify(withoutMs(real.solve(m, 'client')))).toBe(first)
    }
  })
})

describe('solve: Unknown', () => {
  it('is UNSUPPORTED_SOLVE when the actor may crash', () => {
    const m = clone(paymentV0)
    m.faults.crash = ['client']
    const r = engine.solve(m, 'client')
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown?.code).toBe('UNSUPPORTED_SOLVE')
  })

  it('is UNKNOWN, never a verdict, under every state limit short of the full graph', () => {
    for (const m of [paymentV0, paymentV1]) {
      const full = engine.solve(m, 'client')
      for (let n = 1; n < full.stats.states; n++) {
        const r = engine.solve(m, 'client', { maxStates: n })
        expect(r.verdict, `${m.id} maxStates ${n}`).toBe('UNKNOWN')
        expect(r.proof).toBeUndefined()
        expect(r.strategy).toBeUndefined()
      }
    }
  })

  it('is UNKNOWN / INFORMATION_SET_LIMIT when the sets run out', () => {
    const r = engine.solve(paymentV2, 'client', { maxInformationSets: 1 })
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.unknown?.code).toBe('INFORMATION_SET_LIMIT')
  })

  it('is UNKNOWN / DRAFT_CARDS with a draft card', () => {
    const m = clone(paymentV1)
    m.vars[0]!.status = 'draft'
    const r = engine.solve(m, 'client')
    expect(r.verdict).toBe('UNKNOWN')
    expect(r.provisional).toBe(true)
    expect(r.unknown?.code).toBe('DRAFT_CARDS')
  })

  it('is UNKNOWN / INVALID_MODEL for an invalid model', () => {
    const m = clone(paymentV1)
    m.horizon = 0
    expect(engine.solve(m, 'client').unknown?.code).toBe('INVALID_MODEL')
  })
})

describe('proofs', () => {
  it('is an unavoidable trace when the adversary wins before the actor has any say', () => {
    const m = model({
      vars: [variable('x', 'b', bool, false), variable('y', 'a', bool, false)],
      transitions: [
        trans('breakIt', 'b', { on: 'internal' }, eq(v('x'), lit(false)), [{ set: 'x', to: lit(true) }]),
        trans('o1', 'a', { on: 'env' }, eq(v('y'), lit(false)), [{ set: 'y', to: lit(true) }]),
        trans('o2', 'a', { on: 'env' }, eq(v('y'), lit(false)), [{ set: 'y', to: lit(true) }]),
      ],
      decisions: [decision('d', 'a', ['o1', 'o2'])],
      requirements: [safety('intact', eq(v('x'), lit(false)))],
    })
    const r = engine.solve(m, 'a')
    expect(r.verdict).toBe('NO_STRATEGY')
    expect(r.proof!.kind).toBe('unavoidable')
    if (r.proof!.kind === 'unavoidable') expect(r.proof!.trace.steps.map((s) => s.transition)).toEqual(['breakIt'])
    checkProof(m, 'a', r.proof!)
  })

  it('nests a later dilemma: each history passes through the parent set and takes the parent option', () => {
    const m = model({
      horizon: 1,
      vars: [
        variable('pick', 'a', enm('none', 'p', 'q'), 'none'),
        variable('guess', 'a', enm('none', 'zero', 'one'), 'none'),
        variable('ready', 'b', bool, false, { readers: ['a'] }),
        variable('bit', 'b', bool, false),
      ],
      transitions: [
        trans('p1', 'a', { on: 'internal' }, eq(v('pick'), lit('none')), [{ set: 'pick', to: lit('p') }]),
        trans('q1', 'a', { on: 'internal' }, eq(v('pick'), lit('none')), [{ set: 'pick', to: lit('q') }]),
        trans('b0', 'b', { on: 'internal' }, eq(v('ready'), lit(false)), [{ set: 'ready', to: lit(true) }]),
        trans('b1', 'b', { on: 'internal' }, eq(v('ready'), lit(false)), [{ set: 'ready', to: lit(true) }, { set: 'bit', to: lit(true) }]),
        trans('g0', 'a', { on: 'internal' }, and(ne(v('pick'), lit('none')), eq(v('ready'), lit(true)), eq(v('guess'), lit('none'))), [{ set: 'guess', to: lit('zero') }]),
        trans('g1', 'a', { on: 'internal' }, and(ne(v('pick'), lit('none')), eq(v('ready'), lit(true)), eq(v('guess'), lit('none'))), [{ set: 'guess', to: lit('one') }]),
      ],
      decisions: [decision('d1', 'a', ['p1', 'q1']), decision('d2', 'a', ['g0', 'g1'])],
      requirements: [
        safety('right', { op: 'or', args: [eq(v('guess'), lit('none')), and(eq(v('guess'), lit('zero')), eq(v('bit'), lit(false))), and(eq(v('guess'), lit('one')), eq(v('bit'), lit(true)))] }),
      ],
    })
    // b may act before a picks, so the first decision can come after b; either way the guess is lost.
    const r = engine.solve(m, 'a')
    expect(r.verdict).toBe('NO_STRATEGY')
    const p = r.proof!
    if (p.kind !== 'dilemma') throw new Error('expected a dilemma')
    expect(p.decision).toBe('d1')
    expect(p.options.map((o) => o.option)).toEqual(['p1', 'q1'])
    for (const o of p.options) {
      expect(o.outcome.kind).toBe('later')
      if (o.outcome.kind === 'later') {
        const inner = o.outcome.proof
        if (inner.kind !== 'dilemma') throw new Error('expected a nested dilemma')
        expect(inner.decision).toBe('d2')
        expect(inner.options.map((x) => x.outcome.kind)).toEqual(['violation', 'violation'])
      }
    }
    checkProof(m, 'a', p)
  })

  it('an actor does not observe sentAt: two histories that differ only in when the message was sent share one information set', () => {
    // a sends m at clock 0 or 1 (env); m may take 2 ticks; b receives it at clock 2 and must say
    // whether it was sent early, which only sentAt (and a's hidden var) records.
    const m = model({
      horizon: 2,
      vars: [
        variable('sent', 'a', bool, false),
        variable('early', 'a', bool, false),
        variable('said', 'b', enm('none', 'early', 'late'), 'none'),
      ],
      messages: [{ id: 'm', label: 'M', status: 'confirmed', from: 'a', to: 'b', fields: [], maxDelay: lit(2) }],
      transitions: [
        trans('send', 'a', { on: 'env' }, eq(v('sent'), lit(false)), [{ set: 'sent', to: lit(true) }, { set: 'early', to: eq({ now: true }, lit(0)) }, { send: 'm' }]),
        trans('sayEarly', 'b', { on: 'receive', message: 'm' }, eq({ now: true }, lit(2)), [{ set: 'said', to: lit('early') }]),
        trans('sayLate', 'b', { on: 'receive', message: 'm' }, eq({ now: true }, lit(2)), [{ set: 'said', to: lit('late') }]),
      ],
      decisions: [decision('when', 'b', ['sayEarly', 'sayLate'])],
      requirements: [
        safety('truthful', { op: 'or', args: [eq(v('said'), lit('none')), and(eq(v('said'), lit('early')), eq(v('early'), lit(true))), and(eq(v('said'), lit('late')), eq(v('early'), lit(false)))] }),
      ],
    })
    const r = engine.solve(m, 'b')
    expect(r.verdict).toBe('NO_STRATEGY')
    const p = r.proof!
    if (p.kind !== 'dilemma') throw new Error('expected a dilemma')
    expect(p.trigger).toEqual({ via: 'deliver', message: { type: 'm', fields: {} }, at: 2 })
    const delivered = p.options.map((o) => o.outcome.kind === 'violation' ? o.outcome.trace.steps.find((s) => s.kind === 'deliver')!.message : undefined)
    expect(delivered.map((x) => x!.sentAt).sort()).toEqual([0, 1])
    expect(delivered.map((x) => ({ type: x!.type, fields: x!.fields }))).toEqual([{ type: 'm', fields: {} }, { type: 'm', fields: {} }])
    expect(observationOf(m, 'b', p.options[0]!.history)).toEqual(observationOf(m, 'b', p.options[1]!.history))
    checkProof(m, 'b', p)
  })

  it('STRATEGY_EXISTS with an empty strategy when the actor never decides and nothing fails', () => {
    const m = model({ vars: [variable('x', 'a', bool, false)], requirements: [safety('ok', eq(v('x'), lit(false)))] })
    const r = engine.solve(m, 'a')
    expect(r.verdict).toBe('STRATEGY_EXISTS')
    expect(r.strategy).toEqual([])
    expect(r.policies).toEqual({})
  })
})
