import { describe, expect, it } from 'vitest'
import type { Model } from '@contract'
import { createEngine } from '@engine'
import { diagnose, placeOf, plainMessage } from '../src/lib/diagnostics'
import { addCard, cardsOf, KINDS, removeCard, setMember } from '../src/lib/modelEdit'
import { v0, v1Adopted } from './fixtures'
import modelV1 from '../../../fixtures/models/payment-retry-v1.json'
import modelV2 from '../../../fixtures/models/payment-retry-v2-adopted.json'

const clone = (m: Model): Model => JSON.parse(JSON.stringify(m))
const errors = (m: Model) => diagnose(m).filter((d) => d.severity === 'error')
const engine = createEngine()

describe('validation comes from the engine', () => {
  it('accepts the fixture models', () => {
    expect(errors(v0)).toEqual([])
    expect(errors(v1Adopted)).toEqual([])
  })

  it('returns exactly what the engine says', () => {
    const m = clone(v0)
    m.decisions[0]!.options = ['retry']
    m.horizon = 13
    expect(diagnose(m)).toEqual(engine.validate(m))
  })

  it('never throws on a model with the wrong shape; it reports it', () => {
    const m = { schema: 'counterplay.model/1' } as unknown as Model
    expect(() => diagnose(m)).not.toThrow()
    expect(errors(m).length).toBeGreaterThan(0)
  })
})

describe('problems in plain words, on the card that caused them', () => {
  it('names cards by their labels, not their ids', () => {
    const m = removeCard(v0, 'pay')
    const d = errors(m).find((x) => x.cards.includes('start'))!
    expect(plainMessage(d, m)).toMatch(/^Rule “Send the payment request” sends unknown message "pay"\.$/)
  })

  it('puts a fault-model problem on the faults card and a whole-design problem on the design', () => {
    const m = clone(v0)
    m.faults.budget = 3
    m.horizon = 13
    const ds = errors(m)
    expect(placeOf(ds.find((d) => d.code === 'BUDGET_RANGE')!)).toEqual(['faults'])
    expect(placeOf(ds.find((d) => d.code === 'HORIZON_RANGE')!)).toEqual(['model'])
    expect(placeOf(errors(removeCard(v0, 'pay')).find((d) => d.cards.includes('start'))!)).toEqual(['start'])
  })
})

describe('no edit the editor can make crashes the engine', () => {
  const base: Record<string, Model> = { v0, v1: modelV1 as unknown as Model, 'v1-adopted': v1Adopted, 'v2-adopted': modelV2 as unknown as Model }
  const edits = (m: Model): [string, Model][] => {
    const out: [string, Model][] = []
    for (const { kind } of KINDS) out.push([`add ${kind}`, addCard(m, kind).model])
    for (const { kind } of KINDS) for (const c of cardsOf(m, kind)) out.push([`remove ${c.id}`, removeCard(m, c.id)])
    for (const v of m.vars) for (const a of m.actors) out.push([`reader ${a.id} of ${v.id}`, setMember(m, v.id, 'readers', a.id, !v.readers.includes(a.id))])
    return out
  }
  for (const [name, m] of Object.entries(base)) {
    it(`${name}: every add, remove and reader toggle either validates or is refused with a message`, () => {
      for (const [what, edited] of edits(m)) {
        const ds = diagnose(edited)
        if (ds.some((d) => d.severity === 'error')) {
          for (const d of ds.filter((x) => x.severity === 'error')) expect(plainMessage(d, edited), what).not.toBe('')
          continue
        }
        // A valid edit must run: any verdict or UNKNOWN, never a throw.
        const r = engine.check(edited, { maxStates: 3000, maxMs: 1000 })
        expect(['HOLDS', 'VIOLATED', 'UNKNOWN'], what).toContain(r.verdict)
      }
    }, 60_000)
  }
})
