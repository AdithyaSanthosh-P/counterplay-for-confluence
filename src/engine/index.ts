/**
 * The Counterplay engine (project/engine-contract.md). Pure: no I/O, no randomness.
 * The only clock read is for stats.ms and the time limit, through the injected `clock`.
 */
import type { AttackResult, CheckResult, Diagnostic, Engine, Limits, Model, ReplayResult, Schedule, SolveResult } from '../contract'
import { attack } from './attack'
import { replay } from './replay'
import { solve } from './solve'
import { hashModel } from './canonical'
import { check, ENGINE_VERSION, type Clock } from './check'
import { validate } from './validate'

export { canonicalJson, hashModel, sha256Hex } from './canonical'
export { ENGINE_VERSION, type Clock } from './check'
export { validate } from './validate'
export { toSchedule } from './trace'
export { buildMutants, type Mutant } from './attack'

export interface EngineOptions {
  /** Milliseconds from any fixed origin. Read only for stats.ms and the time limit. */
  clock?: Clock
}

const defaultClock: Clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

export function createEngine(options: EngineOptions = {}): Engine & { version: string } {
  const clock = options.clock ?? defaultClock
  return {
    version: ENGINE_VERSION,
    validate: (model: Model): Diagnostic[] => validate(model),
    check: (model: Model, limits?: Partial<Limits>): CheckResult => check(model, limits, clock),
    solve: (model: Model, actor: string, limits?: Partial<Limits>): SolveResult => solve(model, actor, limits, clock),
    attack: (model: Model, limits?: Partial<Limits>): AttackResult => attack(model, limits, clock),
    replay: (model: Model, schedule: Schedule, requirementId: string): ReplayResult => replay(model, schedule, requirementId),
    hashModel: (model: Model): string => hashModel(model),
  }
}

export const engine = createEngine()
