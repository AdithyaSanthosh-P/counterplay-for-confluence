/**
 * Results, limits and proofs: project/engine-contract.md, sections 5 and 6.
 * Types only.
 */
import type { Model, Policy, State, Value } from './model'

export const RESULT_SCHEMA = 'counterplay.result/1' as const

export type StepKind =
  | 'act'
  | 'env'
  | 'timeout'
  | 'expire'
  | 'deliver'
  | 'ignore'
  | 'recover'
  | 'recovered'
  | 'resume'
  | 'lose'
  | 'duplicate'
  | 'crash'
  | 'pause'
  | 'tick'

export interface TraceStep {
  /** 0-based index. */
  i: number
  /** Clock before the step. */
  at: number
  kind: StepKind
  actor?: string
  transition?: string
  decision?: string
  timer?: string
  message?: { type: string; fields: Record<string, Value>; sentAt: number }
  /** Every variable whose value changed, including those reset by a crash. */
  set: { var: string; from: Value; to: Value }[]
  sent: { type: string; fields: Record<string, Value> }[]
  /** Ids of every card this step exercised. */
  cards: string[]
  /** Caption built only from card labels and values. */
  text: string
}

/** A complete execution from the initial state. */
export interface Execution {
  steps: TraceStep[]
  final: State
}

/** An execution that ends in a violation of `requirement`. */
export interface Trace extends Execution {
  requirement: string
}

/** One choice of a schedule: a trace step reduced to what the adversary or actor chose. */
export interface ScheduleStep {
  kind: StepKind
  actor?: string
  transition?: string
  timer?: string
  message?: { type: string; fields: Record<string, Value>; sentAt: number }
}
export type Schedule = ScheduleStep[]

export interface ObsEvent {
  at: number
  via: 'act' | 'env' | 'timeout' | 'deliver' | 'recover'
  transition: string
  message?: { type: string; fields: Record<string, Value> }
  timer?: string
  before: Record<string, Value>
  after: Record<string, Value>
}

export interface DecisionTrigger {
  via: ObsEvent['via']
  message?: { type: string; fields: Record<string, Value> }
  timer?: string
  at: number
}

/** Exactly what identifies an information set (contract 5.3). */
export interface InformationSetId {
  history: ObsEvent[]
  decision: string
  via: ObsEvent['via']
  message?: { type: string; fields: Record<string, Value> }
  timer?: string
  at: number
  before: Record<string, Value>
}

export type Proof =
  | { kind: 'unavoidable'; trace: Trace }
  | {
      kind: 'dilemma'
      decision: string
      observation: ObsEvent[]
      trigger: DecisionTrigger
      before: Record<string, Value>
      options: {
        option: string
        history: Execution
        outcome: { kind: 'violation'; trace: Trace } | { kind: 'later'; proof: Proof }
      }[]
    }

export interface StrategyEntry {
  decision: string
  observation: ObsEvent[]
  trigger: DecisionTrigger
  before: Record<string, Value>
  choose: string
}

export interface Limits {
  maxStates: number
  maxInformationSets: number
  maxMs: number
}

export const DEFAULT_LIMITS = {
  // CR-010, from the T-004 benchmark: in the browser the state limit binds before the time limit, so the answer
  // does not depend on the machine; the consumer's limits fit in its 1,024 MB.
  // CR-014, after the engine speed pass: 40,000 states is about 360 ms at the worst measured Chrome rate.
  // CR-015 (coord, 17 Dec): the state limit bounds the work; the wall clock is only a safety net, so a tab stalled by a
  // busy machine (seen on the demo site: a 7 ms solve cut off at 2 s) does not turn the demo moment into Unknown.
  browser: { maxStates: 40_000, maxInformationSets: 10_000, maxMs: 5_000 },
  resolver: { maxStates: 50_000, maxInformationSets: 10_000, maxMs: 20_000 },
  consumer: { maxStates: 200_000, maxInformationSets: 40_000, maxMs: 600_000 },
} as const satisfies Record<string, Limits>

/** In reporting-precedence order (contract section 6). */
export type UnknownCode =
  | 'INVALID_MODEL'
  | 'UNSUPPORTED_SOLVE'
  | 'RANGE_ERROR'
  | 'INFLIGHT_OVERFLOW'
  | 'ZENO'
  | 'STATE_LIMIT'
  | 'INFORMATION_SET_LIMIT'
  | 'TIME_LIMIT'
  | 'DRAFT_CARDS'
  /** attack could build no mutant: every weakening is already in the model (CR-007). */
  | 'NO_ATTACKS'

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info'
  code: string
  cards: string[]
  message: string
}

export interface Stats {
  states: number
  steps: number
  informationSets: number
  longestTrace: number
  ms: number
}

interface ResultEnvelope {
  schema: typeof RESULT_SCHEMA
  /** Engine version. */
  engine: string
  modelHash: string
  /** True when any card is draft. */
  provisional: boolean
  unknown?: { code: UnknownCode; detail: string; trace?: Execution }
  diagnostics: Diagnostic[]
  stats: Stats
  limits: Limits
}

export type RequirementStatus = 'HOLDS' | 'VIOLATED' | 'UNKNOWN'

export interface CheckResult extends ResultEnvelope {
  op: 'check'
  verdict: 'HOLDS' | 'VIOLATED' | 'UNKNOWN'
  requirements: { id: string; status: RequirementStatus; trace?: Trace }[]
}

export interface SolveResult extends ResultEnvelope {
  op: 'solve'
  verdict: 'STRATEGY_EXISTS' | 'NO_STRATEGY' | 'UNKNOWN'
  actor: string
  strategy?: StrategyEntry[]
  /** Per decision id: a table policy always, a rules policy when one exists. */
  policies?: Record<string, Policy[]>
  proof?: Proof
}

export type Mutation =
  | { kind: 'param'; param: string; from: number; to: number }
  | { kind: 'maxDelay'; message: string; from: number; to: number }
  | { kind: 'addLose'; message: string }
  | { kind: 'addDuplicate'; message: string }
  | { kind: 'addCrash'; actor: string }
  | { kind: 'addPause'; actor: string; maxTicks: number }
  | { kind: 'budget'; from: number; to: number }

export interface Attack {
  id: string
  change: Mutation
  label: string
  verdict: RequirementStatus
  trace?: Trace
}

export interface AttackResult extends ResultEnvelope {
  op: 'attack'
  verdict: 'BROKEN' | 'SURVIVED' | 'UNKNOWN'
  attacks: Attack[]
  /** Id of the violated attack with the shortest trace. */
  smallest?: string
}

export interface ReplayResult {
  status: 'REPRODUCED' | 'NOT_REPRODUCED' | 'DIVERGED'
  /** Index of the first step that was not enabled, when DIVERGED. */
  atStep?: number
  final?: State
  /**
   * The steps executed, with captions and cards as in a trace (CR-012): every step for REPRODUCED and NOT_REPRODUCED;
   * for DIVERGED, the steps before the one that was not enabled.
   */
  steps?: TraceStep[]
}

export type EngineResult = CheckResult | SolveResult | AttackResult

/** The engine's surface (contract section 5). Implemented in src/engine. */
export interface Engine {
  validate(model: Model): Diagnostic[]
  check(model: Model, limits?: Partial<Limits>): CheckResult
  solve(model: Model, actor: string, limits?: Partial<Limits>): SolveResult
  attack(model: Model, limits?: Partial<Limits>): AttackResult
  replay(model: Model, schedule: Schedule, requirementId: string): ReplayResult
  hashModel(model: Model): string
}
