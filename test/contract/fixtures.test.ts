import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import schema from '../../src/contract/model.schema.json'
import type { AttackResult, CheckResult, Execution, Model, SolveResult, Value } from '../../src/contract'
import { modelFixtures } from '../../fixtures/models/payment'
import { resultFixtures } from '../../fixtures/results'
import { renderFixtures } from '../../scripts/build-fixtures'
import { engine } from '../../src/engine'

const validate = new Ajv2020({ allErrors: true }).compile(schema)
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const v0 = (): Model => clone(modelFixtures['payment-retry-v0'] as Model)

function ids(model: Model) {
  const pick = (xs: { id: string }[]) => new Set(xs.map((x) => x.id))
  const sets = {
    actors: pick(model.actors),
    vars: pick(model.vars),
    messages: pick(model.messages),
    timers: pick(model.timers),
    transitions: pick(model.transitions),
    decisions: pick(model.decisions),
    requirements: pick(model.requirements),
    params: pick(model.params),
  }
  const all = new Set<string>(Object.values(sets).flatMap((s) => [...s]))
  return { ...sets, all }
}

/** Every object that looks like an execution (steps + final), anywhere inside a result. */
function executions(node: unknown, out: Execution[] = []): Execution[] {
  if (Array.isArray(node)) node.forEach((n) => executions(n, out))
  else if (node && typeof node === 'object') {
    const o = node as Record<string, unknown>
    if (Array.isArray(o.steps) && o.final && typeof o.final === 'object') out.push(o as unknown as Execution)
    Object.values(o).forEach((n) => executions(n, out))
  }
  return out
}

const FAULTS = new Set(['lose', 'duplicate', 'crash', 'pause'])

function expectConsistent(model: Model, ex: Execution) {
  const known = ids(model)
  const vals: Record<string, Value> = Object.fromEntries(model.vars.map((v) => [v.id, v.init]))
  let clock = 0
  let faults = 0
  ex.steps.forEach((s, i) => {
    expect(s.i, 'step index').toBe(i)
    expect(s.at, `clock before step ${i}`).toBe(clock)
    if (s.actor) expect(known.actors.has(s.actor), `actor ${s.actor}`).toBe(true)
    if (s.transition) expect(known.transitions.has(s.transition), `transition ${s.transition}`).toBe(true)
    if (s.decision) expect(known.decisions.has(s.decision), `decision ${s.decision}`).toBe(true)
    if (s.timer) expect(known.timers.has(s.timer), `timer ${s.timer}`).toBe(true)
    if (s.message) expect(known.messages.has(s.message.type), `message ${s.message.type}`).toBe(true)
    for (const m of s.sent) expect(known.messages.has(m.type), `sent ${m.type}`).toBe(true)
    for (const c of s.cards) expect(known.all.has(c), `card ${c}`).toBe(true)
    for (const w of s.set) {
      expect(vals[w.var], `value of ${w.var} before step ${i}`).toBe(w.from)
      vals[w.var] = w.to
    }
    expect(s.text.length, `caption of step ${i}`).toBeGreaterThan(0)
    if (s.kind === 'tick') clock += 1
    if (FAULTS.has(s.kind)) faults += 1
  })
  expect(ex.final.now, 'final clock').toBe(clock)
  expect(ex.final.now).toBeLessThanOrEqual(model.horizon)
  expect(ex.final.vals, 'final values').toEqual(vals)
  expect(ex.final.faultsUsed, 'faults used').toBe(faults)
  expect(ex.final.faultsUsed).toBeLessThanOrEqual(model.faults.budget)
}

describe('model schema', () => {
  it.each(Object.keys(modelFixtures))('accepts the fixture model %s', (name) => {
    const ok = validate(modelFixtures[name])
    expect(validate.errors ?? []).toEqual([])
    expect(ok).toBe(true)
  })

  it('rejects a horizon above 12', () => {
    const m = v0()
    m.horizon = 13
    expect(validate(m)).toBe(false)
  })

  it('rejects a fifth actor', () => {
    const m = v0()
    for (const id of ['a3', 'a4', 'a5']) m.actors.push({ id, label: id, status: 'confirmed' })
    expect(validate(m)).toBe(false)
  })

  it('rejects an unknown trigger kind', () => {
    const m = v0() as unknown as { transitions: { trigger: unknown }[] }
    m.transitions[0]!.trigger = { on: 'sometimes' }
    expect(validate(m)).toBe(false)
  })

  it('rejects a property the contract does not define', () => {
    const m = v0() as unknown as { vars: Record<string, unknown>[] }
    m.vars[0]!.colour = 'red'
    expect(validate(m)).toBe(false)
  })

  // The schema enforces only the bounds the contract states. These shapes are legal.
  it('accepts an `and` with 17 arguments (a rules policy over many readable vars)', () => {
    const m = v0()
    const test = { op: 'eq' as const, args: [{ var: 'charges' }, { lit: 0 }] as [{ var: string }, { lit: number }] }
    m.requirements[0]!.predicate = { op: 'and', args: Array.from({ length: 17 }, () => test) }
    expect(validate(m)).toBe(true)
  })

  it('accepts 17 params, 13 effects in one transition and 65 policy rules', () => {
    const m = v0()
    for (let k = 0; k < 16; k++) m.params.push({ id: `extra${k}`, label: `extra ${k}`, status: 'confirmed', value: k })
    m.transitions[0]!.effects = Array.from({ length: 13 }, () => ({ cancelTimer: 'payTimer' }))
    m.decisions[0]!.policy = { kind: 'rules', rules: Array.from({ length: 65 }, () => ({ when: { lit: true }, choose: 'retry' })) }
    expect(validate.errors ?? []).toBeDefined()
    expect(validate(m)).toBe(true)
  })

  it('rejects a fault budget of 3, a pause of 5 ticks and a one-member enum', () => {
    const a = v0()
    a.faults.budget = 3
    expect(validate(a)).toBe(false)
    const b = v0()
    b.faults.pause = [{ actor: 'client', maxTicks: 5 }]
    expect(validate(b)).toBe(false)
    const c = v0()
    c.vars[0]!.type = { kind: 'enum', values: ['only'] }
    expect(validate(c)).toBe(false)
  })

  it('rejects an expression with a misspelt operator', () => {
    const m = v0() as unknown as { requirements: { predicate: unknown }[] }
    m.requirements[0]!.predicate = { op: 'lte', args: [{ var: 'charges' }, { lit: 1 }] }
    expect(validate(m)).toBe(false)
  })
})

describe('result fixtures', () => {
  it.each(Object.keys(resultFixtures))('%s has the result envelope', (name) => {
    const { result } = resultFixtures[name]!
    expect(result.schema).toBe('counterplay.result/1')
    expect(result.modelHash).toMatch(/^[0-9a-f]{64}$/)
    expect(['check', 'solve', 'attack']).toContain(result.op)
  })

  it.each(Object.keys(resultFixtures))('%s: every execution is internally consistent', (name) => {
    const { model, result, mutants } = resultFixtures[name]!
    if (result.op === 'attack') {
      // Each attack's trace ran on its own mutant of the model.
      for (const a of result.attacks) if (a.trace) expectConsistent(mutants?.[a.id] ?? model, a.trace)
    } else {
      for (const ex of executions(result)) expectConsistent(model, ex)
    }
  })

  it.each(Object.keys(resultFixtures))('%s never pairs a passing verdict with an unknown reason', (name) => {
    const { result } = resultFixtures[name]!
    // CR-005: `unknown` may accompany VIOLATED (draft cards, incomplete exploration), never a passing verdict.
    if (result.unknown) expect(['HOLDS', 'STRATEGY_EXISTS', 'NO_STRATEGY', 'SURVIVED']).not.toContain(result.verdict)
    if (result.verdict === 'UNKNOWN') expect(result.unknown).toBeDefined()
  })
})

describe('worked example of engine-contract.md section 9', () => {
  const kinds = (ex: Execution) => ex.steps.map((s) => s.kind)

  it('v0 check: oneCharge is violated in 8 steps and paid in 11', () => {
    const r = resultFixtures['check-v0-violated']!.result as CheckResult
    expect(r.verdict).toBe('VIOLATED')
    const one = r.requirements.find((q) => q.id === 'oneCharge')!
    const paid = r.requirements.find((q) => q.id === 'paid')!
    expect(kinds(one.trace!)).toEqual(['act', 'deliver', 'lose', 'tick', 'tick', 'tick', 'timeout', 'deliver'])
    expect(kinds(paid.trace!)).toEqual(['act', 'lose', 'tick', 'tick', 'tick', 'timeout', 'tick', 'tick', 'tick', 'tick', 'tick'])
    expect(one.trace!.steps[6]!.transition).toBe('retry')
    expect(paid.trace!.steps[5]!.transition).toBe('stop')
  })

  it('v0 solve: no strategy, one dilemma with two indistinguishable histories', () => {
    const r = resultFixtures['solve-v0-no-strategy']!.result as SolveResult
    expect(r.verdict).toBe('NO_STRATEGY')
    const p = r.proof!
    expect(p.kind).toBe('dilemma')
    if (p.kind !== 'dilemma') return
    expect(p.decision).toBe('onTimeout')
    expect(p.trigger.at).toBe(3)
    expect(p.options.map((o) => o.option)).toEqual(['retry', 'stop'])
    expect(p.options.map((o) => o.outcome.kind)).toEqual(['violation', 'violation'])
    const lost = p.options.map((o) => o.history.steps.find((s) => s.kind === 'lose')!.message!.type)
    expect(lost).toEqual(['ok', 'pay'])
  })

  it('v1 solve finds retry, and the adopted policy holds', () => {
    const s = resultFixtures['solve-v1-strategy']!.result as SolveResult
    expect(s.verdict).toBe('STRATEGY_EXISTS')
    expect(s.strategy!.map((e) => e.choose)).toEqual(['retry'])
    const c = resultFixtures['check-v1-holds']!.result as CheckResult
    expect(c.verdict).toBe('HOLDS')
    expect(c.requirements.every((q) => q.status === 'HOLDS')).toBe(true)
  })

  it('v1 attack: ten mutants, two violated, smallest is keyRetention = 2 in 9 steps', () => {
    const r = resultFixtures['attack-v1-broken']!.result as AttackResult
    expect(r.verdict).toBe('BROKEN')
    expect(r.attacks).toHaveLength(10)
    expect(r.attacks.filter((a) => a.verdict === 'VIOLATED').map((a) => a.change.kind)).toEqual(['param', 'budget'])
    const smallest = r.attacks.find((a) => a.id === r.smallest)!
    expect(smallest.change).toMatchObject({ kind: 'param', param: 'keyRetention', to: 2 })
    expect(kinds(smallest.trace!)).toEqual(['act', 'deliver', 'lose', 'tick', 'tick', 'env', 'tick', 'timeout', 'deliver'])
    const budget = r.attacks.find((a) => a.change.kind === 'budget')!
    expect(budget.trace!.steps).toHaveLength(13)
    expect(budget.trace!.requirement).toBe('paid')
  })

  it('v2 solve: stop when the charge is visible, retry when it is not', () => {
    const r = resultFixtures['solve-v2-strategy']!.result as SolveResult
    expect(r.verdict).toBe('STRATEGY_EXISTS')
    const byCharges = Object.fromEntries(r.strategy!.map((e) => [String(e.before.charges), e.choose]))
    expect(byCharges).toEqual({ '0': 'retry', '1': 'stop' })
  })
})

describe('fixtures follow the rules of contract section 5.7', () => {
  const label = (m: Model, id: string) =>
    [...m.actors, ...m.messages, ...m.timers, ...m.transitions].find((c) => c.id === id)!.label

  /** The caption rule, restated independently of the fixtures. */
  function caption(m: Model, s: Execution['steps'][number]): string {
    const who = s.actor ? label(m, s.actor) : ''
    switch (s.kind) {
      case 'act':
      case 'env':
        return `${who}: ${label(m, s.transition!)}`
      case 'timeout':
        return `${who}: ${label(m, s.timer!)} fires → ${label(m, s.transition!)}`
      case 'deliver':
        return `${who}: receives ${label(m, s.message!.type)} → ${label(m, s.transition!)}`
      case 'lose':
        return `${label(m, s.message!.type)} is lost`
      case 'tick':
        return `Clock: ${s.at} → ${s.at + 1}`
      default:
        throw new Error(`no fixture uses a ${s.kind} step yet`)
    }
  }

  it.each(Object.keys(resultFixtures))('%s: every caption is built from card labels by the rule', (name) => {
    const { model, result } = resultFixtures[name]!
    for (const ex of executions(result)) for (const s of ex.steps) expect(s.text).toBe(caption(model, s))
  })

  it('lists cards as: transition, decision, trigger, vars written, messages sent, timers set', () => {
    const attack = resultFixtures['attack-v1-broken']!.result as AttackResult
    const steps = attack.attacks[0]!.trace!.steps
    expect(steps[0]!.cards).toEqual(['start', 'phase', 'attempts', 'pay', 'payTimer'])
    expect(steps[1]!.cards).toEqual(['charge', 'pay', 'charges', 'seenAt', 'ok'])
    expect(steps[2]!.cards).toEqual(['ok'])
    expect(steps[5]!.cards).toEqual(['forget', 'seenAt'])
    expect(steps[7]!.cards).toEqual(['retry', 'onTimeout', 'payTimer', 'attempts', 'pay'])
  })

  it('keeps the attack list in the order of contract section 5.5', () => {
    const r = resultFixtures['attack-v1-broken']!.result as AttackResult
    expect(r.attacks.map((a) => a.id)).toEqual([
      'param:keyRetention=2',
      'maxDelay:pay=2',
      'maxDelay:ok=2',
      'duplicate:pay',
      'duplicate:ok',
      'crash:client',
      'crash:provider',
      'pause:client',
      'pause:provider',
      'budget=2',
    ])
  })

  it('shows the deciding actor only what it may read, and each history is a prefix of its outcome', () => {
    const r = resultFixtures['solve-v0-no-strategy']!.result as SolveResult
    const p = r.proof!
    if (p.kind !== 'dilemma') throw new Error('expected a dilemma')
    const readable = ['attempts', 'phase']
    expect(Object.keys(p.before).sort()).toEqual(readable)
    for (const e of p.observation) {
      expect(Object.keys(e.before).sort()).toEqual(readable)
      expect(Object.keys(e.after).sort()).toEqual(readable)
    }
    for (const o of p.options) {
      if (o.outcome.kind !== 'violation') continue
      expect(o.outcome.trace.steps.slice(0, o.history.steps.length)).toEqual(o.history.steps)
    }
  })

  it('reports for v1 and v2 the rules policies the adopted models carry', () => {
    const s1 = resultFixtures['solve-v1-strategy']!.result as SolveResult
    const s2 = resultFixtures['solve-v2-strategy']!.result as SolveResult
    expect(s1.policies!.onTimeout![1]).toEqual(modelFixtures['payment-retry-v1-adopted']!.decisions[0]!.policy)
    expect(s2.policies!.onTimeout![1]).toEqual(modelFixtures['payment-retry-v2-adopted']!.decisions[0]!.policy)
  })

  it('names in every trace a requirement the model has', () => {
    for (const { model, result } of Object.values(resultFixtures)) {
      const traces = executions(result).filter((e): e is Execution & { requirement: string } => 'requirement' in e)
      for (const t of traces) expect(model.requirements.map((q) => q.id)).toContain(t.requirement)
    }
  })
})

describe('result fixtures are engine output (T-001)', () => {
  it.each(Object.keys(resultFixtures))('%s equals what the engine returns, apart from ms', (name) => {
    const { model, result } = resultFixtures[name]!
    const live =
      result.op === 'check' ? engine.check(model, result.limits) : result.op === 'solve' ? engine.solve(model, result.actor, result.limits) : engine.attack(model, result.limits)
    expect({ ...live, stats: { ...live.stats, ms: 0 } }).toEqual(result)
  })
})

describe('generated JSON', () => {
  it('is up to date with the TypeScript fixtures (run npm run fixtures:build)', () => {
    for (const [path, content] of Object.entries(renderFixtures())) {
      const file = fileURLToPath(new URL(`../../${path}`, import.meta.url))
      expect(readFileSync(file, 'utf8'), path).toBe(content)
    }
  })
})
