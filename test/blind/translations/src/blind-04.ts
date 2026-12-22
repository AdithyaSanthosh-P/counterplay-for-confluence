import type { Model, Transition } from '../../../../src/contract'
import { and, bool, designPage, enm, eq, f, ge, int, lit, lt, ne, not, now, or, v } from './kit'

const { card } = designPage('blind-04')
const Q = {
  leased: 'At tick 0 a coordinator has leased the empty export slot to the primary builder under ticket 7.',
  expires: 'The lease expires at the start of tick 3.',
  standby: 'A standby builder has a second copy ready.',
  clock: 'Both builders and the coordinator use the same clock.',
  window: 'The export window closes at the end of tick 7.',
  primary: 'The primary sends one renewal for ticket 7 at tick 1 and one finished file tagged 7 at tick 3, without waiting for confirmation.',
  renew: 'On a renewal received before tick 3, the coordinator moves the expiry to the start of tick 5.',
  later: 'It ignores later renewals.',
  handoff: 'If the slot is still empty at expiry, the coordinator immediately switches the lease to ticket 8 and sends a work order to the standby.',
  ticket8: 'Ticket 8 lasts through tick 7.',
  returns: 'The standby returns its prepared file tagged 8 immediately on receipt.',
  publish: 'The coordinator publishes an incoming file in the delivery step only if the slot is empty and the ticket matches the current, unexpired lease.',
  tooLate: 'A file arriving exactly at expiry is too late for that lease, even if the handoff has yet to run.',
  closes: 'Publication closes the slot.',
  coordReads: 'Only the coordinator reads the slot and lease records.',
  builders: 'The builders know their own schedule or work order and have no other feedback.',
  delay: 'Each message takes 0 or 1 tick in any order.',
  incident: 'Allow one incident total, either a lost renewal or a primary pause of up to 2 ticks at any time.',
  pauseClock: 'A pause leaves the clock running.',
  overdue: 'The primary sends overdue items on resuming, in either order if both are due.',
  none: 'There are no other losses, duplicates, crashes, pauses or retries.',
  noPrimary: 'Once the standby takes over, the coordinator must never publish the primary’s file.',
  published: 'The export slot must contain a published file by the end of tick 7.',
}

const TICKET = int(7, 8)

function onFile(message: string, who: string): Transition[] {
  const ok = and(eq(v('slot'), lit('empty')), eq(f('tag'), v('ticket')), lt(now, v('expiry')))
  return [
    {
      ...card(`publish${who}`, `Publish the ${who.toLowerCase()}'s file`, Q.publish, Q.tooLate, Q.closes),
      actor: 'coordinator',
      trigger: { on: 'receive', message },
      guard: ok,
      effects: [{ set: 'slot', to: lit('published') }, { set: 'publishedTag', to: f('tag') }],
    },
    {
      ...card(`refuse${who}`, `Refuse the ${who.toLowerCase()}'s file`, Q.publish, Q.tooLate),
      actor: 'coordinator',
      trigger: { on: 'receive', message },
      guard: not(ok),
      effects: [],
    },
  ]
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-04',
  title: 'Renewing the morning export slot',
  horizon: 7,
  params: [],
  actors: [
    card('coordinator', 'Coordinator', Q.leased, Q.coordReads),
    card('primary', 'Primary builder', Q.leased, Q.builders, Q.incident, Q.pauseClock, Q.none),
    card('standby', 'Standby builder', Q.standby, Q.builders),
  ],
  vars: [
    { ...card('ticket', 'Current lease ticket', Q.leased, Q.handoff, Q.coordReads), scope: 'coordinator', type: TICKET, init: 7, readers: [], writers: [], durable: true },
    {
      ...card('expiry', 'Lease expires at the start of tick', Q.expires, Q.renew, Q.ticket8, Q.coordReads),
      scope: 'coordinator',
      type: int(0, 8),
      init: 3,
      readers: [],
      writers: [],
      durable: true,
    },
    { ...card('slot', 'Export slot', Q.leased, Q.closes, Q.coordReads), scope: 'coordinator', type: enm('empty', 'published'), init: 'empty', readers: [], writers: [], durable: true },
    {
      ...card('publishedTag', 'Tag of the published file', Q.publish),
      note: '0 means nothing is published.',
      scope: 'coordinator',
      type: int(0, 8),
      init: 0,
      readers: [],
      writers: [],
      durable: true,
    },
    { ...card('renewalSent', 'Renewal sent', Q.primary, Q.builders), scope: 'primary', type: bool(), init: false, readers: [], writers: [], durable: true },
    { ...card('fileSent', 'File sent', Q.primary, Q.builders), scope: 'primary', type: bool(), init: false, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('renewal', 'Renewal', Q.primary, Q.delay, Q.incident), from: 'primary', to: 'coordinator', fields: [{ name: 'ticket', type: TICKET }], maxDelay: lit(1) },
    { ...card('primaryFile', "Primary's file", Q.primary, Q.delay), from: 'primary', to: 'coordinator', fields: [{ name: 'tag', type: TICKET }], maxDelay: lit(1) },
    { ...card('workOrder', 'Work order', Q.handoff, Q.delay), from: 'coordinator', to: 'standby', fields: [], maxDelay: lit(1) },
    { ...card('standbyFile', "Standby's file", Q.returns, Q.delay), from: 'standby', to: 'coordinator', fields: [{ name: 'tag', type: TICKET }], maxDelay: lit(1) },
  ],
  timers: [],
  transitions: [
    {
      ...card('sendRenewal', 'Send the renewal for ticket 7', Q.primary, Q.overdue, Q.clock),
      actor: 'primary',
      trigger: { on: 'internal' },
      guard: and(not(v('renewalSent')), ge(now, lit(1))),
      effects: [{ send: 'renewal', fields: { ticket: lit(7) } }, { set: 'renewalSent', to: lit(true) }],
    },
    {
      ...card('sendFile', 'Send the file tagged 7', Q.primary, Q.overdue, Q.clock),
      actor: 'primary',
      trigger: { on: 'internal' },
      guard: and(not(v('fileSent')), ge(now, lit(3))),
      effects: [{ send: 'primaryFile', fields: { tag: lit(7) } }, { set: 'fileSent', to: lit(true) }],
    },
    {
      ...card('extend', 'Move the expiry to the start of tick 5', Q.renew),
      actor: 'coordinator',
      trigger: { on: 'receive', message: 'renewal' },
      guard: lt(now, lit(3)),
      effects: [{ set: 'expiry', to: lit(5) }],
    },
    {
      ...card('ignoreRenewal', 'Ignore a later renewal', Q.later),
      actor: 'coordinator',
      trigger: { on: 'receive', message: 'renewal' },
      guard: ge(now, lit(3)),
      effects: [],
    },
    {
      ...card('switchLease', 'Switch the lease to ticket 8 and send the work order', Q.handoff, Q.ticket8),
      actor: 'coordinator',
      trigger: { on: 'internal' },
      guard: and(eq(v('slot'), lit('empty')), eq(v('ticket'), lit(7)), ge(now, v('expiry'))),
      effects: [{ set: 'ticket', to: lit(8) }, { set: 'expiry', to: lit(8) }, { send: 'workOrder' }],
    },
    ...onFile('primaryFile', 'Primary'),
    ...onFile('standbyFile', 'Standby'),
    {
      ...card('returnFile', 'Return the prepared file tagged 8', Q.returns),
      actor: 'standby',
      trigger: { on: 'receive', message: 'workOrder' },
      guard: lit(true),
      effects: [{ send: 'standbyFile', fields: { tag: lit(8) } }],
    },
  ],
  decisions: [],
  faults: { budget: 1, lose: ['renewal'], duplicate: [], crash: [], pause: [{ actor: 'primary', maxTicks: 2 }] },
  requirements: [
    {
      ...card('noPrimaryAfterTakeover', "The primary's file is never published after the standby takes over", Q.noPrimary),
      kind: 'safety',
      predicate: or(ne(v('ticket'), lit(8)), ne(v('publishedTag'), lit(7))),
    },
    { ...card('fileBy7', 'A file published by the end of tick 7', Q.published, Q.window), kind: 'completion', predicate: eq(v('slot'), lit('published')), by: 7 },
  ],
}
