import { describe, expect, it } from 'vitest'
import type { Model, Proof, SolveResult } from '../../src/contract'
import { attack, check, solve } from '../../oracle'
import { generate } from '../../oracle/generate'
import { generate1b } from '../../oracle/generate1b'
import { trap } from '../../oracle/models/trap'
import { digest } from '../../oracle/values'
import { comparable1b, hasUnknown, missingCoverage, runKillTest1b } from './killtest1b'
import { verifySolution } from './verifySolution'

type Dilemma = Extract<Proof, { kind: 'dilemma' }>

function dilemma(m: Model, actor: string) {
  const result = solve(m, actor)
  expect(result.proof?.kind).toBe('dilemma')
  return { result, proof: result.proof as Dilemma }
}

describe('independent solve checks', () => {
  it('replays every branch without following the solved actor’s stored policy', () => {
    const { result, proof } = dilemma(trap, 'a')
    expect(verifySolution(trap, result)).toMatchObject({ histories: 2, traces: 2, dilemmas: 1 })
    const branch = proof.options[0]!
    branch.history.final.now++
    expect(() => verifySolution(trap, result)).toThrow(/final/)
    branch.history.final.now--
    branch.history.steps[0]!.transition = 'missing'
    expect(() => verifySolution(trap, result)).toThrow(/step/)
  })

  it('checks the whole information set and one witness per enabled option', () => {
    const { result, proof } = dilemma(trap, 'a')
    proof.observation[0]!.transition = 'fiction'
    expect(() => verifySolution(trap, result)).toThrow(/information set/)
    const other = dilemma(trap, 'a')
    other.proof.options.pop()
    expect(() => verifySolution(trap, other.result)).toThrow(/enabled options/)
  })

  it('rejects real executions paired with the wrong option, history or requirement', () => {
    const { result, proof } = dilemma(trap, 'a')
    const [a, b] = proof.options
    if (a!.outcome.kind !== 'violation' || b!.outcome.kind !== 'violation') throw Error('Expected direct losses')
    a!.outcome.trace.requirement = 'other'
    expect(() => verifySolution(trap, result)).toThrow(/violat/)
    a!.outcome.trace = b!.outcome.trace
    expect(() => verifySolution(trap, result)).toThrow(/history/)
    a!.history = b!.history
    expect(() => verifySolution(trap, result)).toThrow(/option/)
    const fake: SolveResult = { ...result, proof: { kind: 'unavoidable', trace: b!.outcome.trace } }
    expect(() => verifySolution(trap, fake)).toThrow(/decision/)
  })

  it('checks the parent choice on every path into a later dilemma', () => {
    const { model } = generate1b(1, 1)[0]!
    const { result, proof } = dilemma(model, 'sink')
    expect(verifySolution(model, result)).toMatchObject({ later: 2, dilemmas: 3, histories: 6, traces: 4 })
    proof.options[0]!.outcome = proof.options[1]!.outcome
    expect(() => verifySolution(model, result)).toThrow(/parent/)
  })

  it('requires the engine table even if open choices would also hold', () => {
    const m = structuredClone(trap)
    m.requirements[0]!.predicate = { lit: true }
    const result = solve(m, 'a')
    expect(result.verdict).toBe('STRATEGY_EXISTS')
    verifySolution(m, result)
    const policies = result.policies!.guess!
    const table = policies.find(p => p.kind === 'table')!
    table.entries.pop()
    expect(() => verifySolution(m, result)).toThrow(/POLICY_GAP/)
    result.policies!.guess = policies.filter(p => p.kind !== 'table')
    expect(() => verifySolution(m, result)).toThrow(/table/)
  })

  it('rejects a complete policy that chooses a losing option', () => {
    const m = structuredClone(trap)
    m.params[0]!.value = 0
    const result = solve(m, 'a')
    verifySolution(m, result)
    const entry = result.policies!.guess!.find(p => p.kind === 'table')!.entries[0]!
    entry.choose = entry.choose === 'guessZero' ? 'guessOne' : 'guessZero'
    expect(() => verifySolution(m, result)).toThrow(/oracle check/)
  })
})

it('keeps the original kill test 1 models for seeds 1 through 5 and generates 1b reproducibly', () => {
  expect(digest(generate(1, 100))).toBe('fcacf72c53eb0bd23865d4875ac6768e20aee856fa59b09f4e89db108cc34121')
  expect(digest([1, 2, 3, 4, 5].map(seed => generate(seed, 200)))).toBe(
    'e46a6554416839316541e8d1d2fd14e4cbe6251778be535149bcdb748254ec35')
  const cases = generate1b(1, 100)
  expect(cases).toEqual(generate1b(1, 100))
  expect(cases[0]).not.toEqual(generate1b(2, 1)[0])
})

it('compares the code and the retained violations even when the overall verdict is VIOLATED', () => {
  const m = structuredClone(trap)
  m.actors[0]!.status = 'draft'
  m.requirements.push({ ...m.requirements[0]!, id: 'always', predicate: { lit: true } })
  const mixed = check(m)
  expect(mixed.requirements.map(q => q.status)).toEqual(['VIOLATED', 'UNKNOWN'])
  expect(mixed.unknown?.code).toBe('DRAFT_CARDS')
  expect(hasUnknown(mixed)).toBe(true)
  const expected = comparable1b(mixed)
  mixed.unknown!.code = 'STATE_LIMIT'
  expect(comparable1b(mixed)).not.toEqual(expected)
  mixed.unknown!.code = 'DRAFT_CARDS'
  mixed.requirements[0]!.status = 'UNKNOWN'
  expect(comparable1b(mixed)).not.toEqual(expected)
})

it('compares the unknown codes for invalid checks, unsupported and limited solves, and empty attacks', () => {
  const cases = generate1b(1, 20)
  const limited = cases[14]!
  const holding = cases[15]!.model
  const crashable = cases[16]!.model
  const invalid = cases[17]!.model
  expect(check(holding).verdict).toBe('HOLDS')
  expect(crashable.faults.crash).toContain('sink')
  expect(check(invalid).diagnostics.some(d => d.severity === 'error')).toBe(true)
  for (const [result, code] of [
    [check(invalid), 'INVALID_MODEL'],
    [solve(crashable, 'sink'), 'UNSUPPORTED_SOLVE'],
    [solve(limited.model, 'sink', limited.limits), 'INFORMATION_SET_LIMIT'],
    [attack(holding), 'NO_ATTACKS'],
  ] as const) {
    expect(comparable1b(result)).toMatchObject({ verdict: 'UNKNOWN', code })
  }
})

it('requires every targeted behavior on an incomplete run too', () => {
  const missing = missingCoverage(runKillTest1b(1, 0))
  expect(missing).toEqual(expect.arrayContaining(['recover', 'expire', 'idempotent', 'toggle', 'option']))
  for (const side of ['oracle', 'engine']) {
    for (const code of ['INVALID_MODEL', 'UNSUPPORTED_SOLVE', 'RANGE_ERROR', 'INFLIGHT_OVERFLOW', 'ZENO',
      'STATE_LIMIT', 'INFORMATION_SET_LIMIT', 'DRAFT_CARDS', 'NO_ATTACKS', 'SURVIVED']) {
      expect(missing.some(m => m.startsWith(side + ' ' + code))).toBe(true)
    }
  }
})

it('covers every required case and independently checks every conclusive engine solve', () => {
  const run = runKillTest1b(1, 100)
  expect(missingCoverage(run)).toEqual([])
  expect(run.oracle.attack.SURVIVED).toBeGreaterThanOrEqual(3)
  expect(run.engine.attack.SURVIVED).toBeGreaterThanOrEqual(3)
  expect(run.proofs.noStrategy).toBe(run.engine.solve.NO_STRATEGY)
  expect(run.proofs.strategies).toBe(run.engine.solve.STRATEGY_EXISTS)
  expect(run.proofs.later).toBeGreaterThan(0)
  expect(run.proofs.unavoidable).toBeGreaterThan(0)
  expect(run.proofs.failures).toBe(0)
  expect(run.disagreements.map(d => d.file)).toEqual([])
  expect(run.pending.map(d => d.file)).toEqual([])
}, 120_000)
