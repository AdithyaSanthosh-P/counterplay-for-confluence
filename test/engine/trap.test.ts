/** The history-merging trap (contract section 9): VIOLATED, NO_STRATEGY, BROKEN. */
import { describe, expect, it } from 'vitest'
import { createEngine, toSchedule } from '../../src/engine'
import { trapModel, withPolicy } from './trap'

const engine = createEngine({ clock: () => 0 })
const easy = trapModel(0)
const hard = trapModel(1)

describe('history-merging trap', () => {
  it('both variants are valid with no diagnostics', () => {
    expect(engine.validate(easy)).toEqual([])
    expect(engine.validate(hard)).toEqual([])
  })

  it('easy: the guesser has a strategy that depends on what it saw, so there is a table policy and no rules policy', () => {
    const r = engine.solve(easy, 'guesser')
    expect(r.verdict).toBe('STRATEGY_EXISTS')
    expect(r.strategy!.map((e) => [e.observation[0]!.before.phase, e.choose])).toEqual([
      ['y', 'guess1'],
      ['x', 'guess0'],
    ])
    expect(r.policies!.guessBit!.map((p) => p.kind)).toEqual(['table'])
  })

  const table = () => engine.solve(easy, 'guesser').policies!.guessBit![0]!

  it('check: easy with the table policy HOLDS; hard with the same policy is VIOLATED (a merging engine says HOLDS)', () => {
    expect(engine.check(withPolicy(easy, 'guessBit', table())).verdict).toBe('HOLDS')
    const r = engine.check(withPolicy(hard, 'guessBit', table()))
    expect(r.verdict).toBe('VIOLATED')
    const t = r.requirements[0]!.trace!
    expect(t.steps.map((s) => s.transition)).toEqual(['setX1', 'look', 'guess0'])
    expect(engine.replay(withPolicy(hard, 'guessBit', table()), toSchedule(t.steps), 'rightGuess').status).toBe('REPRODUCED')
  })

  it('solve: hard is NO_STRATEGY (a merging engine says STRATEGY_EXISTS), with two indistinguishable histories', () => {
    const r = engine.solve(hard, 'guesser')
    expect(r.verdict).toBe('NO_STRATEGY')
    const p = r.proof!
    if (p.kind !== 'dilemma') throw new Error('expected a dilemma')
    expect(p.decision).toBe('guessBit')
    expect(p.observation.map((e) => [e.transition, e.before.phase])).toEqual([['look', 'x']])
    expect(p.options.map((o) => [o.option, o.history.steps[0]!.transition])).toEqual([
      ['guess0', 'setX1'],
      ['guess1', 'setX0'],
    ])
  })

  it('attack: easy with the table policy is BROKEN by the third combination (a merging engine says SURVIVED)', () => {
    const r = engine.attack(withPolicy(easy, 'guessBit', table()))
    expect(r.verdict).toBe('BROKEN')
    expect(r.smallest).toBe('param:hard=1')
    expect(r.attacks.filter((a) => a.verdict === 'VIOLATED').map((a) => a.id)).toEqual(['param:hard=1'])
  })
})
