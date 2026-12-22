import { describe, expect, it } from 'vitest'
import type { Card, Expr, Model, Schedule, Transition } from '../../src/contract'
import { attack, check, hashModel, replay, solve, validate } from '../../oracle'
import { digest } from '../../oracle/values'

const card = (id: string): Card => ({ id, label: id, status: 'confirmed' })
const eq = (n: number): Expr => ({ op: 'eq', args: [{ var: 'x' }, { lit: n }] })
const move = (id: string, from: number, to: number): Transition => ({
  ...card(id), actor: 'a', trigger: { on: 'internal' }, guard: eq(from),
  effects: [{ set: 'x', to: { lit: to } }],
})

function small(): Model {
  return {
    schema: 'counterplay.model/1', id: 'm', title: 'Test', horizon: 1,
    params: [], actors: [card('a'), card('b')],
    vars: [{ ...card('x'), scope: 'a', type: { kind: 'int', min: 0, max: 3 },
      readers: [], writers: [], durable: false, init: 0 }],
    messages: [{ ...card('ping'), from: 'a', to: 'b', fields: [], maxDelay: { lit: 0 } }],
    timers: [{ ...card('alarm'), actor: 'a' }],
    transitions: [move('start', 0, 1)], decisions: [],
    faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
    requirements: [{ ...card('done'), kind: 'completion', predicate: eq(1) }],
  }
}

describe('validation and hashes', () => {
  it('returns diagnostics and UNKNOWN for malformed JSON before accessing any cards', () => {
    const m = JSON.parse('null') as Model
    expect(validate(m).some(d => d.severity === 'error')).toBe(true)
    for (const r of [check(m), solve(m, 'a'), attack(m)]) {
      expect(r).toMatchObject({ verdict: 'UNKNOWN', unknown: { code: 'INVALID_MODEL' } })
    }
  })

  it.each<[string, (m: Model) => void]>([
    ['duplicate id', m => { m.timers[0]!.id = 'a' }],
    ['unsafe integer', m => { m.actors[0]!.source = [{ quote: '', occurrence: 0, pageVersion: 2 ** 53 }] }],
    ['invalid initial value', m => { m.vars[0]!.init = 4 }],
    ['wide range', m => { m.vars[0]!.type = { kind: 'int', min: 0, max: 17 } }],
    ['non-durable shared value', m => { m.vars[0]!.scope = 'shared' }],
    ['ill-typed predicate', m => { m.requirements[0]!.predicate = { lit: 1 } }],
    ['hidden var', m => { m.transitions[0]!.actor = 'b' }],
    ['unknown actor', m => { m.faults.crash.push('c') }],
    ['invalid pause', m => { m.faults.pause.push({ actor: 'a', maxTicks: 5 }) }],
    ['nonconstant delay', m => { m.messages[0]!.maxDelay = { now: true } }],
    ['field out of context', m => { m.transitions[0]!.guard = { field: 'v' } }],
    ['same var twice', m => { m.transitions[0]!.effects.push({ set: 'x', to: { lit: 3 } }) }],
    ['foreign timer', m => { m.timers[0]!.actor = 'b'; m.transitions[0]!.effects.push({ cancelTimer: 'alarm' }) }],
    ['extra field', m => { m.transitions[0]!.effects.push({ send: 'ping', fields: { foo: { lit: 1 } } }) }],
    ['deadline', m => { m.requirements[0] = { ...card('done'), kind: 'completion', predicate: eq(1), by: 2 } }],
    ['safety with by', m => { Object.assign(m.requirements[0]!, { kind: 'safety', by: 0 }) }],
  ])('rejects %s', (_, edit) => {
    const m = small()
    edit(m)
    expect(validate(m).some(d => d.severity === 'error')).toBe(true)
    expect(check(m)).toMatchObject({ verdict: 'UNKNOWN', unknown: { code: 'INVALID_MODEL' } })
  })

  it('warns without suppressing a verdict and excludes only card metadata from the hash', () => {
    const m = small()
    m.transitions.push(move('dead', 2, 1))
    expect(validate(m).filter(d => d.severity === 'warning').flatMap(d => d.cards)).toEqual(
      expect.arrayContaining(['ping', 'dead']),
    )
    expect(check(m).verdict).toBe('HOLDS')
    m.actors[0]!.status = 'draft'
    const hash = hashModel(m)
    m.actors[0]!.label = 'Changed'
    m.actors[0]!.status = 'confirmed'
    expect(hashModel(m)).toBe(hash)
    m.horizon = 2
    expect(hashModel(m)).not.toBe(hash)
  })
})

describe('step semantics and replay', () => {
  it('reads simultaneous effects from the pre-write snapshot and fires timers in order', () => {
    const m = small()
    m.messages[0]!.fields = [{ name: 'v', type: m.vars[0]!.type }]
    m.transitions[0]!.effects.push({ send: 'ping', fields: { v: { var: 'x' } } },
      { startTimer: 'alarm', after: { lit: 2 } }, { cancelTimer: 'alarm' },
      { startTimer: 'alarm', after: { lit: 0 } })
    const msg = { type: 'ping', fields: { v: 0 }, sentAt: 0 }
    const s: Schedule = [{ kind: 'act', actor: 'a', transition: 'start' },
      { kind: 'expire', actor: 'a', timer: 'alarm' }, { kind: 'ignore', actor: 'b', message: msg }, { kind: 'tick' }]
    expect(replay(m, s, 'done')).toMatchObject({ status: 'NOT_REPRODUCED', final: { now: 1, vals: { x: 1 } } })
    expect(replay(m, [s[0]!, { kind: 'tick' }], 'done')).toEqual({ status: 'DIVERGED', atStep: 1 })
    expect(replay(m, [...s, { kind: 'tick' }], 'done')).toEqual({ status: 'DIVERGED', atStep: 4 })
  })

  it('allows crash during urgency, preserves messages and resets timers and volatile state', () => {
    const m = small()
    m.faults = { ...m.faults, budget: 2, crash: ['a'], duplicate: ['ping'] }
    m.transitions[0]!.effects.push({ send: 'ping' }, { startTimer: 'alarm', after: { lit: 1 } })
    m.transitions.push({ ...move('restore', 0, 1), trigger: { on: 'restart' } })
    const s: Schedule = [{ kind: 'act', actor: 'a', transition: 'start' },
      { kind: 'duplicate', message: { type: 'ping', fields: {}, sentAt: 0 } }, { kind: 'crash', actor: 'a' }]
    const r = replay(m, s, 'done')
    expect(r.final).toMatchObject({ vals: { x: 0 }, recovering: { a: true }, timers: { alarm: null }, faultsUsed: 2 })
    expect(r.final?.inflight).toHaveLength(2)
    s.push({ kind: 'recover', actor: 'a', transition: 'restore' })
    expect(replay(m, s, 'done').final?.vals).toEqual({ x: 1 })
  })

  it('rechecks completion after a boundary fault and absorbs the violation', () => {
    const m = small()
    m.faults = { ...m.faults, budget: 1, pause: [{ actor: 'a', maxTicks: 2 }] }
    const trace = check(m).requirements[0]!.trace!
    expect(trace.steps.map(s => s.kind)).toEqual(['pause', 'tick'])
    expect(replay(m, [...trace.steps, { kind: 'resume', actor: 'a' }], 'done')).toEqual({ status: 'DIVERGED', atStep: 2 })
    m.faults.pause[0]!.maxTicks = 1
    expect(check(m).verdict).toBe('HOLDS')
  })

  it('filters only the adopted decision and reports policy gaps', () => {
    const m = small()
    m.transitions.push(move('bad', 0, 2), move('outside', 0, 3))
    m.decisions = [{ ...card('pick'), actor: 'a', options: ['bad', 'start'],
      policy: { kind: 'rules', rules: [{ when: eq(0), choose: 'start' }] } }]
    expect(check(m).requirements[0]!.trace!.steps[0]!.transition).toBe('outside')
    expect(replay(m, [{ kind: 'act', actor: 'a', transition: 'bad' }], 'done')).toEqual({ status: 'DIVERGED', atStep: 0 })
    m.decisions[0]!.policy = { kind: 'table', entries: [] }
    expect(check(m).diagnostics).toContainEqual(expect.objectContaining({ code: 'POLICY_GAP' }))
    expect(solve(m, 'a').proof?.kind).toBe('unavoidable')
  })

  it('counts both paths through a physical diamond, even with no tracked actor', () => {
    const m = small()
    m.transitions.push(move('other', 0, 1))
    expect(check(m).stats).toMatchObject({ states: 3, steps: 4 })
  })

  it('absorbs an initial violation and keeps violations found before a state limit', () => {
    const m = small()
    m.requirements.push({ ...card('safe'), kind: 'safety', predicate: eq(1) })
    const initial = check(m)
    expect(initial.requirements[1]!.trace?.steps).toEqual([])
    expect(initial.stats.steps).toBe(0)
    expect(replay(m, [], 'safe').status).toBe('REPRODUCED')
    m.requirements[1]!.predicate = eq(0)
    m.transitions.push(move('later', 0, 2))
    const limited = check(m, { maxStates: 2 })
    expect(limited.verdict).toBe('VIOLATED')
    expect(limited.unknown?.code).toBe('STATE_LIMIT')
    expect(limited.requirements.map(q => q.status)).toEqual(['UNKNOWN', 'VIOLATED'])
  })

  it('keeps a failing urgent step urgent and rejects its schedule', () => {
    const m = small()
    m.transitions[0]!.effects.push({ startTimer: 'alarm', after: { lit: -1 } })
    m.requirements = [{ ...card('done'), kind: 'completion', by: 0, predicate: eq(1) }]
    const c = check(m)
    expect(c.verdict).toBe('UNKNOWN')
    expect(c.unknown).toMatchObject({ code: 'RANGE_ERROR', trace: { steps: [{ transition: 'start' }] } })
    expect(replay(m, c.unknown!.trace!.steps, 'done')).toEqual({ status: 'DIVERGED', atStep: 0 })
  })
})

describe('CR-008 standalone env steps', () => {
  const env = (to: number): Transition => ({
    ...move('signal', 0, to), trigger: { on: 'env' }, guard: { lit: true },
  })
  const signal = { kind: 'env', actor: 'a', transition: 'signal' } as const

  it('allows the first change only and counts no steps, states or observations for repeats', () => {
    const m = small()
    m.transitions = [env(1)]
    m.requirements = [{ ...card('safe'), kind: 'safety', predicate: { op: 'or', args: [eq(0), eq(1)] } }]
    expect(check(m)).toMatchObject({ verdict: 'HOLDS', stats: { states: 4, steps: 4, longestTrace: 2 } })
    expect(replay(m, [signal, signal], 'safe')).toEqual({ status: 'DIVERGED', atStep: 1 })
    m.transitions.push(move('stay', 1, 2), move('leave', 1, 3))
    m.decisions = [{ ...card('pick'), actor: 'a', options: ['stay', 'leave'] }]
    m.transitions[0]!.guard = { op: 'or', args: [eq(0), eq(1)] }
    m.requirements[0]!.predicate = { op: 'not', args: [eq(3)] }
    const s = solve(m, 'a')
    expect(s.verdict).toBe('STRATEGY_EXISTS')
    expect(s.strategy!.map(e => e.observation.map(o => o.transition))).toEqual([['signal'], ['signal']])
  })

  it('tests the final timer state after all effects, even with no variable change', () => {
    const m = small()
    const t = env(0)
    t.guard = eq(0)
    t.effects.push({ startTimer: 'alarm', after: { lit: 1 } }, { cancelTimer: 'alarm' })
    m.transitions.push(t)
    expect(check(m)).toMatchObject({ verdict: 'HOLDS', stats: { states: 3, steps: 2 } })
    expect(replay(m, [signal], 'done').status).toBe('DIVERGED')
    t.effects.pop()
    expect(replay(m, [signal], 'done').final?.timers).toEqual({ alarm: 1 })
    expect(replay(m, [signal, signal], 'done')).toEqual({ status: 'DIVERGED', atStep: 1 })
  })

  it('keeps sends, overflow and range errors in effects and guards', () => {
    const m = small()
    const t = env(0)
    m.transitions = [t]
    m.requirements[0]!.predicate = eq(0)
    t.effects.push({ send: 'ping' })
    expect(replay(m, [signal], 'done').final?.inflight).toHaveLength(1)
    for (let i = 0; i < 4; i++) t.effects.push({ send: 'ping' })
    expect(check(m).unknown).toMatchObject({ code: 'INFLIGHT_OVERFLOW', trace: { steps: [signal] } })
    t.effects = [{ startTimer: 'alarm', after: { lit: -1 } }, { cancelTimer: 'alarm' }]
    expect(check(m).unknown).toMatchObject({ code: 'RANGE_ERROR', trace: { steps: [signal] } })
    t.effects = []
    t.guard = { op: 'gt', args: [{ op: 'add', args: [{ lit: Number.MAX_SAFE_INTEGER }, { lit: 1 }] }, { lit: 0 }] }
    expect(check(m).unknown).toMatchObject({ code: 'RANGE_ERROR', trace: { steps: [signal] } })
  })

  it('keeps env decision self-loops and standalone cycles ZENO even with tick available', () => {
    const m = small()
    m.requirements[0]!.predicate = { lit: true }
    m.transitions = [env(0), { ...env(1), id: 'other' }]
    m.decisions = [{ ...card('pick'), actor: 'a', options: ['signal', 'other'] }]
    expect(replay(m, [signal], 'done').status).toBe('NOT_REPRODUCED')
    expect(check(m).unknown?.code).toBe('ZENO')
    expect(solve(m, 'a').unknown?.code).toBe('ZENO')
    m.decisions = []
    expect(check(m).unknown?.code).toBe('ZENO')
    expect(replay(m, [{ kind: 'tick' }], 'done').final?.now).toBe(1)
  })
})

describe('CR-009 unknown on checks with violations', () => {
  it('keeps a draft provisional but omits unknown when every requirement fails', () => {
    const m = small()
    m.actors[0]!.status = 'draft'
    m.requirements[0]!.predicate = eq(2)
    const c = check(m)
    expect(c).toMatchObject({ verdict: 'VIOLATED', provisional: true, requirements: [{ status: 'VIOLATED' }] })
    expect(c).not.toHaveProperty('unknown')
  })

  it('omits unknown after a range error if every requirement has a witness', () => {
    const m = small()
    m.transitions.push(move('bad', 0, 2), move('error', 0, 4))
    const c = check(m)
    expect(c).toMatchObject({ verdict: 'VIOLATED', provisional: false, requirements: [{ status: 'VIOLATED' }] })
    expect(c).not.toHaveProperty('unknown')
    expect(solve(m, 'a').unknown?.code).toBe('RANGE_ERROR')
  })

  it('retains the error and the violation when another requirement is unknown', () => {
    const m = small()
    m.transitions.push(move('bad', 0, 2), move('error', 0, 4))
    m.requirements.push({ ...card('safe'), kind: 'safety', predicate: { lit: true } })
    const c = check(m)
    expect(c.verdict).toBe('VIOLATED')
    expect(c.requirements.map(q => q.status)).toEqual(['VIOLATED', 'UNKNOWN'])
    expect(c.unknown).toMatchObject({ code: 'RANGE_ERROR', trace: { steps: [{ transition: 'error' }] } })
    expect(solve(m, 'a')).toMatchObject({ verdict: 'UNKNOWN', unknown: { code: 'RANGE_ERROR' } })
  })
})

describe('exhaustive strategies and incompleteness', () => {
  it('uses receive fields in declaration order, never sentAt, and respects another actor’s table', () => {
    const m = small()
    m.vars[0]!.writers = ['b']
    m.messages[0]!.maxDelay = { lit: 1 }
    m.messages[0]!.fields = ['z', 'a'].map(name => ({ name, type: { kind: 'bool' } }))
    const send = (id: string, bit: boolean): Transition => ({
      ...move(id, 0, 2), trigger: { on: 'env' },
      effects: [{ set: 'x', to: { lit: 2 } }, { send: 'ping', fields: { a: { lit: false }, z: { lit: bit } } }],
    })
    const receive = (id: string, bit: boolean): Transition => ({
      ...card(id), actor: 'b', trigger: { on: 'receive', message: 'ping' }, guard: { lit: true },
      effects: [{ set: 'x', to: { op: 'ite', args: [
        { op: 'eq', args: [{ field: 'z' }, { lit: bit }] }, { lit: 1 }, { lit: 3 },
      ] } }],
    })
    m.transitions = [send('low', false), send('high', true), receive('zero', false), receive('one', true)]
    m.decisions = [{ ...card('pick'), actor: 'b', options: ['zero', 'one'] }]
    m.requirements = [{ ...card('safe'), kind: 'safety', predicate: { op: 'not', args: [eq(3)] } }]
    const s = solve(m, 'b')
    expect(s.strategy!.map(e => [e.trigger.at, e.trigger.message!.fields.z, e.choose])).toEqual([
      [0, false, 'zero'], [0, true, 'one'], [1, false, 'zero'], [1, true, 'one'],
    ])
    for (const e of s.strategy!) expect(e.trigger.message).not.toHaveProperty('sentAt')
    const [table, rules] = s.policies!.pick!
    expect(rules).toMatchObject({ kind: 'rules', rules: [false, true].map(bit => ({
      when: { op: 'and', args: [
        { op: 'eq', args: [{ field: 'z' }, { lit: bit }] },
        { op: 'eq', args: [{ field: 'a' }, { lit: false }] },
      ] }, choose: bit ? 'one' : 'zero',
    })) })
    m.decisions[0]!.policy = table
    expect(solve(m, 'a')).toMatchObject({ verdict: 'STRATEGY_EXISTS', strategy: [] })
    m.decisions[0]!.policy = rules
    expect(check(m).verdict).toBe('HOLDS')
  })

  it('uses option order, removes unreachable choices and builds nested proofs', () => {
    const m = small()
    m.transitions.push(move('other', 0, 1), move('left', 1, 2), move('right', 1, 3))
    m.decisions = [
      { ...card('first'), actor: 'a', options: ['other', 'start'] },
      { ...card('second'), actor: 'a', options: ['right', 'left'] },
    ]
    const lost = solve(m, 'a')
    expect(lost.verdict).toBe('NO_STRATEGY')
    expect(lost.proof).toMatchObject({ kind: 'dilemma', decision: 'first', options:
      ['other', 'start'].map(option => ({ option, outcome: { kind: 'later', proof: {
        kind: 'dilemma', decision: 'second', observation: [{ transition: option }],
      } } })) })
    m.requirements[0]!.predicate = { lit: true }
    expect(solve(m, 'a').strategy?.map(s => s.choose)).toEqual(['other', 'right'])
    expect(solve(m, 'a', { maxInformationSets: 1 }).unknown?.code).toBe('INFORMATION_SET_LIMIT')
    m.faults.crash.push('a')
    expect(solve(m, 'a').unknown?.code).toBe('UNSUPPORTED_SOLVE')
  })

  it('reports limits and physical cycles even when histories keep growing', () => {
    const m = small()
    expect(check(m, { maxStates: 1 }).unknown?.code).toBe('STATE_LIMIT')
    expect(check(m, { maxMs: 0 }).unknown?.code).toBe('TIME_LIMIT')
    m.actors[0]!.status = 'draft'
    expect(check(m).unknown?.code).toBe('DRAFT_CARDS')
    expect(attack(m).verdict).toBe('UNKNOWN')
    m.transitions.push(move('cycle', 1, 0))
    expect(solve(m, 'a').unknown?.code).toBe('ZENO')
    m.transitions.push(move('overflow', 0, 1))
    for (let i = 0; i < 5; i++) m.transitions[2]!.effects.push({ send: 'ping' })
    expect(check(m).unknown?.code).toBe('INFLIGHT_OVERFLOW')
    m.transitions.push(move('invalid', 0, 4))
    const result = check(m)
    expect(result.unknown?.code).toBe('RANGE_ERROR')
    expect(result.unknown?.trace?.steps[0]?.transition).toBe('invalid')
  })

  it('detects a projected cycle made of edges from two different histories', () => {
    const m = small()
    m.transitions.push(move('other', 0, 2), move('up', 1, 2), move('down', 2, 1),
      move('endOne', 1, 3), move('endTwo', 2, 3))
    const event = (transition: string, from: number, to: number) => ({
      transition, at: 0, via: 'act', before: { x: from }, after: { x: to },
    })
    const entry = (history: ReturnType<typeof event>[], choose: string) => ({
      key: digest({ history, decision: 'pick', via: 'act', at: 0, before: history.at(-1)!.after }), choose,
    })
    const left = event('start', 0, 1)
    const right = event('other', 0, 2)
    m.decisions = [{ ...card('pick'), actor: 'a', options: ['up', 'down', 'endOne', 'endTwo'],
      policy: { kind: 'table', entries: [
        entry([left], 'up'), entry([right], 'down'),
        entry([left, event('up', 1, 2)], 'endTwo'), entry([right, event('down', 2, 1)], 'endOne'),
      ] } }]
    m.requirements[0]!.predicate = eq(3)
    const r = check(m)
    expect(r.diagnostics.some(d => d.code === 'POLICY_GAP')).toBe(false)
    expect(r).toMatchObject({ verdict: 'UNKNOWN', unknown: { code: 'ZENO' }, stats: { steps: 8 } })
  })

  it('detects an immediate physical loop even at the tracked node limit', () => {
    const m = small()
    m.transitions = [move('loop', 0, 0)]
    expect(solve(m, 'a', { maxStates: 1 }).unknown?.code).toBe('ZENO')
  })

  it('stops only the path at a requirement overflow, keeping violations at that state and on siblings', () => {
    const m = small()
    const overflow: Expr = { op: 'gt', args: [
      { op: 'add', args: [{ lit: Number.MAX_SAFE_INTEGER }, { lit: 1 }] }, { lit: 0 },
    ] }
    m.transitions.push({ ...move('badGuard', 0, 3), guard: overflow })
    m.requirements.push({ ...card('safe'), kind: 'safety', predicate: eq(0) })
    const r = check(m)
    expect(r.unknown?.code).toBe('RANGE_ERROR')
    expect(r.requirements.map(q => q.status)).toEqual(['UNKNOWN', 'VIOLATED'])
    expect(replay(m, r.requirements[1]!.trace!.steps, 'safe').status).toBe('REPRODUCED')
    m.transitions.pop()
    m.requirements[0] = { ...card('unsafe'), kind: 'safety', predicate: overflow }
    const stopped = check(m)
    expect(stopped).toMatchObject({ verdict: 'UNKNOWN', unknown: { code: 'RANGE_ERROR' },
      stats: { states: 1, steps: 0 } })
    expect(stopped.requirements.map(q => q.status)).toEqual(['UNKNOWN', 'UNKNOWN'])
    expect(replay(m, [{ kind: 'act', actor: 'a', transition: 'start' }], 'safe'))
      .toEqual({ status: 'DIVERGED', atStep: 0 })
    m.requirements[1]!.predicate = eq(1)
    expect(check(m).requirements.map(q => q.status)).toEqual(['UNKNOWN', 'VIOLATED'])
  })

  it.each(['safety', 'completion'] as const)('stops at a reachable %s predicate range error', kind => {
    const m = small()
    m.horizon = 2
    m.requirements = [
      { ...card('range'), kind, ...(kind === 'completion' && { by: 1 }), predicate: { op: 'lt', args: [
        { op: 'sub', args: [{ lit: Number.MIN_SAFE_INTEGER }, { now: true }] }, { lit: 0 },
      ] } },
      { ...card('later'), kind: 'completion', predicate: { lit: false } },
    ]
    expect(check(m)).toMatchObject({ verdict: 'UNKNOWN', unknown: { code: 'RANGE_ERROR',
      trace: { final: { now: 1 } } }, stats: { states: 3, steps: 2 },
      requirements: [{ status: 'UNKNOWN' }, { status: 'UNKNOWN' }] })
    expect(solve(m, 'a')).toMatchObject({ verdict: 'UNKNOWN', unknown: { code: 'RANGE_ERROR' },
      stats: { states: 3, steps: 2 } })
  })
})

it('reports NO_ATTACKS when every weakening is already present (CR-007)', () => {
  const m = small()
  m.requirements[0]!.predicate = { lit: true }
  m.messages[0]!.maxDelay = { lit: 4 }
  m.faults = { budget: 2, lose: ['ping'], duplicate: ['ping'], crash: ['a', 'b'],
    pause: [{ actor: 'a', maxTicks: 1 }, { actor: 'b', maxTicks: 1 }] }
  expect(check(m).verdict).toBe('HOLDS')
  const result = attack(m)
  expect(result).toMatchObject({ verdict: 'UNKNOWN', unknown: { code: 'NO_ATTACKS' }, attacks: [] })
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ severity: 'info', code: 'NO_ATTACKS' }))
})

it('raises a zero budget for new faults, resolves attack ties and propagates invalid mutants', () => {
  const m = small()
  m.vars[0]!.durable = true
  m.requirements = ['first', 'second'].map(id => ({ ...card(id), kind: 'safety', predicate: { lit: true } }))
  m.params.push({ ...card('delay'), value: 0, domain: [0, 4] })
  m.messages[0]!.maxDelay = { param: 'delay' }
  expect(attack(m).verdict).toBe('SURVIVED')
  m.params[0]!.domain!.push(5)
  const unknown = attack(m)
  expect(unknown.verdict).toBe('UNKNOWN')
  expect(unknown.attacks.filter(a => a.verdict === 'UNKNOWN').map(a => a.id)).toEqual(['param:delay=5'])
  m.params[0]!.domain = [0, 1, 2]
  for (const q of m.requirements) q.predicate = { op: 'eq', args: [{ param: 'delay' }, { lit: 0 }] }
  const broken = attack(m)
  expect(broken.smallest).toBe('param:delay=1')
  expect(broken.attacks[0]!.trace).toMatchObject({ requirement: 'first', steps: [] })
  m.requirements = [{ ...card('done'), kind: 'completion', by: 0, predicate: eq(1) }]
  const pause = attack(m).attacks.find(a => a.id === 'pause:a')
  expect(pause?.trace?.steps.map(s => s.kind)).toEqual(['pause'])
})
