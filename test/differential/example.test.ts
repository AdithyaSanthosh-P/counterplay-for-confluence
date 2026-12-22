import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { AttackResult, CheckResult, Model, SolveResult, Trace } from '../../src/contract'
import { attack, check, replay, solve, validate } from '../../oracle'
import { trap } from '../../oracle/models/trap'

function fixture<T>(path: string): T {
  return JSON.parse(readFileSync(new URL(`../../fixtures/${path}.json`, import.meta.url), 'utf8'))
}

const payment = (version: string) => fixture<Model>(`models/payment-retry-${version}`)
const expected = <T>(file: string) => fixture<{ result: T }>(`results/${file}`).result

function steps(trace: Trace) {
  return trace.steps.map(({ text, cards, ...step }) => step)
}

describe('contract §9, payment retry', () => {
  it('v0 check finds the exact 8 and 11 step executions, both replayable', () => {
    const model = payment('v0')
    const result = check(model)
    expect(result.verdict).toBe('VIOLATED')
    expect(result.diagnostics.filter(d => d.code === 'OPEN_DECISION')).toMatchObject([
      { severity: 'info', cards: ['onTimeout'] },
    ])
    const reference = expected<CheckResult>('check-v0-violated')
    expect(result.requirements.map(q => [q.id, q.status, q.trace?.steps.length])).toEqual([
      ['oneCharge', 'VIOLATED', 8], ['paid', 'VIOLATED', 11],
    ])
    result.requirements.forEach(({ id, trace }, i) => {
      const want = reference.requirements[i]!.trace!
      expect(steps(trace!)).toEqual(steps(want))
      expect(trace!.final).toEqual(want.final)
      expect(replay(model, want.steps, id)).toEqual({ status: 'REPRODUCED', final: want.final })
    })
  })

  it('v0 solve proves a dilemma at clock 3 after seeing only start', () => {
    const s = solve(payment('v0'), 'client')
    expect(s.verdict).toBe('NO_STRATEGY')
    const p = s.proof
    if (p?.kind !== 'dilemma') throw new Error('expected a dilemma')
    expect(p.decision).toBe('onTimeout')
    expect(p.trigger).toEqual({ at: 3, via: 'timeout', timer: 'payTimer' })
    expect(p.observation).toMatchObject([{ transition: 'start', at: 0 }])
    expect(p.before).toEqual({ phase: 'waiting', attempts: 1 })
    expect(p.options.map(({ option, history, outcome }) => {
      if (outcome.kind !== 'violation') throw new Error('expected a direct violation')
      expect(outcome.trace.steps.slice(0, history.steps.length)).toEqual(history.steps)
      return [option, history.steps.find(s => s.kind === 'lose')?.message?.type,
        outcome.trace.requirement, outcome.trace.steps.length]
    })).toEqual([['retry', 'ok', 'oneCharge', 8], ['stop', 'pay', 'paid', 11]])
  })

  it.each(['v1', 'v2'])('%s solve matches the fixture and both kinds of adopted policy hold', version => {
    const model = payment(version)
    const s = solve(model, 'client')
    expect(s.verdict).toBe('STRATEGY_EXISTS')
    expect(s.strategy).toEqual(expected<SolveResult>(`solve-${version}-strategy`).strategy)
    expect(s.strategy!.map(e => [e.before.charges, e.choose])).toEqual(version === 'v1'
      ? [[undefined, 'retry']] : [[0, 'retry'], [1, 'stop']])
    const adopted = payment(`${version}-adopted`)
    const policies = s.policies!.onTimeout!
    expect(policies[1]).toEqual(adopted.decisions[0]!.policy)
    expect(policies[0]?.kind).toBe('table')
    model.decisions[0]!.policy = policies[0]!
    for (const design of [adopted, model]) {
      const result = check(design)
      expect(result.verdict).toBe('HOLDS')
      expect(result.requirements.map(q => q.status)).toEqual(['HOLDS', 'HOLDS'])
      expect(result.diagnostics.some(d => d.code === 'POLICY_GAP')).toBe(false)
    }
  })

  it('attacks adopted v1 in declaration order, with exactly two breaking mutants', () => {
    const model = payment('v1-adopted')
    const r = attack(model)
    expect(model).toEqual(payment('v1-adopted'))
    expect(r.verdict).toBe('BROKEN')
    expect(r.smallest).toBe('param:keyRetention=2')
    const reference = expected<AttackResult>('attack-v1-broken')
    const summarize = (r: AttackResult) => r.attacks.map(({ id, change, verdict, trace }) => ({
      id, change, verdict, requirement: trace?.requirement, steps: trace && steps(trace),
    }))
    expect(summarize(r)).toEqual(summarize(reference))
    expect(r.attacks.map(a => a.trace?.steps.length ?? 0)).toEqual([9, 0, 0, 0, 0, 0, 0, 0, 0, 13])
    expect(r.attacks.filter(a => a.verdict === 'HOLDS')).toHaveLength(8)
  })
})

describe('contract §9, history-merging trap', () => {
  // A state-only search keeps blue/0 and red/1 first. Its table guesses 0 after
  // seeing blue and 1 after red. It discards blue/1 after A overwrites phase.
  it('retains the blue/1 history even though ready/1 was reached already', () => {
    expect(validate(trap).filter(d => d.severity === 'error')).toEqual([])
    const result = check(trap)
    expect(result.verdict).toBe('VIOLATED')
    expect(result.diagnostics.some(d => d.code === 'POLICY_GAP')).toBe(false)
    const trace = result.requirements[0]!.trace!
    expect(trace.steps.map(s => s.transition)).toEqual(['blueOne', 'read', 'guessZero'])
    expect(replay(trap, trace.steps, trace.requirement).status).toBe('REPRODUCED')
    const s = solve(trap, 'a')
    expect(s.verdict).toBe('NO_STRATEGY')
    expect(s.proof).toMatchObject({
      kind: 'dilemma', decision: 'guess', observation: [{ before: { phase: 'blue' } }],
      options: [{ history: { final: { vals: { bit: 1 } } } }, { history: { final: { vals: { bit: 0 } } } }],
    })
    const attacked = attack(trap)
    expect(attacked.verdict).toBe('BROKEN')
    expect(attacked.attacks.find(a => a.id === attacked.smallest)?.trace?.steps).toEqual(trace.steps)
  })

  it('without the ambiguous colour, solve really does need that history table', () => {
    const m = structuredClone(trap)
    m.params[0]!.value = 0
    const s = solve(m, 'a')
    expect(s.verdict).toBe('STRATEGY_EXISTS')
    expect(s.policies!.guess).toEqual([trap.decisions[0]!.policy])
    expect(check(m).verdict).toBe('HOLDS')
    const attacked = attack(m)
    expect(attacked).toMatchObject({ verdict: 'BROKEN', smallest: 'param:ambiguity=1' })
    // A pause must not break the baseline by introducing a clock-1 table gap.
    expect(attacked.attacks.filter(a => a.verdict !== 'HOLDS').map(a => a.id)).toEqual(['param:ambiguity=1'])
  })
})
