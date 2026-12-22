/** Messages between the page and the engine worker. Pure data, so the same handler runs in the worker and on the main thread. */
import type { AttackResult, CheckResult, Diagnostic, Engine, Limits, Model, ReplayResult, Schedule, SolveResult } from '@contract'

export type EngineRequest =
  | { id: number; op: 'validate'; model: Model }
  | { id: number; op: 'check'; model: Model; limits?: Partial<Limits> }
  | { id: number; op: 'solve'; model: Model; actor: string; limits?: Partial<Limits> }
  | { id: number; op: 'attack'; model: Model; limits?: Partial<Limits> }
  | { id: number; op: 'replay'; model: Model; schedule: Schedule; requirement: string }

export type EngineAnswer = Diagnostic[] | CheckResult | SolveResult | AttackResult | ReplayResult

export type EngineResponse = { id: number; ok: true; result: EngineAnswer } | { id: number; ok: false; message: string }

/** Runs one request. An engine that throws becomes an error answer, never a verdict. */
export function handle(engine: Engine, req: EngineRequest): EngineResponse {
  try {
    switch (req.op) {
      case 'validate':
        return { id: req.id, ok: true, result: engine.validate(req.model) }
      case 'check':
        return { id: req.id, ok: true, result: engine.check(req.model, req.limits) }
      case 'solve':
        return { id: req.id, ok: true, result: engine.solve(req.model, req.actor, req.limits) }
      case 'attack':
        return { id: req.id, ok: true, result: engine.attack(req.model, req.limits) }
      case 'replay':
        return { id: req.id, ok: true, result: engine.replay(req.model, req.schedule, req.requirement) }
    }
  } catch (e) {
    return { id: req.id, ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}
