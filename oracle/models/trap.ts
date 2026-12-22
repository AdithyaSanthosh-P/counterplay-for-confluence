import type { Card, Expr, InformationSetId, Model, Transition } from '../../src/contract'
import { digest } from '../values'

const card = (id: string): Card => ({ id, label: id, status: 'confirmed' })
const phase = (value: string): Expr => ({ op: 'eq', args: [{ var: 'phase' }, { lit: value }] })
// Keep the guessing game at clock 0 even if an attack introduces a pause.
const atZero = (guard: Expr): Expr => ({ op: 'and', args: [
  { op: 'eq', args: [{ now: true }, { lit: 0 }] }, guard,
] })

function show(id: string, colour: string, bit: number): Transition {
  const ambiguous: Expr = { op: 'eq', args: [{ param: 'ambiguity' }, { lit: 1 }] }
  return {
    ...card(id), actor: 'b', trigger: { on: 'internal' },
    guard: atZero(colour === 'blue' && bit === 1 ? { op: 'and', args: [phase('idle'), ambiguous] } : phase('idle')),
    effects: [{ set: 'phase', to: { lit: colour } }, { set: 'bit', to: { lit: bit } }],
  }
}

// Hand-specify the two observations to keep this fixture independent of solve.
function key(colour: string) {
  const id: InformationSetId = {
    decision: 'guess', via: 'act', at: 0, before: { phase: 'ready' },
    history: [{ at: 0, via: 'act', transition: 'read', before: { phase: colour }, after: { phase: 'ready' } }],
  }
  return digest(id)
}

// After read, red/1 and blue/1 both become ready/1. Keeping only the first
// predecessor makes blue look unambiguous and would justify the wrong table.
export const trap: Model = {
  schema: 'counterplay.model/1', id: 'history-merging-trap', title: 'Guess the hidden bit', horizon: 1,
  params: [{ ...card('ambiguity'), value: 1, domain: [0, 1] }],
  actors: [card('a'), card('b')],
  vars: [
    { ...card('phase'), scope: 'b', type: { kind: 'enum', values: ['idle', 'blue', 'red', 'ready', 'zero', 'one'] },
      init: 'idle', readers: ['a'], writers: ['a'], durable: true },
    { ...card('bit'), scope: 'b', type: { kind: 'int', min: 0, max: 1 },
      init: 0, readers: [], writers: [], durable: true },
  ],
  messages: [], timers: [],
  transitions: [
    show('blueZero', 'blue', 0), show('redOne', 'red', 1), show('blueOne', 'blue', 1),
    { ...card('read'), actor: 'a', trigger: { on: 'internal' },
      guard: { op: 'or', args: [phase('blue'), phase('red')] }, effects: [{ set: 'phase', to: { lit: 'ready' } }] },
    { ...card('guessZero'), actor: 'a', trigger: { on: 'internal' }, guard: atZero(phase('ready')),
      effects: [{ set: 'phase', to: { lit: 'zero' } }] },
    { ...card('guessOne'), actor: 'a', trigger: { on: 'internal' }, guard: atZero(phase('ready')),
      effects: [{ set: 'phase', to: { lit: 'one' } }] },
  ],
  decisions: [{
    ...card('guess'), actor: 'a', options: ['guessZero', 'guessOne'],
    policy: { kind: 'table', entries: [
      { key: key('blue'), choose: 'guessZero' }, { key: key('red'), choose: 'guessOne' },
    ] },
  }],
  faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
  requirements: [{
    ...card('correct'), kind: 'safety',
    predicate: { op: 'and', args: [
      { op: 'or', args: [{ op: 'not', args: [phase('zero')] }, { op: 'eq', args: [{ var: 'bit' }, { lit: 0 }] }] },
      { op: 'or', args: [{ op: 'not', args: [phase('one')] }, { op: 'eq', args: [{ var: 'bit' }, { lit: 1 }] }] },
    ] },
  }],
}
