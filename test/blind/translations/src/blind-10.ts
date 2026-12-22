import type { Model } from '../../../../src/contract'
import { and, designPage, enm, eq, f, ge, int, lit, ne, now, or, v } from './kit'

const { card } = designPage('blind-10')
const Q = {
  board: 'The board shows the last status it has received for a parcel.',
  follow: 'We’ll follow one parcel from tick 0 through tick 4.',
  init: 'Initially the counter and board both show In transit, and the counter’s outbox is empty.',
  scan1: 'At tick 0 the clerk scans the parcel onto the shelf.',
  scan2: 'At tick 1 the clerk scans it again at handover to the recipient.',
  commit: 'Each scan commits the new counter status and a separate outbox row in one transaction.',
  rows: 'The rows carry Ready and Collected respectively.',
  dispReads: 'The dispatcher can read and mark the rows but cannot read the parcel record or the board.',
  forward: 'As soon as a row is pending it sends that row’s status and marks the row forwarded in one step.',
  order: 'It sends in scan order.',
  replace: 'The board replaces its display immediately on each delivery.',
  payload: 'Only the status and parcel ID are in the payload.',
  noQuery: 'The board cannot query the counter.',
  delay: 'Each update can take 0 to 3 ticks on the delivery network, in any order.',
  sameTick: 'Updates at the same tick are also unordered.',
  noLoss: 'No message is lost or duplicated.',
  noCrash: 'No process crashes or pauses.',
  noTimers: 'There are no timers, acknowledgements or repeat scans.',
  never: 'The board must never show Collected before the handover scan commits.',
  collected: 'At the end of tick 4 the collection board must show the parcel as Collected.',
}

const STATUS = () => enm('inTransit', 'ready', 'collected')
const ROW = () => enm('none', 'pending', 'forwarded')

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-10',
  title: 'Parcel status on the collection board',
  horizon: 4,
  params: [],
  actors: [
    card('clerk', 'Counter clerk', Q.scan1, Q.commit, Q.noTimers),
    card('dispatcher', 'Dispatcher', Q.dispReads, Q.forward),
    card('board', 'Collection board', Q.board, Q.noQuery, Q.noCrash),
  ],
  vars: [
    { ...card('counterStatus', 'Counter status', Q.init, Q.commit), scope: 'clerk', type: STATUS(), init: 'inTransit', readers: [], writers: [], durable: true },
    { ...card('readyRow', 'Outbox row: Ready', Q.init, Q.commit, Q.rows, Q.forward), scope: 'shared', type: ROW(), init: 'none', readers: ['dispatcher'], writers: ['clerk', 'dispatcher'], durable: true },
    { ...card('collectedRow', 'Outbox row: Collected', Q.init, Q.commit, Q.rows, Q.forward), scope: 'shared', type: ROW(), init: 'none', readers: ['dispatcher'], writers: ['clerk', 'dispatcher'], durable: true },
    { ...card('display', 'Board display', Q.board, Q.init, Q.replace), scope: 'board', type: STATUS(), init: 'inTransit', readers: [], writers: [], durable: true },
  ],
  messages: [
    {
      ...card('statusUpdate', 'Status update', Q.forward, Q.payload, Q.delay, Q.sameTick, Q.noLoss),
      from: 'dispatcher',
      to: 'board',
      fields: [{ name: 'parcelId', type: int(1, 1) }, { name: 'status', type: STATUS() }],
      maxDelay: lit(3),
    },
  ],
  timers: [],
  transitions: [
    {
      ...card('shelfScan', 'Scan onto the shelf: commit Ready and its outbox row', Q.scan1, Q.commit, Q.rows),
      actor: 'clerk',
      trigger: { on: 'internal' },
      guard: eq(v('counterStatus'), lit('inTransit')),
      effects: [{ set: 'counterStatus', to: lit('ready') }, { set: 'readyRow', to: lit('pending') }],
    },
    {
      ...card('handoverScan', 'Scan at handover: commit Collected and its outbox row', Q.scan2, Q.commit, Q.rows),
      actor: 'clerk',
      trigger: { on: 'internal' },
      guard: and(eq(v('counterStatus'), lit('ready')), ge(now, lit(1))),
      effects: [{ set: 'counterStatus', to: lit('collected') }, { set: 'collectedRow', to: lit('pending') }],
    },
    {
      ...card('forwardReady', 'Send Ready and mark the row forwarded', Q.forward, Q.order),
      actor: 'dispatcher',
      trigger: { on: 'internal' },
      guard: eq(v('readyRow'), lit('pending')),
      effects: [{ send: 'statusUpdate', fields: { parcelId: lit(1), status: lit('ready') } }, { set: 'readyRow', to: lit('forwarded') }],
    },
    {
      ...card('forwardCollected', 'Send Collected and mark the row forwarded', Q.forward, Q.order),
      actor: 'dispatcher',
      trigger: { on: 'internal' },
      guard: and(eq(v('collectedRow'), lit('pending')), ne(v('readyRow'), lit('pending'))),
      effects: [{ send: 'statusUpdate', fields: { parcelId: lit(1), status: lit('collected') } }, { set: 'collectedRow', to: lit('forwarded') }],
    },
    {
      ...card('showStatus', 'Replace the display', Q.replace),
      actor: 'board',
      trigger: { on: 'receive', message: 'statusUpdate' },
      guard: lit(true),
      effects: [{ set: 'display', to: f('status') }],
    },
  ],
  decisions: [],
  faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
  requirements: [
    { ...card('noEarlyCollected', 'Collected never shown before the handover scan commits', Q.never), kind: 'safety', predicate: or(ne(v('display'), lit('collected')), eq(v('counterStatus'), lit('collected'))) },
    { ...card('collectedBy4', 'Board shows Collected at the end of tick 4', Q.collected, Q.follow), kind: 'completion', predicate: eq(v('display'), lit('collected')), by: 4 },
  ],
}
