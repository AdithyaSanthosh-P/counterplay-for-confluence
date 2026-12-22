import type { Model } from '../../../../src/contract'
import { and, bool, designPage, enm, eq, ge, int, lit, ne, not, now, or, v } from './kit'

const { card } = designPage('blind-12')
const Q = {
  lease: 'The reservations service leases an encoder to the preview job from tick 0 until the start of tick 3.',
  next: 'The live stream has the next booking, from tick 3 through tick 5.',
  assign: 'At tick 3 the service assigns the encoder to the stream in one step, whether the preview booking is still on the books or has been released.',
  release: 'The preview worker finishes its clip and issues one early release at tick 1.',
  byId: 'It addresses the release by encoder ID.',
  clears: 'The service handles it by clearing the reservation for that encoder if there is one.',
  stream: 'The stream needs the encoder for the whole broadcast and sends no release.',
  onlyService: 'Only the service can see the current reservation.',
  worker: 'The preview worker knows its schedule and has no booking lookup or reply.',
  pause: 'It can pause once for up to 2 ticks at any time.',
  resume: 'If it misses its scheduled callback it runs it immediately on resuming.',
  clock: 'The service clock continues during a pause.',
  delay: 'The release takes 0 or 1 tick to arrive.',
  order: 'A delivery and assignment due in the same tick can run in either order.',
  none: 'No message is lost or duplicated, no other pauses occur and neither process crashes.',
  noRetry: 'There are no retries.',
  review: 'We’ll review the booking through tick 5.',
  ended: 'The preview booking must have ended by the end of tick 3.',
  retain: 'From assignment through tick 5 the live stream must retain its reservation without interruption.',
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-12',
  title: 'Releasing a reserved video encoder',
  horizon: 5,
  params: [],
  actors: [
    card('service', 'Reservations service', Q.lease, Q.onlyService),
    card('worker', 'Preview worker', Q.release, Q.worker, Q.pause),
    { ...card('stream', 'Live stream', Q.next, Q.stream), note: 'Takes no action in the design: it sends no release.' },
  ],
  vars: [
    {
      ...card('reservation', 'Current reservation of the encoder', Q.lease, Q.next, Q.onlyService),
      scope: 'service',
      type: enm('preview', 'none', 'stream'),
      init: 'preview',
      readers: [],
      writers: [],
      durable: true,
    },
    { ...card('assigned', 'Encoder assigned to the stream', Q.assign), scope: 'service', type: bool(), init: false, readers: [], writers: [], durable: true },
    { ...card('released', 'Early release issued', Q.release, Q.noRetry), scope: 'worker', type: bool(), init: false, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('releaseMsg', 'Early release', Q.release, Q.byId, Q.delay, Q.order, Q.none), from: 'worker', to: 'service', fields: [{ name: 'encoderId', type: int(1, 1) }], maxDelay: lit(1) },
  ],
  timers: [],
  transitions: [
    {
      ...card('assignStream', 'Assign the encoder to the stream', Q.assign, Q.clock),
      actor: 'service',
      trigger: { on: 'internal' },
      guard: and(not(v('assigned')), ge(now, lit(3))),
      effects: [{ set: 'reservation', to: lit('stream') }, { set: 'assigned', to: lit(true) }],
    },
    {
      ...card('issueRelease', 'Issue the early release by encoder ID', Q.release, Q.byId, Q.resume),
      actor: 'worker',
      trigger: { on: 'internal' },
      guard: and(not(v('released')), ge(now, lit(1))),
      effects: [{ send: 'releaseMsg', fields: { encoderId: lit(1) } }, { set: 'released', to: lit(true) }],
    },
    {
      ...card('clearReservation', 'Clear the reservation for that encoder', Q.clears),
      actor: 'service',
      trigger: { on: 'receive', message: 'releaseMsg' },
      guard: ne(v('reservation'), lit('none')),
      effects: [{ set: 'reservation', to: lit('none') }],
    },
  ],
  decisions: [],
  faults: { budget: 1, lose: [], duplicate: [], crash: [], pause: [{ actor: 'worker', maxTicks: 2 }] },
  requirements: [
    { ...card('previewEnded', 'Preview booking ended by the end of tick 3', Q.ended), kind: 'completion', predicate: ne(v('reservation'), lit('preview')), by: 3 },
    { ...card('streamKept', 'Stream keeps its reservation from assignment', Q.retain, Q.review), kind: 'safety', predicate: or(not(v('assigned')), eq(v('reservation'), lit('stream'))) },
  ],
}
