import { describe, expect, it } from 'vitest'
import { exprText } from '../src/lib/exprText'
import { makeLabeler } from '../src/lib/labels'
import { v0 } from './fixtures'

describe('exprText', () => {
  const L = makeLabeler(v0)
  it('reads a guard in the model labels', () => {
    const retry = v0.transitions.find((t) => t.id === 'retry')!
    expect(exprText(retry.guard, L)).toBe('Order phase is waiting and Requests sent is less than 2')
  })
  it('reads a requirement', () => {
    expect(exprText(v0.requirements[0]!.predicate, L)).toBe('Charges made is at most 1')
  })
  it('reads literals, the clock and arithmetic', () => {
    expect(exprText({ op: 'ge', args: [{ op: 'sub', args: [{ now: true }, { var: 'attempts' }] }, { param: 'retryTimeout' }] }, L)).toBe('the clock minus Requests sent is at least Retry timeout (ticks)')
    expect(exprText({ lit: true }, L)).toBe('always')
  })
})
