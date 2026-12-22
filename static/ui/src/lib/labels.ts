/** Plain-word labels for engine ids and values, taken only from the model's own cards. */
import type { Model, ObsEvent, Value } from '@contract'

export interface Labeler {
  /** Label of any card by id; the id itself when no card has it. */
  label(id: string): string
  value(v: Value): string
  /** "Order phase: idle → waiting" */
  change(varId: string, from: Value, to: Value): string
  /** "At tick 0 the Checkout service: Send the payment request" */
  observation(ev: ObsEvent, actorId: string): string
  /** "The Payment timer fires at tick 3" */
  trigger(t: { via: string; message?: { type: string }; timer?: string; at: number }): string
  /** "Order phase is idle, Requests sent is 0" */
  snapshot(vals: Record<string, Value>): string
}

export function makeLabeler(model: Model): Labeler {
  const labels = new Map<string, string>()
  for (const list of [model.params, model.actors, model.vars, model.messages, model.timers, model.transitions, model.decisions, model.requirements]) {
    for (const c of list) labels.set(c.id, c.label)
  }
  const label = (id: string) => labels.get(id) ?? id
  const value = (v: Value) => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v))
  const change = (id: string, from: Value, to: Value) => `${label(id)}: ${value(from)} → ${value(to)}`
  return {
    label,
    value,
    change,
    observation(ev, actorId) {
      const changed = Object.keys(ev.after).filter((k) => ev.before[k] !== ev.after[k])
      const what =
        ev.via === 'deliver' && ev.message
          ? `receives ${label(ev.message.type)} → ${label(ev.transition)}`
          : ev.via === 'timeout' && ev.timer
            ? `${label(ev.timer)} fires → ${label(ev.transition)}`
            : label(ev.transition)
      const tail = changed.length ? ` (${changed.map((k) => change(k, ev.before[k] as Value, ev.after[k] as Value)).join('; ')})` : ''
      return `At tick ${ev.at}, ${label(actorId)}: ${what}${tail}`
    },
    trigger(t) {
      if (t.via === 'timeout' && t.timer) return `${label(t.timer)} fires at tick ${t.at}`
      if (t.via === 'deliver' && t.message) return `${label(t.message.type)} arrives at tick ${t.at}`
      return `At tick ${t.at}`
    },
    snapshot(vals) {
      return Object.entries(vals)
        .map(([k, v]) => `${label(k)} is ${value(v)}`)
        .join(', ')
    },
  }
}
