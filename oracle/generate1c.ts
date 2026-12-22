import type { Card, Expr, Model, Transition, Var } from '../src/contract'
import { random } from './generate'

export type Kind = 'delivery' | 'below' | 'above' | 'range-error class' | 'budget 3'
export interface Sample {
  kind: Kind
  model: Model
}

const card = (id: string): Card => ({ id, label: id, status: 'confirmed' })
const slot = (id: string, scope: string, init = -1): Var => ({
  ...card(id), scope, type: { kind: 'int', min: -1, max: 12 }, init,
  durable: true, readers: [], writers: [],
})
const eq = (id: string, value: number): Expr => ({ op: 'eq', args: [{ var: id }, { lit: value }] })
const now: Expr = { now: true }
const bit = { name: 'bit', type: { kind: 'int', min: 0, max: 1 } } as const

// The router observes a bit, then has to remember it at the dispatch timer.
// The store picks a queue on receipt and acknowledges on a second timer.
// Timestamps distinguish schedules even when their final payloads agree.
function delivery(id: string, horizon: number, queues: number,
  [request, write, ack, dispatch = 1, flush = 1]: [number, number, number, number?, number?],
  mode: 'hidden' | 'visible' | 'fixed' | 'late', fourth: boolean, first: number): Model {
  const sink = fourth ? 'audit' : 'source'
  const choices = [first, 1 - first]
  const fixed = mode === 'fixed'
  const transitions: Transition[] = choices.map(value => ({
    ...card('send' + value), actor: 'source', trigger: { on: 'internal' }, guard: eq('target', -1),
    effects: [{ set: 'target', to: { lit: value } }, { send: 'request', fields: {
      bit: { lit: mode === 'hidden' ? first : value },
    } }],
  }))
  transitions.push({
    ...card('read'), actor: 'router', trigger: { on: 'receive', message: 'request' }, guard: eq('readAt', -1),
    effects: [{ set: 'readAt', to: now }, { startTimer: 'dispatch', after: { lit: dispatch } }],
  })
  for (const value of choices) transitions.push({
    ...card('choose' + value), actor: 'router', trigger: { on: 'timeout', timer: 'dispatch' },
    guard: { lit: true }, effects: [{ set: 'chosen', to: { lit: value } }, { send: 'write' }],
  })
  for (let queue = 0; queue < queues; queue++) transitions.push({
    ...card('enqueue' + queue), actor: 'store', trigger: { on: 'receive', message: 'write' },
    guard: eq('queuedAt', -1), effects: [{ set: 'queue', to: { lit: queue } }, { set: 'queuedAt', to: now },
      { startTimer: 'flush', after: { lit: flush } }],
  })
  transitions.push({
    ...card('commit'), actor: 'store', trigger: { on: 'timeout', timer: 'flush' },
    guard: { lit: true }, effects: [{ send: 'ack' }],
  }, {
    ...card('record'), actor: sink, trigger: { on: 'receive', message: 'ack' }, guard: { lit: true },
    effects: [{ set: 'copies', to: { op: 'add', args: [{ var: 'copies' }, { lit: 1 }] } },
      { set: 'ackAt', to: now }],
  })
  const target = slot('target', 'source')
  if (fixed) target.readers.push('router')
  const accurate: Expr = { op: 'eq', args: [{ var: 'target' }, { var: 'chosen' }] }
  return {
    schema: 'counterplay.model/1', id, title: 'Timed write ' + id, horizon,
    actors: ['source', 'router', 'store', ...(fourth ? [sink] : [])].map(card),
    params: [], vars: [target, slot('readAt', 'router'), slot('chosen', 'router'),
      slot('queue', 'store'), slot('queuedAt', 'store'), slot('copies', sink, 0), slot('ackAt', sink)],
    timers: [{ ...card('dispatch'), actor: 'router' }, { ...card('flush'), actor: 'store' }],
    messages: ['request', 'write', 'ack'].map((name, i) => ({
      ...card(name), from: ['source', 'router', 'store'][i]!, to: ['router', 'store', sink][i]!,
      fields: i ? [] : [bit], maxDelay: { lit: [request, write, ack][i]! },
    })),
    transitions, decisions: [{ ...card('route'), actor: 'router', options: choices.map(n => 'choose' + n),
      ...(fixed && { policy: { kind: 'rules', rules: choices.map(n => ({ when: eq('target', n), choose: 'choose' + n })) } }),
    }],
    faults: { budget: 2, lose: ['write', 'ack'], duplicate: ['ack'], crash: [], pause: [] },
    requirements: [mode === 'late'
      ? { ...card('lateCopy'), kind: 'completion', predicate: { op: 'not', args: [{ op: 'and', args: [
        eq('copies', 3), eq('target', 1 - first), eq('chosen', 1 - first), eq('queue', queues - 1),
        eq('readAt', request), eq('queuedAt', horizon - flush),
      ] }] } }
      : { ...card('accurate'), kind: 'safety', predicate: { op: 'or', args: [eq('chosen', -1), accurate] } }],
  }
}

// Only a third copy opens the dispatch path. Both faults have then been
// spent, so exhaustive attack replay stays tractable even for pause mutants.
function threeCopies(model: Model, deadline: boolean) {
  model.faults.duplicate.push('request')
  model.vars.push(slot('seen', 'router', 0))
  for (const t of model.transitions) {
    if (t.trigger.on === 'internal') {
      t.trigger = { on: 'env' }
      t.guard = { op: 'and', args: [t.guard, { op: 'le', args: [now, { lit: 2 }] }] }
    } else if (t.id === 'read') {
      t.guard = { lit: true }
      t.effects.push({ set: 'seen', to: { op: 'add', args: [{ var: 'seen' }, { lit: 1 }] } })
    } else if (t.actor === 'router') t.guard = eq('seen', 3)
  }
  if (deadline) model.requirements.push({
    ...card('onTime'), kind: 'safety', predicate: { op: 'le', args: [
      { op: 'sub', args: [{ var: 'ackAt' }, { var: 'queuedAt' }] }, { lit: 4 },
    ] },
  })
}

// At the cutoff, an otherwise true predicate overflows. The next instant
// would give a spurious counterexample if this state were expanded (§6).
function overflow(model: Model, completion: boolean, cutoff: number) {
  const predicate: Expr = completion
    ? { op: 'lt', args: [{ op: 'sub', args: [{ lit: Number.MIN_SAFE_INTEGER + cutoff - 1 }, now] }, { lit: 0 }] }
    : { op: 'gt', args: [{ op: 'add', args: [{ lit: Number.MAX_SAFE_INTEGER - cutoff + 1 }, now] }, { lit: 0 }] }
  model.requirements = [
    completion ? { ...card('range'), kind: 'completion', by: cutoff, predicate }
      : { ...card('range'), kind: 'safety', predicate },
    { ...card('later'), kind: 'completion', by: cutoff + 1, predicate: { lit: false } },
  ]
}

export function generate1c(seed: number): Sample[] {
  if (!Number.isSafeInteger(seed)) throw new RangeError('Expected an integer seed')
  const draw = random(seed)
  const samples: Sample[] = []
  function add(kind: Kind, model: Model) {
    samples.push({ kind, model })
  }
  for (let i = 0; i < 8; i++) {
    const m = delivery('write-' + i, 9 + draw(4), 6 + draw(4), [2 + draw(3), 3 + draw(2), i % 2],
      i % 2 ? 'visible' : 'hidden', !!draw(2), draw(2))
    if (i === 0) {
      // Both read options lead to a second, indistinguishable choice.
      const read = m.transitions.find(t => t.id === 'read')!
      m.transitions.push({ ...read, ...card('defer') })
      m.decisions.unshift({ ...card('prepare'), actor: 'router', options: ['read', 'defer'] })
    }
    if (i === 1) {
      m.faults.lose.push('request')
      m.requirements.push({ ...card('received'), kind: 'completion', predicate: { op: 'ge', args: [
        { var: 'readAt' }, { lit: 0 },
      ] } })
    }
    add('delivery', m)
  }
  for (const deadline of [true, false]) {
    const m = delivery(deadline ? 'deadline' : 'durable', 12, 6, [0, 4, deadline ? 3 : 4], 'fixed', false, draw(2))
    threeCopies(m, deadline)
    add('delivery', m)
  }

  // A violation requires the last queue, latest receipts and both duplicates.
  // The last node in BFS order is the only witness. The ten queues each add
  // 3,992 or 3,972 nodes to a shared prefix of 79 or 281 nodes respectively.
  const lower = delivery('below', 7, 10, [2, 4, 4], 'late', true, draw(2))
  lower.faults.lose = ['ack']
  add('below', lower)
  add('above', delivery('above', 10, 10, [4, 4, 2, 2, 3], 'late', true, draw(2)))

  for (let i = 0; i < 4; i++) {
    const m = delivery('overflow-' + i, 10, 5, [3, 4, i % 2], 'visible', i >= 2, draw(2))
    overflow(m, !!(i % 2), 7 + Math.floor(i / 2))
    add('range-error class', m)
  }
  // §2 permits at most two faults. Keep the budget-3 negative controls
  // identical to otherwise valid inputs and count them separately.
  for (const { model } of samples.slice(0, 2)) {
    const invalid = structuredClone(model)
    invalid.id = 'invalid-' + model.id
    invalid.faults.budget = 3
    add('budget 3', invalid)
  }
  return samples
}
