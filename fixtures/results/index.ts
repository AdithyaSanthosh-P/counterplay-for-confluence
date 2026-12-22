/**
 * Results for the worked example of project/engine-contract.md section 9. The traces, captions, cards, proofs and
 * attack lists were derived by hand before the engine existed, and the engine reproduces them exactly (T-001). The
 * engine version, model hashes, state counts and table-policy keys are the engine's own output; `ms`, the one field
 * allowed to differ between runs, is 0. test/contract/fixtures.test.ts checks each result equals live engine output.
 */
import {
  DEFAULT_LIMITS,
  type Attack,
  type AttackResult,
  type CheckResult,
  type EngineResult,
  type Execution,
  type Limits,
  type Model,
  type ObsEvent,
  type SolveResult,
  type State,
  type Trace,
  type TraceStep,
  type Value,
} from '../../src/contract'
import {
  paymentV0,
  paymentV1,
  paymentV1Adopted,
  paymentV1AdoptedBudget2,
  paymentV1AdoptedShortRetention,
  paymentV2,
} from '../models/payment'

type Step = Omit<TraceStep, 'i'>
const seq = (steps: Step[]): TraceStep[] => steps.map((s, i) => ({ i, ...s }))
const msg = (type: string, sentAt: number) => ({ type, fields: {}, sentAt })

/** Captions follow contract section 5.7: built only from card labels and values. */
const cards = [...paymentV1.actors, ...paymentV1.messages, ...paymentV1.timers, ...paymentV1.transitions]
const L = (id: string): string => {
  const c = cards.find((x) => x.id === id)
  if (!c) throw new Error(`fixture: no card ${id}`)
  return c.label
}

const tick = (at: number): Step => ({ at, kind: 'tick', set: [], sent: [], cards: [], text: `Clock: ${at} → ${at + 1}` })
const ticks = (fromAt: number, count: number): Step[] => Array.from({ length: count }, (_, k) => tick(fromAt + k))

const start: Step = {
  at: 0,
  kind: 'act',
  actor: 'client',
  transition: 'start',
  set: [
    { var: 'phase', from: 'idle', to: 'waiting' },
    { var: 'attempts', from: 0, to: 1 },
  ],
  sent: [{ type: 'pay', fields: {} }],
  cards: ['start', 'phase', 'attempts', 'pay', 'payTimer'],
  text: `${L('client')}: ${L('start')}`,
}

/** The provider charges. `seenFrom` is given only for models that have `seenAt` (v1 onwards). */
const charge = (at: number, sentAt: number, chargesFrom: number, seenFrom?: number): Step => ({
  at,
  kind: 'deliver',
  actor: 'provider',
  transition: 'charge',
  message: msg('pay', sentAt),
  set: [
    { var: 'charges', from: chargesFrom, to: chargesFrom + 1 },
    ...(seenFrom === undefined ? [] : [{ var: 'seenAt', from: seenFrom, to: at }]),
  ],
  sent: [{ type: 'ok', fields: {} }],
  cards: ['charge', 'pay', 'charges', ...(seenFrom === undefined ? [] : ['seenAt']), 'ok'],
  text: `${L('provider')}: receives ${L('pay')} → ${L('charge')}`,
})

const lose = (at: number, type: 'pay' | 'ok', sentAt: number): Step => ({
  at,
  kind: 'lose',
  message: msg(type, sentAt),
  set: [],
  sent: [],
  cards: [type],
  text: `${L(type)} is lost`,
})

const retry = (at: number, attemptsFrom: number): Step => ({
  at,
  kind: 'timeout',
  actor: 'client',
  transition: 'retry',
  decision: 'onTimeout',
  timer: 'payTimer',
  set: [{ var: 'attempts', from: attemptsFrom, to: attemptsFrom + 1 }],
  sent: [{ type: 'pay', fields: {} }],
  cards: ['retry', 'onTimeout', 'payTimer', 'attempts', 'pay'],
  text: `${L('client')}: ${L('payTimer')} fires → ${L('retry')}`,
})

const stop = (at: number): Step => ({
  at,
  kind: 'timeout',
  actor: 'client',
  transition: 'stop',
  decision: 'onTimeout',
  timer: 'payTimer',
  set: [{ var: 'phase', from: 'waiting', to: 'stopped' }],
  sent: [],
  cards: ['stop', 'onTimeout', 'payTimer', 'phase'],
  text: `${L('client')}: ${L('payTimer')} fires → ${L('stop')}`,
})

const forget = (at: number, seenFrom: number): Step => ({
  at,
  kind: 'env',
  actor: 'provider',
  transition: 'forget',
  set: [{ var: 'seenAt', from: seenFrom, to: -1 }],
  sent: [],
  cards: ['forget', 'seenAt'],
  text: `${L('provider')}: ${L('forget')}`,
})

const state = (
  nowAt: number,
  vals: Record<string, Value>,
  rest: { payTimer: number | null; inflight?: State['inflight']; faultsUsed: number },
): State => ({
  now: nowAt,
  vals,
  timers: { payTimer: rest.payTimer },
  inflight: rest.inflight ?? [],
  paused: { client: null, provider: null },
  recovering: { client: false, provider: false },
  faultsUsed: rest.faultsUsed,
})

// --- v0 -------------------------------------------------------------------------------------

/** The confirmation is lost; the client reaches its timeout having been charged once. */
const okLostHistory: Execution = {
  steps: seq([start, charge(0, 0, 0), lose(0, 'ok', 0), ...ticks(0, 3)]),
  final: state(3, { phase: 'waiting', attempts: 1, charges: 1 }, { payTimer: 3, faultsUsed: 1 }),
}

/** The request is lost; the client reaches its timeout having not been charged. */
const payLostHistory: Execution = {
  steps: seq([start, lose(0, 'pay', 0), ...ticks(0, 3)]),
  final: state(3, { phase: 'waiting', attempts: 1, charges: 0 }, { payTimer: 3, faultsUsed: 1 }),
}

const oneChargeTraceV0: Trace = {
  requirement: 'oneCharge',
  steps: seq([start, charge(0, 0, 0), lose(0, 'ok', 0), ...ticks(0, 3), retry(3, 1), charge(3, 3, 1)]),
  final: state(3, { phase: 'waiting', attempts: 2, charges: 2 }, { payTimer: 6, inflight: [msg('ok', 3)], faultsUsed: 1 }),
}

const paidTraceV0: Trace = {
  requirement: 'paid',
  steps: seq([start, lose(0, 'pay', 0), ...ticks(0, 3), stop(3), ...ticks(3, 5)]),
  final: state(8, { phase: 'stopped', attempts: 1, charges: 0 }, { payTimer: null, faultsUsed: 1 }),
}

// --- v1 mutants -----------------------------------------------------------------------------

const shortRetentionTrace: Trace = {
  requirement: 'oneCharge',
  steps: seq([start, charge(0, 0, 0, -1), lose(0, 'ok', 0), tick(0), tick(1), forget(2, 0), tick(2), retry(3, 1), charge(3, 3, 1, -1)]),
  final: state(3, { phase: 'waiting', attempts: 2, charges: 2, seenAt: 3 }, { payTimer: 6, inflight: [msg('ok', 3)], faultsUsed: 1 }),
}

const budget2Trace: Trace = {
  requirement: 'paid',
  steps: seq([start, lose(0, 'pay', 0), ...ticks(0, 3), retry(3, 1), lose(3, 'pay', 3), ...ticks(3, 3), stop(6), tick(6), tick(7)]),
  final: state(8, { phase: 'stopped', attempts: 2, charges: 0, seenAt: -1 }, { payTimer: null, faultsUsed: 2 }),
}

// --- envelopes ------------------------------------------------------------------------------

/** hashModel of each model, from the engine. */
const HASH = {
  v0: 'a09a22fc56842c7edf43e3d512c32bd43b128c8a6bb3e4d7059b7ca2cc6e3ea8',
  v1: '50932fe36a1a44e3a3b8ab65ce6c5990b9a32ad3066b44801d3fb50f1ff48943',
  v1Adopted: '17357a0868111e9d215dfae4358c91a297ba6759bb67ded203ada9214feefb46',
  v2: 'fc7e07ea04e0b2c71e634f2514eb1400e997f22fe44721fed0dd7073a8fb851c',
}
const longest = (...xs: Execution[]) => Math.max(0, ...xs.map((x) => x.steps.length))
/** counts: [states, steps, informationSets] as the engine reports them. */
const envelope = (modelHash: string, longestTrace: number, [states, steps, informationSets]: [number, number, number], limits: Limits = DEFAULT_LIMITS.browser) => ({
  schema: 'counterplay.result/1' as const,
  engine: 'counterplay-engine/0.1.0',
  modelHash,
  provisional: false,
  diagnostics: [],
  stats: { states, steps, informationSets, longestTrace, ms: 0 },
  limits,
})

const startSeen = (extra: Record<string, Value> = {}): ObsEvent => ({
  at: 0,
  via: 'act',
  transition: 'start',
  before: { phase: 'idle', attempts: 0, ...extra },
  after: { phase: 'waiting', attempts: 1, ...extra },
})
const timeoutAt3 = { via: 'timeout' as const, timer: 'payTimer', at: 3 }

const checkV0: CheckResult = {
  ...envelope(HASH.v0, longest(oneChargeTraceV0, paidTraceV0), [52, 61, 0]),
  op: 'check',
  verdict: 'VIOLATED',
  diagnostics: [
    {
      severity: 'info',
      code: 'OPEN_DECISION',
      cards: ['onTimeout'],
      message: 'The design does not say what to do at "On timeout: retry or stop?", so the worst choice was assumed.',
    },
  ],
  requirements: [
    { id: 'oneCharge', status: 'VIOLATED', trace: oneChargeTraceV0 },
    { id: 'paid', status: 'VIOLATED', trace: paidTraceV0 },
  ],
}

const solveV0: SolveResult = {
  ...envelope(HASH.v0, longest(oneChargeTraceV0, paidTraceV0), [76, 81, 1]),
  op: 'solve',
  verdict: 'NO_STRATEGY',
  actor: 'client',
  proof: {
    kind: 'dilemma',
    decision: 'onTimeout',
    observation: [startSeen()],
    trigger: timeoutAt3,
    before: { phase: 'waiting', attempts: 1 },
    options: [
      { option: 'retry', history: okLostHistory, outcome: { kind: 'violation', trace: oneChargeTraceV0 } },
      { option: 'stop', history: payLostHistory, outcome: { kind: 'violation', trace: paidTraceV0 } },
    ],
  },
}

const solveV1: SolveResult = {
  ...envelope(HASH.v1, 0, [136, 140, 1]),
  op: 'solve',
  verdict: 'STRATEGY_EXISTS',
  actor: 'client',
  strategy: [{ decision: 'onTimeout', observation: [startSeen()], trigger: timeoutAt3, before: { phase: 'waiting', attempts: 1 }, choose: 'retry' }],
  policies: {
    onTimeout: [{ kind: 'table', entries: [{ key: '98be29a7cd1f55fbeab0720226150640e71bba3c059f91ede0561cd1d6625408', choose: 'retry' }] }, paymentV1Adopted.decisions[0]!.policy!],
  },
}

const checkV1: CheckResult = {
  ...envelope(HASH.v1Adopted, 0, [76, 88, 0]),
  op: 'check',
  verdict: 'HOLDS',
  requirements: [
    { id: 'oneCharge', status: 'HOLDS' },
    { id: 'paid', status: 'HOLDS' },
  ],
}

const holds = (id: string, change: Attack['change'], label: string): Attack => ({ id, change, label, verdict: 'HOLDS' })
const attackV1: AttackResult = {
  ...envelope(HASH.v1Adopted, longest(shortRetentionTrace, budget2Trace), [1356, 1802, 0]),
  op: 'attack',
  verdict: 'BROKEN',
  smallest: 'param:keyRetention=2',
  attacks: [
    {
      id: 'param:keyRetention=2',
      change: { kind: 'param', param: 'keyRetention', from: 99, to: 2 },
      label: 'Key retention (ticks) is 2 instead of 99',
      verdict: 'VIOLATED',
      trace: shortRetentionTrace,
    },
    holds('maxDelay:pay=2', { kind: 'maxDelay', message: 'pay', from: 1, to: 2 }, 'Payment request may take up to 2 ticks'),
    holds('maxDelay:ok=2', { kind: 'maxDelay', message: 'ok', from: 1, to: 2 }, 'Confirmation may take up to 2 ticks'),
    holds('duplicate:pay', { kind: 'addDuplicate', message: 'pay' }, 'Payment request may be duplicated'),
    holds('duplicate:ok', { kind: 'addDuplicate', message: 'ok' }, 'Confirmation may be duplicated'),
    holds('crash:client', { kind: 'addCrash', actor: 'client' }, 'Checkout service may crash and restart'),
    holds('crash:provider', { kind: 'addCrash', actor: 'provider' }, 'Payment provider may crash and restart'),
    holds('pause:client', { kind: 'addPause', actor: 'client', maxTicks: 1 }, 'Checkout service may pause for 1 tick'),
    holds('pause:provider', { kind: 'addPause', actor: 'provider', maxTicks: 1 }, 'Payment provider may pause for 1 tick'),
    {
      id: 'budget=2',
      change: { kind: 'budget', from: 1, to: 2 },
      label: 'Two faults instead of one',
      verdict: 'VIOLATED',
      trace: budget2Trace,
    },
  ],
}

const seesCharges = (charges: number) => ({ phase: 'waiting', attempts: 1, charges })
const solveV2: SolveResult = {
  ...envelope(HASH.v2, 0, [198, 291, 2]),
  op: 'solve',
  verdict: 'STRATEGY_EXISTS',
  actor: 'client',
  strategy: [
    { decision: 'onTimeout', observation: [startSeen({ charges: 0 })], trigger: timeoutAt3, before: seesCharges(0), choose: 'retry' },
    { decision: 'onTimeout', observation: [startSeen({ charges: 0 })], trigger: timeoutAt3, before: seesCharges(1), choose: 'stop' },
  ],
  policies: {
    onTimeout: [
      {
        kind: 'table',
        entries: [
          { key: '8eee23409918f58bb9e141b55038dfaece866414b07789c8924e4612471021f7', choose: 'retry' },
          { key: '2f74fe15205990db7eb018ef59f051e4d285c6aa08fc9a9390c6ec04e1185bcd', choose: 'stop' },
        ],
      },
      {
        kind: 'rules',
        rules: [
          { when: { op: 'and', args: [{ op: 'eq', args: [{ var: 'phase' }, { lit: 'waiting' }] }, { op: 'eq', args: [{ var: 'attempts' }, { lit: 1 }] }, { op: 'eq', args: [{ var: 'charges' }, { lit: 0 }] }] }, choose: 'retry' },
          { when: { op: 'and', args: [{ op: 'eq', args: [{ var: 'phase' }, { lit: 'waiting' }] }, { op: 'eq', args: [{ var: 'attempts' }, { lit: 1 }] }, { op: 'eq', args: [{ var: 'charges' }, { lit: 1 }] }] }, choose: 'stop' },
        ],
      },
    ],
  },
}

const tinyLimits: Limits = { ...DEFAULT_LIMITS.browser, maxStates: 10 }
const checkUnknown: CheckResult = {
  ...envelope(HASH.v0, 0, [10, 11, 0], tinyLimits),
  op: 'check',
  verdict: 'UNKNOWN',
  unknown: { code: 'STATE_LIMIT', detail: 'Stopped after 10 states without finding a violation. Raise the limit or run a deep check.' },
  requirements: [
    { id: 'oneCharge', status: 'UNKNOWN' },
    { id: 'paid', status: 'UNKNOWN' },
  ],
}

export interface ResultFixture {
  /** The model the result is about. */
  model: Model
  result: EngineResult
  /** For attack results: the mutant each violated attack's trace ran on, by attack id. */
  mutants?: Record<string, Model>
}

export const resultFixtures: Record<string, ResultFixture> = {
  'check-v0-violated': { model: paymentV0, result: checkV0 },
  'solve-v0-no-strategy': { model: paymentV0, result: solveV0 },
  'solve-v1-strategy': { model: paymentV1, result: solveV1 },
  'check-v1-holds': { model: paymentV1Adopted, result: checkV1 },
  'attack-v1-broken': {
    model: paymentV1Adopted,
    result: attackV1,
    mutants: { 'param:keyRetention=2': paymentV1AdoptedShortRetention, 'budget=2': paymentV1AdoptedBudget2 },
  },
  'solve-v2-strategy': { model: paymentV2, result: solveV2 },
  'check-v0-unknown-state-limit': { model: paymentV0, result: checkUnknown },
}
