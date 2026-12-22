/** Small model builders for engine tests. */
import type { Actor, Card, Decision, Effect, Execution, Expr, MessageType, Model, ObsEvent, Param, Requirement, Timer, Transition, Trigger, Type, Value, Var } from '../../src/contract'

export const lit = (v: Value): Expr => ({ lit: v })
export const v = (id: string): Expr => ({ var: id })
export const p = (id: string): Expr => ({ param: id })
export const f = (name: string): Expr => ({ field: name })
export const now: Expr = { now: true }
export const not = (a: Expr): Expr => ({ op: 'not', args: [a] })
export const and = (...args: Expr[]): Expr => ({ op: 'and', args })
export const or = (...args: Expr[]): Expr => ({ op: 'or', args })
export const eq = (a: Expr, b: Expr): Expr => ({ op: 'eq', args: [a, b] })
export const ne = (a: Expr, b: Expr): Expr => ({ op: 'ne', args: [a, b] })
export const lt = (a: Expr, b: Expr): Expr => ({ op: 'lt', args: [a, b] })
export const le = (a: Expr, b: Expr): Expr => ({ op: 'le', args: [a, b] })
export const ge = (a: Expr, b: Expr): Expr => ({ op: 'ge', args: [a, b] })
export const add = (a: Expr, b: Expr): Expr => ({ op: 'add', args: [a, b] })
export const sub = (a: Expr, b: Expr): Expr => ({ op: 'sub', args: [a, b] })

export const card = (id: string, label = id.toUpperCase()): Card => ({ id, label, status: 'confirmed' })
export const actor = (id: string, label?: string): Actor => card(id, label)
export const int = (min: number, max: number): Type => ({ kind: 'int', min, max })
export const bool: Type = { kind: 'bool' }
export const enm = (...values: string[]): Type => ({ kind: 'enum', values })

export const variable = (id: string, scope: string, type: Type, init: Value, extra: Partial<Var> = {}): Var => ({
  ...card(id),
  scope,
  type,
  init,
  readers: [],
  writers: [],
  durable: true,
  ...extra,
})
export const message = (id: string, from: string, to: string, maxDelay = 1, fields: { name: string; type: Type }[] = []): MessageType => ({
  ...card(id),
  from,
  to,
  fields,
  maxDelay: lit(maxDelay),
})
export const timer = (id: string, a: string): Timer => ({ ...card(id), actor: a })
export const param = (id: string, value: number, domain?: number[]): Param => ({ ...card(id), value, ...(domain ? { domain } : {}) })
export const trans = (id: string, a: string, trigger: Trigger, guard: Expr, effects: Effect[] = []): Transition => ({ ...card(id), actor: a, trigger, guard, effects })
export const decision = (id: string, a: string, options: string[], extra: Partial<Decision> = {}): Decision => ({ ...card(id), actor: a, options, ...extra })
export const safety = (id: string, predicate: Expr): Requirement => ({ ...card(id), kind: 'safety', predicate })
export const completion = (id: string, predicate: Expr, by?: number): Requirement => ({ ...card(id), kind: 'completion', predicate, ...(by === undefined ? {} : { by }) })

export function model(m: Partial<Model>): Model {
  return {
    schema: 'counterplay.model/1',
    id: 'test-model',
    title: 'Test model',
    horizon: 2,
    params: [],
    actors: [actor('a'), actor('b')],
    vars: [],
    messages: [],
    timers: [],
    transitions: [],
    decisions: [],
    faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
    requirements: [],
    ...m,
  }
}

export const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

/** A result with the run-dependent `ms` removed. */
export function withoutMs<T extends { stats: { ms: number } }>(r: T): T {
  const c = clone(r)
  c.stats.ms = 0
  return c
}

/** The observation history of `actor` along an execution, rebuilt from the trace steps alone. */
export function observationOf(m: Model, actor: string, ex: Execution): ObsEvent[] {
  const vals: Record<string, Value> = Object.fromEntries(m.vars.map((x) => [x.id, x.init]))
  const readable = m.vars.filter((x) => x.scope === actor || x.readers.includes(actor)).map((x) => x.id)
  const snap = () => Object.fromEntries(readable.map((id) => [id, vals[id]!]))
  const out: ObsEvent[] = []
  const mine = new Set(m.transitions.filter((t) => t.actor === actor).map((t) => t.id))
  for (const s of ex.steps) {
    const before = snap()
    for (const w of s.set) vals[w.var] = w.to
    if (!s.transition || !mine.has(s.transition)) continue
    const ev: ObsEvent = { at: s.at, via: s.kind as ObsEvent['via'], transition: s.transition, before, after: snap() }
    if (s.message) ev.message = { type: s.message.type, fields: s.message.fields }
    if (s.timer) ev.timer = s.timer
    out.push(ev)
  }
  return out
}

