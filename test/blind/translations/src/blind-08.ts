import type { Model, Transition } from '../../../../src/contract'
import { and, bool, designPage, eq, f, ge, int, lit, lt, ne, not, now, or, p, v } from './kit'

const { card } = designPage('blind-08')
const Q = {
  two: 'Two renderers take consecutive leases for the same tile.',
  night: 'The night renderer holds ticket 1 at tick 0 and submits one compressed tile then.',
  day: 'At the start of tick 2 the day renderer takes ticket 2 and immediately submits one display-ready tile.',
  noAgain: 'Neither renderer sends again.',
  knows: 'Each knows only its own scheduled lease and tile.',
  ticket2: 'Ticket 2 lasts through tick 5.',
  start: 'The tile server starts with an empty display and a fencing counter of zero.',
  carries: 'A submission carries its ticket.',
  discard: 'On receipt the server discards a ticket below the counter.',
  admit: 'Otherwise it advances the counter to that ticket and admits the tile.',
  sees: 'It sees its own queue, display and counter, with no lookup of the current lease.',
  installReady: 'The server installs an admitted display-ready tile in the admission step.',
  decompress: 'For an admitted compressed tile it starts a 2-tick decompression timer.',
  fires: 'When that timer fires, the server installs the decoded tile using the admission recorded at intake.',
  replaces: 'Each install replaces the displayed tile.',
  nightDelay: 'The night submission takes 0 to 3 ticks.',
  dayDelay: 'The day submission takes 0 or 1 tick.',
  order: 'Delivery and timer callbacks in the same tick may run in either order.',
  none: 'Nothing is lost or duplicated, and neither renderer nor the server can crash or pause.',
  observe: 'We’ll observe the display through tick 5.',
  never: 'Once the day tile is on display the night tile must never replace it.',
  tileBy3: 'The display must contain a tile by the end of tick 3.',
}

const TICKET = int(0, 2)

function discard(id: string, label: string, message: string): Transition {
  return {
    ...card(id, label, Q.discard),
    actor: 'server',
    trigger: { on: 'receive', message },
    guard: lt(f('ticket'), v('counter')),
    effects: [],
  }
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-08',
  title: 'Publishing map tiles across a lease change',
  horizon: 5,
  params: [{ ...card('decodeTicks', 'Decompression timer (ticks)', Q.decompress), value: 2 }],
  actors: [
    card('nightRenderer', 'Night renderer', Q.two, Q.night, Q.knows),
    card('dayRenderer', 'Day renderer', Q.two, Q.day, Q.knows),
    card('server', 'Tile server', Q.start, Q.sees),
  ],
  vars: [
    { ...card('nightSent', 'Night tile submitted', Q.night, Q.noAgain), scope: 'nightRenderer', type: bool(), init: false, readers: [], writers: [], durable: true },
    { ...card('daySent', 'Day tile submitted', Q.day, Q.noAgain), scope: 'dayRenderer', type: bool(), init: false, readers: [], writers: [], durable: true },
    { ...card('counter', 'Fencing counter', Q.start, Q.admit, Q.sees), scope: 'server', type: TICKET, init: 0, readers: [], writers: [], durable: true },
    { ...card('display', 'Displayed tile', Q.start, Q.replaces, Q.sees, Q.observe), scope: 'server', type: { kind: 'enum', values: ['empty', 'night', 'day'] }, init: 'empty', readers: [], writers: [], durable: true },
    { ...card('admittedCompressed', 'Compressed tile admitted, awaiting decode', Q.decompress, Q.fires), scope: 'server', type: bool(), init: false, readers: [], writers: [], durable: true },
    {
      ...card('dayShown', 'The day tile has been on display', Q.never),
      note: 'Records the requirement; not part of the real server.',
      scope: 'server',
      type: bool(),
      init: false,
      readers: [],
      writers: [],
      durable: true,
    },
  ],
  messages: [
    { ...card('nightSubmission', 'Night submission (compressed)', Q.night, Q.carries, Q.nightDelay, Q.order, Q.none), from: 'nightRenderer', to: 'server', fields: [{ name: 'ticket', type: TICKET }], maxDelay: lit(3) },
    { ...card('daySubmission', 'Day submission (display-ready)', Q.day, Q.carries, Q.dayDelay, Q.order, Q.none), from: 'dayRenderer', to: 'server', fields: [{ name: 'ticket', type: TICKET }], maxDelay: lit(1) },
  ],
  timers: [{ ...card('decodeTimer', 'Decompression timer', Q.decompress), actor: 'server' }],
  transitions: [
    {
      ...card('submitNight', 'Submit the compressed tile with ticket 1', Q.night),
      actor: 'nightRenderer',
      trigger: { on: 'internal' },
      guard: not(v('nightSent')),
      effects: [{ send: 'nightSubmission', fields: { ticket: lit(1) } }, { set: 'nightSent', to: lit(true) }],
    },
    {
      ...card('submitDay', 'Take ticket 2 and submit the display-ready tile', Q.day, Q.ticket2),
      actor: 'dayRenderer',
      trigger: { on: 'internal' },
      guard: and(not(v('daySent')), ge(now, lit(2))),
      effects: [{ send: 'daySubmission', fields: { ticket: lit(2) } }, { set: 'daySent', to: lit(true) }],
    },
    {
      ...card('admitNight', 'Admit the compressed tile and start decompression', Q.admit, Q.decompress),
      actor: 'server',
      trigger: { on: 'receive', message: 'nightSubmission' },
      guard: ge(f('ticket'), v('counter')),
      effects: [{ set: 'counter', to: f('ticket') }, { set: 'admittedCompressed', to: lit(true) }, { startTimer: 'decodeTimer', after: p('decodeTicks') }],
    },
    discard('discardNight', 'Discard the night tile: ticket below the counter', 'nightSubmission'),
    {
      ...card('admitDay', 'Admit and install the display-ready tile', Q.admit, Q.installReady, Q.replaces),
      actor: 'server',
      trigger: { on: 'receive', message: 'daySubmission' },
      guard: ge(f('ticket'), v('counter')),
      effects: [{ set: 'counter', to: f('ticket') }, { set: 'display', to: lit('day') }, { set: 'dayShown', to: lit(true) }],
    },
    discard('discardDay', 'Discard the day tile: ticket below the counter', 'daySubmission'),
    {
      ...card('installDecoded', 'Install the decoded tile', Q.fires, Q.replaces),
      actor: 'server',
      trigger: { on: 'timeout', timer: 'decodeTimer' },
      guard: v('admittedCompressed'),
      effects: [{ set: 'display', to: lit('night') }, { set: 'admittedCompressed', to: lit(false) }],
    },
  ],
  decisions: [],
  faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
  requirements: [
    { ...card('dayNotReplaced', 'The night tile never replaces the day tile', Q.never), kind: 'safety', predicate: or(not(v('dayShown')), ne(v('display'), lit('night'))) },
    { ...card('tileBy3', 'A tile on display by the end of tick 3', Q.tileBy3), kind: 'completion', predicate: ne(v('display'), lit('empty')), by: 3 },
  ],
}
