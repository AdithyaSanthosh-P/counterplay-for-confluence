/**
 * The step table, transition application and requirement tests: contract sections 3 and 4.
 * Everything here is pure.
 */
import type { Decision, InFlightMessage, Model, ObsEvent, State, StepKind, Transition, Type, Value } from '../contract'
import { canonicalJson } from './canonical'
import { EvalRangeError, evalExpr, type EvalEnv } from './expr'

export const KIND_ORDER: StepKind[] = ['act', 'timeout', 'expire', 'recover', 'recovered', 'deliver', 'ignore', 'env', 'resume', 'lose', 'duplicate', 'crash', 'pause', 'tick']

export const MAX_INFLIGHT = 4

/** A model prepared for exploration. */
export interface Ctx {
  model: Model
  params: Record<string, number>
  maxDelay: Record<string, number>
  actorIds: string[]
  varIds: string[]
  timerIds: string[]
  timerOwner: Record<string, string>
  msgTo: Record<string, string>
  msgFieldTypes: Record<string, { name: string; type: Type }[]>
  varType: Record<string, Type>
  transitions: Transition[]
  transIndex: Map<string, number>
  decisionOf: Map<string, Decision>
  readable: Record<string, string[]>
  pauseTicks: Map<string, number>
  lose: Set<string>
  duplicate: Set<string>
  crash: Set<string>
  label: Map<string, string>
  /** Per var, its value as a small non-negative number for state keys (bool 1/0, int minus its minimum, enum member index). */
  varCode: ((v: Value) => number)[]
  varIndex: Map<string, number>
  /** Interned message keys (msgKey), so a message is one number in a state key. Grows during exploration; deterministic. */
  msgIds: Map<string, number>
  /** Message object to its interned id, for this model only. */
  msgIdOf: WeakMap<object, number>
  /** Per transition: the occurrence id of an internal, env or restart trigger (contract section 4, "Who picks what"). */
  occOf: string[]
  /** Per transition: the decision it is an option of. */
  decOf: (Decision | undefined)[]
}

export function compile(model: Model): Ctx {
  const params: Record<string, number> = {}
  for (const p of model.params) params[p.id] = p.value
  const maxDelay: Record<string, number> = {}
  for (const m of model.messages) maxDelay[m.id] = evalExpr(m.maxDelay, { vals: {}, params, now: 0 }) as number
  const decisionOf = new Map<string, Decision>()
  for (const d of model.decisions) for (const o of d.options) decisionOf.set(o, d)
  const readable: Record<string, string[]> = {}
  for (const a of model.actors) readable[a.id] = model.vars.filter((v) => v.scope === a.id || v.readers.includes(a.id)).map((v) => v.id)
  const label = new Map<string, string>()
  for (const c of [...model.params, ...model.actors, ...model.vars, ...model.messages, ...model.timers, ...model.transitions, ...model.decisions, ...model.requirements])
    label.set(c.id, c.label)
  return {
    model,
    params,
    maxDelay,
    actorIds: model.actors.map((a) => a.id),
    varIds: model.vars.map((v) => v.id),
    timerIds: model.timers.map((t) => t.id),
    timerOwner: Object.fromEntries(model.timers.map((t) => [t.id, t.actor])),
    msgTo: Object.fromEntries(model.messages.map((m) => [m.id, m.to])),
    msgFieldTypes: Object.fromEntries(model.messages.map((m) => [m.id, m.fields])),
    varType: Object.fromEntries(model.vars.map((v) => [v.id, v.type])),
    transitions: model.transitions,
    transIndex: new Map(model.transitions.map((t, i) => [t.id, i])),
    decisionOf,
    readable,
    pauseTicks: new Map(model.faults.pause.map((p) => [p.actor, p.maxTicks])),
    lose: new Set(model.faults.lose),
    duplicate: new Set(model.faults.duplicate),
    crash: new Set(model.faults.crash),
    label,
    varCode: model.vars.map((v) => {
      const t = v.type
      if (t.kind === 'bool') return (x: Value) => (x ? 1 : 0)
      if (t.kind === 'int') return (x: Value) => (x as number) - t.min
      const index = new Map(t.values.map((m, i) => [m, i]))
      return (x: Value) => index.get(x as string)!
    }),
    varIndex: new Map(model.vars.map((v, i) => [v.id, i])),
    msgIds: new Map(),
    msgIdOf: new WeakMap(),
    occOf: model.transitions.map((t) => (decisionOf.get(t.id) ? `d:${decisionOf.get(t.id)!.id}` : `t:${t.id}`)),
    decOf: model.transitions.map((t) => decisionOf.get(t.id)),
  }
}

export function initialState(ctx: Ctx): State {
  const m = ctx.model
  return {
    now: 0,
    vals: Object.fromEntries(m.vars.map((v) => [v.id, v.init])),
    timers: Object.fromEntries(m.timers.map((t) => [t.id, null])),
    inflight: [],
    paused: Object.fromEntries(m.actors.map((a) => [a.id, null])),
    recovering: Object.fromEntries(m.actors.map((a) => [a.id, false])),
    faultsUsed: 0,
  }
}

// --- canonical messages and state keys ---------------------------------------------------

/** Canonical JSON of a message's fields, computed once per fields object (fields are never mutated). */
const fieldsCache = new WeakMap<Record<string, Value>, string>()
export function fieldsJson(f: Record<string, Value>): string {
  let j = fieldsCache.get(f)
  if (j === undefined) {
    j = canonicalJson(f)
    fieldsCache.set(f, j)
  }
  return j
}

/** Identifies a message by type, sentAt and fields (interchangeable messages share it). */
const msgKeyCache = new WeakMap<object, string>()
export function msgKey(m: { type: string; fields: Record<string, Value>; sentAt: number }): string {
  let k = msgKeyCache.get(m)
  if (k === undefined) {
    k = `${m.type}\u0001${m.sentAt}\u0001${fieldsJson(m.fields)}`
    msgKeyCache.set(m, k)
  }
  return k
}

/** Canonical order of in-flight messages: by type, then sentAt, then the JSON of fields with keys sorted. */
export function compareMsg(a: InFlightMessage, b: InFlightMessage): number {
  if (a.type !== b.type) return a.type < b.type ? -1 : 1
  if (a.sentAt !== b.sentAt) return a.sentAt - b.sentAt
  const fa = fieldsJson(a.fields)
  const fb = fieldsJson(b.fields)
  return fa === fb ? 0 : fa < fb ? -1 : 1
}

/** Codes below this are one UTF-16 unit; larger numbers (or negatives) are spelled out between two markers. */
const SMALL = 0xc000
const BIG_OPEN = 0xc001
const BIG_CLOSE = 0xc002

function code(out: number[], n: number): void {
  if (n >= 0 && n < SMALL) out.push(n)
  else {
    out.push(BIG_OPEN)
    for (const ch of String(n)) out.push(ch.charCodeAt(0))
    out.push(BIG_CLOSE)
  }
}

/** A message as one number: its key (type, sentAt, fields) interned per model. */
function msgId(ctx: Ctx, m: InFlightMessage): number {
  let id = ctx.msgIdOf.get(m)
  if (id === undefined) {
    const k = msgKey(m)
    id = ctx.msgIds.get(k)
    if (id === undefined) {
      id = ctx.msgIds.size
      ctx.msgIds.set(k, id)
    }
    ctx.msgIdOf.set(m, id)
  }
  return id
}

/**
 * A canonical string for a state: equal exactly when the states are the same (contract section 3). States of one
 * model share their record keys, so every slot has a fixed position: clock, each var, each timer (0 when not
 * running, else expiry + 1), each actor's pause start (0 or start + 1) and recovering flag, faults used, then the
 * in-flight messages in canonical order as interned ids. Each number is one UTF-16 unit, or spelled out between
 * markers when large, so the encoding is unambiguous and the string is short and flat.
 */
export function stateKey(ctx: Ctx, s: State): string {
  const out: number[] = []
  code(out, s.now)
  const vals = s.vals
  const ids = ctx.varIds
  for (let i = 0; i < ids.length; i++) code(out, ctx.varCode[i]!(vals[ids[i]!]!))
  for (const t of ctx.timerIds) {
    const at = s.timers[t]
    code(out, at === null || at === undefined ? 0 : at + 1)
  }
  for (const a of ctx.actorIds) {
    const p = s.paused[a]
    code(out, p === null || p === undefined ? 0 : p + 1)
    out.push(s.recovering[a] ? 1 : 0)
  }
  code(out, s.faultsUsed)
  for (const m of s.inflight) code(out, msgId(ctx, m))
  return String.fromCharCode(...out)
}

// --- moves --------------------------------------------------------------------------------

/** One enabled step, before it is applied. */
export interface Move {
  kind: StepKind
  /** Transition index, for act, env, timeout, deliver and recover. */
  t?: number
  actor?: string
  timer?: string
  msg?: InFlightMessage
  urgent: boolean
  /** The decision the transition is an option of. */
  decision?: string
  /** Identifies the trigger occurrence; options of one decision for one occurrence share it. */
  occ?: string
  /** The guard could not be evaluated (range error): the step counts as enabled, but has no successor. */
  guardError?: string
}

const active = (s: State, a: string) => s.paused[a] === null
const ready = (s: State, a: string) => s.paused[a] === null && !s.recovering[a]

function env(ctx: Ctx, s: State, fields?: Record<string, Value>): EvalEnv {
  return { vals: s.vals, params: ctx.params, now: s.now, fields }
}

type GuardResult = true | false | string

function guard(ctx: Ctx, e: EvalEnv, t: Transition): GuardResult {
  try {
    return evalExpr(t.guard, e) === true
  } catch (e) {
    if (e instanceof EvalRangeError) return `Guard of "${t.label}" cannot be evaluated: ${e.message}.`
    throw e
  }
}

function distinctInflight(s: State): InFlightMessage[] {
  const out: InFlightMessage[] = []
  for (const m of s.inflight) {
    const last = out[out.length - 1]
    if (last && compareMsg(last, m) === 0) continue
    out.push(m)
  }
  return out
}

/**
 * Every enabled step in state `s`, in the successor order of contract 5.1, with `tick` last when enabled.
 * Decision options appear as individual moves sharing `decision` and `occ`; operations filter them.
 * A standalone env transition whose application would leave the state unchanged is not listed (CR-008).
 */
export function enumerate(ctx: Ctx, s: State): Move[] {
  const act: Move[] = []
  const timeout: Move[] = []
  const recover: Move[] = []
  const deliver: Move[] = []
  const envs: Move[] = []
  const msgs = distinctInflight(s)
  const base: EvalEnv = { vals: s.vals, params: ctx.params, now: s.now }
  let timerFired: Set<string> | undefined
  let msgHandled: Set<string> | undefined
  let restartFired: Set<string> | undefined
  let anyUrgent = false

  const transitions = ctx.transitions
  for (let i = 0; i < transitions.length; i++) {
    const t = transitions[i]!
    const a = t.actor
    const dec = ctx.decOf[i]
    const push = (list: Move[], kind: StepKind, g: GuardResult, urgent: boolean, occ: string, timer?: string, msg?: InFlightMessage) => {
      const mv: Move = { kind, t: i, actor: a, urgent, occ }
      if (timer !== undefined) mv.timer = timer
      if (msg) mv.msg = msg
      if (dec) mv.decision = dec.id
      if (typeof g === 'string') mv.guardError = g
      if (urgent) anyUrgent = true
      list.push(mv)
    }
    switch (t.trigger.on) {
      case 'internal': {
        if (!ready(s, a)) break
        const g = guard(ctx, base, t)
        if (g !== false) push(act, 'act', g, true, ctx.occOf[i]!)
        break
      }
      case 'env': {
        if (!ready(s, a)) break
        const g = guard(ctx, base, t)
        if (g === false) break
        // CR-008: a standalone env transition that would leave the state unchanged is not enabled.
        // Decision options are exempt, so every point of an information set keeps the same options.
        if (g === true && !dec && wouldChangeNothing(ctx, s, base, t)) break
        push(envs, 'env', g, false, ctx.occOf[i]!)
        break
      }
      case 'timeout': {
        const k = t.trigger.timer
        const at = s.timers[k]
        if (ready(s, a) && at !== null && at !== undefined && s.now >= at) {
          const g = guard(ctx, base, t)
          if (g === false) break
          ;(timerFired ??= new Set()).add(k)
          push(timeout, 'timeout', g, true, `k:${k}`, k)
        }
        break
      }
      case 'receive': {
        const type = t.trigger.message
        const to = ctx.msgTo[type]!
        if (!ready(s, to) || to !== a) break
        for (const m of msgs) {
          if (m.type !== type) continue
          const g = guard(ctx, { vals: s.vals, params: ctx.params, now: s.now, fields: m.fields }, t)
          if (g === false) continue
          const key = msgKey(m)
          ;(msgHandled ??= new Set()).add(key)
          push(deliver, 'deliver', g, s.now - m.sentAt >= ctx.maxDelay[m.type]!, `m:${key}`, undefined, m)
        }
        break
      }
      case 'restart':
        if (s.recovering[a] && active(s, a)) {
          const g = guard(ctx, base, t)
          if (g === false) break
          ;(restartFired ??= new Set()).add(a)
          push(recover, 'recover', g, true, ctx.occOf[i]!)
        }
        break
    }
  }

  // Successor order of contract 5.1: act, timeout, expire, recover, recovered, deliver, ignore, env, resume, lose, duplicate, crash, pause, tick.
  const out: Move[] = act
  for (const m of timeout) out.push(m)
  for (const k of ctx.timerIds) {
    const at = s.timers[k]
    const owner = ctx.timerOwner[k]!
    if (at !== null && at !== undefined && s.now >= at && ready(s, owner) && !timerFired?.has(k)) {
      out.push({ kind: 'expire', timer: k, actor: owner, urgent: true })
      anyUrgent = true
    }
  }
  for (const m of recover) out.push(m)
  for (const a of ctx.actorIds) {
    if (s.recovering[a] && active(s, a) && !restartFired?.has(a)) {
      out.push({ kind: 'recovered', actor: a, urgent: true })
      anyUrgent = true
    }
  }
  for (const m of deliver) out.push(m)
  for (const m of msgs) {
    const to = ctx.msgTo[m.type]!
    if (ready(s, to) && !msgHandled?.has(msgKey(m))) {
      const urgent = s.now - m.sentAt >= ctx.maxDelay[m.type]!
      out.push({ kind: 'ignore', msg: m, actor: to, urgent })
      if (urgent) anyUrgent = true
    }
  }
  for (const m of envs) out.push(m)
  for (const a of ctx.actorIds) {
    const p = s.paused[a]
    if (p !== null && p !== undefined) {
      const urgent = s.now - p >= (ctx.pauseTicks.get(a) ?? 0)
      out.push({ kind: 'resume', actor: a, urgent })
      if (urgent) anyUrgent = true
    }
  }
  if (s.faultsUsed < ctx.model.faults.budget) {
    for (const m of msgs) if (ctx.lose.has(m.type)) out.push({ kind: 'lose', msg: m, urgent: false })
    for (const m of msgs) if (ctx.duplicate.has(m.type)) out.push({ kind: 'duplicate', msg: m, urgent: false })
    for (const a of ctx.actorIds) if (ctx.crash.has(a) && active(s, a)) out.push({ kind: 'crash', actor: a, urgent: false })
    for (const a of ctx.actorIds) if (ctx.pauseTicks.has(a) && active(s, a)) out.push({ kind: 'pause', actor: a, urgent: false })
  }
  if (s.now < ctx.model.horizon && !anyUrgent) out.push({ kind: 'tick', urgent: false })
  return out
}

/** True when no urgent step is enabled. */
export function isBoundary(ctx: Ctx, s: State): boolean {
  return !enumerate(ctx, s).some((m) => m.urgent)
}

// --- application --------------------------------------------------------------------------

export interface Applied {
  state: State
  set: { var: string; from: Value; to: Value }[]
  sent: { type: string; fields: Record<string, Value> }[]
  /** Vars named by `set` effects, in effect order (for `cards`). */
  written: string[]
  /** Timers started or cancelled, in effect order. */
  timersTouched: string[]
  error?: { code: 'RANGE_ERROR' | 'INFLIGHT_OVERFLOW'; detail: string }
}

function removeOne(list: InFlightMessage[], m: InFlightMessage): void {
  const i = list.findIndex((x) => compareMsg(x, m) === 0)
  if (i >= 0) list.splice(i, 1)
}

function insertSorted(list: InFlightMessage[], m: InFlightMessage): void {
  let i = list.length
  while (i > 0 && compareMsg(list[i - 1]!, m) > 0) i--
  list.splice(i, 0, m)
}

function inType(t: Type, v: Value): boolean {
  if (t.kind === 'bool') return typeof v === 'boolean'
  if (t.kind === 'int') return typeof v === 'number' && Number.isSafeInteger(v) && v >= t.min && v <= t.max
  return typeof v === 'string' && t.values.includes(v)
}

const show = (v: Value) => (typeof v === 'string' ? v : String(v))

function rangeText(t: Type): string {
  return t.kind === 'int' ? `${t.min}..${t.max}` : t.kind === 'enum' ? t.values.join(', ') : 'true, false'
}

/**
 * A shallow copy. States are never mutated once created, so a successor shares every record it does not change;
 * a step that changes a record replaces it with a copy first (copy-on-write).
 */
function shallow(s: State): State {
  return { now: s.now, vals: s.vals, timers: s.timers, inflight: s.inflight, paused: s.paused, recovering: s.recovering, faultsUsed: s.faultsUsed }
}

function without(list: InFlightMessage[], m: InFlightMessage): InFlightMessage[] {
  const out = list.slice()
  removeOne(out, m)
  return out
}

/** Applies a transition (steps 1 to 5 of contract section 4); `consume` returns the state after step 1. */
function applyTransition(ctx: Ctx, s: State, t: Transition, consume: (n: State) => State, fields?: Record<string, Value>): Applied {
  const n = consume(shallow(s))
  const res: Applied = { state: n, set: [], sent: [], written: [], timersTouched: [] }
  const e = env(ctx, n, fields)
  const fail = (detail: string): Applied => ({ ...res, error: { code: 'RANGE_ERROR', detail } })
  try {
    const sets: [string, Value][] = []
    const sends: { type: string; fields: Record<string, Value> }[] = []
    const timerOps: [string, number | null][] = []
    for (const eff of t.effects) {
      if ('set' in eff) {
        res.written.push(eff.set)
        sets.push([eff.set, evalExpr(eff.to, e)])
      } else if ('send' in eff) {
        const fv: Record<string, Value> = {}
        for (const [k, x] of Object.entries(eff.fields ?? {})) fv[k] = evalExpr(x, e)
        sends.push({ type: eff.send, fields: fv })
      } else if ('startTimer' in eff) {
        res.timersTouched.push(eff.startTimer)
        const after = evalExpr(eff.after, e) as number
        if (after < 0) return fail(`"${ctx.label.get(t.id)}" starts "${ctx.label.get(eff.startTimer)}" after ${after}, below 0.`)
        const at = n.now + after
        if (!Number.isSafeInteger(at)) return fail(`"${ctx.label.get(t.id)}" starts "${ctx.label.get(eff.startTimer)}" outside the safe-integer range.`)
        timerOps.push([eff.startTimer, at])
      } else {
        res.timersTouched.push(eff.cancelTimer)
        timerOps.push([eff.cancelTimer, null])
      }
    }
    for (const [v, val] of sets) {
      const from = n.vals[v]!
      if (from !== val) res.set.push({ var: v, from, to: val })
    }
    if (sets.length) n.vals = { ...n.vals }
    for (const [v, val] of sets) {
      if (!inType(ctx.varType[v]!, val))
        return fail(`"${ctx.label.get(t.id)}" sets "${ctx.label.get(v)}" to ${show(val)}, outside ${rangeText(ctx.varType[v]!)}.`)
      n.vals[v] = val
    }
    if (sends.length && n.inflight === s.inflight) n.inflight = s.inflight.slice()
    for (const m of sends) {
      for (const f of ctx.msgFieldTypes[m.type]!) {
        const val = m.fields[f.name]!
        if (!inType(f.type, val)) return fail(`"${ctx.label.get(t.id)}" sends "${ctx.label.get(m.type)}" with ${f.name} = ${show(val)}, outside ${rangeText(f.type)}.`)
      }
      res.sent.push(m)
      insertSorted(n.inflight, { type: m.type, fields: m.fields, sentAt: n.now })
    }
    if (timerOps.length) {
      if (n.timers === s.timers) n.timers = { ...s.timers }
      for (const [k, at] of timerOps) n.timers[k] = at
    }
  } catch (err) {
    if (err instanceof EvalRangeError) return fail(`"${ctx.label.get(t.id)}" cannot be evaluated: ${err.message}.`)
    throw err
  }
  if (n.inflight.length > MAX_INFLIGHT)
    return { ...res, error: { code: 'INFLIGHT_OVERFLOW', detail: `"${ctx.label.get(t.id)}" would put a ${n.inflight.length}th message in flight; at most ${MAX_INFLIGHT} are allowed.` } }
  return res
}

/**
 * True exactly when applying env transition `t` in `s` (steps 1 to 5) would succeed and produce `s` again (CR-008),
 * decided without building the successor. Env consumes nothing, so the state is unchanged when nothing is sent, every
 * set writes the value already there (which is then in range) and every timer ends where it was. Any effect that would
 * raise a range error makes this false, so the step stays enabled and section 6 applies when it is taken.
 */
function wouldChangeNothing(ctx: Ctx, s: State, e: EvalEnv, t: Transition): boolean {
  let timers: Map<string, number | null> | undefined
  try {
    for (const eff of t.effects) {
      if ('send' in eff) return false
      if ('set' in eff) {
        if (evalExpr(eff.to, e) !== s.vals[eff.set]) return false
      } else if ('startTimer' in eff) {
        const after = evalExpr(eff.after, e) as number
        const at = s.now + after
        if (after < 0 || !Number.isSafeInteger(at)) return false
        ;(timers ??= new Map()).set(eff.startTimer, at)
      } else (timers ??= new Map()).set(eff.cancelTimer, null)
    }
  } catch (err) {
    if (err instanceof EvalRangeError) return false
    throw err
  }
  if (timers) for (const [k, at] of timers) if (at !== s.timers[k]) return false
  return true
}

/** Shared empty lists for steps that set, send and touch nothing; frozen, so nobody can add to them. */
const NONE = Object.freeze([]) as never[]
const plain = (n: State): Applied => ({ state: n, set: NONE, sent: NONE, written: NONE, timersTouched: NONE })

export function applyMove(ctx: Ctx, s: State, mv: Move): Applied {
  if (mv.guardError) return { ...plain(s), error: { code: 'RANGE_ERROR', detail: mv.guardError } }
  switch (mv.kind) {
    case 'act':
    case 'env':
      return applyTransition(ctx, s, ctx.transitions[mv.t!]!, (n) => n)
    case 'timeout':
      return applyTransition(ctx, s, ctx.transitions[mv.t!]!, (n) => ((n.timers = { ...n.timers, [mv.timer!]: null }), n))
    case 'deliver':
      return applyTransition(ctx, s, ctx.transitions[mv.t!]!, (n) => ((n.inflight = without(n.inflight, mv.msg!)), n), mv.msg!.fields)
    case 'recover':
      return applyTransition(ctx, s, ctx.transitions[mv.t!]!, (n) => ((n.recovering = { ...n.recovering, [mv.actor!]: false }), n))
    case 'expire': {
      const n = shallow(s)
      n.timers = { ...s.timers, [mv.timer!]: null }
      return plain(n)
    }
    case 'ignore': {
      const n = shallow(s)
      n.inflight = without(s.inflight, mv.msg!)
      return plain(n)
    }
    case 'recovered': {
      const n = shallow(s)
      n.recovering = { ...s.recovering, [mv.actor!]: false }
      return plain(n)
    }
    case 'resume': {
      const n = shallow(s)
      n.paused = { ...s.paused, [mv.actor!]: null }
      return plain(n)
    }
    case 'lose': {
      const n = shallow(s)
      n.inflight = without(s.inflight, mv.msg!)
      n.faultsUsed += 1
      return plain(n)
    }
    case 'duplicate': {
      const n = shallow(s)
      n.inflight = s.inflight.slice()
      insertSorted(n.inflight, { ...mv.msg! })
      n.faultsUsed += 1
      const res = plain(n)
      if (n.inflight.length > MAX_INFLIGHT)
        return { ...res, error: { code: 'INFLIGHT_OVERFLOW', detail: `Duplicating "${ctx.label.get(mv.msg!.type)}" would put a ${n.inflight.length}th message in flight; at most ${MAX_INFLIGHT} are allowed.` } }
      return res
    }
    case 'crash': {
      const a = mv.actor!
      const n = shallow(s)
      n.vals = { ...s.vals }
      n.timers = { ...s.timers }
      n.recovering = { ...s.recovering }
      const res: Applied = { state: n, set: [], sent: NONE, written: NONE, timersTouched: NONE }
      for (const v of ctx.model.vars) {
        if (v.scope === a && !v.durable && n.vals[v.id] !== v.init) {
          res.set.push({ var: v.id, from: n.vals[v.id]!, to: v.init })
          n.vals[v.id] = v.init
        }
      }
      for (const k of ctx.timerIds) if (ctx.timerOwner[k] === a) n.timers[k] = null
      n.recovering[a] = true
      n.faultsUsed += 1
      return res
    }
    case 'pause': {
      const n = shallow(s)
      n.paused = { ...s.paused, [mv.actor!]: n.now }
      n.faultsUsed += 1
      return plain(n)
    }
    case 'tick': {
      const n = shallow(s)
      n.now += 1
      return plain(n)
    }
  }
}

// --- requirements -------------------------------------------------------------------------

export interface ReqTest {
  /** Indices of the requirements violated at the state. */
  violated: number[]
  /** A predicate that could not be evaluated. */
  error?: string
}

/** Requirement tests made when a state is created (contract section 4, "Requirement semantics"). */
export function testRequirements(ctx: Ctx, s: State): ReqTest {
  const out: ReqTest = { violated: [] }
  let boundary: boolean | undefined
  const reqs = ctx.model.requirements
  const e = env(ctx, s)
  for (let i = 0; i < reqs.length; i++) {
    const r = reqs[i]!
    if (r.kind === 'completion') {
      const by = r.by ?? ctx.model.horizon
      if (s.now !== by) continue
      if (boundary === undefined) boundary = isBoundary(ctx, s)
      if (!boundary) continue
    }
    try {
      if (evalExpr(r.predicate, e) !== true) out.violated.push(i)
    } catch (err) {
      if (!(err instanceof EvalRangeError)) throw err
      out.error ??= `Requirement "${r.label}" cannot be evaluated: ${err.message}.`
    }
  }
  return out
}

// --- observation --------------------------------------------------------------------------

const VIA: Partial<Record<StepKind, ObsEvent['via']>> = { act: 'act', env: 'env', timeout: 'timeout', deliver: 'deliver', recover: 'recover' }

export function readableSnapshot(ctx: Ctx, actor: string, s: State): Record<string, Value> {
  const out: Record<string, Value> = {}
  for (const v of ctx.readable[actor]!) out[v] = s.vals[v]!
  return out
}

/** The event `actor` observes for move `mv`, or null when it observes nothing. */
export function observe(ctx: Ctx, actor: string, before: State, mv: Move, after: State): ObsEvent | null {
  if (mv.t === undefined) return null
  const t = ctx.transitions[mv.t]!
  if (t.actor !== actor) return null
  const ev: ObsEvent = { at: before.now, via: VIA[mv.kind]!, transition: t.id, before: readableSnapshot(ctx, actor, before), after: readableSnapshot(ctx, actor, after) }
  if (mv.msg) ev.message = { type: mv.msg.type, fields: mv.msg.fields }
  if (mv.timer) ev.timer = mv.timer
  return ev
}

export const viaOf = (kind: StepKind): ObsEvent['via'] | undefined => VIA[kind]
