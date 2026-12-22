import type { Model } from '../../../../src/contract'
import { and, bool, designPage, enm, eq, ge, lit, ne, not, now, or, p, v } from './kit'

const { card } = designPage('blind-05')
const Q = {
  five: 'At tick 0 the gateway routes five percent of searches to the new ranker.',
  start: 'The release controller starts a 3-tick rollback timer and sends a ramp command to route all searches to the new ranker.',
  apply: 'The gateway applies each routing command on receipt.',
  rollbackCmd: 'A rollback command directs all searches to the old ranker.',
  probe: 'The probe service sends a passing report at tick 1 from its scheduled canary sample.',
  approve: 'If the controller receives it while the timer is running, it approves the release and cancels the timer.',
  fires: 'If the timer fires first, the controller records a rollback, sends the rollback command and closes the review.',
  late: 'A later report has no effect.',
  rampDelay: 'The ramp travels through the configuration queue in 0 to 4 ticks.',
  otherDelay: 'The report takes 0 to 3 ticks and the rollback uses a channel that takes 0 or 1 tick.',
  order: 'Any order is possible, including either order for events due together.',
  none: 'There is no loss, duplication, crash or pause.',
  ctrlSees: 'The controller sees the report and its own review state.',
  gwSees: 'The gateway sees its current split and arriving commands, with no review status or sequence number.',
  probeSees: 'The probe has no input from the controller.',
  noMore: 'There are no retries or further routing changes through tick 4.',
  approvedNew: 'At the end of tick 4 an approved release must have all searches on the new ranker.',
  rollbackOld: 'At the end of tick 4 a release marked for rollback must have all searches on the old ranker.',
}

export const model: Model = {
  schema: 'counterplay.model/1',
  id: 'blind-05',
  title: 'Traffic ramp for the ranking canary',
  horizon: 4,
  params: [{ ...card('rollbackTimeout', 'Rollback timer (ticks)', Q.start), value: 3 }],
  actors: [
    card('controller', 'Release controller', Q.start, Q.ctrlSees),
    card('gateway', 'Gateway', Q.five, Q.gwSees),
    card('probe', 'Probe service', Q.probe, Q.probeSees),
  ],
  vars: [
    { ...card('split', 'Current split', Q.five, Q.apply, Q.gwSees), scope: 'gateway', type: enm('fivePercent', 'allNew', 'allOld'), init: 'fivePercent', readers: [], writers: [], durable: true },
    {
      ...card('review', 'Review state', Q.start, Q.approve, Q.fires, Q.ctrlSees),
      scope: 'controller',
      type: enm('notStarted', 'open', 'approved', 'rollback'),
      init: 'notStarted',
      readers: [],
      writers: [],
      durable: true,
    },
    { ...card('reportSent', 'Report sent', Q.probe, Q.noMore), scope: 'probe', type: bool(), init: false, readers: [], writers: [], durable: true },
  ],
  messages: [
    { ...card('ramp', 'Ramp command', Q.start, Q.rampDelay, Q.order, Q.none), from: 'controller', to: 'gateway', fields: [], maxDelay: lit(4) },
    { ...card('report', 'Passing report', Q.probe, Q.otherDelay, Q.order, Q.none), from: 'probe', to: 'controller', fields: [], maxDelay: lit(3) },
    { ...card('rollbackCommand', 'Rollback command', Q.rollbackCmd, Q.otherDelay, Q.order, Q.none), from: 'controller', to: 'gateway', fields: [], maxDelay: lit(1) },
  ],
  timers: [{ ...card('rollbackTimer', 'Rollback timer', Q.start), actor: 'controller' }],
  transitions: [
    {
      ...card('startRelease', 'Start the rollback timer and send the ramp', Q.start),
      actor: 'controller',
      trigger: { on: 'internal' },
      guard: eq(v('review'), lit('notStarted')),
      effects: [{ set: 'review', to: lit('open') }, { startTimer: 'rollbackTimer', after: p('rollbackTimeout') }, { send: 'ramp' }],
    },
    {
      ...card('approveRelease', 'Approve the release', Q.approve),
      actor: 'controller',
      trigger: { on: 'receive', message: 'report' },
      guard: eq(v('review'), lit('open')),
      effects: [{ set: 'review', to: lit('approved') }, { cancelTimer: 'rollbackTimer' }],
    },
    {
      ...card('lateReport', 'Later report, no effect', Q.late),
      actor: 'controller',
      trigger: { on: 'receive', message: 'report' },
      guard: ne(v('review'), lit('open')),
      effects: [],
    },
    {
      ...card('rollBack', 'Record a rollback and send the rollback command', Q.fires),
      actor: 'controller',
      trigger: { on: 'timeout', timer: 'rollbackTimer' },
      guard: eq(v('review'), lit('open')),
      effects: [{ set: 'review', to: lit('rollback') }, { send: 'rollbackCommand' }],
    },
    {
      ...card('sendReport', 'Send the passing report', Q.probe),
      actor: 'probe',
      trigger: { on: 'internal' },
      guard: and(not(v('reportSent')), ge(now, lit(1))),
      effects: [{ send: 'report' }, { set: 'reportSent', to: lit(true) }],
    },
    {
      ...card('applyRamp', 'Route all searches to the new ranker', Q.apply, Q.start),
      actor: 'gateway',
      trigger: { on: 'receive', message: 'ramp' },
      guard: lit(true),
      effects: [{ set: 'split', to: lit('allNew') }],
    },
    {
      ...card('applyRollback', 'Route all searches to the old ranker', Q.apply, Q.rollbackCmd),
      actor: 'gateway',
      trigger: { on: 'receive', message: 'rollbackCommand' },
      guard: lit(true),
      effects: [{ set: 'split', to: lit('allOld') }],
    },
  ],
  decisions: [],
  faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
  requirements: [
    {
      ...card('approvedOnNew', 'An approved release has all searches on the new ranker', Q.approvedNew),
      kind: 'completion',
      predicate: or(ne(v('review'), lit('approved')), eq(v('split'), lit('allNew'))),
      by: 4,
    },
    {
      ...card('rollbackOnOld', 'A rolled-back release has all searches on the old ranker', Q.rollbackOld),
      kind: 'completion',
      predicate: or(ne(v('review'), lit('rollback')), eq(v('split'), lit('allOld'))),
      by: 4,
    },
  ],
}
