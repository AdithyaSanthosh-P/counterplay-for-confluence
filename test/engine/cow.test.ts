/**
 * Successor states share the records they do not change (copy-on-write), so no step may ever write to the state it
 * starts from. Every state is deep-frozen before its steps are taken; a write would throw in strict mode.
 */
import { describe, expect, it } from 'vitest'
import type { Model, State } from '../../src/contract'
import { applyMove, compile, enumerate, initialState, stateKey } from '../../src/engine/semantics'
import { paymentV0, paymentV1Adopted } from '../../fixtures/models/payment'
import { seedDesigns } from '../../models'
import { opened } from './bench/cases'

function deepFreeze<T>(x: T): T {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) {
    Object.freeze(x)
    for (const v of Object.values(x)) deepFreeze(v)
  }
  return x
}

function walk(m: Model, limit = 3000): number {
  const ctx = compile(m)
  const seen = new Set<string>()
  const queue: State[] = [deepFreeze(initialState(ctx))]
  let n = 0
  while (queue.length && n < limit) {
    const s = queue.shift()!
    const before = JSON.stringify(s)
    for (const mv of enumerate(ctx, s)) {
      const ap = applyMove(ctx, s, mv)
      if (ap.error) continue
      const k = stateKey(ctx, ap.state)
      if (seen.has(k)) continue
      seen.add(k)
      queue.push(deepFreeze(ap.state))
    }
    expect(JSON.stringify(s)).toBe(before)
    n++
  }
  return n
}

describe('steps never write to the state they start from', () => {
  it('on the worked example and every seed model, opened up', () => {
    for (const m of [paymentV0, paymentV1Adopted, ...seedDesigns.flatMap((d) => [d.failing, d.fixed, opened(d.fixed)])]) expect(walk(m)).toBeGreaterThan(5)
  })
})
