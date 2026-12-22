/**
 * check(model): the design as written (contract 5.2), with limits and Unknown (section 6).
 */
import { DEFAULT_LIMITS, RESULT_SCHEMA, type CheckResult, type Diagnostic, type Execution, type Limits, type Model, type Stats, type Trace, type UnknownCode } from '../contract'
import { hashModel } from './canonical'
import { executionTo, explore, type Exploration } from './explore'
import { compile } from './semantics'
import { validate } from './validate'

export const ENGINE_VERSION = 'counterplay-engine/0.1.0'

export type Clock = () => number

export const UNKNOWN_ORDER: UnknownCode[] = ['INVALID_MODEL', 'UNSUPPORTED_SOLVE', 'RANGE_ERROR', 'INFLIGHT_OVERFLOW', 'ZENO', 'STATE_LIMIT', 'INFORMATION_SET_LIMIT', 'TIME_LIMIT', 'DRAFT_CARDS', 'NO_ATTACKS']

export function resolveLimits(limits?: Partial<Limits>): Limits {
  const out: Limits = { ...DEFAULT_LIMITS.browser }
  for (const k of ['maxStates', 'maxInformationSets', 'maxMs'] as const) {
    const v = limits?.[k]
    if (typeof v === 'number' && !Number.isNaN(v)) out[k] = v
  }
  return out
}

export function hasDraft(model: Model): boolean {
  const all = [...model.params, ...model.actors, ...model.vars, ...model.messages, ...model.timers, ...model.transitions, ...model.decisions, ...model.requirements]
  return all.some((c) => c.status !== 'confirmed')
}

export function emptyStats(): Stats {
  return { states: 0, steps: 0, informationSets: 0, longestTrace: 0, ms: 0 }
}

/** Actors whose histories a node must carry under check: owners of a decision with a table policy. */
export function tableActors(model: Model, except?: string): string[] {
  const owners = new Set(model.decisions.filter((d) => d.policy?.kind === 'table' && d.actor !== except).map((d) => d.actor))
  return model.actors.map((a) => a.id).filter((a) => owners.has(a))
}

export interface Incomplete {
  code: UnknownCode
  detail: string
  trace?: Execution
}

/** Every incomplete-exploration code that applies, in reporting order. */
export function incompleteCodes(x: Exploration, limits: Limits, violationFound: boolean): Incomplete[] {
  const out: Incomplete[] = []
  for (const p of [x.rangeError, x.overflow]) {
    if (!p) continue
    out.push({ code: p.code, detail: p.detail, trace: executionTo(x, p.node, p.move) })
  }
  if (x.zeno) out.push({ code: 'ZENO', detail: 'Some execution can loop forever without the clock advancing.' })
  const tail = violationFound ? '.' : ' without finding a violation.'
  if (x.stateLimit) out.push({ code: 'STATE_LIMIT', detail: `Stopped after ${x.states.length} states${tail} Raise the limit or run a deep check.` })
  if (x.infoSetLimit) out.push({ code: 'INFORMATION_SET_LIMIT', detail: `Stopped after ${x.infoSets.length} information sets${tail} Raise the limit or run a deep check.` })
  if (x.timeLimit) out.push({ code: 'TIME_LIMIT', detail: `Stopped after ${limits.maxMs} ms${tail} Raise the limit or run a deep check.` })
  return out.sort((a, b) => UNKNOWN_ORDER.indexOf(a.code) - UNKNOWN_ORDER.indexOf(b.code))
}

export function decisionDiagnostics(model: Model, x: Exploration): Diagnostic[] {
  const out: Diagnostic[] = []
  for (const d of model.decisions) {
    if (x.openDecisions.has(d.id))
      out.push({ severity: 'info', code: 'OPEN_DECISION', cards: [d.id], message: `The design does not say what to do at "${d.label}", so the worst choice was assumed.` })
    if (x.policyGaps.has(d.id))
      out.push({ severity: 'warning', code: 'POLICY_GAP', cards: [d.id], message: `The adopted choice at "${d.label}" does not cover every case reached, so every option was explored there.` })
  }
  return out
}

export function longest(...xs: (Execution | undefined)[]): number {
  return Math.max(0, ...xs.map((e) => (e ? e.steps.length : 0)))
}

export function check(model: Model, limitsIn: Partial<Limits> | undefined, clock: Clock): CheckResult {
  const t0 = clock()
  const limits = resolveLimits(limitsIn)
  const diags = validate(model)
  const base = {
    schema: RESULT_SCHEMA,
    engine: ENGINE_VERSION,
    modelHash: '',
    op: 'check' as const,
    provisional: false,
    limits,
  }
  if (diags.some((d) => d.severity === 'error')) {
    let modelHash = ''
    try {
      modelHash = hashModel(model)
    } catch {
      modelHash = ''
    }
    return {
      ...base,
      modelHash,
      verdict: 'UNKNOWN',
      requirements: (Array.isArray(model.requirements) ? model.requirements : []).map((r) => ({ id: r.id, status: 'UNKNOWN' as const })),
      unknown: { code: 'INVALID_MODEL', detail: `The model has ${diags.filter((d) => d.severity === 'error').length} validation error(s).` },
      diagnostics: diags,
      stats: { ...emptyStats(), ms: clock() - t0 },
    }
  }
  const draft = hasDraft(model)
  const ctx = compile(model)
  const x = explore(ctx, { tracked: tableActors(model), limits, clock, t0, recordEdges: false })
  const traces: (Trace | undefined)[] = model.requirements.map((r, i) => {
    const n = x.firstViolation[i]
    return n === undefined ? undefined : { requirement: r.id, ...executionTo(x, n) }
  })
  const anyViolation = traces.some((t) => t)
  const problems = incompleteCodes(x, limits, anyViolation)
  if (draft) problems.push({ code: 'DRAFT_CARDS', detail: 'Exploration finished, but some cards are still drafts; confirm them for a verdict.' })
  const requirements = model.requirements.map((r, i) => {
    const t = traces[i]
    if (t) return { id: r.id, status: 'VIOLATED' as const, trace: t }
    return { id: r.id, status: problems.length ? ('UNKNOWN' as const) : ('HOLDS' as const) }
  })
  const verdict = anyViolation ? 'VIOLATED' : problems.length ? 'UNKNOWN' : 'HOLDS'
  const result: CheckResult = {
    ...base,
    modelHash: hashModel(model),
    provisional: draft,
    verdict,
    requirements,
    diagnostics: [...diags, ...decisionDiagnostics(model, x)],
    stats: { states: x.states.length, steps: x.steps, informationSets: 0, longestTrace: 0, ms: 0 },
  }
  const first = problems[0]
  if (first && requirements.some((r) => r.status === 'UNKNOWN')) {
    result.unknown = { code: first.code, detail: first.detail }
    if (first.trace) result.unknown.trace = first.trace
  }
  result.stats.longestTrace = longest(...traces, result.unknown?.trace)
  result.stats.ms = clock() - t0
  return result
}
