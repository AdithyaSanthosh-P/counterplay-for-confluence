/**
 * attack(model): Break my fix (contract 5.5). Every mutant is a copy of the model with exactly one change.
 */
import { RESULT_SCHEMA, type Attack, type AttackResult, type Limits, type Model, type Mutation, type Trace, type UnknownCode } from '../contract'
import { check, emptyStats, ENGINE_VERSION, resolveLimits, UNKNOWN_ORDER, type Clock } from './check'
import { evalExpr } from './expr'

export interface Mutant {
  id: string
  change: Mutation
  label: string
  model: Model
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const ticks = (n: number) => `${n} tick${n === 1 ? '' : 's'}`

/** The mutants of 5.5, in group order and declaration order within each group. */
export function buildMutants(model: Model): Mutant[] {
  const out: Mutant[] = []
  const params: Record<string, number> = Object.fromEntries(model.params.map((p) => [p.id, p.value]))
  const faulty = (m: Model) => {
    if (m.faults.budget === 0) m.faults.budget = 1
  }

  // 1. params with a domain: every other value, in listed order.
  model.params.forEach((p, i) => {
    const seen = new Set<number>()
    for (const value of p.domain ?? []) {
      if (value === p.value || seen.has(value)) continue
      seen.add(value)
      const m = clone(model)
      m.params[i]!.value = value
      out.push({ id: `param:${p.id}=${value}`, change: { kind: 'param', param: p.id, from: p.value, to: value }, label: `${p.label} is ${value} instead of ${p.value}`, model: m })
    }
  })
  // 2. each message type: maxDelay + 1, when the result is at most 4.
  model.messages.forEach((msg, i) => {
    const from = evalExpr(msg.maxDelay, { vals: {}, params, now: 0 }) as number
    if (from + 1 > 4) return
    const m = clone(model)
    m.messages[i]!.maxDelay = { lit: from + 1 }
    out.push({ id: `maxDelay:${msg.id}=${from + 1}`, change: { kind: 'maxDelay', message: msg.id, from, to: from + 1 }, label: `${msg.label} may take up to ${ticks(from + 1)}`, model: m })
  })
  // 3. each message type not in lose: add it; then the same for duplicate.
  for (const msg of model.messages) {
    if (model.faults.lose.includes(msg.id)) continue
    const m = clone(model)
    m.faults.lose.push(msg.id)
    faulty(m)
    out.push({ id: `lose:${msg.id}`, change: { kind: 'addLose', message: msg.id }, label: `${msg.label} may be lost`, model: m })
  }
  for (const msg of model.messages) {
    if (model.faults.duplicate.includes(msg.id)) continue
    const m = clone(model)
    m.faults.duplicate.push(msg.id)
    faulty(m)
    out.push({ id: `duplicate:${msg.id}`, change: { kind: 'addDuplicate', message: msg.id }, label: `${msg.label} may be duplicated`, model: m })
  }
  // 4. every crash mutant, then every pause mutant.
  for (const a of model.actors) {
    if (model.faults.crash.includes(a.id)) continue
    const m = clone(model)
    m.faults.crash.push(a.id)
    faulty(m)
    out.push({ id: `crash:${a.id}`, change: { kind: 'addCrash', actor: a.id }, label: `${a.label} may crash and restart`, model: m })
  }
  for (const a of model.actors) {
    if (model.faults.pause.some((p) => p.actor === a.id)) continue
    const m = clone(model)
    m.faults.pause.push({ actor: a.id, maxTicks: 1 })
    faulty(m)
    out.push({ id: `pause:${a.id}`, change: { kind: 'addPause', actor: a.id, maxTicks: 1 }, label: `${a.label} may pause for 1 tick`, model: m })
  }
  // 5. budget + 1, when the result is at most 2.
  const b = model.faults.budget
  if (b + 1 <= 2) {
    const m = clone(model)
    m.faults.budget = b + 1
    out.push({ id: `budget=${b + 1}`, change: { kind: 'budget', from: b, to: b + 1 }, label: b === 0 ? 'One fault instead of none' : 'Two faults instead of one', model: m })
  }
  return out
}

export function attack(model: Model, limitsIn: Partial<Limits> | undefined, clock: Clock): AttackResult {
  const t0 = clock()
  const limits = resolveLimits(limitsIn)
  const original = check(model, limits, clock)
  const result: AttackResult = {
    schema: RESULT_SCHEMA,
    engine: ENGINE_VERSION,
    modelHash: original.modelHash,
    op: 'attack',
    provisional: original.provisional,
    verdict: 'UNKNOWN',
    attacks: [],
    diagnostics: original.diagnostics,
    stats: { ...emptyStats(), states: original.stats.states, steps: original.stats.steps },
    limits,
  }
  if (original.verdict !== 'HOLDS') {
    if (original.unknown) result.unknown = { code: original.unknown.code, detail: original.unknown.detail }
    result.diagnostics = [
      ...original.diagnostics,
      { severity: 'error', code: 'ATTACK_NEEDS_HOLDS', cards: [], message: `Break my fix runs only on a design whose check holds; this one is ${original.verdict}.` },
    ]
    result.stats.ms = clock() - t0
    return result
  }
  const mutants = buildMutants(model)
  if (!mutants.length) {
    const detail = 'Every weakening is already in the model, so there was nothing to try.'
    result.diagnostics = [...original.diagnostics, { severity: 'info', code: 'NO_ATTACKS', cards: [], message: detail }]
    result.unknown = { code: 'NO_ATTACKS', detail }
    result.stats.ms = clock() - t0
    return result
  }
  let best: { len: number; id: string } | undefined
  const unfinished: UnknownCode[] = []
  for (const mu of mutants) {
    // One time budget for the whole attack, shared by the mutants in order.
    const left = limits.maxMs - (clock() - t0)
    const a: Attack = { id: mu.id, change: mu.change, label: mu.label, verdict: 'UNKNOWN' }
    if (left > 0) {
      const r = check(mu.model, { ...limits, maxMs: left }, clock)
      result.stats.states += r.stats.states
      result.stats.steps += r.stats.steps
      if (r.verdict === 'VIOLATED') {
        a.verdict = 'VIOLATED'
        let t: Trace | undefined
        for (const q of r.requirements) if (q.trace && (!t || q.trace.steps.length < t.steps.length)) t = q.trace
        a.trace = t!
        if (!best || t!.steps.length < best.len) best = { len: t!.steps.length, id: mu.id }
        result.stats.longestTrace = Math.max(result.stats.longestTrace, t!.steps.length)
      } else if (r.verdict === 'HOLDS') a.verdict = 'HOLDS'
      else unfinished.push(r.unknown?.code ?? 'INVALID_MODEL')
    } else unfinished.push('TIME_LIMIT')
    result.attacks.push(a)
  }
  if (best) {
    result.verdict = 'BROKEN'
    result.smallest = best.id
  } else if (result.attacks.every((a) => a.verdict === 'HOLDS')) result.verdict = 'SURVIVED'
  else {
    result.verdict = 'UNKNOWN'
    const code = unfinished.sort((a, b) => UNKNOWN_ORDER.indexOf(a) - UNKNOWN_ORDER.indexOf(b))[0]!
    result.unknown = { code, detail: `${unfinished.length} of ${result.attacks.length} attacks could not be finished; the first reason is ${code}.` }
  }
  result.stats.ms = clock() - t0
  return result
}

