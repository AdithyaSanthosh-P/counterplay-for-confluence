/**
 * Distributed leases (research.md section 6): owner pauses, lease expires, second owner writes, first resumes and writes.
 * Fix: fencing tokens checked by the storage service. Sources: Kleppmann 2016; Chubby section 2.4.
 *
 * Engine and oracle (models/leases/expected.json): the design as written violates noStaleWrite in 10 steps, first found
 * as act(acquireA), pause(ownerA), tick, resume(ownerA), act(sendA), tick, env(acquireB), act(sendB),
 * deliver(writeB, acceptB), deliver(writeA, acceptA): Client 1 freezes after taking the lease, its write is still in
 * flight when the lease expires and Client 2 writes, and it lands last. A pause is needed: without one, Client 1's
 * write lands by tick 1 and Client 2 cannot take the lease before tick 2. The fixed design holds.
 */
import type { Model, Transition, Var } from '../src/contract'
import { add, and, byId, card, clone, eq, f, from, ge, lit, lt, max, not, now, or, p, v, type SeedDesign } from './kit'

const Q = {
  intro: 'Two clients write to the storage service, and a lock service makes sure that only one of them holds the lease at a time.',
  lease: 'A client may write only while it holds the lease, and a lease lasts 2 ticks.',
  token: 'The lock service gives each new lease a token one higher than the last one it gave.',
  first: 'Client 1 takes the lease as soon as it starts and then sends its write, with its token, to the storage service.',
  second: 'Client 2 may take the lease at any time after the current lease has expired, and then sends its write in the same way.',
  storage: 'The storage service applies every write it receives.',
  pause: 'A client can freeze for up to 3 ticks, for example during a garbage-collection pause, and a write reaches the storage service within 1 tick.',
  fence: 'No write is accepted with a token lower than one already accepted.',
  progress: 'At least one write must be accepted by tick 6.',
  fix: 'The storage service remembers the highest token it has accepted and rejects any write with a lower token.',
}

const STATE = { kind: 'enum', values: ['idle', 'holding', 'done'] } as const
const TOKEN = { kind: 'int', min: 0, max: 2 } as const
const owners = ['ownerA', 'ownerB']

function ownerVars(actor: string, label: string, quote: string, state: string, token: string): Var[] {
  return [
    { ...card(state, `${label}: lease state`, quote), scope: actor, type: { ...STATE, values: [...STATE.values] }, init: 'idle', readers: [], writers: [], durable: true },
    { ...card(token, `${label}: token`, quote, Q.token), scope: actor, type: { ...TOKEN }, init: 0, readers: [], writers: [], durable: true },
  ]
}

function acquire(id: string, label: string, actor: string, quote: string, on: 'internal' | 'env', state: string, token: string): Transition {
  return {
    ...card(id, label, quote),
    actor,
    trigger: { on },
    guard: and(eq(v(state), lit('idle')), ge(now, v('leaseUntil'))),
    effects: [
      { set: 'lastToken', to: add(v('lastToken'), lit(1)) },
      { set: token, to: add(v('lastToken'), lit(1)) },
      { set: 'leaseUntil', to: add(now, p('leaseTicks')) },
      { set: state, to: lit('holding') },
    ],
  }
}

function write(id: string, label: string, actor: string, quote: string, state: string, token: string, message: string): Transition {
  return {
    ...card(id, label, quote),
    actor,
    trigger: { on: 'internal' },
    guard: eq(v(state), lit('holding')),
    effects: [{ send: message, fields: { token: v(token) } }, { set: state, to: lit('done') }],
  }
}

function accept(id: string, label: string, message: string): Transition {
  return {
    ...card(id, label, Q.storage),
    actor: 'storage',
    trigger: { on: 'receive', message },
    guard: lit(true),
    effects: [
      { set: 'highest', to: max(v('highest'), f('token')) },
      { set: 'staleWrite', to: or(v('staleWrite'), lt(f('token'), v('highest'))) },
    ],
  }
}

const failing: Model = {
  schema: 'counterplay.model/1',
  id: 'leases-v0',
  title: 'Lease-protected writes',
  horizon: 6,
  params: [{ ...card('leaseTicks', 'Lease length (ticks)', Q.lease), value: 2 }],
  actors: [card('ownerA', 'Client 1', Q.first), card('ownerB', 'Client 2', Q.second), card('storage', 'Storage service', Q.intro, Q.storage)],
  vars: [
    { ...card('leaseUntil', 'Lease expires at', Q.lease), scope: 'shared', type: { kind: 'int', min: 0, max: 8 }, init: 0, readers: owners, writers: owners, durable: true },
    { ...card('lastToken', 'Last token given', Q.token), scope: 'shared', type: { ...TOKEN }, init: 0, readers: owners, writers: owners, durable: true },
    ...ownerVars('ownerA', 'Client 1', Q.first, 'aState', 'aToken'),
    ...ownerVars('ownerB', 'Client 2', Q.second, 'bState', 'bToken'),
    {
      ...card('highest', 'Highest token accepted', Q.fence),
      note: 'Records the requirement; in this design the storage service remembers nothing.',
      scope: 'storage',
      type: { ...TOKEN },
      init: 0,
      readers: [],
      writers: [],
      durable: true,
    },
    {
      ...card('staleWrite', 'A lower-token write was accepted', Q.fence),
      note: 'Records the requirement; it is not part of the real service.',
      scope: 'storage',
      type: { kind: 'bool' },
      init: false,
      readers: [],
      writers: [],
      durable: true,
    },
  ],
  messages: [
    { ...card('writeA', "Client 1's write", Q.first, Q.pause), from: 'ownerA', to: 'storage', fields: [{ name: 'token', type: { ...TOKEN } }], maxDelay: lit(1) },
    { ...card('writeB', "Client 2's write", Q.second, Q.pause), from: 'ownerB', to: 'storage', fields: [{ name: 'token', type: { ...TOKEN } }], maxDelay: lit(1) },
  ],
  timers: [],
  transitions: [
    acquire('acquireA', 'Take the lease', 'ownerA', Q.first, 'internal', 'aState', 'aToken'),
    write('sendA', 'Send the write', 'ownerA', Q.first, 'aState', 'aToken', 'writeA'),
    acquire('acquireB', 'Take the lease', 'ownerB', Q.second, 'env', 'bState', 'bToken'),
    write('sendB', 'Send the write', 'ownerB', Q.second, 'bState', 'bToken', 'writeB'),
    accept('acceptA', "Apply Client 1's write", 'writeA'),
    accept('acceptB', "Apply Client 2's write", 'writeB'),
  ],
  decisions: [],
  faults: { budget: 1, lose: [], duplicate: [], crash: [], pause: [{ actor: 'ownerA', maxTicks: 3 }] },
  requirements: [
    { ...card('noStaleWrite', 'No write accepted with a lower token', Q.fence), kind: 'safety', predicate: not(v('staleWrite')) },
    { ...card('written', 'A write is accepted by the deadline', Q.progress), kind: 'completion', predicate: ge(v('highest'), lit(1)), by: 6 },
  ],
}

const fixed: Model = (() => {
  const m = clone(failing)
  m.id = 'leases-v1'
  m.title = 'Lease-protected writes with fencing tokens'
  const highest = byId(m.vars, 'highest')
  highest.source = [...highest.source!, ...from(Q.fix)]
  delete highest.note // with the fix, the storage service really does remember it
  for (const [accepts, rejects, message, who] of [['acceptA', 'rejectA', 'writeA', "Client 1's"], ['acceptB', 'rejectB', 'writeB', "Client 2's"]] as const) {
    const t = byId(m.transitions, accepts)
    t.guard = ge(f('token'), v('highest'))
    t.source = [...t.source!, ...from(Q.fix)]
    m.transitions.push({ ...card(rejects, `Reject ${who} write`, Q.fix), actor: 'storage', trigger: { on: 'receive', message }, guard: lt(f('token'), v('highest')), effects: [] })
  }
  return m
})()

export const leases: SeedDesign = {
  id: 'leases',
  page: {
    title: 'Lease-protected writes',
    sections: [
      { paragraphs: [[Q.intro, Q.lease, Q.token], [Q.first, Q.second, Q.storage], [Q.pause]] },
      { heading: 'Requirements', paragraphs: [[Q.fence, Q.progress]] },
      { heading: 'Proposed fix', paragraphs: [[Q.fix]] },
    ],
  },
  failing,
  fixed,
}
