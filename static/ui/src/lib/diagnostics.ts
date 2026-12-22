/**
 * Validation for the editor. The engine's own `validate` (src/engine) decides what is wrong; this file only
 * says where to show each problem and rewords the engine's message with card labels instead of ids.
 */
import type { Diagnostic, Model } from '@contract'
import { validate } from '@engine/validate'

/** The engine's diagnostics for a model. A model so malformed that validation itself throws is reported, never thrown. */
export function diagnose(model: Model): Diagnostic[] {
  try {
    return validate(model)
  } catch {
    return [{ severity: 'error', code: 'MALFORMED_MODEL', cards: [], message: 'The design is missing parts it needs, so it cannot be checked.' }]
  }
}

const FAULT_CODES = new Set(['BUDGET_RANGE', 'BAD_PAUSE', 'FAULTS_MISSING'])

/** Card ids to show a problem on; 'faults' and 'model' stand for the faults card and the design as a whole. */
export function placeOf(d: Diagnostic): string[] {
  if (d.cards.length) return d.cards
  if (FAULT_CODES.has(d.code) || /^Fault model|^Pause entry|^Two pause/.test(d.message)) return ['faults']
  return ['model']
}

const NOUNS: Record<string, string> = { Transition: 'Rule', Var: 'State', Param: 'Constant', 'Safety requirement': 'Requirement' }

/** The engine's message with each quoted card id replaced by that card's label. */
export function plainMessage(d: Diagnostic, model: Model): string {
  const labels = new Map<string, string>()
  for (const list of [model.params, model.actors, model.vars, model.messages, model.timers, model.transitions, model.decisions, model.requirements])
    for (const c of Array.isArray(list) ? list : []) if (c && typeof c.id === 'string') labels.set(c.id, c.label || c.id)
  let text = d.message.replace(/"([^"]*)"/g, (whole, id: string) => (labels.has(id) ? `“${labels.get(id)}”` : whole))
  for (const [from, to] of Object.entries(NOUNS)) if (text.startsWith(`${from} `)) text = `${to}${text.slice(from.length)}`
  return text
}
