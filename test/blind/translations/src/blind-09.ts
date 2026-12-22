import type { Model } from '../../../../src/contract'
import { add, and, bool, designPage, enm, eq, f, ge, int, lit, lt, not, now, or, v } from './kit'

const { card } = designPage('blind-09')
const Q = {
  meter: 'The meter starts with a legacy encoder.',
  oldBuild: 'Its archive reader starts on the old build, which accepts legacy frames only.',
  newBuild: 'The new reader accepts both legacy and compact frames.',
  install: 'It installs at tick 1 and sends a readiness notice to the meter in that same step.',
  stays: 'The new build stays installed through tick 6.',
  switch: 'The meter switches to compact encoding on the first readiness notice.',
  repeated: 'Repeated notices do nothing.',
  sends: 'At ticks 0, 2 and 4 it sends one distinct reading in the format selected at send time.',
  order: 'A notice and a send in the same tick can run in either order.',
  meterSees: 'The meter can see its clock and received notices, with no access to the build number at the archive.',
  check: 'The reader checks each frame on delivery against its installed build.',
  append: 'It appends a supported reading to the initially empty archive and records whether it has stored a compact frame.',
  discard: 'It counts an unsupported frame as a discard.',
  readerKnows: 'The reader knows its own state and the incoming format.',
  noAck: 'There are no acknowledgements or retries.',
  delay: 'Each frame and each readiness notice travels independently for 0 to 2 ticks.',
  dup: 'At most one notice can be duplicated, with both copies due within the original 2 ticks.',
  noFrameDup: 'No frame can be duplicated.',
  none: 'There are no losses, crashes or pauses.',
  immediate: 'Processing on receipt is immediate through tick 6.',
  never: 'The archive reader must never discard a reading for an unsupported format.',
  all: 'By the end of tick 6 the archive must contain all three readings including at least one compact frame.',
}

const FORMAT = () => enm('legacy', 'compact')
const supported = or(eq(f('format'), lit('legacy')), eq(v('build'), lit('new')))

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-09',
  title: 'Enabling compact frames on the metering stream',
  horizon: 6,
  params: [],
  actors: [card('meter', 'Meter', Q.meter, Q.meterSees), card('reader', 'Archive reader', Q.oldBuild, Q.readerKnows)],
  vars: [
    { ...card('encoding', 'Selected encoding', Q.meter, Q.switch, Q.meterSees), scope: 'meter', type: FORMAT(), init: 'legacy', readers: [], writers: [], durable: true },
    { ...card('sent', 'Readings sent', Q.sends), scope: 'meter', type: int(0, 3), init: 0, readers: [], writers: [], durable: true },
    { ...card('build', 'Installed build', Q.oldBuild, Q.install, Q.stays, Q.readerKnows), scope: 'reader', type: enm('old', 'new'), init: 'old', readers: [], writers: [], durable: true },
    { ...card('archived', 'Readings in the archive', Q.append), scope: 'reader', type: int(0, 3), init: 0, readers: [], writers: [], durable: true },
    { ...card('storedCompact', 'A compact frame has been stored', Q.append), scope: 'reader', type: bool(), init: false, readers: [], writers: [], durable: true },
    { ...card('discards', 'Discarded frames', Q.discard), scope: 'reader', type: int(0, 3), init: 0, readers: [], writers: [], durable: true },
  ],
  messages: [
    {
      ...card('frame', 'Reading frame', Q.sends, Q.delay, Q.noFrameDup, Q.none, Q.noAck),
      from: 'meter',
      to: 'reader',
      fields: [{ name: 'reading', type: int(1, 3) }, { name: 'format', type: FORMAT() }],
      maxDelay: lit(2),
    },
    { ...card('notice', 'Readiness notice', Q.install, Q.delay, Q.dup, Q.none), from: 'reader', to: 'meter', fields: [], maxDelay: lit(2) },
  ],
  timers: [],
  transitions: [
    {
      ...card('sendReading', 'Send a reading in the selected format', Q.sends, Q.order),
      actor: 'meter',
      trigger: { on: 'internal' },
      guard: and(lt(v('sent'), lit(3)), ge(now, add(v('sent'), v('sent')))),
      effects: [{ send: 'frame', fields: { reading: add(v('sent'), lit(1)), format: v('encoding') } }, { set: 'sent', to: add(v('sent'), lit(1)) }],
    },
    {
      ...card('switchCompact', 'Switch to compact encoding', Q.switch, Q.order),
      actor: 'meter',
      trigger: { on: 'receive', message: 'notice' },
      guard: eq(v('encoding'), lit('legacy')),
      effects: [{ set: 'encoding', to: lit('compact') }],
    },
    {
      ...card('repeatedNotice', 'Repeated notice, nothing to do', Q.repeated),
      actor: 'meter',
      trigger: { on: 'receive', message: 'notice' },
      guard: eq(v('encoding'), lit('compact')),
      effects: [],
    },
    {
      ...card('installNew', 'Install the new build and send the readiness notice', Q.install, Q.newBuild),
      actor: 'reader',
      trigger: { on: 'internal' },
      guard: and(eq(v('build'), lit('old')), ge(now, lit(1))),
      effects: [{ set: 'build', to: lit('new') }, { send: 'notice' }],
    },
    {
      ...card('storeReading', 'Append the reading to the archive', Q.check, Q.append, Q.oldBuild, Q.newBuild, Q.immediate),
      actor: 'reader',
      trigger: { on: 'receive', message: 'frame' },
      guard: supported,
      effects: [{ set: 'archived', to: add(v('archived'), lit(1)) }, { set: 'storedCompact', to: or(v('storedCompact'), eq(f('format'), lit('compact'))) }],
    },
    {
      ...card('discardFrame', 'Count an unsupported frame as a discard', Q.check, Q.discard, Q.immediate),
      actor: 'reader',
      trigger: { on: 'receive', message: 'frame' },
      guard: not(supported),
      effects: [{ set: 'discards', to: add(v('discards'), lit(1)) }],
    },
  ],
  decisions: [],
  faults: { budget: 1, lose: [], duplicate: ['notice'], crash: [], pause: [] },
  requirements: [
    { ...card('noDiscard', 'No reading discarded for an unsupported format', Q.never), kind: 'safety', predicate: eq(v('discards'), lit(0)) },
    { ...card('allArchived', 'All three readings archived, at least one compact, by the end of tick 6', Q.all), kind: 'completion', predicate: and(eq(v('archived'), lit(3)), v('storedCompact')), by: 6 },
  ],
}
