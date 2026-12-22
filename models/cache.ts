/**
 * Cache invalidation (research.md section 6): the reader misses and reads v1, the writer commits v2 and deletes the key,
 * the reader stores v1. No fault is needed. Fix: a lease on miss that a delete cancels. Source: NSDI 2013 section 3.2.1.
 *
 * Engine and oracle agree (expected.json): the design as written violates agree at tick 1 in 6 steps:
 * act(miss), act(readDb), env(commit), act(invalidate), act(fill), tick. The fixed design holds.
 */
import type { Model } from '../src/contract'
import { and, byId, card, clone, eq, from, lit, not, or, v, type SeedDesign } from './kit'

const Q = {
  miss: 'On a cache miss, the web server reads the value from the database and then stores what it read in the cache.',
  update: 'To change the value, a web server writes the new value to the database and then deletes the key from the cache.',
  start: 'The cache starts empty, and the database holds version 1.',
  concurrent: 'One server may be reading while another is changing the value, and nothing fails.',
  agree: 'By tick 1, the cache must be empty or hold the same version as the database.',
  lease: 'On a miss, the cache hands the web server a lease, and deleting the key cancels any lease on it.',
  fill: 'The web server stores what it read only if its lease is still valid.',
}

const VERSION = { kind: 'int', min: 0, max: 2 } as const

const failing: Model = {
  schema: 'counterplay.model/1',
  id: 'cache-v0',
  title: 'Read-through cache',
  horizon: 1,
  params: [],
  actors: [card('reader', 'Reading server', Q.miss, Q.concurrent), card('writer', 'Updating server', Q.update, Q.concurrent)],
  vars: [
    { ...card('dbVersion', 'Version in the database', Q.start, Q.update), scope: 'shared', type: { kind: 'int', min: 1, max: 2 }, init: 1, readers: ['reader'], writers: ['writer'], durable: true },
    {
      ...card('cacheVersion', 'Version in the cache', Q.start, Q.miss),
      note: '0 means the key is not in the cache.',
      scope: 'shared',
      type: { ...VERSION },
      init: 0,
      readers: ['reader'],
      writers: ['reader', 'writer'],
      durable: true,
    },
    { ...card('readPhase', 'Reading step', Q.miss), scope: 'reader', type: { kind: 'enum', values: ['start', 'missed', 'loaded', 'done'] }, init: 'start', readers: [], writers: [], durable: true },
    { ...card('readVersion', 'Version read from the database', Q.miss), scope: 'reader', type: { ...VERSION }, init: 0, readers: [], writers: [], durable: true },
    { ...card('writePhase', 'Updating step', Q.update), scope: 'writer', type: { kind: 'enum', values: ['idle', 'committed', 'done'] }, init: 'idle', readers: [], writers: [], durable: true },
  ],
  messages: [],
  timers: [],
  transitions: [
    {
      ...card('miss', 'Find the key missing', Q.miss),
      actor: 'reader',
      trigger: { on: 'internal' },
      guard: and(eq(v('readPhase'), lit('start')), eq(v('cacheVersion'), lit(0))),
      effects: [{ set: 'readPhase', to: lit('missed') }],
    },
    {
      ...card('readDb', 'Read the database', Q.miss),
      actor: 'reader',
      trigger: { on: 'internal' },
      guard: eq(v('readPhase'), lit('missed')),
      effects: [{ set: 'readVersion', to: v('dbVersion') }, { set: 'readPhase', to: lit('loaded') }],
    },
    {
      ...card('fill', 'Store what it read in the cache', Q.miss),
      actor: 'reader',
      trigger: { on: 'internal' },
      guard: eq(v('readPhase'), lit('loaded')),
      effects: [{ set: 'cacheVersion', to: v('readVersion') }, { set: 'readPhase', to: lit('done') }],
    },
    {
      ...card('commit', 'Write version 2 to the database', Q.update),
      actor: 'writer',
      trigger: { on: 'env' },
      guard: eq(v('writePhase'), lit('idle')),
      effects: [{ set: 'dbVersion', to: lit(2) }, { set: 'writePhase', to: lit('committed') }],
    },
    {
      ...card('invalidate', 'Delete the key from the cache', Q.update),
      actor: 'writer',
      trigger: { on: 'internal' },
      guard: eq(v('writePhase'), lit('committed')),
      effects: [{ set: 'cacheVersion', to: lit(0) }, { set: 'writePhase', to: lit('done') }],
    },
  ],
  decisions: [],
  faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
  requirements: [
    {
      ...card('agree', 'The cache agrees with the database', Q.agree),
      kind: 'completion',
      predicate: or(eq(v('cacheVersion'), lit(0)), eq(v('cacheVersion'), v('dbVersion'))),
      by: 1,
    },
  ],
}

const fixed: Model = (() => {
  const m = clone(failing)
  m.id = 'cache-v1'
  m.title = 'Read-through cache with leases'
  m.vars.push({ ...card('leaseValid', "The reading server's lease is valid", Q.lease), scope: 'shared', type: { kind: 'bool' }, init: false, readers: ['reader'], writers: ['reader', 'writer'], durable: true })
  const miss = byId(m.transitions, 'miss')
  miss.effects.push({ set: 'leaseValid', to: lit(true) })
  miss.source = [...miss.source!, ...from(Q.lease)]
  const invalidate = byId(m.transitions, 'invalidate')
  invalidate.effects.push({ set: 'leaseValid', to: lit(false) })
  invalidate.source = [...invalidate.source!, ...from(Q.lease)]
  const fill = byId(m.transitions, 'fill')
  fill.guard = and(eq(v('readPhase'), lit('loaded')), v('leaseValid'))
  fill.effects.push({ set: 'leaseValid', to: lit(false) })
  fill.source = [...fill.source!, ...from(Q.fill)]
  m.transitions.push({
    ...card('skipFill', 'Skip storing: the lease was cancelled', Q.fill),
    actor: 'reader',
    trigger: { on: 'internal' },
    guard: and(eq(v('readPhase'), lit('loaded')), not(v('leaseValid'))),
    effects: [{ set: 'readPhase', to: lit('done') }],
  })
  return m
})()

export const cache: SeedDesign = {
  id: 'cache',
  page: {
    title: 'Read-through cache',
    sections: [
      { paragraphs: [[Q.miss, Q.update], [Q.start, Q.concurrent]] },
      { heading: 'Requirements', paragraphs: [[Q.agree]] },
      { heading: 'Proposed fix', paragraphs: [[Q.lease, Q.fill]] },
    ],
  },
  failing,
  fixed,
}
