import { describe, expect, it } from 'vitest'
import type { TraceStep } from '@contract'
import { buildDiagram } from '../src/lib/diagram'
import { oneChargeTrace, paidTrace, smallestAttackTrace, v0, v1Adopted } from './fixtures'

describe('buildDiagram', () => {
  it('has one lane per actor, in the model order', () => {
    const d = buildDiagram(v0, oneChargeTrace.steps)
    expect(d.lanes.map((l) => l.id)).toEqual(['client', 'provider'])
    expect(d.lanes.map((l) => l.label)).toEqual(['Checkout service', 'Payment provider'])
  })

  it('pairs every send with what happened to it: delivered, lost, or still in flight', () => {
    const d = buildDiagram(v0, oneChargeTrace.steps)
    expect(d.arrows.map((a) => [a.type, a.fromRow, a.toRow, a.fate])).toEqual([
      ['pay', 0, 1, 'delivered'],
      ['ok', 1, 2, 'lost'],
      ['pay', 6, 7, 'delivered'],
      ['ok', 7, null, 'inflight'],
    ])
    expect(d.arrows[0]).toMatchObject({ fromLane: 'client', toLane: 'provider' })
    expect(d.arrows[1]).toMatchObject({ fromLane: 'provider', toLane: 'client' })
  })

  it('draws a lost request that never arrives', () => {
    const d = buildDiagram(v0, paidTrace.steps)
    expect(d.arrows).toHaveLength(1)
    expect(d.arrows[0]).toMatchObject({ type: 'pay', fate: 'lost', toRow: 1 })
  })

  it('marks clock ticks as their own rows and keeps one row per step', () => {
    const d = buildDiagram(v0, paidTrace.steps)
    expect(d.rows).toHaveLength(11)
    expect(d.rows.filter((r) => r.isTick)).toHaveLength(8)
    expect(d.rows[2]).toMatchObject({ isTick: true, at: 0 })
  })

  it('places an event on the lane of the actor that acted', () => {
    const d = buildDiagram(v1Adopted, smallestAttackTrace.steps)
    const forget = d.events.find((e) => e.label === 'Forget the request')
    expect(forget).toMatchObject({ lane: 'provider' })
    expect(d.events.find((e) => e.label === 'Retry')).toMatchObject({ lane: 'client' })
  })

  it('draws a duplicated message as an original and a distinct copy', () => {
    const steps: TraceStep[] = [
      { i: 0, at: 0, kind: 'act', actor: 'client', transition: 'start', set: [], sent: [{ type: 'pay', fields: {} }], cards: [], text: 'x' },
      { i: 1, at: 0, kind: 'duplicate', message: { type: 'pay', fields: {}, sentAt: 0 }, set: [], sent: [], cards: [], text: 'Payment request is duplicated' },
      { i: 2, at: 0, kind: 'deliver', actor: 'provider', transition: 'charge', message: { type: 'pay', fields: {}, sentAt: 0 }, set: [], sent: [], cards: [], text: 'x' },
      { i: 3, at: 0, kind: 'deliver', actor: 'provider', transition: 'charge', message: { type: 'pay', fields: {}, sentAt: 0 }, set: [], sent: [], cards: [], text: 'x' },
    ]
    const d = buildDiagram(v0, steps)
    expect(d.arrows.map((a) => [a.isCopy, a.duplicated, a.fate])).toEqual([
      [false, true, 'delivered'],
      [true, false, 'delivered'],
    ])
  })

  it('shows a message the receiver ignored', () => {
    const steps: TraceStep[] = [
      { i: 0, at: 0, kind: 'act', actor: 'client', transition: 'start', set: [], sent: [{ type: 'pay', fields: {} }], cards: [], text: 'x' },
      { i: 1, at: 0, kind: 'ignore', actor: 'provider', message: { type: 'pay', fields: {}, sentAt: 0 }, set: [], sent: [], cards: [], text: 'x' },
    ]
    expect(buildDiagram(v0, steps).arrows[0]).toMatchObject({ fate: 'ignored', toRow: 1 })
  })
})

describe('clock labels', () => {
  it('labels each instant once, on its first row, and every clock tick on its own row', () => {
    const d = buildDiagram(v0, paidTrace.steps)
    // start(0) lose(0) tick tick tick stop(3) tick x5: the two instants with steps are labelled once each
    expect(d.rows.filter((r) => !r.isTick).map((r) => r.showClock)).toEqual([true, false, true])
  })
})
