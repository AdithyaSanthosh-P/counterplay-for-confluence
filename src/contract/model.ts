/**
 * The Counterplay model: the card schema of project/engine-contract.md, sections 1 and 3.
 * Types only. Semantics live in the contract document, not here.
 */

export const MODEL_SCHEMA = 'counterplay.model/1' as const

export type Value = boolean | number | string

export type Type =
  | { kind: 'bool' }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'enum'; values: string[] }

export interface SourceRef {
  /** Exact substring of the page's plain text. */
  quote: string
  /** 0-based index among identical substrings. */
  occurrence: number
  pageVersion: number
}

/** Metadata every model element carries. */
export interface Card {
  id: string
  label: string
  note?: string
  status: 'draft' | 'confirmed'
  source?: SourceRef[]
}

export type Expr =
  | { lit: Value }
  | { var: string }
  | { param: string }
  | { field: string }
  | { now: true }
  | { op: 'not'; args: [Expr] }
  | { op: 'and' | 'or'; args: Expr[] }
  | { op: 'eq' | 'ne'; args: [Expr, Expr] }
  | { op: 'lt' | 'le' | 'gt' | 'ge'; args: [Expr, Expr] }
  | { op: 'add' | 'sub' | 'min' | 'max'; args: [Expr, Expr] }
  | { op: 'ite'; args: [Expr, Expr, Expr] }

export interface Param extends Card {
  value: number
  /** Alternatives "Break my fix" may try. */
  domain?: number[]
}

export interface Actor extends Card {}

export interface Var extends Card {
  /** An actor id, or 'shared'. */
  scope: string
  type: Type
  init: Value
  readers: string[]
  writers: string[]
  durable: boolean
}

export interface MessageType extends Card {
  from: string
  to: string
  fields: { name: string; type: Type }[]
  /** Int, may read params only, result 0..4. */
  maxDelay: Expr
}

export interface Timer extends Card {
  actor: string
}

export type Trigger =
  | { on: 'internal' }
  | { on: 'env' }
  | { on: 'receive'; message: string }
  | { on: 'timeout'; timer: string }
  | { on: 'restart' }

export type Effect =
  | { set: string; to: Expr }
  | { send: string; fields?: Record<string, Expr> }
  | { startTimer: string; after: Expr }
  | { cancelTimer: string }

export interface Transition extends Card {
  actor: string
  trigger: Trigger
  guard: Expr
  effects: Effect[]
}

export type Policy =
  | { kind: 'rules'; rules: { when: Expr; choose: string }[] }
  | { kind: 'table'; entries: { key: string; choose: string }[] }

export interface Decision extends Card {
  actor: string
  /** Two or more transition ids with the same actor and trigger. */
  options: string[]
  policy?: Policy
}

export interface FaultModel {
  budget: number
  lose: string[]
  duplicate: string[]
  crash: string[]
  pause: { actor: string; maxTicks: number }[]
}

export type Requirement = Card &
  (
    | { kind: 'safety'; predicate: Expr }
    | { kind: 'completion'; predicate: Expr; by?: number }
  )

export interface Model {
  schema: typeof MODEL_SCHEMA
  id: string
  title: string
  /** Last clock value, 1..12. */
  horizon: number
  params: Param[]
  actors: Actor[]
  vars: Var[]
  messages: MessageType[]
  timers: Timer[]
  transitions: Transition[]
  decisions: Decision[]
  faults: FaultModel
  requirements: Requirement[]
}

export interface InFlightMessage {
  type: string
  fields: Record<string, Value>
  sentAt: number
}

/** The physical state (contract section 3). */
export interface State {
  now: number
  vals: Record<string, Value>
  timers: Record<string, number | null>
  inflight: InFlightMessage[]
  paused: Record<string, number | null>
  recovering: Record<string, boolean>
  faultsUsed: number
}
