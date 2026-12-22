import { Ajv2020 } from 'ajv/dist/2020.js'
import type { Card, Diagnostic, Expr, MessageType, Model, Trigger, Type } from '../src/contract'
import schema from '../src/contract/model.schema.json'
import { canonical, cards, evaluate, inRange, readable } from './values'

const shape = new Ajv2020({ allErrors: true }).compile<Model>(schema)

interface Context {
  card: Card
  actor?: string
  message?: MessageType
  mode?: 'delay' | 'rule'
}

// This pass runs before exploration. Reachability warnings require the completed search.
export function inspect(model: Model): Diagnostic[] {
  if (!shape(model)) return shape.errors!.map(e => ({
    severity: 'error', code: 'SCHEMA', cards: [], message: `${e.instancePath} ${e.message}`,
  }))

  const diagnostics: Diagnostic[] = []
  function error(card: Card | undefined, message: string) {
    diagnostics.push({ severity: 'error', code: 'INVALID_MODEL', cards: card ? [card.id] : [], message })
  }
  const ids = new Set<string>()
  for (const card of cards(model)) {
    if (ids.has(card.id)) error(card, 'Duplicate card id')
    ids.add(card.id)
    for (const ref of card.source ?? []) {
      if (![ref.occurrence, ref.pageVersion].every(Number.isSafeInteger)) error(card, 'Unsafe source reference')
    }
  }

  function actor(id: string, card?: Card) {
    if (!model.actors.some(a => a.id === id)) error(card, `Unknown actor ${id}`)
  }
  function type(t: Type, card: Card) {
    if (t.kind === 'int' && (t.min > t.max || t.max - t.min > 16)) error(card, 'Invalid integer range')
    if (t.kind === 'enum' && new Set(t.values).size !== t.values.length) error(card, 'Duplicate enum member')
  }
  for (const v of model.vars) {
    if (v.scope !== 'shared') actor(v.scope, v)
    else if (!v.durable) error(v, 'A shared variable must be durable')
    for (const id of [...v.readers, ...v.writers]) actor(id, v)
    type(v.type, v)
    if (!inRange(v.type, v.init)) error(v, 'Invalid initial value')
  }
  for (const timer of model.timers) actor(timer.actor, timer)
  for (const id of [...model.faults.lose, ...model.faults.duplicate]) {
    if (!model.messages.some(m => m.id === id)) error(undefined, `Unknown message ${id}`)
  }
  for (const id of model.faults.crash) actor(id)
  for (const p of model.faults.pause) actor(p.actor)

  const reads = new Set<string>()
  const sends = new Set<string>()
  type Kind = Type['kind']
  function expression(e: Expr, ctx: Context, expected?: Kind): Kind | undefined {
    const { card, actor, mode, message } = ctx
    let kind: Kind | undefined
    if ('lit' in e) {
      kind = typeof e.lit === 'number' ? 'int' : typeof e.lit === 'string' ? 'enum' : 'bool'
    } else if ('param' in e) {
      if (mode === 'rule' || !model.params.some(p => p.id === e.param)) error(card, `Invalid param ${e.param}`)
      kind = 'int'
    } else if ('now' in e) {
      if (mode) error(card, 'A rule or maxDelay cannot read the clock')
      kind = 'int'
    } else if ('var' in e) {
      const v = model.vars.find(v => v.id === e.var)
      if (!v || mode === 'delay' || (actor && !readable(v, actor))) error(card, `Cannot read ${e.var}`)
      reads.add(e.var)
      kind = v?.type.kind
    } else if ('field' in e) {
      kind = message?.fields.find(f => f.name === e.field)?.type.kind
      if (!kind) error(card, `Invalid field ${e.field}`)
    } else {
      switch (e.op) {
        case 'not': case 'and': case 'or':
          for (const arg of e.args) expression(arg, ctx, 'bool')
          kind = 'bool'
          break
        case 'eq': case 'ne':
          expression(e.args[1], ctx, expression(e.args[0], ctx))
          kind = 'bool'
          break
        case 'ite':
          expression(e.args[0], ctx, 'bool')
          kind = expression(e.args[1], ctx)
          expression(e.args[2], ctx, kind)
          break
        default:
          for (const arg of e.args) expression(arg, ctx, 'int')
          kind = ['lt', 'le', 'gt', 'ge'].includes(e.op) ? 'bool' : 'int'
      }
    }
    if (expected && kind && kind !== expected) error(card, `Expected ${expected}, got ${kind}`)
    return kind
  }

  for (const m of model.messages) {
    actor(m.from, m)
    actor(m.to, m)
    for (const f of m.fields) type(f.type, m)
    if (new Set(m.fields.map(f => f.name)).size !== m.fields.length) error(m, 'Duplicate field name')
    const before = diagnostics.length
    expression(m.maxDelay, { card: m, mode: 'delay' }, 'int')
    if (diagnostics.length === before) {
      try {
        const delay = evaluate(m.maxDelay, model) as number
        if (delay < 0 || delay > 4) error(m, 'Delay outside 0..4')
      } catch (e) {
        if (!(e instanceof RangeError)) throw e
        error(m, e.message)
      }
    }
  }

  const received = (trigger?: Trigger) => trigger?.on === 'receive'
    ? model.messages.find(m => m.id === trigger.message) : undefined
  for (const t of model.transitions) {
    actor(t.actor, t)
    const ctx = { card: t, actor: t.actor, message: received(t.trigger) }
    const timer = (id: string) => {
      if (!model.timers.some(k => k.id === id && k.actor === t.actor)) error(t, `Invalid timer ${id}`)
    }
    if (t.trigger.on === 'receive' && ctx.message?.to !== t.actor) error(t, 'Invalid recipient')
    if (t.trigger.on === 'timeout') timer(t.trigger.timer)
    expression(t.guard, ctx, 'bool')
    const writes = new Set<string>()
    for (const effect of t.effects) {
      if ('set' in effect) {
        const v = model.vars.find(v => v.id === effect.set)
        if (!v || ((v.scope === 'shared' || v.scope !== t.actor) && !v.writers.includes(t.actor))) {
          error(t, `Cannot write ${effect.set}`)
        }
        if (writes.has(effect.set)) error(t, `Multiple writes to ${effect.set}`)
        writes.add(effect.set)
        expression(effect.to, ctx, v?.type.kind)
      } else if ('send' in effect) {
        const m = model.messages.find(m => m.id === effect.send)
        sends.add(effect.send)
        if (!m || m.from !== t.actor) error(t, `Cannot send ${effect.send}`)
        const fields = Object.entries(effect.fields ?? {})
        if (fields.length !== m?.fields.length) error(t, 'Incorrect number of fields')
        for (const [name, value] of fields) {
          const field = m?.fields.find(f => f.name === name)
          if (!field) error(t, `Unexpected field ${name}`)
          expression(value, ctx, field?.type.kind)
        }
      } else if ('startTimer' in effect) {
        timer(effect.startTimer)
        expression(effect.after, ctx, 'int')
      } else timer(effect.cancelTimer)
    }
  }

  const used = new Set<string>()
  for (const d of model.decisions) {
    actor(d.actor, d)
    const trigger = model.transitions.find(t => t.id === d.options[0])?.trigger
    for (const id of d.options) {
      const t = model.transitions.find(t => t.id === id)
      if (!t || t.actor !== d.actor || canonical(trigger) !== canonical(t.trigger)) error(d, `Invalid option ${id}`)
      if (used.has(id)) error(d, `Repeated option ${id}`)
      used.add(id)
    }
    const policy = d.policy
    if (policy) {
      for (const entry of policy.kind === 'rules' ? policy.rules : policy.entries) {
        if (!d.options.includes(entry.choose)) error(d, `Unknown choice ${entry.choose}`)
        if ('when' in entry) {
          expression(entry.when, { card: d, actor: d.actor, message: received(trigger), mode: 'rule' }, 'bool')
        }
      }
    }
  }
  for (const q of model.requirements) {
    if (q.kind === 'safety' ? 'by' in q : q.by !== undefined && (!Number.isSafeInteger(q.by) || q.by > model.horizon)) {
      error(q, 'Invalid requirement deadline')
    }
    expression(q.predicate, { card: q }, 'bool')
  }
  for (const v of model.vars) {
    if (!reads.has(v.id)) diagnostics.push({ severity: 'warning', code: 'UNREAD_VARIABLE', cards: [v.id], message: 'Variable never read' })
  }
  for (const m of model.messages) {
    if (!sends.has(m.id)) diagnostics.push({ severity: 'warning', code: 'UNSENT_MESSAGE', cards: [m.id], message: 'Message never sent' })
  }
  return diagnostics
}
