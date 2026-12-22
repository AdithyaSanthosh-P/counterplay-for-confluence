/** validate (contract section 2) and hashModel / canonical JSON (section 1). */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Model } from '../../src/contract'
import { canonicalJson, createEngine, sha256Hex } from '../../src/engine'
import { modelFixtures, paymentV0 } from '../../fixtures/models/payment'
import { clone, f, int, lit, message, model, p, safety, trans, v, variable, decision, eq, add, completion, bool } from './helpers'

const engine = createEngine({ clock: () => 0 })
const codes = (m: Model) => engine.validate(m).filter((d) => d.severity === 'error').map((d) => d.code)
const v0 = () => clone(paymentV0)
const tweak = (fn: (m: Model) => void): Model => {
  const m = v0()
  fn(m)
  return m
}

describe('validate', () => {
  it('accepts every worked-example model with no diagnostics at all', () => {
    for (const [id, m] of Object.entries(modelFixtures)) expect(engine.validate(m), id).toEqual([])
  })

  const cases: [string, string, (m: Model) => void][] = [
    ['duplicate id', 'DUPLICATE_ID', (m) => (m.vars[1]!.id = 'phase')],
    ['malformed id', 'MALFORMED_ID', (m) => (m.vars[0]!.id = 'Phase-1')],
    ['unknown reference', 'UNKNOWN_REF', (m) => (m.transitions[0]!.effects = [{ send: 'nope' }])],
    ['type error', 'TYPE_ERROR', (m) => (m.transitions[0]!.guard = add(v('attempts'), lit(1)))],
    ['enum value not a member', 'TYPE_ERROR', (m) => (m.transitions[0]!.effects = [{ set: 'phase', to: lit('flying') }])],
    ['not a safe integer', 'NOT_SAFE_INTEGER', (m) => (m.params[0]!.value = 2 ** 60)],
    ['init outside its type', 'INIT_OUT_OF_RANGE', (m) => (m.vars[1]!.init = 7)],
    ['empty param domain', 'EMPTY_DOMAIN', (m) => (m.params[0]!.domain = [])],
    ['pause for an unknown actor', 'BAD_PAUSE', (m) => (m.faults.pause = [{ actor: 'ghost', maxTicks: 1 }])],
    ['pause maxTicks outside 1..4', 'BAD_PAUSE', (m) => (m.faults.pause = [{ actor: 'client', maxTicks: 5 }])],
    ['policy naming a non-option', 'POLICY_OPTION', (m) => (m.decisions[0]!.policy = { kind: 'rules', rules: [{ when: lit(true), choose: 'start' }] })],
    ['too many actors', 'SIZE_LIMIT', (m) => m.actors.push(...['c1', 'c2', 'c3'].map((id) => ({ id, label: id, status: 'confirmed' as const })))],
    ['horizon outside 1..12', 'HORIZON_RANGE', (m) => (m.horizon = 0)],
    ['int min > max', 'INT_RANGE', (m) => (m.vars[1]!.type = int(3, 1))],
    ['int span over 16', 'INT_RANGE', (m) => (m.vars[1]!.type = int(0, 17))],
    ['enum with one member', 'ENUM_SIZE', (m) => (m.vars[0]!.type = { kind: 'enum', values: ['idle'] })],
    ['enum with a repeated member', 'ENUM_REPEAT', (m) => (m.vars[0]!.type = { kind: 'enum', values: ['idle', 'idle', 'done'] })],
    ['maxDelay outside 0..4', 'MAX_DELAY_RANGE', (m) => (m.messages[0]!.maxDelay = lit(5))],
    ['maxDelay reading a variable', 'TYPE_ERROR', (m) => (m.messages[0]!.maxDelay = v('attempts'))],
    ['budget outside 0..2', 'BUDGET_RANGE', (m) => (m.faults.budget = 3)],
    ['decision with one option', 'DECISION_OPTIONS', (m) => (m.decisions[0]!.options = ['retry'])],
    ['safety requirement with by', 'SAFETY_BY', (m) => ((m.requirements[0] as { by?: number }).by = 3)],
    ['reading a var the actor may not read', 'READ_ACCESS', (m) => (m.transitions[0]!.guard = eq(v('charges'), lit(0)))],
    ['writing a var the actor may not write', 'WRITE_ACCESS', (m) => (m.transitions[0]!.effects = [{ set: 'charges', to: lit(1) }])],
    ['field outside a receive transition', 'FIELD_OUTSIDE_RECEIVE', (m) => (m.transitions[0]!.guard = eq(f('n'), lit(0)))],
    ['field the message lacks', 'UNKNOWN_FIELD', (m) => (m.transitions[1]!.guard = eq(f('n'), lit(0)))],
    ['send of a message from another actor', 'SEND_FROM', (m) => (m.transitions[0]!.effects = [{ send: 'ok' }])],
    ['send with an extra field', 'SEND_FIELDS', (m) => (m.transitions[0]!.effects = [{ send: 'pay', fields: { n: lit(1) } }])],
    ['timer effect on another actor’s timer', 'TIMER_OWNER', (m) => (m.transitions[1]!.effects = [{ cancelTimer: 'payTimer' }])],
    ['two sets of one var', 'DOUBLE_SET', (m) => m.transitions[0]!.effects.push({ set: 'phase', to: lit('done') })],
    ['decision options with different triggers', 'DECISION_MIXED', (m) => (m.decisions[0]!.options = ['retry', 'confirmed'])],
    ['transition in two decisions', 'DECISION_SHARED', (m) => m.decisions.push(decision('again', 'client', ['retry', 'stop']))],
    ['completion by after the horizon', 'BY_AFTER_HORIZON', (m) => ((m.requirements[1] as { by?: number }).by = 9)],
    ['receive by an actor that is not the recipient', 'RECEIVE_NOT_RECIPIENT', (m) => (m.transitions[2]!.trigger = { on: 'receive', message: 'pay' })],
  ]
  for (const [name, code, fn] of cases) {
    it(`reports ${name} as ${code}`, () => {
      expect(codes(tweak(fn))).toContain(code)
    })
  }

  it('warns about unreachable transitions, unsent messages and unread variables, and still gives a verdict', () => {
    const m = model({
      vars: [variable('x', 'a', int(0, 1), 0), variable('unused', 'a', bool, false)],
      messages: [message('m', 'a', 'b')],
      transitions: [trans('never', 'b', { on: 'receive', message: 'm' }, lit(true)), trans('go', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }])],
      requirements: [safety('ok', lit(true)), completion('later', eq(v('x'), p('one')))],
      params: [{ id: 'one', label: 'One', status: 'confirmed', value: 1 }],
    })
    const d = engine.validate(m)
    expect(d.filter((x) => x.severity === 'error')).toEqual([])
    expect(d.map((x) => x.code).sort()).toEqual(['MESSAGE_NEVER_SENT', 'UNREACHABLE_TRANSITION', 'VAR_NEVER_READ'])
    expect(engine.check(m).verdict).toBe('HOLDS')
  })
})

describe('hashModel and canonical JSON', () => {
  it('SHA-256 matches the standard test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
    for (const text of ['é→✓', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64), 'w'.repeat(1000)]) expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'))
  })

  it('canonical JSON sorts keys by UTF-16 code unit, omits undefined, keeps array order', () => {
    expect(canonicalJson({ b: 1, a: [2, 1], c: undefined, Z: 'x', é: true })).toBe('{"Z":"x","a":[2,1],"b":1,"é":true}')
  })

  it('ignores label, note, status and source; changes with semantics; ignores key order', () => {
    const h = engine.hashModel(paymentV0)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    const relabelled = tweak((m) => {
      m.vars[0]!.label = 'Something else'
      m.vars[0]!.note = 'a note'
      m.vars[0]!.status = 'draft'
      delete m.vars[0]!.source
    })
    expect(engine.hashModel(relabelled)).toBe(h)
    expect(engine.hashModel(tweak((m) => (m.params[0]!.value = 4)))).not.toBe(h)
    expect(engine.hashModel(tweak((m) => (m.title = 'Renamed')))).not.toBe(h)
    const reordered = JSON.parse(JSON.stringify(paymentV0, Object.keys(paymentV0).reverse())) as Model
    expect(engine.hashModel({ ...reordered, ...paymentV0 })).toBe(h)
  })

  it('a send field named like a card property is kept', () => {
    const m = model({
      messages: [message('m', 'a', 'b', 1, [{ name: 'label', type: int(0, 1) }])],
      transitions: [trans('s', 'a', { on: 'env' }, lit(true), [{ send: 'm', fields: { label: lit(1) } }])],
    })
    const other = clone(m)
    other.transitions[0]!.effects = [{ send: 'm', fields: { label: lit(0) } }]
    expect(engine.hashModel(m)).not.toBe(engine.hashModel(other))
  })
})
