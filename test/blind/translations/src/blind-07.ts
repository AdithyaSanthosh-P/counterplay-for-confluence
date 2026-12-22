import type { Model } from '../../../../src/contract'
import { and, bool, designPage, enm, eq, f, ge, ite, lit, ne, not, now, or, v } from './kit'

const { card } = designPage('blind-07')
const Q = {
  intro: 'The stall keeps a local cache of festival memberships so it can print prices without a round trip.',
  start: 'At tick 0 both the registry and the stall list one shopper as a member.',
  notYet: 'The stall has yet to receive today’s refresh.',
  noSale: 'No sale has been priced.',
  batch: 'At tick 1 the registry processes the renewal batch.',
  either: 'The shopper either renews or lapses in that batch.',
  records: 'The registry records the outcome and sends one refresh containing the resulting membership status, all in one step.',
  stands: 'That status stands through tick 4.',
  refreshDelay: 'The refresh takes 0 or 1 tick and may be lost.',
  onlyLoss: 'This single loss is the only permitted failure.',
  none: 'There are no duplicates, crashes or pauses.',
  replace: 'The stall replaces its cache entry on receipt and records that today’s refresh arrived.',
  print: 'At tick 3 it must print exactly one price.',
  refreshed: 'With a refreshed entry it prints the member price for an active membership and the standard price otherwise.',
  choose: 'With only the previous entry the stall must choose between honoring the entry and charging the standard price.',
  open: 'We have left that policy open.',
  stallKnows: 'The stall remembers its own actions, clock and incoming refreshes.',
  cannot: 'It cannot look up the batch result or see network status.',
  registrySees: 'The registry cannot see the sale.',
  noRetry: 'There are no retries, timers or later corrections.',
  agree: 'The printed price must agree with the registry, with the member rate for a member and the standard rate for a nonmember.',
  printedBy3: 'The stall must have printed a price by the end of tick 3.',
}

const STATUS = () => enm('member', 'lapsed')
const priceFor = (entry: ReturnType<typeof v>) => ite(eq(entry, lit('member')), lit('memberPrice'), lit('standardPrice'))
const atPrintTime = and(ge(now, lit(3)), eq(v('printed'), lit('none')))

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-07',
  title: 'Member pricing at a festival stall',
  horizon: 4,
  params: [],
  actors: [card('registry', 'Membership registry', Q.start, Q.registrySees), card('stall', 'Stall', Q.intro, Q.stallKnows, Q.cannot, Q.noRetry)],
  vars: [
    { ...card('status', 'Membership status in the registry', Q.start, Q.records, Q.stands), scope: 'registry', type: STATUS(), init: 'member', readers: [], writers: [], durable: true },
    { ...card('batchDone', 'Renewal batch processed', Q.batch), scope: 'registry', type: bool(), init: false, readers: [], writers: [], durable: true },
    { ...card('entry', 'Cached membership entry', Q.start, Q.replace), scope: 'stall', type: STATUS(), init: 'member', readers: [], writers: [], durable: true },
    { ...card('refreshArrived', "Today's refresh arrived", Q.notYet, Q.replace), scope: 'stall', type: bool(), init: false, readers: [], writers: [], durable: true },
    {
      ...card('printed', 'Price printed', Q.noSale, Q.print),
      scope: 'stall',
      type: enm('none', 'memberPrice', 'standardPrice'),
      init: 'none',
      readers: [],
      writers: [],
      durable: true,
    },
  ],
  messages: [
    { ...card('refresh', 'Membership refresh', Q.records, Q.refreshDelay, Q.onlyLoss, Q.none), from: 'registry', to: 'stall', fields: [{ name: 'status', type: STATUS() }], maxDelay: lit(1) },
  ],
  timers: [],
  transitions: [
    {
      ...card('renews', 'Shopper renews: record and send the refresh', Q.batch, Q.either, Q.records),
      actor: 'registry',
      trigger: { on: 'internal' },
      guard: and(not(v('batchDone')), ge(now, lit(1))),
      effects: [{ set: 'status', to: lit('member') }, { set: 'batchDone', to: lit(true) }, { send: 'refresh', fields: { status: lit('member') } }],
    },
    {
      ...card('lapses', 'Shopper lapses: record and send the refresh', Q.batch, Q.either, Q.records),
      actor: 'registry',
      trigger: { on: 'internal' },
      guard: and(not(v('batchDone')), ge(now, lit(1))),
      effects: [{ set: 'status', to: lit('lapsed') }, { set: 'batchDone', to: lit(true) }, { send: 'refresh', fields: { status: lit('lapsed') } }],
    },
    {
      ...card('replaceEntry', 'Replace the cache entry', Q.replace),
      actor: 'stall',
      trigger: { on: 'receive', message: 'refresh' },
      guard: lit(true),
      effects: [{ set: 'entry', to: f('status') }, { set: 'refreshArrived', to: lit(true) }],
    },
    {
      ...card('printRefreshed', 'Print the price from the refreshed entry', Q.print, Q.refreshed),
      actor: 'stall',
      trigger: { on: 'internal' },
      guard: and(atPrintTime, v('refreshArrived')),
      effects: [{ set: 'printed', to: priceFor(v('entry')) }],
    },
    {
      ...card('honorEntry', 'Honor the previous entry', Q.print, Q.choose),
      actor: 'stall',
      trigger: { on: 'internal' },
      guard: and(atPrintTime, not(v('refreshArrived'))),
      effects: [{ set: 'printed', to: priceFor(v('entry')) }],
    },
    {
      ...card('chargeStandard', 'Charge the standard price', Q.print, Q.choose),
      actor: 'stall',
      trigger: { on: 'internal' },
      guard: and(atPrintTime, not(v('refreshArrived'))),
      effects: [{ set: 'printed', to: lit('standardPrice') }],
    },
  ],
  decisions: [{ ...card('previousEntryPrice', 'Only the previous entry: honor it or charge standard?', Q.choose, Q.open), actor: 'stall', options: ['honorEntry', 'chargeStandard'] }],
  faults: { budget: 1, lose: ['refresh'], duplicate: [], crash: [], pause: [] },
  requirements: [
    {
      ...card('priceAgrees', 'Printed price agrees with the registry', Q.agree),
      kind: 'safety',
      predicate: or(
        eq(v('printed'), lit('none')),
        and(eq(v('printed'), lit('memberPrice')), eq(v('status'), lit('member'))),
        and(eq(v('printed'), lit('standardPrice')), eq(v('status'), lit('lapsed'))),
      ),
    },
    { ...card('printedBy3', 'A price printed by the end of tick 3', Q.printedBy3, Q.print), kind: 'completion', predicate: ne(v('printed'), lit('none')), by: 3 },
  ],
}
