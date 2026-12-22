/**
 * Transactional outbox (research.md section 6): the relay publishes, crashes before recording progress, republishes.
 * Fix: the consumer records the event id in the same transaction as the shipment. Sources: microservices.io; Debezium FAQ.
 *
 * Engine and oracle (models/outbox/expected.json): the design as written violates oneShipment in 6 steps, first found
 * as act(publish), deliver(event, ship), crash(relay), recovered(relay), act(publish), deliver(event, ship).
 * The fixed design holds.
 */
import type { Model } from '../src/contract'
import { add, and, byId, card, clone, eq, f, from, ge, le, lit, ne, not, v, type SeedDesign } from './kit'

const Q = {
  placed: 'When an order is placed, the order service writes a shipping event to the outbox table in the same transaction as the order.',
  relay: 'The outbox relay publishes each event to the shipping service and then marks the event as sent in the outbox table.',
  restart: 'The relay can crash and restart, and after a restart it publishes every event that is not marked as sent.',
  ship: 'The shipping service ships the order when the event arrives, and an event arrives within 1 tick.',
  once: 'An order must never be shipped twice.',
  ships: 'Every order must ship by tick 3.',
  fix: 'The shipping service records the event id in the same transaction as the shipment and skips any event it has already recorded.',
}

const ID = { kind: 'int', min: 0, max: 1 } as const

const failing: Model = {
  schema: 'counterplay.model/1',
  id: 'outbox-v0',
  title: 'Order shipping through an outbox',
  horizon: 3,
  params: [],
  actors: [card('relay', 'Outbox relay', Q.relay, Q.restart), card('shipping', 'Shipping service', Q.ship)],
  vars: [
    { ...card('sent', 'Event marked as sent', Q.relay, Q.restart), scope: 'relay', type: { kind: 'bool' }, init: false, readers: [], writers: [], durable: true },
    {
      ...card('publishing', 'Published, not yet marked as sent', Q.relay),
      note: "Held in the relay's memory, so a crash loses it.",
      scope: 'relay',
      type: { kind: 'bool' },
      init: false,
      readers: [],
      writers: [],
      durable: false,
    },
    { ...card('shipments', 'Shipments made', Q.ship, Q.once), scope: 'shipping', type: { kind: 'int', min: 0, max: 2 }, init: 0, readers: [], writers: [], durable: true },
  ],
  messages: [{ ...card('event', 'Shipping event', Q.placed, Q.ship), from: 'relay', to: 'shipping', fields: [{ name: 'id', type: { ...ID } }], maxDelay: lit(1) }],
  timers: [],
  transitions: [
    {
      ...card('publish', 'Publish the event', Q.relay, Q.restart),
      actor: 'relay',
      trigger: { on: 'internal' },
      guard: and(not(v('sent')), not(v('publishing'))),
      effects: [{ send: 'event', fields: { id: lit(1) } }, { set: 'publishing', to: lit(true) }],
    },
    {
      ...card('markSent', 'Mark the event as sent', Q.relay),
      actor: 'relay',
      trigger: { on: 'internal' },
      guard: v('publishing'),
      effects: [{ set: 'sent', to: lit(true) }, { set: 'publishing', to: lit(false) }],
    },
    {
      ...card('ship', 'Ship the order', Q.ship),
      actor: 'shipping',
      trigger: { on: 'receive', message: 'event' },
      guard: lit(true),
      effects: [{ set: 'shipments', to: add(v('shipments'), lit(1)) }],
    },
  ],
  decisions: [],
  faults: { budget: 1, lose: [], duplicate: [], crash: ['relay'], pause: [] },
  requirements: [
    { ...card('oneShipment', 'Shipped at most once', Q.once), kind: 'safety', predicate: le(v('shipments'), lit(1)) },
    { ...card('shipped', 'Shipped by the deadline', Q.ships), kind: 'completion', predicate: ge(v('shipments'), lit(1)), by: 3 },
  ],
}

const fixed: Model = (() => {
  const m = clone(failing)
  m.id = 'outbox-v1'
  m.title = 'Order shipping through an outbox, with an idempotent consumer'
  m.vars.push({ ...card('processed', 'Last event id recorded', Q.fix), scope: 'shipping', type: { ...ID }, init: 0, readers: [], writers: [], durable: true })
  const ship = byId(m.transitions, 'ship')
  ship.guard = ne(v('processed'), f('id'))
  ship.effects = [{ set: 'shipments', to: add(v('shipments'), lit(1)) }, { set: 'processed', to: f('id') }]
  ship.source = [...ship.source!, ...from(Q.fix)]
  m.transitions.push({
    ...card('skipDuplicate', 'Skip an event already recorded', Q.fix),
    actor: 'shipping',
    trigger: { on: 'receive', message: 'event' },
    guard: eq(v('processed'), f('id')),
    effects: [],
  })
  return m
})()

export const outbox: SeedDesign = {
  id: 'outbox',
  page: {
    title: 'Order shipping through an outbox',
    sections: [
      { paragraphs: [[Q.placed, Q.relay, Q.restart], [Q.ship]] },
      { heading: 'Requirements', paragraphs: [[Q.once, Q.ships]] },
      { heading: 'Proposed fix', paragraphs: [[Q.fix]] },
    ],
  },
  failing,
  fixed,
}
