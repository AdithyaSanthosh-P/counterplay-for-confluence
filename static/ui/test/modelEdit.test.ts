import { describe, expect, it } from 'vitest'
import type { Model } from '@contract'
import { diagnose as validateModel } from '../src/lib/diagnostics'
import type { ProposedCard } from '@contract'
import { addCard, addCondition, adoptPolicy, applyProposed, confirmCard, editCard, findCard, isDraft, isMerged, removeCard, semanticKey, setMember } from '../src/lib/modelEdit'
import proposalJson from '../../../models/payment/proposal.json'
import { v0, v1Adopted } from './fixtures'
import modelV1 from '../../../fixtures/models/payment-retry-v1.json'
import modelV2 from '../../../fixtures/models/payment-retry-v2.json'

const v1 = modelV1 as unknown as Model
const v2 = modelV2 as unknown as Model
const errors = (m: Model) => validateModel(m).filter((d) => d.severity === 'error')

describe('editing a model', () => {
  it('adds a reader without touching the input, and the card goes back to draft', () => {
    const next = setMember(v1, 'charges', 'readers', 'client', true)
    expect(findCard(next, 'charges')!.card).toMatchObject({ readers: ['client'], status: 'draft' })
    expect(findCard(v1, 'charges')!.card).toMatchObject({ readers: [] })
    expect(findCard(v1, 'charges')!.card.status).toBe('confirmed')
  })

  it('the short-retention design plus the client as a reader of charges is the v2 design', () => {
    const short = editCard(v1, 'keyRetention', (c) => (c.value = 2))
    const next = setMember(short, 'charges', 'readers', 'client', true)
    expect(semanticKey(next)).toBe(semanticKey(v2))
    expect(setMember(next, 'charges', 'readers', 'client', true)).toEqual(next) // idempotent
    expect(findCard(setMember(next, 'charges', 'readers', 'client', false), 'charges')!.card).toMatchObject({ readers: [] })
  })

  it('confirming sets only that card to confirmed', () => {
    const edited = editCard(v0, 'phase', (c) => (c.label = 'Phase'))
    expect(findCard(edited, 'phase')!.card.status).toBe('draft')
    expect(findCard(confirmCard(edited, 'phase'), 'phase')!.card.status).toBe('confirmed')
    expect(isDraft(v0)).toBe(false)
    expect(isDraft(edited)).toBe(true)
  })

  it('adds a card of every kind with a unique id, as a draft', () => {
    let m = v1Adopted
    const ids = new Set<string>()
    for (const kind of ['param', 'actor', 'var', 'message', 'timer', 'transition', 'decision', 'requirement'] as const) {
      const r = addCard(m, kind)
      m = r.model
      expect(findCard(m, r.id)!.card.status).toBe('draft')
      ids.add(r.id)
    }
    expect(ids.size).toBe(8)
    expect(addCard(m, 'message').id).not.toBe([...ids].find((i) => i.startsWith('message')))
  })

  it('a new message, rule, timer and requirement make a model validation accepts', () => {
    let m = v1Adopted
    for (const kind of ['param', 'var', 'message', 'timer', 'transition', 'requirement'] as const) m = addCard(m, kind).model
    expect(errors(m)).toEqual([])
  })

  it('a new decision with no options is reported on its own card, not crashed on', () => {
    const { model, id } = addCard(v0, 'decision')
    expect(errors(model)).toContainEqual(expect.objectContaining({ code: 'DECISION_OPTIONS', cards: [id] }))
  })

  it('removing a message takes it out of the fault lists; what still uses it is flagged', () => {
    const next = removeCard(v0, 'pay')
    expect(next.faults.lose).toEqual(['ok'])
    expect(errors(next).some((d) => d.code === 'UNKNOWN_REF')).toBe(true)
  })

  it('removing an actor drops its readers and crash entries', () => {
    const m = setMember(v1, 'charges', 'readers', 'client', true)
    expect(findCard(removeCard(m, 'client'), 'charges')!.card).toMatchObject({ readers: [] })
  })

  it('confirming each proposed card in turn merges it as confirmed, keeps the design valid, and ends at v1', () => {
    const proposal = proposalJson as unknown as ProposedCard[]
    let m = v0
    for (const pc of proposal) {
      expect(isMerged(m, pc)).toBe(false)
      const next = applyProposed(m, pc)!
      expect(findCard(next, pc.card.id)!.card.status).toBe('confirmed')
      expect(errors(next)).toEqual([])
      expect(isMerged(next, pc)).toBe(true)
      m = next
    }
    expect(semanticKey(m)).toBe(semanticKey(v1))
    expect(isDraft(m)).toBe(false)
    // a card whose guard differs is not the proposed card
    const charge = proposal.find((c) => c.card.id === 'charge')!
    expect(isMerged(editCard(m, 'charge', (t) => (t.guard = { lit: true })), charge)).toBe(false)
  })

  it('a proposed card that no longer fits the design is refused, not merged', () => {
    const proposal = proposalJson as unknown as ProposedCard[]
    const replace = proposal.find((c) => c.op === 'replace')!
    expect(applyProposed(removeCard(v0, replace.card.id), replace)).toBeUndefined()
    const add = proposal.find((c) => c.op === 'add')!
    expect(applyProposed(applyProposed(v0, add)!, add)).toBeUndefined()
  })

  it('adds a condition to a rule in one step: the old guard and a new comparison, as a draft', () => {
    const next = addCondition(v0, 'retry')
    const t = findCard(next, 'retry')!.card as unknown as { guard: { op: string; args: unknown[] }; status: string }
    expect(t.status).toBe('draft')
    expect(t.guard.op).toBe('and')
    expect(t.guard.args).toHaveLength(3) // the guard was already an "and" of two parts
    expect(errors(next)).toEqual([])
  })

  it('adopting a policy writes it into the decision and keeps the card confirmed', () => {
    const policy = { kind: 'rules' as const, rules: [{ when: { lit: true }, choose: 'retry' }] }
    const next = adoptPolicy(v1, v1.decisions[0]!.id, policy)
    expect(next.decisions[0]).toMatchObject({ policy, status: 'confirmed' })
  })
})
