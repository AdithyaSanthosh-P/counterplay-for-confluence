import type { Expr, Model } from '../../../../src/contract'
import { and, bool, designPage, enm, eq, ge, int, ite, lit, not, now, or, v } from './kit'

const { card } = designPage('blind-14')
const Q = {
  intro: 'We’re adding a statement drawer to the account portal.',
  start: 'The billing database starts with an empty outbox and an empty drawer.',
  commit1: 'At tick 0 billing commits a monthly statement and its outbox row together.',
  commit2: 'At tick 1 it commits an adjustment and a second row in the same way.',
  wake: 'Each transaction also sends a wake-up to the filing worker.',
  access: 'The worker has access to the outbox and the drawer.',
  onlyWorker: 'Only the worker can read or write the drawer.',
  onWake: 'On a wake-up the worker enters draining mode.',
  scan: 'A clock-driven scan at tick 3 also puts it in draining mode, even if it is already working.',
  once: 'The scan runs once.',
  take: 'In this mode it immediately takes the oldest pending row, appends the named document to the drawer and removes that row in a single database transaction.',
  repeat: 'It repeats without delay until a check finds no rows, then goes idle.',
  idle: 'It starts idle.',
  delay: 'A wake-up takes 0 to 2 ticks.',
  order: 'The two can arrive in either order.',
  incident: 'There can be at most one incident in total, either a lost wake-up or a worker crash.',
  noDup: 'No messages are duplicated.',
  intact: 'A crash leaves both tables and messages in transit intact.',
  restart: 'The worker restarts in the same tick and resumes in draining mode regardless of its previous state.',
  survives: 'The scan schedule survives a restart.',
  billing: 'Billing cannot crash and there are no pauses or other retries.',
  review: 'We’ll review the drawer through tick 4.',
  shape: 'At all times the drawer must be empty, contain only the monthly statement, or contain exactly the statement followed by the adjustment.',
  filed: 'Both documents must be filed by the end of tick 4.',
}

/** Drawer contents in filing order: S = monthly statement, A = adjustment; 'other' is any longer or repeated sequence. */
const DRAWER = () => enm('empty', 'S', 'A', 'SA', 'AS', 'other')
const d = v('drawer')
const is = (x: string) => eq(d, lit(x))
const append = (doc: 'S' | 'A'): Expr =>
  ite(is('empty'), lit(doc), ite(is(doc === 'S' ? 'A' : 'S'), lit(doc === 'S' ? 'AS' : 'SA'), lit('other')))

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-14',
  title: 'Filing account statements from an outbox',
  horizon: 4,
  params: [],
  actors: [card('billing', 'Billing', Q.commit1, Q.billing), card('worker', 'Filing worker', Q.access, Q.onlyWorker)],
  vars: [
    { ...card('billingStep', 'Transactions committed', Q.commit1, Q.commit2), scope: 'billing', type: int(0, 2), init: 0, readers: [], writers: [], durable: true },
    { ...card('statementRow', 'Outbox row: monthly statement', Q.start, Q.commit1, Q.take, Q.intact), scope: 'shared', type: bool(), init: false, readers: ['worker'], writers: ['billing', 'worker'], durable: true },
    { ...card('adjustmentRow', 'Outbox row: adjustment', Q.start, Q.commit2, Q.take, Q.intact), scope: 'shared', type: bool(), init: false, readers: ['worker'], writers: ['billing', 'worker'], durable: true },
    {
      ...card('drawer', 'Statement drawer', Q.intro, Q.start, Q.onlyWorker, Q.take, Q.intact),
      note: 'Order of filing: S is the monthly statement, A the adjustment.',
      scope: 'worker',
      type: DRAWER(),
      init: 'empty',
      readers: [],
      writers: [],
      durable: true,
    },
    { ...card('mode', 'Worker mode', Q.onWake, Q.idle, Q.restart), scope: 'worker', type: enm('idle', 'draining'), init: 'idle', readers: [], writers: [], durable: false },
    { ...card('scanDone', 'Scan has run', Q.scan, Q.once, Q.survives), scope: 'worker', type: bool(), init: false, readers: [], writers: [], durable: true },
  ],
  messages: [{ ...card('wakeUp', 'Wake-up', Q.wake, Q.delay, Q.order, Q.incident, Q.noDup), from: 'billing', to: 'worker', fields: [], maxDelay: lit(2) }],
  timers: [],
  transitions: [
    {
      ...card('commitStatement', 'Commit the statement and its row, send a wake-up', Q.commit1, Q.wake),
      actor: 'billing',
      trigger: { on: 'internal' },
      guard: eq(v('billingStep'), lit(0)),
      effects: [{ set: 'statementRow', to: lit(true) }, { set: 'billingStep', to: lit(1) }, { send: 'wakeUp' }],
    },
    {
      ...card('commitAdjustment', 'Commit the adjustment and its row, send a wake-up', Q.commit2, Q.wake),
      actor: 'billing',
      trigger: { on: 'internal' },
      guard: and(eq(v('billingStep'), lit(1)), ge(now, lit(1))),
      effects: [{ set: 'adjustmentRow', to: lit(true) }, { set: 'billingStep', to: lit(2) }, { send: 'wakeUp' }],
    },
    {
      ...card('enterDraining', 'Wake-up: enter draining mode', Q.onWake),
      actor: 'worker',
      trigger: { on: 'receive', message: 'wakeUp' },
      guard: lit(true),
      effects: [{ set: 'mode', to: lit('draining') }],
    },
    {
      ...card('scanAt3', 'Scan: enter draining mode', Q.scan, Q.once, Q.survives),
      actor: 'worker',
      trigger: { on: 'internal' },
      guard: and(not(v('scanDone')), ge(now, lit(3))),
      effects: [{ set: 'mode', to: lit('draining') }, { set: 'scanDone', to: lit(true) }],
    },
    {
      ...card('fileStatement', 'File the statement and remove its row', Q.take, Q.repeat),
      actor: 'worker',
      trigger: { on: 'internal' },
      guard: and(eq(v('mode'), lit('draining')), v('statementRow')),
      effects: [{ set: 'drawer', to: append('S') }, { set: 'statementRow', to: lit(false) }],
    },
    {
      ...card('fileAdjustment', 'File the adjustment and remove its row', Q.take, Q.repeat),
      actor: 'worker',
      trigger: { on: 'internal' },
      guard: and(eq(v('mode'), lit('draining')), not(v('statementRow')), v('adjustmentRow')),
      effects: [{ set: 'drawer', to: append('A') }, { set: 'adjustmentRow', to: lit(false) }],
    },
    {
      ...card('goIdle', 'No rows: go idle', Q.repeat),
      actor: 'worker',
      trigger: { on: 'internal' },
      guard: and(eq(v('mode'), lit('draining')), not(v('statementRow')), not(v('adjustmentRow'))),
      effects: [{ set: 'mode', to: lit('idle') }],
    },
    {
      ...card('restartDraining', 'Restart in draining mode', Q.restart),
      actor: 'worker',
      trigger: { on: 'restart' },
      guard: lit(true),
      effects: [{ set: 'mode', to: lit('draining') }],
    },
  ],
  decisions: [],
  faults: { budget: 1, lose: ['wakeUp'], duplicate: [], crash: ['worker'], pause: [] },
  requirements: [
    { ...card('drawerShape', 'Drawer is empty, statement only, or statement then adjustment', Q.shape), kind: 'safety', predicate: or(is('empty'), is('S'), is('SA')) },
    { ...card('bothFiled', 'Both documents filed by the end of tick 4', Q.filed, Q.review), kind: 'completion', predicate: or(is('SA'), is('AS')), by: 4 },
  ],
}
