/**
 * The worked example of project/engine-contract.md section 9, as models.
 * Hand-written. Quotes refer to fixtures/pages/payment-retry.md.
 */
import type { Card, Decision, Expr, Model, Policy, SourceRef, Transition, Value, Var } from '../../src/contract'

const lit = (v: Value): Expr => ({ lit: v })
const v = (id: string): Expr => ({ var: id })
const p = (id: string): Expr => ({ param: id })
const now: Expr = { now: true }
const eq = (a: Expr, b: Expr): Expr => ({ op: 'eq', args: [a, b] })
const lt = (a: Expr, b: Expr): Expr => ({ op: 'lt', args: [a, b] })
const le = (a: Expr, b: Expr): Expr => ({ op: 'le', args: [a, b] })
const ge = (a: Expr, b: Expr): Expr => ({ op: 'ge', args: [a, b] })
const add = (a: Expr, b: Expr): Expr => ({ op: 'add', args: [a, b] })
const sub = (a: Expr, b: Expr): Expr => ({ op: 'sub', args: [a, b] })
const and = (...args: Expr[]): Expr => ({ op: 'and', args })

const from = (quote: string): SourceRef[] => [{ quote, occurrence: 0, pageVersion: 1 }]
const card = (id: string, label: string, quote?: string): Card => ({
  id,
  label,
  status: 'confirmed',
  ...(quote ? { source: from(quote) } : {}),
})

const Q = {
  sends: 'The checkout service sends one payment request to the payment provider for each order.',
  charges: 'The payment provider charges the card when a payment request arrives and replies with a confirmation.',
  paid: 'The checkout service marks the order as paid when the confirmation arrives.',
  timeout: 'If no confirmation arrives within 3 ticks, the checkout service may retry the request once or stop.',
  network: 'The network may lose one message, and a message that is not lost arrives within 1 tick.',
  once: 'A customer must never be charged more than once.',
  complete: 'Every order must be charged by tick 8.',
  dedupe: 'The payment provider remembers each payment request and does not charge the same request twice.',
  retention: 'The payment provider may forget a request once the key retention period has passed.',
  lookup: 'The checkout service can look up whether the charge exists before it decides.',
}

const PHASE = { kind: 'enum', values: ['idle', 'waiting', 'done', 'stopped'] } as const

/** payment-retry-v0: no deduplication. */
export const paymentV0: Model = {
  schema: 'counterplay.model/1',
  id: 'payment-retry-v0',
  title: 'Payment retry',
  horizon: 8,
  params: [{ ...card('retryTimeout', 'Retry timeout (ticks)', Q.timeout), value: 3 }],
  actors: [card('client', 'Checkout service', Q.sends), card('provider', 'Payment provider', Q.charges)],
  vars: [
    { ...card('phase', 'Order phase', Q.paid), scope: 'client', type: { ...PHASE, values: [...PHASE.values] }, init: 'idle', readers: [], writers: [], durable: true },
    { ...card('attempts', 'Requests sent', Q.timeout), scope: 'client', type: { kind: 'int', min: 0, max: 2 }, init: 0, readers: [], writers: [], durable: true },
    { ...card('charges', 'Charges made', Q.charges), scope: 'provider', type: { kind: 'int', min: 0, max: 2 }, init: 0, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('pay', 'Payment request', Q.sends), source: [...from(Q.sends), ...from(Q.network)], from: 'client', to: 'provider', fields: [], maxDelay: lit(1) },
    { ...card('ok', 'Confirmation', Q.charges), source: [...from(Q.charges), ...from(Q.network)], from: 'provider', to: 'client', fields: [], maxDelay: lit(1) },
  ],
  timers: [{ ...card('payTimer', 'Payment timer', Q.timeout), actor: 'client' }],
  transitions: [
    {
      ...card('start', 'Send the payment request', Q.sends),
      actor: 'client',
      trigger: { on: 'internal' },
      guard: eq(v('phase'), lit('idle')),
      effects: [{ set: 'phase', to: lit('waiting') }, { set: 'attempts', to: lit(1) }, { send: 'pay' }, { startTimer: 'payTimer', after: p('retryTimeout') }],
    },
    {
      ...card('charge', 'Charge the card', Q.charges),
      actor: 'provider',
      trigger: { on: 'receive', message: 'pay' },
      guard: lit(true),
      effects: [{ set: 'charges', to: add(v('charges'), lit(1)) }, { send: 'ok' }],
    },
    {
      ...card('confirmed', 'Mark the order as paid', Q.paid),
      actor: 'client',
      trigger: { on: 'receive', message: 'ok' },
      guard: eq(v('phase'), lit('waiting')),
      effects: [{ set: 'phase', to: lit('done') }, { cancelTimer: 'payTimer' }],
    },
    {
      ...card('retry', 'Retry', Q.timeout),
      actor: 'client',
      trigger: { on: 'timeout', timer: 'payTimer' },
      guard: and(eq(v('phase'), lit('waiting')), lt(v('attempts'), lit(2))),
      effects: [{ set: 'attempts', to: add(v('attempts'), lit(1)) }, { send: 'pay' }, { startTimer: 'payTimer', after: p('retryTimeout') }],
    },
    {
      ...card('stop', 'Stop', Q.timeout),
      actor: 'client',
      trigger: { on: 'timeout', timer: 'payTimer' },
      guard: eq(v('phase'), lit('waiting')),
      effects: [{ set: 'phase', to: lit('stopped') }],
    },
  ],
  decisions: [{ ...card('onTimeout', 'On timeout: retry or stop?', Q.timeout), actor: 'client', options: ['retry', 'stop'] }],
  faults: { budget: 1, lose: ['pay', 'ok'], duplicate: [], crash: [], pause: [] },
  requirements: [
    { ...card('oneCharge', 'At most one charge', Q.once), kind: 'safety', predicate: le(v('charges'), lit(1)) },
    { ...card('paid', 'The order is charged by the deadline', Q.complete), kind: 'completion', predicate: ge(v('charges'), lit(1)), by: 8 },
  ],
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const byId = <T extends { id: string }>(xs: T[], id: string): T => {
  const x = xs.find((e) => e.id === id)
  if (!x) throw new Error(`fixture: no element ${id}`)
  return x
}
const withPolicy = (m: Model, id: string, policy: Policy): Model => {
  const out = clone(m)
  out.id = `${m.id}-adopted`
  ;(byId(out.decisions, 'onTimeout') as Decision).policy = policy
  return out
}

/** v1: the provider deduplicates for at least keyRetention ticks. */
export const paymentV1: Model = (() => {
  const m = clone(paymentV0)
  m.id = 'payment-retry-v1'
  m.title = 'Payment retry with deduplication'
  m.params.push({ ...card('keyRetention', 'Key retention (ticks)', Q.retention), value: 99, domain: [99, 2] })
  const seenAt: Var = { ...card('seenAt', 'When the request was first seen', Q.dedupe), scope: 'provider', type: { kind: 'int', min: -1, max: 8 }, init: -1, readers: [], writers: [], durable: true }
  m.vars.push(seenAt)
  const charge = byId(m.transitions, 'charge')
  charge.guard = lt(v('seenAt'), lit(0))
  charge.effects = [{ set: 'charges', to: add(v('charges'), lit(1)) }, { set: 'seenAt', to: now }, { send: 'ok' }]
  const dedupe: Transition = {
    ...card('dedupe', 'Recognise a repeated request', Q.dedupe),
    actor: 'provider',
    trigger: { on: 'receive', message: 'pay' },
    guard: ge(v('seenAt'), lit(0)),
    effects: [{ send: 'ok' }],
  }
  const forget: Transition = {
    ...card('forget', 'Forget the request', Q.retention),
    actor: 'provider',
    trigger: { on: 'env' },
    guard: and(ge(v('seenAt'), lit(0)), ge(sub(now, v('seenAt')), p('keyRetention'))),
    effects: [{ set: 'seenAt', to: lit(-1) }],
  }
  m.transitions.push(dedupe, forget)
  return m
})()

/** The rules policy `solve` produces for v1: one rule for the only snapshot reached. */
export const paymentV1Adopted: Model = withPolicy(paymentV1, 'onTimeout', {
  kind: 'rules',
  rules: [{ when: and(eq(v('phase'), lit('waiting')), eq(v('attempts'), lit(1))), choose: 'retry' }],
})

/** The keyRetention = 2 mutant of the adopted v1 model, on which the attack traces run. */
export const paymentV1AdoptedShortRetention: Model = (() => {
  const m = clone(paymentV1Adopted)
  byId(m.params, 'keyRetention').value = 2
  return m
})()

/** The budget = 2 mutant of the adopted v1 model. */
export const paymentV1AdoptedBudget2: Model = (() => {
  const m = clone(paymentV1Adopted)
  m.faults.budget = 2
  return m
})()

/** v2: short retention, but the client can read `charges`. */
export const paymentV2: Model = (() => {
  const m = clone(paymentV1)
  m.id = 'payment-retry-v2'
  m.title = 'Payment retry with a status lookup'
  byId(m.params, 'keyRetention').value = 2
  const charges = byId(m.vars, 'charges')
  charges.readers = ['client']
  charges.source = [...(charges.source ?? []), ...from(Q.lookup)]
  return m
})()

export const paymentV2Adopted: Model = withPolicy(paymentV2, 'onTimeout', {
  kind: 'rules',
  rules: [
    { when: and(eq(v('phase'), lit('waiting')), eq(v('attempts'), lit(1)), eq(v('charges'), lit(0))), choose: 'retry' },
    { when: and(eq(v('phase'), lit('waiting')), eq(v('attempts'), lit(1)), eq(v('charges'), lit(1))), choose: 'stop' },
  ],
})

export const modelFixtures: Record<string, Model> = {
  'payment-retry-v0': paymentV0,
  'payment-retry-v1': paymentV1,
  'payment-retry-v1-adopted': paymentV1Adopted,
  'payment-retry-v2': paymentV2,
  'payment-retry-v2-adopted': paymentV2Adopted,
}

/** The sentences the cards quote, in page order. */
export const paymentPageSentences: string[] = Object.values(Q)
