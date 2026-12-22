import type { Model, Transition } from '../../../../src/contract'
import { and, bool, designPage, eq, f, ge, int, ite, lit, lt, ne, not, now, or, v } from './kit'

const { card } = designPage('blind-02')
const Q = {
  intro: 'The kiosk quotes a cached fare while the timetable service distributes the next tariff.',
  start: 'At tick 0 the service and the kiosk both have revision 4.',
  min: 'The kiosk’s minimum acceptable revision is also 4.',
  window: 'The tariff change window ends at tick 3.',
  usual: 'The service sends the usual refresh carrying revision 4 at tick 0.',
  adopt: 'At tick 1 it adopts revision 5 and sends two messages together, a change notice naming revision 5 and a refresh carrying the new fare.',
  oldDelay: 'The old refresh takes 0 to 3 ticks.',
  newDelay: 'Each of the other two messages takes 0 to 2 ticks.',
  order: 'The channels impose no ordering, even on deliveries in the same tick.',
  notice: 'On the notice the kiosk raises its minimum to 5 and evicts any entry below that minimum.',
  refresh: 'On a refresh it installs the fare if the revision meets the minimum and is at least as recent as the cached entry, treating an empty slot as older than any fare.',
  discard: 'Otherwise it discards the refresh.',
  atomic: 'Each handler is atomic.',
  quotes: 'Only a cached fare is available for quotes.',
  dup: 'At most one message of any kind can be duplicated.',
  deadline: 'Both copies keep the original deadline.',
  noLoss: 'Nothing is lost.',
  noCrash: 'Neither process pauses or crashes.',
  noOther: 'There are no other refreshes or timers.',
  sees: 'Each side sees its own state and incoming messages only.',
  never4: 'Once the kiosk processes the change notice it must never offer revision 4 again.',
  quote5: 'At the end of tick 3 the kiosk must be able to quote revision 5 from its cache.',
}

const REV = int(4, 5)

function refreshHandlers(message: string, which: string): Transition[] {
  const accepts = and(ge(f('rev'), v('minRev')), ge(f('rev'), v('cached')))
  return [
    {
      ...card(`install${which}`, `Install the fare from the ${which.toLowerCase()} refresh`, Q.refresh, Q.atomic),
      actor: 'kiosk',
      trigger: { on: 'receive', message },
      guard: accepts,
      effects: [{ set: 'cached', to: f('rev') }],
    },
    {
      ...card(`discard${which}`, `Discard the ${which.toLowerCase()} refresh`, Q.discard),
      actor: 'kiosk',
      trigger: { on: 'receive', message },
      guard: not(accepts),
      effects: [],
    },
  ]
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-02',
  title: 'Fare updates at a station kiosk',
  horizon: 3,
  params: [],
  actors: [card('service', 'Timetable service', Q.intro, Q.sees), card('kiosk', 'Kiosk', Q.intro, Q.sees, Q.noCrash)],
  vars: [
    { ...card('serviceRev', 'Service revision', Q.start, Q.adopt), scope: 'service', type: REV, init: 4, readers: [], writers: [], durable: true },
    { ...card('serviceStep', 'Messages sent so far', Q.usual, Q.adopt, Q.noOther), scope: 'service', type: int(0, 2), init: 0, readers: [], writers: [], durable: true },
    { ...card('minRev', 'Minimum acceptable revision', Q.min, Q.notice), scope: 'kiosk', type: REV, init: 4, readers: [], writers: [], durable: true },
    {
      ...card('cached', 'Cached fare revision', Q.start, Q.refresh, Q.quotes),
      note: '0 means the slot is empty, older than any fare.',
      scope: 'kiosk',
      type: int(0, 5),
      init: 4,
      readers: [],
      writers: [],
      durable: true,
    },
    { ...card('noticed', 'Change notice processed', Q.notice, Q.never4), scope: 'kiosk', type: bool(), init: false, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('oldRefresh', 'Usual refresh (revision 4)', Q.usual, Q.oldDelay, Q.order, Q.dup, Q.deadline, Q.noLoss), from: 'service', to: 'kiosk', fields: [{ name: 'rev', type: REV }], maxDelay: lit(3) },
    { ...card('changeNotice', 'Change notice', Q.adopt, Q.newDelay, Q.order, Q.dup, Q.deadline, Q.noLoss), from: 'service', to: 'kiosk', fields: [{ name: 'rev', type: REV }], maxDelay: lit(2) },
    { ...card('newRefresh', 'Refresh with the new fare', Q.adopt, Q.newDelay, Q.order, Q.dup, Q.deadline, Q.noLoss), from: 'service', to: 'kiosk', fields: [{ name: 'rev', type: REV }], maxDelay: lit(2) },
  ],
  timers: [],
  transitions: [
    {
      ...card('sendUsual', 'Send the usual refresh', Q.usual),
      actor: 'service',
      trigger: { on: 'internal' },
      guard: eq(v('serviceStep'), lit(0)),
      effects: [{ send: 'oldRefresh', fields: { rev: v('serviceRev') } }, { set: 'serviceStep', to: lit(1) }],
    },
    {
      ...card('adopt5', 'Adopt revision 5 and send the notice and the refresh', Q.adopt),
      actor: 'service',
      trigger: { on: 'internal' },
      guard: and(eq(v('serviceStep'), lit(1)), ge(now, lit(1))),
      effects: [
        { set: 'serviceRev', to: lit(5) },
        { set: 'serviceStep', to: lit(2) },
        { send: 'changeNotice', fields: { rev: lit(5) } },
        { send: 'newRefresh', fields: { rev: lit(5) } },
      ],
    },
    {
      ...card('onNotice', 'Raise the minimum and evict older entries', Q.notice, Q.atomic),
      actor: 'kiosk',
      trigger: { on: 'receive', message: 'changeNotice' },
      guard: lit(true),
      effects: [
        { set: 'minRev', to: f('rev') },
        { set: 'cached', to: ite(lt(v('cached'), f('rev')), lit(0), v('cached')) },
        { set: 'noticed', to: lit(true) },
      ],
    },
    ...refreshHandlers('oldRefresh', 'Usual'),
    ...refreshHandlers('newRefresh', 'New'),
  ],
  decisions: [],
  faults: { budget: 1, lose: [], duplicate: ['oldRefresh', 'changeNotice', 'newRefresh'], crash: [], pause: [] },
  requirements: [
    { ...card('never4', 'Revision 4 never offered after the notice', Q.never4, Q.quotes), kind: 'safety', predicate: or(not(v('noticed')), ne(v('cached'), lit(4))) },
    { ...card('quote5', 'Revision 5 in the cache at the end of tick 3', Q.quote5, Q.window), kind: 'completion', predicate: eq(v('cached'), lit(5)), by: 3 },
  ],
}

