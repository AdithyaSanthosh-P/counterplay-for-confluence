import type { Model } from '../../../../src/contract'
import { add, bool, designPage, eq, f, ge, int, le, lit, lt, not, and, p, sub, v } from './kit'

const { card } = designPage('blind-06')
const Q = {
  intro: 'A studio booking with a ten-credit deposit got a partial refund before cancellation.',
  start: 'At tick 0 the wallet’s booking record shows three credits refunded and the customer has received those three credits.',
  window: 'The cancellation desk now has through tick 6 to return the balance.',
  send: 'At tick 0 the desk sends a target of ten refunded credits and starts a 2-tick timer.',
  again: 'On each timeout without a receipt it sends the same target again, up to three sends in all.',
  restart: 'It restarts the timer only after the second send.',
  first: 'The first receipt marks the cancellation complete and cancels any timer.',
  later: 'Later receipts are ignored.',
  together: 'A timeout and a receipt due together can run in either order.',
  serial: 'The wallet serializes updates for the booking.',
  credit: 'In one transaction on delivery it credits the customer with the positive difference between the target and the recorded total, advances the recorded total by that amount and sends a receipt.',
  meets: 'If the total already meets the target, it just sends a receipt.',
  walletReads: 'Only the wallet reads these balances.',
  deskKnows: 'The desk knows its send count, timer and receipts.',
  delay: 'Requests and receipts each take 0 or 1 tick.',
  lose: 'Up to two messages in total may be lost in either direction, including both on the same channel.',
  order: 'Messages may arrive out of order.',
  none: 'There are no duplicates, crashes or pauses.',
  never: 'The customer must never receive more than ten credits in refunds for this booking.',
  all: 'By the end of tick 6 the customer must have received all ten credits.',
}

const CREDITS = int(0, 16)

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-06',
  title: 'Returning the balance of a studio deposit',
  horizon: 6,
  params: [
    { ...card('target', 'Refund target (credits)', Q.send), value: 10 },
    { ...card('retryTimeout', 'Desk timer (ticks)', Q.send), value: 2 },
  ],
  actors: [card('desk', 'Cancellation desk', Q.window, Q.deskKnows), card('wallet', 'Wallet', Q.start, Q.serial, Q.walletReads)],
  vars: [
    { ...card('recorded', 'Recorded refund total', Q.start, Q.credit, Q.walletReads), scope: 'wallet', type: CREDITS, init: 3, readers: [], writers: [], durable: true },
    { ...card('received', 'Credits the customer has received', Q.start, Q.credit, Q.walletReads), scope: 'wallet', type: CREDITS, init: 3, readers: [], writers: [], durable: true },
    { ...card('sends', 'Sends so far', Q.again, Q.deskKnows), scope: 'desk', type: int(0, 3), init: 0, readers: [], writers: [], durable: true },
    { ...card('complete', 'Cancellation complete', Q.first, Q.deskKnows), scope: 'desk', type: bool(), init: false, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('refundRequest', 'Refund target request', Q.send, Q.delay, Q.lose, Q.order, Q.none), from: 'desk', to: 'wallet', fields: [{ name: 'target', type: CREDITS }], maxDelay: lit(1) },
    { ...card('receipt', 'Receipt', Q.credit, Q.delay, Q.lose, Q.order, Q.none), from: 'wallet', to: 'desk', fields: [], maxDelay: lit(1) },
  ],
  timers: [{ ...card('deskTimer', 'Desk timer', Q.send, Q.restart), actor: 'desk' }],
  transitions: [
    {
      ...card('firstSend', 'Send the target and start the timer', Q.send),
      actor: 'desk',
      trigger: { on: 'internal' },
      guard: eq(v('sends'), lit(0)),
      effects: [{ send: 'refundRequest', fields: { target: p('target') } }, { set: 'sends', to: lit(1) }, { startTimer: 'deskTimer', after: p('retryTimeout') }],
    },
    {
      ...card('secondSend', 'Send the target again and restart the timer', Q.again, Q.restart, Q.together),
      actor: 'desk',
      trigger: { on: 'timeout', timer: 'deskTimer' },
      guard: and(not(v('complete')), eq(v('sends'), lit(1))),
      effects: [{ send: 'refundRequest', fields: { target: p('target') } }, { set: 'sends', to: lit(2) }, { startTimer: 'deskTimer', after: p('retryTimeout') }],
    },
    {
      ...card('thirdSend', 'Send the target a third time', Q.again, Q.restart, Q.together),
      actor: 'desk',
      trigger: { on: 'timeout', timer: 'deskTimer' },
      guard: and(not(v('complete')), eq(v('sends'), lit(2))),
      effects: [{ send: 'refundRequest', fields: { target: p('target') } }, { set: 'sends', to: lit(3) }],
    },
    {
      ...card('markComplete', 'Mark the cancellation complete', Q.first, Q.together),
      actor: 'desk',
      trigger: { on: 'receive', message: 'receipt' },
      guard: not(v('complete')),
      effects: [{ set: 'complete', to: lit(true) }, { cancelTimer: 'deskTimer' }],
    },
    {
      ...card('ignoreReceipt', 'Ignore a later receipt', Q.later),
      actor: 'desk',
      trigger: { on: 'receive', message: 'receipt' },
      guard: v('complete'),
      effects: [],
    },
    {
      ...card('creditDifference', 'Credit the difference and send a receipt', Q.credit, Q.serial),
      actor: 'wallet',
      trigger: { on: 'receive', message: 'refundRequest' },
      guard: lt(v('recorded'), f('target')),
      effects: [
        { set: 'received', to: add(v('received'), sub(f('target'), v('recorded'))) },
        { set: 'recorded', to: add(v('recorded'), sub(f('target'), v('recorded'))) },
        { send: 'receipt' },
      ],
    },
    {
      ...card('justReceipt', 'Target already met: just send a receipt', Q.meets),
      actor: 'wallet',
      trigger: { on: 'receive', message: 'refundRequest' },
      guard: ge(v('recorded'), f('target')),
      effects: [{ send: 'receipt' }],
    },
  ],
  decisions: [],
  faults: { budget: 2, lose: ['refundRequest', 'receipt'], duplicate: [], crash: [], pause: [] },
  requirements: [
    { ...card('neverOverTen', 'Never more than ten credits refunded', Q.never, Q.intro), kind: 'safety', predicate: le(v('received'), lit(10)) },
    { ...card('allTenBy6', 'All ten credits received by the end of tick 6', Q.all, Q.window), kind: 'completion', predicate: ge(v('received'), lit(10)), by: 6 },
  ],
}
