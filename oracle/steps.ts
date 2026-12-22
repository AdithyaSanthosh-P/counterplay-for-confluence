import type {
  Decision, Diagnostic, Expr, InFlightMessage, InformationSetId, Model, ObsEvent, ScheduleStep,
  State, StepKind, TraceStep, Transition, Value,
} from '../src/contract'
import { canonical, digest, evaluate, inRange, integer, readable } from './values'

export interface Position {
  state: State
  histories: Record<string, ObsEvent[]>
}

export interface Move extends ScheduleStep {
  decision?: string
  guardError?: true
}

type ReportRange = (error: RangeError, move?: Move) => void

// Distinguish an arithmetic error from a false predicate or guard.
function test(expr: Expr, model: Model, state: State, report?: ReportRange, move?: Move) {
  try {
    return evaluate(expr, model, state, move?.message?.fields) as boolean
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
    report?.(e, move)
    return undefined
  }
}

export function initial(model: Model, solving?: string): Position {
  const tracked = model.decisions.filter(d => d.policy?.kind === 'table').map(d => d.actor)
  if (solving) tracked.push(solving)
  return {
    histories: Object.fromEntries(tracked.map(a => [a, []])),
    state: {
      now: 0,
      vals: Object.fromEntries(model.vars.map(v => [v.id, v.init])),
      timers: Object.fromEntries(model.timers.map(k => [k.id, null])),
      inflight: [],
      paused: Object.fromEntries(model.actors.map(a => [a.id, null])),
      recovering: Object.fromEntries(model.actors.map(a => [a.id, false])),
      faultsUsed: 0,
    },
  }
}

const order: StepKind[] = [
  'act', 'timeout', 'expire', 'recover', 'recovered', 'deliver', 'ignore', 'env',
  'resume', 'lose', 'duplicate', 'crash', 'pause', 'tick',
]

function compareMessages(a: InFlightMessage, b: InFlightMessage) {
  const compare = (x: string, y: string) => x < y ? -1 : x > y ? 1 : 0
  return compare(a.type, b.type) || a.sentAt - b.sentAt || compare(canonical(a.fields), canonical(b.fields))
}

// CR-008 compares physical states after all effects. Leave errors to the usual
// attempt so the offending step, original state and error priority are preserved.
function unchangedEnv(model: Model, state: State, move: Move) {
  try {
    const next = advance(model, { state, histories: {} }, traceStep(move, state.now, 0))
    return next.state.inflight.length <= 4 && canonical(next.state) === canonical(state)
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
    return false
  }
}

// Compute urgency and the fallbacks on guards alone. Policies are consulted only
// after testing for an absorbing violation, including at the horizon.
export function enabled(model: Model, state: State, report?: ReportRange, suppressedEnv?: Set<string>) {
  const { now, timers, inflight, paused, recovering, faultsUsed } = state
  const moves: Move[] = []
  let urgent = false
  const canFault = faultsUsed < model.faults.budget
  const ready = (a: string) => paused[a] === null && !recovering[a]
  function fire(t: Transition, kind: ObsEvent['via'], trigger: Partial<Move> = {}) {
    const decision = model.decisions.find(d => d.options.includes(t.id))
    const move = { kind, actor: t.actor, transition: t.id, ...trigger, ...(decision && { decision: decision.id }) }
    const guard = test(t.guard, model, state, report, move)
    if (guard === false) return false
    // An erroneous urgent choice must not make tick or a fallback available.
    moves.push(guard === undefined ? { ...move, guardError: true } : move)
    return true
  }

  for (const t of model.transitions) {
    if (!ready(t.actor)) continue
    if (t.trigger.on === 'internal' && fire(t, 'act')) urgent = true
    if (t.trigger.on === 'env') fire(t, 'env')
  }
  for (const { id: timer, actor } of model.timers) {
    const expiry = timers[timer]!
    if (!ready(actor) || expiry === null || now < expiry) continue
    urgent = true
    const start = moves.length
    for (const t of model.transitions) {
      if (t.trigger.on === 'timeout' && t.trigger.timer === timer) fire(t, 'timeout', { timer })
    }
    if (moves.length === start) moves.push({ kind: 'expire', actor, timer })
  }
  for (const { id: actor } of model.actors) {
    const since = paused[actor]!
    const pause = model.faults.pause.find(p => p.actor === actor)
    if (since !== null) {
      moves.push({ kind: 'resume', actor })
      if (now - since >= pause!.maxTicks) urgent = true
      continue
    }
    if (recovering[actor]) {
      urgent = true
      const start = moves.length
      for (const t of model.transitions) {
        if (t.actor === actor && t.trigger.on === 'restart') fire(t, 'recover')
      }
      if (moves.length === start) moves.push({ kind: 'recovered', actor })
    }
    if (canFault && model.faults.crash.includes(actor)) moves.push({ kind: 'crash', actor })
    if (canFault && pause) moves.push({ kind: 'pause', actor })
  }
  // The multiset is sorted on insertion. Equal copies give the same choice (§3).
  for (const [i, message] of inflight.entries()) {
    if (i && compareMessages(inflight[i - 1]!, message) === 0) continue
    const m = model.messages.find(m => m.id === message.type)!
    if (ready(m.to)) {
      if (now - message.sentAt >= (evaluate(m.maxDelay, model) as number)) urgent = true
      const start = moves.length
      for (const t of model.transitions) {
        if (t.trigger.on === 'receive' && t.trigger.message === m.id) fire(t, 'deliver', { message })
      }
      if (moves.length === start) moves.push({ kind: 'ignore', actor: m.to, message })
    }
    if (canFault && model.faults.lose.includes(m.id)) moves.push({ kind: 'lose', message })
    if (canFault && model.faults.duplicate.includes(m.id)) moves.push({ kind: 'duplicate', message })
  }
  // §6 stops this execution on a predicate error. Still test every other
  // applicable requirement here so a real violation isn't lost.
  let predicateError = false
  const violations = model.requirements.filter(q => {
    if (q.kind === 'completion' && (urgent || now !== (q.by ?? model.horizon))) return false
    const holds = test(q.predicate, model, state, report)
    if (holds === undefined) predicateError = true
    return holds === false
  })
  if (predicateError || violations.length) return { moves: [], violations }
  if (!urgent && now < model.horizon) moves.push({ kind: 'tick' })
  for (let i = moves.length - 1; i >= 0; i--) {
    const move = moves[i]!
    if (move.kind === 'env' && !move.decision && !move.guardError && unchangedEnv(model, state, move)) {
      suppressedEnv?.add(move.transition!)
      moves.splice(i, 1)
    }
  }

  // Timer and actor fallbacks, and messages within a transition, are already
  // in order. Stable sort interleaves transitions for different occurrences.
  const rank = (s: Move) => model.transitions.findIndex(t => t.id === s.transition)
  moves.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || rank(a) - rank(b))
  return { moves, violations }
}

function snapshot(model: Model, state: State, actor: string) {
  return Object.fromEntries(model.vars.filter(v => readable(v, actor)).map(v => [v.id, state.vals[v.id]!]))
}

function observation(model: Model, state: State, move: Move) {
  return {
    via: move.kind as ObsEvent['via'], at: state.now,
    ...(move.timer && { timer: move.timer }),
    ...(move.message && { message: { type: move.message.type, fields: move.message.fields } }),
    before: snapshot(model, state, move.actor!),
  }
}

export function information(model: Model, pos: Position, move: Move): InformationSetId {
  return { history: pos.histories[move.actor!]!, decision: move.decision!, ...observation(model, pos.state, move) }
}

export function options(d: Decision, move: Move, moves: Move[]) {
  return d.options.filter(id => moves.some(m => m.transition === id && m.message === move.message))
}

export function permitted(model: Model, pos: Position, moves: Move[], solving?: string,
  diagnostics?: Diagnostic[], report?: ReportRange) {
  return moves.filter(move => {
    if (move.guardError) return false
    if (!move.decision || move.actor === solving) return true
    const d = model.decisions.find(d => d.id === move.decision)!
    const allowed = options(d, move, moves)
    const p = d.policy
    if (p) {
      let choice: string | undefined
      if (p.kind === 'rules') {
        for (const rule of p.rules) {
          const matches = test(rule.when, model, pos.state, report, move)
          if (matches === undefined) return false
          if (matches) {
            choice = rule.choose
            break
          }
        }
      } else {
        const key = digest(information(model, pos, move))
        choice = p.entries.find(e => e.key === key)?.choose
      }
      if (choice && allowed.includes(choice)) return move.transition === choice
    } else if (allowed.length < 2) return true
    const code = p ? 'POLICY_GAP' : 'OPEN_DECISION'
    if (diagnostics && !diagnostics.some(x => x.code === code && x.cards[0] === d.id)) {
      diagnostics.push({ code, severity: p ? 'warning' : 'info', cards: [d.id],
        message: p ? 'Policy did not select an enabled option' : 'Multiple options are enabled' })
    }
    return true
  })
}

export function traceStep(move: Move, at: number, i: number): TraceStep {
  return { ...move, at, i, set: [], sent: [], cards: [], text: '' }
}

// A fresh successor per execution. Expressions can see values, clock and payload,
// all unchanged by trigger consumption. Every write goes into the fresh copy.
export function advance(model: Model, pos: Position, step: TraceStep): Position {
  const s = pos.state
  const next: State = {
    ...s, vals: { ...s.vals }, timers: { ...s.timers }, inflight: [...s.inflight],
    paused: { ...s.paused }, recovering: { ...s.recovering },
  }
  const { message, kind, transition } = step
  const actor = step.actor!
  function write(id: string, to: Value) {
    const from = s.vals[id]!
    if (from !== to) step.set.push({ var: id, from, to })
    next.vals[id] = to
  }
  if (['lose', 'duplicate', 'crash', 'pause'].includes(kind)) next.faultsUsed++
  switch (kind) {
    case 'tick': next.now++; break
    case 'timeout': case 'expire': next.timers[step.timer!] = null; break
    case 'recover': case 'recovered': next.recovering[actor] = false; break
    case 'pause': next.paused[actor] = s.now; break
    case 'resume': next.paused[actor] = null; break
    case 'deliver': case 'ignore': case 'lose': next.inflight.splice(s.inflight.indexOf(message!), 1); break
    case 'duplicate': next.inflight.push(message!); break
    case 'crash':
      for (const v of model.vars) if (v.scope === actor && !v.durable) write(v.id, v.init)
      for (const k of model.timers) if (k.actor === actor) next.timers[k.id] = null
      next.recovering[actor] = true
  }
  let histories = pos.histories
  if (transition) {
    const t = model.transitions.find(t => t.id === transition)!
    for (const effect of t.effects) {
      if ('set' in effect) {
        const value = evaluate(effect.to, model, s, message?.fields)
        const v = model.vars.find(v => v.id === effect.set)!
        if (!inRange(v.type, value)) throw new RangeError(`Value outside range of ${v.id}`)
        write(v.id, value)
      } else if ('send' in effect) {
        const m = model.messages.find(m => m.id === effect.send)!
        const fields = Object.fromEntries(m.fields.map(f => {
          const value = evaluate(effect.fields![f.name]!, model, s, message?.fields)
          if (!inRange(f.type, value)) throw new RangeError(`Value outside range of ${m.id}.${f.name}`)
          return [f.name, value]
        }))
        step.sent.push({ type: effect.send, fields })
        next.inflight.push({ type: effect.send, fields, sentAt: s.now })
      } else if ('startTimer' in effect) {
        const after = evaluate(effect.after, model, s, message?.fields) as number
        if (after < 0) throw new RangeError('Negative timer delay')
        next.timers[effect.startTimer] = integer(s.now + after)
      } else next.timers[effect.cancelTimer] = null
    }
    if (Object.hasOwn(histories, actor)) {
      const event = { ...observation(model, s, step), transition, after: snapshot(model, next, actor) }
      histories = { ...histories, [actor]: [...histories[actor]!, event] }
    }
  }
  next.inflight.sort(compareMessages)
  return { state: next, histories }
}
