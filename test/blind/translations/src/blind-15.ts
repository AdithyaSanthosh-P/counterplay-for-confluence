import type { Model, Transition } from '../../../../src/contract'
import { and, bool, designPage, enm, eq, f, ge, lit, ne, not, now, v } from './kit'

const { card } = designPage('blind-15')
const Q = {
  moving: 'The publishing fleet is moving from the classic bundle format to a packed format.',
  pools: 'Each renderer pool supports just its own format.',
  follow: 'We’ll follow one preview through tick 4.',
  classic: 'The publisher starts on the classic build.',
  deploy: 'At tick 1 the deployment either upgrades this publisher or leaves it on classic for the rest of the run.',
  writes: 'In that same tick, as part of applying the deployment outcome, the publisher writes an immutable bundle using the resulting build.',
  sends: 'It sends a job reference on the work queue and a format tag on the metadata stream.',
  delays: 'The reference takes 0 or 1 tick and the tag takes 0 to 2 ticks.',
  order: 'Delivery order is unrestricted, including within a tick.',
  stores: 'The dispatcher stores the tag on arrival.',
  mustSend: 'On receiving the reference it must immediately send it to one pool.',
  withTag: 'With the tag it uses the matching pool.',
  choice: 'Otherwise it has a routing choice between classic and packed.',
  opaque: 'The reference is opaque.',
  remembers: 'The dispatcher remembers its own events and their times but cannot inspect the bundle or the publisher’s build.',
  later: 'A later tag cannot change a dispatch.',
  routeDelay: 'Routing to either pool takes 0 or 1 tick.',
  render: 'On receipt the selected pool reads the stored bundle directly and renders it immediately if compatible.',
  rejects: 'It rejects any other format.',
  noJob: 'No job has run initially.',
  none: 'There is no retry, fallback, timer, message loss, duplication, crash or pause.',
  never: 'A renderer must never reject the preview for a format mismatch.',
  routed: 'The dispatcher must have routed the job by the end of tick 2.',
}

const FORMAT = () => enm('classic', 'packed')
const SLOT = () => enm('none', 'classic', 'packed')
const RESULT = () => enm('none', 'rendered', 'rejected')

function publish(id: string, label: string, build: 'classic' | 'packed'): Transition {
  return {
    ...card(id, label, Q.deploy, Q.writes, Q.sends),
    actor: 'publisher',
    trigger: { on: 'internal' },
    guard: and(not(v('published')), ge(now, lit(1))),
    effects: [
      { set: 'build', to: lit(build) },
      { set: 'bundleFormat', to: lit(build) },
      { set: 'published', to: lit(true) },
      { send: 'jobRef' },
      { send: 'formatTag', fields: { format: lit(build) } },
    ],
  }
}

function route(id: string, label: string, guard: ReturnType<typeof eq>, pool: 'classic' | 'packed', ...quotes: string[]): Transition {
  return {
    ...card(id, label, Q.mustSend, ...quotes),
    actor: 'dispatcher',
    trigger: { on: 'receive', message: 'jobRef' },
    guard,
    effects: [{ send: pool === 'classic' ? 'toClassic' : 'toPacked' }, { set: 'routed', to: lit(pool) }],
  }
}

function renderAt(actor: string, message: string, format: 'classic' | 'packed', result: string, label: string): Transition[] {
  return [
    {
      ...card(`${actor}Render`, `${label}: render the bundle`, Q.render),
      actor,
      trigger: { on: 'receive', message },
      guard: eq(v('bundleFormat'), lit(format)),
      effects: [{ set: result, to: lit('rendered') }],
    },
    {
      ...card(`${actor}Reject`, `${label}: reject the other format`, Q.rejects),
      actor,
      trigger: { on: 'receive', message },
      guard: ne(v('bundleFormat'), lit(format)),
      effects: [{ set: result, to: lit('rejected') }],
    },
  ]
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-15',
  title: 'Dispatching preview jobs during a format rollout',
  horizon: 4,
  params: [],
  actors: [
    card('publisher', 'Publisher', Q.classic, Q.deploy),
    card('dispatcher', 'Dispatcher', Q.stores, Q.remembers),
    card('classicPool', 'Classic renderer pool', Q.pools),
    card('packedPool', 'Packed renderer pool', Q.pools),
  ],
  vars: [
    { ...card('build', "Publisher's build", Q.classic, Q.deploy), scope: 'publisher', type: FORMAT(), init: 'classic', readers: [], writers: [], durable: true },
    { ...card('published', 'Bundle written and job sent', Q.writes, Q.sends), scope: 'publisher', type: bool(), init: false, readers: [], writers: [], durable: true },
    {
      ...card('bundleFormat', 'Format of the stored bundle', Q.writes, Q.render, Q.remembers),
      scope: 'publisher',
      type: FORMAT(),
      init: 'classic',
      readers: ['classicPool', 'packedPool'],
      writers: [],
      durable: true,
    },
    { ...card('storedTag', 'Stored format tag', Q.stores), scope: 'dispatcher', type: SLOT(), init: 'none', readers: [], writers: [], durable: true },
    { ...card('routed', 'Pool the job was routed to', Q.mustSend, Q.later), scope: 'dispatcher', type: SLOT(), init: 'none', readers: [], writers: [], durable: true },
    { ...card('classicResult', 'Classic pool outcome', Q.render, Q.rejects, Q.noJob), scope: 'classicPool', type: RESULT(), init: 'none', readers: [], writers: [], durable: true },
    { ...card('packedResult', 'Packed pool outcome', Q.render, Q.rejects, Q.noJob), scope: 'packedPool', type: RESULT(), init: 'none', readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('jobRef', 'Job reference', Q.sends, Q.delays, Q.order, Q.opaque, Q.none), from: 'publisher', to: 'dispatcher', fields: [], maxDelay: lit(1) },
    { ...card('formatTag', 'Format tag', Q.sends, Q.delays, Q.order, Q.none), from: 'publisher', to: 'dispatcher', fields: [{ name: 'format', type: SLOT() }], maxDelay: lit(2) },
    { ...card('toClassic', 'Job routed to the classic pool', Q.routeDelay, Q.none), from: 'dispatcher', to: 'classicPool', fields: [], maxDelay: lit(1) },
    { ...card('toPacked', 'Job routed to the packed pool', Q.routeDelay, Q.none), from: 'dispatcher', to: 'packedPool', fields: [], maxDelay: lit(1) },
  ],
  timers: [],
  transitions: [
    publish('upgrade', 'Upgraded: write a packed bundle, send reference and tag', 'packed'),
    publish('stayClassic', 'Left on classic: write a classic bundle, send reference and tag', 'classic'),
    {
      ...card('storeTag', 'Store the tag', Q.stores, Q.later),
      actor: 'dispatcher',
      trigger: { on: 'receive', message: 'formatTag' },
      guard: lit(true),
      effects: [{ set: 'storedTag', to: f('format') }],
    },
    route('routeByTagClassic', 'Tag says classic: route to the classic pool', eq(v('storedTag'), lit('classic')), 'classic', Q.withTag),
    route('routeByTagPacked', 'Tag says packed: route to the packed pool', eq(v('storedTag'), lit('packed')), 'packed', Q.withTag),
    route('guessClassic', 'No tag: route to the classic pool', eq(v('storedTag'), lit('none')), 'classic', Q.choice),
    route('guessPacked', 'No tag: route to the packed pool', eq(v('storedTag'), lit('none')), 'packed', Q.choice),
    ...renderAt('classicPool', 'toClassic', 'classic', 'classicResult', 'Classic pool'),
    ...renderAt('packedPool', 'toPacked', 'packed', 'packedResult', 'Packed pool'),
  ],
  decisions: [{ ...card('routeWithoutTag', 'No tag yet: classic or packed?', Q.choice), actor: 'dispatcher', options: ['guessClassic', 'guessPacked'] }],
  faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
  requirements: [
    { ...card('noReject', 'No renderer rejects the preview for a format mismatch', Q.never, Q.moving), kind: 'safety', predicate: and(ne(v('classicResult'), lit('rejected')), ne(v('packedResult'), lit('rejected'))) },
    { ...card('routedBy2', 'Job routed by the end of tick 2', Q.routed, Q.follow), kind: 'completion', predicate: ne(v('routed'), lit('none')), by: 2 },
  ],
}
