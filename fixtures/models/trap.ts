/**
 * The history-merging trap of engine-contract section 9, as shared input for both implementations (T-001 ruling).
 * Horizon 1, no faults. The setter picks a visible `phase` and a hidden `bit` at clock 0; the guesser reads `phase`,
 * overwrites it with `ready`, and must then guess `bit`. After the guesser's read, red/1 and blue/1 are the same
 * physical state with different histories of the guesser, so an implementation that merges nodes on physical state
 * alone gets every verdict here wrong.
 *
 * - trapHard: the setter may pick blue/0, red/1 or blue/1. check VIOLATED; solve(guesser) NO_STRATEGY.
 * - trapHolding: `ambiguity` = 0 rules out blue/1, and the table policy solve returns for that design is adopted.
 *   check HOLDS; attack BROKEN by the mutant ambiguity = 1, where a state-merging engine would say SURVIVED.
 */
import type { Card, Expr, Model, Transition } from '../../src/contract'
import { engine } from '../../src/engine'

const card = (id: string, label: string): Card => ({ id, label, status: 'confirmed' })
const phase = (value: string): Expr => ({ op: 'eq', args: [{ var: 'phase' }, { lit: value }] })
/** The game is played at clock 0, even when an attack adds a pause. */
const atZero = (guard: Expr): Expr => ({ op: 'and', args: [{ op: 'eq', args: [{ now: true }, { lit: 0 }] }, guard] })
const ambiguous: Expr = { op: 'eq', args: [{ param: 'ambiguity' }, { lit: 1 }] }

function show(id: string, colour: 'blue' | 'red', bit: 0 | 1, gated: boolean): Transition {
  return {
    ...card(id, `Show ${colour}, hide ${bit}`),
    actor: 'setter',
    trigger: { on: 'internal' },
    guard: atZero(gated ? { op: 'and', args: [phase('idle'), ambiguous] } : phase('idle')),
    effects: [{ set: 'phase', to: { lit: colour } }, { set: 'bit', to: { lit: bit } }],
  }
}

function trap(id: string, ambiguity: 0 | 1): Model {
  return {
    schema: 'counterplay.model/1',
    id,
    title: 'Guess the hidden bit',
    horizon: 1,
    params: [{ ...card('ambiguity', 'Blue may hide a 1'), value: ambiguity, domain: [0, 1] }],
    actors: [card('guesser', 'Guesser'), card('setter', 'Setter')],
    vars: [
      {
        ...card('phase', 'Visible phase'),
        scope: 'setter',
        type: { kind: 'enum', values: ['idle', 'blue', 'red', 'ready', 'zero', 'one'] },
        init: 'idle',
        readers: ['guesser'],
        writers: ['guesser'],
        durable: true,
      },
      { ...card('bit', 'Hidden bit'), scope: 'setter', type: { kind: 'int', min: 0, max: 1 }, init: 0, readers: [], writers: [], durable: true },
    ],
    messages: [],
    timers: [],
    transitions: [
      show('blueZero', 'blue', 0, false),
      show('redOne', 'red', 1, false),
      show('blueOne', 'blue', 1, true),
      {
        ...card('read', 'Read the phase and mark it ready'),
        actor: 'guesser',
        trigger: { on: 'internal' },
        guard: { op: 'or', args: [phase('blue'), phase('red')] },
        effects: [{ set: 'phase', to: { lit: 'ready' } }],
      },
      { ...card('guessZero', 'Guess 0'), actor: 'guesser', trigger: { on: 'internal' }, guard: atZero(phase('ready')), effects: [{ set: 'phase', to: { lit: 'zero' } }] },
      { ...card('guessOne', 'Guess 1'), actor: 'guesser', trigger: { on: 'internal' }, guard: atZero(phase('ready')), effects: [{ set: 'phase', to: { lit: 'one' } }] },
    ],
    decisions: [{ ...card('guess', 'Guess the bit'), actor: 'guesser', options: ['guessZero', 'guessOne'] }],
    faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
    requirements: [
      {
        ...card('correct', 'The guess matches the hidden bit'),
        kind: 'safety',
        predicate: {
          op: 'and',
          args: [
            { op: 'or', args: [{ op: 'not', args: [phase('zero')] }, { op: 'eq', args: [{ var: 'bit' }, { lit: 0 }] }] },
            { op: 'or', args: [{ op: 'not', args: [phase('one')] }, { op: 'eq', args: [{ var: 'bit' }, { lit: 1 }] }] },
          ],
        },
      },
    ],
  }
}

export const trapHard: Model = trap('history-trap-hard', 1)

export const trapHolding: Model = (() => {
  const m = trap('history-trap-holding', 0)
  const table = engine.solve(m, 'guesser').policies?.guess?.find((p) => p.kind === 'table')
  if (!table) throw new Error('fixture: solve returned no table policy for the holding trap')
  m.decisions[0]!.policy = table
  return m
})()

export const trapFixtures: Record<string, Model> = { 'history-trap-hard': trapHard, 'history-trap-holding': trapHolding }
