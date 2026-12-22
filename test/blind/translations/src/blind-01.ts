import type { Model } from '../../../../src/contract'
import { add, and, bool, designPage, eq, enm, ge, int, le, lit, not, v } from './kit'

const { card } = designPage('blind-01')
const Q = {
  window: 'The indexing window runs from tick 0 through tick 2.',
  start: 'At the start there is no transcript or index for this episode and the outbox is empty.',
  commit: 'At tick 0 the transcription service commits the text and a pending outbox row in one transaction.',
  watch: 'The feeder watches the table.',
  take: 'As soon as the row is there, it runs DELETE RETURNING and keeps the returned job in memory.',
  send: 'It immediately takes a second step to send a build request and clear its in-memory job.',
  build: 'The search worker builds the index on each delivery, in the same step as receipt.',
  crash: 'The feeder can crash once, even between two steps in the same tick.',
  restart: 'It restarts in that tick with empty memory and resumes watching the durable table.',
  transit: 'A crash leaves sent requests in transit.',
  delay: 'Each request arrives within 2 ticks, including the possibility of immediate delivery.',
  noOther: 'There is no loss, duplication, pause or other failure.',
  feederSees: 'The feeder sees only the outbox and its local job.',
  searchSees: 'Search sees requests and its own index, and sends no acknowledgement.',
  txDone: 'The transcription service does no further work after commit.',
  once: 'Search must build the episode index at most once.',
  searchable: 'The episode must be searchable by the end of tick 2.',
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-01',
  title: 'Indexing a podcast transcript',
  horizon: 2,
  params: [],
  actors: [
    card('transcriber', 'Transcription service', Q.commit, Q.txDone),
    card('feeder', 'Feeder', Q.watch, Q.feederSees),
    card('search', 'Search worker', Q.build, Q.searchSees),
  ],
  vars: [
    { ...card('transcript', 'Transcript committed', Q.start, Q.commit), scope: 'transcriber', type: bool(), init: false, readers: [], writers: [], durable: true },
    {
      ...card('outboxRow', 'Outbox row', Q.start, Q.commit, Q.take, Q.feederSees),
      scope: 'shared',
      type: enm('empty', 'pending'),
      init: 'empty',
      readers: ['feeder'],
      writers: ['transcriber', 'feeder'],
      durable: true,
    },
    { ...card('job', 'Job held in memory', Q.take, Q.send, Q.restart, Q.feederSees), scope: 'feeder', type: bool(), init: false, readers: [], writers: [], durable: false },
    { ...card('builds', 'Index builds', Q.start, Q.build, Q.searchSees), scope: 'search', type: int(0, 2), init: 0, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('buildRequest', 'Build request', Q.send, Q.delay, Q.transit, Q.noOther), from: 'feeder', to: 'search', fields: [], maxDelay: lit(2) },
  ],
  timers: [],
  transitions: [
    {
      ...card('commit', 'Commit the text and the outbox row', Q.commit, Q.txDone),
      actor: 'transcriber',
      trigger: { on: 'internal' },
      guard: not(v('transcript')),
      effects: [{ set: 'transcript', to: lit(true) }, { set: 'outboxRow', to: lit('pending') }],
    },
    {
      ...card('take', 'DELETE RETURNING the row into memory', Q.watch, Q.take, Q.restart),
      actor: 'feeder',
      trigger: { on: 'internal' },
      guard: and(eq(v('outboxRow'), lit('pending')), not(v('job'))),
      effects: [{ set: 'outboxRow', to: lit('empty') }, { set: 'job', to: lit(true) }],
    },
    {
      ...card('sendBuild', 'Send the build request and clear the job', Q.send),
      actor: 'feeder',
      trigger: { on: 'internal' },
      guard: v('job'),
      effects: [{ send: 'buildRequest' }, { set: 'job', to: lit(false) }],
    },
    {
      ...card('buildIndex', 'Build the index', Q.build),
      actor: 'search',
      trigger: { on: 'receive', message: 'buildRequest' },
      guard: lit(true),
      effects: [{ set: 'builds', to: add(v('builds'), lit(1)) }],
    },
  ],
  decisions: [],
  faults: { budget: 1, lose: [], duplicate: [], crash: ['feeder'], pause: [] },
  requirements: [
    { ...card('buildOnce', 'Index built at most once', Q.once), kind: 'safety', predicate: le(v('builds'), lit(1)) },
    { ...card('searchable', 'Episode searchable by the end of tick 2', Q.searchable, Q.window), kind: 'completion', predicate: ge(v('builds'), lit(1)), by: 2 },
  ],
}
