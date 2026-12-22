import type { Expr, Model } from '../../../../src/contract'
import { add, and, designPage, enm, eq, ge, int, ite, lit, lt, ne, not, now, or, p, v } from './kit'

const { card } = designPage('blind-13')
const Q = {
  previews: 'Before an organizer publishes a link, previews often request it several times.',
  caches: 'The link service caches both Found and Missing answers.',
  start: 'At tick 0 its cache is empty and the directory has no entry.',
  publish: 'The organizer publishes the link at tick 1.',
  tx: 'In one transaction the directory creates the permanent entry and sends a purge to the link service.',
  requests: 'Preview requests arrive at ticks 0 and 2.',
  guest: 'A guest opens the same link at tick 4.',
  atomic: 'The link service handles each request atomically.',
  hit: 'On a hit it uses the cached answer.',
  miss: 'On a miss it reads the directory synchronously, caches the result and uses it.',
  timer: 'After either kind of lookup it sets the entry’s expiry timer to 3 ticks from that lookup, replacing the previous timer.',
  drop: 'Expiry or receipt of a purge drops the entry and cancels any running timer.',
  purgeDelay: 'A purge takes 0 or 1 tick and may be lost once.',
  order: 'A request, purge and expiry in the same tick can run in any order.',
  always: 'The scheduled requests always happen.',
  none: 'No message is duplicated and there are no crashes, pauses, retries or other losses.',
  dirSees: 'The directory cannot see the cache.',
  consults: 'The link service consults the directory only on a miss and records the guest’s response when it serves the request.',
  track: 'We’ll track the link through tick 5.',
  never: 'A preview or guest must never receive Found before publication.',
  guestFound: 'The guest opening the link at tick 4 must receive Found.',
}

const ANSWER = () => enm('none', 'found', 'missing')
/** Requests are scheduled at ticks 0, 2 and 4; the third is the guest's. */
const requestDue = and(lt(v('served'), lit(3)), ge(now, add(v('served'), v('served'))))
const isGuest = eq(v('served'), lit(2))

function serve(answer: Expr) {
  return [
    { set: 'lastAnswer', to: answer },
    { set: 'guestAnswer', to: ite(isGuest, answer, v('guestAnswer')) },
    { set: 'served', to: add(v('served'), lit(1)) },
    { startTimer: 'expiryTimer', after: p('ttl') },
  ]
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-13',
  title: 'Negative lookups for invitation links',
  horizon: 5,
  params: [{ ...card('ttl', 'Cache expiry (ticks)', Q.timer), value: 3 }],
  actors: [card('directory', 'Directory (organizer publishes)', Q.publish, Q.tx, Q.dirSees), card('linkService', 'Link service', Q.caches, Q.consults)],
  vars: [
    { ...card('entry', 'Directory entry exists', Q.start, Q.tx), scope: 'directory', type: { kind: 'bool' }, init: false, readers: ['linkService'], writers: [], durable: true },
    { ...card('cache', 'Cached answer', Q.caches, Q.start, Q.miss, Q.drop), scope: 'linkService', type: ANSWER(), init: 'none', note: "'none' means the cache holds no entry.", readers: [], writers: [], durable: true },
    { ...card('served', 'Requests served', Q.requests, Q.guest, Q.always), scope: 'linkService', type: int(0, 3), init: 0, readers: [], writers: [], durable: true },
    { ...card('lastAnswer', 'Answer given to the last request', Q.hit, Q.miss), scope: 'linkService', type: ANSWER(), init: 'none', readers: [], writers: [], durable: true },
    { ...card('guestAnswer', "Guest's response", Q.consults), scope: 'linkService', type: ANSWER(), init: 'none', readers: [], writers: [], durable: true },
  ],
  messages: [{ ...card('purge', 'Purge', Q.tx, Q.purgeDelay, Q.order, Q.none), from: 'directory', to: 'linkService', fields: [], maxDelay: lit(1) }],
  timers: [{ ...card('expiryTimer', 'Entry expiry timer', Q.timer), actor: 'linkService' }],
  transitions: [
    {
      ...card('publishLink', 'Create the permanent entry and send a purge', Q.publish, Q.tx),
      actor: 'directory',
      trigger: { on: 'internal' },
      guard: and(not(v('entry')), ge(now, lit(1))),
      effects: [{ set: 'entry', to: lit(true) }, { send: 'purge' }],
    },
    {
      ...card('serveHit', 'Hit: use the cached answer', Q.atomic, Q.hit, Q.timer, Q.requests, Q.guest, Q.order),
      actor: 'linkService',
      trigger: { on: 'internal' },
      guard: and(requestDue, ne(v('cache'), lit('none'))),
      effects: serve(v('cache')),
    },
    {
      ...card('serveMiss', 'Miss: read the directory, cache the result and use it', Q.atomic, Q.miss, Q.timer, Q.requests, Q.guest, Q.order),
      actor: 'linkService',
      trigger: { on: 'internal' },
      guard: and(requestDue, eq(v('cache'), lit('none'))),
      effects: [{ set: 'cache', to: ite(v('entry'), lit('found'), lit('missing')) }, ...serve(ite(v('entry'), lit('found'), lit('missing')))],
    },
    {
      ...card('expire', 'Expiry drops the entry', Q.drop),
      actor: 'linkService',
      trigger: { on: 'timeout', timer: 'expiryTimer' },
      guard: lit(true),
      effects: [{ set: 'cache', to: lit('none') }],
    },
    {
      ...card('applyPurge', 'Purge drops the entry and cancels the timer', Q.drop),
      actor: 'linkService',
      trigger: { on: 'receive', message: 'purge' },
      guard: lit(true),
      effects: [{ set: 'cache', to: lit('none') }, { cancelTimer: 'expiryTimer' }],
    },
  ],
  decisions: [],
  faults: { budget: 1, lose: ['purge'], duplicate: [], crash: [], pause: [] },
  requirements: [
    { ...card('noEarlyFound', 'Never Found before publication', Q.never, Q.previews), kind: 'safety', predicate: or(ne(v('lastAnswer'), lit('found')), v('entry')) },
    { ...card('guestGetsFound', 'The guest at tick 4 receives Found', Q.guestFound, Q.track), kind: 'completion', predicate: eq(v('guestAnswer'), lit('found')), by: 4 },
  ],
}
