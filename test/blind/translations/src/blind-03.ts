import type { Model } from '../../../../src/contract'
import { add, and, designPage, enm, eq, ge, gt, int, le, lit, or, p, v } from './kit'

const { card } = designPage('blind-03')
const Q = {
  returned: 'A rider has returned a bike.',
  auth: 'At tick 0 the acquirer has an unused authorization for the full fare.',
  valid: 'The hold is valid through tick 3 and expires at the start of tick 4.',
  track: 'We’ll track settlement through tick 5.',
  clock: 'Both systems use the same clock.',
  send: 'The dock sends a capture against that authorization at tick 0 and starts a 3-tick timer.',
  receipt: 'A receipt closes the rental and cancels the timer.',
  resubmit: 'If the timer fires first, the dock resubmits the same capture once and waits for a receipt without another timer.',
  first: 'The first receipt closes the rental even after resubmission.',
  further: 'Further receipts have no effect.',
  settle: 'On delivery the acquirer settles an unused hold if it is still valid and immediately sends a receipt.',
  record: 'It records settlement in that same step.',
  again: 'A request for an already settled hold gets another receipt even after expiry.',
  decline: 'An expired, unused hold is declined without a receipt.',
  delay: 'Each capture and each receipt takes 0 or 1 tick.',
  lose: 'At most one message in total can be lost, in either direction.',
  none: 'There are no duplicates, pauses or crashes.',
  dockSees: 'The dock sees only its own rental state, timer and receipts.',
  acqSees: 'Only the acquirer can read its settlement records.',
  noSecond: 'A ride must never generate a second settlement.',
  settled: 'The acquirer must have settled the fare against the original hold by the end of tick 5.',
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-03',
  title: 'Closing the hold on a bike rental',
  horizon: 5,
  params: [
    { ...card('captureTimeout', 'Capture timer (ticks)', Q.send), value: 3 },
    { ...card('lastValidTick', 'Last tick the hold is valid', Q.valid), value: 3 },
  ],
  actors: [card('dock', 'Dock', Q.returned, Q.dockSees), card('acquirer', 'Acquirer', Q.auth, Q.acqSees)],
  vars: [
    {
      ...card('rental', 'Rental state', Q.send, Q.receipt, Q.resubmit, Q.dockSees),
      scope: 'dock',
      type: enm('open', 'waiting', 'resubmitted', 'closed'),
      init: 'open',
      readers: [],
      writers: [],
      durable: true,
    },
    { ...card('settlements', 'Settlements recorded', Q.auth, Q.record, Q.acqSees), scope: 'acquirer', type: int(0, 2), init: 0, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('capture', 'Capture', Q.send, Q.delay, Q.lose, Q.none), from: 'dock', to: 'acquirer', fields: [], maxDelay: lit(1) },
    { ...card('receipt', 'Receipt', Q.settle, Q.delay, Q.lose), from: 'acquirer', to: 'dock', fields: [], maxDelay: lit(1) },
  ],
  timers: [{ ...card('captureTimer', 'Capture timer', Q.send), actor: 'dock' }],
  transitions: [
    {
      ...card('sendCapture', 'Send the capture and start the timer', Q.send),
      actor: 'dock',
      trigger: { on: 'internal' },
      guard: eq(v('rental'), lit('open')),
      effects: [{ send: 'capture' }, { set: 'rental', to: lit('waiting') }, { startTimer: 'captureTimer', after: p('captureTimeout') }],
    },
    {
      ...card('closeRental', 'Close the rental', Q.receipt, Q.first),
      actor: 'dock',
      trigger: { on: 'receive', message: 'receipt' },
      guard: or(eq(v('rental'), lit('waiting')), eq(v('rental'), lit('resubmitted'))),
      effects: [{ set: 'rental', to: lit('closed') }, { cancelTimer: 'captureTimer' }],
    },
    {
      ...card('extraReceipt', 'Further receipt, no effect', Q.further),
      actor: 'dock',
      trigger: { on: 'receive', message: 'receipt' },
      guard: eq(v('rental'), lit('closed')),
      effects: [],
    },
    {
      ...card('resubmit', 'Resubmit the same capture once', Q.resubmit),
      actor: 'dock',
      trigger: { on: 'timeout', timer: 'captureTimer' },
      guard: eq(v('rental'), lit('waiting')),
      effects: [{ send: 'capture' }, { set: 'rental', to: lit('resubmitted') }],
    },
    {
      ...card('settle', 'Settle the hold and send a receipt', Q.settle, Q.record, Q.valid, Q.clock),
      actor: 'acquirer',
      trigger: { on: 'receive', message: 'capture' },
      guard: and(eq(v('settlements'), lit(0)), le({ now: true }, p('lastValidTick'))),
      effects: [{ set: 'settlements', to: add(v('settlements'), lit(1)) }, { send: 'receipt' }],
    },
    {
      ...card('receiptAgain', 'Send another receipt for a settled hold', Q.again),
      actor: 'acquirer',
      trigger: { on: 'receive', message: 'capture' },
      guard: ge(v('settlements'), lit(1)),
      effects: [{ send: 'receipt' }],
    },
    {
      ...card('decline', 'Decline: the hold has expired', Q.decline, Q.valid),
      actor: 'acquirer',
      trigger: { on: 'receive', message: 'capture' },
      guard: and(eq(v('settlements'), lit(0)), gt({ now: true }, p('lastValidTick'))),
      effects: [],
    },
  ],
  decisions: [],
  faults: { budget: 1, lose: ['capture', 'receipt'], duplicate: [], crash: [], pause: [] },
  requirements: [
    { ...card('noSecondSettlement', 'Never a second settlement', Q.noSecond), kind: 'safety', predicate: le(v('settlements'), lit(1)) },
    { ...card('settledBy5', 'Fare settled by the end of tick 5', Q.settled, Q.track), kind: 'completion', predicate: ge(v('settlements'), lit(1)), by: 5 },
  ],
}
