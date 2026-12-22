import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { AttackResult, CheckResult, SolveResult } from '../../src/contract'
import { comparable, runKillTest } from './killtest1'

function fixture<T>(name: string): T {
  const path = new URL(`../../fixtures/results/${name}.json`, import.meta.url)
  return JSON.parse(readFileSync(path, 'utf8')).result
}

describe('kill test 1 comparisons', () => {
  it('matches requirements by id and compares status, shortest length and ordered kinds', () => {
    const check = fixture<CheckResult>('check-v0-violated')
    const expected = comparable(check)
    check.requirements.reverse()
    const q = check.requirements[0]!
    const steps = q.trace!.steps
    steps[0]!.text = 'different caption'
    steps[0]!.cards = []
    expect(comparable(check)).toEqual(expected)
    steps.reverse()
    expect(comparable(check)).not.toEqual(expected)
    steps.reverse().pop()
    expect(comparable(check)).not.toEqual(expected)
    q.status = 'UNKNOWN'
    expect(comparable(check)).not.toEqual(expected)
  })

  it('matches choices by the full information set, independently of row order', () => {
    const solve = fixture<SolveResult>('solve-v2-strategy')
    const expected = comparable(solve)
    const [a, b] = solve.strategy!.reverse()
    expect(comparable(solve)).toEqual(expected)
    a!.choose = b!.choose
    expect(comparable(solve)).not.toEqual(expected)
    const changed = comparable(solve)
    a!.observation = []
    expect(comparable(solve)).not.toEqual(changed)
    solve.strategy!.pop()
    expect(comparable(solve)).not.toEqual(changed)
  })

  it('compares attack order, ids, individual verdicts, smallest and overall verdict', () => {
    const attack = fixture<AttackResult>('attack-v1-broken')
    const expected = comparable(attack)
    attack.attacks.reverse()
    expect(comparable(attack)).not.toEqual(expected)
    attack.attacks.reverse()
    expect(comparable({ ...attack, smallest: 'other' })).not.toEqual(expected)
    expect(comparable({ ...attack, verdict: 'SURVIVED' })).not.toEqual(expected)
    const mutant = attack.attacks[0]!
    mutant.id += '-other'
    expect(comparable(attack)).not.toEqual(expected)
    const changed = comparable(attack)
    mutant.verdict = 'UNKNOWN'
    expect(comparable(attack)).not.toEqual(changed)
  })
})

it('compares every eligible operation on 100 seed 1 models with no unclassified disagreements', () => {
  const run = runKillTest(1, 100)
  for (const counts of [run.oracle, run.engine]) {
    const total = (row: Record<string, number>) => Object.values(row).reduce((a, b) => a + b, 0)
    expect(total(counts.check)).toBe(100)
    expect(total(counts.solve)).toBe(50)
    expect(total(counts.attack)).toBe(counts.check.HOLDS)
    expect(total(counts.attack)).toBeGreaterThan(0)
  }
  expect(run.disagreements.map(d => d.file)).toEqual([])
}, 120_000)
