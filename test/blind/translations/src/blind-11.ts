import type { Model, Transition } from '../../../../src/contract'
import { add, and, designPage, enm, eq, ge, int, le, lit, lt, ne, p, v } from './kit'

const { card } = designPage('blind-11')
const Q = {
  owes: 'The publisher owes one share each to a staff author and a guest author.',
  zero: 'Both balances start at zero.',
  start: 'At tick 0 the batch runner sends one instruction to payroll and one queued instruction to the guest payout gateway, starts a 3-tick timer and begins counting receipts from zero.',
  payroll: 'Payroll credits the staff share on first delivery and returns a receipt.',
  repeats: 'It checks the batch on repeats and replies without crediting again.',
  gateway: 'The gateway handles both queued and direct instructions for the guest.',
  posts: 'It posts the share only if the batch has no guest posting yet and returns a receipt in either case.',
  oneStep: 'Each handler posts and replies in one step.',
  ledgers: 'Each payment system sees only its own ledger and incoming instructions.',
  count: 'The runner adds one to its count for each receipt until the count reaches two, then closes the batch and cancels the timer.',
  resend: 'If the timer fires with fewer than two receipts, it resends both instructions once over direct connections and sets no further timer.',
  retains: 'The runner retains only the receipt count and its dispatch state.',
  noLookup: 'It has no balance lookup.',
  delay: 'All instructions and receipts take 0 or 1 tick, in any order.',
  budget: 'Allow up to two faults total.',
  faults: 'Each fault either drops the initial queued guest instruction or makes one extra copy of an in-flight payroll receipt, with the original deadline.',
  noOther: 'No other messages can be lost or copied.',
  noCrash: 'Neither a crash nor a pause is in scope.',
  follow: 'We’ll follow both postings through tick 5.',
  once: 'Neither author may receive more than one share from this batch.',
  both: 'Both authors must have their share by the end of tick 5.',
}

const SHARES = int(0, 2)

function countReceipt(message: string, who: string): Transition[] {
  return [
    {
      ...card(`count${who}`, `Count the ${who.toLowerCase()} receipt`, Q.count),
      actor: 'runner',
      trigger: { on: 'receive', message },
      guard: and(ne(v('dispatch'), lit('closed')), eq(v('receipts'), lit(0))),
      effects: [{ set: 'receipts', to: add(v('receipts'), lit(1)) }],
    },
    {
      ...card(`close${who}`, `Count the ${who.toLowerCase()} receipt, close the batch and cancel the timer`, Q.count),
      actor: 'runner',
      trigger: { on: 'receive', message },
      guard: and(ne(v('dispatch'), lit('closed')), eq(v('receipts'), lit(1))),
      effects: [{ set: 'receipts', to: add(v('receipts'), lit(1)) }, { set: 'dispatch', to: lit('closed') }, { cancelTimer: 'batchTimer' }],
    },
  ]
}

function guestHandlers(message: string, which: string): Transition[] {
  return [
    {
      ...card(`postGuest${which}`, `Post the guest share (${which.toLowerCase()} instruction) and return a receipt`, Q.gateway, Q.posts, Q.oneStep),
      actor: 'gateway',
      trigger: { on: 'receive', message },
      guard: eq(v('guestBalance'), lit(0)),
      effects: [{ set: 'guestBalance', to: add(v('guestBalance'), lit(1)) }, { send: 'guestReceipt' }],
    },
    {
      ...card(`replyGuest${which}`, `Already posted (${which.toLowerCase()} instruction): return a receipt`, Q.posts),
      actor: 'gateway',
      trigger: { on: 'receive', message },
      guard: ge(v('guestBalance'), lit(1)),
      effects: [{ send: 'guestReceipt' }],
    },
  ]
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-11',
  title: 'Settling a two-author royalty batch',
  horizon: 5,
  params: [{ ...card('batchTimeout', 'Batch timer (ticks)', Q.start), value: 3 }],
  actors: [
    card('runner', 'Batch runner', Q.start, Q.retains, Q.noLookup, Q.noCrash),
    card('payroll', 'Payroll', Q.payroll, Q.ledgers),
    card('gateway', 'Guest payout gateway', Q.gateway, Q.ledgers),
  ],
  vars: [
    { ...card('dispatch', 'Dispatch state', Q.start, Q.count, Q.resend, Q.retains), scope: 'runner', type: enm('notSent', 'sent', 'resent', 'closed'), init: 'notSent', readers: [], writers: [], durable: true },
    { ...card('receipts', 'Receipt count', Q.start, Q.count, Q.retains), scope: 'runner', type: int(0, 2), init: 0, readers: [], writers: [], durable: true },
    { ...card('staffBalance', 'Staff author shares', Q.owes, Q.zero, Q.payroll), scope: 'payroll', type: SHARES, init: 0, readers: [], writers: [], durable: true },
    { ...card('guestBalance', 'Guest author shares', Q.owes, Q.zero, Q.posts), scope: 'gateway', type: SHARES, init: 0, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('payrollInstruction', 'Payroll instruction', Q.start, Q.resend, Q.delay, Q.noOther), from: 'runner', to: 'payroll', fields: [], maxDelay: lit(1) },
    { ...card('queuedGuest', 'Queued guest instruction', Q.start, Q.delay, Q.budget, Q.faults), from: 'runner', to: 'gateway', fields: [], maxDelay: lit(1) },
    { ...card('directGuest', 'Direct guest instruction', Q.resend, Q.delay, Q.noOther), from: 'runner', to: 'gateway', fields: [], maxDelay: lit(1) },
    { ...card('payrollReceipt', 'Payroll receipt', Q.payroll, Q.delay, Q.budget, Q.faults), from: 'payroll', to: 'runner', fields: [], maxDelay: lit(1) },
    { ...card('guestReceipt', 'Guest receipt', Q.posts, Q.delay, Q.noOther), from: 'gateway', to: 'runner', fields: [], maxDelay: lit(1) },
  ],
  timers: [{ ...card('batchTimer', 'Batch timer', Q.start), actor: 'runner' }],
  transitions: [
    {
      ...card('dispatchBatch', 'Send both instructions and start the timer', Q.start),
      actor: 'runner',
      trigger: { on: 'internal' },
      guard: eq(v('dispatch'), lit('notSent')),
      effects: [
        { send: 'payrollInstruction' },
        { send: 'queuedGuest' },
        { startTimer: 'batchTimer', after: p('batchTimeout') },
        { set: 'receipts', to: lit(0) },
        { set: 'dispatch', to: lit('sent') },
      ],
    },
    ...countReceipt('payrollReceipt', 'Payroll'),
    ...countReceipt('guestReceipt', 'Guest'),
    {
      ...card('resendBoth', 'Resend both instructions directly, no further timer', Q.resend),
      actor: 'runner',
      trigger: { on: 'timeout', timer: 'batchTimer' },
      guard: and(eq(v('dispatch'), lit('sent')), lt(v('receipts'), lit(2))),
      effects: [{ send: 'payrollInstruction' }, { send: 'directGuest' }, { set: 'dispatch', to: lit('resent') }],
    },
    {
      ...card('creditStaff', 'Credit the staff share and return a receipt', Q.payroll, Q.oneStep),
      actor: 'payroll',
      trigger: { on: 'receive', message: 'payrollInstruction' },
      guard: eq(v('staffBalance'), lit(0)),
      effects: [{ set: 'staffBalance', to: add(v('staffBalance'), lit(1)) }, { send: 'payrollReceipt' }],
    },
    {
      ...card('replyStaff', 'Repeat: reply without crediting', Q.repeats),
      actor: 'payroll',
      trigger: { on: 'receive', message: 'payrollInstruction' },
      guard: ge(v('staffBalance'), lit(1)),
      effects: [{ send: 'payrollReceipt' }],
    },
    ...guestHandlers('queuedGuest', 'Queued'),
    ...guestHandlers('directGuest', 'Direct'),
  ],
  decisions: [],
  faults: { budget: 2, lose: ['queuedGuest'], duplicate: ['payrollReceipt'], crash: [], pause: [] },
  requirements: [
    { ...card('oneShareEach', 'No author receives more than one share', Q.once), kind: 'safety', predicate: and(le(v('staffBalance'), lit(1)), le(v('guestBalance'), lit(1))) },
    { ...card('bothPaid', 'Both authors have their share by the end of tick 5', Q.both, Q.follow), kind: 'completion', predicate: and(ge(v('staffBalance'), lit(1)), ge(v('guestBalance'), lit(1))), by: 5 },
  ],
}
