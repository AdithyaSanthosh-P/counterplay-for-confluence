import type { Card, Expr, Limits, Model, Transition } from '../src/contract'
import { generate } from './generate'

const card = (id: string): Card => ({ id, label: id, status: 'confirmed' })
const empty = (): Expr => ({ op: 'eq', args: [{ var: 'target' }, { lit: -1 }] })

function addFlag(model: Model, scope: string) {
  model.vars.push({ ...card('flag'), scope, type: { kind: 'bool' }, init: false,
    readers: [], writers: [], durable: true })
}

function env(id: string, effects: Transition['effects'], guard: Expr = { lit: true }): Transition {
  return { ...card(id), actor: 'source', trigger: { on: 'env' }, guard, effects }
}

// Keep the generated channel, delays, relay and option order. Either input
// sends the same payload. The sink must make two choices without learning it.
function nested(model: Model) {
  model.faults.budget = 0
  model.vars = model.vars.filter(v => v.id === 'answer' || v.id === 'target')
  model.vars.find(v => v.id === 'target')!.readers = []
  addFlag(model, 'sink')
  model.timers = []
  const receive = { on: 'receive', message: model.messages.at(-1)!.id } as const
  const prepare = (id: string): Transition => ({
    ...card(id), actor: 'sink', trigger: receive, guard: { lit: true },
    effects: [{ set: 'flag', to: { lit: true } }],
  })
  const writes = model.transitions.filter(t => t.id.startsWith('write'))
  for (const t of writes) {
    t.trigger = { on: 'internal' }
    t.guard = { op: 'and', args: [{ var: 'flag' }, { op: 'eq', args: [{ var: 'answer' }, { lit: -1 }] }] }
  }
  const payload = model.transitions[0]!.effects[1]!
  model.transitions = [
    ...[0, 1].map((bit): Transition => ({
      ...card('send' + bit), actor: 'source', trigger: { on: 'internal' }, guard: empty(),
      effects: [{ set: 'target', to: { lit: bit } }, payload],
    })),
    ...model.transitions.filter(t => t.actor === 'relay'),
    prepare('fast'), prepare('slow'), ...writes,
  ]
  model.decisions.unshift({ ...card('prepare'), actor: 'sink', options: ['fast', 'slow'] })
  model.requirements = model.requirements.filter(q => q.kind === 'safety')
}

// With a durable target and a faithful payload, loss can prevent completion
// but cannot make the sink publish the wrong bit, even in the attack mutants.
function faithfulCopy(model: Model) {
  model.requirements = model.requirements.filter(q => q.id === 'accurate')
  model.faults.budget = 0
  for (const t of model.transitions.filter(t => t.actor === 'source')) {
    const set = t.effects[0]!
    if ('set' in set) t.effects[1] = { send: 'request', fields: { bit: set.to } }
  }
}

// A direct read needs no channel or delay parameter. Both actors can
// already crash and pause, and the budget cannot increase (§5.5).
function noAttacks(model: Model) {
  model.horizon = 1
  model.actors = model.actors.filter(a => a.id !== 'relay')
  model.params = []
  model.messages = []
  model.timers = []
  model.vars = model.vars.filter(v => v.id === 'answer' || v.id === 'target')
  model.vars.find(v => v.id === 'target')!.readers = ['sink']
  model.transitions = model.transitions.filter(t => t.actor === 'source')
  for (const t of model.transitions) t.effects = t.effects.filter(e => 'set' in e)
  model.transitions.push({ ...card('copy'), actor: 'sink', trigger: { on: 'internal' },
    guard: { op: 'ne', args: [{ var: 'answer' }, { var: 'target' }] },
    effects: [{ set: 'answer', to: { var: 'target' } }] })
  model.requirements = model.requirements.filter(q => q.id === 'accurate')
  model.faults = {
    budget: 2, lose: [], duplicate: [],
    crash: model.actors.map(a => a.id),
    pause: model.actors.map(a => ({ actor: a.id, maxTicks: 1 })),
  }
}

export interface Sample {
  model: Model
  limits?: Partial<Limits>
}

// Stratify a seeded delivery corpus so rare behaviors do not depend on luck.
// Even indices in generate() have a sink decision, odd ones copy the input.
export function generate1b(seed: number, count: number): Sample[] {
  return generate(seed, count).map((model, i): Sample => {
    model.id = 'extended-' + model.id
    if (i % 100 === 8) {
      addFlag(model, 'source')
      model.faults.budget = 0
      model.transitions.push(env('mark', [{ set: 'flag', to: { lit: true } }]))
      return { model }
    }

    const scenario = i % 20
    // Keep completion failures from masking the injected outcome on these copies.
    if ([1, 3, 5, 7, 9, 11, 13].includes(scenario)) faithfulCopy(model)
    switch (scenario) {
      case 0:
        nested(model)
        break
      case 2:
        model.faults = { budget: 1, crash: ['source'], lose: [], duplicate: [], pause: [] }
        model.timers.push({ ...card('watch'), actor: 'source' })
        model.transitions.push({ ...card('restart'), actor: 'source', trigger: { on: 'restart' },
          guard: { lit: true }, effects: [{ startTimer: 'watch', after: { lit: model.horizon % 2 } }] })
        break
      case 3:
      case 10: // With open choices a concrete violation can coexist with the error.
        model.transitions.push(env('outOfRange', [{ set: 'target', to: { lit: 2 } }], empty()))
        break
      case 4:
        return { model, limits: { maxStates: 1 } }
      case 5:
        model.transitions.push(env('burst', Array.from({ length: 5 }, (_, n) =>
          ({ send: 'request', fields: { bit: { lit: n % 2 } } })), empty()))
        break
      case 6:
      case 11:
        model.actors[0]!.status = 'draft'
        break
      case 7:
        addFlag(model, 'source')
        model.transitions.push(env('toggle', [{ set: 'flag', to: { op: 'not', args: [{ var: 'flag' }] } }]))
        break
      case 9:
        addFlag(model, 'source')
        model.faults.crash = []
        model.transitions.push(env('wait', [{ set: 'flag', to: { var: 'flag' } }], empty()),
          env('mark', [{ set: 'flag', to: { lit: true } }], empty()))
        model.decisions.push({ ...card('signal'), actor: 'source', options: ['wait', 'mark'] })
        break
      case 13: // Only a mutant can enable this range error.
        model.params[0]!.domain!.push(3)
        model.transitions.push(env('late', [{ set: 'target', to: { lit: 2 } }],
          { op: 'eq', args: [{ param: 'delay' }, { lit: 3 }] }))
        break
      case 14:
        nested(model)
        return { model, limits: { maxInformationSets: 1 } }
      case 15:
        noAttacks(model)
        break
      case 16:
        model.faults.budget = 1
        model.faults.crash.push('sink')
        break
      case 17: // Deliberately omit a required list to exercise schema validation.
        delete (model as Partial<Model>).requirements
        break
    }
    return { model }
  })
}
