import { expect, it } from 'vitest'
import { attack, check } from '../../oracle'
import { generate1b } from '../../oracle/generate1b'
import { generate1c } from '../../oracle/generate1c'
import { inspect } from '../../oracle/validation'
import { digest } from '../../oracle/values'
import { DEFAULT_LIMITS } from '../../src/contract'
import { boundaryError, compareAnswers, limitChange } from './killtest1c'

it('reproduces the large corpus and rejects only the budget 3 controls', () => {
  const samples = generate1c(1)
  expect(digest(samples)).toBe(digest(generate1c(1)))
  expect(digest(samples.map(s => s.model.transitions))).not.toBe(
    digest(generate1c(2).map(s => s.model.transitions)))
  expect(new Set(samples.map(s => s.model.id)).size).toBe(samples.length)
  expect(new Set(samples.map(s => s.model.actors.length))).toEqual(new Set([3, 4]))
  expect(new Set(samples.map(s => s.kind))).toEqual(
    new Set(['delivery', 'below', 'above', 'range-error class', 'budget 3']))
  for (const { kind, model } of samples) {
    expect(model.messages.length).toBeGreaterThanOrEqual(3)
    expect(model.timers.length).toBeGreaterThanOrEqual(2)
    expect(model.faults.budget).toBe(kind === 'budget 3' ? 3 : 2)
    expect(inspect(model).some(d => d.severity === 'error'), model.id).toBe(kind === 'budget 3')
  }
})

it('rejects a browser verdict or the wrong limit code on the first excess node', () => {
  const result = check(generate1c(1)[0]!.model, { maxStates: 1 })
  const n = DEFAULT_LIMITS.browser.maxStates
  result.stats.states = n
  const full = structuredClone(result)
  full.stats.states++
  full.verdict = 'VIOLATED'
  delete full.unknown
  expect(boundaryError('above', full, result)).toBeUndefined()
  expect(limitChange(result, full)).toBe('resolved')
  result.unknown!.code = 'TIME_LIMIT'
  expect(boundaryError('above', full, result)).toBeDefined()
  result.verdict = 'HOLDS'
  expect(boundaryError('above', full, result)).toBeDefined()
  expect(limitChange(result, full)).toBe('different')
  expect(boundaryError('below', full, result)).toBeDefined()
})

it('detects extra successors even when both runs report the same RANGE_ERROR', () => {
  const m = generate1c(1).find(s => s.kind === 'range-error class')!.model
  m.requirements[0]!.predicate = { op: 'gt', args: [
    { op: 'add', args: [{ lit: Number.MAX_SAFE_INTEGER }, { lit: 1 }] }, { lit: 0 },
  ] }
  const stopped = check(m)
  const expanded = structuredClone(stopped)
  expanded.stats.states++
  expect(compareAnswers(stopped, expanded)).toBe('counts')
  expanded.requirements[1]!.status = 'HOLDS'
  expect(compareAnswers(stopped, expanded)).toBe('answer')
})

it('keeps completed mutant answers when a partial attack resolves', () => {
  const full = attack(generate1b(1, 2)[1]!.model)
  expect(full.verdict).toBe('SURVIVED')
  const partial = structuredClone(full)
  partial.verdict = 'UNKNOWN'
  partial.unknown = { code: 'TIME_LIMIT', detail: 'Timed out' }
  partial.attacks[0]!.verdict = 'UNKNOWN'
  expect(limitChange(partial, full)).toBe('resolved')
  partial.attacks[1]!.verdict = 'VIOLATED'
  expect(limitChange(partial, full)).toBe('different')
})
