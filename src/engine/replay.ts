/**
 * replay(model, schedule, requirementId): regression tests (contract 5.6), under check semantics
 * with policies included. The result carries the executed steps (CR-012).
 */
import type { Model, ReplayResult, Schedule, ScheduleStep, TraceStep } from '../contract'
import { canonicalJson } from './canonical'
import { tableActors } from './check'
import { Histories, selectMoves, tablesOf } from './explore'
import { applyMove, compile, enumerate, initialState, observe, testRequirements, type Ctx, type Move } from './semantics'
import { describe } from './trace'
import { validate } from './validate'

function matches(ctx: Ctx, mv: Move, st: ScheduleStep): boolean {
  if (mv.kind !== st.kind) return false
  if (st.transition !== undefined && (mv.t === undefined || ctx.transitions[mv.t]!.id !== st.transition)) return false
  if (st.timer !== undefined && mv.timer !== st.timer) return false
  if (st.actor !== undefined && mv.actor !== st.actor) return false
  if (st.message !== undefined) {
    if (!mv.msg || mv.msg.type !== st.message.type || mv.msg.sentAt !== st.message.sentAt) return false
    if (canonicalJson(mv.msg.fields) !== canonicalJson(st.message.fields)) return false
  }
  return true
}

export function replay(model: Model, schedule: Schedule, requirementId: string): ReplayResult {
  if (validate(model).some((d) => d.severity === 'error')) throw new Error('replay: the model is not valid')
  const req = model.requirements.findIndex((r) => r.id === requirementId)
  if (req < 0) throw new Error(`replay: no requirement "${requirementId}"`)
  const ctx = compile(model)
  const tracked = tableActors(model)
  const histories = new Histories(ctx)
  const tables = tablesOf(ctx)
  let hist = tracked.map(() => 0)
  let s = initialState(ctx)
  // CR-012: every executed step, built exactly as check builds trace steps.
  const steps: TraceStep[] = []
  for (let i = 0; i < schedule.length; i++) {
    // Violated states are absorbing, and a state where a requirement predicate raises a range error has no successors (CR-005).
    const rt = testRequirements(ctx, s)
    if (rt.violated.length || rt.error) return { status: 'DIVERGED', atStep: i, final: s, steps }
    const moves = enumerate(ctx, s)
    const sel = selectMoves(ctx, s, moves, (a) => histories.json[hist[tracked.indexOf(a)]!]!, tables)
    const mv = moves.find((m) => sel.keep.has(m) && matches(ctx, m, schedule[i]!))
    if (!mv) return { status: 'DIVERGED', atStep: i, final: s, steps }
    const ap = applyMove(ctx, s, mv)
    if (ap.error) return { status: 'DIVERGED', atStep: i, final: s, steps }
    steps.push(describe(ctx, i, s, mv, ap))
    if (mv.t !== undefined) {
      const a = ctx.transitions[mv.t]!.actor
      const k = tracked.indexOf(a)
      if (k >= 0) {
        hist = hist.slice()
        hist[k] = histories.extend(hist[k]!, observe(ctx, a, s, mv, ap.state)!)
      }
    }
    s = ap.state
  }
  return { status: testRequirements(ctx, s).violated.includes(req) ? 'REPRODUCED' : 'NOT_REPRODUCED', final: s, steps }
}
