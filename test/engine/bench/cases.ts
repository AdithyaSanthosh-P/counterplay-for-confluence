/**
 * T-004: the models the limits benchmark runs. Pure data, so the same module runs in Node and in Chrome.
 *
 * - seed: the ten seed models (models/index.ts), each family's design as written and with its fix.
 * - opened: each seed model with every knob turned up (horizon 12, two faults, every message losable and
 *   duplicable, every actor pausable for 2 ticks), requirements kept: the largest an author can make these designs.
 * - grid: a synthetic model whose size is set by one number, to measure how long the state and
 *   information-set limits take to reach. Not a design; it exists only to calibrate the limits.
 */
import type { Model } from '../../../src/contract'
import { seedDesigns } from '../../../models'

export interface BenchCase {
  id: string
  group: 'seed' | 'opened' | 'grid'
  model: Model
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

export function opened(m: Model): Model {
  const c = clone(m)
  c.id = `${m.id}-opened`
  c.horizon = 12
  c.faults.budget = 2
  c.faults.lose = c.messages.map((x) => x.id)
  c.faults.duplicate = c.messages.map((x) => x.id)
  c.faults.pause = c.actors.map((a) => ({ actor: a.id, maxTicks: 2 }))
  return c
}

/**
 * Four actors, each with a counter 0..n that an env step raises by one; actor a0 raises its counter by
 * a decision between +1 and +2. Requirement: always true. About (n + 1)^4 states per instant over 3 instants.
 */
export function grid(n: number): Model {
  const conf = { status: 'confirmed' as const }
  const actors = ['a0', 'a1', 'a2', 'a3']
  const x = (i: number) => ({ var: `x${i}` })
  const lt = (a: object, b: object) => ({ op: 'lt' as const, args: [a, b] }) as Model['transitions'][number]['guard']
  const addE = (a: object, k: number) => ({ op: 'min' as const, args: [{ op: 'add' as const, args: [a, { lit: k }] }, { lit: n }] }) as Model['transitions'][number]['guard']
  const transitions: Model['transitions'] = []
  actors.forEach((a, i) => {
    transitions.push({ id: `inc${i}`, label: `Raise ${i}`, ...conf, actor: a, trigger: { on: 'env' }, guard: lt(x(i), { lit: n }), effects: [{ set: `x${i}`, to: addE(x(i), 1) }] })
  })
  transitions.push({ id: 'big0', label: 'Raise 0 by two', ...conf, actor: 'a0', trigger: { on: 'env' }, guard: lt(x(0), { lit: n }), effects: [{ set: 'x0', to: addE(x(0), 2) }] })
  return {
    schema: 'counterplay.model/1',
    id: `grid-${n}`,
    title: `Grid ${n}`,
    horizon: 2,
    params: [],
    actors: actors.map((a) => ({ id: a, label: a.toUpperCase(), ...conf })),
    vars: actors.map((a, i) => ({ id: `x${i}`, label: `X${i}`, ...conf, scope: a, type: { kind: 'int', min: 0, max: n }, init: 0, readers: [], writers: [], durable: true })),
    messages: [],
    timers: [],
    transitions,
    decisions: [{ id: 'step0', label: 'Step 0', ...conf, actor: 'a0', options: ['inc0', 'big0'] }],
    faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
    requirements: [{ id: 'any', label: 'Any', ...conf, kind: 'safety', predicate: { lit: true } }],
  }
}

export function benchCases(gridSizes: number[]): BenchCase[] {
  const out: BenchCase[] = []
  for (const d of seedDesigns) {
    out.push({ id: `${d.id}/failing`, group: 'seed', model: d.failing })
    out.push({ id: `${d.id}/fixed`, group: 'seed', model: d.fixed })
  }
  for (const d of seedDesigns) {
    out.push({ id: `${d.id}/failing+`, group: 'opened', model: opened(d.failing) })
    out.push({ id: `${d.id}/fixed+`, group: 'opened', model: opened(d.fixed) })
  }
  for (const n of gridSizes) out.push({ id: `grid-${n}`, group: 'grid', model: grid(n) })
  return out
}
