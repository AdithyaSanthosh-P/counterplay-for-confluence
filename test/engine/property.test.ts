/**
 * Property: every trace the engine ever returns replays as REPRODUCED (T-005 acceptance),
 * and no result changes between runs. Models come from a small seeded generator.
 */
import { describe, expect, it } from 'vitest'
import type { Execution, Expr, Model, Policy, Proof, Trace } from '../../src/contract'
import { createEngine, toSchedule } from '../../src/engine'
import { buildMutants } from '../../src/engine/attack'
import { paymentV0, paymentV1, paymentV1Adopted, paymentV2, paymentV2Adopted } from '../../fixtures/models/payment'
import { add, clone, completion, decision, eq, ge, int, le, lit, lt, message, model, observationOf, safety, timer, trans, v, variable, withoutMs } from './helpers'
import { trapModel } from './trap'

const engine = createEngine({ clock: () => 0 })

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function generate(seed: number): Model {
  const r = rng(seed)
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!
  const chance = (p: number) => r() < p
  const inc = (id: string): Expr => ({ op: 'ite', args: [lt(v(id), lit(2)), add(v(id), lit(1)), v(id)] })
  const m = model({
    id: `gen-${seed}`,
    horizon: pick([2, 3, 4]),
    vars: [
      variable('x', 'a', int(0, 2), 0, { durable: chance(0.5) }),
      variable('y', 'b', int(0, 2), 0, { readers: chance(0.5) ? ['a'] : [] }),
    ],
    messages: [message('m', 'a', 'b', pick([0, 1, 2])), message('r', 'b', 'a', pick([0, 1, 2]))],
    timers: [timer('k', 'a')],
    transitions: [
      trans('start', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }, { send: 'm' }, { startTimer: 'k', after: lit(pick([1, 2])) }]),
      trans('serve', 'b', { on: 'receive', message: 'm' }, chance(0.7) ? lit(true) : le(v('y'), lit(0)), [{ set: 'y', to: inc('y') }, ...(chance(0.7) ? [{ send: 'r' }] : [])]),
      trans('done', 'a', { on: 'receive', message: 'r' }, eq(v('x'), lit(1)), [{ set: 'x', to: lit(2) }, { cancelTimer: 'k' }]),
      trans('again', 'a', { on: 'timeout', timer: 'k' }, eq(v('x'), lit(1)), [{ send: 'm' }, ...(chance(0.5) ? [{ startTimer: 'k', after: lit(1) }] : [])]),
      trans('quit', 'a', { on: 'timeout', timer: 'k' }, eq(v('x'), lit(1)), [{ set: 'x', to: lit(2) }]),
      ...(chance(0.5) ? [trans('reset', 'b', { on: 'env' }, ge(v('y'), lit(1)), [{ set: 'y', to: lit(0) }])] : []),
      ...(chance(0.4) ? [trans('reboot', 'a', { on: 'restart' }, lit(true), [{ set: 'x', to: lit(0) }])] : []),
    ],
    decisions: [decision('onK', 'a', ['again', 'quit'])],
    faults: {
      budget: pick([0, 1, 1, 2]),
      lose: ['m', 'r'].filter(() => chance(0.5)),
      duplicate: ['m', 'r'].filter(() => chance(0.3)),
      crash: chance(0.3) ? ['b'] : [],
      pause: chance(0.3) ? [{ actor: 'b', maxTicks: pick([1, 2]) }] : [],
    },
    requirements: [safety('once', le(v('y'), lit(1))), completion('finished', ge(v('y'), lit(1)))],
  })
  return m
}

function proofTraces(p: Proof | undefined, out: Trace[] = []): Trace[] {
  if (!p) return out
  if (p.kind === 'unavoidable') out.push(p.trace)
  else for (const o of p.options) o.outcome.kind === 'violation' ? out.push(o.outcome.trace) : proofTraces(o.outcome.proof, out)
  return out
}

function expectAllReplay(m: Model): { check: string; solve: string; attack: string } {
  const c = engine.check(m)
  for (const q of c.requirements) {
    if (!q.trace) continue
    const r = engine.replay(m, toSchedule(q.trace.steps), q.id)
    expect(r.status, `${m.id} check ${q.id}`).toBe('REPRODUCED')
    expect(r.steps, `${m.id} check ${q.id} steps (CR-012)`).toEqual(q.trace.steps)
  }
  const s = engine.solve(m, 'a')
  const free = clone(m)
  for (const d of free.decisions) if (d.actor === 'a') delete d.policy
  for (const t of proofTraces(s.proof)) expect(engine.replay(free, toSchedule(t.steps), t.requirement).status, `${m.id} proof`).toBe('REPRODUCED')
  let attack = ''
  if (c.verdict === 'HOLDS') {
    const a = engine.attack(m)
    const mutants = Object.fromEntries(buildMutants(m).map((x) => [x.id, x.model]))
    for (const at of a.attacks) if (at.trace) expect(engine.replay(mutants[at.id]!, toSchedule(at.trace.steps), at.trace.requirement).status, `${m.id} ${at.id}`).toBe('REPRODUCED')
    attack = JSON.stringify(withoutMs(a))
  }
  return { check: JSON.stringify(withoutMs(c)), solve: JSON.stringify(withoutMs(s)), attack }
}

describe('every returned trace replays as REPRODUCED', () => {
  it('on the worked example and the trap', () => {
    for (const m of [paymentV0, paymentV1, paymentV1Adopted, paymentV2, paymentV2Adopted]) {
      expectAllReplay(JSON.parse(JSON.stringify(m).replaceAll('"client"', '"a"')) as Model)
    }
    for (const m of [trapModel(0), trapModel(1)]) expectAllReplay(JSON.parse(JSON.stringify(m).replaceAll('"guesser"', '"a"')) as Model)
  })

  it('on 60 generated models, with identical results on a second run', () => {
    let violated = 0
    let solved = 0
    let attacked = 0
    for (let seed = 1; seed <= 60; seed++) {
      const m = generate(seed)
      expect(engine.validate(m).filter((d) => d.severity === 'error'), m.id).toEqual([])
      const first = expectAllReplay(m)
      expect(expectAllReplay(m), m.id).toEqual(first)
      if (first.check.includes('"VIOLATED"')) violated++
      if (first.solve.includes('"NO_STRATEGY"') || first.solve.includes('"STRATEGY_EXISTS"')) solved++
      if (first.attack) attacked++
    }
    // The generator must exercise every operation, not only trivial paths.
    expect(violated).toBeGreaterThan(10)
    expect(solved).toBeGreaterThan(10)
    expect(attacked).toBeGreaterThan(2)
  })
})

/** A variant with two deciders: b may also skip a request (open, or with an adopted rule). */
function generateTwo(seed: number): Model {
  const m = generate(seed + 1000)
  m.id = `gen2-${seed}`
  const r = rng(seed * 7 + 3)
  const serve = m.transitions.find((t) => t.id === 'serve')!
  m.transitions.push(trans('skip', 'b', { on: 'receive', message: 'm' }, serve.guard, [{ send: 'r' }]))
  m.decisions.push(decision('onM', 'b', ['serve', 'skip'], r() < 0.3 ? { policy: { kind: 'rules', rules: [{ when: eq(v('y'), lit(0)), choose: 'serve' }] } } : {}))
  return m
}

/** Checks a solve result as a certificate (contract 5.3): adopted strategies hold, proofs check out. */
function certify(m: Model, actor: string): string {
  const s = engine.solve(m, actor)
  const label = `${m.id} solve(${actor})`
  if (s.verdict === 'STRATEGY_EXISTS') {
    for (const kind of ['table', 'rules'] as const) {
      const adopted = clone(m)
      for (const d of adopted.decisions) {
        if (d.actor !== actor) continue
        const list = s.policies![d.id]!
        d.policy = (list.find((p) => p.kind === kind) ?? list[0]) as Policy
      }
      const c = engine.check(adopted)
      expect(c.verdict, `${label} adopted ${kind}`).toBe('HOLDS')
      expect(c.diagnostics.map((d) => d.code), `${label} adopted ${kind}`).not.toContain('POLICY_GAP')
    }
  }
  if (s.verdict === 'NO_STRATEGY') {
    const free = clone(m)
    for (const d of free.decisions) if (d.actor === actor) delete d.policy
    const mine = new Set(m.decisions.filter((d) => d.actor === actor).map((d) => d.id))
    const proof = (p: Proof, parentOption?: string): void => {
      if (p.kind === 'unavoidable') {
        expect(p.trace.steps.some((st) => st.decision !== undefined && mine.has(st.decision)), `${label} unavoidable without the actor`).toBe(false)
        expect(engine.replay(free, toSchedule(p.trace.steps), p.trace.requirement).status, label).toBe('REPRODUCED')
        return
      }
      for (const o of p.options) {
        const h: Execution = o.history
        expect(observationOf(m, actor, h), `${label} indistinguishable`).toEqual(p.observation)
        const rh = engine.replay(free, toSchedule(h.steps), m.requirements[0]!.id)
        expect(rh.status, `${label} history replays`).not.toBe('DIVERGED')
        expect(rh.final, label).toEqual(h.final)
        if (parentOption) expect(h.steps.some((st) => st.transition === parentOption && st.decision !== undefined), `${label} passes the parent option`).toBe(true)
        if (o.outcome.kind === 'violation') {
          const t = o.outcome.trace
          expect(t.steps.slice(0, h.steps.length), `${label} trace extends the history`).toEqual(h.steps)
          expect(t.steps[h.steps.length]!.transition, `${label} by the option`).toBe(o.option)
          expect(t.steps[h.steps.length]!.decision, label).toBe(p.decision)
          expect(engine.replay(free, toSchedule(t.steps), t.requirement).status, label).toBe('REPRODUCED')
        } else proof(o.outcome.proof, o.option)
      }
    }
    proof(s.proof!)
  }
  return s.verdict
}

describe('every solve result is a certificate', () => {
  it('on the worked example, the trap, and 60 + 60 generated models (one and two deciders)', () => {
    const verdicts: Record<string, number> = {}
    const count = (v: string) => (verdicts[v] = (verdicts[v] ?? 0) + 1)
    for (const m of [paymentV0, paymentV1, paymentV2]) count(certify(m, 'client'))
    for (const m of [trapModel(0), trapModel(1)]) count(certify(m, 'guesser'))
    for (let seed = 1; seed <= 60; seed++) count(certify(generate(seed), 'a'))
    for (let seed = 1; seed <= 60; seed++) {
      const m = generateTwo(seed)
      expect(engine.validate(m).filter((d) => d.severity === 'error'), m.id).toEqual([])
      count(certify(m, 'a'))
      count(certify(m, 'b'))
    }
    expect(verdicts.STRATEGY_EXISTS).toBeGreaterThan(20)
    expect(verdicts.NO_STRATEGY).toBeGreaterThan(20)
  })
})
