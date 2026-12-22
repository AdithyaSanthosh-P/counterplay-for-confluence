/** The step table of contract section 4: one test per row, plus application and ordering rules. */
import { describe, expect, it } from 'vitest'
import type { Model, State } from '../../src/contract'
import { applyMove, compile, enumerate, initialState, isBoundary, testRequirements, type Move } from '../../src/engine/semantics'
import { describe as describeStep } from '../../src/engine/trace'
import { actor, add, completion, eq, f, ge, int, bool, lit, message, model, safety, timer, trans, v, variable, decision } from './helpers'

const ctxOf = (m: Model) => compile(m)
const kinds = (ms: Move[]) => ms.map((m) => m.kind)
const withState = (m: Model, patch: (s: State) => void): State => {
  const s = initialState(compile(m))
  patch(s)
  return s
}

/** a: internal `go` (guard x == 0, sets x = 1); env `poke`. */
const base = model({
  vars: [variable('x', 'a', int(0, 3), 0, { durable: false }), variable('y', 'a', int(0, 3), 0)],
  timers: [timer('k', 'a')],
  messages: [message('m', 'a', 'b', 1, [{ name: 'n', type: int(0, 3) }])],
  transitions: [
    trans('go', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }]),
    trans('poke', 'a', { on: 'env' }, lit(true), [{ set: 'y', to: lit(1) }]),
  ],
  faults: { budget: 1, lose: ['m'], duplicate: ['m'], crash: ['a'], pause: [{ actor: 'a', maxTicks: 2 }] },
})

describe('step table rows', () => {
  it('act: internal, actor active and not recovering, guard true; urgent', () => {
    const c = ctxOf(base)
    const s = initialState(c)
    const act = enumerate(c, s).find((m) => m.kind === 'act')!
    expect(act.urgent).toBe(true)
    expect(enumerate(c, s).some((m) => m.kind === 'tick')).toBe(false)
    expect(applyMove(c, s, act).state.vals.x).toBe(1)
    const paused = withState(base, (x) => (x.paused.a = 0))
    expect(kinds(enumerate(c, paused))).not.toContain('act')
    const recovering = withState(base, (x) => (x.recovering.a = true))
    expect(kinds(enumerate(c, recovering))).not.toContain('act')
    const guardFalse = withState(base, (x) => (x.vals.x = 2))
    expect(kinds(enumerate(c, guardFalse))).not.toContain('act')
  })

  it('env: may fire whenever its guard holds; not urgent', () => {
    const c = ctxOf(base)
    const s = withState(base, (x) => (x.vals.x = 2))
    const env = enumerate(c, s).find((m) => m.kind === 'env')!
    expect(env.urgent).toBe(false)
    expect(kinds(enumerate(c, s))).toContain('tick')
    expect(applyMove(c, s, env).state.vals.y).toBe(1)
    expect(kinds(enumerate(c, withState(base, (x) => ((x.vals.x = 2), (x.paused.a = 0)))))).not.toContain('env')
  })

  const timed = model({
    horizon: 4,
    vars: [variable('x', 'a', int(0, 3), 0)],
    timers: [timer('k', 'a')],
    transitions: [trans('fire', 'a', { on: 'timeout', timer: 'k' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }])],
  })

  it('timeout: timer running and due, guard true; clears the timer then applies; urgent', () => {
    const c = ctxOf(timed)
    const notDue = withState(timed, (x) => (x.timers.k = 2))
    expect(kinds(enumerate(c, notDue))).toEqual(['tick'])
    const due = withState(timed, (x) => ((x.timers.k = 2), (x.now = 2)))
    const mv = enumerate(c, due)
    expect(kinds(mv)).toEqual(['timeout'])
    expect(mv[0]!.urgent).toBe(true)
    const n = applyMove(c, due, mv[0]!).state
    expect(n.timers.k).toBeNull()
    expect(n.vals.x).toBe(1)
  })

  it('expire: timer due, owner ready, and no timeout transition for it enabled; clears it; urgent', () => {
    const c = ctxOf(timed)
    const s = withState(timed, (x) => ((x.timers.k = 1), (x.now = 3), (x.vals.x = 1)))
    const mv = enumerate(c, s)
    expect(kinds(mv)).toEqual(['expire'])
    expect(mv[0]!.urgent).toBe(true)
    expect(applyMove(c, s, mv[0]!).state.timers.k).toBeNull()
    expect(kinds(enumerate(c, withState(timed, (x) => ((x.timers.k = 1), (x.now = 3), (x.paused.a = 0)))))).not.toContain('expire')
  })

  const msgs = model({
    horizon: 3,
    vars: [variable('got', 'b', int(0, 3), 0)],
    messages: [message('m', 'a', 'b', 2, [{ name: 'n', type: int(0, 3) }])],
    transitions: [trans('recv', 'b', { on: 'receive', message: 'm' }, ge(f('n'), lit(1)), [{ set: 'got', to: f('n') }])],
  })

  it('deliver: message in flight, recipient ready, guard true with fields bound; urgent only once maxDelay has passed', () => {
    const c = ctxOf(msgs)
    const s = withState(msgs, (x) => (x.inflight = [{ type: 'm', fields: { n: 2 }, sentAt: 0 }, { type: 'm', fields: { n: 2 }, sentAt: 0 }]))
    const mv = enumerate(c, s)
    expect(kinds(mv)).toEqual(['deliver', 'tick'])
    expect(mv[0]!.urgent).toBe(false)
    const n = applyMove(c, s, mv[0]!).state
    expect(n.vals.got).toBe(2)
    expect(n.inflight).toHaveLength(1)
    const overdue = { ...s, now: 2 }
    expect(enumerate(c, overdue)[0]!.urgent).toBe(true)
    expect(kinds(enumerate(c, overdue))).not.toContain('tick')
  })

  it('ignore: message in flight, recipient ready, no deliver enabled; removes one copy; urgency as deliver', () => {
    const c = ctxOf(msgs)
    const s = withState(msgs, (x) => ((x.now = 2), (x.inflight = [{ type: 'm', fields: { n: 0 }, sentAt: 0 }])))
    const mv = enumerate(c, s)
    expect(kinds(mv)).toEqual(['ignore'])
    expect(mv[0]!.urgent).toBe(true)
    expect(applyMove(c, s, mv[0]!).state.inflight).toEqual([])
    const early = { ...s, now: 0 }
    expect(enumerate(c, early)[0]!.urgent).toBe(false)
  })

  const crashy = model({
    vars: [variable('x', 'a', int(0, 3), 2, { durable: false }), variable('d', 'a', int(0, 3), 0)],
    timers: [timer('k', 'a')],
    transitions: [trans('reboot', 'a', { on: 'restart' }, eq(v('d'), lit(0)), [{ set: 'd', to: lit(1) }])],
    faults: { budget: 2, lose: [], duplicate: [], crash: ['a'], pause: [] },
  })

  it('recover: actor recovering and active, restart guard true; clears recovering then applies; urgent', () => {
    const c = ctxOf(crashy)
    const s = withState(crashy, (x) => (x.recovering.a = true))
    const rec = enumerate(c, s).find((m) => m.kind === 'recover')!
    expect(rec.urgent).toBe(true)
    const n = applyMove(c, s, rec).state
    expect(n.recovering.a).toBe(false)
    expect(n.vals.d).toBe(1)
  })

  it('recovered: actor recovering and active, no restart transition enabled; urgent', () => {
    const c = ctxOf(crashy)
    const s = withState(crashy, (x) => ((x.recovering.a = true), (x.vals.d = 1)))
    const mv = enumerate(c, s).find((m) => m.kind === 'recovered')!
    expect(mv.urgent).toBe(true)
    expect(applyMove(c, s, mv).state.recovering.a).toBe(false)
    expect(kinds(enumerate(c, { ...s, paused: { a: 0, b: null } }))).not.toContain('recovered')
  })

  it('resume: actor paused; urgent only once maxTicks have passed', () => {
    const c = ctxOf(base)
    const s = withState(base, (x) => ((x.paused.a = 0), (x.now = 1)))
    const r = enumerate(c, s).find((m) => m.kind === 'resume')!
    expect(r.urgent).toBe(false)
    expect(applyMove(c, s, r).state.paused.a).toBeNull()
    const due = { ...s, now: 2 }
    expect(enumerate(c, due).find((m) => m.kind === 'resume')!.urgent).toBe(true)
  })

  it('lose: budget left and the type may be lost; removes one, uses a fault; not urgent', () => {
    const c = ctxOf(base)
    const s = withState(base, (x) => ((x.vals.x = 1), (x.inflight = [{ type: 'm', fields: { n: 1 }, sentAt: 0 }])))
    const l = enumerate(c, s).find((m) => m.kind === 'lose')!
    expect(l.urgent).toBe(false)
    const n = applyMove(c, s, l).state
    expect(n.inflight).toEqual([])
    expect(n.faultsUsed).toBe(1)
    expect(kinds(enumerate(c, n))).not.toContain('lose')
    expect(kinds(enumerate(c, { ...s, faultsUsed: 1 }))).not.toContain('lose')
  })

  it('duplicate: adds one more copy with the same sentAt, uses a fault', () => {
    const c = ctxOf(base)
    const s = withState(base, (x) => ((x.vals.x = 1), (x.now = 1), (x.inflight = [{ type: 'm', fields: { n: 1 }, sentAt: 0 }])))
    const d = enumerate(c, s).find((m) => m.kind === 'duplicate')!
    const n = applyMove(c, s, d).state
    expect(n.inflight).toEqual([s.inflight[0], s.inflight[0]])
    expect(n.faultsUsed).toBe(1)
  })

  it('crash: resets non-durable vars of the actor, clears its timers, sets recovering, uses a fault; allowed while recovering', () => {
    const c = ctxOf(crashy)
    const s = withState(crashy, (x) => ((x.vals.x = 3), (x.vals.d = 3), (x.timers.k = 2)))
    const cr = enumerate(c, s).find((m) => m.kind === 'crash')!
    expect(cr.urgent).toBe(false)
    const ap = applyMove(c, s, cr)
    expect(ap.state.vals).toEqual({ x: 2, d: 3 })
    expect(ap.state.timers.k).toBeNull()
    expect(ap.state.recovering.a).toBe(true)
    expect(ap.state.faultsUsed).toBe(1)
    expect(ap.set).toEqual([{ var: 'x', from: 3, to: 2 }])
    expect(kinds(enumerate(c, ap.state))).toContain('crash')
    expect(kinds(enumerate(c, { ...s, paused: { a: 0, b: null } }))).not.toContain('crash')
  })

  it('pause: actor has a pause entry and is active; records the instant, uses a fault', () => {
    const c = ctxOf(base)
    const s = withState(base, (x) => ((x.vals.x = 1), (x.now = 1)))
    const pz = enumerate(c, s).find((m) => m.kind === 'pause')!
    const n = applyMove(c, s, pz).state
    expect(n.paused.a).toBe(1)
    expect(n.faultsUsed).toBe(1)
    expect(kinds(enumerate(c, n))).not.toContain('pause')
  })

  it('tick: now < horizon and no urgent step enabled', () => {
    const c = ctxOf(base)
    const s = withState(base, (x) => (x.vals.x = 1))
    expect(kinds(enumerate(c, s))).toContain('tick')
    expect(applyMove(c, s, enumerate(c, s).find((m) => m.kind === 'tick')!).state.now).toBe(1)
    expect(kinds(enumerate(c, { ...s, now: base.horizon }))).not.toContain('tick')
    expect(kinds(enumerate(c, initialState(c)))).not.toContain('tick')
  })

  it('a paused actor holds nothing: its overdue messages and timers wait, and the clock moves', () => {
    const m = model({
      horizon: 3,
      vars: [variable('got', 'b', int(0, 3), 0)],
      messages: [message('m', 'a', 'b', 0)],
      timers: [timer('k', 'b')],
      transitions: [trans('recv', 'b', { on: 'receive', message: 'm' }, lit(true), [{ set: 'got', to: lit(1) }])],
      faults: { budget: 1, lose: [], duplicate: [], crash: [], pause: [{ actor: 'b', maxTicks: 4 }] },
    })
    const c = ctxOf(m)
    const s = withState(m, (x) => ((x.paused.b = 0), (x.timers.k = 0), (x.inflight = [{ type: 'm', fields: {}, sentAt: 0 }])))
    expect(kinds(enumerate(c, s))).toEqual(['resume', 'tick'])
  })
})

describe('applying a transition', () => {
  it('evaluates every effect on the state before any set, applies sets together, sends in order, timers in order', () => {
    const m = model({
      vars: [variable('p', 'a', int(0, 5), 1), variable('q', 'a', int(0, 5), 2)],
      messages: [message('m1', 'a', 'b'), message('m2', 'a', 'b', 1, [{ name: 'n', type: int(0, 5) }])],
      timers: [timer('k', 'a')],
      transitions: [
        trans('swap', 'a', { on: 'internal' }, eq(v('p'), lit(1)), [
          { set: 'p', to: v('q') },
          { set: 'q', to: v('p') },
          { send: 'm2', fields: { n: v('p') } },
          { send: 'm1' },
          { startTimer: 'k', after: lit(1) },
          { cancelTimer: 'k' },
        ]),
      ],
    })
    const c = ctxOf(m)
    const s = initialState(c)
    const mv = enumerate(c, s)[0]!
    const ap = applyMove(c, s, mv)
    expect(ap.state.vals).toEqual({ p: 2, q: 1 })
    expect(ap.sent).toEqual([{ type: 'm2', fields: { n: 1 } }, { type: 'm1', fields: {} }])
    expect(ap.state.inflight.map((x) => x.type)).toEqual(['m1', 'm2'])
    expect(ap.state.timers.k).toBeNull()
    const step = describeStep(c, 0, s, mv, ap)
    expect(step.cards).toEqual(['swap', 'p', 'q', 'm2', 'm1', 'k'])
    expect(step.set).toEqual([{ var: 'p', from: 1, to: 2 }, { var: 'q', from: 2, to: 1 }])
  })

  it('a step whose successor would overflow still counts as urgent, so the clock cannot pass it', () => {
    const m = model({
      messages: [message('m', 'a', 'b', 4)],
      vars: [variable('x', 'a', bool, false)],
      transitions: [trans('blast', 'a', { on: 'internal' }, eq(v('x'), lit(false)), [{ send: 'm' }, { send: 'm' }, { send: 'm' }, { send: 'm' }, { send: 'm' }])],
    })
    const c = ctxOf(m)
    const s = initialState(c)
    const mv = enumerate(c, s)
    expect(kinds(mv)).toEqual(['act'])
    expect(applyMove(c, s, mv[0]!).error?.code).toBe('INFLIGHT_OVERFLOW')
  })
})

describe('successor order (5.1)', () => {
  it('orders kinds act, timeout, expire, recover, recovered, deliver, ignore, env, resume, lose, duplicate, crash, pause, tick', () => {
    const m = model({
      horizon: 4,
      actors: [actor('a'), actor('b'), actor('c')],
      vars: [variable('x', 'a', int(0, 3), 0), variable('g', 'b', bool, false)],
      timers: [timer('k1', 'a'), timer('k2', 'b')],
      messages: [message('m', 'a', 'b', 4), message('n', 'a', 'b', 4)],
      transitions: [
        trans('envA', 'a', { on: 'env' }, lit(true), [{ set: 'x', to: lit(2) }]),
        trans('actA', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }]),
        trans('tmo', 'a', { on: 'timeout', timer: 'k1' }, lit(true)),
        trans('rcv', 'b', { on: 'receive', message: 'm' }, lit(true)),
        trans('rst', 'c', { on: 'restart' }, lit(true)),
      ],
      faults: { budget: 2, lose: ['m', 'n'], duplicate: ['m'], crash: ['c', 'a'], pause: [{ actor: 'b', maxTicks: 1 }] },
    })
    const c = ctxOf(m)
    const s = withState(m, (x) => {
      x.timers.k1 = 0
      x.timers.k2 = 0
      x.inflight = [{ type: 'm', fields: {}, sentAt: 0 }, { type: 'n', fields: {}, sentAt: 0 }]
      x.recovering.c = true
    })
    const got = enumerate(c, s).map((mv) => mv.kind + (mv.t !== undefined ? `(${c.transitions[mv.t]!.id})` : mv.msg ? `(${mv.msg.type})` : mv.actor ? `(${mv.actor})` : mv.timer ? `(${mv.timer})` : ''))
    expect(got).toEqual(['act(actA)', 'timeout(tmo)', 'expire(b)', 'recover(rst)', 'deliver(rcv)', 'ignore(n)', 'env(envA)', 'lose(m)', 'lose(n)', 'duplicate(m)', 'crash(a)', 'crash(c)', 'pause(b)'])
  })

  it('options of a decision are ordered by declaration order of the transition, not of the options', () => {
    const m = model({
      vars: [variable('x', 'a', int(0, 3), 0)],
      transitions: [trans('second', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(2) }]), trans('first', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }])],
      decisions: [decision('d', 'a', ['first', 'second'])],
    })
    const c = ctxOf(m)
    expect(enumerate(c, initialState(c)).map((x) => c.transitions[x.t!]!.id)).toEqual(['second', 'first'])
  })
})

describe('requirement semantics', () => {
  const m = model({
    horizon: 2,
    vars: [variable('x', 'a', int(0, 3), 0)],
    messages: [message('m', 'a', 'b', 1)],
    transitions: [trans('go', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }, { send: 'm' }])],
    requirements: [safety('never3', ge(lit(2), v('x'))), completion('done', eq(v('x'), lit(2)), 0)],
  })
  it('safety is tested in every state, the initial one included', () => {
    const c = ctxOf(m)
    expect(testRequirements(c, withState(m, (x) => (x.vals.x = 3))).violated).toContain(0)
    expect(testRequirements(c, withState(m, (x) => ((x.vals.x = 3), (x.now = 1)))).violated).toEqual([0])
  })
  it('completion is tested only when now == by and the state is an instant boundary', () => {
    const c = ctxOf(m)
    const s0 = initialState(c)
    expect(isBoundary(c, s0)).toBe(false)
    expect(testRequirements(c, s0).violated).toEqual([])
    const after = applyMove(c, s0, enumerate(c, s0)[0]!).state
    expect(isBoundary(c, after)).toBe(true)
    expect(testRequirements(c, after).violated).toEqual([1])
    expect(testRequirements(c, { ...after, now: 1 }).violated).toEqual([])
  })
})

describe('captions (5.7)', () => {
  it('builds every caption kind from card labels', () => {
    const m = model({
      horizon: 3,
      actors: [actor('a', 'Alpha'), actor('b', 'Beta')],
      vars: [variable('x', 'a', int(0, 3), 0)],
      timers: [{ ...timer('k', 'a'), label: 'Kettle' }],
      messages: [{ ...message('m', 'a', 'b', 1), label: 'Mail' }],
      transitions: [{ ...trans('go', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }]), label: 'Go' }],
      faults: { budget: 2, lose: ['m'], duplicate: ['m'], crash: ['a'], pause: [{ actor: 'b', maxTicks: 1 }] },
    })
    const c = ctxOf(m)
    const s = withState(m, (x) => ((x.timers.k = 0), (x.inflight = [{ type: 'm', fields: {}, sentAt: 0 }])))
    const texts = enumerate(c, s).map((mv) => describeStep(c, 0, s, mv).text)
    expect(texts).toEqual(['Alpha: Go', 'Alpha: Kettle fires, nothing to do', 'Beta: ignores Mail', 'Mail is lost', 'Mail is duplicated', 'Alpha: crashes', 'Beta: pauses'])
    const later = withState(m, (x) => ((x.vals.x = 1), (x.paused.b = 0), (x.recovering.a = true), (x.now = 1)))
    expect(enumerate(c, later).map((mv) => describeStep(c, 0, later, mv).text)).toEqual(['Alpha: restarts', 'Beta: resumes', 'Alpha: crashes'])
    const quiet = withState(m, (x) => (x.vals.x = 1))
    expect(describeStep(c, 0, quiet, { kind: 'tick', urgent: false }).text).toBe('Clock: 0 → 1')
  })
})

void add
